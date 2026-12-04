use super::Runtime;
use pilo_protocol::EnvironmentInfo;

use pilo_domain::{Connection, Project, ProjectMetadata};
use rusqlite::Connection as SqliteConnection;

use super::{
    events::{RuntimeEvent, RuntimeEventBus, RuntimeEventEnvelope},
    storage,
};

use super::{pi_workspace, server_client::ServerManager};

pub(crate) fn save_model_scope(
    db: &SqliteConnection,
    events: &RuntimeEventBus,
    project_id: &str,
    models: Option<Vec<pilo_domain::ProjectScopedModel>>,
) -> Result<pilo_domain::ProjectModelScope, String> {
    let scope = storage::set_project_model_scope(db, project_id, models)?;
    events.send(RuntimeEventEnvelope {
        session_key: None,
        project_id: Some(project_id.to_owned()),
        timestamp_ms: None,
        images: Vec::new(),
        event: RuntimeEvent::ProjectModelScopeChanged {
            scope: scope.clone(),
        },
    });
    Ok(scope)
}

pub async fn list(runtime: &Runtime) -> Result<Vec<Project>, String> {
    runtime.db.write(|db| list_with_connection(db)).await
}

pub(crate) fn list_with_connection(db: &SqliteConnection) -> Result<Vec<Project>, String> {
    storage::ensure_local_connection(db)?;
    let existing_projects = storage::list_projects(db)?;
    let existing_ids: std::collections::HashSet<&str> = existing_projects
        .iter()
        .map(|project| project.id.as_str())
        .collect();
    let mut inserted = false;
    for connection in storage::list_connections(db)? {
        let default_id = Project::default_workspace_id(&connection.id);
        if existing_ids.contains(default_id.as_str()) {
            continue;
        }
        let key = default_workspace_key(&connection.id);
        let root = if cfg!(debug_assertions) {
            ".pilo-dev"
        } else {
            ".pilo"
        };
        let path = format!("~/{root}/workspaces/{key}");
        let now = storage::now_ms();
        let project = Project {
            id: default_id,
            name: "Default workspace".to_owned(),
            path: path.clone(),
            connection,
            metadata: ProjectMetadata {
                cwd: path,
                git_branch: None,
                pi_version: String::new(),
                refreshed_at_ms: 0,
            },
            created_at_ms: now,
            last_opened_at_ms: 0,
        };
        // Catalog entries are cheap; creating directories or contacting remotes is not.
        storage::insert_project_if_missing(db, &project)?;
        inserted = true;
    }
    if inserted {
        storage::list_projects(db)
    } else {
        Ok(existing_projects)
    }
}

fn default_workspace_key(connection_id: &str) -> String {
    if connection_id == "local" {
        "local".to_owned()
    } else {
        format!(
            "{:016x}",
            super::host_paths::fnv1a_64(connection_id.as_bytes())
        )
    }
}

pub(crate) async fn ready_with_database(
    db: &storage::Database,
    servers: &ServerManager,
    events: &super::RuntimeEventBus,
    id: &str,
) -> Result<Project, String> {
    let id = id.to_owned();
    let mut project = db.read(move |db| get_with_connection(db, &id)).await?;
    if project.default_workspace_pending() {
        let cwd: String = servers
            .request_typed(
                &project.connection,
                "workspace.ensure_default",
                serde_json::json!({
                    "key": default_workspace_key(&project.connection.id),
                    "development": cfg!(debug_assertions),
                }),
            )
            .await?;
        project.path = cwd.clone();
        project.metadata.cwd = cwd;
        project.metadata.refreshed_at_ms = storage::now_ms();
        let saved = project.clone();
        db.write(move |db| storage::initialize_default_workspace(db, &saved))
            .await?;
        events.send(RuntimeEventEnvelope::global(
            RuntimeEvent::ConfigurationChanged,
        ));
    }
    Ok(project)
}

pub(crate) async fn ready(
    runtime: &Runtime,
    servers: &ServerManager,
    id: &str,
) -> Result<Project, String> {
    ready_with_database(&runtime.db, servers, &runtime.events, id).await
}

pub(crate) async fn get_async(runtime: &Runtime, id: &str) -> Result<Project, String> {
    let id = id.to_owned();
    runtime
        .db
        .read(move |db| get_with_connection(db, &id))
        .await
}

pub(crate) fn get_with_connection(db: &SqliteConnection, id: &str) -> Result<Project, String> {
    storage::get_project(db, id)?.ok_or_else(|| format!("Project '{id}' was not found"))
}

pub(crate) async fn add(
    runtime: &Runtime,
    servers: &ServerManager,
    connection_id: String,
    path: String,
) -> Result<Project, String> {
    let connection = resolve_connection(runtime, connection_id).await?;
    let (connection, metadata) = inspect(servers, connection, path).await?;
    let normalized_path = metadata.cwd.clone();
    let id = Project::stable_id(&connection.id, &normalized_path);
    runtime
        .db
        .write(move |db| {
            let now = storage::now_ms();
            let created_at_ms = storage::get_project(db, &id)?
                .map(|project| project.created_at_ms)
                .unwrap_or(now);
            let project = Project {
                id,
                name: Project::name_from_path(&normalized_path),
                path: normalized_path,
                connection,
                metadata,
                created_at_ms,
                last_opened_at_ms: now,
            };
            storage::upsert_project(db, &project)?;
            Ok(project)
        })
        .await
}

pub(crate) async fn touch(runtime: &Runtime, id: String) -> Result<Project, String> {
    runtime
        .db
        .write(move |db| {
            get_with_connection(db, &id)?;
            storage::touch_project(db, &id, storage::now_ms())?;
            get_with_connection(db, &id)
        })
        .await
}

pub(crate) async fn remove(runtime: &Runtime, id: &str) -> Result<Vec<Project>, String> {
    if get_async(runtime, id).await?.is_default_workspace() {
        return Err(
            "The default workspace cannot be removed; hide it in the connection menu".to_owned(),
        );
    }
    let delete_id = id.to_owned();
    if !runtime
        .db
        .write(move |db| storage::remove_project(db, &delete_id))
        .await?
    {
        return Err(format!("Project '{id}' was not found"));
    }
    let paths = runtime.paths.clone();
    let anchor_id = id.to_owned();
    tokio::task::spawn_blocking(move || pi_workspace::remove_session_anchor(&paths, &anchor_id))
        .await
        .map_err(|error| error.to_string())??;
    runtime.db.read(storage::list_projects).await
}

pub(crate) async fn reorder(
    runtime: &Runtime,
    connection_id: String,
    mut project_ids: Vec<String>,
) -> Result<Vec<Project>, String> {
    runtime
        .db
        .write(move |db| {
            let default_id = Project::default_workspace_id(&connection_id);
            if !project_ids.contains(&default_id)
                && storage::get_project(db, &default_id)?.is_some()
            {
                project_ids.insert(0, default_id);
            }
            storage::reorder_projects(db, &connection_id, &project_ids)?;
            storage::list_projects(db)
        })
        .await
}

pub(crate) async fn resolve_connection(
    runtime: &Runtime,
    connection_id: String,
) -> Result<Connection, String> {
    if connection_id == "local" {
        return runtime
            .db
            .write(|db| storage::ensure_local_connection(db))
            .await;
    }
    runtime
        .db
        .read(move |db| {
            storage::get_connection(db, &connection_id)?
                .ok_or_else(|| format!("Connection '{connection_id}' was not found"))
        })
        .await
}

async fn inspect(
    servers: &ServerManager,
    connection: Connection,
    path: String,
) -> Result<(Connection, ProjectMetadata), String> {
    let environment: EnvironmentInfo = servers
        .request_typed(
            &connection,
            "environment.inspect",
            serde_json::json!({
                "project": path,
                "piExecutable": connection.pi_executable.clone(),
                "piRuntime": connection.pi_runtime.as_str(),
            }),
        )
        .await?;
    Ok((
        connection,
        ProjectMetadata {
            cwd: environment.cwd,
            git_branch: environment.git_branch,
            pi_version: environment.pi_version,
            refreshed_at_ms: storage::now_ms(),
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn runtime_project_catalog_and_scope_work_without_a_shell() {
        let root =
            std::env::temp_dir().join(format!("pilo-runtime-projects-{}", std::process::id()));
        let runtime = Runtime::new(
            super::super::host_paths::HostPaths::new(root.clone(), root.join("resources")).unwrap(),
        )
        .unwrap();
        let projects = super::super::project_api::project_list(&runtime)
            .await
            .unwrap();
        assert_eq!(projects.len(), 1);
        let id = projects[0].id.clone();
        assert!(get_async(&runtime, "missing").await.is_err());
        assert_eq!(get_async(&runtime, &id).await.unwrap().id, id);
        assert!(
            super::super::project_api::project_model_cache_list(&runtime)
                .await
                .unwrap()
                .is_empty()
        );
        let scope = super::super::project_api::project_model_scope_set(
            &runtime,
            id.clone(),
            Some(Vec::new()),
        )
        .await
        .unwrap();
        assert_eq!(
            serde_json::to_value(
                super::super::project_api::project_model_scope_get(&runtime, id.clone())
                    .await
                    .unwrap()
            )
            .unwrap(),
            serde_json::to_value(scope).unwrap()
        );
        assert_eq!(
            super::super::project_api::project_touch(&runtime, id.clone())
                .await
                .unwrap()
                .id,
            id
        );
        assert_eq!(
            super::super::project_api::project_reorder(&runtime, "local".into(), vec![id])
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(runtime.shell().is_err());
        drop(runtime);
        std::fs::remove_dir_all(root).unwrap();
    }
}
