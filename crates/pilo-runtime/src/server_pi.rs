use std::sync::{
    Arc, Mutex as StdMutex, Weak,
    atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering},
};

use std::time::{Duration, Instant};

use pilo_protocol::BuiltinExtension;
use serde_json::{Value, json};
use tokio::{sync::watch, task::JoinHandle};

use pilo_domain::{Connection, Project};

use super::{
    events::{PiProcessState, RuntimeErrorCode, RuntimeEvent, RuntimeEventSink},
    server_client::{ServerClient, ServerManager},
    session_snapshot::PiSessionSnapshot,
};

static STREAM_SEQUENCE: AtomicU64 = AtomicU64::new(1);

mod event_stream;

use event_stream::spawn_event_task;
struct StateCell {
    process: AtomicU8,
    next_prompt_ready: AtomicBool,
    cache_keep_alive: StdMutex<Option<pilo_domain::CacheKeepAliveStatus>>,
    client: StdMutex<Option<Arc<ServerClient>>>,
    detached: watch::Sender<bool>,
}

impl Default for StateCell {
    fn default() -> Self {
        Self {
            process: AtomicU8::new(state_to_u8(PiProcessState::Stopped)),
            next_prompt_ready: AtomicBool::new(false),
            cache_keep_alive: StdMutex::new(None),
            client: StdMutex::new(None),
            detached: watch::Sender::new(false),
        }
    }
}

impl StateCell {
    fn get(&self) -> PiProcessState {
        state_from_u8(self.process.load(Ordering::Acquire))
    }

    fn set(&self, state: PiProcessState) {
        self.process.store(state_to_u8(state), Ordering::Release);
        self.clear_unless_running(state);
    }

    /// Atomically moves to `to` only from a state accepted by `from`.
    fn transition(&self, from: impl Fn(PiProcessState) -> bool, to: PiProcessState) -> bool {
        let mut current = self.process.load(Ordering::Acquire);
        while from(state_from_u8(current)) {
            match self.process.compare_exchange_weak(
                current,
                state_to_u8(to),
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    self.clear_unless_running(to);
                    return true;
                }
                Err(actual) => current = actual,
            }
        }
        false
    }

    fn clear_unless_running(&self, state: PiProcessState) {
        if state != PiProcessState::Running {
            self.next_prompt_ready.store(false, Ordering::Release);
            *self
                .cache_keep_alive
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        }
    }
}

const fn is_live(state: PiProcessState) -> bool {
    matches!(state, PiProcessState::Starting | PiProcessState::Running)
}

const fn state_from_u8(value: u8) -> PiProcessState {
    match value {
        1 => PiProcessState::Starting,
        2 => PiProcessState::Running,
        3 => PiProcessState::Stopping,
        4 => PiProcessState::Failed,
        _ => PiProcessState::Stopped,
    }
}

const fn state_to_u8(state: PiProcessState) -> u8 {
    match state {
        PiProcessState::Stopped => 0,
        PiProcessState::Starting => 1,
        PiProcessState::Running => 2,
        PiProcessState::Stopping => 3,
        PiProcessState::Failed => 4,
    }
}

#[derive(Clone, Debug, Default)]
pub struct PiLaunchOptions {
    pub session_path: Option<String>,
    pub no_session: bool,
    pub user_scope: bool,
    pub disable_resources: bool,
    pub disable_builtin_tools: bool,
    pub disable_extension_discovery: bool,
    pub disable_context_files: bool,
    pub extensions: Vec<String>,
    pub builtin_extensions: Vec<BuiltinExtension>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub system_prompt: Option<String>,
}

#[derive(Clone)]
pub(crate) struct SessionSnapshotReader {
    metadata: Arc<StdMutex<PiSessionSnapshot>>,
    state: Arc<StateCell>,
}

impl SessionSnapshotReader {
    pub(crate) fn detach(&self) {
        self.state.detached.send_replace(true);
    }

    pub(crate) async fn wait_for_detach(&self) {
        let _ = self
            .state
            .detached
            .subscribe()
            .wait_for(|detached| *detached)
            .await;
    }

    pub(crate) fn server_client(&self) -> Option<Arc<ServerClient>> {
        self.state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn cache_keep_alive(&self) -> Option<pilo_domain::CacheKeepAliveStatus> {
        self.state
            .cache_keep_alive
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn snapshot(&self) -> PiSessionSnapshot {
        let mut snapshot = self
            .metadata
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        snapshot.state = self.state.get();
        snapshot
    }
}

pub struct ServerPiSession {
    agent_start_observer: Option<Arc<dyn Fn(u64) + Send + Sync>>,
    builtin_extensions: Vec<BuiltinExtension>,
    generation: u64,
    snapshot_metadata: Arc<StdMutex<PiSessionSnapshot>>,
    state: Arc<StateCell>,
    stream_id: Option<String>,
    event_task: Option<JoinHandle<()>>,
    recovery: Option<(Weak<ServerManager>, Connection)>,
    stop_task: Option<JoinHandle<Result<(), String>>>,
}

impl Default for ServerPiSession {
    fn default() -> Self {
        Self::with_builtin_extensions(Vec::new())
    }
}

const STOP_TIMEOUT: Duration = Duration::from_secs(5);

async fn stop_stream(
    client: &ServerClient,
    stream_id: &str,
    only_if_idle: bool,
) -> Result<(), String> {
    tokio::time::timeout(STOP_TIMEOUT, async {
        loop {
            match client
                .request(
                    "pi.stop",
                    json!({ "streamId": stream_id, "onlyIfIdle": only_if_idle }),
                )
                .await
            {
                Err(error) if error.contains("request capacity exhausted") => {
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
                result => return result.map(|_| ()),
            }
        }
    })
    .await
    .map_err(|_| "timed out while stopping Pi stream".to_owned())?
}

async fn stop_owned_stream(
    client: Arc<ServerClient>,
    stream_id: String,
    recovery: Option<(Weak<ServerManager>, Connection)>,
) -> Result<(), String> {
    let mut result = stop_stream(&client, &stream_id, false).await;
    if let Some((servers, connection)) = recovery {
        let mut delay = Duration::from_millis(250);
        while result.is_err() {
            let Some(manager) = servers.upgrade() else {
                break;
            };
            if manager.is_shutting_down() {
                break;
            }
            match manager.recover_ssh_client(&connection).await {
                Ok(Some(next)) => {
                    // pi.stop is idempotent for this daemon and stream ID, even if its ACK was lost.
                    result = stop_stream(&next, &stream_id, false).await;
                    if result.is_ok() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(error) => result = Err(error),
            }
            drop(manager);
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(10));
        }
    }
    if let Err(error) = &result {
        log::warn!(target: "pilo-server", "failed to clean up Pi stream '{stream_id}': {error}");
    }
    result
}

impl Drop for ServerPiSession {
    fn drop(&mut self) {
        self.schedule_cleanup();
    }
}

impl ServerPiSession {
    pub(crate) fn observe_agent_starts(&mut self, observe: impl Fn(u64) + Send + Sync + 'static) {
        self.agent_start_observer = Some(Arc::new(observe));
    }

    pub(crate) fn with_builtin_extensions(builtin_extensions: Vec<BuiltinExtension>) -> Self {
        Self {
            agent_start_observer: None,
            builtin_extensions,
            generation: 0,
            snapshot_metadata: Arc::new(StdMutex::new(PiSessionSnapshot {
                generation: 0,
                state: PiProcessState::Stopped,
                connection: None,
                project_id: None,
            })),
            state: Arc::new(StateCell::default()),
            stream_id: None,
            event_task: None,
            recovery: None,
            stop_task: None,
        }
    }

    pub(crate) fn cache_keep_alive_ready(&self) -> bool {
        self.state
            .cache_keep_alive
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .is_some_and(|status| status.ready)
    }

    pub(crate) fn builtin_extensions(&self) -> &[BuiltinExtension] {
        &self.builtin_extensions
    }

    pub(crate) fn uses_ssh_workspace(&self) -> bool {
        self.builtin_extensions
            .iter()
            .any(|extension| matches!(extension, BuiltinExtension::SshWorkspace { .. }))
    }

    pub(crate) fn next_prompt_ready(&self) -> bool {
        self.state.next_prompt_ready.load(Ordering::Acquire)
    }

    fn schedule_cleanup(&mut self) {
        if let Some(task) = self.event_task.take() {
            task.abort();
        }
        let Some(client) = self
            .state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
        else {
            return;
        };
        let Some(stream_id) = self.stream_id.take() else {
            return;
        };
        let recovery = self.recovery.take();
        // Dropping the handle detaches a stop that is already waiting for SSH.
        if self.stop_task.take().is_some() {
            return;
        }
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => {
                runtime.spawn(stop_owned_stream(client, stream_id, recovery));
            }
            Err(error) => {
                log::warn!(target: "pilo-server", "Pi stream cleanup has no runtime: {error}")
            }
        }
    }

    pub fn stream_id(&self) -> Option<&str> {
        self.stream_id.as_deref()
    }

    pub(crate) fn snapshot_reader(&self) -> SessionSnapshotReader {
        SessionSnapshotReader {
            metadata: Arc::clone(&self.snapshot_metadata),
            state: Arc::clone(&self.state),
        }
    }

    pub fn snapshot(&self) -> PiSessionSnapshot {
        self.snapshot_reader().snapshot()
    }

    /// Probe user configuration without requiring or indexing a project.
    pub(crate) async fn spawn_connection<S: RuntimeEventSink>(
        &mut self,
        servers: Arc<ServerManager>,
        sink: S,
        connection: &Connection,
    ) -> Result<PiSessionSnapshot, String> {
        let project = Project {
            id: String::new(),
            name: String::new(),
            path: String::new(),
            connection: connection.clone(),
            metadata: pilo_domain::ProjectMetadata {
                cwd: String::new(),
                git_branch: None,
                pi_version: String::new(),
                refreshed_at_ms: 0,
            },
            created_at_ms: 0,
            last_opened_at_ms: 0,
        };
        self.spawn(
            servers,
            sink,
            &project,
            PiLaunchOptions {
                no_session: true,
                user_scope: true,
                disable_builtin_tools: true,
                disable_context_files: true,
                ..PiLaunchOptions::default()
            },
        )
        .await
    }

    pub async fn spawn<S: RuntimeEventSink>(
        &mut self,
        servers: Arc<ServerManager>,
        sink: S,
        project: &Project,
        mut options: PiLaunchOptions,
    ) -> Result<PiSessionSnapshot, String> {
        if matches!(
            self.state.get(),
            PiProcessState::Starting | PiProcessState::Running | PiProcessState::Stopping
        ) {
            return Err("Pi process is already active".to_owned());
        }

        self.builtin_extensions = options.builtin_extensions.clone();
        // A failed generation may still own a server stream. Do not overwrite it.
        self.schedule_cleanup();
        let model_probe = options.user_scope
            || options
                .builtin_extensions
                .iter()
                .any(|extension| matches!(extension, BuiltinExtension::ModelCatalog));
        if model_probe {
            // Probes skip user extensions; explicitly selected Pilo built-ins still load.
            options.disable_extension_discovery = true;
            options.extensions.clear();
        }
        let started = Instant::now();
        let client = servers.client(&project.connection).await;
        if model_probe {
            super::debug_trace::runtime_trace(
                "model_catalog.server_ready.end",
                None,
                None,
                json!({
                    "projectId": project.id,
                    "ok": client.is_ok(),
                    "elapsedMs": started.elapsed().as_millis(),
                }),
            );
        }
        let client = client?;
        let generation = self.generation.saturating_add(1);
        self.generation = generation;
        *self
            .snapshot_metadata
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = PiSessionSnapshot {
            generation,
            state: PiProcessState::Starting,
            connection: Some(project.connection.clone()),
            project_id: Some(project.id.clone()),
        };
        self.state.set(PiProcessState::Starting);
        sink.send(RuntimeEvent::ProcessState {
            generation,
            state: PiProcessState::Starting,
        });

        let stream_id = format!(
            "pi-{}-{}",
            std::process::id(),
            STREAM_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        *self
            .state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(client.clone());
        self.recovery = matches!(
            project.connection.kind,
            pilo_domain::ConnectionKind::Ssh { .. }
        )
        .then(|| (Arc::downgrade(&servers), project.connection.clone()));
        let event_task = spawn_event_task(
            Arc::clone(&client),
            sink.clone(),
            Arc::clone(&self.state),
            stream_id.clone(),
            generation,
            self.recovery.clone(),
            self.agent_start_observer.clone(),
        );
        self.stream_id = Some(stream_id.clone());
        self.event_task = Some(event_task);
        // Record ownership before awaiting the acknowledgement, so cancellation
        // and a lost pi.start response still have a stream to clean up.
        let started = Instant::now();
        let started_process = client
            .request(
                "pi.start",
                json!({
                    "streamId": stream_id,
                    "project": project.path,
                    "sessionPath": options.session_path,
                    "noSession": options.no_session,
                    "userScope": options.user_scope,
                    "disableResources": options.disable_resources,
                    "extensions": options.extensions,
                    "builtinExtensions": options.builtin_extensions,
                    "provider": options.provider,
                    "model": options.model,
                    "thinking": options.thinking,
                    "systemPrompt": options.system_prompt,
                    "piExecutable": project.connection.pi_executable,
                    "disableBuiltinTools": options.disable_builtin_tools,
                    "disableExtensionDiscovery": options.disable_extension_discovery,
                    "disableContextFiles": options.disable_context_files,
                }),
            )
            .await;
        if model_probe {
            super::debug_trace::runtime_trace(
                "model_catalog.process_spawn.end",
                None,
                Some(&stream_id),
                json!({
                    "projectId": project.id,
                    "ok": started_process.is_ok(),
                    "elapsedMs": started.elapsed().as_millis(),
                }),
            );
        }
        if let Err(error) = started_process {
            if let Err(stop_error) = self.stop().await {
                log::warn!(target: "pilo-server", "failed to roll back Pi startup: {stop_error}");
                self.schedule_cleanup();
            }
            self.state.set(PiProcessState::Failed);
            sink.send(RuntimeEvent::RuntimeError {
                generation,
                code: RuntimeErrorCode::SpawnFailed,
                message: error.clone(),
            });
            sink.send(RuntimeEvent::ProcessState {
                generation,
                state: PiProcessState::Failed,
            });
            return Err(error);
        }

        self.state.set(PiProcessState::Running);
        sink.send(RuntimeEvent::ProcessState {
            generation,
            state: PiProcessState::Running,
        });
        Ok(self.snapshot())
    }

    pub async fn send_rpc(&self, mut command: Value) -> Result<(), String> {
        if !command.is_object() {
            return Err("RPC command must be a JSON object".to_owned());
        }
        // Older servers forward unknown commands to Pi, which rejects this
        // rather than executing an unchecked clear_queue.
        if command["type"] == "clear_queue" && command.get("piloQueueOwner").is_some() {
            command["type"] = json!("pilo_clear_owned_queue");
        }
        let client = self
            .state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or_else(|| "Pi process is not running".to_owned())?;
        let stream_id = self
            .stream_id
            .as_ref()
            .ok_or_else(|| "Pi process is not running".to_owned())?;
        let reader = self.snapshot_reader();
        tokio::select! {
            biased;
            () = reader.wait_for_detach() => Err("Pi session was stopped".to_owned()),
            result = client.request(
                "pi.send",
                json!({ "streamId": stream_id, "command": command }),
            ) => result.map(|_| ()),
        }
    }

    pub(crate) async fn interrupt(&self, queue_owner: Option<String>) -> Result<Value, String> {
        let reader = self.snapshot_reader();
        let (Some(client), Some(stream_id)) = (reader.server_client(), self.stream_id()) else {
            return Ok(json!({ "stopped": true, "queues": [] }));
        };
        client
            .request(
                "pi.interrupt",
                json!({ "streamId": stream_id, "queueOwner": queue_owner }),
            )
            .await
    }

    pub(crate) async fn check_idle(&self) -> Result<(), String> {
        let client = self
            .state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let (Some(client), Some(stream_id)) = (client, &self.stream_id) {
            let reader = self.snapshot_reader();
            tokio::select! {
                biased;
                () = reader.wait_for_detach() => return Err("Pi session was stopped".to_owned()),
                result = client.request("pi.check_idle", json!({ "streamId": stream_id })) => { result?; }
            }
        }
        Ok(())
    }

    pub(crate) async fn stop_if_idle(&mut self) -> Result<PiSessionSnapshot, String> {
        self.stop_inner(true).await
    }

    pub async fn stop(&mut self) -> Result<PiSessionSnapshot, String> {
        self.stop_inner(false).await
    }

    async fn stop_inner(&mut self, only_if_idle: bool) -> Result<PiSessionSnapshot, String> {
        let client = self
            .state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        // Failed and Stopped are terminal for a generation; stopping only cleans up.
        let Some(client) = client else {
            self.state.transition(
                |state| state != PiProcessState::Failed,
                PiProcessState::Stopped,
            );
            return Ok(self.snapshot());
        };
        let Some(stream_id) = self.stream_id.as_ref() else {
            self.state.transition(
                |state| state != PiProcessState::Failed,
                PiProcessState::Stopped,
            );
            return Ok(self.snapshot());
        };
        if !only_if_idle {
            self.state.transition(is_live, PiProcessState::Stopping);
        }
        let result = if only_if_idle {
            // Resource changes only use this path for Host-side SSH workspace processes.
            stop_stream(&client, stream_id, true).await?;
            if let Some(task) = self.event_task.take() {
                task.abort();
            }
            Ok(())
        } else if let Some(recovery) = self.recovery.clone() {
            if let Some(task) = self.event_task.take() {
                task.abort();
            }
            let task = self.stop_task.get_or_insert_with(|| {
                tokio::spawn(stop_owned_stream(client, stream_id.clone(), Some(recovery)))
            });
            match tokio::time::timeout(STOP_TIMEOUT, task).await {
                Ok(result) => {
                    self.stop_task = None;
                    result
                        .map_err(|error| error.to_string())
                        .and_then(|result| result)
                }
                Err(_) => {
                    Err("timed out while stopping Pi stream; SSH cleanup is pending".to_owned())
                }
            }
        } else {
            let result = stop_stream(&client, stream_id, false).await;
            if let Some(task) = self.event_task.take() {
                task.abort();
            }
            result
        };
        self.state.transition(
            |state| is_live(state) || state == PiProcessState::Stopping,
            if result.is_ok() {
                PiProcessState::Stopped
            } else {
                PiProcessState::Failed
            },
        );
        result?;
        self.state
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        self.stream_id = None;
        self.recovery = None;
        Ok(self.snapshot())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::server_pi_events::push_coalesced_runtime_event;
    use super::{PiProcessState, RuntimeEvent, ServerPiSession, StateCell, is_live};

    #[test]
    fn state_transitions_only_leave_accepted_states() {
        let state = StateCell::default();
        state.set(PiProcessState::Failed);
        assert!(!state.transition(is_live, PiProcessState::Stopping));
        assert_eq!(state.get(), PiProcessState::Failed);

        state.set(PiProcessState::Running);
        assert!(state.transition(is_live, PiProcessState::Stopping));
        // stdout_closed racing a stop must not overwrite Stopping.
        assert!(!state.transition(is_live, PiProcessState::Failed));
        assert_eq!(state.get(), PiProcessState::Stopping);
    }

    #[tokio::test]
    async fn stopping_a_failed_generation_keeps_it_failed() {
        let mut session = ServerPiSession::default();
        session.state.set(PiProcessState::Failed);
        assert_eq!(session.stop().await.unwrap().state, PiProcessState::Failed);

        session.state.set(PiProcessState::Running);
        assert_eq!(session.stop().await.unwrap().state, PiProcessState::Stopped);
    }

    #[test]
    fn coalesces_adjacent_text_and_thinking_deltas() {
        let mut events = Vec::new();
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::AssistantTextDelta {
                generation: 3,
                delta: "hel".to_owned(),
            },
        );
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::AssistantTextDelta {
                generation: 3,
                delta: "lo".to_owned(),
            },
        );
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::AssistantThinkingDelta {
                generation: 3,
                delta: "a".to_owned(),
            },
        );
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::AssistantThinkingDelta {
                generation: 3,
                delta: "b".to_owned(),
            },
        );

        assert_eq!(
            events,
            vec![
                RuntimeEvent::AssistantTextDelta {
                    generation: 3,
                    delta: "hello".to_owned(),
                },
                RuntimeEvent::AssistantThinkingDelta {
                    generation: 3,
                    delta: "ab".to_owned(),
                },
            ]
        );
    }

    #[test]
    fn keeps_only_latest_adjacent_tool_update() {
        let mut events = Vec::new();
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::ToolExecutionUpdate {
                generation: 5,
                tool_call_id: "call-1".to_owned(),
                tool_name: "read".to_owned(),
                args: json!({ "path": "a" }),
                partial_result: json!({ "content": "first" }),
            },
        );
        push_coalesced_runtime_event(
            &mut events,
            RuntimeEvent::ToolExecutionUpdate {
                generation: 5,
                tool_call_id: "call-1".to_owned(),
                tool_name: "read".to_owned(),
                args: json!({ "path": "a" }),
                partial_result: json!({ "content": "latest" }),
            },
        );

        assert_eq!(
            events,
            vec![RuntimeEvent::ToolExecutionUpdate {
                generation: 5,
                tool_call_id: "call-1".to_owned(),
                tool_name: "read".to_owned(),
                args: json!({ "path": "a" }),
                partial_result: json!({ "content": "latest" }),
            }]
        );
    }
}
