//! Session operations for scripted callers (the `pilo` CLI over local IPC).
//!
//! Sessions are addressed by project plus Pi session ID, CLI alias, or runtime session key,
//! never by a JSONL path. Writes report explicit rejections (`conflict`) apart
//! from results that may or may not have taken effect (`outcome_unknown`).

use std::{
    collections::HashMap,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use pilo_domain::{
    ConnectionKind, ModelScopeThinkingLevel, SessionIndexEntry, SessionUiStateUpdate,
};
use serde_json::{Value, json};

use crate::{
    Runtime, TranscriptWindow,
    chat_service::{self, ChatSessionRequest},
    chat_sessions::{ChatSessionState, PiCommandError, same_session_file},
    events::{
        EventBatch, EventQueueLimits, PiProcessState, RuntimeEvent, turn_projection::TurnLive,
    },
    host_api::{ErrorCode, HostApiError},
    project, runtime_api, session_api, storage,
};

static SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) const MAX_MESSAGE_BYTES: usize = 64 * 1024;
const DEFAULT_PAGE: usize = 50;
const MAX_PAGE: usize = 100;
/// Tail of the transcript searched for the last assistant message.
const STATUS_MESSAGE_WINDOW: usize = 32;

/// A session resolved inside one project.
pub(crate) struct Target {
    pub key: String,
    pi_session_id: Option<String>,
    temporary: bool,
    pub entry: Option<SessionIndexEntry>,
    pub state: Option<ChatSessionState>,
}

impl Target {
    pub fn session_id(&self) -> String {
        self.entry
            .as_ref()
            .map(|entry| entry.pi_session_id.clone())
            .or_else(|| self.pi_session_id.clone())
            .unwrap_or_else(|| self.key.clone())
    }

    fn path(&self) -> Option<&str> {
        if self.temporary {
            return None;
        }
        self.entry
            .as_ref()
            .map(|entry| entry.session_path.as_str())
            .or_else(|| self.state.as_ref()?.session_path.as_deref())
    }

    fn saved(&self) -> Result<&SessionIndexEntry, HostApiError> {
        if self.temporary {
            return Err(conflict("temporary sessions are not saved"));
        }
        self.entry
            .as_ref()
            .ok_or_else(|| conflict("session is not indexed yet"))
    }
}

fn conflict(message: impl Into<String>) -> HostApiError {
    HostApiError::new(ErrorCode::Conflict, message)
}

pub(crate) fn command_error(error: PiCommandError) -> HostApiError {
    match error {
        PiCommandError::NotAccepted(message) => conflict(message),
        PiCommandError::OutcomeUnknown(message) => {
            HostApiError::new(ErrorCode::OutcomeUnknown, message)
        }
    }
}

async fn runtime_states(runtime: &Runtime, project: &str) -> Vec<ChatSessionState> {
    runtime
        .chat_sessions
        .persistent_states()
        .await
        .into_iter()
        .filter(|state| state.project_id == project && !is_fork_helper(state))
        .collect()
}

async fn require_project(runtime: &Runtime, project: &str) -> Result<(), HostApiError> {
    project::get_async(runtime, project)
        .await
        .map(|_| ())
        .map_err(HostApiError::not_found)
}

pub(crate) async fn resolve(
    runtime: &Runtime,
    project: &str,
    id: &str,
) -> Result<Target, HostApiError> {
    require_project(runtime, project).await?;
    if id.trim().is_empty() {
        return Err(HostApiError::invalid("session ID is required"));
    }
    let key_id = serde_json::from_str::<[String; 2]>(id)
        .ok()
        .filter(|[owner, _]| owner == project)
        .map_or_else(|| id.to_owned(), |[_, id]| id);
    if is_cli_session_id(&key_id) {
        let key = chat_key(project, &key_id);
        if let Some(state) = runtime.chat_sessions.temporary_state(&key).await
            && state.project_id == project
        {
            return Ok(Target {
                key,
                pi_session_id: Some(key_id),
                temporary: true,
                entry: None,
                state: Some(state),
            });
        }
    }
    let states = runtime_states(runtime, project).await;
    let (entries, alias, binding) = runtime
        .db
        .read({
            let project = project.to_owned();
            move |db| {
                Ok((
                    storage::list_sessions(db, &project)?,
                    storage::cli_session_alias(db, &project, &key_id)?,
                    storage::draft_binding(db, &project, &key_id)?,
                ))
            }
        })
        .await
        .map_err(HostApiError::internal)?;
    let short_key = chat_key(project, id);
    let alias_key = alias
        .as_ref()
        .map(|(request, _)| chat_key(project, request));
    let input_state = states.iter().find(|state| {
        state.session_key == id
            || state.session_key == short_key
            || alias_key.as_ref() == Some(&state.session_key)
            || binding
                .as_ref()
                .is_some_and(|binding| binding.session_key == state.session_key)
    });
    let entry = if let Some(state) = input_state.filter(|state| state.session_path.is_some()) {
        entries
            .iter()
            .find(|entry| owns_file(state, &entry.session_path))
    } else {
        entries.iter().find(|entry| {
            entry.pi_session_id == id
                || chat_key(project, &entry.pi_session_id) == id
                || alias
                    .as_ref()
                    .is_some_and(|(_, pi_id)| &entry.pi_session_id == pi_id)
                || binding
                    .as_ref()
                    .is_some_and(|binding| entry.pi_session_id == binding.pi_session_id)
        })
    };
    let state = input_state.or_else(|| {
        entry.and_then(|entry| {
            let canonical_key = chat_key(project, &entry.pi_session_id);
            states.iter().find(|state| {
                owns_file(state, &entry.session_path)
                    || (state.session_path.is_none() && state.session_key == canonical_key)
            })
        })
    });
    let key = state
        .map(|state| state.session_key.clone())
        .or_else(|| {
            binding
                .as_ref()
                .filter(|_| entry.is_some())
                .map(|binding| binding.session_key.clone())
        })
        .or_else(|| entry.map(|entry| chat_key(project, &entry.pi_session_id)))
        .ok_or_else(|| HostApiError::not_found("session not found in the specified project"))?;
    Ok(Target {
        key,
        pi_session_id: alias
            .map(|(_, pi_id)| pi_id)
            .or_else(|| binding.map(|binding| binding.pi_session_id)),
        temporary: false,
        entry: entry.cloned(),
        state: state.cloned(),
    })
}

pub(crate) async fn get(runtime: &Runtime, project: &str, id: &str) -> Result<Value, HostApiError> {
    let target = resolve(runtime, project, id).await?;
    Ok(json!({
        "sessionId": target.session_id(),
        "sessionKey": target.key,
        "saved": target.entry,
        "runtime": target.state,
    }))
}

pub(crate) async fn page(
    runtime: &Runtime,
    project: &str,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<Value, HostApiError> {
    require_project(runtime, project).await?;
    let offset = offset.unwrap_or(0);
    let limit = limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    let entries = session_api::session_refresh_unwatched(runtime, project.to_owned())
        .await
        .map_err(HostApiError::internal)?;
    let total = entries.len();
    let next = offset.saturating_add(limit);
    let saved: Vec<_> = entries.into_iter().skip(offset).take(limit).collect();
    let temporary: Vec<_> = runtime
        .chat_sessions
        .temporary_states(project)
        .await
        .into_iter()
        .filter_map(|state| {
            let [_, id] = serde_json::from_str::<[String; 2]>(&state.session_key).ok()?;
            is_cli_session_id(&id).then(|| {
                json!({
                    "sessionId": id,
                    "sessionKey": state.session_key,
                    "saved": null,
                    "runtime": state,
                })
            })
        })
        .collect();
    Ok(json!({
        "saved": saved,
        "runtime": runtime_states(runtime, project).await,
        "temporary": temporary,
        "total": total,
        "nextOffset": (next < total).then_some(next),
    }))
}

/// Reads a bounded page of the saved transcript without starting Pi.
pub(crate) async fn history(
    runtime: &Runtime,
    target: &Target,
    project: &str,
    start_message: Option<usize>,
    message_limit: Option<usize>,
) -> Result<Vec<u8>, HostApiError> {
    if target.temporary {
        return Err(conflict("temporary sessions have no saved history"));
    }
    let path = target
        .path()
        .ok_or_else(|| conflict("the session has not been saved yet"))?;
    session_api::read_session_history(
        runtime,
        project.to_owned(),
        path.to_owned(),
        None,
        None,
        start_message,
        Some(message_limit.unwrap_or(24).clamp(1, MAX_PAGE)),
        None,
    )
    .await
}

pub(crate) struct CreateOptions {
    pub title: Option<String>,
    pub model: Option<String>,
    pub thinking_level: Option<ModelScopeThinkingLevel>,
    pub temporary: bool,
}

/// Starts a new session and returns once Pi accepted its first prompt.
pub(crate) async fn create(
    runtime: &Runtime,
    project: String,
    session_id: String,
    message: String,
    options: CreateOptions,
) -> Result<Value, HostApiError> {
    require_project(runtime, &project).await?;
    validate_message(&message)?;
    if let Some(title) = &options.title {
        validate_title(title)?;
    }
    let model = options.model.as_deref().map(parse_model).transpose()?;
    let thinking_level = json!(options.thinking_level);
    let temporary = options.temporary;
    validate_new_session_id(&session_id)?;
    let key = chat_key(&project, &session_id);
    let duplicate = || conflict("session ID is already in use; generate a new one");
    let _reservation = runtime
        .chat_sessions
        .reserve_cli_create(&key)
        .await
        .ok_or_else(duplicate)?;
    if resolve(runtime, &project, &session_id).await.is_ok() {
        return Err(duplicate());
    }
    let started = if temporary {
        // --no-session already starts a new in-memory session. Don't send new_session.
        chat_service::prepare(
            runtime,
            runtime.events.clone(),
            ChatSessionRequest {
                project_id: project.clone(),
                session_key: key.clone(),
                session_path: None,
                no_session: true,
                extensions: Vec::new(),
                builtin_extensions: Vec::new(),
            },
        )
        .await
    } else {
        start(runtime, project.clone(), key.clone(), None).await
    };
    started
        .map_err(|error| HostApiError::invalid(format!("{error}; first message was not sent")))?;

    let setup = async {
        let _policy = runtime.pi_resource_policy.read().await;
        if let Some((provider, id)) = model {
            call(
                runtime,
                &key,
                json!({"type": "set_model", "provider": provider, "modelId": id}),
                false,
            )
            .await
            .map_err(command_error)?;
        }
        if !thinking_level.is_null() {
            call(
                runtime,
                &key,
                json!({"type": "set_thinking_level", "level": thinking_level}),
                false,
            )
            .await
            .map_err(command_error)?;
        }
        let state = call(runtime, &key, json!({"type": "get_state"}), false)
            .await
            .map_err(command_error)?;
        if let Some((provider, id)) = model
            && (state["model"]["provider"].as_str() != Some(provider)
                || state["model"]["id"].as_str() != Some(id))
        {
            return Err(conflict(format!("Pi did not select model {provider}/{id}")));
        }
        if !thinking_level.is_null() && state["thinkingLevel"] != thinking_level {
            return Err(conflict(format!(
                "Pi did not apply thinking level {thinking_level} (effective: {})",
                state["thinkingLevel"]
            )));
        }
        if let Some(title) = &options.title {
            call(
                runtime,
                &key,
                json!({"type": "set_session_name", "name": title}),
                false,
            )
            .await
            .map_err(command_error)?;
        }
        if temporary {
            return Ok(session_id.clone());
        }
        let pi_session_id = state["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| HostApiError::internal("Pi did not report a session ID"))?
            .to_owned();
        runtime
            .db
            .write({
                let project = project.clone();
                let pi_session_id = pi_session_id.clone();
                let request_id = session_id.clone();
                move |db| {
                    storage::insert_cli_session_alias(db, &project, &request_id, &pi_session_id)
                }
            })
            .await
            .map_err(HostApiError::internal)?;
        Ok(pi_session_id)
    }
    .await;
    let resolved_id = match setup {
        Ok(id) => id,
        Err(error) => {
            if let Err(stop_error) = runtime
                .chat_sessions
                .stop(&key, Some("cli_create_failed"))
                .await
            {
                log::warn!("could not stop Pi after session setup failed: {stop_error}");
            }
            return Err(conflict(format!(
                "{}; first message was not sent",
                error.message
            )));
        }
    };
    if !temporary && let Err(error) = session_api::session_watch_start(runtime, project).await {
        log::warn!("failed to watch the project of a CLI-created session: {error}");
    }
    let disposition = match send_prompt(runtime, &key, message, temporary).await {
        Ok(disposition) => disposition,
        // Pi explicitly refused: reclaim the process this call started.
        Err(PiCommandError::NotAccepted(message)) => {
            if let Err(stop_error) = runtime
                .chat_sessions
                .stop(&key, Some("cli_create_failed"))
                .await
            {
                return Err(HostApiError::new(
                    ErrorCode::OutcomeUnknown,
                    format!("session {key}: {message}; could not confirm Pi stopped: {stop_error}"),
                ));
            }
            return Err(conflict(message));
        }
        // Unknown outcome: keep the session so the caller can query it by key.
        Err(error @ PiCommandError::OutcomeUnknown(_)) => {
            let error = command_error(error);
            return Err(HostApiError::new(
                error.code,
                format!("session {key}: {}", error.message),
            ));
        }
    };
    let state = runtime.chat_sessions.state(&key).await;
    Ok(json!({
        "sessionId": resolved_id,
        "requestId": session_id,
        "sessionKey": key,
        "temporary": temporary,
        "accepted": true,
        "disposition": disposition,
        "runtime": state,
    }))
}

/// Sends a prompt to an idle session, resuming a saved one; busy targets are refused.
pub(crate) async fn send(
    runtime: &Runtime,
    project: &str,
    id: &str,
    message: String,
    client_request_id: Option<String>,
) -> Result<Value, HostApiError> {
    validate_message(&message)?;
    let target = resolve(runtime, project, id).await?;
    let running = target
        .state
        .as_ref()
        .is_some_and(|state| state.initialized && state.snapshot.state == PiProcessState::Running);
    if !running {
        if target.temporary {
            return Err(conflict(
                "temporary session is not running; it cannot be resumed",
            ));
        }
        let path = target
            .path()
            .ok_or_else(|| conflict("the session has not been saved yet"))?;
        start(
            runtime,
            project.to_owned(),
            target.key.clone(),
            Some(path.to_owned()),
        )
        .await
        .map_err(HostApiError::invalid)?;
    }
    let disposition = match client_request_id {
        // A retry with the same request id gets the first reply; Pi sees the prompt once.
        Some(client_request_id) => {
            let request = crate::chat_queue::request_key(&target.key, &client_request_id)
                .map_err(HostApiError::invalid)?;
            let (runtime_task, key, temporary) =
                (runtime.clone(), target.key.clone(), target.temporary);
            runtime
                .chat_sessions
                .queues()
                .confirmed(&request, async move {
                    send_prompt(&runtime_task, &key, message, temporary).await
                })
                .await
        }
        None => send_prompt(runtime, &target.key, message, target.temporary).await,
    }
    .map_err(command_error)?;
    Ok(json!({"sessionKey": target.key, "accepted": true, "disposition": disposition}))
}

/// Interrupts the current turn; the managed Pi process keeps running.
pub(crate) async fn abort(
    runtime: &Runtime,
    project: &str,
    id: &str,
) -> Result<Value, HostApiError> {
    let target = resolve(runtime, project, id).await?;
    target
        .state
        .as_ref()
        .filter(|state| state.snapshot.state == PiProcessState::Running)
        .ok_or_else(|| conflict("session is not running"))?;
    let _policy = runtime.pi_resource_policy.read().await;
    call(runtime, &target.key, json!({"type": "abort"}), false)
        .await
        .map_err(command_error)?;
    Ok(json!({"sessionKey": target.key, "abortRequested": true}))
}

/// Closes the managed Pi process and keeps the saved history.
pub(crate) async fn stop(
    runtime: &Runtime,
    project: &str,
    id: &str,
) -> Result<Value, HostApiError> {
    let target = resolve(runtime, project, id).await?;
    let was_running = target.state.is_some();
    if was_running {
        runtime_api::chat_session_stop(runtime, target.key.clone(), Some("cli".to_owned()))
            .await
            .map_err(HostApiError::internal)?;
    }
    Ok(json!({"sessionKey": target.key, "stopped": true, "wasRunning": was_running}))
}

pub(crate) async fn update(
    runtime: &Runtime,
    project: &str,
    id: &str,
    title: Option<String>,
    pinned: Option<bool>,
) -> Result<SessionIndexEntry, HostApiError> {
    if let Some(title) = &title {
        validate_title(title)?;
    } else if pinned.is_none() {
        return Err(HostApiError::invalid(
            "session update requires title or pinned",
        ));
    }
    let entry = resolve(runtime, project, id).await?.saved()?.clone();
    let update = SessionUiStateUpdate {
        pinned,
        title_override: title.map(Some),
        ..Default::default()
    };
    set_ui_state(runtime, entry, update).await
}

async fn set_ui_state(
    runtime: &Runtime,
    entry: SessionIndexEntry,
    update: SessionUiStateUpdate,
) -> Result<SessionIndexEntry, HostApiError> {
    let project = entry.project_id.clone();
    let updated = runtime
        .db
        .write(move |db| {
            let transaction = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|error| error.to_string())?;
            storage::get_session(&transaction, &entry.session_path, Some(&entry.project_id))?
                .ok_or("session is no longer indexed")?;
            let updated = storage::update_session_ui_state(
                &transaction,
                &entry.session_path,
                &update,
                Some(&entry.project_id),
            )?;
            transaction.commit().map_err(|error| error.to_string())?;
            Ok(updated)
        })
        .await
        .map_err(HostApiError::internal)?;
    session_api::publish_sessions_indexed(runtime, project);
    Ok(updated)
}

/// Moves the saved session to the trash through the connection's safe path.
/// A session still owned by a managed Pi process is refused, not stopped.
pub(crate) async fn trash(
    runtime: &Runtime,
    project: &str,
    id: &str,
) -> Result<Value, HostApiError> {
    let target = resolve(runtime, project, id).await?;
    let entry = target.saved()?;
    let result = session_api::remove_saved_session(
        runtime,
        project.to_owned(),
        entry.session_path.clone(),
        true,
    )
    .await
    .map_err(conflict)?;
    Ok(json!({"sessionKey": target.key, "deleted": true, "result": result}))
}

/// `session.status`'s `state`: one value from the Host runtime's process
/// lifecycle and its turn/compaction flags. A compaction wins over an open turn,
/// and a starting Pi counts as running because it may already own a prompt.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SessionRunState {
    NotRunning,
    Error,
    Compacting,
    Running,
    Idle,
}

impl SessionRunState {
    fn of(state: Option<&ChatSessionState>) -> Self {
        let Some(state) = state else {
            return Self::NotRunning;
        };
        match state.snapshot.state {
            PiProcessState::Stopped | PiProcessState::Stopping => Self::NotRunning,
            PiProcessState::Failed => Self::Error,
            _ if state.compacting => Self::Compacting,
            PiProcessState::Starting => Self::Running,
            PiProcessState::Running if state.active_turn => Self::Running,
            PiProcessState::Running => Self::Idle,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::NotRunning => "not_running",
            Self::Error => "error",
            Self::Compacting => "compacting",
            Self::Running => "running",
            Self::Idle => "idle",
        }
    }

    /// A Pi process holds the session, so its transcript snapshot is worth reading.
    fn has_live_process(self) -> bool {
        matches!(self, Self::Compacting | Self::Running | Self::Idle)
    }
}

/// A one-shot status read. It never starts Pi or subscribes to events.
pub(crate) async fn status(
    runtime: &Runtime,
    project: &str,
    id: &str,
) -> Result<Value, HostApiError> {
    let target = resolve(runtime, project, id).await?;
    let session_id = target.session_id();
    let process = target.state.as_ref().map(|state| state.snapshot.state);
    let state = SessionRunState::of(target.state.as_ref());
    let mut turn = Value::Null;
    let mut running_tools = Value::Null;
    let mut last_assistant = None;
    if state.has_live_process()
        && let Ok(snapshot) = runtime
            .chat_transcript_snapshot(
                &target.key,
                TranscriptWindow {
                    start_message: None,
                    message_limit: Some(STATUS_MESSAGE_WINDOW),
                    include_message_index: false,
                },
            )
            .await
    {
        (turn, running_tools) = match &snapshot.live {
            TurnLive::Idle => (json!("idle"), json!([])),
            TurnLive::Active { events } => (json!("active"), json!(running_tool_names(events))),
            TurnLive::Truncated => (json!("truncated"), Value::Null),
        };
        last_assistant = last_assistant_message(&snapshot.history);
    }
    if target.temporary && process == Some(PiProcessState::Running) {
        let _policy = runtime.pi_resource_policy.read().await;
        if let Ok(reply) = call(
            runtime,
            &target.key,
            json!({"type": "get_last_assistant_text"}),
            false,
        )
        .await
        {
            last_assistant = reply["text"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
                .map(str::to_owned);
        }
    }
    if last_assistant.is_none()
        && target.path().is_some()
        && let Ok(bytes) =
            history(runtime, &target, project, None, Some(STATUS_MESSAGE_WINDOW)).await
        && let Ok(history) = serde_json::from_slice::<Value>(&bytes)
    {
        last_assistant = last_assistant_message(&history);
    }
    Ok(json!({
        "sessionId": session_id,
        "state": state.as_str(),
        "turn": turn,
        "runningTools": running_tools,
        "lastAssistantMessage": last_assistant,
    }))
}

fn running_tool_names(events: &[std::sync::Arc<RuntimeEvent>]) -> Vec<String> {
    let mut started: Vec<(String, String)> = Vec::new();
    let mut ended: HashMap<String, ()> = HashMap::new();
    for event in events {
        match event.as_ref() {
            RuntimeEvent::ToolExecutionStart {
                tool_call_id,
                tool_name,
                ..
            } => started.push((tool_call_id.clone(), tool_name.clone())),
            RuntimeEvent::ToolExecutionEnd { tool_call_id, .. } => {
                ended.insert(tool_call_id.clone(), ());
            }
            _ => {}
        }
    }
    started
        .into_iter()
        .filter(|(id, _)| !ended.contains_key(id))
        .map(|(_, name)| name)
        .collect()
}

/// The text of the last assistant message in a history window or transcript cut.
fn last_assistant_message(history: &Value) -> Option<String> {
    let events = history
        .get("events")
        .or_else(|| history.get("history")?.get("events"))?
        .as_array()?;
    let mut last = None;
    let mut current: Option<String> = None;
    let mut commit = |current: &mut Option<String>| {
        if let Some(text) = current.take().filter(|text| !text.trim().is_empty()) {
            last = Some(text);
        }
    };
    for event in events {
        match event.get("type").and_then(Value::as_str) {
            Some("assistant_message_start") => {
                commit(&mut current);
                current = Some(String::new());
            }
            Some("assistant_text_delta") => {
                if let (Some(text), Some(delta)) =
                    (current.as_mut(), event.get("delta").and_then(Value::as_str))
                {
                    text.push_str(delta);
                }
            }
            Some("user_message_start") => commit(&mut current),
            _ => {}
        }
    }
    commit(&mut current);
    last
}

const NEW_SESSION_ID_PREFIX: &str = "cli-";

fn validate_new_session_id(id: &str) -> Result<(), HostApiError> {
    if is_cli_session_id(id) {
        Ok(())
    } else {
        Err(HostApiError::invalid(
            "sessionId must be 'cli-' followed by 32 lowercase hex digits",
        ))
    }
}

pub(crate) fn is_cli_session_id(id: &str) -> bool {
    let hex = id.strip_prefix(NEW_SESSION_ID_PREFIX).unwrap_or_default();
    hex.len() == 32
        && hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Whether `key` is the runtime key of a session the CLI created.
pub(crate) fn is_cli_session_key(key: &str) -> bool {
    serde_json::from_str::<[String; 2]>(key).is_ok_and(|[_, id]| is_cli_session_id(&id))
}

fn chat_key(project: &str, id: &str) -> String {
    json!([project, id]).to_string()
}

pub(crate) fn owns_file(state: &ChatSessionState, path: &str) -> bool {
    let local_windows = cfg!(windows)
        && state
            .snapshot
            .connection
            .as_ref()
            .is_some_and(|connection| matches!(connection.kind, ConnectionKind::Local));
    state
        .session_path
        .as_deref()
        .is_some_and(|candidate| same_session_file(candidate, path, local_windows))
}

fn is_fork_helper(state: &ChatSessionState) -> bool {
    serde_json::from_str::<[String; 2]>(&state.session_key)
        .is_ok_and(|[_, id]| id.starts_with("fork-runtime-"))
}

pub(crate) fn validate_message(message: &str) -> Result<(), HostApiError> {
    let text = message.trim();
    if text.is_empty() || text.starts_with('/') || message.len() > MAX_MESSAGE_BYTES {
        return Err(HostApiError::invalid(
            "message must be non-empty plain text (no slash commands; up to 64 KiB)",
        ));
    }
    Ok(())
}

fn parse_model(model: &str) -> Result<(&str, &str), HostApiError> {
    model
        .split_once('/')
        .filter(|(provider, id)| {
            !provider.is_empty() && !id.is_empty() && !model.chars().any(char::is_whitespace)
        })
        .ok_or_else(|| HostApiError::invalid("model must be an exact provider/model-id"))
}

pub(crate) fn validate_title(title: &str) -> Result<(), HostApiError> {
    if title.trim().is_empty() || title.len() > 512 || title.chars().any(char::is_control) {
        return Err(HostApiError::invalid(
            "title must be non-empty single-line text (up to 512 bytes)",
        ));
    }
    Ok(())
}

async fn start(
    runtime: &Runtime,
    project: String,
    key: String,
    path: Option<String>,
) -> Result<crate::session_snapshot::PiSessionSnapshot, String> {
    runtime_api::chat_session_start(runtime, project, key, path, false, None, None).await
}

async fn send_prompt(
    runtime: &Runtime,
    key: &str,
    message: String,
    temporary: bool,
) -> Result<Value, PiCommandError> {
    runtime.chat_sessions.queues().wait_for_queue(key).await;
    let _policy = runtime.pi_resource_policy.read().await;
    let response = call(
        runtime,
        key,
        json!({"type": "prompt", "message": message}),
        true,
    )
    .await?;
    // Pi can start persisting a draft only after accepting its first prompt.
    // Request the new file identity even when no desktop chat pane is observing it.
    if !temporary {
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            call(runtime, key, json!({"type": "get_state"}), false),
        )
        .await;
    }
    Ok(response["disposition"].clone())
}

/// Sends one Pi RPC command and waits for its correlated response.
pub(crate) async fn call(
    runtime: &Runtime,
    key: &str,
    command: Value,
    require_idle: bool,
) -> Result<Value, PiCommandError> {
    call_inner(runtime, key, command, require_idle, None).await
}

/// Like `call`, but the command reaches Pi only while `alive` holds.
pub(crate) async fn call_while(
    runtime: &Runtime,
    key: &str,
    command: Value,
    alive: &(dyn Fn() -> bool + Sync),
) -> Result<Value, PiCommandError> {
    call_inner(runtime, key, command, false, Some(alive)).await
}

async fn call_inner(
    runtime: &Runtime,
    key: &str,
    mut command: Value,
    require_idle: bool,
    alive: crate::chat_sessions::Alive<'_>,
) -> Result<Value, PiCommandError> {
    let id = format!("pilo-cli-{}", SEQUENCE.fetch_add(1, Ordering::Relaxed));
    command["id"] = json!(id);
    let mut events = runtime.events.subscribe_events(EventQueueLimits {
        max_events: 256,
        max_bytes: 2 * 1024 * 1024,
    });
    let write = if require_idle {
        runtime
            .chat_sessions
            .send_when_idle(&runtime.db, key, command)
            .await
    } else if let Some(alive) = alive {
        runtime
            .chat_sessions
            .send_command_while(&runtime.db, key, command, alive)
            .await
    } else {
        runtime
            .chat_sessions
            .send_command(&runtime.db, key, command)
            .await
    };
    write.map_err(|error| match error {
        PiCommandError::OutcomeUnknown(message) => unknown_outcome(&message),
        error => error,
    })?;
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let EventBatch::Events(batch) = events.next_batch(64).await else {
                return Err(unknown_outcome("Pi response stream was interrupted"));
            };
            for event in batch {
                if event.event.session_key.as_deref() != Some(key) {
                    continue;
                }
                match &event.event.event {
                    RuntimeEvent::RpcMessage { message, .. }
                        if message["type"] == "response"
                            && message["id"].as_str() == Some(id.as_str()) =>
                    {
                        return match message["success"].as_bool() {
                            Some(true) => Ok(message["data"].clone()),
                            Some(false) => Err(PiCommandError::NotAccepted(
                                message["error"]
                                    .as_str()
                                    .unwrap_or("Pi rejected the command")
                                    .to_owned(),
                            )),
                            None => Err(unknown_outcome("Pi returned an invalid response")),
                        };
                    }
                    RuntimeEvent::ProcessState {
                        state: PiProcessState::Stopped | PiProcessState::Failed,
                        ..
                    } => {
                        return Err(unknown_outcome("Pi stopped before replying"));
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .map_err(|_| unknown_outcome("Pi response timed out"))?
}

fn unknown_outcome(message: &str) -> PiCommandError {
    PiCommandError::OutcomeUnknown(format!(
        "{message}; outcome is unknown; do not retry automatically"
    ))
}

#[cfg(test)]
#[path = "session_ops_tests.rs"]
mod tests;
