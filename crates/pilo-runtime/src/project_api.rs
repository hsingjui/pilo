use super::{
    events::{RuntimeEvent, RuntimeEventEnvelope},
    git::{self, GitStatus},
    remote_fs::{self, FsEntry},
    terminal::TerminalInfo,
};
use std::{sync::Arc, time::Duration};

use pilo_domain::{Project, ProjectModelCache};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::{
    Runtime,
    host_api::ImageReadError,
    pi_oneshot::{OneshotEventSink, request},
    pi_workspace, project,
    server_pi::{PiLaunchOptions, ServerPiSession},
    storage,
};

pub async fn project_list(runtime: &Runtime) -> Result<Vec<Project>, String> {
    project::list(runtime).await
}

pub async fn project_open_in_app(
    runtime: &Runtime,
    id: String,
    app: super::project_opener::ProjectApp,
    path: Option<String>,
) -> Result<(), String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    super::project_opener::open(runtime, &project, app, path.as_deref()).await
}

pub async fn project_file_link_open(
    runtime: &Runtime,
    project_id: String,
    url: String,
    preview: bool,
) -> Result<Option<super::file_links::FileLinkPreview>, String> {
    let project = project::ready(runtime, &runtime.servers, &project_id).await?;
    super::file_links::open_file_link(runtime, &project, &url, preview).await
}

pub async fn project_model_scope_get(
    runtime: &Runtime,
    project_id: String,
) -> Result<pilo_domain::ProjectModelScope, String> {
    runtime
        .db
        .read(move |db| storage::get_project_model_scope(db, &project_id))
        .await
}

pub async fn project_model_scope_set(
    runtime: &Runtime,
    project_id: String,
    models: Option<Vec<pilo_domain::ProjectScopedModel>>,
) -> Result<pilo_domain::ProjectModelScope, String> {
    let events = runtime.events.clone();
    runtime
        .db
        .write(move |db| project::save_model_scope(db, &events, &project_id, models))
        .await
}

pub async fn project_model_cache_get(
    runtime: &Runtime,
    project_id: String,
) -> Result<Option<ProjectModelCache>, String> {
    runtime
        .db
        .read(move |db| storage::get_project_model_cache(db, &project_id))
        .await
}

/// Reads Pi's current catalog in the project's runtime without creating a chat.
pub(crate) async fn project_models_available(
    runtime: &Runtime,
    project_id: &str,
) -> Result<Vec<Value>, String> {
    let mut session = ServerPiSession::default();
    tokio::time::timeout(Duration::from_secs(35), async {
        let _policy = runtime.pi_resource_policy.read().await;
        let project = project::ready(runtime, &runtime.servers, project_id).await?;
        let profile = pi_workspace::resolve_checked_pi_runtime_with_paths(
            &runtime.paths,
            &runtime.db,
            &project,
            Vec::new(),
        )
        .await?;
        let (sender, mut receiver) = mpsc::unbounded_channel();
        session
            .spawn(
                Arc::clone(&runtime.servers),
                OneshotEventSink { sender },
                &profile.project,
                PiLaunchOptions {
                    no_session: true,
                    disable_builtin_tools: true,
                    disable_extension_discovery: profile.disable_extension_discovery,
                    disable_context_files: true,
                    builtin_extensions: profile.builtin_extensions,
                    ..PiLaunchOptions::default()
                },
            )
            .await?;
        let result = request(
            &session,
            &mut receiver,
            json!({"type": "get_available_models"}),
        )
        .await;
        let stopped = session.stop().await;
        let catalog = result?;
        stopped?;
        catalog["models"]
            .as_array()
            .ok_or_else(|| "Pi model catalog response is missing models".to_owned())?
            .iter()
            .map(|model| {
                let (Some(provider), Some(id)) = (model["provider"].as_str(), model["id"].as_str())
                else {
                    return Err("Pi model catalog contains a model without an identity".to_owned());
                };
                // Only expose display metadata, not provider URLs or request headers.
                Ok(json!({
                    "provider": provider,
                    "id": id,
                    "name": model["name"].as_str().unwrap_or(id),
                    "reasoning": model["reasoning"].as_bool().unwrap_or(false),
                }))
            })
            .collect()
    })
    .await
    .map_err(|_| "Project model catalog timed out".to_owned())?
}

pub async fn project_model_cache_list(runtime: &Runtime) -> Result<Vec<ProjectModelCache>, String> {
    runtime.db.read(storage::list_project_model_cache).await
}

// Keep the runtime arguments aligned with the existing command surface.
#[allow(clippy::too_many_arguments)]
pub async fn project_model_cache_set(
    runtime: &Runtime,
    project_id: String,
    models: Vec<serde_json::Value>,
    commands: Option<Vec<serde_json::Value>>,
    default_model: Option<serde_json::Value>,
    default_thinking_level: Option<String>,
    refreshed_at_ms: u64,
) -> Result<ProjectModelCache, String> {
    let cache = ProjectModelCache {
        project_id,
        models,
        commands,
        default_model,
        default_thinking_level,
        refreshed_at_ms,
    };
    runtime
        .db
        .write(move |db| save_model_cache(db, cache))
        .await
}

pub(crate) fn save_model_cache(
    db: &rusqlite::Connection,
    cache: ProjectModelCache,
) -> Result<ProjectModelCache, String> {
    storage::upsert_project_model_cache(db, &cache)?;
    Ok(cache)
}

pub async fn project_add(
    runtime: &Runtime,
    connection_id: String,
    path: String,
) -> Result<Project, String> {
    let project = project::add(runtime, &runtime.servers, connection_id, path).await?;
    runtime.chat_sessions.open_project(&project.id).await?;
    runtime.events.send(RuntimeEventEnvelope::global(
        RuntimeEvent::ConfigurationChanged,
    ));
    Ok(project)
}

pub async fn project_touch(runtime: &Runtime, id: String) -> Result<Project, String> {
    project::touch(runtime, id).await
}

pub async fn project_reorder(
    runtime: &Runtime,
    connection_id: String,
    project_ids: Vec<String>,
) -> Result<Vec<Project>, String> {
    project::reorder(runtime, connection_id, project_ids).await
}

pub async fn project_remove(runtime: &Runtime, id: String) -> Result<Vec<Project>, String> {
    if project::get_async(runtime, &id)
        .await?
        .is_default_workspace()
    {
        return Err(
            "The default workspace cannot be removed; hide it in the connection menu".to_owned(),
        );
    }
    runtime.chat_sessions.stop_project(&id).await?;
    let _scan = super::session_api::lock_session_index(runtime, &id).await;
    let projects = runtime
        .terminals
        .remove_project_and_close(&id, || project::remove(runtime, &id))
        .await?;
    runtime.events.sessions().remove_matching(|key| {
        serde_json::from_str::<[String; 2]>(key).is_ok_and(|[project, _]| project == id)
    });
    crate::session_watcher::SessionWatcherManager::stop(&runtime.session_watchers, &id).await;
    runtime.events.send(RuntimeEventEnvelope::global(
        RuntimeEvent::ConfigurationChanged,
    ));
    Ok(projects)
}

pub async fn project_git_status(runtime: &Runtime, id: String) -> Result<GitStatus, String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    git::status(&runtime.servers, &project).await
}

pub async fn project_git_diff(
    runtime: &Runtime,
    id: String,
    path: Option<String>,
    staged: bool,
) -> Result<String, String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    git::diff(&runtime.servers, &project, path.as_deref(), staged).await
}

pub async fn project_terminal_open(
    runtime: &Runtime,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalInfo, String> {
    project_terminal_open_for_owner(
        runtime,
        id,
        cols,
        rows,
        crate::terminal::TerminalOwner::Local,
    )
    .await
    .map_err(|error| error.message)
}

async fn verify_remote_terminal_owner(
    runtime: &Runtime,
    owner: &crate::terminal::TerminalOwner,
) -> Result<(), crate::host_api::HostApiError> {
    let crate::terminal::TerminalOwner::Device(device_id) = owner else {
        return Ok(());
    };
    let device_id = device_id.clone();
    let (enabled, active) = runtime
        .db
        .write(move |db| {
            let enabled = storage::get_remote_host_config(db)?.enabled;
            let active =
                enabled && storage::is_remote_device_active(db, &device_id, storage::now_ms())?;
            Ok((enabled, active))
        })
        .await
        .map_err(crate::host_api::HostApiError::internal)?;
    if !enabled {
        return Err(crate::host_api::HostApiError::new(
            crate::host_api::ErrorCode::Unavailable,
            "remote access is disabled",
        ));
    }
    if !active {
        return Err(crate::host_api::HostApiError::new(
            crate::host_api::ErrorCode::Forbidden,
            "remote device is revoked or expired",
        ));
    }
    Ok(())
}

struct CancelOnDrop(Arc<std::sync::atomic::AtomicBool>);

impl CancelOnDrop {
    fn new() -> (Self, Arc<std::sync::atomic::AtomicBool>) {
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        (Self(Arc::clone(&flag)), flag)
    }

    fn disarm(self) {
        std::mem::forget(self);
    }
}

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::Release);
    }
}

pub(crate) async fn project_terminal_open_for_owner(
    runtime: &Runtime,
    id: String,
    cols: u16,
    rows: u16,
    owner: crate::terminal::TerminalOwner,
) -> Result<TerminalInfo, crate::host_api::HostApiError> {
    verify_remote_terminal_owner(runtime, &owner).await?;
    let project = project::ready(runtime, &runtime.servers, &id)
        .await
        .map_err(crate::host_api::HostApiError::invalid)?;
    let (cancel_guard, cancelled) = CancelOnDrop::new();
    let runtime = runtime.clone();
    // Run PTY creation + commit + rollback cleanup in a detached task so dropping the HTTP future
    // (e.g. remote switch turned off mid-open) cannot leave an orphaned PTY on pilo-server.
    let task = tokio::spawn(async move {
        let (info, session) = runtime
            .terminals
            .start(
                Arc::clone(&runtime.servers),
                runtime.terminal_events.clone(),
                &project,
                cols,
                rows,
                owner.clone(),
            )
            .await
            .map_err(crate::host_api::HostApiError::invalid)?;
        #[cfg(test)]
        runtime.terminals.wait_open_barrier().await;
        if let Err((error, session)) = runtime
            .terminals
            .commit_if(session, || async {
                if cancelled.load(std::sync::atomic::Ordering::Acquire) {
                    return Err(crate::host_api::HostApiError::new(
                        crate::host_api::ErrorCode::Unavailable,
                        "terminal open request was cancelled",
                    ));
                }
                project::get_async(&runtime, &id)
                    .await
                    .map(|_| ())
                    .map_err(crate::host_api::HostApiError::invalid)?;
                verify_remote_terminal_owner(&runtime, &owner).await
            })
            .await
        {
            if let Err(close_error) = session.close().await {
                log::warn!(target: "terminal", "failed to close terminal {} after rejected commit: {close_error}", info.id);
            }
            return Err(error);
        }
        Ok(info)
    });
    let result = task.await.map_err(|error| {
        crate::host_api::HostApiError::internal(format!("terminal open task failed: {error}"))
    })?;
    cancel_guard.disarm();
    result
}

pub async fn terminal_write(
    runtime: &Runtime,
    terminal_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    runtime
        .terminals
        .write(&crate::terminal::TerminalOwner::Local, &terminal_id, &data)
        .await
        .map_err(crate::terminal::TerminalAccessError::into_message)
}

pub async fn terminal_resize(
    runtime: &Runtime,
    terminal_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    runtime
        .terminals
        .resize(
            &crate::terminal::TerminalOwner::Local,
            &terminal_id,
            cols,
            rows,
        )
        .await
        .map_err(crate::terminal::TerminalAccessError::into_message)
}

pub async fn terminal_close(runtime: &Runtime, terminal_id: String) -> Result<(), String> {
    runtime
        .terminals
        .close(&crate::terminal::TerminalOwner::Local, &terminal_id)
        .await
        .map_err(crate::terminal::TerminalAccessError::into_message)
}

pub async fn connection_fs_read_dir(
    runtime: &Runtime,
    connection_id: String,
    path: String,
) -> Result<Vec<FsEntry>, String> {
    let connection = project::resolve_connection(runtime, connection_id).await?;
    remote_fs::read_connection_dir(&runtime.servers, &connection, &path).await
}

pub async fn project_fs_read_image(
    runtime: &Runtime,
    id: String,
    path: String,
) -> Result<Vec<u8>, String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    remote_fs::read_image(&runtime.servers, &project, &path)
        .await
        .map_err(ImageReadError::into_message)
}

pub async fn project_chat_file_upload(
    runtime: &Runtime,
    id: String,
    name: String,
    data: Vec<u8>,
) -> Result<String, String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    remote_fs::upload_chat_file(&runtime.servers, &project, &name, &data).await
}

pub async fn project_chat_file_remove(
    runtime: &Runtime,
    id: String,
    path: String,
) -> Result<(), String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    remote_fs::remove_chat_file(&runtime.servers, &project, &path).await
}

pub async fn project_fs_search(
    runtime: &Runtime,
    id: String,
    query: String,
) -> Result<Vec<String>, String> {
    let project = project::ready(runtime, &runtime.servers, &id).await?;
    remote_fs::search(&runtime.servers, &project, &query).await
}
