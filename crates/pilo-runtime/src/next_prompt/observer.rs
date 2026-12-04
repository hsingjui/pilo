use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use pilo_domain::{NextPromptRequest, NextPromptSettings, SavedNextPrompt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::{
    Runtime, events::RuntimeEvent, session_api, session_history::SessionFileFingerprint, storage,
};

pub(super) const REQUEST_PREFIX: &str = "pilo-host-next-prompt-";
static REQUEST_SEQUENCE: AtomicU64 = AtomicU64::new(0);

enum Work {
    Start(Option<String>),
    Settled(u64),
    State(u64, Value),
    Result(u64, PredictionResult),
    Reset,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PredictionResult {
    request_id: String,
    session_id: String,
    revision: u64,
    status: String,
    text: Option<String>,
}

enum Pending {
    State {
        generation: u64,
        id: String,
        settings: NextPromptSettings,
    },
    Result {
        request: NextPromptRequest,
        session_path: String,
        fingerprint: SessionFileFingerprint,
    },
}

#[derive(Clone)]
pub(crate) struct NextPromptObserver(mpsc::Sender<Work>);

impl NextPromptObserver {
    pub(crate) fn new(runtime: &Runtime, project_id: String, session_key: String) -> Self {
        let (send, mut receive) = mpsc::channel(32);
        let runtime = runtime.downgrade();
        // Process starts, replies and writes in stream order, without blocking Pi's
        // event pump while an RPC send waits for the process lock.
        tokio::spawn(async move {
            let mut pending = None;
            while let Some(work) = receive.recv().await {
                let Ok(runtime) = runtime.upgrade() else {
                    break;
                };
                if let Err(error) =
                    apply(&runtime, &project_id, &session_key, &mut pending, work).await
                {
                    log::warn!(target: "next-prompt", "could not update saved prediction: {error}");
                }
            }
        });
        Self(send)
    }

    fn enqueue(&self, work: Work) {
        if let Err(mpsc::error::TrySendError::Full(_)) = self.0.try_send(work) {
            log::warn!(target: "next-prompt", "prediction event queue is full");
        }
    }

    pub(crate) fn started(&self, session_path: Option<String>) {
        self.enqueue(Work::Start(session_path));
    }

    pub(crate) fn settled(&self, generation: u64) {
        self.enqueue(Work::Settled(generation));
    }

    /// Returns true for private results that must not enter the client replay buffer.
    pub(crate) fn observe(&self, event: &RuntimeEvent) -> bool {
        match event {
            RuntimeEvent::RpcMessage {
                generation,
                message,
            } if message["command"] == "get_state"
                && message["id"]
                    .as_str()
                    .is_some_and(|id| id.starts_with(REQUEST_PREFIX) && id.ends_with("-state")) =>
            {
                self.enqueue(Work::State(*generation, message.clone()));
            }
            RuntimeEvent::ExtensionUiRequest {
                generation,
                request,
            } if request.method == "setWidget"
                && request.widget_key.as_deref() == Some("pilo.next-prompt.v1") =>
            {
                if let Some([line]) = request.widget_lines.as_deref()
                    && line.len() <= 4096
                    && let Ok(result) = serde_json::from_str::<PredictionResult>(line)
                    && result.request_id.starts_with(REQUEST_PREFIX)
                {
                    self.enqueue(Work::Result(*generation, result));
                    return true;
                }
            }
            RuntimeEvent::CompactionStart { .. }
            | RuntimeEvent::RuntimeError { .. }
            | RuntimeEvent::ProcessState {
                state:
                    crate::events::PiProcessState::Stopped | crate::events::PiProcessState::Failed,
                ..
            } => self.enqueue(Work::Reset),
            _ => {}
        }
        false
    }
}

async fn apply(
    runtime: &Runtime,
    project_id: &str,
    session_key: &str,
    pending: &mut Option<Pending>,
    work: Work,
) -> Result<(), String> {
    let paths = runtime.paths.clone();
    match work {
        Work::Start(session_path) => {
            *pending = None;
            if let Some(path) = session_path {
                let project = project_id.to_owned();
                let removed = tokio::task::spawn_blocking(move || {
                    storage::clear_next_prompts_for_path(
                        &storage::open_with_paths(&paths)?,
                        &project,
                        &path,
                    )
                })
                .await
                .map_err(|error| error.to_string())??;
                for session_id in removed {
                    super::notify(runtime, project_id, session_id);
                }
            }
        }
        Work::Reset => *pending = None,
        Work::Settled(generation) => {
            *pending = None;
            let project = project_id.to_owned();
            let settings = tokio::task::spawn_blocking(move || {
                let db = storage::open_with_paths(&paths)?;
                storage::get_project(&db, &project)?
                    .map(|project| storage::get_next_prompt_settings(&db, &project.connection.id))
                    .transpose()
            })
            .await
            .map_err(|error| error.to_string())??;
            if let Some(settings) = settings.filter(|settings| settings.enabled) {
                let id = format!(
                    "{REQUEST_PREFIX}{}-{}",
                    storage::now_ms(),
                    REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed),
                );
                let state = runtime.chat_sessions.send_input_assistance(
                    session_key,
                    project_id,
                    generation,
                    false,
                    json!({ "type": "get_state", "id": format!("{id}-state") }),
                );
                if matches!(
                    tokio::time::timeout(Duration::from_secs(3), state).await,
                    Ok(Ok(()))
                ) {
                    *pending = Some(Pending::State {
                        generation,
                        id,
                        settings,
                    });
                }
            }
        }
        Work::State(generation, message) => {
            let response_id = message["id"].as_str().unwrap_or_default();
            let Some(Pending::State { id, settings, .. }) = pending.take_if(|p| {
                matches!(p, Pending::State { generation: expected, id, .. }
                    if *expected == generation && response_id.strip_suffix("-state") == Some(id.as_str()))
            }) else {
                return Ok(());
            };
            let data = &message["data"];
            if message["success"] != true
                || data["isStreaming"] == true
                || data["isCompacting"] == true
                || data["pendingMessageCount"].as_u64().unwrap_or(0) > 0
            {
                return Ok(());
            }
            let (Some(session_id), Some(session_path)) = (
                data["sessionId"]
                    .as_str()
                    .filter(|id| super::validate_saved_identity(id, None).is_ok()),
                data["sessionFile"].as_str().filter(|path| !path.is_empty()),
            ) else {
                return Ok(());
            };
            let Some(fingerprint) =
                super::saved_session_fingerprint(runtime, project_id, session_path).await
            else {
                return Ok(());
            };
            let request = NextPromptRequest {
                session_key: session_key.to_owned(),
                session_id: session_id.to_owned(),
                request_id: id,
                generation,
                revision: settings.updated_at_ms,
                cancel: false,
            };
            let send = super::send_command(runtime, project_id, request.clone(), settings.model);
            if matches!(
                tokio::time::timeout(Duration::from_secs(3), send).await,
                Ok(Ok(()))
            ) {
                *pending = Some(Pending::Result {
                    request,
                    session_path: session_path.to_owned(),
                    fingerprint,
                });
            }
        }
        Work::Result(generation, result) => {
            let Some(Pending::Result { session_path, fingerprint, .. }) = pending.take_if(|p| {
                matches!(p, Pending::Result { request, .. }
                    if request.generation == generation && request.request_id == result.request_id
                        && request.session_id == result.session_id && request.revision == result.revision)
            }) else {
                return Ok(());
            };
            let text = match (result.status.as_str(), result.text) {
                ("ready", Some(text)) if valid_text(&text) => Some(text),
                ("unavailable", None) => None,
                _ => return Ok(()),
            };
            // Serialize the file check and write with session removal. Newly saved
            // sessions might not be indexed yet, so check the file, not the index.
            let scan = session_api::lock_session_index(runtime, project_id).await;
            if super::saved_session_fingerprint(runtime, project_id, &session_path).await
                != Some(fingerprint)
            {
                return Ok(());
            }
            let project = project_id.to_owned();
            let session_id = result.session_id.clone();
            let stored = tokio::task::spawn_blocking(move || {
                let _scan = scan;
                storage::put_saved_next_prompt(
                    &storage::open_with_paths(&paths)?,
                    &project,
                    &result.session_id,
                    result.revision,
                    &storage::SavedNextPromptRecord {
                        session_path,
                        fingerprint,
                        suggestion: SavedNextPrompt {
                            request_id: result.request_id,
                            unavailable: text.is_none(),
                            text,
                        },
                    },
                )
            })
            .await
            .map_err(|error| error.to_string())??;
            if stored {
                super::notify(runtime, project_id, session_id);
            }
        }
    }
    Ok(())
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty()
        && text.encode_utf16().count() <= 160
        && !text.chars().any(|ch| {
            ch.is_control()
                || matches!(ch, '`' | '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        })
}
