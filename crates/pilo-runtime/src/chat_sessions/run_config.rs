use std::{
    future::Future,
    sync::{Arc, Weak},
};

use pilo_domain::ModelScopeThinkingLevel;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::{
    Runtime,
    events::{PatchKind, PiProcessState, RuntimeEventBus},
    session_ops, storage,
};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Model {
    provider: String,
    id: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum SendMode {
    #[default]
    Steer,
    FollowUp,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunConfigIntent {
    model: Option<Model>,
    thinking: Option<ModelScopeThinkingLevel>,
    send_mode: SendMode,
    version: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PartialIntent {
    model: Option<Model>,
    #[serde(default, deserialize_with = "nullable_thinking")]
    thinking: Option<Option<ModelScopeThinkingLevel>>,
    send_mode: Option<SendMode>,
}

fn nullable_thinking<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<ModelScopeThinkingLevel>>, D::Error> {
    Option::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunConfig {
    desired: RunConfigIntent,
    applied: RunConfigIntent,
    pending: bool,
    error: Option<String>,
}

impl RunConfig {
    fn select(&mut self, partial: PartialIntent) -> Result<bool, String> {
        let mut desired = self.desired.clone();
        if let Some(model) = partial.model {
            if model.provider.trim().is_empty()
                || model.id.trim().is_empty()
                || model.provider.len() > 512
                || model.id.len() > 512
            {
                return Err("model requires a valid provider and id".to_owned());
            }
            desired.model = Some(model);
        }
        if let Some(thinking) = partial.thinking {
            desired.thinking = thinking;
        }
        desired.send_mode = partial.send_mode.unwrap_or(desired.send_mode);
        if desired == self.desired {
            return Ok(false);
        }
        desired.version += 1;
        self.desired = desired;
        self.error = None;
        self.update_pending();
        Ok(true)
    }

    fn update_pending(&mut self) {
        self.applied.send_mode = self.desired.send_mode;
        self.pending = self.applied.model != self.desired.model
            || self.applied.thinking != self.desired.thinking;
        if !self.pending {
            self.applied.version = self.desired.version;
        }
    }
}

pub(crate) async fn gate(runtime: &Runtime, key: &str) -> Arc<Mutex<()>> {
    let mut registry = runtime.chat_sessions.registry.lock().await;
    let gates = &mut registry.run_config_gates;
    gates.retain(|_, gate| gate.strong_count() > 0);
    gates.get(key).and_then(Weak::upgrade).unwrap_or_else(|| {
        let gate = Arc::new(Mutex::new(()));
        gates.insert(key.to_owned(), Arc::downgrade(&gate));
        gate
    })
}

fn latest(events: &RuntimeEventBus, key: &str) -> Option<RunConfig> {
    serde_json::from_value(
        events
            .sessions()
            .get(key)?
            .latest_body(PatchKind::RunConfig)?,
    )
    .ok()
}

pub(super) fn desired(events: &RuntimeEventBus, key: &str) -> Option<RunConfigIntent> {
    latest(events, key).map(|config| config.desired)
}

fn publish(events: &RuntimeEventBus, key: &str, config: &RunConfig) {
    events
        .sessions()
        .publish(key, PatchKind::RunConfig, json!(config));
}

fn key_parts(key: &str) -> Result<[String; 2], String> {
    serde_json::from_str::<[String; 2]>(key)
        .ok()
        .filter(|parts| key.len() <= 8192 && parts.iter().all(|part| !part.is_empty()))
        .ok_or_else(|| "invalid chat session key".to_owned())
}

async fn load(
    runtime: &Runtime,
    key: &str,
    project: &str,
    id: String,
    use_scope: bool,
) -> Result<(RunConfig, Option<String>), String> {
    let live = latest(&runtime.events, key);
    let process = runtime
        .chat_sessions
        .state(key)
        .await
        .filter(|state| state.project_id == project);
    let project = project.to_owned();
    let key = key.to_owned();
    runtime
        .db
        .read(move |db| {
            let path = storage::run_config_path(db, &project, &id)?.or_else(|| {
                process
                    .as_ref()
                    .and_then(|state| state.session_path.clone())
            });
            if let Some(live) = &live
                && (!use_scope || path.is_some() || live.desired.model.is_some())
            {
                return Ok((live.clone(), path));
            }
            let desired = if let Some(path) = &path {
                storage::load_run_config(db, &project, path)?.unwrap_or_default()
            } else {
                let draft = super::draft::persistence_mode(&key, &project)?.is_some();
                if process.is_none() && !draft {
                    return Err("chat session was not found".to_owned());
                }
                let scope = storage::get_project_model_scope(db, &project)?;
                let default = scope
                    .models
                    .into_iter()
                    .flatten()
                    .find(|model| use_scope && draft && model.is_default);
                if let Some(model) = default {
                    let cache = storage::get_project_model_cache(db, &project)?;
                    let catalog_model = cache.as_ref().and_then(|catalog| {
                        catalog.models.iter().find(|entry| {
                            entry["provider"] == model.provider && entry["id"] == model.model_id
                        })
                    });
                    if cache.is_none() || catalog_model.is_some() {
                        RunConfigIntent {
                            model: Some(Model {
                                provider: model.provider,
                                id: model.model_id,
                            }),
                            thinking: model.thinking_level.or_else(|| {
                                serde_json::from_value(
                                    catalog_model?["defaultThinkingLevel"].clone(),
                                )
                                .ok()
                            }),
                            ..RunConfigIntent::default()
                        }
                    } else {
                        RunConfigIntent::default()
                    }
                } else {
                    RunConfigIntent::default()
                }
            };
            let mut config = if let Some(mut config) = live {
                config.desired.model = desired.model;
                config.desired.thinking = config.desired.thinking.or(desired.thinking);
                config
            } else {
                RunConfig {
                    desired,
                    ..RunConfig::default()
                }
            };
            config.update_pending();
            Ok((config, path))
        })
        .await
}

pub(crate) async fn get(runtime: &Runtime, key: &str) -> Result<RunConfig, String> {
    let [project, id] = key_parts(key)?;
    let gate = gate(runtime, key).await;
    let _guard = gate.lock().await;
    let (config, _) = load(runtime, key, &project, id, false).await?;
    Ok(config)
}

pub(crate) async fn set(
    runtime: &Runtime,
    key: String,
    partial: PartialIntent,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    tokio::spawn(async move {
        let _policy = runtime.pi_resource_policy.read().await;
        let [project, id] = key_parts(&key)?;
        let gate = gate(&runtime, &key).await;
        let _guard = gate.lock().await;
        let (mut config, path) = load(&runtime, &key, &project, id, false).await?;
        if config.select(partial)? {
            if let Some(path) = path {
                let desired = config.desired.clone();
                runtime
                    .db
                    .write(move |db| storage::save_run_config(db, &project, &path, &desired))
                    .await?;
            }
            publish(&runtime.events, &key, &config);
        }
        let version = config.desired.version;
        drop(_guard);
        drop(_policy);
        if config.pending {
            let current = runtime.downgrade();
            tokio::spawn(async move {
                if let Ok(runtime) = current.upgrade() {
                    on_idle(&runtime, &key).await;
                }
            });
        }
        Ok(json!({ "version": version }))
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) async fn initialized(runtime: &Runtime, key: &str) -> Result<(), String> {
    let Ok([project, id]) = key_parts(key) else {
        return Ok(());
    };
    let gate = gate(runtime, key).await;
    let _guard = gate.lock().await;
    let (mut config, _) = load(runtime, key, &project, id, true).await?;
    config.applied = RunConfigIntent::default();
    config.update_pending();
    if latest(&runtime.events, key)
        .map_or(config != RunConfig::default(), |before| before != config)
    {
        publish(&runtime.events, key, &config);
    }
    reconcile_locked(runtime, key, &mut config).await;
    Ok(())
}

pub(super) async fn on_idle(runtime: &Runtime, key: &str) {
    let _policy = runtime.pi_resource_policy.read().await;
    let gate = gate(runtime, key).await;
    let _guard = gate.lock().await;
    let _ = before_prompt(runtime, key).await;
}

pub(crate) async fn before_prompt(runtime: &Runtime, key: &str) -> Result<(), String> {
    if let Some(mut config) = latest(&runtime.events, key) {
        reconcile_locked(runtime, key, &mut config).await;
        if let Some(error) = config.error
            && idle(runtime, key).await
        {
            return Err(error);
        }
    }
    Ok(())
}

pub(super) fn pending(events: &RuntimeEventBus, key: &str) -> bool {
    latest(events, key).is_some_and(|config| config.pending)
}

pub(super) async fn on_stop(runtime: &Runtime, key: &str) {
    let gate = gate(runtime, key).await;
    let _guard = gate.lock().await;
    if let Some(mut config) = latest(&runtime.events, key)
        && runtime
            .chat_sessions
            .state(key)
            .await
            .is_none_or(|state| state.snapshot.state != PiProcessState::Running)
    {
        let before = config.clone();
        config.applied = RunConfigIntent::default();
        config.update_pending();
        if config != before {
            publish(&runtime.events, key, &config);
        }
    }
}

async fn reconcile_locked(runtime: &Runtime, key: &str, config: &mut RunConfig) {
    if !config.pending {
        return;
    }
    let before = config.clone();
    let Some(result) = apply_when_idle(config, idle(runtime, key).await, |command| async move {
        session_ops::call(runtime, key, command, true)
            .await
            .map_err(super::PiCommandError::into_message)
    })
    .await
    else {
        return;
    };
    match result {
        Ok(()) => config.error = None,
        Err(error) if error != "SSH_LOCAL_PI_RESOURCES_BUSY" && idle(runtime, key).await => {
            config.error = Some(error)
        }
        Err(_) => {}
    }
    if *config != before {
        publish(&runtime.events, key, config);
    }
}

async fn idle(runtime: &Runtime, key: &str) -> bool {
    runtime.chat_sessions.state(key).await.is_some_and(|state| {
        state.initialized
            && state.snapshot.state == PiProcessState::Running
            && !state.active_turn
            && !state.compacting
    })
}

async fn apply_when_idle<F: Future<Output = Result<Value, String>> + Send>(
    config: &mut RunConfig,
    idle: bool,
    call: impl FnMut(Value) -> F,
) -> Option<Result<(), String>> {
    if !idle {
        return None;
    }
    let result = apply(config, call).await;
    config.update_pending();
    Some(result)
}

async fn apply<F: Future<Output = Result<Value, String>> + Send>(
    config: &mut RunConfig,
    mut call: impl FnMut(Value) -> F,
) -> Result<(), String> {
    if config.desired.model != config.applied.model
        && let Some(model) = &config.desired.model
    {
        call(json!({ "type": "set_model", "provider": model.provider, "modelId": model.id }))
            .await?;
        config.applied.model = Some(model.clone());
        config.applied.thinking = None;
    }
    if config.desired.thinking != config.applied.thinking {
        if let Some(thinking) = &config.desired.thinking {
            call(json!({ "type": "set_thinking_level", "level": thinking })).await?;
            let state = call(json!({ "type": "get_state" })).await?;
            let actual = serde_json::from_value(state["thinkingLevel"].clone()).ok();
            let matches = actual.as_ref() == Some(thinking);
            config.applied.thinking = actual;
            if !matches {
                return Err(format!(
                    "Pi did not apply thinking level {}",
                    json!(thinking)
                ));
            }
        } else {
            config.applied.thinking = None;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, sync::atomic::AtomicBool, time::Duration};

    use super::*;
    use crate::{
        events::{RuntimeEvent, RuntimeEventSink},
        host_paths::HostPaths,
    };

    fn partial(value: Value) -> PartialIntent {
        serde_json::from_value(value).unwrap()
    }

    async fn add_project(runtime: &Runtime) {
        runtime.db.write(|db| {
            db.execute_batch(
                "INSERT OR IGNORE INTO connections(id,name,kind_json,updated_at_ms)
                   VALUES('local','Local','{\"type\":\"local\"}',0);
                 INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
                   VALUES('p','local','P','/p','{\"cwd\":\"/p\",\"piVersion\":\"test\",\"refreshedAtMs\":0}',0,0);",
            ).map_err(|error| error.to_string())
        }).await.unwrap();
    }

    #[tokio::test]
    async fn idle_applies_model_before_thinking_and_a_busy_turn_defers_both() {
        let mut config = RunConfig::default();
        assert!(
            config
                .select(partial(json!({
                    "model": {"provider": "provider", "id": "model"},
                    "thinking": "low",
                })))
                .unwrap()
        );
        let sent = RefCell::new(Vec::new());
        let accept = |command: Value| {
            let reply = if command["type"] == "get_state" {
                json!({"thinkingLevel": "low"})
            } else {
                Value::Null
            };
            sent.borrow_mut().push(command);
            std::future::ready(Ok(reply))
        };
        assert!(apply_when_idle(&mut config, false, &accept).await.is_none());
        assert!(sent.borrow().is_empty());
        assert!(config.pending);
        assert_eq!(config.applied.version, 0);
        apply_when_idle(&mut config, true, &accept)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            sent.into_inner(),
            [
                json!({"type": "set_model", "provider": "provider", "modelId": "model"}),
                json!({"type": "set_thinking_level", "level": "low"}),
                json!({"type": "get_state"}),
            ]
        );
        assert!(!config.pending);
        assert_eq!(config.applied, config.desired);
    }

    #[tokio::test]
    async fn failed_pi_write_does_not_claim_the_selection_was_applied() {
        let mut config = RunConfig::default();
        config.select(partial(json!({"thinking": "low"}))).unwrap();
        assert_eq!(
            apply_when_idle(&mut config, true, |_| std::future::ready(Err(
                "Pi rejected selection".into()
            )))
            .await,
            Some(Err("Pi rejected selection".into())),
        );
        assert!(config.pending);
        assert_eq!(config.applied.thinking, None);
    }

    #[tokio::test]
    async fn two_subscribers_see_the_same_intent_and_empty_or_bad_patches_do_not_publish() {
        let runtime = Runtime::in_memory_for_test();
        add_project(&runtime).await;
        let key = super::super::draft::new_key("p", true);
        let mut a = runtime.subscribe_session_patches();
        let mut b = runtime.subscribe_session_patches();
        assert_eq!(
            set(&runtime, key.clone(), partial(json!({})))
                .await
                .unwrap(),
            json!({"version": 0})
        );
        assert!(
            set(
                &runtime,
                key.clone(),
                partial(json!({"model": {"provider": "", "id": "bad"}}))
            )
            .await
            .is_err()
        );
        assert!(a.try_recv().is_err());
        assert_eq!(
            set(
                &runtime,
                key.clone(),
                partial(json!({"sendMode": "follow_up"}))
            )
            .await
            .unwrap(),
            json!({"version": 1})
        );
        let a = a.try_recv().unwrap();
        let b = b.try_recv().unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        assert_eq!(a.kind, PatchKind::RunConfig);
        assert_eq!(a.body["desired"]["sendMode"], "follow_up");
        assert_eq!(a.body["applied"]["sendMode"], "follow_up");
        assert_eq!(a.body["pending"], false);
    }

    #[tokio::test]
    async fn draft_intent_persists_when_bound_and_is_restored_after_reopening_the_host() {
        let directory =
            std::env::temp_dir().join(format!("pilo-run-config-{}", std::process::id()));
        let paths = HostPaths::for_test(directory.clone());
        let project = "p";
        let key = super::super::draft::new_key(project, false);
        let runtime = Runtime::new(paths.clone()).unwrap();
        add_project(&runtime).await;
        let sink = super::super::event_sink::ChatEventSink {
            turn: Arc::new(super::super::turn_projection::SessionTurn::new(&key, true)),
            events: runtime.events.clone(),
            session_key: key.clone(),
            project_id: project.to_owned(),
            control_reply: Arc::default(),
            initialization_stderr: Arc::default(),
            session_path: Arc::default(),
            no_session: false,
            draft: Some((runtime.db.clone(), Arc::new(AtomicBool::new(true)))),
            active_turn: Arc::default(),
            compacting: Arc::default(),
            pending_prompt_id: Arc::default(),
            closed: Arc::default(),
            queues: Arc::default(),
            run_config_runtime: Some(runtime.downgrade()),
        };
        set(&runtime, key.clone(), partial(json!({"thinking": "high"})))
            .await
            .unwrap();
        let mut patches = runtime.subscribe_session_patches();
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: json!({
                "type": "response",
                "command": "get_state",
                "success": true,
                "data": {"sessionFile": "/session.jsonl", "sessionId": "pi-id"},
            }),
        });
        let binding = tokio::time::timeout(Duration::from_secs(2), patches.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(binding.kind, PatchKind::Binding);
        set(
            &runtime,
            key.clone(),
            partial(json!({"sendMode": "follow_up"})),
        )
        .await
        .unwrap();
        drop(sink);
        runtime.shutdown().await;
        drop(runtime);

        let restored = Runtime::new(paths).unwrap();
        let config = get(&restored, &key).await.unwrap();
        assert_eq!(config.desired.version, 2);
        assert_eq!(config.desired.thinking, Some(ModelScopeThinkingLevel::High));
        assert_eq!(config.desired.send_mode, SendMode::FollowUp);
        assert!(config.pending);
        restored.shutdown().await;
        drop(restored);
        std::fs::remove_dir_all(directory).unwrap();
    }
}
