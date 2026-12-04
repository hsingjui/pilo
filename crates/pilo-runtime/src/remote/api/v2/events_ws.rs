use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use axum::{
    extract::{
        Extension, Query, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};
use tokio::{
    sync::{broadcast, mpsc},
    task::AbortHandle,
};

use crate::{
    TERMINAL_QUEUE_MAX_BYTES, TerminalEvent,
    events::{ChannelLease, RuntimeEventBus, SessionChannels, SessionPatch, SyncResult},
    host_api::{ErrorCode, HostApiError},
    storage,
    terminal::{TerminalAccessError, TerminalManager, TerminalOwner},
};

use super::{
    super::{
        AuthSession, RemoteHttpState,
        ws::{
            EventBatchResult, EventQuery, collect_event_batch, refresh_auth_session,
            send_event_batch, send_ws_json,
        },
    },
    PROTOCOL_VERSION,
    capabilities::{host_capabilities, host_name},
};

const WS_BATCH_MAX_EVENTS: usize = 64;
const WS_TERMINAL_BATCH_MAX_EVENTS: usize = 32;

struct DeviceWsGuard {
    terminals: TerminalManager,
    device_id: String,
    subscribed: HashSet<String>,
}

impl DeviceWsGuard {
    fn new(terminals: TerminalManager, device_id: String) -> Self {
        terminals.on_device_ws_connected(&device_id);
        Self {
            terminals,
            device_id,
            subscribed: HashSet::new(),
        }
    }

    fn subscribe(&mut self, terminal_id: &str) -> Option<Result<u64, TerminalAccessError>> {
        if self.subscribed.contains(terminal_id) {
            return None;
        }
        let owner = TerminalOwner::Device(self.device_id.clone());
        let result = self.terminals.subscribe_ws(&owner, terminal_id);
        if result.is_ok() {
            self.subscribed.insert(terminal_id.to_owned());
        }
        Some(result)
    }

    fn unsubscribe(&mut self, terminal_id: &str) {
        if self.subscribed.remove(terminal_id) {
            let owner = TerminalOwner::Device(self.device_id.clone());
            self.terminals.unsubscribe_ws(&owner, terminal_id);
        }
    }

    fn contains(&self, terminal_id: &str) -> bool {
        self.subscribed.contains(terminal_id)
    }

    fn finish_terminal(&mut self, terminal_id: &str) {
        self.subscribed.remove(terminal_id);
    }
}

impl Drop for DeviceWsGuard {
    fn drop(&mut self) {
        self.terminals
            .on_device_ws_disconnected(&self.device_id, self.subscribed.iter().map(String::as_str));
    }
}

pub(in crate::remote::api) async fn events(
    state: RemoteHttpState,
    Extension(auth_session): Extension<AuthSession>,
    Query(query): Query<EventQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    ws.protocols(["pilo"])
        .on_upgrade(move |socket| event_socket_v2(socket, state, auth_session, query.after))
}

const SESSION_MESSAGE_CAPACITY: usize = 64;

/// Sessions one event socket may follow at once.
const MAX_SESSION_SUBSCRIPTIONS: usize = 64;

/// One forwarding task per subscribed session; dropping the set stops them.
#[derive(Default)]
struct SessionSubscriptions(HashMap<String, AbortHandle>);

impl SessionSubscriptions {
    /// Follows `session_key`; refuses keys that are not chat session keys and
    /// subscriptions past the per-socket limit.
    fn subscribe(
        &mut self,
        channels: &SessionChannels,
        session_key: &str,
        since: u64,
        sender: mpsc::Sender<Value>,
    ) -> Result<(), &'static str> {
        if serde_json::from_str::<[String; 2]>(session_key).is_err() {
            return Err("sessionKey is not a chat session key");
        }
        // A deleted session's forwarder ends on its own; it no longer holds a slot.
        self.0.retain(|_, task| !task.is_finished());
        if !self.0.contains_key(session_key) && self.0.len() >= MAX_SESSION_SUBSCRIPTIONS {
            return Err("too many session subscriptions on this connection");
        }
        let task = tokio::spawn(forward_session(channels.lease(session_key), since, sender));
        if let Some(previous) = self.0.insert(session_key.to_owned(), task.abort_handle()) {
            previous.abort();
        }
        Ok(())
    }

    fn unsubscribe(&mut self, session_key: &str) {
        if let Some(task) = self.0.remove(session_key) {
            task.abort();
        }
    }
}

impl Drop for SessionSubscriptions {
    fn drop(&mut self) {
        for task in self.0.values() {
            task.abort();
        }
    }
}

fn patch_message(patch: &SessionPatch) -> Value {
    let mut message = json!(patch);
    message["type"] = json!("session.patch");
    message
}

/// Sends the session's catch-up result, then its live patches in version
/// order; a reader that falls behind the live channel resyncs from the ring.
async fn forward_session(channel: ChannelLease, since: u64, sender: mpsc::Sender<Value>) {
    let (initial, mut live) = channel.subscribe(since);
    let mut applied = since;
    let mut pending = Some(initial);
    loop {
        if let Some(result) = pending.take() {
            let messages = match result {
                SyncResult::Patches(patches) => {
                    let fresh: Vec<_> = patches
                        .iter()
                        .filter(|patch| patch.version > applied)
                        .map(|patch| patch_message(patch))
                        .collect();
                    applied = patches
                        .last()
                        .map_or(applied, |patch| patch.version.max(applied));
                    fresh
                }
                SyncResult::Snapshot(snapshot) => {
                    applied = snapshot.version;
                    let mut message = json!(snapshot);
                    message["type"] = json!("session.snapshot");
                    vec![message]
                }
            };
            for message in messages {
                if sender.send(message).await.is_err() {
                    return;
                }
            }
        }
        let received = tokio::select! {
            received = live.recv() => received,
            () = channel.closed() => {
                // The session was deleted; its reader starts over from an empty state.
                let reset = json!({
                    "type": "session.snapshot",
                    "sessionKey": channel.snapshot().session_key,
                    "version": 0,
                    "state": {},
                });
                let _ = sender.send(reset).await;
                return;
            }
        };
        match received {
            Ok(patch) if patch.version <= applied => {}
            Ok(patch) if patch.version == applied + 1 => {
                applied = patch.version;
                if sender.send(patch_message(&patch)).await.is_err() {
                    return;
                }
            }
            Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {
                pending = Some(channel.sync(applied));
            }
            Err(broadcast::error::RecvError::Closed) => return,
        }
    }
}

async fn event_socket_v2(
    mut socket: WebSocket,
    state: RemoteHttpState,
    mut auth_session: AuthSession,
    after: Option<u64>,
) {
    let events = state.runtime.events.clone();
    let terminals = state.runtime.terminals.clone();
    let terminal_events = state
        .runtime
        .subscribe_terminal_events(TERMINAL_QUEUE_MAX_BYTES);
    let database = state.runtime.db.clone();
    let mut lifetime = state.runtime.downgrade();
    let mut shutdown = state.shutdown.clone();
    let mut auth_generation = state.auth_generation.clone();
    drop(state);

    let mut ws_guard = DeviceWsGuard::new(terminals.clone(), auth_session.device.id.clone());
    let (session_sender, mut session_messages) = mpsc::channel(SESSION_MESSAGE_CAPACITY);
    let mut session_subscriptions = SessionSubscriptions::default();
    let host_id = {
        match database
            .write(|db| storage::get_or_create_host_id(db))
            .await
        {
            Ok(id) => id,
            Err(error) => {
                log::warn!(target: "remote-v2", "failed to load hostId: {error}");
                let _ = socket.send(Message::Close(None)).await;
                return;
            }
        }
    };

    let mut receiver = events.subscribe_web();
    let (snapshot_sequence, queue_snapshot) = events.web_chat_queue_snapshot();
    log::info!(
        target: "remote-v2",
        "v2 event socket opened deviceId={} after={after:?} latestSequence={snapshot_sequence}",
        auth_session.device.id
    );

    if send_ws_json(
        &mut socket,
        &json!({
            "type": "hello",
            "hostId": host_id,
            "hostName": host_name(),
            "deviceId": auth_session.device.id,
            "protocolVersion": PROTOCOL_VERSION,
            "latestSequence": snapshot_sequence,
            "queueSnapshot": queue_snapshot,
            "capabilities": host_capabilities(),
        }),
    )
    .await
    .is_err()
    {
        return;
    }

    if let Some(after) = after {
        match events.replay_after(after) {
            Some(replay) => {
                let replay = replay
                    .into_iter()
                    .filter(|event| event.sequence <= snapshot_sequence)
                    .collect::<Vec<_>>();
                for chunk in replay.chunks(WS_BATCH_MAX_EVENTS) {
                    if send_event_batch(&mut socket, chunk).await.is_err() {
                        return;
                    }
                }
            }
            None => {
                log::warn!(
                    target: "remote-v2",
                    "event replay gap deviceId={} after={after} latestSequence={snapshot_sequence}",
                    auth_session.device.id
                );
                if send_ws_json(
                    &mut socket,
                    &json!({ "type": "resyncRequired", "latestSequence": snapshot_sequence }),
                )
                .await
                .is_err()
                {
                    return;
                }
            }
        }
    }

    let mut auth_tick = tokio::time::interval(Duration::from_secs(15));
    auth_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    auth_tick.tick().await;

    let close_reason = loop {
        tokio::select! {
            _ = lifetime.closed() => {
                let _ = socket.send(Message::Close(None)).await;
                break "runtime dropped";
            }
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() {
                    let _ = socket.send(Message::Close(None)).await;
                    break "shutdown";
                }
            }
            _ = auth_tick.tick() => {
                let current_gen = *auth_generation.borrow();
                if !refresh_auth_session(&database, &mut auth_session, current_gen).await {
                    let _ = socket.send(Message::Close(None)).await;
                    break "authentication expired";
                }
            }
            changed = auth_generation.changed() => {
                let current_gen = *auth_generation.borrow();
                if changed.is_err()
                    || !refresh_auth_session(&database, &mut auth_session, current_gen).await
                {
                    let _ = socket.send(Message::Close(None)).await;
                    break "authentication changed";
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break "peer closed",
                    Some(Err(error)) => {
                        log::warn!(target: "remote-v2", "event socket read failed deviceId={} error={error}", auth_session.device.id);
                        break "socket read failed";
                    }
                    Some(Ok(Message::Ping(data))) => {
                        if socket.send(Message::Pong(data)).await.is_err() {
                            break "pong send failed";
                        }
                    }
                    Some(Ok(Message::Text(text))) => {
                        let Ok(message) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        match message.get("type").and_then(Value::as_str) {
                            Some("ping") => {
                                if send_ws_json(&mut socket, &json!({ "type": "pong" })).await.is_err() {
                                    break "pong send failed";
                                }
                            }
                            Some("terminal.subscribe") => {
                                if let Some(terminal_id) = message.get("terminalId").and_then(Value::as_str) {
                                    let result = ws_guard.subscribe(terminal_id);
                                    if message["ack"] == true && let Some(result) = result {
                                        let mut ack = json!({ "type": "terminal.subscribed", "terminalId": terminal_id });
                                        match result {
                                            Ok(offset) => ack["offset"] = json!(offset),
                                            Err(error) => {
                                                let code = match error {
                                                    TerminalAccessError::NotFound(_) => ErrorCode::NotFound,
                                                    TerminalAccessError::Forbidden(_) => ErrorCode::Forbidden,
                                                    TerminalAccessError::Internal(_) => ErrorCode::Internal,
                                                };
                                                ack["error"] = json!(HostApiError::new(code, error.into_message()));
                                            }
                                        }
                                        if send_ws_json(&mut socket, &ack).await.is_err() {
                                            break "terminal subscription acknowledgement failed";
                                        }
                                    }
                                }
                            }
                            Some("session.subscribe") => {
                                if let Some(session_key) = message.get("sessionKey").and_then(Value::as_str) {
                                    let since = message.get("since").and_then(Value::as_u64).unwrap_or(0);
                                    let subscribed = session_subscriptions.subscribe(
                                        events.sessions(),
                                        session_key,
                                        since,
                                        session_sender.clone(),
                                    );
                                    if let Err(error) = subscribed {
                                        let refused = json!({
                                            "type": "session.error",
                                            "sessionKey": session_key,
                                            "error": HostApiError::invalid(error),
                                        });
                                        if send_ws_json(&mut socket, &refused).await.is_err() {
                                            break "session subscription refusal failed";
                                        }
                                    }
                                }
                            }
                            Some("session.unsubscribe") => {
                                if let Some(session_key) = message.get("sessionKey").and_then(Value::as_str) {
                                    session_subscriptions.unsubscribe(session_key);
                                }
                            }
                            Some("terminal.unsubscribe") => {
                                if let Some(terminal_id) = message.get("terminalId").and_then(Value::as_str) {
                                    ws_guard.unsubscribe(terminal_id);
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            Some(message) = session_messages.recv() => {
                if send_ws_json(&mut socket, &message).await.is_err() {
                    break "session patch send failed";
                }
            }
            term_batch = terminal_events.next_batch(WS_TERMINAL_BATCH_MAX_EVENTS) => {
                if term_batch.is_empty() {
                    let _ = socket.send(Message::Close(None)).await;
                    break "terminal stream closed";
                }
                let mut send_failed = false;
                for event in term_batch {
                    let (terminal_id, payload, finished) = match event {
                        TerminalEvent::Output { terminal_id, data, start_offset } => {
                            let encoded = BASE64.encode(data);
                            (
                                terminal_id.clone(),
                                json!({
                                    "type": "terminal",
                                    "event": "output",
                                    "terminalId": terminal_id,
                                    "data": encoded,
                                    "startOffset": start_offset,
                                }),
                                false,
                            )
                        }
                        TerminalEvent::Exit { terminal_id } => (
                            terminal_id.clone(),
                            json!({
                                "type": "terminal",
                                "event": "exit",
                                "terminalId": terminal_id,
                            }),
                            true,
                        ),
                        TerminalEvent::Error { terminal_id, message } => (
                            terminal_id.clone(),
                            json!({
                                "type": "terminal",
                                "event": "error",
                                "terminalId": terminal_id,
                                "message": message,
                            }),
                            true,
                        ),
                    };
                    if !ws_guard.contains(&terminal_id) {
                        continue;
                    }
                    if finished {
                        ws_guard.finish_terminal(&terminal_id);
                    }
                    if send_ws_json(&mut socket, &payload).await.is_err() {
                        send_failed = true;
                        break;
                    }
                }
                if send_failed {
                    break "terminal event send failed";
                }
            }
            received = receiver.recv() => {
                match received {
                    Ok(first) => {
                        if first.sequence <= snapshot_sequence {
                            continue;
                        }
                        match collect_event_batch(first, &mut receiver).await {
                            EventBatchResult::Ready(batch) => {
                                if send_event_batch(&mut socket, &batch).await.is_err() {
                                    break "event send failed";
                                }
                            }
                            EventBatchResult::Lagged => {
                                log::warn!(target: "remote-v2", "event batch lagged deviceId={} latestSequence={}", auth_session.device.id, events.latest_sequence());
                                if send_resync_with_queues(&mut socket, &events).await.is_err()
                                {
                                    break "resync send failed";
                                }
                            }
                            EventBatchResult::Closed => break "event receiver closed",
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        log::warn!(target: "remote-v2", "event receiver lagged deviceId={} skipped={skipped} latestSequence={}", auth_session.device.id, events.latest_sequence());
                        if send_resync_with_queues(&mut socket, &events).await.is_err()
                        {
                            break "resync send failed";
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break "event receiver closed",
                }
            }
        }
    };
    log::info!(
        target: "remote-v2",
        "v2 event socket closed deviceId={} reason={close_reason} latestSequence={}",
        auth_session.device.id,
        events.latest_sequence()
    );
}

async fn send_resync_with_queues(
    socket: &mut WebSocket,
    events: &RuntimeEventBus,
) -> Result<(), axum::Error> {
    let (sequence, queues) = events.web_chat_queue_snapshot();
    send_ws_json(
        socket,
        &json!({ "type": "resyncRequired", "latestSequence": sequence, "queueSnapshot": queues }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::PatchKind;

    async fn next(messages: &mut mpsc::Receiver<Value>) -> Value {
        tokio::time::timeout(Duration::from_secs(1), messages.recv())
            .await
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn subscriber_gets_missed_then_live_patches_in_order() {
        let channels = SessionChannels::default();
        let channel = channels.channel(r#"["p","s"]"#);
        channel.publish(PatchKind::Queue, json!({"entries": [1]}));
        channel.publish(PatchKind::Queue, json!({"entries": [1, 2]}));
        let (sender, mut messages) = mpsc::channel(8);
        let mut subscriptions = SessionSubscriptions::default();
        subscriptions
            .subscribe(&channels, r#"["p","s"]"#, 1, sender)
            .unwrap();

        let missed = next(&mut messages).await;
        assert_eq!(missed["type"], "session.patch");
        assert_eq!(missed["version"], 2);
        tokio::task::yield_now().await;
        channel.publish(PatchKind::Queue, json!({"entries": []}));
        let live = next(&mut messages).await;
        assert_eq!(
            (live["version"].clone(), live["body"].clone()),
            (json!(3), json!({"entries": []}))
        );

        subscriptions.unsubscribe(r#"["p","s"]"#);
        channel.publish(PatchKind::Queue, json!({"entries": [4]}));
        assert!(
            tokio::time::timeout(Duration::from_millis(50), messages.recv())
                .await
                .map_or(true, |message| message.is_none())
        );
    }

    #[tokio::test]
    async fn a_lagging_subscriber_resyncs_from_a_snapshot() {
        let channels = SessionChannels::default();
        let channel = channels.channel(r#"["p","s"]"#);
        let (sender, mut messages) = mpsc::channel(1);
        let _subscriptions = {
            let mut subscriptions = SessionSubscriptions::default();
            subscriptions
                .subscribe(&channels, r#"["p","s"]"#, 0, sender)
                .unwrap();
            subscriptions
        };
        tokio::task::yield_now().await;
        // Far more patches than the live channel and replay ring hold.
        let total = 10_000_u64;
        for value in 1..=total {
            channel.publish(PatchKind::Queue, json!({"entries": [value]}));
        }
        let mut last = json!(null);
        while last["version"] != json!(total) {
            last = next(&mut messages).await;
        }
        let latest = if last["type"] == "session.snapshot" {
            &last["state"]["queue"]
        } else {
            &last["body"]
        };
        assert_eq!(latest, &json!({"entries": [total]}));
    }
}

#[cfg(test)]
mod release_tests {
    use super::*;
    use crate::events::PatchKind;

    const KEY: &str = r#"["p","/s.jsonl"]"#;

    async fn settle() {
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn unsubscribing_drops_a_channel_nothing_was_published_on() {
        let channels = SessionChannels::default();
        let (sender, _messages) = mpsc::channel(8);
        let mut subscriptions = SessionSubscriptions::default();
        subscriptions.subscribe(&channels, KEY, 0, sender).unwrap();
        settle().await;
        assert!(channels.get(KEY).is_some());
        subscriptions.unsubscribe(KEY);
        settle().await;
        assert!(channels.get(KEY).is_none());
    }

    #[tokio::test]
    async fn subscriptions_need_session_keys_and_stay_under_the_limit() {
        let channels = SessionChannels::default();
        let (sender, _messages) = mpsc::channel(8);
        let mut subscriptions = SessionSubscriptions::default();
        assert!(
            subscriptions
                .subscribe(&channels, "anything", 0, sender.clone())
                .is_err()
        );
        for index in 0..MAX_SESSION_SUBSCRIPTIONS {
            let key = json!(["p", index.to_string()]).to_string();
            subscriptions
                .subscribe(&channels, &key, 0, sender.clone())
                .unwrap();
        }
        let over = json!(["p", "one-more"]).to_string();
        assert!(
            subscriptions
                .subscribe(&channels, &over, 0, sender)
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_deleted_session_resets_its_subscribers() {
        let channels = SessionChannels::default();
        channels
            .channel(KEY)
            .publish(PatchKind::Queue, json!({"entries": [1]}));
        let (sender, mut messages) = mpsc::channel(8);
        let mut subscriptions = SessionSubscriptions::default();
        subscriptions.subscribe(&channels, KEY, 1, sender).unwrap();
        settle().await;
        channels.remove_matching(|key| key == KEY);
        let reset = tokio::time::timeout(Duration::from_secs(1), messages.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (reset["type"].clone(), reset["version"].clone()),
            (json!("session.snapshot"), json!(0))
        );
    }

    #[tokio::test]
    async fn a_deleted_subscription_frees_its_slot() {
        let channels = SessionChannels::default();
        let (sender, mut messages) = mpsc::channel(8);
        let mut subscriptions = SessionSubscriptions::default();
        for index in 0..MAX_SESSION_SUBSCRIPTIONS {
            let key = json!(["p", index.to_string()]).to_string();
            subscriptions
                .subscribe(&channels, &key, 0, sender.clone())
                .unwrap();
        }
        channels.remove_matching(|key| key == r#"["p","0"]"#);
        let reset = tokio::time::timeout(Duration::from_secs(1), messages.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(reset["version"], 0);
        settle().await;
        assert!(
            subscriptions.subscribe(&channels, KEY, 0, sender).is_ok(),
            "a finished subscription still counts against the connection limit"
        );
    }
}
