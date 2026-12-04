//! Per-session patch channels, sharded so busy sessions never share a lock.
//!
//! Each session has its own version counter, a bounded replay ring and a live
//! broadcast. Readers that fall behind the ring get a snapshot instead.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use serde::Serialize;
use serde_json::Value;
use tokio::sync::{broadcast, watch};

use super::{
    PayloadSize, WEB_EVENT_CHANNEL_CAPACITY, WEB_EVENT_REPLAY_CAPACITY, WEB_EVENT_REPLAY_MAX_BYTES,
};

const SESSION_RING_CAPACITY: usize = WEB_EVENT_REPLAY_CAPACITY / 8;
const SESSION_RING_MAX_BYTES: usize = WEB_EVENT_REPLAY_MAX_BYTES / 4;
const SESSION_LIVE_CAPACITY: usize = WEB_EVENT_CHANNEL_CAPACITY / 8;
const ALL_SESSIONS_CAPACITY: usize = WEB_EVENT_CHANNEL_CAPACITY / 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PatchKind {
    Queue,
    Binding,
    RunConfig,
    Transcript,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPatch {
    pub session_key: String,
    pub version: u64,
    pub kind: PatchKind,
    pub body: Value,
}

/// The latest body of every kind published so far; each kind carries full state.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub session_key: String,
    pub version: u64,
    pub state: BTreeMap<PatchKind, Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SyncResult {
    Patches(Vec<Arc<SessionPatch>>),
    Snapshot(SessionSnapshot),
}

#[derive(Default)]
struct Ring {
    patches: VecDeque<(Arc<SessionPatch>, usize)>,
    bytes: usize,
    latest: BTreeMap<PatchKind, Value>,
}

impl Ring {
    fn push(&mut self, patch: Arc<SessionPatch>) {
        let mut size = PayloadSize::default();
        let bytes =
            serde_json::to_writer(&mut size, patch.as_ref()).map_or(usize::MAX, |()| size.0);
        self.latest.insert(patch.kind, patch.body.clone());
        if bytes > SESSION_RING_MAX_BYTES {
            // Too large to replay: readers behind it resync from the snapshot.
            self.patches.clear();
            self.bytes = 0;
            return;
        }
        while self.patches.len() >= SESSION_RING_CAPACITY
            || self.bytes.saturating_add(bytes) > SESSION_RING_MAX_BYTES
        {
            let Some((_, evicted)) = self.patches.pop_front() else {
                break;
            };
            self.bytes -= evicted;
        }
        self.bytes += bytes;
        self.patches.push_back((patch, bytes));
    }
}

pub struct SessionChannel {
    session_key: String,
    version: AtomicU64,
    ring: Mutex<Ring>,
    live: broadcast::Sender<Arc<SessionPatch>>,
    all: broadcast::Sender<Arc<SessionPatch>>,
    closed: watch::Sender<bool>,
}

impl SessionChannel {
    fn new(session_key: String, all: broadcast::Sender<Arc<SessionPatch>>) -> Self {
        Self {
            session_key,
            version: AtomicU64::new(0),
            ring: Mutex::default(),
            live: broadcast::channel(SESSION_LIVE_CAPACITY).0,
            all,
            closed: watch::Sender::new(false),
        }
    }

    /// Resolves once the session was deleted and this channel dropped.
    pub async fn closed(&self) {
        let mut closed = self.closed.subscribe();
        let _ = closed.wait_for(|closed| *closed).await;
    }

    /// The latest state of every kind and the version it was published at, read together.
    pub fn snapshot(&self) -> SessionSnapshot {
        let ring = self.lock_ring();
        SessionSnapshot {
            session_key: self.session_key.clone(),
            version: self.version(),
            state: ring.latest.clone(),
        }
    }

    fn lock_ring(&self) -> std::sync::MutexGuard<'_, Ring> {
        self.ring
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn version(&self) -> u64 {
        self.version.load(Ordering::Acquire)
    }

    /// Records `body` as the session's latest `kind` state and returns its version.
    pub fn publish(&self, kind: PatchKind, body: Value) -> Arc<SessionPatch> {
        let mut ring = self.lock_ring();
        // Versions are assigned under the ring lock so the ring stays ordered.
        let version = self.version.fetch_add(1, Ordering::AcqRel) + 1;
        let patch = Arc::new(SessionPatch {
            session_key: self.session_key.clone(),
            version,
            kind,
            body,
        });
        ring.push(Arc::clone(&patch));
        let _ = self.live.send(Arc::clone(&patch));
        let _ = self.all.send(Arc::clone(&patch));
        patch
    }

    /// Patches after `since` when the ring still holds them all, else a snapshot.
    pub fn sync(&self, since: u64) -> SyncResult {
        let ring = self.lock_ring();
        let version = self.version();
        let replayable = since <= version
            && (since == version
                || ring
                    .patches
                    .front()
                    .is_some_and(|(first, _)| first.version <= since + 1));
        if replayable {
            return SyncResult::Patches(
                ring.patches
                    .iter()
                    .filter(|(patch, _)| patch.version > since)
                    .map(|(patch, _)| Arc::clone(patch))
                    .collect(),
            );
        }
        SyncResult::Snapshot(SessionSnapshot {
            session_key: self.session_key.clone(),
            version,
            state: ring.latest.clone(),
        })
    }

    /// A live receiver plus everything after `since`, with no patch lost in between.
    pub fn subscribe(&self, since: u64) -> (SyncResult, broadcast::Receiver<Arc<SessionPatch>>) {
        let ring = self.lock_ring();
        let receiver = self.live.subscribe();
        drop(ring);
        // Patches published after `subscribe` may also be in the sync result;
        // readers drop anything at or below the version they already applied.
        (self.sync(since), receiver)
    }
}

/// All session channels; the map lock is held only to create or drop a channel.
#[derive(Clone)]
pub struct SessionChannels {
    map: Arc<Mutex<HashMap<String, Arc<SessionChannel>>>>,
    all: broadcast::Sender<Arc<SessionPatch>>,
}

impl Default for SessionChannels {
    fn default() -> Self {
        Self {
            map: Arc::default(),
            all: broadcast::channel(ALL_SESSIONS_CAPACITY).0,
        }
    }
}

/// A reader's hold on a session channel; dropping it releases an idle channel.
pub struct ChannelLease {
    channels: SessionChannels,
    channel: Arc<SessionChannel>,
}

impl std::ops::Deref for ChannelLease {
    type Target = SessionChannel;

    fn deref(&self) -> &SessionChannel {
        &self.channel
    }
}

impl Drop for ChannelLease {
    fn drop(&mut self) {
        self.channels.release(&self.channel);
    }
}

impl SessionChannels {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<SessionChannel>>> {
        self.map
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn channel(&self, session_key: &str) -> Arc<SessionChannel> {
        Arc::clone(
            self.lock()
                .entry(session_key.to_owned())
                .or_insert_with(|| {
                    Arc::new(SessionChannel::new(
                        session_key.to_owned(),
                        self.all.clone(),
                    ))
                }),
        )
    }

    /// The channel for `session_key`, dropped again with the lease if nothing is published.
    pub fn lease(&self, session_key: &str) -> ChannelLease {
        ChannelLease {
            channels: self.clone(),
            channel: self.channel(session_key),
        }
    }

    /// Every session's patches, for a reader that follows all sessions (the desktop app).
    pub fn subscribe_all(&self) -> broadcast::Receiver<Arc<SessionPatch>> {
        self.all.subscribe()
    }

    pub fn get(&self, session_key: &str) -> Option<Arc<SessionChannel>> {
        self.lock().get(session_key).cloned()
    }

    /// Drops every channel whose key `drop` matches and wakes its readers.
    pub fn remove_matching(&self, mut drop: impl FnMut(&str) -> bool) {
        let mut removed = Vec::new();
        self.lock().retain(|key, channel| {
            let keep = !drop(key);
            if !keep {
                removed.push(Arc::clone(channel));
            }
            keep
        });
        for channel in removed {
            channel.closed.send_replace(true);
        }
    }

    fn release(&self, channel: &Arc<SessionChannel>) {
        let mut map = self.lock();
        // The map and the releasing lease hold the only references to an idle channel.
        if map
            .get(&channel.session_key)
            .is_some_and(|held| Arc::ptr_eq(held, channel))
            && Arc::strong_count(channel) == 2
            && channel.version() == 0
        {
            map.remove(&channel.session_key);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn versions(result: SyncResult) -> Vec<u64> {
        match result {
            SyncResult::Patches(patches) => patches.iter().map(|patch| patch.version).collect(),
            SyncResult::Snapshot(snapshot) => panic!("unexpected snapshot at {}", snapshot.version),
        }
    }

    #[test]
    fn versions_are_per_session() {
        let channels = SessionChannels::default();
        let a = channels.channel("a");
        let b = channels.channel("b");
        assert_eq!(a.publish(PatchKind::Queue, json!(1)).version, 1);
        assert_eq!(a.publish(PatchKind::Queue, json!(2)).version, 2);
        assert_eq!(b.publish(PatchKind::Queue, json!(3)).version, 1);
        assert!(Arc::ptr_eq(&a, &channels.channel("a")));
    }

    #[test]
    fn sync_replays_patches_after_since() {
        let channel = SessionChannels::default().channel("s");
        for value in 0..3 {
            channel.publish(PatchKind::Queue, json!(value));
        }
        assert_eq!(versions(channel.sync(0)), [1, 2, 3]);
        assert_eq!(versions(channel.sync(2)), [3]);
        assert_eq!(versions(channel.sync(3)), Vec::<u64>::new());
    }

    #[test]
    fn sync_falls_back_to_latest_state_snapshot() {
        let channel = SessionChannels::default().channel("s");
        for value in 0..=SESSION_RING_CAPACITY {
            channel.publish(PatchKind::Queue, json!(value));
        }
        channel.publish(PatchKind::RunConfig, json!("model"));
        let SyncResult::Snapshot(snapshot) = channel.sync(0) else {
            panic!("an evicted cursor must get a snapshot");
        };
        assert_eq!(snapshot.version, SESSION_RING_CAPACITY as u64 + 2);
        assert_eq!(
            snapshot.state[&PatchKind::Queue],
            json!(SESSION_RING_CAPACITY)
        );
        assert_eq!(snapshot.state[&PatchKind::RunConfig], json!("model"));
        // A cursor from another Host process is ahead of this one.
        assert!(matches!(channel.sync(10_000), SyncResult::Snapshot(_)));
    }

    #[test]
    fn oversized_patch_forces_snapshot() {
        let channel = SessionChannels::default().channel("s");
        channel.publish(PatchKind::Queue, json!(1));
        channel.publish(PatchKind::Queue, json!("x".repeat(SESSION_RING_MAX_BYTES)));
        assert!(matches!(channel.sync(1), SyncResult::Snapshot(_)));
        channel.publish(PatchKind::Queue, json!(3));
        assert_eq!(versions(channel.sync(2)), [3]);
    }

    #[tokio::test]
    async fn subscribe_delivers_live_patches() {
        let channel = SessionChannels::default().channel("s");
        channel.publish(PatchKind::Queue, json!(1));
        let (initial, mut live) = channel.subscribe(0);
        assert_eq!(versions(initial), [1]);
        channel.publish(PatchKind::Queue, json!(2));
        assert_eq!(live.recv().await.unwrap().version, 2);
    }

    #[test]
    fn patch_has_wire_shape() {
        let patch = SessionPatch {
            session_key: "s".to_owned(),
            version: 4,
            kind: PatchKind::RunConfig,
            body: json!({}),
        };
        assert_eq!(
            serde_json::to_value(patch).unwrap(),
            json!({"sessionKey": "s", "version": 4, "kind": "run_config", "body": {}})
        );
    }
}
