use serde_json::Value;

use super::{
    Runtime,
    chat_service::{self, ChatSessionRequest},
    session_snapshot::PiSessionSnapshot,
};

// The native class passes the chat session fields flat, as its JS method takes them.
#[allow(clippy::too_many_arguments)]
pub async fn chat_session_start(
    runtime: &Runtime,
    project_id: String,
    session_key: String,
    session_path: Option<String>,
    no_session: bool,
    extensions: Option<Vec<String>>,
    builtin_extensions: Option<Vec<pilo_protocol::BuiltinExtension>>,
) -> Result<PiSessionSnapshot, String> {
    chat_service::start(
        runtime,
        runtime.events.clone(),
        ChatSessionRequest {
            project_id,
            session_key,
            session_path,
            no_session,
            extensions: extensions.unwrap_or_default(),
            builtin_extensions: builtin_extensions.unwrap_or_default(),
        },
    )
    .await
}

pub async fn chat_session_send_rpc(
    runtime: &Runtime,
    session_key: String,
    command: Value,
) -> Result<(), String> {
    let kind = command["type"].as_str();
    if matches!(kind, Some("prompt" | "steer" | "follow_up")) {
        runtime
            .chat_sessions
            .queues()
            .wait_for_queue(&session_key)
            .await;
    }
    let _policy = runtime.pi_resource_policy.read().await;
    let _config = if matches!(kind, Some("prompt" | "steer" | "follow_up" | "compact")) {
        let guard = super::chat_sessions::run_config::gate(runtime, &session_key)
            .await
            .lock_owned()
            .await;
        super::chat_sessions::run_config::before_prompt(runtime, &session_key).await?;
        Some(guard)
    } else {
        None
    };
    runtime
        .chat_sessions
        .send(&runtime.db, &session_key, command)
        .await
}

pub async fn chat_session_stop(
    runtime: &Runtime,
    session_key: String,
    reason: Option<String>,
) -> Result<(), String> {
    runtime
        .chat_sessions
        .stop(&session_key, reason.as_deref())
        .await
}

pub async fn chat_session_state(
    runtime: &Runtime,
    session_key: String,
) -> Result<Option<super::chat_sessions::ChatSessionState>, String> {
    Ok(runtime.chat_sessions.state(&session_key).await)
}

#[cfg(test)]
mod tests {

    use super::*;

    #[tokio::test]
    async fn runtime_session_functions_handle_empty_state_and_unknown_sessions() {
        let root = std::env::temp_dir().join(format!("pilo-runtime-chat-{}", std::process::id()));
        let runtime = Runtime::new(
            super::super::host_paths::HostPaths::new(root.clone(), root.join("resources")).unwrap(),
        )
        .unwrap();
        assert!(runtime.chat_sessions.states().await.is_empty());
        assert!(
            chat_session_state(&runtime, "missing".into())
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            chat_session_send_rpc(&runtime, "missing".into(), Value::Null)
                .await
                .is_err()
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
