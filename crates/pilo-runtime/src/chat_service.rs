use std::{sync::Arc, time::Instant};

use serde_json::json;
use tokio::sync::OwnedRwLockReadGuard;

use pilo_protocol::BuiltinExtension;

use pilo_domain::{ConnectionKind, Project};

use super::{
    Runtime, RuntimeEventBus,
    chat_sessions::{ChatSessionLaunch, draft, same_session_file},
    pi_workspace,
    session_activity::reject_external_session_owner,
    session_snapshot::PiSessionSnapshot,
    storage,
};

#[derive(Clone, Debug)]
pub(crate) struct ChatSessionRequest {
    pub project_id: String,
    pub session_key: String,
    pub session_path: Option<String>,
    pub no_session: bool,
    pub extensions: Vec<String>,
    pub builtin_extensions: Vec<BuiltinExtension>,
}

impl ChatSessionRequest {
    fn is_model_probe(&self) -> bool {
        self.builtin_extensions
            .iter()
            .any(|extension| matches!(extension, BuiltinExtension::ModelCatalog))
    }
}

async fn resolve_launch(
    runtime: &Runtime,
    events: &RuntimeEventBus,
    request: &ChatSessionRequest,
) -> Result<(Project, ChatSessionLaunch, String), String> {
    let started = Instant::now();
    if request.is_model_probe() {
        super::debug_trace::runtime_trace(
            "model_catalog.resolve_launch.begin",
            Some(&request.session_key),
            None,
            json!({ "projectId": request.project_id }),
        );
    }
    let project = super::project::ready_with_database(
        &runtime.db,
        &runtime.servers,
        events,
        &request.project_id,
    )
    .await?;
    let profile = pi_workspace::resolve_checked_pi_runtime_with_paths(
        &runtime.paths,
        &runtime.db,
        &project,
        request.extensions.clone(),
    )
    .await?;
    let model_probe = request.is_model_probe();
    let mut builtin_extensions = profile.builtin_extensions;
    // Probes are throwaway sessions; only normal chats load turn guards and assistance.
    if !model_probe {
        builtin_extensions.push(BuiltinExtension::StreamGuard);
        builtin_extensions.push(BuiltinExtension::NextPrompt);
        builtin_extensions.push(BuiltinExtension::CacheKeepAlive);
    }
    for extension in &request.builtin_extensions {
        if !matches!(extension, BuiltinExtension::ModelCatalog) {
            return Err("unsupported client-selected builtin extension".to_owned());
        }
        builtin_extensions.push(extension.clone());
    }
    let binding =
        if let Some(draft) = draft::persistent_id(&request.session_key, &request.project_id) {
            let project = request.project_id.clone();
            runtime
                .db
                .read(move |db| storage::draft_binding(db, &project, &draft))
                .await?
        } else {
            None
        };
    let session_path = if let Some(binding) = binding {
        if request.no_session
            || request.session_path.as_ref().is_some_and(|path| {
                !same_session_file(
                    path,
                    &binding.session_path,
                    cfg!(windows)
                        && matches!(profile.project.connection.kind, ConnectionKind::Local),
                )
            })
        {
            return Err("chat launch does not match its draft binding".to_owned());
        }
        Some(binding.session_path)
    } else {
        request.session_path.clone()
    };
    reject_external_session_owner(runtime, &profile.project, session_path.as_deref()).await?;
    if model_probe {
        super::debug_trace::runtime_trace(
            "model_catalog.resolve_launch.end",
            Some(&request.session_key),
            None,
            json!({ "ok": true, "elapsedMs": started.elapsed().as_millis() }),
        );
    }
    Ok((
        profile.project,
        ChatSessionLaunch {
            start: None,
            session_path,
            no_session: request.no_session,
            extensions: profile.extensions,
            builtin_extensions,
            disable_builtin_tools: model_probe || profile.disable_builtin_tools,
            disable_extension_discovery: profile.disable_extension_discovery,
            disable_context_files: model_probe || profile.disable_context_files,
        },
        project.connection.id,
    ))
}

async fn resolve_pending_launch(
    runtime: &Runtime,
    events: &RuntimeEventBus,
    request: &ChatSessionRequest,
) -> Result<(Project, ChatSessionLaunch, String, OwnedRwLockReadGuard<()>), String> {
    let start = runtime
        .chat_sessions
        .begin_start(&request.session_key)
        .await;
    let mut stopped = start.subscribe();
    tokio::select! {
        biased;
        _ = stopped.wait_for(|cancelled| *cancelled) => Err("Pi session startup cancelled".to_owned()),
        result = async {
            let policy = runtime.pi_resource_policy.clone().read_owned().await;
            let (project, mut launch, connection_id) = resolve_launch(runtime, events, request).await?;
            launch.start = Some(start);
            Ok((project, launch, connection_id, policy))
        } => result,
    }
}

pub(crate) async fn prepare(
    runtime: &Runtime,
    events: RuntimeEventBus,
    request: ChatSessionRequest,
) -> Result<PiSessionSnapshot, String> {
    let (project, launch, connection_id, policy) =
        resolve_pending_launch(runtime, &events, &request).await?;
    let snapshot = runtime
        .chat_sessions
        .prepare(
            Arc::clone(&runtime.servers),
            events,
            project,
            request.session_key.clone(),
            launch,
            policy,
        )
        .await?;
    if !request.is_model_probe()
        && let Err(error) = super::cache_keep_alive::configure_session(
            runtime,
            &request.session_key,
            &connection_id,
        )
        .await
    {
        log::warn!(target: "cache-keep-alive", "failed to configure session: {error}");
    }
    Ok(snapshot)
}

pub(crate) async fn start(
    runtime: &Runtime,
    events: RuntimeEventBus,
    request: ChatSessionRequest,
) -> Result<PiSessionSnapshot, String> {
    let (project, launch, connection_id, policy) =
        resolve_pending_launch(runtime, &events, &request).await?;
    let snapshot = runtime
        .chat_sessions
        .ensure(
            Arc::clone(&runtime.servers),
            events,
            project,
            request.session_key.clone(),
            launch,
            policy,
        )
        .await?;
    if !request.is_model_probe()
        && let Err(error) = super::cache_keep_alive::configure_session(
            runtime,
            &request.session_key,
            &connection_id,
        )
        .await
    {
        log::warn!(target: "cache-keep-alive", "failed to configure session: {error}");
    }
    Ok(snapshot)
}
