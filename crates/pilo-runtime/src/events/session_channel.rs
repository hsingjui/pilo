//! Per-session patch channels, sharded so busy sessions never share a lock.
//!
//! Each session has its own version counter, a bounded replay ring and a live
//! broadcast. Readers that fall behind the ring get a snapshot instead.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, AtomicUsize, Ordering},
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
/// Larger patches reach the all-sessions feed as body-less notices, so an
/// unread feed holds at most the desktop event queue's 16 MiB.
const ALL_SESSIONS_MAX_PATCH_BYTES: usize = 16 * 1024 * 1024 / ALL_SESSIONS_CAPACITY;
/// Set in a channel's version once it left the map; it takes no more patches.
const RETIRED: u64 = 1 << 63;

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
    /// A notice without its body: the reader fetches the state with `session.sync`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// The patch's encoded size, measured once when it is published.
    #[serde(skip)]
    bytes: usize,
}

impl SessionPatch {
    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

/// The latest recovery state of every kind published so far.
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
    patches: VecDeque<Arc<SessionPatch>>,
    bytes: usize,
    latest: BTreeMap<PatchKind, Value>,
}

impl Ring {
    fn push(&mut self, patch: Arc<SessionPatch>, state: Option<Value>) {
        let bytes = patch.bytes;
        self.latest
            .insert(patch.kind, state.unwrap_or_else(|| patch.body.clone()));
        if bytes > SESSION_RING_MAX_BYTES {
            // Too large to replay: readers behind it resync from the snapshot.
            self.patches.clear();
            self.bytes = 0;
            return;
        }
        while self.patches.len() >= SESSION_RING_CAPACITY
            || self.bytes.saturating_add(bytes) > SESSION_RING_MAX_BYTES
        {
            let Some(evicted) = self.patches.pop_front() else {
                break;
            };
            self.bytes -= evicted.bytes;
        }
        self.bytes += bytes;
        self.patches.push_back(patch);
    }
}

pub struct SessionChannel {
    session_key: String,
    /// The version the channel started at; above every version an earlier
    /// channel for the same key used, so old cursors resync from a snapshot.
    base: u64,
    version: AtomicU64,
    ring: Mutex<Ring>,
    live: broadcast::Sender<Arc<SessionPatch>>,
    all: broadcast::Sender<Arc<SessionPatch>>,
    /// Readers holding a lease; counted under the channel map's lock.
    leases: AtomicUsize,
    closed: watch::Sender<bool>,
}

impl SessionChannel {
    fn new(session_key: String, base: u64, all: broadcast::Sender<Arc<SessionPatch>>) -> Self {
        Self {
            session_key,
            base,
            version: AtomicU64::new(base),
            ring: Mutex::default(),
            live: broadcast::channel(SESSION_LIVE_CAPACITY).0,
            all,
            leases: AtomicUsize::new(0),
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

    pub(crate) fn latest_body(&self, kind: PatchKind) -> Option<Value> {
        self.lock_ring().latest.get(&kind).cloned()
    }

    pub fn version(&self) -> u64 {
        self.version.load(Ordering::Acquire) & !RETIRED
    }

    /// Records `body` as the session's latest `kind` state and returns its version.
    pub fn publish(&self, kind: PatchKind, body: Value) -> Arc<SessionPatch> {
        let mut ring = self.lock_ring();
        let version = (self.version.fetch_add(1, Ordering::AcqRel) & !RETIRED) + 1;
        self.publish_locked(&mut ring, version, kind, body, None)
    }

    /// Publishes unless the channel was retired; the check and the version
    /// step are one atomic update, so a retired channel never takes a patch.
    fn try_publish(
        &self,
        kind: PatchKind,
        body: Value,
        state: Option<Value>,
    ) -> Option<Arc<SessionPatch>> {
        let mut ring = self.lock_ring();
        let previous = self
            .version
            .try_update(Ordering::AcqRel, Ordering::Acquire, |version| {
                (version & RETIRED == 0).then_some(version + 1)
            })
            .ok()?;
        Some(self.publish_locked(&mut ring, previous + 1, kind, body, state))
    }

    // Versions are assigned under the ring lock so the ring stays ordered.
    fn publish_locked(
        &self,
        ring: &mut Ring,
        version: u64,
        kind: PatchKind,
        body: Value,
        state: Option<Value>,
    ) -> Arc<SessionPatch> {
        let patch = SessionPatch {
            session_key: self.session_key.clone(),
            version,
            kind,
            body,
            truncated: false,
            bytes: 0,
        };
        let patch = measured(patch);
        ring.push(Arc::clone(&patch), state);
        let _ = self.live.send(Arc::clone(&patch));
        let feed = if patch.bytes <= ALL_SESSIONS_MAX_PATCH_BYTES {
            Arc::clone(&patch)
        } else {
            measured(SessionPatch {
                session_key: patch.session_key.clone(),
                version,
                kind,
                body: Value::Null,
                truncated: true,
                bytes: 0,
            })
        };
        let _ = self.all.send(feed);
        patch
    }

    /// Patches after `since` when the ring still holds them all, else a snapshot.
    pub fn sync(&self, since: u64) -> SyncResult {
        let ring = self.lock_ring();
        let version = self.version();
        let replayable = since <= version
            && since >= self.base
            && (since == version
                || ring
                    .patches
                    .front()
                    .is_some_and(|first| first.version <= since + 1));
        if replayable {
            return SyncResult::Patches(
                ring.patches
                    .iter()
                    .filter(|patch| patch.version > since)
                    .map(Arc::clone)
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
    /// The highest version a dropped channel reached; new channels start above it.
    floor: Arc<AtomicU64>,
}

impl Default for SessionChannels {
    fn default() -> Self {
        Self {
            map: Arc::default(),
            all: broadcast::channel(ALL_SESSIONS_CAPACITY).0,
            floor: Arc::default(),
        }
    }
}

/// A reader's hold on a session channel; the last lease to go drops a channel
/// nothing was published on.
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

    fn get_or_create(
        &self,
        map: &mut HashMap<String, Arc<SessionChannel>>,
        session_key: &str,
    ) -> Arc<SessionChannel> {
        Arc::clone(map.entry(session_key.to_owned()).or_insert_with(|| {
            Arc::new(SessionChannel::new(
                session_key.to_owned(),
                self.floor.load(Ordering::Acquire),
                self.all.clone(),
            ))
        }))
    }

    pub fn channel(&self, session_key: &str) -> Arc<SessionChannel> {
        let mut map = self.lock();
        self.get_or_create(&mut map, session_key)
    }

    /// The channel for `session_key`, held until the lease drops.
    pub fn lease(&self, session_key: &str) -> ChannelLease {
        let mut map = self.lock();
        let channel = self.get_or_create(&mut map, session_key);
        channel.leases.fetch_add(1, Ordering::AcqRel);
        ChannelLease {
            channels: self.clone(),
            channel,
        }
    }

    /// Publishes on the session's current channel, even if an idle one is being dropped.
    pub fn publish(&self, session_key: &str, kind: PatchKind, body: Value) -> Arc<SessionPatch> {
        self.publish_latest(session_key, kind, body, None)
    }

    pub(crate) fn publish_with_state(
        &self,
        session_key: &str,
        kind: PatchKind,
        body: Value,
        state: Value,
    ) -> Arc<SessionPatch> {
        self.publish_latest(session_key, kind, body, Some(state))
    }

    fn publish_latest(
        &self,
        session_key: &str,
        kind: PatchKind,
        body: Value,
        state: Option<Value>,
    ) -> Arc<SessionPatch> {
        loop {
            if let Some(patch) =
                self.channel(session_key)
                    .try_publish(kind, body.clone(), state.clone())
            {
                return patch;
            }
        }
    }

    /// Every session's patches, for a reader that follows all sessions (the desktop app).
    pub fn subscribe_all(&self) -> broadcast::Receiver<Arc<SessionPatch>> {
        self.all.subscribe()
    }

    pub fn get(&self, session_key: &str) -> Option<Arc<SessionChannel>> {
        self.lock().get(session_key).cloned()
    }

    /// Drops every channel whose key `matches` and wakes its readers. The
    /// version floor rises before the map lock is released, so a channel
    /// recreated for the key never reuses a version.
    pub fn remove_matching(&self, mut matches: impl FnMut(&str) -> bool) {
        let mut removed = Vec::new();
        self.lock().retain(|key, channel| {
            if !matches(key) {
                return true;
            }
            let last = channel.version.fetch_or(RETIRED, Ordering::AcqRel) & !RETIRED;
            self.floor.fetch_max(last, Ordering::AcqRel);
            removed.push(Arc::clone(channel));
            false
        });
        for channel in removed {
            channel.closed.send_replace(true);
        }
    }

    fn release(&self, channel: &Arc<SessionChannel>) {
        let mut map = self.lock();
        if channel.leases.fetch_sub(1, Ordering::AcqRel) != 1 {
            return;
        }
        if !map
            .get(&channel.session_key)
            .is_some_and(|held| Arc::ptr_eq(held, channel))
        {
            return;
        }
        // Retires the channel only if nothing was published on it.
        if channel
            .version
            .compare_exchange(
                channel.base,
                channel.base | RETIRED,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok()
        {
            map.remove(&channel.session_key);
        }
    }
}

/// Records the patch's encoded size, measured once as it is published.
fn measured(mut patch: SessionPatch) -> Arc<SessionPatch> {
    let mut size = PayloadSize::default();
    patch.bytes = serde_json::to_writer(&mut size, &patch).map_or(usize::MAX, |()| size.0);
    Arc::new(patch)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_channel_recreated_during_deletion_never_reuses_versions() {
        let channels = SessionChannels::default();
        let old = channels.channel("s");
        let old_version = old.publish(PatchKind::Queue, json!("old")).version;
        let ring = old.lock_ring();
        let new = std::thread::scope(|scope| {
            scope.spawn(|| channels.remove_matching(|key| key == "s"));
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while channels.get("s").is_some() && std::time::Instant::now() < deadline {
                std::thread::yield_now();
            }
            let recreated = channels
                .get("s")
                .is_none()
                .then(|| channels.publish("s", PatchKind::Queue, json!("new")));
            drop(ring);
            recreated
        })
        .expect("deletion should unlink the channel");
        assert!(new.version > old_version, "reused version {}", new.version);
    }

    #[test]
    fn an_unread_desktop_feed_stays_within_its_serialized_budget() {
        let channels = SessionChannels::default();
        let mut desktop = channels.subscribe_all();
        for _ in 0..5 {
            channels.publish(
                "s",
                PatchKind::Queue,
                json!({"entries": ["x".repeat(4 * 1024 * 1024)]}),
            );
        }
        let mut retained = 0;
        let mut count = 0;
        while let Ok(patch) = desktop.try_recv() {
            count += 1;
            retained += serde_json::to_vec(&patch).unwrap().len();
        }
        assert_eq!(count, 5);
        assert!(
            retained <= 16 * 1024 * 1024,
            "serialized unread bytes: {retained}"
        );
    }

    #[test]
    fn a_plain_reader_does_not_keep_an_idle_channel() {
        let channels = SessionChannels::default();
        let lease = channels.lease("s");
        // A no-wait session.sync or chat.queue.get briefly holds the channel too.
        let reader = channels.get("s").unwrap();
        drop(lease);
        drop(reader);
        assert!(
            channels.get("s").is_none(),
            "the last reader leaked an idle channel"
        );
    }

    #[test]
    fn a_patch_racing_a_release_lands_on_the_live_channel() {
        let channels = SessionChannels::default();
        let lease = channels.lease("s");
        let stale = channels.get("s").unwrap();
        drop(lease);
        // `stale` was dropped from the map; publishing must not lose the patch to it.
        assert!(
            stale
                .try_publish(PatchKind::Queue, json!(1), None)
                .is_none()
        );
        let patch = channels.publish("s", PatchKind::Queue, json!(1));
        assert_eq!(channels.get("s").unwrap().version(), patch.version);
    }

    #[test]
    fn a_recreated_channel_sends_old_cursors_a_snapshot() {
        let channels = SessionChannels::default();
        for _ in 0..2 {
            channels.publish("s", PatchKind::Queue, json!(1));
        }
        channels.remove_matching(|key| key == "s");
        let patch = channels.publish("s", PatchKind::Queue, json!(2));
        assert_eq!(patch.version, 3);
        assert!(matches!(
            channels.channel("s").sync(1),
            SyncResult::Snapshot(_)
        ));
    }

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
            truncated: false,
            bytes: 0,
        };
        assert_eq!(
            serde_json::to_value(patch).unwrap(),
            json!({"sessionKey": "s", "version": 4, "kind": "run_config", "body": {}})
        );
    }
}
