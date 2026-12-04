//! Conversions from runtime values to the JSON the TSX client reads.

use std::sync::Arc;

use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use nsh_core::JsonValue;
use pilo_runtime::{
    TerminalEvent,
    events::{EventBatch, SessionPatch},
};
use serde::Serialize;
use tokio::sync::broadcast;

pub(super) fn encode_list(values: Vec<impl Serialize>) -> Result<Vec<JsonValue>, String> {
    values
        .into_iter()
        .map(|value| serde_json::to_value(value).map_err(|error| error.to_string()))
        .collect()
}

pub(super) fn encode_event_batch(batch: EventBatch) -> Result<JsonValue, String> {
    Ok(match batch {
        EventBatch::Events(events) => serde_json::json!({
            "type": "events",
            "events": encode_list(events.iter().map(AsRef::as_ref).collect())?,
        }),
        EventBatch::Gap {
            first_missed,
            last_missed,
        } => serde_json::json!({
            "type": "gap",
            "firstMissed": first_missed,
            "lastMissed": last_missed,
        }),
        EventBatch::Closed => serde_json::json!({ "type": "closed" }),
    })
}

/// The most session patch bytes one desktop batch carries.
const SESSION_PATCH_BATCH_BYTES: usize = 1024 * 1024;

/// Adds the session patches waiting beside an event batch, up to `max` and
/// `SESSION_PATCH_BATCH_BYTES`. A reader that fell behind, or a patch that
/// does not fit, gets `sessionResync` instead; the reader then resyncs each
/// session it shows with `session.sync`.
pub(super) fn with_session_patches(
    mut batch: JsonValue,
    first: Option<Result<Arc<SessionPatch>, broadcast::error::RecvError>>,
    patches: &mut broadcast::Receiver<Arc<SessionPatch>>,
    max: usize,
) -> Result<JsonValue, String> {
    let mut received = Vec::new();
    let mut resync = false;
    let mut next = first.map(|first| {
        first.map_err(|error| match error {
            broadcast::error::RecvError::Lagged(missed) => {
                broadcast::error::TryRecvError::Lagged(missed)
            }
            broadcast::error::RecvError::Closed => broadcast::error::TryRecvError::Closed,
        })
    });
    let mut bytes = 0_usize;
    for _ in 0..max {
        match next.take().unwrap_or_else(|| patches.try_recv()) {
            Ok(patch) if bytes.saturating_add(patch.bytes()) <= SESSION_PATCH_BATCH_BYTES => {
                bytes += patch.bytes();
                received.push(patch);
            }
            Ok(_) => {
                // Too large for this batch; the reader rebuilds from a snapshot.
                resync = true;
                break;
            }
            Err(broadcast::error::TryRecvError::Lagged(_)) => resync = true,
            Err(_) => break,
        }
    }
    if !received.is_empty() {
        batch["sessionPatches"] =
            serde_json::to_value(&received).map_err(|error| error.to_string())?;
    }
    if resync {
        batch["sessionResync"] = JsonValue::Bool(true);
    }
    Ok(batch)
}

pub(super) fn encode_terminal_events(events: Vec<TerminalEvent>) -> Vec<JsonValue> {
    let mut coalesced: Vec<TerminalEvent> = Vec::with_capacity(events.len());
    for event in events {
        match event {
            TerminalEvent::Output {
                terminal_id,
                data,
                start_offset,
            } => {
                if let Some(TerminalEvent::Output {
                    terminal_id: prev_id,
                    data: prev_data,
                    ..
                }) = coalesced.last_mut()
                    && *prev_id == terminal_id
                {
                    prev_data.extend_from_slice(&data);
                    continue;
                }
                coalesced.push(TerminalEvent::Output {
                    terminal_id,
                    data,
                    start_offset,
                });
            }
            other => coalesced.push(other),
        }
    }
    coalesced
        .into_iter()
        .map(|event| match event {
            TerminalEvent::Output {
                terminal_id, data, ..
            } => serde_json::json!({
                "type": "output",
                "terminalId": terminal_id,
                "data": BASE64.encode(data),
            }),
            TerminalEvent::Exit { terminal_id } => serde_json::json!({
                "type": "exit",
                "terminalId": terminal_id,
            }),
            TerminalEvent::Error {
                terminal_id,
                message,
            } => serde_json::json!({
                "type": "error",
                "terminalId": terminal_id,
                "message": message,
            }),
        })
        .collect()
}

/// A count the TSX client passes as a number: a positive safe integer.
pub(super) fn positive_count(value: f64, name: &str) -> Result<usize, String> {
    let invalid = || format!("{name} must be a positive safe integer");
    if !(1.0..=9_007_199_254_740_991.0).contains(&value) || value.fract() != 0.0 {
        return Err(invalid());
    }
    usize::try_from(value as u64).map_err(|_| invalid())
}

#[cfg(test)]
mod session_patch_tests {
    use pilo_runtime::events::{PatchKind, SessionChannels};
    use serde_json::json;

    use super::*;

    #[test]
    fn a_batch_keeps_its_session_patches_under_the_byte_budget() {
        let channels = SessionChannels::default();
        let mut patches = channels.subscribe_all();
        let channel = channels.channel("s");
        for _ in 0..5 {
            channel.publish(
                PatchKind::Queue,
                json!({"entries": ["x".repeat(4 * 1024 * 1024)]}),
            );
        }
        let batch = with_session_patches(
            json!({"type": "events", "events": []}),
            None,
            &mut patches,
            256,
        )
        .unwrap();
        let bytes = serde_json::to_vec(&batch).unwrap().len();
        assert!(
            bytes <= SESSION_PATCH_BATCH_BYTES,
            "one patch-only desktop batch serialized {bytes} bytes"
        );
        // Patches too large for the feed arrive as notices to sync that session.
        let notices = batch["sessionPatches"].as_array().unwrap();
        assert_eq!(notices.len(), 5);
        assert!(
            notices
                .iter()
                .all(|notice| notice["truncated"] == true && notice["body"].is_null())
        );
    }

    #[test]
    fn patches_ride_beside_the_batch_and_a_lag_asks_for_resync() {
        let channels = SessionChannels::default();
        let mut patches = channels.subscribe_all();
        let channel = channels.channel("s");
        channel.publish(PatchKind::Queue, json!({"entries": []}));
        let batch = json!({"type": "events", "events": []});
        let batch = with_session_patches(batch, None, &mut patches, 16).unwrap();
        assert_eq!(batch["sessionPatches"][0]["version"], 1);
        assert_eq!(batch["events"], json!([]));
        assert!(batch.get("sessionResync").is_none());

        for _ in 0..10_000 {
            channel.publish(PatchKind::Queue, json!({"entries": []}));
        }
        let batch =
            with_session_patches(json!({"type": "closed"}), None, &mut patches, 16).unwrap();
        assert_eq!(batch["sessionResync"], true);
    }
}
