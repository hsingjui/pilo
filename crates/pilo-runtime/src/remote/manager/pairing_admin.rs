use super::access_settings::load_access_config;
use super::{RemoteHostState, RemoteServerManager, access};
use crate::Runtime;

impl RemoteServerManager {
    pub(crate) async fn regenerate_pairing(
        &self,
        runtime: &Runtime,
    ) -> Result<RemoteHostState, String> {
        let inner = self.inner.lock().await;
        let running = inner
            .running
            .as_ref()
            .ok_or("Remote WebUI is not running")?;
        let pairing = running.pairing.clone();
        let lan_base_url = running.lan_base_url.clone();
        runtime
            .db
            .write(move |db| {
                let config = load_access_config(db, lan_base_url.as_deref())?;
                pairing.regenerate(db, access::pairing_addresses(&config))
            })
            .await?;
        drop(inner);
        self.snapshot(runtime).await
    }
}
