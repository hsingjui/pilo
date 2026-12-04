mod auto_title;
pub(crate) mod draft;
mod event_sink;
mod idle_cache;
mod project_lifecycle;
pub(crate) mod queue;
mod session_control;
mod session_start;
mod transcript;
mod turn_projection;

pub(crate) use session_control::{Alive, PiCommandError, same_session_file};
pub(crate) use turn_projection::StartedDraft;

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex as StdMutex, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use pilo_protocol::BuiltinExtension;
use serde::Serialize;
use tokio::sync::{Mutex, RwLock, oneshot, watch};

use pilo_domain::Project;

use super::{
    events::RuntimeEventBus,
    server_pi::{ServerPiSession, SessionSnapshotReader},
    session_snapshot::PiSessionSnapshot,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSessionState {
    pub session_key: String,
    pub project_id: String,
    pub session_path: Option<String>,
    pub prepared: bool,
    pub initialized: bool,
    pub active_turn: bool,
    pub compacting: bool,
    pub cache_keep_alive: Option<pilo_domain::CacheKeepAliveStatus>,
    pub snapshot: PiSessionSnapshot,
}

#[derive(Clone, Debug, Default)]
pub struct ChatSessionLaunch {
    pub(crate) start: Option<Arc<watch::Sender<bool>>>,
    pub session_path: Option<String>,
    pub no_session: bool,
    pub extensions: Vec<String>,
    pub builtin_extensions: Vec<BuiltinExtension>,
    pub disable_builtin_tools: bool,
    pub disable_extension_discovery: bool,
    pub disable_context_files: bool,
}

struct ChatProcess {
    events: RuntimeEventBus,
    turn: Arc<turn_projection::SessionTurn>,
    project_id: String,
    no_session: bool,
    extensions: Vec<String>,
    disable_builtin_tools: bool,
    disable_extension_discovery: bool,
    disable_context_files: bool,
    session: Mutex<ServerPiSession>,
    session_path: Arc<StdMutex<Option<String>>>,
    control_reply: Arc<StdMutex<Option<InitializationReply>>>,
    initialization_stderr: Arc<StdMutex<String>>,
    prepared: AtomicBool,
    initialized: AtomicBool,
    active_turn: Arc<AtomicBool>,
    compacting: Arc<AtomicBool>,
    // Owner id of the prompt whose preemptive `active_turn` flag has not been
    // confirmed by a Pi response yet. Used to roll the flag back on a preflight rejection.
    pending_prompt_id: Arc<StdMutex<Option<String>>>,
    closed: Arc<AtomicBool>,
    last_used: AtomicU64,
}

impl ChatProcess {
    fn mark_closed(&self, session_key: &str) {
        let mut reply = self
            .control_reply
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        {
            let _path = self.session_path.lock().unwrap_or_else(|e| e.into_inner());
            self.closed.store(true, Ordering::Release);
        }
        self.turn.close(&self.events);
        if let Some(sender) = reply.take() {
            let _ = sender.send(Err("project is closing".to_owned()));
        }
        drop(reply);
        self.events.forget_chat_queue(session_key);
    }
}

#[derive(Default)]
struct ChatRegistry {
    processes: HashMap<String, Arc<ChatProcess>>,
    pending_starts: HashMap<String, Weak<watch::Sender<bool>>>,
    snapshots: HashMap<String, SessionSnapshotReader>,
    events: Option<RuntimeEventBus>,
    unavailable_projects: HashMap<String, ProjectAvailability>,
    shutting_down: bool,
    usage_sequence: u64,
    idle_since: HashMap<String, (u64, std::time::Instant)>,
    session_file_gates: HashMap<String, Weak<RwLock<()>>>,
    cli_create_gates: HashMap<String, Weak<Mutex<()>>>,
}

/// A project that takes no new chats. Re-adding may only reopen a `Closed` one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProjectAvailability {
    Stopping,
    Closed,
}

#[derive(Clone, Default)]
pub struct ChatSessions {
    registry: Arc<Mutex<ChatRegistry>>,
    queues: Arc<queue::ChatQueues>,
}

type InitializationReply = oneshot::Sender<Result<(), String>>;

impl ChatSessions {
    pub(crate) fn queues(&self) -> &queue::ChatQueues {
        &self.queues
    }

    pub async fn state(&self, session_key: &str) -> Option<ChatSessionState> {
        self.state_inner(session_key, false).await
    }

    pub(crate) async fn temporary_state(&self, session_key: &str) -> Option<ChatSessionState> {
        self.state_inner(session_key, true).await
    }

    async fn state_inner(
        &self,
        session_key: &str,
        temporary_only: bool,
    ) -> Option<ChatSessionState> {
        let (process, snapshot_reader) = {
            let registry = self.registry.lock().await;
            (
                registry.processes.get(session_key).cloned()?,
                registry.snapshots.get(session_key).cloned(),
            )
        };
        if process.closed.load(Ordering::Acquire) || (temporary_only && !process.no_session) {
            return None;
        }
        let session_path = process
            .session_path
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let cache_keep_alive = snapshot_reader
            .as_ref()
            .and_then(|reader| reader.cache_keep_alive());
        let snapshot = match snapshot_reader {
            Some(reader) => reader.snapshot(),
            None => process.session.try_lock().ok()?.snapshot(),
        };
        Some(ChatSessionState {
            session_key: session_key.to_owned(),
            project_id: process.project_id.clone(),
            session_path,
            prepared: process.prepared.load(Ordering::Acquire),
            initialized: process.initialized.load(Ordering::Acquire),
            active_turn: process.active_turn.load(Ordering::Acquire),
            compacting: process.compacting.load(Ordering::Acquire),
            cache_keep_alive,
            snapshot,
        })
    }

    pub async fn states(&self) -> Vec<ChatSessionState> {
        self.states_inner(|_| true).await
    }

    pub(crate) async fn started_drafts(
        &self,
        states: &[ChatSessionState],
    ) -> HashMap<String, StartedDraft> {
        let registry = self.registry.lock().await;
        states
            .iter()
            .filter(|chat| chat.snapshot.state == super::events::PiProcessState::Running)
            .filter_map(|chat| {
                let process = registry.processes.get(&chat.session_key)?;
                let draft = process.turn.started_draft(chat.snapshot.generation)?;
                Some((chat.session_key.clone(), draft))
            })
            .collect()
    }

    pub(crate) async fn persistent_states(&self) -> Vec<ChatSessionState> {
        self.states_inner(|process| !process.no_session).await
    }

    pub(crate) async fn temporary_states(&self, project_id: &str) -> Vec<ChatSessionState> {
        self.states_inner(|process| process.no_session && process.project_id == project_id)
            .await
    }

    async fn states_inner(&self, include: impl Fn(&ChatProcess) -> bool) -> Vec<ChatSessionState> {
        let processes = {
            let registry = self.registry.lock().await;
            registry
                .processes
                .iter()
                .filter(|(_, process)| include(process))
                .map(|(session_key, process)| {
                    (
                        session_key.clone(),
                        Arc::clone(process),
                        registry.snapshots.get(session_key).cloned(),
                    )
                })
                .collect::<Vec<_>>()
        };
        let mut states = Vec::with_capacity(processes.len());
        for (session_key, process, snapshot_reader) in processes {
            if process.closed.load(Ordering::Acquire) {
                continue;
            }
            let session_path = process
                .session_path
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone();
            let cache_keep_alive = snapshot_reader
                .as_ref()
                .and_then(|reader| reader.cache_keep_alive());
            let snapshot = match snapshot_reader {
                Some(reader) => reader.snapshot(),
                None => match process.session.try_lock() {
                    Ok(session) => session.snapshot(),
                    Err(_) => continue,
                },
            };
            states.push(ChatSessionState {
                session_key,
                project_id: process.project_id.clone(),
                session_path,
                prepared: process.prepared.load(Ordering::Acquire),
                initialized: process.initialized.load(Ordering::Acquire),
                active_turn: process.active_turn.load(Ordering::Acquire),
                compacting: process.compacting.load(Ordering::Acquire),
                cache_keep_alive,
                snapshot,
            });
        }
        states
    }

    // Keep the claim through Pi setup, first prompt submission and any cleanup.
    pub(crate) async fn reserve_cli_create(
        &self,
        session_key: &str,
    ) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        let mut registry = self.registry.lock().await;
        if registry.processes.contains_key(session_key) {
            return None;
        }
        registry
            .cli_create_gates
            .retain(|_, gate| gate.strong_count() != 0);
        let entry = registry
            .cli_create_gates
            .entry(session_key.to_owned())
            .or_default();
        let gate = entry.upgrade().unwrap_or_else(|| {
            let gate = Arc::new(Mutex::new(()));
            *entry = Arc::downgrade(&gate);
            gate
        });
        gate.try_lock_owned().ok()
    }

    pub(crate) async fn session_file_gate(&self, project_id: &str) -> Arc<RwLock<()>> {
        let mut registry = self.registry.lock().await;
        registry
            .session_file_gates
            .retain(|_, gate| gate.strong_count() != 0);
        let entry = registry
            .session_file_gates
            .entry(project_id.to_owned())
            .or_default();
        entry.upgrade().unwrap_or_else(|| {
            let gate = Arc::new(RwLock::new(()));
            *entry = Arc::downgrade(&gate);
            gate
        })
    }

    pub(crate) async fn begin_start(&self, session_key: &str) -> Arc<watch::Sender<bool>> {
        let mut registry = self.registry.lock().await;
        registry
            .pending_starts
            .retain(|_, start| start.strong_count() > 0);
        let entry = registry
            .pending_starts
            .entry(session_key.to_owned())
            .or_default();
        entry.upgrade().unwrap_or_else(|| {
            let start = Arc::new(watch::Sender::new(false));
            *entry = Arc::downgrade(&start);
            start
        })
    }

    #[cfg(test)]
    pub(crate) async fn with_pending_starts(
        &self,
        run: impl AsyncFnOnce(&mut HashMap<String, Weak<watch::Sender<bool>>>),
    ) {
        let mut registry = self.registry.lock().await;
        run(&mut registry.pending_starts).await;
    }

    async fn process(
        &self,
        project: &Project,
        session_key: &str,
        launch: &ChatSessionLaunch,
        events: &RuntimeEventBus,
    ) -> Result<Arc<ChatProcess>, String> {
        if session_key.trim().is_empty() {
            return Err("session key cannot be empty".to_owned());
        }
        let session_path = launch.session_path.as_ref();
        if launch.no_session && session_path.is_some() {
            return Err("temporary session cannot resume a persisted session".to_owned());
        }
        self.prune_idle(session_key).await;
        // Register resumed files before CLI trash can check for a managed owner.
        let _files = if session_path.is_some() {
            Some(self.session_file_gate(&project.id).await.read_owned().await)
        } else {
            None
        };
        let process = {
            let mut registry = self.registry.lock().await;
            // Stop invalidates the ticket under this same lock before looking for a process.
            if launch.start.as_ref().is_some_and(|start| *start.borrow()) {
                return Err("Pi session startup cancelled".to_owned());
            }
            if registry.shutting_down || registry.unavailable_projects.contains_key(&project.id) {
                return Err("project is closing".to_owned());
            }
            registry.events = Some(events.clone());
            registry.usage_sequence = registry.usage_sequence.saturating_add(1);
            let usage_sequence = registry.usage_sequence;
            let process = if let Some(process) = registry.processes.get(session_key) {
                Arc::clone(process)
            } else {
                let session =
                    ServerPiSession::with_builtin_extensions(launch.builtin_extensions.clone());
                let reader = session.snapshot_reader();
                registry
                    .snapshots
                    .insert(session_key.to_owned(), reader.clone());
                let mut turn = match project.connection.kind {
                    // CLI temporary sessions are read back by snapshot; other noSession
                    // chats keep the truncated snapshot their clients expect.
                    _ if launch.no_session
                        && crate::session_ops::is_cli_session_key(session_key) =>
                    {
                        turn_projection::SessionTurn::new_in_memory(session_key)
                    }
                    pilo_domain::ConnectionKind::Local => {
                        turn_projection::SessionTurn::new(session_key, true)
                    }
                    _ => turn_projection::SessionTurn::new_remote(session_key, reader),
                };
                if session_path.is_none() && !launch.no_session {
                    turn = turn.allow_unwritten();
                    if !crate::session_ops::is_cli_session_key(session_key) {
                        turn.auto_title = StdMutex::new(auto_title::AutoTitle::Waiting(None));
                    }
                }
                let closed = Arc::clone(&turn.closed);
                let process = Arc::new(ChatProcess {
                    events: events.clone(),
                    turn: Arc::new(turn),
                    project_id: project.id.clone(),
                    no_session: launch.no_session,
                    extensions: launch.extensions.clone(),
                    disable_builtin_tools: launch.disable_builtin_tools,
                    disable_extension_discovery: launch.disable_extension_discovery,
                    disable_context_files: launch.disable_context_files,
                    session: Mutex::new(session),
                    session_path: Arc::new(StdMutex::new(session_path.cloned())),
                    control_reply: Arc::new(StdMutex::new(None)),
                    initialization_stderr: Arc::new(StdMutex::new(String::new())),
                    prepared: AtomicBool::new(false),
                    initialized: AtomicBool::new(false),
                    active_turn: Arc::new(AtomicBool::new(false)),
                    compacting: Arc::new(AtomicBool::new(false)),
                    pending_prompt_id: Arc::new(StdMutex::new(None)),
                    closed,
                    last_used: AtomicU64::new(usage_sequence),
                });
                registry
                    .processes
                    .insert(session_key.to_owned(), Arc::clone(&process));
                process
            };
            process.last_used.store(usage_sequence, Ordering::Release);
            process
        };
        if process.project_id != project.id {
            return Err("session belongs to a different project".to_owned());
        }
        if process.no_session != launch.no_session {
            return Err("session persistence mode changed while running".to_owned());
        }
        if process.session.lock().await.builtin_extensions() != launch.builtin_extensions.as_slice()
        {
            return Err("session builtin extensions changed while running".to_owned());
        }
        if process.extensions != launch.extensions {
            return Err("session extensions changed while running".to_owned());
        }
        if process.disable_builtin_tools != launch.disable_builtin_tools
            || process.disable_extension_discovery != launch.disable_extension_discovery
            || process.disable_context_files != launch.disable_context_files
        {
            return Err("session Pi isolation mode changed while running".to_owned());
        }
        if let Some(path) = session_path {
            process.turn.mark_persisted();
            let mut current = process
                .session_path
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if current.is_none() {
                *current = Some(path.clone());
            }
        }
        Ok(process)
    }
}
