use std::{
    sync::{
        Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use serde_json::{Value, json};
use tokio::sync::oneshot;

use crate::{
    Runtime,
    events::{PiProcessState, RuntimeEvent, RuntimeEventEnvelope, RuntimeEventSink},
    pi_event_adapters::adapt_extension_ui_request,
    server_client::ServerManager,
    server_pi::ServerPiSession,
    session_naming::generate_session_title,
};

use super::{ChatProcess, draft::BINDING_STATE_ID, event_sink::ChatEventSink};

static TITLE_RPC_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub(super) enum AutoTitle {
    #[default]
    Disabled,
    Waiting(Option<(u64, String, String)>),
    Claimed {
        generation: u64,
        reply: Option<TitleReply>,
    },
}

pub(super) struct TitleReply {
    id: String,
    sender: oneshot::Sender<Result<Value, String>>,
}

impl ChatProcess {
    pub(super) fn capture_title_prompt(&self, generation: u64, id: &str, text: &str) {
        let mut title = self
            .turn
            .auto_title
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let AutoTitle::Waiting(prompt) = &mut *title {
            *prompt = Some((generation, id.to_owned(), text.trim().to_owned()));
        }
    }

    pub(super) fn disable_auto_title(&self) {
        *self
            .turn
            .auto_title
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = AutoTitle::Disabled;
    }

    fn observe_title_reply(&self, generation: u64, message: &Value) -> Option<String> {
        let id = message["id"].as_str()?;
        let mut title = self
            .turn
            .auto_title
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match &mut *title {
            AutoTitle::Waiting(prompt) if message["command"] == "prompt" => {
                let (_, _, text) = prompt.take_if(|(expected_generation, expected_id, _)| {
                    *expected_generation == generation && expected_id.as_str() == id
                })?;
                // Pi acknowledges preflight before emitting the first user message.
                // Rejected, queued and handled prompts don't consume the title attempt.
                if message["success"] != true || message["data"]["disposition"] != "started" {
                    return None;
                }
                if text.is_empty() {
                    *title = AutoTitle::Disabled;
                    return None;
                }
                *title = AutoTitle::Claimed {
                    generation,
                    reply: None,
                };
                Some(text)
            }
            AutoTitle::Claimed {
                generation: claimed_generation,
                reply,
            } if *claimed_generation == generation => {
                let reply = reply.take_if(|reply| reply.id == id)?;
                let result = if message["success"] == true {
                    Ok(message["data"].clone())
                } else {
                    Err(message["error"]
                        .as_str()
                        .unwrap_or("Pi rejected the session naming command")
                        .to_owned())
                };
                let _ = reply.sender.send(result);
                None
            }
            _ => None,
        }
    }

    fn stop_title_generation(&self, generation: u64) {
        let mut title = self
            .turn
            .auto_title
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if matches!(*title, AutoTitle::Claimed { generation: running, .. } if running == generation)
        {
            *title = AutoTitle::Disabled;
        }
    }

    fn can_write_title(&self, session: &ServerPiSession, generation: u64) -> bool {
        let snapshot = session.snapshot();
        !self.closed.load(Ordering::Acquire)
            && snapshot.generation == generation
            && snapshot.state == PiProcessState::Running
            && matches!(
                *self
                    .turn
                    .auto_title
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner),
                AutoTitle::Claimed { generation: claimed, .. } if claimed == generation
            )
    }

    async fn title_rpc(
        &self,
        generation: u64,
        mut command: Value,
    ) -> Result<Option<Value>, String> {
        let receiver = {
            let session = self.session.lock().await;
            if !self.can_write_title(&session, generation) {
                return Ok(None);
            }
            let id = format!(
                "pilo-auto-title-{}",
                TITLE_RPC_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            );
            command["id"] = json!(id);
            let (sender, receiver) = oneshot::channel();
            {
                let mut title = self
                    .turn
                    .auto_title
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let AutoTitle::Claimed { reply, .. } = &mut *title else {
                    return Ok(None);
                };
                *reply = Some(TitleReply { id, sender });
            }
            session.send_rpc(command).await?;
            receiver
        };
        match receiver.await {
            Ok(reply) => reply.map(Some),
            // A session switch, rename or stop cancelled this title attempt.
            Err(_) => Ok(None),
        }
    }
}

#[derive(Clone)]
pub(super) struct AutoTitleSink {
    pub(super) chat: ChatEventSink,
    pub(super) process: Weak<ChatProcess>,
    pub(super) servers: Weak<ServerManager>,
    pub(super) prediction: Option<crate::next_prompt::NextPromptObserver>,
}

impl RuntimeEventSink for AutoTitleSink {
    fn send(&self, event: RuntimeEvent) {
        if self
            .prediction
            .as_ref()
            .is_some_and(|prediction| prediction.observe(&event, &self.chat.session_path))
        {
            return;
        }
        let work = match &event {
            RuntimeEvent::RpcMessage {
                generation,
                message,
            } if message["type"] == "response" => self.process.upgrade().and_then(|process| {
                let text = process.observe_title_reply(*generation, message)?;
                Some((process, *generation, text))
            }),
            RuntimeEvent::ProcessState {
                generation,
                state: PiProcessState::Stopped | PiProcessState::Failed,
            } => {
                if let Some(process) = self.process.upgrade() {
                    process.stop_title_generation(*generation);
                }
                None
            }
            _ => None,
        };
        self.chat.send(event);
        let Some((process, generation, prompt)) = work else {
            return;
        };
        let Some(runtime) = self
            .servers
            .upgrade()
            .and_then(|servers| servers.host_runtime().ok())
        else {
            process.stop_title_generation(generation);
            return;
        };
        let key = self.chat.session_key.clone();
        tokio::spawn(async move {
            if let Err(message) = auto_title(&runtime, &process, generation, &prompt).await {
                let session = process.session.lock().await;
                if process.can_write_title(&session, generation) {
                    log::warn!(target: "session-naming", "automatic session naming failed");
                    for notice in adapt_extension_ui_request(
                        generation,
                        &json!({
                            "id": "pilo-auto-title-failed",
                            "method": "notify",
                            "notifyType": "error",
                            "message": message,
                        }),
                    ) {
                        runtime.events.send(RuntimeEventEnvelope::session(
                            key.clone(),
                            process.project_id.clone(),
                            notice,
                        ));
                    }
                }
            }
            process.stop_title_generation(generation);
        });
    }

    fn send_at(&self, event: RuntimeEvent, timestamp_ms: i64) {
        let settled = match &event {
            RuntimeEvent::AssistantMessageEnd {
                generation,
                stop_reason,
                ..
            } if !matches!(stop_reason.as_deref(), Some("error" | "aborted")) => Some(*generation),
            _ => None,
        };
        self.chat.send_at(event, timestamp_ms);
        if let Some(generation) = settled {
            self.probe_draft_binding(generation);
        }
        if let (Some(prediction), Some(generation)) = (&self.prediction, settled)
            && !self.chat.closed.load(Ordering::Acquire)
        {
            prediction.settled(generation);
        }
    }

    fn send_user_message_start(&self, generation: u64, text: String, content: Value) {
        self.chat.send_user_message_start(generation, text, content);
        self.probe_draft_binding(generation);
    }
}

impl AutoTitleSink {
    fn probe_draft_binding(&self, generation: u64) {
        if self.chat.draft.is_none()
            || self
                .chat
                .session_path
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some()
        {
            return;
        }
        let Some(process) = self.process.upgrade() else {
            return;
        };
        tokio::spawn(async move {
            let session = process.session.lock().await;
            let snapshot = session.snapshot();
            if process.closed.load(Ordering::Acquire)
                || snapshot.generation != generation
                || snapshot.state != PiProcessState::Running
                || process
                    .session_path
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .is_some()
            {
                return;
            }
            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                session.send_rpc(json!({
                    "type": "get_state", "id": BINDING_STATE_ID
                })),
            )
            .await;
        });
    }
}

async fn auto_title(
    runtime: &Runtime,
    process: &ChatProcess,
    generation: u64,
    prompt: &str,
) -> Result<(), String> {
    if process.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    let Some(title) = generate_session_title(runtime, &process.project_id, prompt).await? else {
        return Ok(());
    };
    tokio::time::timeout(Duration::from_secs(10), async {
        let Some(state) = process
            .title_rpc(generation, json!({"type": "get_state"}))
            .await?
        else {
            return Ok(());
        };
        if !state.is_object() {
            return Err("Pi did not return its session state".to_owned());
        }
        if state["sessionName"]
            .as_str()
            .is_some_and(|name| !name.trim().is_empty())
        {
            return Ok(());
        }
        // Recheck the claim under the session lock in case a manual rename or
        // switch happened while awaiting the state reply.
        process
            .title_rpc(
                generation,
                json!({"type": "set_session_name", "name": title}),
            )
            .await?;
        Ok(())
    })
    .await
    .map_err(|_| "Pi automatic session naming timed out".to_owned())?
}
