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
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    thinking_best_effort: bool,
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
    #[serde(skip)]
    thinking_best_effort: bool,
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
            desired.thinking_best_effort = partial.thinking_best_effort;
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
        self.pending = self.desired.thinking_best_effort
            || self.applied.model != self.desired.model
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

fn thinking_rank(level: &ModelScopeThinkingLevel) -> u8 {
    match level {
        ModelScopeThinkingLevel::Off => 0,
        ModelScopeThinkingLevel::Minimal => 1,
        ModelScopeThinkingLevel::Low => 2,
        ModelScopeThinkingLevel::Medium => 3,
        ModelScopeThinkingLevel::High => 4,
        ModelScopeThinkingLevel::Xhigh => 5,
        ModelScopeThinkingLevel::Max => 6,
    }
}

fn clamp_thinking_level(
    target: &ModelScopeThinkingLevel,
    available: &[ModelScopeThinkingLevel],
) -> Option<ModelScopeThinkingLevel> {
    if available.is_empty() {
        return None;
    }
    if available.contains(target) {
        return Some(target.clone());
    }
    if *target == ModelScopeThinkingLevel::Off {
        return available
            .iter()
            .min_by_key(|level| thinking_rank(level))
            .cloned();
    }
    let target_rank = thinking_rank(target);
    available
        .iter()
        .filter(|level| {
            **level != ModelScopeThinkingLevel::Off && thinking_rank(level) <= target_rank
        })
        .max_by_key(|level| thinking_rank(level))
        .or_else(|| {
            available
                .iter()
                .filter(|level| **level != ModelScopeThinkingLevel::Off)
                .min_by_key(|level| thinking_rank(level))
        })
        .or_else(|| available.iter().min_by_key(|level| thinking_rank(level)))
        .cloned()
}

fn global_default_thinking(
    db: &rusqlite::Connection,
) -> Result<Option<ModelScopeThinkingLevel>, String> {
    let prefs = storage::get_preferences(db)?;
    Ok(prefs
        .values
        .get("defaultThinkingLevel")
        .and_then(|value| serde_json::from_value(value.clone()).ok()))
}

fn default_thinking_for_model(
    scope: &pilo_domain::ProjectModelScope,
    cache: Option<&pilo_domain::ProjectModelCache>,
    global: Option<ModelScopeThinkingLevel>,
    model: &Model,
    selected_model: bool,
) -> Option<ModelScopeThinkingLevel> {
    let catalog_model = cache.and_then(|catalog| {
        catalog
            .models
            .iter()
            .find(|entry| entry["provider"] == model.provider && entry["id"] == model.id)
    });
    let scoped = match &scope.models {
        Some(models) => models
            .iter()
            .find(|item| item.provider == model.provider && item.model_id == model.id)
            .and_then(|item| item.thinking_level.clone()),
        None => catalog_model
            .and_then(|entry| serde_json::from_value(entry["scopeThinkingLevel"].clone()).ok()),
    };
    scoped.or(global).or_else(|| {
        // The cached Pi profile is a fallback for an explicit model choice, not for Pi's own choice.
        if !selected_model {
            return None;
        }
        catalog_model
            .and_then(|entry| serde_json::from_value(entry["defaultThinkingLevel"].clone()).ok())
    })
}

async fn read_default_thinking(
    runtime: &Runtime,
    project: String,
    model: Model,
    selected_model: bool,
) -> Result<Option<ModelScopeThinkingLevel>, String> {
    runtime
        .db
        .read(move |db| {
            Ok(default_thinking_for_model(
                &storage::get_project_model_scope(db, &project)?,
                storage::get_project_model_cache(db, &project)?.as_ref(),
                global_default_thinking(db)?,
                &model,
                selected_model,
            ))
        })
        .await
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
                if !use_scope || !draft {
                    RunConfigIntent::default()
                } else {
                    let scope = storage::get_project_model_scope(db, &project)?;
                    let cache = storage::get_project_model_cache(db, &project)?;
                    let model = scope
                        .models
                        .as_deref()
                        .unwrap_or_default()
                        .iter()
                        .find(|model| model.is_default)
                        .filter(|model| {
                            cache.as_ref().is_none_or(|catalog| {
                                catalog.models.iter().any(|entry| {
                                    entry["provider"] == model.provider
                                        && entry["id"] == model.model_id
                                })
                            })
                        })
                        .map(|model| Model {
                            provider: model.provider.clone(),
                            id: model.model_id.clone(),
                        });
                    let global = global_default_thinking(db)?;
                    let (thinking, thinking_best_effort) = if let Some(model) = &model {
                        let thinking =
                            default_thinking_for_model(&scope, cache.as_ref(), global, model, true);
                        let best_effort = thinking.is_some();
                        (thinking, best_effort)
                    } else {
                        let has_scope_thinking = match &scope.models {
                            Some(models) => models.iter().any(|item| item.thinking_level.is_some()),
                            None => cache.as_ref().is_some_and(|catalog| {
                                catalog
                                    .models
                                    .iter()
                                    .any(|entry| !entry["scopeThinkingLevel"].is_null())
                            }),
                        };
                        // Pi picks the model; look up its preference after startup.
                        (None, has_scope_thinking || global.is_some())
                    };
                    RunConfigIntent {
                        model,
                        thinking,
                        thinking_best_effort,
                        ..RunConfigIntent::default()
                    }
                }
            };
            let mut config = if let Some(mut config) = live {
                config.desired.model = desired.model;
                if config.desired.thinking.is_none() {
                    config.desired.thinking = desired.thinking;
                    config.desired.thinking_best_effort = desired.thinking_best_effort;
                }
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
    mut partial: PartialIntent,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    tokio::spawn(async move {
        let _policy = runtime.pi_resource_policy.read().await;
        let [project, id] = key_parts(&key)?;
        let gate = gate(&runtime, &key).await;
        let _guard = gate.lock().await;
        let (mut config, path) = load(&runtime, &key, &project, id, false).await?;
        if partial.thinking.is_none()
            && let Some(model) = partial.model.clone()
        {
            let thinking = read_default_thinking(&runtime, project.clone(), model, true).await?;
            partial.thinking_best_effort = thinking.is_some();
            partial.thinking = Some(thinking);
        }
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
    if !idle(runtime, key).await {
        return;
    }
    let before = config.clone();
    let call = |command| async move {
        session_ops::call(runtime, key, command, true)
            .await
            .map_err(super::PiCommandError::into_message)
    };
    let result = async {
        if config.desired.thinking_best_effort && config.desired.thinking.is_none() {
            let state = call(json!({ "type": "get_state" })).await?;
            if let (Some(provider), Some(id)) = (
                state["model"]["provider"].as_str(),
                state["model"]["id"].as_str(),
            ) {
                let [project, _] = key_parts(key)?;
                let model = Model {
                    provider: provider.to_owned(),
                    id: id.to_owned(),
                };
                config.desired.thinking =
                    read_default_thinking(runtime, project, model, false).await?;
            }
            config.desired.thinking_best_effort = config.desired.thinking.is_some();
        }
        apply_when_idle(config, idle(runtime, key).await, call)
            .await
            .unwrap_or(Ok(()))
    }
    .await;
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
    let best_effort = config.desired.thinking_best_effort;
    let mut target = config.desired.thinking.clone();
    if !best_effort && target == config.applied.thinking {
        return Ok(());
    }
    if best_effort
        && let Some(thinking) = &target
        && let Ok(reply) = call(json!({ "type": "get_available_thinking_levels" })).await
        && let Some(raw_levels) = reply["levels"].as_array()
    {
        let levels: Vec<ModelScopeThinkingLevel> = raw_levels
            .iter()
            .filter_map(|value| serde_json::from_value(value.clone()).ok())
            .collect();
        target = clamp_thinking_level(thinking, &levels);
    }
    let actual = if let Some(thinking) = &target {
        match call(json!({ "type": "set_thinking_level", "level": thinking })).await {
            Ok(_) => {
                let state = call(json!({ "type": "get_state" })).await?;
                serde_json::from_value(state["thinkingLevel"].clone()).ok()
            }
            Err(error) if !best_effort || error == "SSH_LOCAL_PI_RESOURCES_BUSY" => {
                return Err(error);
            }
            Err(_) => None,
        }
    } else {
        None
    };
    if best_effort {
        config.desired.thinking = actual.clone();
        config.desired.thinking_best_effort = false;
    }
    config.applied.thinking = actual;
    if !best_effort && config.applied.thinking != target {
        return Err(format!("Pi did not apply thinking level {}", json!(target)));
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
