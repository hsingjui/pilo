use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::{
    events::{PatchKind, RuntimeEventBus},
    storage,
};

const DRAFT_PREFIX: &str = "draft-session-";
const TEMPORARY_PREFIX: &str = "temporary-session-";
pub(super) const BINDING_STATE_ID: &str = "pilo-draft-binding";

pub(crate) fn new_key(project_id: &str, temporary: bool) -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(1);
    let prefix = if temporary {
        TEMPORARY_PREFIX
    } else {
        DRAFT_PREFIX
    };
    let id = format!(
        "{prefix}{}-{}",
        storage::now_ms(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    );
    serde_json::to_string(&[project_id, &id]).expect("string session key")
}

pub(crate) fn persistent_id(key: &str, project: &str) -> Option<String> {
    let [project_id, id] = serde_json::from_str::<[String; 2]>(key).ok()?;
    (project_id == project && id.starts_with(DRAFT_PREFIX)).then_some(id)
}

pub(crate) fn persistence_mode(key: &str, project: &str) -> Result<Option<bool>, String> {
    let Ok([owner, id]) = serde_json::from_str::<[String; 2]>(key) else {
        return Ok(None);
    };
    let temporary = id.starts_with(TEMPORARY_PREFIX);
    if !temporary && !id.starts_with(DRAFT_PREFIX) {
        return Ok(None);
    }
    if owner != project {
        return Err("draft belongs to a different project".to_owned());
    }
    Ok(Some(temporary))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionBinding {
    pub session_key: String,
    pub session_path: String,
    pub pi_session_id: String,
}

pub(crate) fn get(events: &RuntimeEventBus, key: &str) -> Option<SessionBinding> {
    serde_json::from_value(
        events
            .sessions()
            .get(key)?
            .latest_body(PatchKind::Binding)?,
    )
    .ok()
}

pub(crate) fn publish(events: &RuntimeEventBus, binding: &SessionBinding) {
    events.sessions().publish(
        &binding.session_key,
        PatchKind::Binding,
        serde_json::json!(binding),
    );
}
