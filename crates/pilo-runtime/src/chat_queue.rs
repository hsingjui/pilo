//! Host APIs for the chat queue and confirmed prompt sends.
//!
//! Every queue edit runs on the Host, which sends entries to Pi and reports
//! the result as `Queue` session patches. A request carries a client request
//! id so a client that lost the response can retry without sending twice.

use std::{
    sync::Arc,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use serde_json::{Value, json};

use crate::{
    Runtime,
    chat_sessions::{
        PiCommandError,
        queue::{ChatQueues, QueueEntry, QueueEntryState, QueueKind, SessionInstance},
        run_config,
    },
    events::SyncResult,
    session_ops, storage,
};

/// The queue owner the Host gives Pi for its entries, so Stop clears exactly them.
pub(crate) const HOST_QUEUE_OWNER: &str = "pilo-host";

const MAX_REQUEST_ID_BYTES: usize = 128;

const FOREIGN_ENTRY: &str = "queue entry belongs to another Pi client";

pub(crate) fn validate_request_id(client_request_id: &str) -> Result<(), String> {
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

async fn enqueue_now(
    runtime: &Runtime,
    session_key: String,
    kind: String,
    submission: Value,
    client_request_id: String,
    owner: String,
) -> Result<Value, String> {
    validate_request_id(&client_request_id)?;
    let mut entry = new_entry(parse_kind(&kind)?, submission, owner)?;
    entry.submission["clientRequestId"] = json!(&client_request_id);
    let queues = runtime.chat_sessions.queues();
    // Bound before waiting: work for a deleted session never reaches its successor.
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key).lock_owned().await;
    queues.ensure_open(&instance)?;
    let retried = instance.read(|queue| queue.request(&client_request_id).map(str::to_owned));
    if let Some(entry_id) = retried {
        return Ok(receipt(runtime, &session_key, Some(&entry_id)));
    }
    let (id, command) = (entry.id.clone(), entry.command());
    let version = queues.admit(&instance, entry, client_request_id).await?;
    let accepted = json!({ "entryId": &id, "version": version });
    let runtime = runtime.clone();
    tokio::spawn(async move {
        // Return admission now, but keep later queue operations behind this send.
        let _gate = gate;
        dispatch(&runtime, &instance, &id, command).await;
    });
    Ok(accepted)
}

/// Sends an entry that was restored or failed; the user asked to send it again.
async fn resend_now(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    // Bound before waiting: work for a deleted session never reaches its successor.
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let command =
        queues.try_update_instance(&instance, |queue| match queue.entry_mut(&entry_id) {
            Some(entry) if !entry.in_pi() || entry.state == QueueEntryState::Unconfirmed => {
                entry.state = QueueEntryState::SentToPi;
                (true, Ok(entry.command()))
            }
            Some(_) => (false, Err("queue entry was already sent".to_owned())),
            None => (false, Err("queue entry not found".to_owned())),
        })??;
    dispatch(runtime, &instance, &entry_id, command).await;
    Ok(receipt(runtime, &session_key, Some(&entry_id)))
}

async fn update_now(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
    submission: Value,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    // Bound before waiting: work for a deleted session never reaches its successor.
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let current = instance
        .read(|queue| queue.entry(&entry_id).cloned())
        .ok_or_else(|| "queue entry not found".to_owned())?;
    if current.owner.is_empty() {
        return Err(FOREIGN_ENTRY.to_owned());
    }
    let edited = new_entry(current.kind, submission, current.owner.clone())?.submission;
    if !current.in_pi() {
        queues.try_update_instance(&instance, |queue| {
            if let Some(entry) = queue.entry_mut(&entry_id) {
                entry.submission = edited;
            }
            (true, ())
        })?;
        return Ok(receipt(runtime, &session_key, Some(&entry_id)));
    }
    rebuild(runtime, &instance, |queue| {
        if let Some(entry) = queue.entry_mut(&entry_id) {
            entry.submission = edited;
        }
    })
    .await?;
    Ok(receipt(runtime, &session_key, Some(&entry_id)))
}

async fn remove_now(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    // Bound before waiting: work for a deleted session never reaches its successor.
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let current = instance
        .read(|queue| queue.entry(&entry_id).cloned())
        .ok_or_else(|| "queue entry not found".to_owned())?;
    if current.owner.is_empty() {
        return Err(FOREIGN_ENTRY.to_owned());
    }
    let in_pi = current.in_pi();
    if in_pi {
        rebuild(runtime, &instance, |queue| {
            queue.remove(&entry_id);
        })
        .await?;
    } else {
        queues.try_update_instance(&instance, |queue| (queue.remove(&entry_id).is_some(), ()))?;
    }
    Ok(receipt(runtime, &session_key, None))
}

async fn clear_now(runtime: &Runtime, session_key: String) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    // Bound before waiting: work for a deleted session never reaches its successor.
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    let owned_in_pi = instance.read(|queue| queue.in_pi().any(|entry| !entry.owner.is_empty()));
    if owned_in_pi {
        rebuild(runtime, &instance, |queue| {
            queue.clear();
        })
        .await?;
    } else {
        queues.try_update_instance(&instance, |queue| (!queue.clear().is_empty(), ()))?;
    }
    Ok(receipt(runtime, &session_key, None))
}

pub(crate) fn get(runtime: &Runtime, session_key: &str) -> Value {
    let (entries, version) = runtime.chat_sessions.queues().snapshot(session_key);
    json!({ "entries": entries, "version": version })
}

/// Stops the turn and clears the Host's entries from Pi, returning their
/// submissions so the composer can restore them.
async fn interrupt_now(runtime: &Runtime, session_key: String) -> Result<Value, String> {
    interrupt_queue(runtime, session_key, None).await
}

async fn interrupt_queue(
    runtime: &Runtime,
    session_key: String,
    entry_id: Option<&str>,
) -> Result<Value, String> {
    let queues = runtime.chat_sessions.queues();
    let instance = queues.instance(&session_key)?;
    let gate = queues.gate(&session_key);
    let _gate = gate.lock().await;
    // Stop finds Pi by key; a closed instance must not stop its successor.
    queues.ensure_open(&instance)?;
    // Pi reports the cleared queue before Stop returns; keep the entries to match it.
    let (held, local_selection) = instance.read(|queue| -> Result<_, String> {
        let mut local_selection = false;
        if let Some(id) = entry_id {
            let entry = queue
                .entry(id)
                .ok_or_else(|| "queue entry not found".to_owned())?;
            if entry.owner.is_empty() {
                return Err(FOREIGN_ENTRY.to_owned());
            }
            local_selection = !entry.in_pi();
        }
        Ok((queue.in_pi().cloned().collect::<Vec<_>>(), local_selection))
    })?;
    let alive = || queues.ensure_open(&instance).is_ok();
    let mut result = runtime
        .chat_sessions
        .interrupt(
            session_key.clone(),
            Some(HOST_QUEUE_OWNER.to_owned()),
            Some(&alive),
        )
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
    let interrupt_confirmed = result["error"].is_null();
    let (cleared, selected) = queues.try_update_instance(&instance, |queue| {
        let mut cleared = queue.take_cleared(held, &steering, &follow_up);
        let selected = entry_id.filter(|_| interrupt_confirmed).and_then(|id| {
            if let Some(index) = cleared.iter().position(|entry| entry.id == id) {
                Some(cleared.remove(index))
            } else if local_selection {
                queue.remove(id)
            } else {
                // Pi may have consumed the selection before the interrupt.
                None
            }
        });
        let changed = !cleared.is_empty() || selected.is_some();
        (changed, (cleared, selected))
    })?;
    result["restored"] = Value::Array(cleared.into_iter().map(|entry| entry.submission).collect());
    if let Some(entry) = selected {
        result["selected"] = entry.submission;
    } else if interrupt_confirmed && entry_id.is_some() {
        result["error"] = json!("selected queue entry is no longer available");
    }
    Ok(result)
}

/// Sends a prompt and waits for Pi's reply. A retry with the same
/// `client_request_id` returns the first reply instead of prompting again.
pub(crate) async fn prompt(
    runtime: &Runtime,
    session_key: String,
    command: Value,
    client_request_id: String,
) -> Result<Value, PiCommandError> {
    let request =
        request_key(&session_key, &client_request_id).map_err(PiCommandError::NotAccepted)?;
    let runtime_task = runtime.clone();
    runtime
        .chat_sessions
        .queues()
        .confirmed(&request, async move {
            let queues = runtime_task.chat_sessions.queues();
            let instance = queues
                .instance(&session_key)
                .map_err(PiCommandError::NotAccepted)?;
            queues.wait_for_queue(&session_key).await;
            queues
                .ensure_open(&instance)
                .map_err(PiCommandError::NotAccepted)?;
            let _policy = runtime_task.pi_resource_policy.read().await;
            let gate = run_config::gate(&runtime_task, &session_key).await;
            let _config = gate.lock().await;
            run_config::before_prompt(&runtime_task, &session_key)
                .await
                .map_err(PiCommandError::NotAccepted)?;
            let alive = || queues.ensure_open(&instance).is_ok();
            session_ops::call_while(&runtime_task, &session_key, command, &alive).await
        })
        .await
}

/// The cache key of one client request; every prompt path for a session shares it.
pub(crate) fn request_key(session_key: &str, client_request_id: &str) -> Result<String, String> {
    validate_request_id(client_request_id)?;
    serde_json::to_string(&[session_key, client_request_id]).map_err(|error| error.to_string())
}

/// The longest `session.sync` waits for a patch.
const MAX_SYNC_WAIT_MS: u64 = 30_000;

/// Returns the session's patches after `since`, or a snapshot when they are no
/// longer retained. With `wait_ms`, waits that long for the next patch first.
pub(crate) async fn sync(
    runtime: &Runtime,
    session_key: &str,
    since: u64,
    wait_ms: Option<u64>,
) -> Value {
    let channels = runtime.events.sessions();
    let result = match wait_ms.filter(|wait_ms| *wait_ms > 0) {
        None => channels.get(session_key).map(|channel| channel.sync(since)),
        Some(wait_ms) => {
            // The lease drops a channel this poll created, also when the poll is cancelled.
            let channel = channels.lease(session_key);
            let (initial, mut live) = channel.subscribe(since);
            match initial {
                SyncResult::Patches(patches) if patches.is_empty() => {
                    let wait = Duration::from_millis(wait_ms.min(MAX_SYNC_WAIT_MS));
                    tokio::select! {
                        _ = tokio::time::timeout(wait, live.recv()) => Some(channel.sync(since)),
                        // A deleted session starts over from an empty state.
                        () = channel.closed() => None,
                    }
                }
                initial => Some(initial),
            }
        }
    };
    match result {
        Some(SyncResult::Patches(patches)) => {
            json!({ "type": "session.patch", "patches": patches })
        }
        Some(SyncResult::Snapshot(snapshot)) => {
            json!({ "type": "session.snapshot", "snapshot": snapshot })
        }
        None => json!({
            "type": "session.snapshot",
            "snapshot": { "sessionKey": session_key, "version": 0, "state": {} },
        }),
    }
}

/// A queued entry that has not reached Pi; if its send is dropped before
/// that, the entry waits for the user again instead of looking sent.
struct Unsent<'a> {
    queues: &'a ChatQueues,
    instance: &'a Arc<SessionInstance>,
    entry_id: &'a str,
    armed: bool,
}

impl Drop for Unsent<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let ids = [self.entry_id.to_owned()];
        self.queues
            .try_update_instance(self.instance, |queue| (queue.unsend(&ids), ()))
            .ok();
    }
}

/// Runs a queue operation to completion in its own task: a client that
/// disconnects mid-operation cannot leave Pi and the Host queue half-changed.
async fn detached<F>(operation: F) -> Result<Value, String>
where
    F: std::future::Future<Output = Result<Value, String>> + Send + 'static,
{
    tokio::spawn(operation)
        .await
        .unwrap_or_else(|error| Err(format!("queue operation failed: {error}")))
}

pub(crate) async fn enqueue(
    runtime: &Runtime,
    session_key: String,
    kind: String,
    submission: Value,
    client_request_id: String,
    owner: String,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move {
        enqueue_now(
            &runtime,
            session_key,
            kind,
            submission,
            client_request_id,
            owner,
        )
        .await
    })
    .await
}

pub(crate) async fn resend(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move { resend_now(&runtime, session_key, entry_id).await }).await
}

pub(crate) async fn update(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
    submission: Value,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move { update_now(&runtime, session_key, entry_id, submission).await }).await
}

pub(crate) async fn remove(
    runtime: &Runtime,
    session_key: String,
    entry_id: String,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move { remove_now(&runtime, session_key, entry_id).await }).await
}

pub(crate) async fn clear(runtime: &Runtime, session_key: String) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move { clear_now(&runtime, session_key).await }).await
}

/// Stops the turn and clears the Host's entries from Pi, returning their
/// submissions so the composer can restore them.
pub(crate) async fn interrupt(
    runtime: &Runtime,
    session_key: String,
    entry_id: Option<String>,
) -> Result<Value, String> {
    let runtime = runtime.clone();
    detached(async move {
        match entry_id {
            Some(id) => interrupt_queue(&runtime, session_key, Some(&id)).await,
            None => interrupt_now(&runtime, session_key).await,
        }
    })
    .await
}

/// Sends one queued entry to Pi and records what Pi did with it.
async fn dispatch(
    runtime: &Runtime,
    instance: &Arc<SessionInstance>,
    entry_id: &str,
    mut command: Value,
) {
    command["piloQueueOwner"] = json!(HOST_QUEUE_OWNER);
    let queues = runtime.chat_sessions.queues();
    let mut unsent = Unsent {
        queues,
        instance,
        entry_id,
        armed: true,
    };
    let result = {
        let _policy = runtime.pi_resource_policy.read().await;
        if queues.ensure_open(instance).is_err() {
            return;
        }
        // From here the command may reach Pi, so a cancelled send is no longer "unsent".
        let alive = || queues.ensure_open(instance).is_ok();
        let gate = run_config::gate(runtime, instance.key()).await;
        let _config = gate.lock().await;
        match run_config::before_prompt(runtime, instance.key()).await {
            Ok(()) => {
                unsent.armed = false;
                session_ops::call_while(runtime, instance.key(), command, &alive).await
            }
            Err(error) => Err(PiCommandError::NotAccepted(error)),
        }
    };
    let _ = queues.try_update_instance(instance, |queue| {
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
            // Pi's next queue report confirms it; until then the user may resend it.
            Err(PiCommandError::OutcomeUnknown(_)) => {
                let unconfirmed = entry.state == QueueEntryState::SentToPi;
                if unconfirmed {
                    entry.state = QueueEntryState::Unconfirmed;
                }
                (unconfirmed, ())
            }
        }
    });
}

/// Clears this Host's entries from Pi, applies `change`, then replays the
/// Host's remaining entries in order. Another client's entries stay with Pi.
/// When the clear fails the queue is left unchanged.
async fn rebuild(
    runtime: &Runtime,
    instance: &Arc<SessionInstance>,
    change: impl FnOnce(&mut crate::chat_sessions::queue::SessionQueue),
) -> Result<(), String> {
    let queues = runtime.chat_sessions.queues();
    // Pi reports its queue while it is cleared and refilled; hold those reports.
    let mut rebuild = Rebuild::begin(queues, instance)?;
    let cleared = {
        let _policy = runtime.pi_resource_policy.read().await;
        queues.ensure_open(instance)?;
        let alive = || queues.ensure_open(instance).is_ok();
        session_ops::call_while(
            runtime,
            instance.key(),
            json!({ "type": "clear_queue", "piloQueueOwner": HOST_QUEUE_OWNER }),
            &alive,
        )
        .await
    };
    cleared.map_err(PiCommandError::into_message)?;
    rebuild.unsent = instance.read(|queue| {
        queue
            .in_pi()
            .filter(|entry| !entry.owner.is_empty())
            .map(|entry| entry.id.clone())
            .collect()
    });
    let replay = queues.try_update_instance(instance, |queue| {
        change(queue);
        (true, queue.replay())
    })?;
    rebuild.unsent = replay
        .iter()
        .map(|(entry_id, _)| entry_id.clone())
        .collect();
    for (entry_id, command) in replay {
        rebuild.unsent.retain(|unsent| *unsent != entry_id);
        dispatch(runtime, instance, &entry_id, command).await;
    }
    Ok(())
}

/// Resumes Pi reconciliation when a rebuild ends, also when its request is
/// cancelled; entries cleared from Pi but not yet replayed go back to pending.
struct Rebuild<'a> {
    queues: &'a ChatQueues,
    instance: &'a Arc<SessionInstance>,
    unsent: Vec<String>,
}

impl<'a> Rebuild<'a> {
    fn begin(queues: &'a ChatQueues, instance: &'a Arc<SessionInstance>) -> Result<Self, String> {
        queues.try_update_instance(instance, |queue| {
            queue.begin_rebuild();
            (false, ())
        })?;
        Ok(Self {
            queues,
            instance,
            unsent: Vec::new(),
        })
    }
}

impl Drop for Rebuild<'_> {
    fn drop(&mut self) {
        let unsent = std::mem::take(&mut self.unsent);
        let _ = self.queues.try_update_instance(self.instance, |queue| {
            let unsent = queue.unsend(&unsent);
            (queue.finish_rebuild() | unsent, ())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn poll_pending<F: std::future::Future>(mut future: std::pin::Pin<&mut F>) {
        std::future::poll_fn(|cx| {
            assert!(future.as_mut().poll(cx).is_pending());
            std::task::Poll::Ready(())
        })
        .await;
    }

    #[tokio::test]
    async fn cancelled_sync_releases_its_channel() {
        let runtime = Runtime::in_memory_for_test();
        let mut wait = Box::pin(sync(&runtime, "unknown", 0, Some(30_000)));
        poll_pending(wait.as_mut()).await;
        drop(wait);
        assert!(runtime.events.sessions().get("unknown").is_none());
    }

    #[tokio::test]
    async fn deleting_a_session_wakes_a_pending_sync() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","/s.jsonl"]"#;
        let channel = runtime.events.sessions().channel(key);
        channel.publish(crate::events::PatchKind::Queue, json!({"entries": [1]}));
        drop(channel);
        let mut wait = Box::pin(sync(&runtime, key, 1, Some(30_000)));
        poll_pending(wait.as_mut()).await;
        runtime
            .chat_sessions
            .queues()
            .forget_session("p", &["/s.jsonl"]);
        let result = tokio::time::timeout(Duration::from_millis(25), wait)
            .await
            .expect("deletion should wake a pending sync");
        assert_eq!(result["snapshot"]["version"], 0);
    }

    #[tokio::test]
    async fn cancel_before_replay_write_keeps_unsent_entry_pending() {
        let runtime = Runtime::in_memory_for_test();
        let queues = runtime.chat_sessions.queues();
        let key = "session";
        let mut original = new_entry(
            QueueKind::FollowUp,
            json!({"text": "original"}),
            "device".into(),
        )
        .unwrap();
        original.state = QueueEntryState::ObservedByPi;
        let id = original.id.clone();
        queues.update(key, |queue| {
            queue.push(original, "request".into());
            (true, ())
        });
        // Model a successful Pi clear and hold its empty queue update.
        let instance = queues.instance(key).unwrap();
        let mut rebuild = Rebuild::begin(queues, &instance).unwrap();
        queues.observe_pi(key, &[], &[]);
        let (entry_id, command) = queues
            .update(key, |queue| (true, queue.replay()))
            .pop()
            .unwrap();
        rebuild.unsent.push(entry_id.clone());
        let policy = runtime.pi_resource_policy.write().await;
        // Take the same path as the replay loop, stopping before dispatch can write.
        rebuild.unsent.retain(|unsent| *unsent != entry_id);
        let mut send = Box::pin(dispatch(&runtime, &instance, &entry_id, command));
        poll_pending(send.as_mut()).await;
        drop(send);
        drop(rebuild);
        drop(policy);
        queues.observe_pi(key, &[], &[]);
        assert_eq!(
            queues.read(key, |queue| queue.entry(&id).unwrap().state.clone()),
            QueueEntryState::Pending
        );
    }

    #[tokio::test]
    async fn a_cancelled_request_still_finishes_its_queue_operation() {
        let runtime = Runtime::in_memory_for_test();
        let key = "session".to_owned();
        let policy = runtime.pi_resource_policy.write().await;
        let mut request = Box::pin(enqueue(
            &runtime,
            key.clone(),
            "follow_up".into(),
            json!({"text": "next"}),
            "request".into(),
            "device".into(),
        ));
        poll_pending(request.as_mut()).await;
        drop(request);
        drop(policy);
        let queues = runtime.chat_sessions.queues();
        let settled = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                tokio::task::yield_now().await;
                let state = queues.read(&key, |queue| {
                    queue.entries().first().map(|entry| entry.state.clone())
                });
                if let Some(state) = state.filter(|state| *state != QueueEntryState::SentToPi) {
                    return state;
                }
            }
        })
        .await
        .expect("the queued entry was never settled");
        // No Pi runs this session, so the finished send records why it failed.
        assert!(
            matches!(settled, QueueEntryState::Failed { .. }),
            "{settled:?}"
        );
    }

    #[tokio::test]
    async fn queue_work_for_a_deleted_session_never_reaches_its_successor() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","s"]"#;
        let queues = runtime.chat_sessions.queues();
        let gate = queues.gate(key);
        let guard = gate.lock().await;
        let mut request = Box::pin(enqueue(
            &runtime,
            key.into(),
            "follow_up".into(),
            json!({"text": "old instance"}),
            "request".into(),
            "device".into(),
        ));
        poll_pending(request.as_mut()).await;
        tokio::task::yield_now().await;
        queues.forget_session("p", &["s"]);
        queues.revive_now(key);
        drop(guard);
        assert!(request.await.is_err());
        assert!(queues.read(key, |queue| queue.entries().is_empty()));
    }

    #[tokio::test]
    async fn an_old_interrupt_checks_its_instance_under_the_registry_lock() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","s"]"#;
        let queues = runtime.chat_sessions.queues();
        let start = Arc::new(tokio::sync::watch::Sender::new(false));
        let mut interrupt = Box::pin(interrupt_now(&runtime, key.into()));
        runtime
            .chat_sessions
            .with_pending_starts(async |pending| {
                poll_pending(interrupt.as_mut()).await;
                queues.forget_session("p", &["s"]);
                pending.insert(key.into(), Arc::downgrade(&start));
            })
            .await;
        assert!(interrupt.await.is_err());
        assert!(
            !*start.borrow(),
            "old stop cancelled the successor after passing ensure_open"
        );
    }

    #[tokio::test]
    async fn an_old_interrupt_cannot_cancel_its_successors_start() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","s"]"#;
        let queues = runtime.chat_sessions.queues();
        let gate = queues.gate(key);
        let guard = gate.lock().await;
        let mut interrupt = Box::pin(interrupt_now(&runtime, key.into()));
        poll_pending(interrupt.as_mut()).await;
        queues.forget_session("p", &["s"]);
        queues.revive_now(key);
        let successor = runtime.chat_sessions.begin_start(key).await;
        drop(guard);
        assert!(interrupt.await.is_err());
        assert!(
            !*successor.borrow(),
            "old interrupt cancelled the successor's start"
        );
    }

    #[tokio::test]
    async fn shutdown_closes_queue_work_already_bound_to_an_instance() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","s"]"#;
        let queues = runtime.chat_sessions.queues();
        let gate = queues.gate(key);
        let guard = gate.lock().await;
        let mut request = Box::pin(enqueue(
            &runtime,
            key.into(),
            "follow_up".into(),
            json!({"text":"stale"}),
            "request".into(),
            "device".into(),
        ));
        poll_pending(request.as_mut()).await;
        tokio::task::yield_now().await;
        let instance = queues.instance(key).unwrap();
        runtime.shutdown().await;
        drop(guard);
        assert!(request.await.is_err());
        assert!(instance.read(|queue| queue.entries().is_empty()));
    }

    #[tokio::test]
    async fn cancelled_edit_resumes_pi_reconciliation() {
        let runtime = Runtime::in_memory_for_test();
        let key = "session";
        let queues = runtime.chat_sessions.queues();
        let mut original = new_entry(
            QueueKind::FollowUp,
            json!({"text": "original"}),
            "device".into(),
        )
        .unwrap();
        original.state = QueueEntryState::ObservedByPi;
        let id = original.id.clone();
        queues.update(key, |queue| {
            queue.push(original, "request".into());
            (true, ())
        });
        let instance = queues.instance(key).unwrap();
        let policy = runtime.pi_resource_policy.write().await;
        // The rebuild holds Pi's reports, then is cancelled while it waits to clear Pi.
        let mut edit = Box::pin(rebuild(&runtime, &instance, |queue| {
            queue.remove(&id);
        }));
        poll_pending(edit.as_mut()).await;
        drop(edit);
        drop(policy);
        queues.observe_pi(key, &[], &[]);
        assert!(queues.read(key, |queue| queue.entry(&id).is_none()));
    }

    #[tokio::test]
    async fn a_late_request_does_not_revive_a_deleted_session() {
        let runtime = Runtime::in_memory_for_test();
        let key = r#"["p","/deleted.jsonl"]"#;
        let queues = runtime.chat_sessions.queues();
        queues.forget_session("p", &["/deleted.jsonl"]);
        let result = enqueue(
            &runtime,
            key.into(),
            "follow_up".into(),
            json!({"text": "stale client"}),
            "request".into(),
            "device".into(),
        )
        .await;
        assert_eq!(
            result.unwrap_err(),
            crate::chat_sessions::queue::DELETED_SESSION
        );
        assert!(runtime.events.sessions().get(key).is_none());
        // Pi reports for it are dropped too.
        queues.observe_pi(key, &[], &["late".to_owned()]);
        assert!(runtime.events.sessions().get(key).is_none());
        queues.revive_now(key);
        queues.observe_pi(key, &[], &["new session".to_owned()]);
        assert_eq!(queues.snapshot(key).0.len(), 1);
    }

    #[tokio::test]
    async fn deleting_a_session_drops_queues_keyed_by_its_ids() {
        let runtime = Runtime::in_memory_for_test();
        let queues = runtime.chat_sessions.queues();
        for key in [r#"["p","pi-session-id"]"#, r#"["p","cli-request"]"#] {
            queues.observe_pi(key, &[], &["still queued".to_owned()]);
        }
        queues.forget_session("p", &["/saved.jsonl", "pi-session-id", "cli-request"]);
        for key in [r#"["p","pi-session-id"]"#, r#"["p","cli-request"]"#] {
            assert!(queues.snapshot(key).0.is_empty());
            assert!(queues.read(key, |queue| queue.entries().is_empty()));
            assert!(runtime.events.sessions().get(key).is_none());
        }
    }

    #[tokio::test]
    async fn failed_clear_keeps_existing_submission() {
        let runtime = Runtime::in_memory_for_test();
        let key = "session-without-pi".to_owned();
        let queues = runtime.chat_sessions.queues();
        let mut original = new_entry(
            QueueKind::FollowUp,
            json!({"text": "original"}),
            "device".into(),
        )
        .unwrap();
        original.state = QueueEntryState::ObservedByPi;
        let id = original.id.clone();
        queues.update(&key, |queue| {
            queue.push(original, "request".into());
            (true, ())
        });
        for result in [
            remove(&runtime, key.clone(), id.clone()).await,
            update(&runtime, key.clone(), id.clone(), json!({"text": "edited"})).await,
            clear(&runtime, key.clone()).await,
        ] {
            let error = result.unwrap_err();
            assert!(error.contains("is not running"), "{error}");
        }
        let kept = queues
            .read(&key, |queue| queue.entry(&id).cloned())
            .unwrap();
        assert_eq!(kept.submission, json!({"text": "original"}));
    }

    #[tokio::test]
    async fn another_clients_entries_cannot_be_edited() {
        let runtime = Runtime::in_memory_for_test();
        let key = "s".to_owned();
        let queues = runtime.chat_sessions.queues();
        queues.observe_pi(&key, &[], &["from the CLI".to_owned()]);
        let id = queues.read(&key, |queue| queue.entries()[0].id.clone());
        let error = remove(&runtime, key.clone(), id.clone()).await.unwrap_err();
        assert_eq!(error, FOREIGN_ENTRY);
        let error = update(&runtime, key.clone(), id, json!({"text": "x"}))
            .await
            .unwrap_err();
        assert_eq!(error, FOREIGN_ENTRY);
    }

    #[tokio::test]
    async fn sync_without_a_channel_does_not_create_one() {
        let runtime = Runtime::in_memory_for_test();
        let synced = sync(&runtime, "unknown", 0, None).await;
        assert_eq!(synced["snapshot"]["version"], 0);
        let waited = sync(&runtime, "unknown", 0, Some(1)).await;
        assert_eq!(waited["type"], "session.patch");
        assert!(runtime.events.sessions().get("unknown").is_none());
    }
}
