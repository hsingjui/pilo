use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Duration;

use pilo_domain::{NextPromptRequest, NextPromptSettings, SavedNextPrompt};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::{mpsc, watch};

use crate::{
    Runtime, events::RuntimeEvent, session_api, session_history::PredictionFingerprint, storage,
};

pub(super) const REQUEST_PREFIX: &str = "pilo-host-next-prompt-";
static REQUEST_SEQUENCE: AtomicU64 = AtomicU64::new(0);

enum Work {
    Settled(u64, bool),
    State(u64, Value),
    Result(u64, PredictionResult),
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
        unavailable: bool,
    },
    Result {
        request: NextPromptRequest,
        session_path: String,
        fingerprint: PredictionFingerprint,
    },
}

#[derive(Default)]
struct Invalidation {
    epoch: u64,
    clear: Option<(u64, String)>,
}

#[derive(Clone)]
pub(crate) struct NextPromptObserver {
    work: mpsc::Sender<(u64, Work)>,
    invalidation: Arc<watch::Sender<Invalidation>>,
    closed: Arc<AtomicBool>,
    can_predict: bool,
    unavailable: Arc<AtomicBool>,
}

impl NextPromptObserver {
    pub(crate) fn new(
        runtime: &Runtime,
        project_id: String,
        session_key: String,
        closed: Arc<AtomicBool>,
        can_predict: bool,
    ) -> Self {
        let (work, mut receive) = mpsc::channel(32);
        let (invalidation, mut resets) = watch::channel(Invalidation::default());
        let runtime = runtime.downgrade();
        let stopped = Arc::clone(&closed);
        tokio::spawn(async move {
            let mut pending = None;
            let mut seen = 0;
            loop {
                let work = tokio::select! {
                    biased;
                    changed = resets.changed() => {
                        if changed.is_err() { break; }
                        None
                    }
                    work = receive.recv() => {
                        let Some(work) = work else { break; };
                        Some(work)
                    }
                };
                let Ok(runtime) = runtime.upgrade() else {
                    break;
                };
                let (epoch, clear) = {
                    let latest = resets.borrow_and_update();
                    (
                        latest.epoch,
                        latest
                            .clear
                            .as_ref()
                            .filter(|(at, _)| *at > seen)
                            .map(|(_, path)| path.clone()),
                    )
                };
                if seen != epoch {
                    pending = None;
                    seen = epoch;
                }
                if let Some(path) = clear
                    && let Err(error) = clear_saved(&runtime, &project_id, path).await
                {
                    log::warn!(target: "next-prompt", "could not clear saved prediction: {error}");
                }
                let Some((at, work)) = work.filter(|(at, _)| *at == epoch) else {
                    continue;
                };
                let latest = resets.clone();
                let closed = Arc::clone(&stopped);
                let is_current =
                    move || !closed.load(Ordering::Acquire) && latest.borrow().epoch == at;
                if is_current()
                    && let Err(error) = apply(
                        &runtime,
                        &project_id,
                        &session_key,
                        &mut pending,
                        work,
                        is_current,
                    )
                    .await
                {
                    log::warn!(target: "next-prompt", "could not update saved prediction: {error}");
                }
            }
        });
        Self {
            work,
            invalidation: Arc::new(invalidation),
            closed,
            can_predict,
            unavailable: Arc::new(AtomicBool::new(false)),
        }
    }

    fn enqueue(&self, work: Work) {
        if self.closed.load(Ordering::Acquire) {
            return;
        }
        let epoch = self.invalidation.borrow().epoch;
        if let Err(mpsc::error::TrySendError::Full(_)) = self.work.try_send((epoch, work)) {
            log::warn!(target: "next-prompt", "prediction event queue is full");
        }
    }

    pub(crate) fn started(&self, session_path: Option<String>) {
        // A new turn must invalidate even if the bounded result queue is full.
        self.invalidation.send_modify(|latest| {
            latest.epoch += 1;
            if let Some(path) = session_path {
                latest.clear = Some((latest.epoch, path));
            }
        });
    }

    pub(crate) fn settled(&self, generation: u64) {
        if self.can_predict {
            self.enqueue(Work::Settled(
                generation,
                self.unavailable.load(Ordering::Acquire),
            ));
        }
    }

    /// Returns true for private results that must not enter the client replay buffer.
    pub(crate) fn observe(&self, event: &RuntimeEvent, path: &Mutex<Option<String>>) -> bool {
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
                && request.widget_key.as_deref() == Some(pilo_protocol::markers::NEXT_PROMPT) =>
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
            RuntimeEvent::ExtensionUiRequest { request, .. }
                if request.method == "setWidget"
                    && request.widget_key.as_deref()
                        == Some(pilo_protocol::markers::NEXT_PROMPT_READY) =>
            {
                self.unavailable.store(
                    matches!(request.widget_lines.as_deref(), Some([line]) if line == "unavailable"),
                    Ordering::Release,
                );
            }
            RuntimeEvent::CompactionStart { .. }
            | RuntimeEvent::PiReattached { active: true, .. }
            | RuntimeEvent::PiReattached {
                compacting: true, ..
            } => {
                self.started(
                    path.lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .clone(),
                );
            }
            RuntimeEvent::PiReattached { .. }
            | RuntimeEvent::RuntimeError { .. }
            | RuntimeEvent::ProcessState {
                state:
                    crate::events::PiProcessState::Stopped | crate::events::PiProcessState::Failed,
                ..
            } => self.started(None),
            _ => {}
        }
        false
    }
}

async fn clear_saved(runtime: &Runtime, project_id: &str, path: String) -> Result<(), String> {
    let paths = runtime.paths.clone();
    let project = project_id.to_owned();
    let removed = tokio::task::spawn_blocking(move || {
        storage::clear_next_prompts_for_path(&storage::open_with_paths(&paths)?, &project, &path)
    })
    .await
    .map_err(|error| error.to_string())??;
    for session_id in removed {
        super::notify(runtime, project_id, session_id);
    }
    Ok(())
}

async fn apply(
    runtime: &Runtime,
    project_id: &str,
    session_key: &str,
    pending: &mut Option<Pending>,
    work: Work,
    is_current: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<(), String> {
    match work {
        Work::Settled(generation, unavailable) => {
            let paths = runtime.paths.clone();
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
            if let Some(settings) = settings.filter(|settings| settings.enabled && is_current()) {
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
                        unavailable,
                    });
                }
            }
        }
        Work::State(generation, message) => {
            let response_id = message["id"].as_str().unwrap_or_default();
            let Some(Pending::State { id, settings, unavailable, .. }) = pending.take_if(|p| {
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
                super::saved_session_fingerprint(runtime, project_id, session_path, None).await?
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
            if !is_current() {
                return Ok(());
            }
            if unavailable {
                return save_result(
                    runtime,
                    project_id,
                    session_path.to_owned(),
                    fingerprint,
                    request,
                    None,
                    is_current,
                )
                .await;
            }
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
            let Some(Pending::Result { session_path, fingerprint, request }) = pending.take_if(|p| {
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
            save_result(
                runtime,
                project_id,
                session_path,
                fingerprint,
                request,
                text,
                is_current,
            )
            .await?;
        }
    }
    Ok(())
}

async fn save_result(
    runtime: &Runtime,
    project_id: &str,
    session_path: String,
    fingerprint: PredictionFingerprint,
    request: NextPromptRequest,
    text: Option<String>,
    is_current: impl Fn() -> bool + Clone + Send + 'static,
) -> Result<(), String> {
    // Serialize the file check and write with removal; new files may not be indexed yet.
    let scan = session_api::lock_session_index(runtime, project_id).await;
    if !is_current() {
        return Ok(());
    }
    let Some(fingerprint) =
        super::saved_session_fingerprint(runtime, project_id, &session_path, Some(fingerprint))
            .await?
    else {
        return Ok(());
    };
    let project = project_id.to_owned();
    let paths = runtime.paths.clone();
    let session_id = request.session_id.clone();
    let can_store = is_current.clone();
    let stored = tokio::task::spawn_blocking(move || -> Result<bool, String> {
        let _scan = scan;
        let db = storage::open_with_paths(&paths)?;
        if !can_store() {
            return Ok(false);
        }
        let stored = storage::put_saved_next_prompt(
            &db,
            &project,
            &request.session_id,
            request.revision,
            &storage::SavedNextPromptRecord {
                session_path,
                fingerprint,
                suggestion: SavedNextPrompt {
                    request_id: request.request_id.clone(),
                    unavailable: text.is_none(),
                    text,
                },
            },
        )?;
        if stored && !can_store() {
            storage::dismiss_saved_next_prompt(
                &db,
                &project,
                &request.session_id,
                &request.request_id,
            )?;
            return Ok(false);
        }
        Ok(stored)
    })
    .await
    .map_err(|error| error.to_string())??;
    if stored && is_current() {
        super::notify(runtime, project_id, session_id);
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
