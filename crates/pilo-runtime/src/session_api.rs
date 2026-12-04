use super::{Runtime, project, storage};
use super::{
    events::{LIVE_IMAGE_PREFIX, RuntimeEvent, RuntimeEventEnvelope},
    session_history,
    session_index::{self, SessionScanClient},
};
use super::{
    pi_workspace, session_activity::SessionExternalActivity, session_watcher::SessionWatcherManager,
};
use crate::host_api::HostApiError;
use pilo_domain::SessionReconcileResult;
use pilo_domain::{SessionIndexEntry, SessionUiStateUpdate};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex as StdMutex};
pub(crate) async fn session_runtime_project(
    runtime: &Runtime,
    project_id: &str,
) -> Result<pilo_domain::Project, String> {
    let project = project::get_async(runtime, project_id).await?;
    pi_workspace::resolve_session_project_with_paths(&runtime.paths, &runtime.db, &project).await
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDeleteResult {
    method: String,
}

pub async fn session_list(
    runtime: &Runtime,
    project_id: String,
) -> Result<Vec<SessionIndexEntry>, String> {
    runtime
        .db
        .read(move |db| storage::list_sessions(db, &project_id))
        .await
}

pub async fn session_watch_start(runtime: &Runtime, project_id: String) -> Result<(), String> {
    let _scan = lock_session_index(runtime, &project_id).await;
    let project = project::get_async(runtime, &project_id).await?;
    if project.default_workspace_pending() {
        return Ok(());
    }
    let session_project =
        pi_workspace::resolve_session_project_with_paths(&runtime.paths, &runtime.db, &project)
            .await?;
    let client = runtime.servers.client(&session_project.connection).await?;
    SessionWatcherManager::start(
        &runtime.session_watchers,
        runtime,
        &project,
        session_project,
        client,
    )
    .await
}

pub async fn session_watch_stop(runtime: &Runtime, project_id: String) -> Result<(), String> {
    SessionWatcherManager::stop(&runtime.session_watchers, &project_id).await;
    Ok(())
}

pub async fn session_delete(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
) -> Result<SessionDeleteResult, String> {
    remove_saved_session(runtime, project_id, session_path, false).await
}

pub(crate) async fn remove_saved_session(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
    trash_only: bool,
) -> Result<SessionDeleteResult, String> {
    // Order CLI trash with this project's resume and explicit stop operations.
    let _files = if trash_only {
        Some(
            runtime
                .chat_sessions
                .session_file_gate(&project_id)
                .await
                .write_owned()
                .await,
        )
    } else {
        None
    };
    let project = session_runtime_project(runtime, &project_id).await?;
    let path = session_path.clone();
    let id = project.id.clone();
    let indexed = runtime
        .db
        .read(move |db| storage::get_session(db, &path, Some(&id)))
        .await?
        .ok_or_else(|| format!("session '{session_path}' is not indexed"))?;
    if indexed.project_id != project.id {
        return Err("session belongs to a different project".to_owned());
    }

    if trash_only {
        runtime
            .chat_sessions
            .require_session_file_stopped(&project, &session_path)
            .await?;
    } else {
        runtime
            .chat_sessions
            .stop_session_file(&project, &session_path)
            .await?;
    }

    let _scan = lock_session_index(runtime, &project_id).await;
    super::session_activity::reject_external_session_owner(runtime, &project, Some(&session_path))
        .await?;
    let value = runtime
        .servers
        .request(
            &project.connection,
            if trash_only {
                "session.trash"
            } else {
                "session.delete"
            },
            serde_json::json!({ "path": session_path }),
        )
        .await?;
    let method = value
        .get("method")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("unlink")
        .to_owned();
    let id = project.id.clone();
    let path = indexed.session_path.clone();
    remove_indexed_session(runtime, id, path).await?;
    runtime
        .session_history_cache
        .lock()
        .await
        .invalidate(&project, &indexed.session_path);
    if trash_only {
        publish_sessions_indexed(runtime, project_id);
    }
    Ok(SessionDeleteResult { method })
}

async fn remove_indexed_session(runtime: &Runtime, id: String, path: String) -> Result<(), String> {
    let runtime = runtime.clone();
    runtime
        .db
        .clone()
        .write(move |db| {
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|error| error.to_string())?;
            let names = storage::remove_session_for_project(&tx, &id, &path)?;
            tx.commit().map_err(|error| error.to_string())?;
            // Invalidate even a revival that finished while the transaction was pending.
            if !names.is_empty() {
                let names: Vec<_> = names.iter().map(String::as_str).collect();
                runtime.chat_sessions.queues().forget_session(&id, &names);
            }
            Ok(())
        })
        .await
}

pub async fn session_update_ui_state(
    runtime: &Runtime,
    session_path: String,
    update: SessionUiStateUpdate,
    project_id: Option<String>,
) -> Result<SessionIndexEntry, String> {
    let entry = runtime
        .db
        .write(move |db| {
            storage::update_session_ui_state(db, &session_path, &update, project_id.as_deref())
        })
        .await?;
    publish_sessions_indexed(runtime, entry.project_id.clone());
    Ok(entry)
}

pub(crate) fn unarchive_session_on_prompt(
    db: &rusqlite::Connection,
    events: &super::RuntimeEventBus,
    project_id: &str,
    session_path: &str,
) -> Result<(), String> {
    if storage::unarchive_session_if_archived(db, project_id, session_path)? {
        notify_sessions_indexed(events, project_id);
    }
    Ok(())
}

fn notify_sessions_indexed(events: &super::RuntimeEventBus, project_id: &str) {
    events.send(RuntimeEventEnvelope::global(
        RuntimeEvent::SessionsIndexed {
            project_id: project_id.to_owned(),
        },
    ));
}

pub(crate) fn publish_sessions_indexed(runtime: &Runtime, project_id: String) {
    notify_sessions_indexed(&runtime.events, &project_id);
}

pub async fn session_external_activity(
    runtime: &Runtime,
    project_id: String,
) -> Result<Vec<SessionExternalActivity>, String> {
    let project = session_runtime_project(runtime, &project_id).await?;
    runtime
        .events
        .external_session_activity(runtime, &project)
        .await
}

pub async fn session_search(
    runtime: &Runtime,
    project_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SessionSearchMatch>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let project = session_runtime_project(runtime, &project_id).await?;
    if project.default_workspace_pending() {
        return Ok(Vec::new());
    }
    runtime
        .servers
        .request_typed(
            &project.connection,
            "session.search",
            serde_json::json!({
                "project": project.path,
                "query": query,
                "limit": limit.unwrap_or(24),
            }),
        )
        .await
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSearchMatch {
    pub session_path: String,
    pub session_id: String,
    pub role: String,
    pub snippet: String,
    pub timestamp: Option<serde_json::Value>,
}

struct BackgroundSessionIndexLease {
    manager: Arc<StdMutex<session_index::BackgroundSessionIndexManager>>,
    project_id: String,
    armed: bool,
}

impl BackgroundSessionIndexLease {
    fn new(
        manager: Arc<StdMutex<session_index::BackgroundSessionIndexManager>>,
        project_id: String,
    ) -> Self {
        Self {
            manager,
            project_id,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for BackgroundSessionIndexLease {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut manager = self
            .manager
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        manager.worker_aborted(&self.project_id);
    }
}

pub(crate) async fn lock_session_index(
    runtime: &Runtime,
    project_id: &str,
) -> tokio::sync::OwnedMutexGuard<()> {
    let lock = runtime
        .background_session_index
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .scan_lock(project_id);
    lock.lock_owned().await
}

pub async fn session_reconcile(
    runtime: &Runtime,
    project_id: String,
) -> Result<SessionReconcileResult, String> {
    let _scan = lock_session_index(runtime, &project_id).await;
    let project = project::get_async(runtime, &project_id).await?;
    if !project.default_workspace_pending() {
        let session_project =
            pi_workspace::resolve_session_project_with_paths(&runtime.paths, &runtime.db, &project)
                .await?;
        // Connect outside the watcher registry lock; another project's scan must
        // not wait for a cold SSH/WSL connection. Register before taking the snapshot.
        let client = runtime.servers.client(&session_project.connection).await?;
        let _ = SessionWatcherManager::start(
            &runtime.session_watchers,
            runtime,
            &project,
            session_project,
            client,
        )
        .await;
    }
    reconcile_project_sessions(
        runtime,
        &project,
        SessionScanClient::Managed(&runtime.servers),
    )
    .await
}

/// Event-driven refresh: a live session watcher already keeps the index
/// current, so only an unwatched project (never started, failed or errored)
/// is scanned, which also restarts its watcher.
pub async fn session_refresh_unwatched(
    runtime: &Runtime,
    project_id: String,
) -> Result<Vec<SessionIndexEntry>, String> {
    let project = project::get_async(runtime, &project_id).await?;
    if !project.default_workspace_pending() {
        let session_project =
            pi_workspace::resolve_session_project_with_paths(&runtime.paths, &runtime.db, &project)
                .await?;
        if runtime
            .session_watchers
            .lock()
            .await
            .covers(&session_project)
        {
            return runtime
                .db
                .read(move |db| storage::list_sessions(db, &project_id))
                .await;
        }
    }
    Ok(session_reconcile(runtime, project_id).await?.sessions)
}

/// Drops the Host queues of sessions an index pass removed.
pub(crate) fn forget_removed_queues(runtime: &Runtime, project_id: &str, names: &[String]) {
    if !names.is_empty() {
        let names: Vec<_> = names.iter().map(String::as_str).collect();
        runtime
            .chat_sessions
            .queues()
            .forget_session(project_id, &names);
    }
}

// Callers hold the project's index lock across the scan and commit.
pub(crate) async fn reconcile_project_sessions(
    runtime: &Runtime,
    project: &pilo_domain::Project,
    client: SessionScanClient<'_>,
) -> Result<SessionReconcileResult, String> {
    let work = session_index::reconcile(&runtime.paths, &runtime.db, client, project).await?;
    forget_removed_queues(runtime, &project.id, &work.removed_names);
    if !work.deferred_paths.is_empty() {
        let should_start_background_index = {
            let mut manager = runtime
                .background_session_index
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            manager.enqueue(&project.id, work.deferred_paths)
        };
        if should_start_background_index {
            let background_events = runtime.events.clone();
            let background_runtime = runtime.downgrade();
            let background_manager = Arc::clone(&runtime.background_session_index);
            let background_project = project.clone();
            tokio::spawn(async move {
                let mut lease = BackgroundSessionIndexLease::new(
                    Arc::clone(&background_manager),
                    background_project.id.clone(),
                );
                let mut indexed_total = 0_usize;
                let mut failure = None;
                loop {
                    let batch = {
                        let mut manager = background_manager
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        manager.next_batch_or_finish(
                            &background_project.id,
                            session_index::BACKGROUND_SESSION_INDEX_BATCH,
                        )
                    };
                    let Some(batch) = batch else {
                        lease.disarm();
                        break;
                    };
                    let paths = batch
                        .iter()
                        .map(|(path, _)| path.clone())
                        .collect::<Vec<_>>();
                    let Ok(runtime) = background_runtime.upgrade() else {
                        break;
                    };
                    let _scan = lock_session_index(&runtime, &background_project.id).await;
                    let current_project = match project::get_async(&runtime, &background_project.id)
                        .await
                    {
                        Ok(project)
                            if project.connection.kind == background_project.connection.kind
                                && project.connection.pi_runtime
                                    == background_project.connection.pi_runtime
                                && project.path == background_project.path =>
                        {
                            project
                        }
                        _ => break,
                    };
                    let result = async {
                        let session_project = pi_workspace::resolve_session_project_with_paths(
                            &runtime.paths,
                            &runtime.db,
                            &current_project,
                        )
                        .await?;
                        let client = runtime
                            .servers
                            .cached_client(&session_project.connection)
                            .await
                            .ok_or("pilo-server disconnected during background session indexing")?;
                        session_index::reconcile_paths(
                            &runtime.paths,
                            &runtime.db,
                            SessionScanClient::Existing(&client),
                            &current_project,
                            &paths,
                            &[],
                        )
                        .await
                    };
                    match result.await {
                        Ok((indexed, removed)) => {
                            forget_removed_queues(&runtime, &background_project.id, &removed);
                            indexed_total += indexed;
                            background_manager
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .complete_batch(&background_project.id, &batch);
                        }
                        Err(error) => {
                            failure = Some(error);
                            break;
                        }
                    }
                    tokio::task::yield_now().await;
                }
                if indexed_total > 0 {
                    background_events.send(RuntimeEventEnvelope::global(
                        RuntimeEvent::SessionsIndexed {
                            project_id: background_project.id.clone(),
                        },
                    ));
                }
                if let Some(error) = failure {
                    background_events.send(RuntimeEventEnvelope::global(
                        RuntimeEvent::SessionIndexError {
                            project_id: background_project.id,
                            message: format!("background session indexing failed: {error}"),
                        },
                    ));
                }
            });
        }
    }
    Ok(work.result)
}
#[allow(clippy::too_many_arguments)]
pub async fn session_history(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
    expected_file_size: Option<u64>,
    expected_file_mtime_ns: Option<String>,
    start_message: Option<usize>,
    message_limit: Option<usize>,
    include_message_index: Option<bool>,
) -> Result<Vec<u8>, String> {
    read_session_history(
        runtime,
        project_id,
        session_path,
        expected_file_size,
        expected_file_mtime_ns,
        start_message,
        message_limit,
        include_message_index,
    )
    .await
    .map_err(|error| error.message)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn read_session_history(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
    expected_file_size: Option<u64>,
    expected_file_mtime_ns: Option<String>,
    start_message: Option<usize>,
    message_limit: Option<usize>,
    include_message_index: Option<bool>,
) -> Result<Vec<u8>, HostApiError> {
    let project = session_runtime_project(runtime, &project_id)
        .await
        .map_err(HostApiError::not_found)?;
    let expected_fingerprint =
        expected_session_fingerprint(expected_file_size, expected_file_mtime_ns)
            .map_err(HostApiError::invalid)?;
    if let Some(message_limit) = message_limit {
        session_history::read_history_window_json(
            &runtime.servers,
            &runtime.session_history_cache,
            &project,
            &session_path,
            expected_fingerprint,
            start_message,
            message_limit,
            include_message_index.unwrap_or(false),
        )
        .await
    } else {
        session_history::read_history_json(
            &runtime.servers,
            &runtime.session_history_cache,
            &project,
            &session_path,
            expected_fingerprint,
        )
        .await
    }
    .map_err(HostApiError::internal)
}

pub async fn session_history_image(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
    image_id: String,
    expected_file_size: Option<u64>,
    expected_file_mtime_ns: Option<String>,
) -> Result<Vec<u8>, String> {
    read_session_history_image(
        runtime,
        project_id,
        session_path,
        image_id,
        expected_file_size,
        expected_file_mtime_ns,
    )
    .await
    .map_err(|error| error.message)
}

pub(crate) async fn read_session_history_image(
    runtime: &Runtime,
    project_id: String,
    session_path: String,
    image_id: String,
    expected_file_size: Option<u64>,
    expected_file_mtime_ns: Option<String>,
) -> Result<Vec<u8>, HostApiError> {
    if let Some(image_id) = image_id.strip_prefix(session_history::TEMPORARY_IMAGE_PREFIX) {
        return runtime
            .chat_sessions
            .temporary_history_image(&project_id, &session_path, image_id)
            .await
            .map_err(|error| error.into_host_error(HostApiError::not_found));
    }
    if image_id.starts_with(LIVE_IMAGE_PREFIX) {
        // For a live descriptor the second argument is the chat key, not a file path.
        project::get_async(runtime, &project_id)
            .await
            .map_err(HostApiError::not_found)?;
        return runtime
            .events
            .read_live_image(&project_id, &session_path, &image_id)
            .await
            .map_err(HostApiError::not_found);
    }
    let project = session_runtime_project(runtime, &project_id)
        .await
        .map_err(HostApiError::not_found)?;
    let expected_fingerprint =
        expected_session_fingerprint(expected_file_size, expected_file_mtime_ns)
            .map_err(HostApiError::invalid)?;
    session_history::read_history_image_bytes(
        &runtime.servers,
        &runtime.session_history_cache,
        &project,
        &session_path,
        &image_id,
        expected_fingerprint,
    )
    .await
    .map_err(|error| error.into_host_error(HostApiError::not_found))
}

fn expected_session_fingerprint(
    expected_file_size: Option<u64>,
    expected_file_mtime_ns: Option<String>,
) -> Result<Option<(u64, u64)>, String> {
    let expected_file_mtime_ns = expected_file_mtime_ns
        .map(|value| {
            value
                .parse::<u64>()
                .map_err(|error| format!("invalid expected session mtime '{value}': {error}"))
        })
        .transpose()?;
    Ok(expected_file_size.zip(expected_file_mtime_ns))
}

#[cfg(test)]
mod tests {
    #[test]
    fn history_fingerprint_accepts_complete_pairs_and_rejects_invalid_times() {
        assert_eq!(
            super::expected_session_fingerprint(Some(42), Some("99".into())).unwrap(),
            Some((42, 99))
        );
        assert_eq!(
            super::expected_session_fingerprint(None, None).unwrap(),
            None
        );
        assert_eq!(
            super::expected_session_fingerprint(Some(42), None).unwrap(),
            None
        );
        assert!(super::expected_session_fingerprint(Some(42), Some("invalid".into())).is_err());
    }

    use super::*;

    #[test]
    fn explicit_deletion_seals_its_queue_even_if_the_key_starts_before_commit() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        let runtime = Runtime::in_memory_for_test();
        runtime
            .db
            .write_blocking(|db| {
                db.execute_batch(
                    "INSERT INTO connections(id,name,kind_json,updated_at_ms)
                       VALUES('local','Local','{\"type\":\"local\"}',0);
                     INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
                       VALUES('p','local','P','/p','{}',0,0);
                     INSERT INTO sessions(session_path,connection_id,project_id,pi_session_id,cwd,created_at,updated_at,message_count,file_size,file_mtime_ns,last_offset,indexed_at_ms)
                       VALUES('/s.jsonl','local','p','pi','/p','t','t',0,0,0,0,0);",
                )
                .map_err(|error| error.to_string())
            })
            .unwrap();
        let key = r#"["p","/s.jsonl"]"#;
        let queues = runtime.chat_sessions.queues();
        rt.block_on(async {
            let (release, hold) = std::sync::mpsc::channel();
            let worker = tokio::task::spawn_blocking(move || hold.recv().unwrap());
            let mut delete = Box::pin(remove_indexed_session(
                &runtime,
                "p".into(),
                "/s.jsonl".into(),
            ));
            std::future::poll_fn(|cx| {
                assert!(std::future::Future::poll(delete.as_mut(), cx).is_pending());
                std::task::Poll::Ready(())
            })
            .await;
            let before = queues.seal(key).unwrap();
            queues.revive(key, before).unwrap();
            assert!(queues.instance(key).is_ok());
            release.send(()).unwrap();
            worker.await.unwrap();
            delete.await.unwrap();
        });
        assert_ne!(queues.seal(key).unwrap(), Default::default());
        assert_eq!(
            queues.instance(key).err().as_deref(),
            Some(crate::chat_sessions::queue::DELETED_SESSION)
        );
    }

    #[tokio::test]
    async fn session_functions_preserve_cached_entries_and_ui_state_validation() {
        let root =
            std::env::temp_dir().join(format!("pilo-runtime-sessions-{}", std::process::id()));
        let runtime = Runtime::new(
            super::super::host_paths::HostPaths::new(root.clone(), root.join("resources")).unwrap(),
        )
        .unwrap();
        assert!(
            session_list(&runtime, "project".into())
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            session_update_ui_state(
                &runtime,
                "missing".into(),
                SessionUiStateUpdate::default(),
                None
            )
            .await
            .is_err()
        );
        runtime
            .db
            .write(|db| {
                let connection = storage::ensure_local_connection(db).unwrap();
                storage::upsert_project(
                    db,
                    &pilo_domain::Project {
                        id: "project".into(),
                        name: "project".into(),
                        path: "/project".into(),
                        connection,
                        metadata: pilo_domain::ProjectMetadata {
                            cwd: "/project".into(),
                            git_branch: None,
                            pi_version: String::new(),
                            refreshed_at_ms: 0,
                        },
                        created_at_ms: 0,
                        last_opened_at_ms: 0,
                    },
                )
                .unwrap();
                storage::upsert_session(
                    db,
                    &SessionIndexEntry {
                        connection_id: "local".into(),
                        project_id: "project".into(),
                        pi_session_id: "session".into(),
                        session_path: "/session.jsonl".into(),
                        name: None,
                        cwd: "/project".into(),
                        created_at: String::new(),
                        updated_at: String::new(),
                        message_count: 0,
                        last_message_at: None,
                        first_user_message_preview: None,
                        file_size: 0,
                        file_mtime_ns: 0,
                        last_offset: 0,
                        indexed_at_ms: 0,
                        pinned: false,
                        title_override: None,
                        archived_at: None,
                    },
                )
                .unwrap();
                Ok(())
            })
            .await
            .unwrap();
        let state = session_update_ui_state(
            &runtime,
            "/session.jsonl".into(),
            SessionUiStateUpdate {
                pinned: Some(true),
                title_override: Some(Some("Title".into())),
                ..Default::default()
            },
            Some("project".into()),
        )
        .await
        .unwrap();
        assert!(state.pinned);
        assert_eq!(state.title_override.as_deref(), Some("Title"));
        assert_eq!(
            session_list(&runtime, "project".into()).await.unwrap(),
            vec![state]
        );
        session_update_ui_state(
            &runtime,
            "/session.jsonl".into(),
            SessionUiStateUpdate {
                archived: Some(true),
                ..Default::default()
            },
            Some("project".into()),
        )
        .await
        .unwrap();
        runtime.events.set_web_events_enabled(true);
        let sequence = runtime.events.latest_sequence();
        runtime
            .db
            .write({
                let events = runtime.events.clone();
                move |db| unarchive_session_on_prompt(db, &events, "project", "/session.jsonl")
            })
            .await
            .unwrap();
        let events = runtime.events.replay_after(sequence).unwrap();
        assert_eq!(events.len(), 1);
        assert!(matches!(
            &events[0].event.event,
            RuntimeEvent::SessionsIndexed { project_id } if project_id == "project"
        ));
        let restored = &session_list(&runtime, "project".into()).await.unwrap()[0];
        assert_eq!(restored.archived_at, None);
        assert!(!restored.pinned);
        assert_eq!(restored.title_override.as_deref(), Some("Title"));
        for path in ["/session.jsonl", "/missing.jsonl"] {
            let events = runtime.events.clone();
            runtime
                .db
                .write(move |db| unarchive_session_on_prompt(db, &events, "project", path))
                .await
                .unwrap();
        }
        assert_eq!(runtime.events.latest_sequence(), sequence + 1);
        drop(runtime);
        std::fs::remove_dir_all(root).unwrap();
    }
}
