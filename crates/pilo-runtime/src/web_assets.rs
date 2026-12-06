#[derive(Clone)]
pub struct WebAsset {
    pub bytes: bytes::Bytes,
    pub mime_type: String,
}

pub trait WebAssets: Send + Sync {
    fn get(&self, path: &str) -> Option<WebAsset>;

    /// Returns a precompressed sidecar with the MIME type of the original asset.
    fn get_precompressed(&self, _path: &str, _extension: &str) -> Option<WebAsset> {
        None
    }
}

/// Matches fingerprinted static asset filenames (e.g. `assets/index.50797f7b13.js`, `icons/192.1b09b59f5c.png`).
pub fn path_has_content_hash(path: &str) -> bool {
    path.split('/').any(|segment| {
        segment
            .split('.')
            .any(|part| part.len() >= 8 && part.bytes().all(|byte| byte.is_ascii_hexdigit()))
    })
}
