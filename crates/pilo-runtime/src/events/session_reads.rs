use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex as StdMutex},
    time::Duration,
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::sync::Mutex;

use crate::{session_activity::SessionExternalActivity, storage};
use pilo_domain::{Project, SessionReadState};

use crate::{Runtime, pi_workspace, project, session_activity};

use super::{RuntimeEvent, RuntimeEventBus, RuntimeEventEnvelope};

pub(super) type ExternalReadActivity = Arc<StdMutex<HashMap<String, Arc<Mutex<HashSet<String>>>>>>;
/// Projects with a scheduled refresh worker and whether they need a rerun.
pub(super) type ExternalActivityRefreshes = Arc<StdMutex<HashMap<String, bool>>>;

/// Session file writes drive external activity refreshes. Polling only covers
/// open external turns (a crashed Pi writes nothing) and unwatched projects
/// on existing connections.
const EXTERNAL_ACTIVITY_POLL_INTERVAL: Duration = Duration::from_secs(15);
/// Spacing between event-driven reruns while an external turn keeps writing.
const EXTERNAL_ACTIVITY_RERUN_DELAY: Duration = Duration::from_secs(2);

struct SessionCompletion {
    project_id: String,
    session_path: String,
    completion_id: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        events::{EventBatch, EventQueueLimits},
        host_paths::HostPaths,
    };

    #[test]
    fn completion_worker_runs_without_a_current_or_initialized_runtime() {
        assert!(tokio::runtime::Handle::try_current().is_err());
        let root = std::env::temp_dir().join(format!(
            "pilo-completion-worker-{}-{}",
            std::process::id(),
            storage::now_ms()
        ));
        let paths = HostPaths::new(root.clone(), root.join("resources")).unwrap();
        let runtime = Runtime::new(paths).unwrap();
        runtime.db.write_blocking(|db| {
        storage::ensure_local_connection(db)?;
        db.execute_batch(
            "INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
             VALUES('project','local','test','/test','{\"cwd\":\"/test\",\"gitBranch\":null,\"piVersion\":\"test\",\"refreshedAtMs\":0}',0,0);",
        ).unwrap();
        Ok(())
        }).unwrap();
        let mut stream = runtime.subscribe_events(EventQueueLimits {
            max_events: 16,
            max_bytes: 64 * 1024,
        });
        runtime
            .events
            .record_session_completion("project".into(), "session".into());
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut completed = false;
        while std::time::Instant::now() < deadline {
            if let Some(EventBatch::Events(events)) = stream.try_next_batch(16)
                && events.iter().any(|event| {
                    matches!(
                        event.event.event,
                        RuntimeEvent::SessionReadStateChanged { .. }
                    )
                })
            {
                completed = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(
            completed,
            "timed out waiting for session_read_state_changed"
        );
        let states = runtime
            .db
            .read_blocking(storage::list_session_read_states)
            .unwrap();
        assert_eq!(states.len(), 1);
        assert_eq!(states[0].completed_revision, 1);
        drop(runtime);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn claim_owned_session_activity_clears_without_recording_completion() {
        let bus = RuntimeEventBus::default();
        let tracked = Arc::new(Mutex::new(HashSet::from([
            r"C:\Users\dev\.pi/agent\sessions\--D-work--\draft.jsonl".to_owned(),
            r"C:\Users\dev\.pi/agent\sessions\--D-work--\other.jsonl".to_owned(),
        ])));
        bus.external_read_activity
            .lock()
            .unwrap()
            .insert("project".to_owned(), tracked);

        let mut stream = bus.subscribe_events(EventQueueLimits {
            max_events: 16,
            max_bytes: 64 * 1024,
        });
        bus.claim_owned_session_activity(
            "project",
            r"c:\Users\dev\.pi\agent\sessions\--D-work--\draft.jsonl",
            true,
        )
        .await;

        let Some(EventBatch::Events(events)) = stream.try_next_batch(16) else {
            panic!("expected external_session_activity_changed event");
        };
        assert_eq!(events.len(), 1);
        match &events[0].event.event {
            RuntimeEvent::ExternalSessionActivityChanged {
                project_id,
                activities,
            } => {
                assert_eq!(project_id, "project");
                assert_eq!(
                    activities,
                    &vec![SessionExternalActivity {
                        path: r"C:\Users\dev\.pi/agent\sessions\--D-work--\other.jsonl".to_owned(),
                        turn_open: true,
                    }]
                );
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }
}

#[derive(Default)]
pub(super) struct SessionCompletionQueue {
    worker_running: bool,
    pending: VecDeque<SessionCompletion>,
}

impl RuntimeEventBus {
    pub(crate) fn initialize_session_reads(&self, database: storage::Database) {
        *self
            .session_read_database
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(database);
    }

    fn session_read_database(&self) -> Result<storage::Database, String> {
        self.session_read_database
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or_else(|| "session read storage is not initialized".to_owned())
    }

    pub(crate) fn mark_session_read(
        &self,
        db: &rusqlite::Connection,
        project_id: &str,
        session_path: &str,
        revision: u64,
    ) -> Result<SessionReadState, String> {
        if revision == 0 || revision > 9_007_199_254_740_991 {
            return Err("session read revision must be a positive safe integer".to_owned());
        }
        let state = storage::mark_session_read(db, project_id, session_path, revision)?;
        self.send(RuntimeEventEnvelope::global(
            RuntimeEvent::SessionReadStateChanged {
                state: state.clone(),
                completion_id: None,
            },
        ));
        Ok(state)
    }

    pub(crate) async fn external_session_activity(
        &self,
        runtime: &Runtime,
        project: &Project,
    ) -> Result<Vec<SessionExternalActivity>, String> {
        self.update_external_session_activity(
            runtime,
            project,
            session_activity::external_session_activities_for_project(runtime, project, None),
        )
        .await
    }

    /// Drops a session path from tracked external turns once Pilo claims it
    /// (for example a newly bound draft) without recording an external turn completion.
    pub(crate) async fn claim_owned_session_activity(
        &self,
        project_id: &str,
        session_path: &str,
        local_windows: bool,
    ) {
        let Some(activity) = self
            .external_read_activity
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(project_id)
            .cloned()
        else {
            return;
        };
        let mut previous = activity.lock().await;
        let before = previous.len();
        previous.retain(|path| {
            !crate::chat_sessions::same_session_file(path, session_path, local_windows)
        });
        if previous.len() != before {
            let mut remaining = previous.iter().cloned().collect::<Vec<_>>();
            remaining.sort();
            self.send(RuntimeEventEnvelope::global(
                RuntimeEvent::ExternalSessionActivityChanged {
                    project_id: project_id.to_owned(),
                    activities: remaining
                        .into_iter()
                        .map(|path| SessionExternalActivity {
                            path,
                            turn_open: true,
                        })
                        .collect(),
                },
            ));
        }
        if previous.is_empty() {
            let mut registry = self
                .external_read_activity
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // Drop idle tracking once no overlapping poll holds this entry.
            if Arc::strong_count(&activity) == 2 {
                registry.remove(project_id);
            }
        }
    }

    async fn update_external_session_activity(
        &self,
        runtime: &Runtime,
        project: &Project,
        probe: impl Future<Output = Result<session_activity::ExternalActivityProbe, String>>,
    ) -> Result<Vec<SessionExternalActivity>, String> {
        let activity = self
            .external_read_activity
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(project.id.clone())
            .or_default()
            .clone();
        // Serialize snapshots and background probes per project so stale replies
        // cannot turn one external completion into multiple unread revisions.
        let mut previous = activity.lock().await;
        let mut result = probe.await;
        if let Ok(probe) = &mut result {
            let local_windows = session_activity::is_local_windows_project(project);
            let activities = &mut probe.activities;
            // Filter out sessions Pilo already owns (e.g. a draft that finished
            // binding while this probe was in flight).
            let (owned_paths, _) =
                session_activity::owned_session_paths_for_project(runtime, &project.id).await;
            let is_owned = |path: &str| {
                owned_paths.iter().any(|owned| {
                    crate::chat_sessions::same_session_file(owned, path, local_windows)
                })
            };
            activities.retain(|entry| !is_owned(&entry.path));
            if probe.fallback_skipped {
                // A partial probe can confirm a completion, but absence is unknown.
                for path in previous.iter().filter(|path| !is_owned(path)) {
                    if !activities.iter().any(|entry| {
                        crate::chat_sessions::same_session_file(path, &entry.path, local_windows)
                    }) {
                        activities.push(SessionExternalActivity {
                            path: path.clone(),
                            turn_open: true,
                        });
                    }
                }
                activities.sort_unstable_by(|left, right| left.path.cmp(&right.path));
            }
            for entry in activities.iter() {
                if !entry.turn_open
                    && previous.iter().any(|prev| {
                        crate::chat_sessions::same_session_file(prev, &entry.path, local_windows)
                    })
                {
                    self.record_session_completion(project.id.clone(), entry.path.clone());
                }
            }
            // A disappeared process is not proof of a completed turn.
            let open_paths = activities
                .iter()
                .filter(|entry| entry.turn_open)
                .map(|entry| entry.path.clone())
                .collect::<HashSet<_>>();
            if open_paths != *previous {
                self.send(RuntimeEventEnvelope::global(
                    RuntimeEvent::ExternalSessionActivityChanged {
                        project_id: project.id.clone(),
                        activities: activities
                            .iter()
                            .filter(|entry| entry.turn_open)
                            .cloned()
                            .collect(),
                    },
                ));
            }
            *previous = open_paths;
        }
        if previous.is_empty() {
            let mut registry = self
                .external_read_activity
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // Drop idle tracking once no overlapping poll holds this entry.
            if Arc::strong_count(&activity) == 2 {
                registry.remove(&project.id);
            }
        }
        result.map(|probe| probe.activities)
    }

    async fn refresh_cached_external_activity(
        &self,
        runtime: &Runtime,
        project_id: &str,
    ) -> Result<(), String> {
        if runtime.servers.is_shutting_down() {
            return Ok(());
        }
        let project = pi_workspace::resolve_session_project_with_paths(
            &runtime.paths,
            &runtime.db,
            &project::get_async(runtime, project_id).await?,
        )
        .await?;
        if project.default_workspace_pending() {
            return Ok(());
        }
        // A delayed watcher trigger must never connect or replace a live client.
        let Some(client) = runtime.servers.cached_client(&project.connection).await else {
            return Ok(());
        };
        self.update_external_session_activity(runtime, &project, async {
            let probe = session_activity::external_session_activities_for_project(
                runtime,
                &project,
                Some(&client),
            )
            .await?;
            if !runtime
                .servers
                .cached_client(&project.connection)
                .await
                .is_some_and(|current| Arc::ptr_eq(&current, &client))
            {
                return Err("pilo-server client changed during external activity probe".to_owned());
            }
            Ok(probe)
        })
        .await?;
        Ok(())
    }

    /// Refreshes one project's external activity off the caller's task. Triggers
    /// that arrive while a refresh runs collapse into one delayed rerun.
    pub(crate) fn schedule_external_activity_refresh(&self, runtime: &Runtime, project_id: &str) {
        {
            let mut refreshes = self
                .external_activity_refreshes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(pending) = refreshes.get_mut(project_id) {
                *pending = true;
                return;
            }
            refreshes.insert(project_id.to_owned(), false);
        }
        let events = self.clone();
        let runtime = runtime.clone();
        let project_id = project_id.to_owned();
        crate::tasks::spawn(async move {
            loop {
                if let Err(error) = events
                    .refresh_cached_external_activity(&runtime, &project_id)
                    .await
                {
                    log::debug!(target: "session-reads", "external activity refresh failed: {error}");
                }
                let rerun = {
                    let mut refreshes = events
                        .external_activity_refreshes
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    let rerun = refreshes.get(&project_id).copied().unwrap_or_default();
                    if !rerun {
                        refreshes.remove(&project_id);
                    }
                    rerun
                };
                if !rerun {
                    return;
                }
                tokio::time::sleep(EXTERNAL_ACTIVITY_RERUN_DELAY).await;
                if let Some(pending) = events
                    .external_activity_refreshes
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .get_mut(&project_id)
                {
                    *pending = false;
                }
            }
        });
    }

    /// Host-owned fallback for what session file events cannot report: an
    /// external Pi that exits mid-turn, a fallback-inferred turn going stale,
    /// and projects without a live session watcher.
    pub(crate) fn start_external_activity_poll(&self, runtime: Runtime) {
        crate::tasks::spawn(self.external_activity_poll(runtime.downgrade()));
    }

    pub(crate) fn external_activity_poll(
        &self,
        mut runtime: crate::handle::WeakRuntime,
    ) -> impl Future<Output = ()> + Send + 'static {
        let events = self.clone();
        async move {
            let mut tick = tokio::time::interval(EXTERNAL_ACTIVITY_POLL_INTERVAL);
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            tick.tick().await;
            loop {
                tokio::select! {
                    _ = runtime.closed() => return,
                    _ = tick.tick() => {}
                }
                let Ok(runtime) = runtime.upgrade() else {
                    return;
                };
                if runtime.servers.is_shutting_down() {
                    return;
                }
                let open_project_ids = events
                    .external_read_activity
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .keys()
                    .cloned()
                    .collect::<HashSet<_>>();
                // Read-only: `project::list` also inserts default workspaces, a
                // write the bootstrap already does and a poll must not repeat.
                let Ok(projects) = runtime.db.read(storage::list_projects).await else {
                    continue;
                };
                let mut runtime_projects = Vec::new();
                for project in &projects {
                    if let Ok(project) = pi_workspace::resolve_session_project_with_paths(
                        &runtime.paths,
                        &runtime.db,
                        project,
                    )
                    .await
                        && !project.default_workspace_pending()
                    {
                        runtime_projects.push(project);
                    }
                }
                let mut projects = runtime_projects;
                {
                    let watchers = runtime.session_watchers.lock().await;
                    projects.retain(|project| {
                        open_project_ids.contains(&project.id) || !watchers.covers(project)
                    });
                }
                for project in projects {
                    if runtime
                        .servers
                        .cached_client(&project.connection)
                        .await
                        .is_some()
                    {
                        events.schedule_external_activity_refresh(&runtime, &project.id);
                    }
                }
            }
        }
    }

    pub(crate) fn record_session_completion(&self, project_id: String, session_path: String) {
        let Ok(database) = self.session_read_database() else {
            return;
        };
        let mut id = [0_u8; 16];
        if let Err(error) = getrandom::fill(&mut id) {
            log::error!(target: "session-reads", "failed to identify session completion: {error}");
            return;
        }
        let completion_id = URL_SAFE_NO_PAD.encode(id);
        {
            let mut queue = self
                .session_completions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // Publish the turn identity before SQLite work so clients can retain
            // that it was seen, even if they navigate away before commit.
            self.send(RuntimeEventEnvelope::global(
                RuntimeEvent::SessionTurnCompleted {
                    project_id: project_id.clone(),
                    session_path: session_path.clone(),
                    completion_id: completion_id.clone(),
                },
            ));
            let completion = SessionCompletion {
                project_id,
                session_path,
                completion_id,
            };
            // Read progress only needs the latest queued turn per session.
            if let Some(pending) = queue.pending.iter_mut().find(|pending| {
                pending.project_id == completion.project_id
                    && pending.session_path == completion.session_path
            }) {
                *pending = completion;
            } else {
                queue.pending.push_back(completion);
            }
            if queue.worker_running {
                return;
            }
            queue.worker_running = true;
        }
        let events = self.clone();
        // One worker preserves each session's turn order without blocking Pi.
        crate::tasks::spawn_blocking(move || {
            loop {
                let completion = {
                    let mut queue = events
                        .session_completions
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    match queue.pending.pop_front() {
                        Some(completion) => completion,
                        None => {
                            queue.worker_running = false;
                            return;
                        }
                    }
                };
                match database.write_blocking(|db| {
                    storage::complete_session_turn(
                        db,
                        &completion.project_id,
                        &completion.session_path,
                    )
                }) {
                    Ok(state) => events.send(RuntimeEventEnvelope::global(
                        RuntimeEvent::SessionReadStateChanged {
                            state,
                            completion_id: Some(completion.completion_id),
                        },
                    )),
                    Err(error) => {
                        log::error!(target: "session-reads", "failed to record session completion: {error}");
                    }
                }
            }
        });
    }
}
