use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Instant,
};

use serde_json::{Value, json};

use pilo_domain::{ConnectionKind, Project};
use pilo_shared::paths::windows_compare_key;

use super::{
    super::{
        debug_trace::runtime_trace,
        events::{PiProcessState, RuntimeEvent, RuntimeEventEnvelope},
        session_api::unarchive_session_on_prompt,
        storage::Database,
    },
    ChatProcess, ChatSessions,
    turn_projection::{PromptMode, PromptStart},
};

static PROMPT_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
pub(crate) enum PiCommandError {
    NotAccepted(String),
    OutcomeUnknown(String),
}

/// Checked under the registry lock before a command reaches a process.
pub(crate) type Alive<'a> = Option<&'a (dyn Fn() -> bool + Sync)>;

use crate::chat_sessions::queue::DELETED_SESSION;

impl PiCommandError {
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::NotAccepted(message) | Self::OutcomeUnknown(message) => message,
        }
    }
}

pub(crate) fn same_session_file(candidate: &str, path: &str, local_windows: bool) -> bool {
    if !local_windows {
        return candidate == path;
    }
    Path::new(candidate) == Path::new(path)
        || windows_compare_key(candidate) == windows_compare_key(path)
}

impl ChatSessions {
    pub(crate) async fn configure_cache_keep_alive(
        &self,
        session_key: &str,
        settings: Value,
    ) -> Result<(), String> {
        let Some(process) = self
            .registry
            .lock()
            .await
            .processes
            .get(session_key)
            .cloned()
        else {
            return Ok(());
        };
        let session = process.session.lock().await;
        if process.closed.load(Ordering::Acquire)
            || !session.cache_keep_alive_ready()
            || !session
                .builtin_extensions()
                .contains(&pilo_protocol::BuiltinExtension::CacheKeepAlive)
        {
            return Ok(());
        }
        // A registered extension command, never an Agent prompt or an idle-cache touch.
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            session.send_rpc(json!({
                "id": "pilo-cache-keep-alive-config",
                "type": "prompt",
                "message": format!("/pilo-cache-keep-alive {settings}"),
            })),
        )
        .await
        .map_err(|_| "cache keep-alive configuration timed out".to_owned())?
    }

    async fn close_process(
        &self,
        session_key: &str,
        expected: &Arc<ChatProcess>,
        generation: Option<u64>,
    ) -> Option<Arc<ChatProcess>> {
        let (process, events) = {
            let mut registry = self.registry.lock().await;
            // A delayed Stop must not detach a replacement under the same key.
            if !Arc::ptr_eq(registry.processes.get(session_key)?, expected)
                || generation.is_some_and(|generation| {
                    registry
                        .snapshots
                        .get(session_key)
                        .is_some_and(|reader| reader.snapshot().generation != generation)
                })
            {
                return None;
            }
            let process = registry.processes.remove(session_key)?;
            registry.idle_since.remove(session_key);
            process.mark_closed(session_key);
            if let Some(reader) = registry.snapshots.remove(session_key) {
                // Release startup/dispatch that may be holding the session mutex.
                reader.detach();
            }
            (process, registry.events.clone())
        };
        if let Some(events) = events {
            let process = Arc::clone(&process);
            let registry = Arc::clone(&self.registry);
            let session_key = session_key.to_owned();
            // Detach must not wait for a session lock held by startup or RPC work.
            tokio::spawn(async move {
                let snapshot = process.session.lock().await.snapshot();
                let registry = registry.lock().await;
                // Do not send an old stop event to a runtime already replacing this one.
                if !registry.processes.contains_key(&session_key) {
                    events.send(RuntimeEventEnvelope::session(
                        session_key,
                        process.project_id.clone(),
                        RuntimeEvent::ProcessState {
                            generation: snapshot.generation,
                            state: PiProcessState::Stopped,
                        },
                    ));
                }
            });
        }
        Some(process)
    }

    pub(crate) async fn send_input_assistance(
        &self,
        session_key: &str,
        project_id: &str,
        generation: u64,
        cancel: bool,
        command: Value,
    ) -> Result<(), String> {
        let process = self
            .registry
            .lock()
            .await
            .processes
            .get(session_key)
            .cloned()
            .ok_or_else(|| "prediction session is not running".to_owned())?;
        let session = process.session.lock().await;
        let snapshot = session.snapshot();
        if process.closed.load(Ordering::Acquire)
            || process.project_id != project_id
            || snapshot.generation != generation
            || snapshot.state != PiProcessState::Running
            || !process.initialized.load(Ordering::Acquire)
            // The Host also needs identity for the explicit "unavailable" marker.
            || (command["type"] != "get_state" && !session.next_prompt_ready())
            || !session
                .builtin_extensions()
                .contains(&pilo_protocol::BuiltinExtension::NextPrompt)
            || (!cancel
                && (process.active_turn.load(Ordering::Acquire)
                    || process.compacting.load(Ordering::Acquire)))
        {
            runtime_trace(
                "next_prompt.reject",
                Some(session_key),
                session.stream_id(),
                json!({
                    "reason": "process_unavailable",
                    "id": command.get("id"),
                    "generation": snapshot.generation,
                    "expectedGeneration": generation,
                    "state": snapshot.state,
                    "initialized": process.initialized.load(Ordering::Acquire),
                    "ready": session.next_prompt_ready(),
                    "activeTurn": process.active_turn.load(Ordering::Acquire),
                    "compacting": process.compacting.load(Ordering::Acquire),
                    "cancel": cancel,
                }),
            );
            return Err("prediction session is no longer idle or available".to_owned());
        }
        // This registered extension command is not an Agent turn or an idle-cache touch.
        tokio::time::timeout(std::time::Duration::from_secs(2), session.send_rpc(command))
            .await
            .map_err(|_| "prediction transport timed out".to_owned())?
    }

    pub(crate) async fn send(
        &self,
        database: &Database,
        session_key: &str,
        command: Value,
    ) -> Result<(), String> {
        self.send_inner(database, session_key, command, false, None)
            .await
            .map_err(PiCommandError::into_message)
    }

    /// Like `send`, but a session that is not running is reported as not accepted.
    pub(crate) async fn send_command(
        &self,
        database: &Database,
        session_key: &str,
        command: Value,
    ) -> Result<(), PiCommandError> {
        self.send_inner(database, session_key, command, false, None)
            .await
    }

    pub(crate) async fn send_when_idle(
        &self,
        database: &Database,
        session_key: &str,
        command: Value,
    ) -> Result<(), PiCommandError> {
        self.send_inner(database, session_key, command, true, None)
            .await
    }

    /// Sends only while `alive` holds; it is checked under the registry lock,
    /// so a session registered later under the same key never gets the command.
    pub(crate) async fn send_command_while(
        &self,
        database: &Database,
        session_key: &str,
        command: Value,
        alive: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), PiCommandError> {
        self.send_inner(database, session_key, command, false, Some(alive))
            .await
    }

    async fn send_inner(
        &self,
        database: &Database,
        session_key: &str,
        mut command: Value,
        require_idle: bool,
        alive: Alive<'_>,
    ) -> Result<(), PiCommandError> {
        let start_if_idle = command
            .as_object_mut()
            .and_then(|fields| fields.remove("piloStartIfIdle"))
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let title_prompt = command
            .as_object_mut()
            .and_then(|fields| fields.remove("piloTitlePrompt"));
        let command_type = command["type"].as_str().unwrap_or("unknown");
        // A queue owner marks steering submissions from the shared composer.
        let owned = command["piloQueueOwner"]
            .as_str()
            .is_some_and(|owner| !owner.is_empty() && owner.len() <= 64);
        let queued_prompt = match command_type {
            "follow_up" if start_if_idle => Some(("pilo_follow_up_prompt", "followUp")),
            "steer" if owned => Some(("pilo_steer_prompt", "steer")),
            _ => None,
        };
        // Keep slash input queue-only: `prompt` executes extension commands immediately.
        let command_type = if let Some((server_command, streaming_behavior)) =
            queued_prompt.filter(|_| {
                command["message"]
                    .as_str()
                    .is_some_and(|message| !message.starts_with('/'))
            }) {
            // The Server must still apply the stalled-turn guard for queued input.
            command["type"] = json!(server_command);
            command["streamingBehavior"] = json!(streaming_behavior);
            "prompt"
        } else {
            command_type
        }
        .to_owned();
        // UI prompts can queue on autonomous continuation. CLI prompts never opt in.
        if !require_idle
            && command_type == "prompt"
            && let Some(command) = command.as_object_mut()
        {
            command
                .entry("streamingBehavior")
                .or_insert_with(|| Value::String("followUp".to_owned()));
        }
        // Generate an id for callers that send none, so Pi's prompt response can
        // release the preemptive active-turn flag after a preflight rejection.
        if matches!(command_type.as_str(), "prompt" | "steer" | "follow_up")
            && command.is_object()
            && command.get("id").and_then(Value::as_str).is_none()
        {
            command["id"] = Value::String(format!(
                "pilo-prompt-{}",
                PROMPT_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
        }
        let command_id = command.get("id").and_then(Value::as_str).map(str::to_owned);
        let process = {
            let mut registry = self.registry.lock().await;
            if alive.is_some_and(|alive| !alive()) {
                return Err(PiCommandError::NotAccepted(DELETED_SESSION.to_owned()));
            }
            registry.usage_sequence = registry.usage_sequence.saturating_add(1);
            let process = registry
                .processes
                .get(session_key)
                .cloned()
                .ok_or_else(|| {
                    PiCommandError::NotAccepted(format!("session '{session_key}' is not running"))
                })?;
            // Read-only polling must not keep an otherwise idle Pi warm forever.
            if !command_type.starts_with("get_") {
                process
                    .last_used
                    .store(registry.usage_sequence, Ordering::Release);
            }
            process
        };
        let started = Instant::now();
        runtime_trace(
            "chat.send.wait_lock",
            Some(session_key),
            None,
            json!({ "command": command_type, "id": command_id }),
        );
        let session = process.session.lock().await;
        let lock_wait_ms = started.elapsed().as_millis();
        if process.closed.load(Ordering::Acquire) {
            return Err(PiCommandError::NotAccepted("project is closing".to_owned()));
        }
        if require_idle {
            if !process.initialized.load(Ordering::Acquire)
                || session.snapshot().state != PiProcessState::Running
            {
                return Err(PiCommandError::NotAccepted(
                    "session is not ready; message was not sent".to_owned(),
                ));
            }
            if process.active_turn.load(Ordering::Acquire)
                || process.compacting.load(Ordering::Acquire)
            {
                return Err(PiCommandError::NotAccepted(
                    "session is busy; message was not sent".to_owned(),
                ));
            }
            // This is a read-only RPC; even a lost reply means the prompt was never attempted.
            session
                .check_idle()
                .await
                .map_err(PiCommandError::NotAccepted)?;
        }
        runtime_trace(
            "chat.send.begin",
            Some(session_key),
            session.stream_id(),
            json!({ "command": command_type, "id": command_id, "lockWaitMs": lock_wait_ms }),
        );
        // Manual naming wins, and switches can reuse the same Pi generation.
        if matches!(
            command_type.as_str(),
            "set_session_name" | "new_session" | "switch_session" | "fork" | "clone"
        ) {
            process.disable_auto_title();
        }
        // Protect the gap between accepting a prompt and its first Pi event.
        let work_flag = match command_type.as_str() {
            "prompt" => Some(&process.active_turn),
            "compact" => Some(&process.compacting),
            _ => None,
        };
        let was_active = work_flag.is_some_and(|flag| flag.swap(true, Ordering::AcqRel));
        // Pi does not serialize compactions, and one flag cannot track two of them.
        if command_type == "compact" && was_active {
            return Err(PiCommandError::NotAccepted(
                "session is already compacting; compaction was not started".to_owned(),
            ));
        }
        // Only the prompt that flipped an idle flag owns it. A rejected prompt must
        // not clear a turn that was already running when it was sent.
        let mut owns_prompt_flag = false;
        if command_type == "prompt"
            && !was_active
            && let Some(id) = command_id.as_deref()
        {
            *process
                .pending_prompt_id
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = Some(id.to_owned());
            let text = title_prompt
                .as_ref()
                .and_then(Value::as_str)
                .or_else(|| command["message"].as_str())
                .unwrap_or_default();
            process.capture_title_prompt(session.snapshot().generation, id, text);
            owns_prompt_flag = true;
        }
        let prompt_path = if matches!(command_type.as_str(), "prompt" | "steer" | "follow_up") {
            process
                .session_path
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone()
        } else {
            None
        };
        let result = if matches!(command_type.as_str(), "prompt" | "steer" | "follow_up") {
            let mode = if command_type == "steer"
                || (was_active && command["streamingBehavior"] == "steer")
            {
                PromptMode::Steer
            } else if command_type == "follow_up"
                || was_active
                || process.compacting.load(Ordering::Acquire)
            {
                PromptMode::Queued
            } else {
                PromptMode::Idle
            };
            process
                .turn
                .send_prompt(
                    &process.events,
                    PromptStart {
                        generation: session.snapshot().generation,
                        path: prompt_path.clone(),
                        id: command_id.clone(),
                        mode,
                    },
                    || async {
                        if process.closed.load(Ordering::Acquire) {
                            return Err("project is closing".to_owned());
                        }
                        session.send_rpc(command).await
                    },
                )
                .await
        } else {
            session.send_rpc(command).await
        };
        if result.is_err()
            && !was_active
            && let Some(flag) = work_flag
        {
            flag.store(false, Ordering::Release);
            if owns_prompt_flag {
                *process
                    .pending_prompt_id
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = None;
            }
        }
        runtime_trace(
            "chat.send.end",
            Some(session_key),
            session.stream_id(),
            json!({
                "command": command_type,
                "id": command_id,
                "ok": result.is_ok(),
                "elapsedMs": started.elapsed().as_millis(),
                "error": result.as_ref().err(),
            }),
        );
        if result.is_ok()
            && command_type == "extension_ui_response"
            && let Some(id) = command_id.as_deref().filter(|id| !id.is_empty())
        {
            // Pi does not acknowledge dialog responses. Share only the ID, not the answer.
            process.events.send(RuntimeEventEnvelope::session(
                session_key.to_owned(),
                process.project_id.clone(),
                RuntimeEvent::RpcMessage {
                    generation: session.snapshot().generation,
                    message: json!({"type": "extension_ui_response", "id": id}),
                },
            ));
        }
        drop(session);
        if !process.no_session
            && result.is_ok()
            && let Some(path) = prompt_path
        {
            let unarchive = database
                .write(move |db| {
                    unarchive_session_on_prompt(db, &process.events, &process.project_id, &path)
                })
                .await;
            if let Err(error) = unarchive {
                log::warn!(target: "session-index", "failed to unarchive session after prompt: {error}");
            }
        }
        result.map_err(PiCommandError::OutcomeUnknown)
    }

    async fn resource_change_candidates(
        &self,
        projects: &[String],
    ) -> Vec<(String, Arc<ChatProcess>)> {
        self.registry
            .lock()
            .await
            .processes
            .iter()
            .filter(|(_, process)| projects.contains(&process.project_id))
            .map(|(key, process)| (key.clone(), Arc::clone(process)))
            .collect()
    }

    pub(crate) async fn check_idle_for_resource_change(
        &self,
        projects: &[String],
    ) -> Result<(), String> {
        for (_, process) in self.resource_change_candidates(projects).await {
            let session = process.session.lock().await;
            if session.uses_ssh_workspace() {
                if process.active_turn.load(Ordering::Acquire)
                    || process.compacting.load(Ordering::Acquire)
                {
                    return Err(super::super::pi_workspace::RESOURCES_BUSY.to_owned());
                }
                session.check_idle().await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn stop_for_resource_change(&self, projects: &[String]) -> Result<(), String> {
        for (key, process) in self.resource_change_candidates(projects).await {
            // Keep the process registered if stop fails so a later save can try again.
            let mut session = process.session.lock().await;
            if session.uses_ssh_workspace() {
                session.stop_if_idle().await?;
                self.close_process(&key, &process, None).await;
            }
        }
        Ok(())
    }

    async fn cancel_start_and_find(
        &self,
        session_key: &str,
        alive: Alive<'_>,
    ) -> Result<Option<Arc<ChatProcess>>, String> {
        let mut registry = self.registry.lock().await;
        if alive.is_some_and(|alive| !alive()) {
            return Err(DELETED_SESSION.to_owned());
        }
        if let Some(start) = registry
            .pending_starts
            .remove(session_key)
            .and_then(|start| start.upgrade())
        {
            start.send_replace(true);
        }
        Ok(registry.processes.get(session_key).cloned())
    }

    pub(crate) async fn interrupt(
        &self,
        session_key: String,
        queue_owner: Option<String>,
        alive: Alive<'_>,
    ) -> Result<Value, String> {
        let Some(process) = self.cancel_start_and_find(&session_key, alive).await? else {
            return Ok(json!({"queues": []}));
        };
        let sessions = self.clone();
        // Finish the operation even if the requester switches away or disconnects.
        tokio::spawn(async move {
            if !process.initialized.load(Ordering::Acquire) {
                sessions
                    .stop_process(&session_key, &process, None, Some("user_stop"))
                    .await?;
                return Ok(json!({"queues": []}));
            }
            let _files = sessions
                .session_file_gate(&process.project_id)
                .await
                .read_owned()
                .await;
            let session = process.session.lock().await;
            if process.closed.load(Ordering::Acquire) {
                return Ok(json!({"queues": []}));
            }
            let generation = session.snapshot().generation;
            let result = session.interrupt(queue_owner).await?;
            if result["stopped"] == true {
                sessions
                    .close_process(&session_key, &process, Some(generation))
                    .await;
            }
            Ok(result)
        })
        .await
        .map_err(|error| format!("Pi interrupt task failed: {error}"))?
    }

    pub async fn stop(&self, session_key: &str, reason: Option<&str>) -> Result<(), String> {
        match self
            .cancel_start_and_find(session_key, None)
            .await
            .ok()
            .flatten()
        {
            Some(process) => self.stop_process(session_key, &process, None, reason).await,
            None => Ok(()),
        }
    }

    async fn stop_process(
        &self,
        session_key: &str,
        expected: &Arc<ChatProcess>,
        generation: Option<u64>,
        reason: Option<&str>,
    ) -> Result<(), String> {
        // Explicit stop detaches before awaiting Pi; trash must not race that gap.
        let _files = self
            .session_file_gate(&expected.project_id)
            .await
            .read_owned()
            .await;
        let process = self.close_process(session_key, expected, generation).await;
        let Some(process) = process else {
            runtime_trace(
                "chat.stop",
                Some(session_key),
                None,
                json!({ "found": false, "reason": reason }),
            );
            return Ok(());
        };
        let mut session = process.session.lock().await;
        runtime_trace(
            "chat.stop.begin",
            Some(session_key),
            session.stream_id(),
            json!({
                "found": true,
                "reason": reason,
                "prepared": process.prepared.load(Ordering::Acquire),
                "initialized": process.initialized.load(Ordering::Acquire),
                "activeTurn": process.active_turn.load(Ordering::Acquire),
                "hasSessionPath": process
                    .session_path
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .is_some(),
            }),
        );
        let result = session.stop().await;
        runtime_trace(
            "chat.stop.end",
            Some(session_key),
            session.stream_id(),
            json!({
                "ok": result.is_ok(),
                "reason": reason,
                "error": result.as_ref().err(),
            }),
        );
        result?;
        Ok(())
    }

    pub(crate) async fn require_session_file_stopped(
        &self,
        project: &Project,
        session_path: &str,
    ) -> Result<(), String> {
        let local_windows =
            cfg!(windows) && matches!(project.connection.kind, ConnectionKind::Local);
        let registry = self.registry.lock().await;
        if registry.processes.values().any(|process| {
            process.project_id == project.id
                && process
                    .session_path
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .as_deref()
                    .is_some_and(|path| same_session_file(path, session_path, local_windows))
        }) {
            return Err(
                "session is managed by Pilo; run 'sessions stop' before deleting it".to_owned(),
            );
        }
        Ok(())
    }

    pub(crate) async fn stop_session_file(
        &self,
        project: &Project,
        session_path: &str,
    ) -> Result<(), String> {
        // Pi and the index can use different separators for the same Windows path.
        let local_windows =
            cfg!(windows) && matches!(project.connection.kind, ConnectionKind::Local);
        let session_file = Path::new(session_path);
        // Persisted Pi IDs and runtime keys differ for chats started as drafts.
        let session_keys = {
            let registry = self.registry.lock().await;
            registry
                .processes
                .iter()
                .filter(|(_, process)| {
                    process.project_id == project.id
                        && process
                            .session_path
                            .lock()
                            .unwrap_or_else(|error| error.into_inner())
                            .as_deref()
                            .is_some_and(|path| {
                                path == session_path
                                    || (local_windows && Path::new(path) == session_file)
                            })
                })
                .map(|(session_key, _)| session_key.clone())
                .collect::<Vec<_>>()
        };
        for session_key in session_keys {
            self.stop(&session_key, Some("session_delete")).await?;
        }
        Ok(())
    }
}
