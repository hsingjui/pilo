//! Host APIs for the chat queue and confirmed prompt sends.
//!
//! Every queue edit runs on the Host, which sends entries to Pi and reports
//! the result as `Queue` session patches. A request carries a client request
//! id so a client that lost the response can retry without sending twice.

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Value, json};

use crate::{
    Runtime,
    chat_sessions::{
        PiCommandError,
        queue::{QueueEntry, QueueEntryState, QueueKind},
    },
    events::SyncResult,
    session_ops, storage,
};

/// The queue owner the Host gives Pi for its entries, so Stop clears exactly them.
pub(crate) const HOST_QUEUE_OWNER: &str = "pilo-host";

const MAX_REQUEST_ID_BYTES: usize = 128;

fn validate_request_id(client_request_id: &str) -> Result<(), String> {
    if client_request_id.is_empty() || client_request_id.len() > MAX_REQUEST_ID_BYTES {
        return Err("clientRequestId must be 1 to 128 bytes".to_owned());
    }
    Ok(())
}

fn parse_kind(kind: &str) -> Result<QueueKind, String> {
    QueueKind::parse(kind).ok_or_else(|| "queue kind must be steer or follow_up".to_owned())
}

fn new_entry(kind: QueueKind, submission: Value, owner: String) -> Result<QueueEntry, String> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(1);
    if !submission.is_object()
        || submission["text"].as_str().is_none()
        || crate::chat_sessions::queue::submission_message(&submission)
            .trim()
            .is_empty()
    {
        return Err("queued submission needs non-empty text".to_owned());
    }
    let created_at_ms = storage::now_ms();
    Ok(QueueEntry {
        id: format!(
            "q-{created_at_ms:x}-{}",
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ),
        kind,
        submission,
        owner,
        state: QueueEntryState::SentToPi,
        created_at_ms,
    })
}

/// The Pi command a submission is queued with, for request validation.
pub(crate) fn queued_command(kind: &str, submission: &Value) -> Result<Value, String> {
    Ok(new_entry(parse_kind(kind)?, submission.clone(), String::new())?.command())
}

fn receipt(runtime: &Runtime, session_key: &str, entry_id: Option<&str>) -> Value {
    let version = runtime.chat_sessions.queues().version(session_key);
    match entry_id {
        Some(entry_id) => json!({ "entryId": entry_id, "version": version }),
        None => json!({ "version": version }),
    }
}

pub(crate) async fn enqueue(
    runtime: &Runtime,
    session_key: String,
    kind: String,
    submission: Value,
    client_request_id: String,
    owner: String,
) -> Result<Value, String> {
    validate_request_id(&client_request_id)?;
    let entry = new_entry(parse_kind(&kind)?, submission, owner)?;
    let queues = runtime.chat_sessions.queues();
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let retried = queues.read(&session_key, |queue| {
        queue.request(&client_request_id).map(str::to_owned)
    });
    if let Some(entry_id) = retried {
        return Ok(receipt(runtime, &session_key, Some(&entry_id)));
    }
    let (id, command) = (entry.id.clone(), entry.command());
    queues.update(&session_key, |queue| {
        queue.push(entry, client_request_id);
        (true, ())
    });
    dispatch(runtime, &session_key, &id, command).await;
    Ok(receipt(runtime, &session_key, Some(&id)))
}

/// Sends an entry that was restored or failed; the user asked to send it again.
pub(crate) async fn resend(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let command = queues.update(&session_key, |queue| match queue.entry_mut(&entry_id) {
        Some(entry) if !entry.in_pi() => {
            entry.state = QueueEntryState::SentToPi;
            (true, Ok(entry.command()))
        }
        Some(_) => (false, Err("queue entry was already sent".to_owned())),
        None => (false, Err("queue entry not found".to_owned())),
    })?;
    dispatch(runtime, &session_key, &entry_id, command).await;
    Ok(receipt(runtime, &session_key, Some(&entry_id)))
}

pub(crate) async fn update(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
    submission: Value,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let current = queues
        .read(&session_key, |queue| queue.entry(&entry_id).cloned())
        .ok_or_else(|| "queue entry not found".to_owned())?;
    let edited = new_entry(current.kind, submission, current.owner.clone())?.submission;
    if !current.in_pi() {
        queues.update(&session_key, |queue| {
            if let Some(entry) = queue.entry_mut(&entry_id) {
                entry.submission = edited;
            }
            (true, ())
        });
        return Ok(receipt(runtime, &session_key, Some(&entry_id)));
    }
    rebuild(runtime, &session_key, |queue| {
        if let Some(entry) = queue.entry_mut(&entry_id) {
            entry.submission = edited;
        }
    })
    .await?;
    Ok(receipt(runtime, &session_key, Some(&entry_id)))
}

pub(crate) async fn remove(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let in_pi = queues
        .read(&session_key, |queue| {
            queue.entry(&entry_id).map(QueueEntry::in_pi)
        })
        .ok_or_else(|| "queue entry not found".to_owned())?;
    if in_pi {
        rebuild(runtime, &session_key, |queue| {
            queue.remove(&entry_id);
        })
        .await?;
    } else {
        queues.update(&session_key, |queue| {
            (queue.remove(&entry_id).is_some(), ())
        });
    }
    Ok(receipt(runtime, &session_key, None))
}

pub(crate) async fn clear(runtime: &Runtime, session_key: String) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    if queues.read(&session_key, |queue| queue.in_pi().next().is_some()) {
        rebuild(runtime, &session_key, |queue| {
            queue.clear();
        })
        .await?;
    } else {
        queues.update(&session_key, |queue| (!queue.clear().is_empty(), ()));
    }
    Ok(receipt(runtime, &session_key, None))
}

pub(crate) fn get(runtime: &Runtime, session_key: &str) -> Value {
    let queues = runtime.chat_sessions.queues();
    let entries = queues.read(session_key, |queue| queue.entries().to_vec());
    json!({ "entries": entries, "version": queues.version(session_key) })
}

/// Stops the turn and clears the Host's entries from Pi, returning their
/// submissions so the composer can restore them.
pub(crate) async fn interrupt(runtime: &Runtime, session_key: String) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    // Pi reports the cleared queue before Stop returns; keep the entries to match it.
    let held = queues.read(&session_key, |queue| {
        queue.in_pi().cloned().collect::<Vec<_>>()
    });
    let mut result = runtime
        .chat_sessions
        .interrupt(session_key.clone(), Some(HOST_QUEUE_OWNER.to_owned()))
        .await?;
    let texts = |field: &str| -> Vec<String> {
        result["queues"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|queue| queue[field].as_array().into_iter().flatten())
            .filter_map(|text| text.as_str().map(str::to_owned))
            .collect()
    };
    let (steering, follow_up) = (texts("steering"), texts("followUp"));
    let cleared = queues.update(&session_key, |queue| {
        let cleared = queue.take_cleared(held, &steering, &follow_up);
        (!cleared.is_empty(), cleared)
    });
    result["restored"] = Value::Array(cleared.into_iter().map(|entry| entry.submission).collect());
    Ok(result)
}

/// Sends a prompt and waits for Pi's reply. A retry with the same
/// `client_request_id` returns the first reply instead of prompting again.
pub(crate) async fn prompt(
    runtime: &Runtime,
    session_key: String,
    command: Value,
    client_request_id: String,
) -> Result<Value, String> {
    validate_request_id(&client_request_id)?;
    if command["type"] != "prompt" {
        return Err("chat.prompt only sends prompt commands".to_owned());
    }
    let queues = runtime.chat_sessions.queues();
    let request = serde_json::to_string(&[&session_key, &client_request_id])
        .map_err(|error| error.to_string())?;
    let outcome = queues.prompt(&request);
    let result = outcome
        .get_or_init(|| async {
            let _policy = runtime.pi_resource_policy.read().await;
            session_ops::call(runtime, &session_key, command, false)
                .await
                .map_err(PiCommandError::into_message)
        })
        .await
        .clone();
    if result.is_err() {
        // Only a confirmed send is remembered; a failed one may be sent again.
        queues.forget_prompt(&request, &outcome);
    }
    result.map(|response| json!({ "response": response }))
}

pub(crate) fn sync(runtime: &Runtime, session_key: &str, since: u64) -> Value {
    match runtime.events.sessions().channel(session_key).sync(since) {
        SyncResult::Patches(patches) => json!({ "type": "session.patch", "patches": patches }),
        SyncResult::Snapshot(snapshot) => {
            json!({ "type": "session.snapshot", "snapshot": snapshot })
        }
    }
}

/// Sends one queued entry to Pi and records what Pi did with it.
async fn dispatch(runtime: &Runtime, session_key: &str, entry_id: &str, mut command: Value) {
    command["piloQueueOwner"] = json!(HOST_QUEUE_OWNER);
    let result = {
        let _policy = runtime.pi_resource_policy.read().await;
        session_ops::call(runtime, session_key, command, false).await
    };
    runtime.chat_sessions.queues().update(session_key, |queue| {
        let Some(entry) = queue.entry_mut(entry_id) else {
            return (false, ());
        };
        match result {
            Ok(reply) if reply["disposition"] == "queued" => {
                let sent = entry.state == QueueEntryState::SentToPi;
                if sent {
                    entry.state = QueueEntryState::ObservedByPi;
                }
                (sent, ())
            }
            // Pi started or handled the input itself instead of queueing it.
            Ok(_) => (queue.remove(entry_id).is_some(), ()),
            Err(PiCommandError::NotAccepted(error)) => {
                entry.state = QueueEntryState::Failed { error };
                (true, ())
            }
            // Pi's next queue report or process exit settles the entry.
            Err(PiCommandError::OutcomeUnknown(_)) => (false, ()),
        }
    });
}

/// Applies `change`, then clears Pi's queue and replays what remains in order.
async fn rebuild(
    runtime: &Runtime,
    session_key: &str,
    change: impl FnOnce(&mut crate::chat_sessions::queue::SessionQueue),
) -> Result<(), String> {
    let queues = runtime.chat_sessions.queues();
    let replay = queues.update(session_key, |queue| {
        change(queue);
        (true, queue.begin_rebuild())
    });
    let cleared = {
        let _policy = runtime.pi_resource_policy.read().await;
        session_ops::call(
            runtime,
            session_key,
            json!({ "type": "clear_queue" }),
            false,
        )
        .await
    };
    if let Err(error) = cleared {
        queues.update(session_key, |queue| {
            queue.finish_rebuild();
            (queue.pi_stopped(), ())
        });
        return Err(error.into_message());
    }
    for (entry_id, command) in replay {
        dispatch(runtime, session_key, &entry_id, command).await;
    }
    queues.update(session_key, |queue| (queue.finish_rebuild(), ()));
    Ok(())
}
