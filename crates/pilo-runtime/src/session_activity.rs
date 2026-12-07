use serde::{Deserialize, Serialize};

use pilo_domain::{ConnectionKind, Project};

use super::{
    PiloRuntime, chat_sessions::same_session_file, events::PiProcessState,
    server_client::ServerClient,
};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionExternalActivity {
    pub path: String,
    pub turn_open: bool,
}

pub(crate) struct ExternalActivityProbe {
    pub(crate) activities: Vec<SessionExternalActivity>,
    pub(crate) fallback_skipped: bool,
}

pub(crate) fn is_local_windows_project(project: &Project) -> bool {
    cfg!(windows) && matches!(project.connection.kind, ConnectionKind::Local)
}

/// Returns the saved session paths currently owned by Pilo in `project_id`, and
/// whether an active persistent draft in that project has not bound a file yet.
pub(crate) async fn owned_session_paths_for_project(
    runtime: &PiloRuntime,
    project_id: &str,
) -> (Vec<String>, bool) {
    let mut owned_paths = Vec::new();
    let mut has_unbound_active_draft = false;
    for state in runtime.chat_sessions.persistent_states().await {
        if state.project_id != project_id
            || !matches!(
                state.snapshot.state,
                PiProcessState::Running | PiProcessState::Starting
            )
        {
            continue;
        }
        if let Some(path) = state.session_path {
            owned_paths.push(path);
        } else if state.active_turn {
            has_unbound_active_draft = true;
        }
    }
    (owned_paths, has_unbound_active_draft)
}

pub(crate) async fn external_session_activities_for_project(
    runtime: &PiloRuntime,
    project: &Project,
    cached_client: Option<&ServerClient>,
) -> Result<ExternalActivityProbe, String> {
    query_external_session_activities(runtime, project, cached_client, true).await
}

async fn query_external_session_activities(
    runtime: &PiloRuntime,
    project: &Project,
    cached_client: Option<&ServerClient>,
    allow_cached_processes: bool,
) -> Result<ExternalActivityProbe, String> {
    if project.default_workspace_pending() {
        return Ok(ExternalActivityProbe {
            activities: Vec::new(),
            fallback_skipped: false,
        });
    }
    let (owned_session_paths, has_unbound_active_draft) =
        owned_session_paths_for_project(runtime, &project.id).await;
    let fallback_skipped = allow_cached_processes && has_unbound_active_draft;
    let params = serde_json::json!({
        "project": project.path,
        "ownedSessionPaths": owned_session_paths,
        "allowCachedProcesses": allow_cached_processes,
        "skipFallback": fallback_skipped,
    });
    let activities = if let Some(client) = cached_client {
        let value = client.request("session.activity", params).await?;
        serde_json::from_value(value).map_err(|error| {
            format!("invalid pilo-server response for session.activity: {error}")
        })?
    } else {
        runtime
            .servers
            .request_typed(&project.connection, "session.activity", params)
            .await?
    };
    Ok(ExternalActivityProbe {
        activities,
        fallback_skipped,
    })
}

fn session_has_external_open_turn(
    activities: &[SessionExternalActivity],
    session_path: &str,
    local_windows: bool,
) -> bool {
    activities.iter().any(|activity| {
        activity.turn_open && same_session_file(&activity.path, session_path, local_windows)
    })
}

pub(crate) async fn reject_external_session_owner(
    runtime: &PiloRuntime,
    project: &Project,
    session_path: Option<&str>,
) -> Result<(), String> {
    let Some(session_path) = session_path else {
        return Ok(());
    };
    let probe = query_external_session_activities(runtime, project, None, false).await?;
    if session_has_external_open_turn(
        &probe.activities,
        session_path,
        is_local_windows_project(project),
    ) {
        return Err(
            "session is currently owned by an external Pi process; Pilo opened it in read-only observer mode"
                .to_owned(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{SessionExternalActivity, session_has_external_open_turn};

    #[test]
    fn only_open_external_turns_block_session_ownership() {
        let activities = vec![
            SessionExternalActivity {
                path: "/tmp/idle.jsonl".to_owned(),
                turn_open: false,
            },
            SessionExternalActivity {
                path: "/tmp/running.jsonl".to_owned(),
                turn_open: true,
            },
        ];

        assert!(!session_has_external_open_turn(
            &activities,
            "/tmp/idle.jsonl",
            false
        ));
        assert!(session_has_external_open_turn(
            &activities,
            "/tmp/running.jsonl",
            false
        ));
        assert!(!session_has_external_open_turn(
            &activities,
            "/tmp/unknown.jsonl",
            false
        ));
    }

    #[test]
    fn windows_session_matching_ignores_separators_and_case() {
        let activities = vec![SessionExternalActivity {
            path: r"C:\Users\dev\.pi/agent\sessions\--D-work--\s1.jsonl".to_owned(),
            turn_open: true,
        }];
        assert!(session_has_external_open_turn(
            &activities,
            r"c:\Users\dev\.pi\agent\sessions\--D-work--\s1.jsonl",
            true
        ));
    }
}
