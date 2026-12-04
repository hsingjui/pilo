use pilo_domain::{Connection, ConnectionKind, WslDistribution};

use super::stop_connection_projects;
use super::{ConnectionTestResult, Runtime, connection_test_result, storage};
use crate::wsl::{WslConnectionError, list_wsl_distributions};

pub async fn wsl_list_distributions(
    _runtime: &Runtime,
) -> Result<Vec<WslDistribution>, WslConnectionError> {
    list_wsl_distributions().await
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WslConnectionInfo {
    pub connection: Connection,
    pub project_count: u64,
}

pub fn wsl_connection_list(runtime: &Runtime) -> Result<Vec<WslConnectionInfo>, String> {
    runtime.db.read_blocking(list)
}

pub(crate) fn list(db: &rusqlite::Connection) -> Result<Vec<WslConnectionInfo>, String> {
    storage::list_connections(db)?
        .into_iter()
        .filter(|connection| matches!(connection.kind, ConnectionKind::Wsl { .. }))
        .map(|connection| {
            Ok(WslConnectionInfo {
                project_count: storage::connection_project_count(db, &connection.id)?,
                connection,
            })
        })
        .collect()
}

fn ensure_wsl_connection(connection: &Connection) -> Result<(), String> {
    if !matches!(connection.kind, ConnectionKind::Wsl { .. }) {
        return Err("only WSL connections can be managed here".to_owned());
    }
    if connection.pi_runtime != pilo_domain::PiRuntime::Workspace {
        return Err("Pi runtime location is only configurable for SSH connections".to_owned());
    }
    if connection.id.trim().is_empty() || connection.name.trim().is_empty() {
        return Err("WSL connection id and name are required".to_owned());
    }
    Ok(())
}

pub async fn wsl_connection_save(
    runtime: &Runtime,
    connection: Connection,
) -> Result<WslConnectionInfo, String> {
    ensure_wsl_connection(&connection)?;
    let info = runtime
        .db
        .write(move |db| {
            storage::upsert_connection(db, &connection)?;
            Ok(WslConnectionInfo {
                project_count: storage::connection_project_count(db, &connection.id)?,
                connection,
            })
        })
        .await?;
    crate::connection_models::invalidate(&info.connection.id);
    Ok(info)
}

pub async fn wsl_connection_remove(runtime: &Runtime, id: String) -> Result<(), String> {
    stop_connection_projects(runtime, &id).await?;
    let removed_id = id.clone();
    runtime
        .db
        .write(move |db| storage::remove_connection(db, &removed_id))
        .await?;
    crate::connection_models::invalidate(&id);
    Ok(())
}

pub async fn wsl_connection_test(
    runtime: &Runtime,
    distro: String,
) -> Result<ConnectionTestResult, String> {
    let distro = distro.trim();
    if distro.is_empty() {
        return Err("WSL distribution is required".to_owned());
    }
    let connection = Connection {
        id: format!("wsl:{distro}"),
        name: format!("WSL · {distro}"),
        pi_executable: None,
        pi_runtime: pilo_domain::PiRuntime::default(),
        kind: ConnectionKind::Wsl {
            distro: distro.to_owned(),
        },
        shown_in_home: false,
    };
    connection_test_result(runtime.servers.test_connection(&connection).await?)
}
