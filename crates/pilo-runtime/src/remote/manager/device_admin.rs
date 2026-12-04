use super::{RemoteHostState, RemoteServerManager, next_auth_generation};
use crate::{Runtime, storage};

impl RemoteServerManager {
    pub(crate) async fn revoke_device(
        &self,
        runtime: &Runtime,
        device_id: &str,
    ) -> Result<RemoteHostState, String> {
        let id = device_id.to_owned();
        if !runtime
            .db
            .write(move |db| storage::revoke_remote_device(db, &id, storage::now_ms()))
            .await?
        {
            return Err(format!(
                "Remote device '{device_id}' was not found or already revoked"
            ));
        }
        if let Some(running) = self.inner.lock().await.running.as_ref() {
            running.auth_generation.send_replace(next_auth_generation());
        }
        runtime.terminals.close_by_device(device_id).await;
        self.snapshot(runtime).await
    }

    pub(crate) async fn rename_device(
        &self,
        runtime: &Runtime,
        device_id: &str,
        name: &str,
    ) -> Result<RemoteHostState, String> {
        let id = device_id.to_owned();
        let name = super::super::auth::normalize_device_name(Some(name));
        if !runtime
            .db
            .write(move |db| storage::rename_remote_device(db, &id, &name))
            .await?
        {
            return Err(format!(
                "Remote device '{device_id}' was not found or already revoked"
            ));
        }
        self.snapshot(runtime).await
    }

    pub(crate) async fn revoke_all_devices(
        &self,
        runtime: &Runtime,
    ) -> Result<RemoteHostState, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let inner = self.inner.lock().await;
        let pairing = inner
            .running
            .as_ref()
            .map(|running| running.pairing.clone());
        runtime
            .db
            .write(move |db| {
                if let Some(pairing) = pairing {
                    pairing.invalidate();
                }
                let transaction = db.transaction().map_err(|error| error.to_string())?;
                storage::clear_remote_pairing(&transaction)?;
                storage::revoke_all_remote_devices(&transaction, storage::now_ms())?;
                transaction.commit().map_err(|error| error.to_string())
            })
            .await?;
        if let Some(running) = inner.running.as_ref() {
            running.auth_generation.send_replace(next_auth_generation());
        }
        drop(inner);
        runtime.terminals.close_all_remote().await;
        self.snapshot(runtime).await
    }
}
