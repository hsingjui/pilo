use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    events::{
        RuntimeEvent,
        turn_projection::{ProjectedUserImages, TurnLive},
    },
    handle::Runtime,
};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
/// Uses the history reader's tail window and 1–256 limit; None loads all messages.
pub struct TranscriptWindow {
    pub start_message: Option<usize>,
    pub message_limit: Option<usize>,
    #[serde(default)]
    pub include_message_index: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
/// A transcript cut. Truncated results require resynchronization, not replay.
pub struct TranscriptSnapshot {
    pub version: u64,
    pub event_sequence: u64,
    pub session_key: String,
    pub generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<u64>,
    pub history: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) completed_turns: Option<Arc<Vec<CompletedTranscriptTurn>>>,
    pub live: TurnLive,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) live_user_images: Option<Arc<Vec<ProjectedUserImages>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_started_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_elapsed_ms: Option<u64>,
    /// Stop is still unconfirmed at this cut, independent of live replay.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub abort_unconfirmed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CompletedTranscriptTurn {
    pub events: Arc<Vec<Arc<RuntimeEvent>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_images: Option<Arc<Vec<ProjectedUserImages>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at_ms: Option<i64>,
}

impl Runtime {
    /// Captures a session's history and live turn at an ordered runtime event cut.
    pub async fn chat_transcript_snapshot(
        &self,
        session_key: &str,
        window: TranscriptWindow,
    ) -> Result<TranscriptSnapshot, String> {
        self.chat_sessions
            .transcript_snapshot(&self.session_history_cache, session_key, window)
            .await
    }
}
