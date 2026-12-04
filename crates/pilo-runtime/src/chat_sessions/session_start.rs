use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tokio::sync::oneshot;

use pilo_domain::Project;

use super::{
    super::{
        debug_trace::runtime_trace,
        events::{PiProcessState, RuntimeEventBus},
        server_client::ServerManager,
        server_pi::{PiLaunchOptions, ServerPiSession},
        session_snapshot::PiSessionSnapshot,
    },
    ChatProcess, ChatSessionLaunch, ChatSessions,
    auto_title::AutoTitleSink,
    draft,
    event_sink::ChatEventSink,
};

impl ChatSessions {
    async fn spawn_if_needed(
        &self,
        process: &Arc<ChatProcess>,
        session: &mut ServerPiSession,
        servers: Arc<ServerManager>,
        events: RuntimeEventBus,
        project: &Project,
        session_key: &str,
    ) -> Result<PiSessionSnapshot, String> {
        let snapshot = session.snapshot();
        if snapshot.state == PiProcessState::Running {
            return Ok(snapshot);
        }
        process.prepared.store(false, Ordering::Release);
        process.initialized.store(false, Ordering::Release);
        *process
            .control_reply
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = None;
        *process
            .pending_prompt_id
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = None;
        process
            .initialization_stderr
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clear();
        let session_path = process
            .session_path
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        // CLI-launched saved sessions also invalidate suggestions on a new turn.
        let prediction = (!process.no_session)
            .then(|| servers.host_runtime().ok())
            .flatten()
            .map(|runtime| {
                crate::next_prompt::NextPromptObserver::new(
                    &runtime,
                    project.id.clone(),
                    session_key.to_owned(),
                    Arc::clone(&process.closed),
                    session
                        .builtin_extensions()
                        .contains(&pilo_protocol::BuiltinExtension::NextPrompt),
                )
            });
        let turn = Arc::clone(&process.turn);
        let turn_events = events.clone();
        let prediction_at_start = prediction.clone();
        let path_at_start = Arc::clone(&process.session_path);
        let closed = Arc::clone(&process.closed);
        session.observe_agent_starts(move |generation| {
            if let Some(prediction) = &prediction_at_start
                && !closed.load(Ordering::Acquire)
            {
                prediction.started(
                    path_at_start
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .clone(),
                );
            }
            turn.agent_start(&turn_events, generation);
        });
        runtime_trace(
            "chat.spawn.begin",
            Some(session_key),
            None,
            json!({
                "projectId": project.id,
                "hasSessionPath": session_path.is_some(),
                "noSession": process.no_session,
            }),
        );
        let draft = if !process.no_session
            && session_path.is_none()
            && draft::persistent_id(session_key, &project.id).is_some()
        {
            servers
                .host_runtime()
                .ok()
                .map(|runtime| (runtime.db.clone(), Arc::new(AtomicBool::new(false))))
        } else {
            None
        };
        let sink = AutoTitleSink {
            process: Arc::downgrade(process),
            servers: Arc::downgrade(&servers),
            prediction,
            chat: ChatEventSink {
                turn: Arc::clone(&process.turn),
                events,
                session_key: session_key.to_owned(),
                project_id: project.id.clone(),
                control_reply: Arc::clone(&process.control_reply),
                initialization_stderr: Arc::clone(&process.initialization_stderr),
                session_path: Arc::clone(&process.session_path),
                no_session: process.no_session,
                draft,
                active_turn: Arc::clone(&process.active_turn),
                compacting: Arc::clone(&process.compacting),
                pending_prompt_id: Arc::clone(&process.pending_prompt_id),
                closed: Arc::clone(&process.closed),
                queues: Arc::clone(&self.queues),
                run_config_runtime: servers
                    .host_runtime()
                    .ok()
                    .map(|runtime| runtime.downgrade()),
            },
        };
        let options = PiLaunchOptions {
            session_path,
            no_session: process.no_session,
            extensions: process.extensions.clone(),
            builtin_extensions: session.builtin_extensions().to_vec(),
            disable_builtin_tools: process.disable_builtin_tools,
            disable_extension_discovery: process.disable_extension_discovery,
            disable_context_files: process.disable_context_files,
            ..PiLaunchOptions::default()
        };
        // Read before the start, so a deletion during it keeps the key sealed.
        let (queues, key) = (Arc::clone(&self.queues), session_key.to_owned());
        let seal = tokio::task::spawn_blocking(move || queues.seal(&key))
            .await
            .map_err(|error| error.to_string())
            .and_then(|seal| seal);
        let reader = session.snapshot_reader();
        let result = tokio::select! {
            biased;
            () = reader.wait_for_detach() => Err("Pi session was stopped".to_owned()),
            result = session.spawn(servers, sink, project, options) => result,
        };
        match &result {
            Ok(snapshot) => {
                // A session that started under this key may queue again, even if an
                // earlier one was deleted; a failed start leaves the key sealed.
                let (queues, key) = (Arc::clone(&self.queues), session_key.to_owned());
                let revived = match seal {
                    Ok(before) => tokio::task::spawn_blocking(move || queues.revive(&key, before))
                        .await
                        .map_err(|error| error.to_string())
                        .and_then(|revived| revived),
                    Err(error) => Err(error),
                };
                if let Err(error) = revived {
                    log::warn!(target: "chat-queue", "kept {session_key} sealed: {error}");
                }
                runtime_trace(
                    "chat.spawn.end",
                    Some(session_key),
                    session.stream_id(),
                    json!({
                        "ok": true,
                        "generation": snapshot.generation,
                        "state": snapshot.state,
                    }),
                );
            }
            Err(error) => runtime_trace(
                "chat.spawn.end",
                Some(session_key),
                session.stream_id(),
                json!({ "ok": false, "error": error }),
            ),
        }
        result
    }

    async fn wait_for_control_response(
        process: &Arc<ChatProcess>,
        session: &ServerPiSession,
        session_key: &str,
        command: Value,
    ) -> Result<(), String> {
        let started = Instant::now();
        let command_type = command
            .get("type")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let command_id = command.get("id").and_then(Value::as_str).map(str::to_owned);
        runtime_trace(
            "chat.control.begin",
            Some(session_key),
            session.stream_id(),
            json!({ "command": command_type, "id": command_id, "timeoutMs": 30_000 }),
        );
        let (sender, response) = oneshot::channel();
        {
            let mut reply = process
                .control_reply
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if process.closed.load(Ordering::Acquire) {
                return Err("project is closing".to_owned());
            }
            *reply = Some(sender);
        }
        let result = async {
            session.send_rpc(command).await?;
            runtime_trace(
                "chat.control.sent",
                Some(session_key),
                session.stream_id(),
                json!({ "command": command_type, "id": command_id, "elapsedMs": started.elapsed().as_millis() }),
            );
            tokio::time::timeout(Duration::from_secs(30), response)
                .await
                .map_err(|_| "Pi session initialization timed out".to_owned())?
                .map_err(|_| "Pi session initialization channel closed".to_owned())?
        }
        .await;
        runtime_trace(
            "chat.control.end",
            Some(session_key),
            session.stream_id(),
            json!({
                "command": command_type, "id": command_id, "ok": result.is_ok(),
                "elapsedMs": started.elapsed().as_millis(),
                "timedOut": result.as_ref().err().is_some_and(|error| error.contains("timed out")),
            }),
        );
        if result.is_err() {
            *process
                .control_reply
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = None;
        }
        result
    }

    pub async fn prepare(
        &self,
        servers: Arc<ServerManager>,
        events: RuntimeEventBus,
        project: Project,
        session_key: String,
        launch: ChatSessionLaunch,
        policy: tokio::sync::OwnedRwLockReadGuard<()>,
    ) -> Result<PiSessionSnapshot, String> {
        let sessions = self.clone();
        // The HTTP caller may time out; readiness and failure cleanup still
        // belong to the Host, not to the lifetime of that request future.
        tokio::spawn(async move {
            let _policy = policy;
            sessions
                .prepare_inner(servers, events, project, session_key, launch)
                .await
        })
        .await
        .map_err(|error| format!("Pi preparation task failed: {error}"))?
    }

    async fn prepare_inner(
        &self,
        servers: Arc<ServerManager>,
        events: RuntimeEventBus,
        project: Project,
        session_key: String,
        launch: ChatSessionLaunch,
    ) -> Result<PiSessionSnapshot, String> {
        runtime_trace(
            "chat.prepare.begin",
            Some(&session_key),
            None,
            json!({
                "hasSessionPath": launch.session_path.is_some(),
                "noSession": launch.no_session,
            }),
        );
        let process = self
            .process(&project, &session_key, &launch, &events)
            .await?;
        let lock_started = Instant::now();
        let mut session = process.session.lock().await;
        runtime_trace(
            "chat.prepare.locked",
            Some(&session_key),
            session.stream_id(),
            json!({ "lockWaitMs": lock_started.elapsed().as_millis() }),
        );
        if process.closed.load(Ordering::Acquire) {
            return Err("project is closing".to_owned());
        }
        let snapshot = self
            .spawn_if_needed(
                &process,
                &mut session,
                servers,
                events,
                &project,
                &session_key,
            )
            .await?;
        if process.prepared.load(Ordering::Acquire) {
            runtime_trace(
                "chat.prepare.end",
                Some(&session_key),
                session.stream_id(),
                json!({ "ok": true, "cached": true, "generation": snapshot.generation }),
            );
            return Ok(snapshot);
        }
        let prepared = Self::wait_for_control_response(
            &process,
            &session,
            &session_key,
            serde_json::json!({ "id": "pilo-session-prepare", "type": "get_state" }),
        )
        .await;
        if let Err(error) = prepared {
            runtime_trace(
                "chat.prepare.end",
                Some(&session_key),
                session.stream_id(),
                json!({ "ok": false, "error": error }),
            );
            process.prepared.store(false, Ordering::Release);
            process.initialized.store(false, Ordering::Release);
            let _ = session.stop().await;
            return Err(error);
        }
        process.prepared.store(true, Ordering::Release);
        if launch.session_path.is_some() || process.no_session {
            // Pi was launched with --session, so the readiness get_state also proves
            // the requested historical session is fully loaded. --no-session starts
            // with an in-memory session that needs no additional new_session RPC.
            process.initialized.store(true, Ordering::Release);
        }
        let snapshot = session.snapshot();
        runtime_trace(
            "chat.prepare.end",
            Some(&session_key),
            session.stream_id(),
            json!({ "ok": true, "cached": false, "generation": snapshot.generation }),
        );
        Ok(snapshot)
    }

    pub async fn ensure(
        &self,
        servers: Arc<ServerManager>,
        events: RuntimeEventBus,
        project: Project,
        session_key: String,
        launch: ChatSessionLaunch,
        policy: tokio::sync::OwnedRwLockReadGuard<()>,
    ) -> Result<PiSessionSnapshot, String> {
        let sessions = self.clone();
        tokio::spawn(async move {
            let _policy = policy;
            sessions
                .ensure_inner(servers, events, project, session_key, launch)
                .await
        })
        .await
        .map_err(|error| format!("Pi initialization task failed: {error}"))?
    }

    async fn ensure_inner(
        &self,
        servers: Arc<ServerManager>,
        events: RuntimeEventBus,
        project: Project,
        session_key: String,
        launch: ChatSessionLaunch,
    ) -> Result<PiSessionSnapshot, String> {
        runtime_trace(
            "chat.ensure.begin",
            Some(&session_key),
            None,
            json!({
                "hasSessionPath": launch.session_path.is_some(),
                "noSession": launch.no_session,
            }),
        );
        let process = self
            .process(&project, &session_key, &launch, &events)
            .await?;
        let lock_started = Instant::now();
        let mut session = process.session.lock().await;
        runtime_trace(
            "chat.ensure.locked",
            Some(&session_key),
            session.stream_id(),
            json!({ "lockWaitMs": lock_started.elapsed().as_millis() }),
        );
        if process.closed.load(Ordering::Acquire) {
            return Err("project is closing".to_owned());
        }
        let snapshot = self
            .spawn_if_needed(
                &process,
                &mut session,
                Arc::clone(&servers),
                events,
                &project,
                &session_key,
            )
            .await?;
        if process.initialized.load(Ordering::Acquire) {
            runtime_trace(
                "chat.ensure.end",
                Some(&session_key),
                session.stream_id(),
                json!({ "ok": true, "cached": true, "generation": snapshot.generation }),
            );
            return Ok(snapshot);
        }
        let resume_path = process
            .session_path
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let command = if launch.session_path.is_some() {
            serde_json::json!({ "id": "pilo-session-init", "type": "get_state" })
        } else {
            match resume_path {
                Some(path) => {
                    serde_json::json!({ "id": "pilo-session-init", "type": "switch_session", "sessionPath": path })
                }
                None => serde_json::json!({ "id": "pilo-session-init", "type": "new_session" }),
            }
        };
        let initialized =
            Self::wait_for_control_response(&process, &session, &session_key, command).await;
        if let Err(error) = initialized {
            runtime_trace(
                "chat.ensure.end",
                Some(&session_key),
                session.stream_id(),
                json!({ "ok": false, "error": error }),
            );
            process.prepared.store(false, Ordering::Release);
            process.initialized.store(false, Ordering::Release);
            let _ = session.stop().await;
            return Err(error);
        }
        process.prepared.store(true, Ordering::Release);
        process.initialized.store(true, Ordering::Release);
        let snapshot = session.snapshot();
        let probe = session
            .builtin_extensions()
            .contains(&pilo_protocol::BuiltinExtension::ModelCatalog);
        let stream_id = session.stream_id().map(str::to_owned);
        drop(session);
        if !probe
            && let Ok(runtime) = servers.host_runtime()
            && let Err(error) = super::run_config::initialized(&runtime, &session_key).await
        {
            log::warn!(target: "chat", "could not load run config for {session_key}: {error}");
        }
        runtime_trace(
            "chat.ensure.end",
            Some(&session_key),
            stream_id.as_deref(),
            json!({ "ok": true, "cached": false, "generation": snapshot.generation }),
        );
        Ok(snapshot)
    }
}
