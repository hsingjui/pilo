use std::sync::{
    Arc, Mutex as StdMutex,
    atomic::{AtomicBool, Ordering},
};

use serde_json::Value;

use crate::events::{
    LiveUserImage, PiProcessState, RuntimeEvent, RuntimeEventBus, RuntimeEventEnvelope,
    RuntimeEventSink, RuntimeLogStream,
};
use crate::storage::{self, Database};

use super::{
    InitializationReply,
    draft::{self, SessionBinding},
};

/// Bridges raw Pi RPC events into runtime envelopes while tracking the session
/// facts the registry exposes: active turn, resolved session path, and the
/// pending control request reply.
#[derive(Clone)]
pub(super) struct ChatEventSink {
    pub(super) events: RuntimeEventBus,
    pub(super) turn: Arc<super::turn_projection::SessionTurn>,
    pub(super) session_key: String,
    pub(super) project_id: String,
    pub(super) control_reply: Arc<StdMutex<Option<InitializationReply>>>,
    pub(super) initialization_stderr: Arc<StdMutex<String>>,
    pub(super) session_path: Arc<StdMutex<Option<String>>>,
    pub(super) no_session: bool,
    pub(super) draft: Option<(Database, Arc<AtomicBool>)>,
    pub(super) active_turn: Arc<AtomicBool>,
    pub(super) compacting: Arc<AtomicBool>,
    pub(super) pending_prompt_id: Arc<StdMutex<Option<String>>>,
    pub(super) closed: Arc<AtomicBool>,
    pub(super) queues: Arc<super::queue::ChatQueues>,
    pub(super) run_config_runtime: Option<crate::handle::WeakRuntime>,
}

impl RuntimeEventSink for ChatEventSink {
    fn send(&self, event: RuntimeEvent) {
        self.publish(event, None, Vec::new());
    }

    fn send_user_message_start(&self, generation: u64, text: String, content: Value) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        if let Some((_, started)) = &self.draft {
            started.store(true, Ordering::Release);
        }
        let images = match content {
            Value::Array(blocks) if blocks.iter().any(|block| block["type"] == "image") => self
                .events
                .remember_live_images(&self.project_id, &self.session_key, blocks),
            _ => Vec::new(),
        };
        self.publish(
            RuntimeEvent::UserMessageStart { generation, text },
            None,
            images,
        );
    }

    fn send_at(&self, event: RuntimeEvent, timestamp_ms: i64) {
        self.publish(event, Some(timestamp_ms), Vec::new());
    }
}

impl ChatEventSink {
    fn publish(&self, event: RuntimeEvent, timestamp_ms: Option<i64>, images: Vec<LiveUserImage>) {
        // A closed sink belongs to a stopped Pi; its late reports must not touch a successor.
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        if let RuntimeEvent::ExtensionUiRequest { request, .. } = &event
            && request.title.as_deref() == Some(super::transcript::HISTORY_MARKER)
        {
            self.turn.receive_history_page(request);
            return;
        }
        if let RuntimeEvent::RpcMessage { message, .. } = &event
            && let Some(id) = message["id"]
                .as_str()
                .filter(|id| id.starts_with(super::transcript::HISTORY_RPC_PREFIX))
        {
            self.turn.receive_history_response(id, message);
            return;
        }
        let was_busy =
            self.active_turn.load(Ordering::Acquire) || self.compacting.load(Ordering::Acquire);
        match &event {
            RuntimeEvent::ProcessState {
                state: PiProcessState::Failed | PiProcessState::Stopped,
                ..
            } => self.queues.pi_stopped(&self.session_key),
            RuntimeEvent::QueueUpdate {
                steering,
                follow_up,
                ..
            } => self
                .queues
                .observe_pi(&self.session_key, steering, follow_up),
            _ => {}
        }
        let completed_turn = matches!(
            &event,
            RuntimeEvent::AssistantMessageEnd { .. }
                | RuntimeEvent::PiReattached { active: false, .. }
        ) && self.active_turn.load(Ordering::Acquire);
        match &event {
            RuntimeEvent::RuntimeLog {
                stream: RuntimeLogStream::Stderr,
                message,
                ..
            } => {
                let mut stderr = self
                    .initialization_stderr
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if stderr.len() < 16 * 1024 {
                    stderr.push_str(message);
                    if stderr.len() > 16 * 1024 {
                        stderr.truncate(16 * 1024);
                    }
                }
            }
            RuntimeEvent::UserMessageStart { .. }
            | RuntimeEvent::AssistantMessageStart { .. }
            | RuntimeEvent::AutoRetryStart { .. } => {
                // A live turn now owns the flag, not the pending prompt preflight.
                *self
                    .pending_prompt_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = None;
                self.active_turn.store(true, Ordering::Release);
            }
            RuntimeEvent::PiReattached { active, .. } => {
                *self
                    .pending_prompt_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = None;
                self.active_turn.store(*active, Ordering::Release);
            }
            RuntimeEvent::AssistantMessageEnd { .. }
            | RuntimeEvent::RuntimeError { .. }
            | RuntimeEvent::ProcessState {
                state: PiProcessState::Failed | PiProcessState::Stopped,
                ..
            } => {
                self.active_turn.store(false, Ordering::Release);
            }
            _ => {}
        }
        match &event {
            RuntimeEvent::PiReattached { compacting, .. } => {
                self.compacting.store(*compacting, Ordering::Release)
            }
            RuntimeEvent::CompactionStart { .. } => self.compacting.store(true, Ordering::Release),
            RuntimeEvent::CompactionEnd { .. }
            | RuntimeEvent::RuntimeError { .. }
            | RuntimeEvent::ProcessState {
                state: PiProcessState::Failed | PiProcessState::Stopped,
                ..
            } => self.compacting.store(false, Ordering::Release),
            _ => {}
        }
        if let RuntimeEvent::RuntimeError { message, .. } = &event {
            self.fail_pending_initialization(message);
        } else if let RuntimeEvent::ProcessState {
            state: PiProcessState::Failed | PiProcessState::Stopped,
            ..
        } = &event
        {
            self.fail_pending_initialization(
                "Pi process exited before session initialization completed",
            );
        }
        if let RuntimeEvent::RpcMessage { message, .. } = &event {
            if message.get("type").and_then(Value::as_str) == Some("response")
                && message.get("command").and_then(Value::as_str) == Some("compact")
            {
                self.compacting.store(false, Ordering::Release);
            }
            let response_id = message.get("id").and_then(Value::as_str);
            if message.get("type").and_then(Value::as_str) == Some("response")
                && message.get("command").and_then(Value::as_str) == Some("prompt")
            {
                let mut pending = self
                    .pending_prompt_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if pending.as_deref() == response_id {
                    *pending = None;
                    // A rejected prompt, or one consumed without starting a turn
                    // (`disposition: "handled"`, e.g. an extension command or input
                    // handler), never emits turn events, so the preemptive
                    // active-turn flag must be rolled back here.
                    let rejected = message.get("success").and_then(Value::as_bool) == Some(false);
                    let handled_without_turn =
                        message.pointer("/data/disposition").and_then(Value::as_str)
                            == Some("handled");
                    if rejected || handled_without_turn {
                        self.active_turn.store(false, Ordering::Release);
                    }
                }
            }
            if message.get("type").and_then(Value::as_str) == Some("response")
                && message.get("command").and_then(Value::as_str) == Some("get_state")
                && message.get("success").and_then(Value::as_bool) == Some(true)
                && response_id != Some("pilo-session-prepare")
            {
                self.observe_session_path(&message["data"]);
            }
            if message.get("type").and_then(Value::as_str) == Some("response")
                && matches!(
                    response_id,
                    Some("pilo-session-prepare") | Some("pilo-session-init")
                )
            {
                if let Some(sender) = self
                    .control_reply
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .take()
                {
                    let result = if message.get("success").and_then(Value::as_bool) == Some(true)
                        && message.pointer("/data/cancelled").and_then(Value::as_bool) != Some(true)
                    {
                        Ok(())
                    } else {
                        Err(message
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("Pi session initialization was cancelled")
                            .to_owned())
                    };
                    let _ = sender.send(result);
                }
                return;
            }
        }
        if completed_turn {
            let path = self
                .session_path
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            if let Some(path) = path {
                self.events
                    .record_session_completion(self.project_id.clone(), path);
            }
        }
        let became_idle = was_busy
            && !self.active_turn.load(Ordering::Acquire)
            && !self.compacting.load(Ordering::Acquire);
        let stopped = matches!(
            &event,
            RuntimeEvent::ProcessState {
                state: PiProcessState::Failed | PiProcessState::Stopped,
                ..
            }
        );
        let mut envelope =
            RuntimeEventEnvelope::session(self.session_key.clone(), self.project_id.clone(), event);
        envelope.timestamp_ms = timestamp_ms;
        envelope.images = images;
        self.events.send_observed(
            envelope,
            || !self.closed.load(Ordering::Acquire),
            |event| self.turn.observe(&self.events, event),
        );
        if let Some(runtime) = self.run_config_runtime.clone()
            && (stopped
                || (became_idle && super::run_config::pending(&self.events, &self.session_key)))
        {
            let key = self.session_key.clone();
            let closed = Arc::clone(&self.closed);
            tokio::spawn(async move {
                if !closed.load(Ordering::Acquire)
                    && let Ok(runtime) = runtime.upgrade()
                {
                    if stopped {
                        super::run_config::on_stop(&runtime, &key).await;
                    } else {
                        super::run_config::on_idle(&runtime, &key).await;
                    }
                }
            });
        }
    }

    fn observe_session_path(&self, data: &Value) {
        if self.no_session {
            return;
        }
        let Some(path) = data["sessionFile"].as_str().filter(|path| !path.is_empty()) else {
            return;
        };
        let mut current = self.session_path.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((db, started)) = &self.draft {
            if current.is_some()
                || !started.load(Ordering::Acquire)
                || self.closed.load(Ordering::Acquire)
            {
                return;
            }
            let Some(pi_session_id) = data["sessionId"].as_str().filter(|id| !id.is_empty()) else {
                return;
            };
            let binding = SessionBinding {
                session_key: self.session_key.clone(),
                session_path: path.to_owned(),
                pi_session_id: pi_session_id.to_owned(),
            };
            let db = db.clone();
            let sink = self.clone();
            tokio::spawn(async move {
                let runtime = sink
                    .run_config_runtime
                    .as_ref()
                    .and_then(|runtime| runtime.upgrade().ok());
                let guard = match &runtime {
                    Some(runtime) => Some(
                        super::run_config::gate(runtime, &sink.session_key)
                            .await
                            .lock_owned()
                            .await,
                    ),
                    None => None,
                };
                let bound_path = binding.session_path.clone();
                let project_id = sink.project_id.clone();
                let events = sink.events.clone();
                let write_result = db
                    .write(move |db| {
                        let mut path = sink.session_path.lock().unwrap_or_else(|e| e.into_inner());
                        if path.is_some() || sink.closed.load(Ordering::Acquire) {
                            return Ok(false);
                        }
                        let tx = db.transaction().map_err(|error| error.to_string())?;
                        if !storage::bind_draft(&tx, &binding)? {
                            return Ok(false);
                        }
                        if let Some(intent) =
                            super::run_config::desired(&sink.events, &sink.session_key)
                        {
                            storage::save_run_config(
                                &tx,
                                &sink.project_id,
                                &binding.session_path,
                                &intent,
                            )?;
                        }
                        tx.commit().map_err(|error| error.to_string())?;
                        *path = Some(binding.session_path.clone());
                        draft::publish(&sink.events, &binding);
                        Ok(true)
                    })
                    .await;
                drop(guard);
                match write_result {
                    Ok(true) => {
                        let local_windows = if let Some(runtime) = &runtime {
                            crate::project::get_async(runtime, &project_id)
                                .await
                                .ok()
                                .is_some_and(|project| {
                                    crate::session_activity::is_local_windows_project(&project)
                                })
                        } else {
                            cfg!(windows)
                        };
                        events
                            .claim_owned_session_activity(&project_id, &bound_path, local_windows)
                            .await;
                        if let Some(runtime) = runtime {
                            runtime
                                .events
                                .schedule_external_activity_refresh(&runtime, &project_id);
                        }
                    }
                    Ok(false) => {}
                    Err(error) => {
                        log::warn!(target: "chat", "could not bind draft session: {error}");
                    }
                }
            });
        } else {
            *current = Some(path.to_owned());
        }
    }

    fn fail_pending_initialization(&self, fallback: &str) {
        let Some(sender) = self
            .control_reply
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take()
        else {
            return;
        };
        let stderr = self
            .initialization_stderr
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .trim()
            .to_owned();
        let message = if stderr.is_empty() {
            fallback.to_owned()
        } else {
            format!("{fallback}: {stderr}")
        };
        let _ = sender.send(Err(message));
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex as StdMutex, atomic::AtomicBool};

    use tokio::sync::oneshot;

    use crate::events::{RuntimeErrorCode, RuntimeLogStream};

    use super::*;

    #[test]
    fn a_closed_pis_stop_cannot_reset_its_successors_queue() {
        let sink = ChatEventSink {
            turn: Arc::new(super::super::turn_projection::SessionTurn::new(
                r#"["p","s"]"#,
                true,
            )),
            events: RuntimeEventBus::default(),
            session_key: r#"["p","s"]"#.into(),
            project_id: "p".into(),
            control_reply: Arc::default(),
            initialization_stderr: Arc::default(),
            session_path: Arc::default(),
            no_session: false,
            draft: None,
            active_turn: Arc::default(),
            compacting: Arc::default(),
            pending_prompt_id: Arc::default(),
            closed: Arc::default(),
            queues: Arc::default(),
            run_config_runtime: None,
        };
        let key = &sink.session_key;
        let queues = &sink.queues;
        queues.instance(key).unwrap();
        sink.closed.store(true, Ordering::Release);
        queues.forget_session("p", &["s"]);
        queues.revive_now(key);
        let successor = queues.instance(key).unwrap();
        queues
            .try_update_instance(&successor, |queue| {
                queue.observe_pi(&[], &["successor".into()]);
                (true, ())
            })
            .unwrap();
        sink.send(RuntimeEvent::ProcessState {
            generation: 1,
            state: PiProcessState::Stopped,
        });
        assert_eq!(
            successor.read(|q| q.entries().len()),
            1,
            "old Pi stop erased the successor's observed input"
        );
    }

    #[test]
    fn compaction_completion_does_not_clear_an_active_turn() {
        let sink = ChatEventSink {
            turn: Arc::new(super::super::turn_projection::SessionTurn::new(
                "session", true,
            )),
            events: RuntimeEventBus::default(),
            session_key: "session".to_owned(),
            project_id: "project".to_owned(),
            control_reply: Arc::new(StdMutex::new(None)),
            initialization_stderr: Arc::new(StdMutex::new(String::new())),
            session_path: Arc::new(StdMutex::new(Some("session.jsonl".to_owned()))),
            no_session: false,
            draft: None,
            active_turn: Arc::new(AtomicBool::new(true)),
            compacting: Arc::new(AtomicBool::new(false)),
            pending_prompt_id: Arc::new(StdMutex::new(None)),
            closed: Arc::new(AtomicBool::new(false)),
            queues: Arc::default(),
            run_config_runtime: None,
        };
        sink.send(RuntimeEvent::CompactionStart {
            generation: 1,
            reason: "manual".to_owned(),
        });
        assert!(sink.compacting.load(Ordering::Acquire));
        sink.send(RuntimeEvent::CompactionEnd {
            generation: 1,
            reason: "manual".to_owned(),
            result: None,
            aborted: false,
            will_retry: false,
            error_message: None,
        });
        assert!(!sink.compacting.load(Ordering::Acquire));
        assert!(sink.active_turn.load(Ordering::Acquire));
        sink.compacting.store(true, Ordering::Release);
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: serde_json::json!({
                "type": "response", "command": "compact", "success": false,
            }),
        });
        assert!(!sink.compacting.load(Ordering::Acquire));
        assert!(sink.active_turn.load(Ordering::Acquire));
    }

    #[test]
    fn rejected_prompt_rolls_back_only_the_prompt_that_set_active_turn() {
        let sink = ChatEventSink {
            turn: Arc::new(super::super::turn_projection::SessionTurn::new(
                "session", true,
            )),
            events: RuntimeEventBus::default(),
            session_key: "session".to_owned(),
            project_id: "project".to_owned(),
            control_reply: Arc::new(StdMutex::new(None)),
            initialization_stderr: Arc::new(StdMutex::new(String::new())),
            session_path: Arc::new(StdMutex::new(Some("session.jsonl".to_owned()))),
            no_session: false,
            draft: None,
            active_turn: Arc::new(AtomicBool::new(true)),
            compacting: Arc::new(AtomicBool::new(false)),
            pending_prompt_id: Arc::new(StdMutex::new(Some("pilo-prompt-1".to_owned()))),
            closed: Arc::new(AtomicBool::new(false)),
            queues: Arc::default(),
            run_config_runtime: None,
        };
        // A rejection for another prompt must not clear a running turn.
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: serde_json::json!({
                "type": "response", "command": "prompt", "id": "other", "success": false,
            }),
        });
        assert!(sink.active_turn.load(Ordering::Acquire));
        assert!(sink.pending_prompt_id.lock().unwrap().is_some());
        // The owning prompt's rejection rolls the preemptive flag back.
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: serde_json::json!({
                "type": "response", "command": "prompt", "id": "pilo-prompt-1", "success": false,
            }),
        });
        assert!(!sink.active_turn.load(Ordering::Acquire));
        assert!(sink.pending_prompt_id.lock().unwrap().is_none());
        // A success response releases ownership but keeps the turn active.
        sink.active_turn.store(true, Ordering::Release);
        *sink.pending_prompt_id.lock().unwrap() = Some("pilo-prompt-2".to_owned());
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: serde_json::json!({
                "type": "response", "command": "prompt", "id": "pilo-prompt-2", "success": true,
                "data": { "disposition": "started" },
            }),
        });
        assert!(sink.active_turn.load(Ordering::Acquire));
        assert!(sink.pending_prompt_id.lock().unwrap().is_none());
        // A prompt consumed without starting a turn releases the preemptive flag.
        sink.active_turn.store(true, Ordering::Release);
        *sink.pending_prompt_id.lock().unwrap() = Some("pilo-prompt-3".to_owned());
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: serde_json::json!({
                "type": "response", "command": "prompt", "id": "pilo-prompt-3", "success": true,
                "data": { "disposition": "handled" },
            }),
        });
        assert!(!sink.active_turn.load(Ordering::Acquire));
        assert!(sink.pending_prompt_id.lock().unwrap().is_none());
    }

    #[tokio::test]
    async fn initialization_failure_returns_captured_stderr_without_waiting_for_timeout() {
        let (sender, response) = oneshot::channel();
        let sink = ChatEventSink {
            turn: Arc::new(super::super::turn_projection::SessionTurn::new(
                "session", true,
            )),
            events: RuntimeEventBus::default(),
            session_key: "session".to_owned(),
            project_id: "project".to_owned(),
            control_reply: Arc::new(StdMutex::new(Some(sender))),
            initialization_stderr: Arc::new(StdMutex::new(String::new())),
            session_path: Arc::new(StdMutex::new(None)),
            no_session: false,
            draft: None,
            active_turn: Arc::new(AtomicBool::new(false)),
            compacting: Arc::new(AtomicBool::new(false)),
            pending_prompt_id: Arc::new(StdMutex::new(None)),
            closed: Arc::new(AtomicBool::new(false)),
            queues: Arc::default(),
            run_config_runtime: None,
        };

        sink.send(RuntimeEvent::RuntimeLog {
            generation: 1,
            stream: RuntimeLogStream::Stderr,
            message: "Failed to load extension: missing dependency".to_owned(),
        });
        sink.send(RuntimeEvent::RuntimeError {
            generation: 1,
            code: RuntimeErrorCode::ProcessIo,
            message: "Pi RPC exited with code 1".to_owned(),
        });

        let error = response
            .await
            .expect("initialization response should be delivered")
            .expect_err("initialization should fail");
        assert!(error.contains("Pi RPC exited with code 1"));
        assert!(error.contains("Failed to load extension: missing dependency"));
    }
}
