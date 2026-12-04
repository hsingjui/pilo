use super::PiloRuntime;
use serde_json::json;

use pilo_domain::{NextPromptModel, NextPromptRequest, NextPromptSettings, SavedNextPrompt};

mod observer;
pub(crate) use observer::NextPromptObserver;

use super::{
    Runtime, RuntimeEventBus,
    debug_trace::runtime_trace,
    events::{RuntimeEvent, RuntimeEventEnvelope},
    host_paths::HostPaths,
    pi_event_adapters::adapt_extension_ui_request,
    session_api, session_history, storage,
};

pub(crate) fn load(paths: &HostPaths, connection_id: &str) -> Result<NextPromptSettings, String> {
    storage::get_next_prompt_settings(&storage::open_with_paths(paths)?, connection_id)
}

pub(crate) fn save(
    paths: &HostPaths,
    events: &RuntimeEventBus,
    connection_id: &str,
    enabled: bool,
    model: Option<NextPromptModel>,
) -> Result<NextPromptSettings, String> {
    let settings = storage::set_next_prompt_settings(
        &storage::open_with_paths(paths)?,
        connection_id,
        enabled,
        model,
    )?;
    events.send(RuntimeEventEnvelope {
        session_key: None,
        project_id: None,
        timestamp_ms: None,
        images: Vec::new(),
        event: RuntimeEvent::NextPromptSettingsChanged {
            settings: settings.clone(),
        },
    });
    Ok(settings)
}

pub(crate) async fn request(
    paths: &HostPaths,
    runtime: &PiloRuntime,
    request: NextPromptRequest,
) -> Result<(), String> {
    if request.request_id.is_empty()
        || request.request_id.len() > 128
        || request.request_id.starts_with(observer::REQUEST_PREFIX)
        || !request
            .request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
        || request.session_id.is_empty()
        || request.session_id.len() > 256
        || request.session_key.len() > 4096
    {
        return Err("invalid next prompt request identity".to_owned());
    }
    let _policy = runtime.pi_resource_policy.read().await;
    // Look up an existing process only. Browsing history must never start Pi.
    let state = runtime
        .chat_sessions
        .state(&request.session_key)
        .await
        .ok_or_else(|| {
            runtime_trace(
                "next_prompt.reject",
                Some(&request.session_key),
                None,
                json!({ "requestId": request.request_id, "reason": "process_missing" }),
            );
            "prediction session is not running".to_owned()
        })?;
    let settings = {
        let db = storage::open_with_paths(paths)?;
        let project = storage::get_project(&db, &state.project_id)?
            .ok_or_else(|| "prediction project was not found".to_owned())?;
        storage::get_next_prompt_settings(&db, &project.connection.id)?
    };
    if !request.cancel && (!settings.enabled || settings.updated_at_ms != request.revision) {
        runtime_trace(
            "next_prompt.reject",
            Some(&request.session_key),
            None,
            json!({
                "requestId": request.request_id,
                "revision": request.revision,
                "reason": if settings.enabled { "revision_changed" } else { "disabled" },
            }),
        );
        return Err("prediction settings changed".to_owned());
    }
    send_command(runtime, &state.project_id, request, settings.model).await
}

async fn send_command(
    runtime: &PiloRuntime,
    project_id: &str,
    request: NextPromptRequest,
    model: Option<NextPromptModel>,
) -> Result<(), String> {
    // Cancellation identifies only its own request, even after settings change.
    let payload = json!({
        "requestId": request.request_id,
        "sessionId": request.session_id,
        "revision": request.revision,
        "model": model,
        "cancel": request.cancel,
    });
    runtime.chat_sessions.send_input_assistance(
        &request.session_key, project_id, request.generation, request.cancel,
        json!({ "id": format!("pilo-next-prompt-{}-{}", request.request_id, request.cancel), "type": "prompt", "message": format!("/pilo-next-prompt {payload}") }),
    ).await
}

pub fn next_prompt_settings_get(
    runtime: &Runtime,
    connection_id: String,
) -> Result<NextPromptSettings, String> {
    load(&runtime.paths, &connection_id)
}

pub fn next_prompt_settings_set(
    runtime: &Runtime,
    connection_id: String,
    enabled: bool,
    model: Option<NextPromptModel>,
) -> Result<NextPromptSettings, String> {
    save(
        &runtime.paths,
        &runtime.events,
        &connection_id,
        enabled,
        model,
    )
}

fn notify(runtime: &Runtime, project_id: &str, session_id: String) {
    // Replay carries only an invalidation; the text stays in the session record.
    for event in adapt_extension_ui_request(
        0,
        &json!({ "id": session_id, "method": "setWidget", "widgetKey": "pilo.next-prompt.changed.v1" }),
    ) {
        runtime.events.send(RuntimeEventEnvelope {
            project_id: Some(project_id.to_owned()),
            ..RuntimeEventEnvelope::global(event)
        });
    }
}

async fn saved_session_fingerprint(
    runtime: &Runtime,
    project_id: &str,
    session_path: &str,
    previous: Option<session_history::PredictionFingerprint>,
) -> Result<Option<session_history::PredictionFingerprint>, String> {
    let host = runtime.clone();
    let project_id = project_id.to_owned();
    let project = tokio::task::spawn_blocking(move || {
        session_api::session_runtime_project(&host, &project_id)
    })
    .await
    .map_err(|error| error.to_string())??;
    // The index can lag changes made by another Pi process; probe the file itself.
    session_history::prediction_fingerprint(&runtime.servers, &project, session_path, previous)
        .await
}

pub async fn next_prompt_get(
    runtime: &Runtime,
    project_id: String,
    session_id: String,
) -> Result<Option<SavedNextPrompt>, String> {
    validate_saved_identity(&session_id, None)?;
    let paths = runtime.paths.clone();
    let project = project_id.clone();
    let id = session_id.clone();
    let record = tokio::task::spawn_blocking(move || {
        storage::get_saved_next_prompt(&storage::open_with_paths(&paths)?, &project, &id)
    })
    .await
    .map_err(|error| error.to_string())??;
    let Some(record) = record else {
        return Ok(None);
    };
    if saved_session_fingerprint(
        runtime,
        &project_id,
        &record.session_path,
        Some(record.fingerprint),
    )
    .await?
    .is_some()
    {
        return Ok(Some(record.suggestion));
    }
    // A newer result might have arrived during the probe. Remove only this request.
    let paths = runtime.paths.clone();
    tokio::task::spawn_blocking(move || {
        storage::dismiss_saved_next_prompt(
            &storage::open_with_paths(&paths)?,
            &project_id,
            &session_id,
            &record.suggestion.request_id,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(None)
}

pub fn next_prompt_dismiss(
    runtime: &Runtime,
    project_id: String,
    session_id: String,
    request_id: String,
) -> Result<(), String> {
    validate_saved_identity(&session_id, Some(&request_id))?;
    if storage::dismiss_saved_next_prompt(
        &storage::open_with_paths(&runtime.paths)?,
        &project_id,
        &session_id,
        &request_id,
    )? {
        notify(runtime, &project_id, session_id);
    }
    Ok(())
}

fn validate_saved_identity(session_id: &str, request_id: Option<&str>) -> Result<(), String> {
    if session_id.is_empty()
        || session_id.len() > 256
        || request_id.is_some_and(|id| id.is_empty() || id.len() > 128)
    {
        return Err("invalid saved prediction identity".to_owned());
    }
    Ok(())
}

pub async fn next_prompt_request(
    runtime: &Runtime,
    request: NextPromptRequest,
) -> Result<(), String> {
    self::request(&runtime.paths, runtime, request).await
}
