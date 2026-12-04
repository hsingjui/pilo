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
        &runtime.paths,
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
    let _policy = runtime.pi_resource_policy.read().await;
    runtime
        .chat_sessions
        .send(&runtime.paths, &session_key, command)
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

pub async fn chat_session_states(
    runtime: &Runtime,
) -> Result<Vec<super::chat_sessions::ChatSessionState>, String> {
    Ok(runtime.chat_sessions.states().await)
}

#[cfg(test)]
mod tests {

    use super::*;

    #[tokio::test]
    async fn runtime_session_functions_handle_empty_state_and_unknown_sessions() {
        let root = std::env::temp_dir().join(format!("pilo-runtime-chat-{}", std::process::id()));
        let runtime = Runtime::new(
            super::super::host_paths::HostPaths::new(root.clone(), root.join("resources")).unwrap(),
        );
        assert!(chat_session_states(&runtime).await.unwrap().is_empty());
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
