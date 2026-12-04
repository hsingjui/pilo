use serde_json::json;

use pilo_domain::CacheKeepAliveSettings;

use super::{
    Runtime,
    events::{RuntimeEvent, RuntimeEventEnvelope},
    storage,
};

pub(crate) async fn configure_session(
    runtime: &Runtime,
    session_key: &str,
    connection_id: &str,
) -> Result<(), String> {
    let _policy = runtime.pi_resource_policy.read().await;
    let id = connection_id.to_owned();
    let settings = runtime
        .db
        .read(move |db| storage::list_cache_keep_alive_settings(db, &id))
        .await?;
    runtime
        .chat_sessions
        .configure_cache_keep_alive(session_key, json!(settings))
        .await
}

pub async fn cache_keep_alive_settings_set(
    runtime: &Runtime,
    settings: CacheKeepAliveSettings,
) -> Result<CacheKeepAliveSettings, String> {
    let settings = runtime
        .db
        .write(move |db| storage::set_cache_keep_alive_settings(db, settings))
        .await?;
    runtime.events.send(RuntimeEventEnvelope {
        session_key: None,
        project_id: None,
        timestamp_ms: None,
        images: Vec::new(),
        event: RuntimeEvent::CacheKeepAliveSettingsChanged {
            settings: settings.clone(),
        },
    });
    // Only existing processes: saving a preference must never launch Pi.
    for state in runtime.chat_sessions.states().await {
        let project = runtime
            .db
            .read(move |db| storage::get_project(db, &state.project_id))
            .await?;
        if project.is_some_and(|project| project.connection.id == settings.connection_id)
            && let Err(error) =
                configure_session(runtime, &state.session_key, &settings.connection_id).await
        {
            log::warn!(target: "cache-keep-alive", "failed to update running session: {error}");
        }
    }
    Ok(settings)
}

pub async fn cache_keep_alive_settings_list(
    runtime: &Runtime,
    connection_id: String,
) -> Result<Vec<CacheKeepAliveSettings>, String> {
    runtime
        .db
        .read(move |db| storage::list_cache_keep_alive_settings(db, &connection_id))
        .await
}

/// 仅暂停指定会话当前空闲窗口的缓存保活（停止后续后台刷新与计费），不修改用户的连接策略。
pub async fn cache_keep_alive_pause(runtime: &Runtime, session_key: String) -> Result<(), String> {
    runtime
        .chat_sessions
        .configure_cache_keep_alive(&session_key, json!({ "action": "pause" }))
        .await
}
