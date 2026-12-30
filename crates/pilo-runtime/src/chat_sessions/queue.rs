//! Host-owned steer / follow-up queue for each chat session.
//!
//! Clients edit the queue through Host APIs; the Host sends entries to Pi and
//! reconciles them with Pi's `queue_update`, which reports message text only.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, Mutex as StdMutex, OnceLock, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::PiCommandError;
use crate::{
    events::{PatchKind, RuntimeEventBus},
    storage::{self, Database, QueueEntryRow},
};

pub(crate) const DELETED_SESSION: &str = "the session was deleted";
const QUEUE_UNAVAILABLE: &str =
    "the session queue is unavailable; restart the session to try again";
pub(crate) const HOST_STOPPED: &str = "the Host is shutting down";

/// Recent client request ids remembered per session for idempotent retries.
const RECENT_REQUESTS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum QueueKind {
    Steer,
    FollowUp,
}

impl QueueKind {
    pub(crate) fn command(self) -> &'static str {
        match self {
            Self::Steer => "steer",
            Self::FollowUp => "follow_up",
        }
    }

    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "steer" => Some(Self::Steer),
            "follow_up" => Some(Self::FollowUp),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum QueueEntryState {
    /// Kept by the Host but not sent to Pi (for example restored after a restart).
    Pending,
    SentToPi,
    /// Sent, but Pi never confirmed it; the user may send it again.
    Unconfirmed,
    ObservedByPi,
    Failed {
        error: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueueEntry {
    pub(crate) id: String,
    pub(crate) kind: QueueKind,
    /// The composer submission: `{text, images, message?}`.
    pub(crate) submission: Value,
    /// Device that queued the entry; empty for input Pi queued from elsewhere.
    pub(crate) owner: String,
    pub(crate) state: QueueEntryState,
    pub(crate) created_at_ms: u64,
}

impl QueueEntry {
    /// The text Pi receives and echoes in `queue_update`.
    pub(crate) fn message(&self) -> &str {
        submission_message(&self.submission)
    }

    pub(crate) fn in_pi(&self) -> bool {
        matches!(
            self.state,
            QueueEntryState::SentToPi
                | QueueEntryState::Unconfirmed
                | QueueEntryState::ObservedByPi
        )
    }

    /// The Pi RPC command that queues this entry.
    pub(crate) fn command(&self) -> Value {
        let mut command = json!({
            "type": self.kind.command(),
            "message": self.message(),
            "piloStartIfIdle": self.kind == QueueKind::FollowUp,
        });
        if let Some(text) = self.submission["text"].as_str()
            && text != self.message()
        {
            command["piloTitlePrompt"] = json!(text);
        }
        if let Some(images) = self.submission["images"]
            .as_array()
            .filter(|images| !images.is_empty())
        {
            command["images"] = Value::Array(
                images
                    .iter()
                    .map(|image| {
                        json!({
                            "type": "image",
                            "data": image["data"],
                            "mimeType": image["mimeType"],
                        })
                    })
                    .collect(),
            );
        }
        command
    }
}

pub(crate) fn submission_message(submission: &Value) -> &str {
    submission["message"]
        .as_str()
        .or_else(|| submission["text"].as_str())
        .unwrap_or_default()
}

/// One session's queue. Steering entries come first, as Pi delivers them first.
#[derive(Default)]
pub(crate) struct SessionQueue {
    entries: Vec<QueueEntry>,
    requests: VecDeque<(String, String)>,
    foreign_sequence: u64,
    /// While the Host clears and replays Pi's queue, Pi's reports describe a
    /// queue in transition; only the latest is applied once the replay ends.
    rebuilding: Option<Option<(Vec<String>, Vec<String>)>>,
}

impl SessionQueue {
    pub(crate) fn restored(entries: Vec<QueueEntry>) -> Self {
        Self {
            entries: entries
                .into_iter()
                .filter(|entry| !entry.owner.is_empty())
                .map(|entry| QueueEntry {
                    // A new Pi process starts empty; the user decides whether to resend.
                    state: QueueEntryState::Pending,
                    ..entry
                })
                .collect(),
            ..Self::default()
        }
    }

    pub(crate) fn entries(&self) -> &[QueueEntry] {
        &self.entries
    }

    pub(crate) fn entry(&self, id: &str) -> Option<&QueueEntry> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    pub(crate) fn entry_mut(&mut self, id: &str) -> Option<&mut QueueEntry> {
        self.entries.iter_mut().find(|entry| entry.id == id)
    }

    /// The entry an earlier request with the same id created, if it is remembered.
    pub(crate) fn request(&self, client_request_id: &str) -> Option<&str> {
        self.requests
            .iter()
            .find(|(request, _)| request == client_request_id)
            .map(|(_, entry)| entry.as_str())
    }

    pub(crate) fn push(&mut self, entry: QueueEntry, client_request_id: String) {
        if self.requests.len() >= RECENT_REQUESTS {
            self.requests.pop_front();
        }
        self.requests
            .push_back((client_request_id, entry.id.clone()));
        let position = self.insertion_position(entry.kind);
        self.entries.insert(position, entry);
    }

    fn insertion_position(&self, kind: QueueKind) -> usize {
        match kind {
            QueueKind::Steer => self
                .entries
                .iter()
                .position(|queued| queued.kind == QueueKind::FollowUp)
                .unwrap_or(self.entries.len()),
            QueueKind::FollowUp => self.entries.len(),
        }
    }

    pub(crate) fn remove(&mut self, id: &str) -> Option<QueueEntry> {
        let index = self.entries.iter().position(|entry| entry.id == id)?;
        Some(self.entries.remove(index))
    }

    /// Removes this Host's entries; another Pi client's entries stay with Pi.
    pub(crate) fn clear(&mut self) -> Vec<QueueEntry> {
        let (owned, foreign) = std::mem::take(&mut self.entries)
            .into_iter()
            .partition(|entry| !entry.owner.is_empty());
        self.entries = foreign;
        owned
    }

    /// Entries Pi currently holds or is about to receive.
    pub(crate) fn in_pi(&self) -> impl Iterator<Item = &QueueEntry> {
        self.entries.iter().filter(|entry| entry.in_pi())
    }

    /// Pi's queue is gone with its process; owned entries wait for the user.
    pub(crate) fn pi_stopped(&mut self) -> bool {
        let previous = self.entries.len();
        self.entries.retain(|entry| !entry.owner.is_empty());
        let mut changed = self.entries.len() != previous;
        for entry in &mut self.entries {
            if entry.in_pi() {
                entry.state = QueueEntryState::Pending;
                changed = true;
            }
        }
        changed
    }

    /// Holds Pi's queue reports until `finish_rebuild`.
    pub(crate) fn begin_rebuild(&mut self) {
        self.rebuilding = Some(None);
    }

    /// Marks entries Pi no longer has as waiting for the user to send them again.
    pub(crate) fn unsend(&mut self, ids: &[String]) -> bool {
        let mut changed = false;
        for entry in &mut self.entries {
            if ids.contains(&entry.id) && entry.in_pi() {
                entry.state = QueueEntryState::Pending;
                changed = true;
            }
        }
        changed
    }

    /// The commands that resend this Host's entries after its owned queue was cleared.
    pub(crate) fn replay(&mut self) -> Vec<(String, Value)> {
        self.entries
            .iter_mut()
            // An unconfirmed entry may have reached Pi; only the user sends it again.
            .filter(|entry| {
                entry.in_pi()
                    && !entry.owner.is_empty()
                    && entry.state != QueueEntryState::Unconfirmed
            })
            .map(|entry| {
                entry.state = QueueEntryState::SentToPi;
                (entry.id.clone(), entry.command())
            })
            .collect()
    }

    /// Removes the entries behind the texts a Stop cleared from Pi, in Pi's order.
    pub(crate) fn take_cleared(
        &mut self,
        held: Vec<QueueEntry>,
        steering: &[String],
        follow_up: &[String],
    ) -> Vec<QueueEntry> {
        let mut cleared = SessionQueue {
            entries: held,
            foreign_sequence: self.foreign_sequence,
            ..Self::default()
        };
        cleared.reconcile(steering, follow_up);
        self.foreign_sequence = cleared.foreign_sequence;
        let taken: Vec<_> = cleared
            .entries
            .into_iter()
            .filter(|entry| entry.state == QueueEntryState::ObservedByPi)
            .collect();
        self.entries
            .retain(|entry| !taken.iter().any(|taken| taken.id == entry.id));
        taken
    }

    pub(crate) fn finish_rebuild(&mut self) -> bool {
        match self.rebuilding.take().flatten() {
            Some((steering, follow_up)) => self.reconcile(&steering, &follow_up),
            None => false,
        }
    }

    /// Applies a Pi `queue_update`, or holds it while the queue is rebuilt.
    pub(crate) fn observe_pi(&mut self, steering: &[String], follow_up: &[String]) -> bool {
        if let Some(held) = &mut self.rebuilding {
            *held = Some((steering.to_vec(), follow_up.to_vec()));
            return false;
        }
        self.reconcile(steering, follow_up)
    }

    /// Applies Pi's text-only queue. Pi takes items in FIFO order, so texts
    /// are matched from the tail. Entries Pi no longer reports were consumed;
    /// texts with no entry were queued by another Pi client and are kept so
    /// edits that clear and replay the queue preserve them.
    pub(crate) fn reconcile(&mut self, steering: &[String], follow_up: &[String]) -> bool {
        let previous = std::mem::take(&mut self.entries);
        let mut candidates: Vec<Option<QueueEntry>> = Vec::with_capacity(previous.len());
        let mut waiting = Vec::new();
        for entry in previous.iter().cloned() {
            match entry.state {
                QueueEntryState::SentToPi
                | QueueEntryState::Unconfirmed
                | QueueEntryState::ObservedByPi => candidates.push(Some(entry)),
                QueueEntryState::Pending | QueueEntryState::Failed { .. } => waiting.push(entry),
            }
        }
        for (kind, texts) in [
            (QueueKind::Steer, steering),
            (QueueKind::FollowUp, follow_up),
        ] {
            let mut matched = Vec::with_capacity(texts.len());
            for text in texts.iter().rev() {
                let found = candidates.iter_mut().rev().find(|candidate| {
                    candidate
                        .as_ref()
                        .is_some_and(|entry| entry.kind == kind && entry.message() == text)
                });
                let mut entry = match found.and_then(Option::take) {
                    Some(entry) => entry,
                    None => self.foreign(kind, text),
                };
                entry.state = QueueEntryState::ObservedByPi;
                matched.push(entry);
            }
            matched.reverse();
            self.entries.extend(matched);
            // Sent entries Pi has not reported yet stay behind the observed ones.
            self.entries.extend(
                candidates
                    .iter_mut()
                    .filter(|candidate| {
                        candidate.as_ref().is_some_and(|entry| {
                            entry.kind == kind
                                && matches!(
                                    entry.state,
                                    QueueEntryState::SentToPi | QueueEntryState::Unconfirmed
                                )
                        })
                    })
                    .filter_map(Option::take),
            );
            self.entries
                .extend(waiting.iter().filter(|entry| entry.kind == kind).cloned());
        }
        self.entries != previous
    }

    fn foreign(&mut self, kind: QueueKind, text: &str) -> QueueEntry {
        self.foreign_sequence += 1;
        QueueEntry {
            id: format!("pi-{}", self.foreign_sequence),
            kind,
            submission: json!({"text": text, "images": []}),
            owner: String::new(),
            state: QueueEntryState::ObservedByPi,
            created_at_ms: crate::storage::now_ms(),
        }
    }
}

/// A key's deletion state read before a session starts under it: the stored
/// tombstone and the in-memory deletion marker.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Seal {
    tombstone: Option<i64>,
    marker: Option<u64>,
}

#[derive(Clone, Copy)]
struct Deletion {
    generation: u64,
    read_failed: bool,
}

/// One session's queue for the life of one session instance. Deleting the
/// session or stopping the Host closes it: work started for it, detached or
/// waiting for the database, can no longer change it or its stored rows.
pub(crate) struct SessionInstance {
    id: u64,
    key: String,
    queue: StdMutex<InstanceQueue>,
    stored: Arc<StdMutex<Stored>>,
}

#[derive(Default)]
struct InstanceQueue {
    queue: SessionQueue,
    closed: bool,
}

/// What this instance last stored; `closed` once its rows were deleted.
#[derive(Default)]
struct Stored {
    written: u64,
    closed: bool,
    /// The stored tombstone this instance was revived after and may lift.
    lifts: Option<i64>,
}

impl SessionInstance {
    fn new(id: u64, key: String, queue: SessionQueue, lifts: Option<i64>) -> Arc<Self> {
        Arc::new(Self {
            id,
            key,
            queue: StdMutex::new(InstanceQueue {
                queue,
                closed: false,
            }),
            stored: Arc::new(StdMutex::new(Stored {
                lifts,
                ..Stored::default()
            })),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, InstanceQueue> {
        self.queue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn read<T>(&self, read: impl FnOnce(&SessionQueue) -> T) -> T {
        read(&self.lock().queue)
    }

    pub(crate) fn key(&self) -> &str {
        &self.key
    }

    fn close(&self) {
        self.lock().closed = true;
    }
}

/// The Host's queues for every session, published as `Queue` patches and
/// persisted so a Host restart keeps them.
#[derive(Default)]
pub(crate) struct ChatQueues {
    instances: StdMutex<HashMap<String, Arc<SessionInstance>>>,
    gates: StdMutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
    store: OnceLock<(Database, RuntimeEventBus)>,
    prompts: StdMutex<VecDeque<(String, Arc<PromptOutcome>)>>,
    /// `(project id, session name)` of deleted sessions; no instance is made
    /// for them until a session with that key starts. Locked after `instances`.
    /// Deleted keys, each marked with the deletion that sealed it.
    deleted: StdMutex<HashMap<(String, String), Deletion>>,
    deletions: AtomicU64,
    /// Revived keys, with the stored tombstone their next instance may lift.
    revived: StdMutex<HashMap<String, i64>>,
    shut_down: AtomicBool,
    next_instance: AtomicU64,
}

/// A published queue waiting to be stored.
struct QueueWrite {
    instance: Arc<SessionInstance>,
    version: u64,
    rows: Vec<QueueEntryRow>,
}

/// The confirmed result of one client prompt request.
pub(crate) type PromptOutcome = tokio::sync::OnceCell<Result<Value, PiCommandError>>;

/// Recent prompt requests remembered for idempotent retries.
const RECENT_PROMPTS: usize = 256;

impl ChatQueues {
    /// Loads persisted queues; restored entries are not resent automatically.
    pub(crate) fn initialize(&self, database: Database, events: RuntimeEventBus) {
        let rows = database
            .read_blocking(storage::list_session_queues)
            .unwrap_or_else(|error| {
                log::warn!(target: "chat-queue", "failed to restore session queues: {error}");
                Vec::new()
            });
        let sealed = database
            .read_blocking(storage::list_session_queue_tombstones)
            .unwrap_or_else(|error| {
                log::warn!(target: "chat-queue", "failed to restore queue tombstones: {error}");
                Vec::new()
            });
        self.deleted
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend(sealed.into_iter().filter_map(|(project, key)| {
                let [_, name] = serde_json::from_str::<[String; 2]>(&key).ok()?;
                Some(((project, name), self.next_deletion()))
            }));
        // Only the newest instance of a key is live; older rows are leftovers.
        let mut restored: HashMap<String, (u64, Vec<QueueEntry>)> = HashMap::new();
        for (_, session_key, instance_id, row) in rows {
            self.next_instance.fetch_max(instance_id, Ordering::AcqRel);
            let held = restored
                .entry(session_key)
                .or_insert((instance_id, Vec::new()));
            if instance_id > held.0 {
                *held = (instance_id, Vec::new());
            }
            if instance_id == held.0
                && let Some(entry) = entry_from_row(row)
            {
                held.1.push(entry);
            }
        }
        let instances: Vec<_> = restored
            .into_iter()
            .map(|(key, (id, entries))| {
                SessionInstance::new(id, key, SessionQueue::restored(entries), None)
            })
            .collect();
        self.lock().extend(
            instances
                .iter()
                .map(|instance| (instance.key.clone(), Arc::clone(instance))),
        );
        let _ = self.store.set((database, events));
        for instance in instances {
            let _ = self.apply_to(&instance, |_| (true, ()));
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<SessionInstance>>> {
        self.instances
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Orders one session's Host queue operations and user sends to Pi.
    pub(crate) fn gate(&self, session_key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut gates = self
            .gates
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        gates.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = gates.get(session_key).and_then(Weak::upgrade) {
            return gate;
        }
        let gate = Arc::new(tokio::sync::Mutex::new(()));
        gates.insert(session_key.to_owned(), Arc::downgrade(&gate));
        gate
    }

    /// A direct send waits for earlier queue work without delaying Stop while
    /// the direct send itself waits for Pi. Call before taking policy/config locks.
    pub(crate) async fn wait_for_queue(&self, session_key: &str) {
        drop(self.gate(session_key).lock_owned().await);
    }

    /// The live instance of the session's queue; refused for a deleted session
    /// or a stopping Host.
    pub(crate) fn instance(&self, session_key: &str) -> Result<Arc<SessionInstance>, String> {
        let mut instances = self.lock();
        if self.shut_down.load(Ordering::Acquire) {
            return Err(HOST_STOPPED.to_owned());
        }
        if let Some(instance) = instances.get(session_key) {
            return Ok(Arc::clone(instance));
        }
        if let Ok(key) = serde_json::from_str(session_key)
            && let Some(deletion) = self.deletion(&key)
        {
            return Err(if deletion.read_failed {
                QUEUE_UNAVAILABLE.to_owned()
            } else {
                DELETED_SESSION.to_owned()
            });
        }
        let id = self.next_instance.fetch_add(1, Ordering::AcqRel) + 1;
        let lifts = self
            .revived
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_key);
        let instance =
            SessionInstance::new(id, session_key.to_owned(), SessionQueue::default(), lifts);
        instances.insert(session_key.to_owned(), Arc::clone(&instance));
        Ok(instance)
    }

    /// Like `try_update_instance` on the live instance, but a change for a deleted session or a stopping
    /// Host is discarded, as Pi reports for them are.
    pub(crate) fn update<T>(
        &self,
        session_key: &str,
        change: impl FnOnce(&mut SessionQueue) -> (bool, T),
    ) -> T {
        let change = match self.instance(session_key) {
            Ok(instance) => match self.apply_to(&instance, change) {
                Ok(value) => return value,
                Err(change) => change,
            },
            Err(_) => change,
        };
        change(&mut SessionQueue::default()).1
    }

    /// Runs `change` on `instance`; refused once that instance was closed, even
    /// if a newer instance now serves the same key.
    pub(crate) fn try_update_instance<T>(
        &self,
        instance: &Arc<SessionInstance>,
        change: impl FnOnce(&mut SessionQueue) -> (bool, T),
    ) -> Result<T, String> {
        self.apply_to(instance, change).map_err(|_| {
            if self.shut_down.load(Ordering::Acquire) {
                HOST_STOPPED.to_owned()
            } else {
                DELETED_SESSION.to_owned()
            }
        })
    }

    /// Commits an admission before exposing it to readers or sending it to Pi.
    /// The caller holds the session gate across admission and forwarding.
    pub(crate) async fn admit(
        &self,
        instance: &Arc<SessionInstance>,
        entry: QueueEntry,
        client_request_id: String,
    ) -> Result<u64, String> {
        let Some(project_id) = project_of(&instance.key) else {
            // Internal opaque keys have no project; the Host API requires a project-scoped key.
            self.try_update_instance(instance, |queue| {
                queue.push(entry, client_request_id);
                (true, ())
            })?;
            return Ok(self.version(&instance.key));
        };
        let (database, events) = self
            .store
            .get()
            .ok_or_else(|| QUEUE_UNAVAILABLE.to_owned())?;
        let (instance, events) = (Arc::clone(instance), events.clone());
        database
            .write(move |db| {
                let mut held = instance.lock();
                if held.closed {
                    return Err(DELETED_SESSION.to_owned());
                }
                let mut stored = instance
                    .stored
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let mut rows: Vec<_> = held.queue.entries().iter().map(entry_row).collect();
                rows.insert(held.queue.insertion_position(entry.kind), entry_row(&entry));
                if !write_rows(db, &project_id, &instance, &rows, stored.lifts)? {
                    return Err(DELETED_SESSION.to_owned());
                }
                held.queue.push(entry, client_request_id);
                // An older background write must not overwrite this committed entry.
                let version = publish_queue(&events, &instance.key, &held.queue);
                stored.written = version;
                Ok(version)
            })
            .await
    }

    /// Refuses work for an instance that was closed.
    pub(crate) fn ensure_open(&self, instance: &Arc<SessionInstance>) -> Result<(), String> {
        self.try_update_instance(instance, |_| (false, ()))
    }

    /// Applies `change` unless the instance is closed, which hands it back.
    fn apply_to<T, F>(&self, instance: &Arc<SessionInstance>, change: F) -> Result<T, F>
    where
        F: FnOnce(&mut SessionQueue) -> (bool, T),
    {
        let mut held = instance.lock();
        if held.closed {
            return Err(change);
        }
        let (changed, value) = change(&mut held.queue);
        // Publish before the lock is released so readers never see an unpublished queue.
        let written = changed
            .then(|| self.publish_locked(instance, &held.queue))
            .flatten();
        drop(held);
        if let Some(written) = written {
            self.persist(written);
        }
        Ok(value)
    }

    fn next_deletion(&self) -> Deletion {
        Deletion {
            generation: self.deletions.fetch_add(1, Ordering::AcqRel) + 1,
            read_failed: false,
        }
    }

    fn deletion(&self, key: &(String, String)) -> Option<Deletion> {
        self.deleted
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(key)
            .copied()
    }

    fn read_tombstone(
        &self,
        key: &(String, String),
        session_key: &str,
        marker: Option<u64>,
    ) -> Result<Option<i64>, String> {
        let Some((database, _)) = self.store.get() else {
            return Ok(None);
        };
        database
            .read_blocking(|db| storage::session_queue_tombstone(db, &key.0, session_key))
            .inspect_err(|_| {
                let mut deleted = self
                    .deleted
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(deletion) = deleted.get_mut(key)
                    && Some(deletion.generation) == marker
                {
                    deletion.read_failed = true;
                }
            })
    }

    /// What a session starting under this key may lift once it is up. Reads
    /// the database, so async callers run it on a blocking thread.
    pub(crate) fn seal(&self, session_key: &str) -> Result<Seal, String> {
        let Ok(key) = serde_json::from_str(session_key) else {
            return Ok(Seal::default());
        };
        let marker = self.deletion(&key).map(|deletion| deletion.generation);
        let tombstone = self.read_tombstone(&key, session_key, marker)?;
        Ok(Seal {
            tombstone,
            marker: self.deletion(&key).map(|deletion| deletion.generation),
        })
    }

    /// Lets a session key queue again once a session with it has started, but
    /// only if no deletion landed since `seal`; otherwise, or when the
    /// tombstone cannot be read, the key stays sealed. Reads the database, so
    /// async callers run it on a blocking thread.
    pub(crate) fn revive(&self, session_key: &str, sealed: Seal) -> Result<(), String> {
        self.revive_after_read(session_key, sealed, || {})
    }

    fn revive_after_read(
        &self,
        session_key: &str,
        sealed: Seal,
        after_read: impl FnOnce(),
    ) -> Result<(), String> {
        let Ok(key) = serde_json::from_str(session_key) else {
            return Ok(());
        };
        let tombstone = self.read_tombstone(&key, session_key, sealed.marker)?;
        after_read();
        if tombstone != sealed.tombstone {
            return Ok(());
        }
        // A deletion finishing after the read replaced the marker under this lock.
        let instances = self.lock();
        let mut deleted = self
            .deleted
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if deleted.get(&key).map(|deletion| deletion.generation) != sealed.marker {
            return Ok(());
        }
        deleted.remove(&key);
        drop(deleted);
        let Some(tombstone) = tombstone else {
            return Ok(());
        };
        match instances.get(session_key) {
            Some(instance) => {
                instance
                    .stored
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .lifts = Some(tombstone);
            }
            None => {
                self.revived
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(session_key.to_owned(), tombstone);
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn revive_now(&self, session_key: &str) {
        let before = self.seal(session_key).unwrap();
        self.revive(session_key, before).unwrap();
    }

    #[cfg(test)]
    pub(crate) fn read<T>(&self, session_key: &str, read: impl FnOnce(&SessionQueue) -> T) -> T {
        let instance = self.lock().get(session_key).cloned();
        match instance {
            Some(instance) => instance.read(read),
            None => read(&SessionQueue::default()),
        }
    }

    /// Runs `send` once per request key. A retry while it runs, or after Pi
    /// took it, gets the same result; only a send Pi refused may be retried.
    pub(crate) async fn confirmed<F>(&self, key: &str, send: F) -> Result<Value, PiCommandError>
    where
        F: std::future::Future<Output = Result<Value, PiCommandError>> + Send + 'static,
    {
        let outcome = {
            let mut prompts = self
                .prompts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match prompts.iter().find(|(request, _)| request == key) {
                Some((_, outcome)) => Arc::clone(outcome),
                None => {
                    if prompts.len() >= RECENT_PROMPTS
                        && let Some(oldest) = prompts
                            .iter()
                            .position(|(_, outcome)| outcome.initialized())
                    {
                        prompts.remove(oldest);
                    }
                    let outcome = Arc::new(PromptOutcome::new());
                    prompts.push_back((key.to_owned(), Arc::clone(&outcome)));
                    outcome
                }
            }
        };
        let cell = Arc::clone(&outcome);
        // The send runs in its own task, so a cancelled request cannot stop it halfway.
        let result = tokio::spawn(async move { cell.get_or_init(|| send).await.clone() })
            .await
            .unwrap_or_else(|error| Err(PiCommandError::OutcomeUnknown(error.to_string())));
        if matches!(result, Err(PiCommandError::NotAccepted(_))) {
            self.prompts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain(|(request, held)| request != key || !Arc::ptr_eq(held, &outcome));
        }
        result
    }

    /// The session's entries and the version they were published at, read together.
    pub(crate) fn snapshot(&self, session_key: &str) -> (Vec<Value>, u64) {
        let Some(channel) = self
            .store
            .get()
            .and_then(|(_, events)| events.sessions().get(session_key))
        else {
            return (Vec::new(), 0);
        };
        let mut snapshot = channel.snapshot();
        let entries = match snapshot.state.remove(&PatchKind::Queue) {
            Some(Value::Object(mut body)) => match body.remove("entries") {
                Some(Value::Array(entries)) => entries,
                _ => Vec::new(),
            },
            _ => Vec::new(),
        };
        (entries, snapshot.version)
    }

    /// Drops a deleted session's queues and channels, whichever of `names` (its
    /// file path, Pi session id or CLI request ids) keys them. Their instances
    /// close, so work still running for them changes nothing, and their stored
    /// rows go; a later instance of the same key keeps its own rows.
    pub(crate) fn forget_session(&self, project_id: &str, names: &[&str]) {
        let deleted = |key: &str| {
            serde_json::from_str::<[String; 2]>(key).is_ok_and(|[project, session]| {
                project == project_id && names.contains(&session.as_str())
            })
        };
        let mut removed = Vec::new();
        {
            let mut instances = self.lock();
            self.deleted
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .extend(names.iter().map(|name| {
                    (
                        (project_id.to_owned(), (*name).to_owned()),
                        self.next_deletion(),
                    )
                }));
            instances.retain(|key, instance| {
                let keep = !deleted(key);
                if !keep {
                    removed.push(Arc::clone(instance));
                }
                keep
            });
        }
        for instance in &removed {
            instance.close();
            instance
                .stored
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .closed = true;
        }
        let Some((database, events)) = self.store.get() else {
            return;
        };
        events.sessions().remove_matching(deleted);
        self.delete_stored(database, project_id, removed);
    }

    /// Stops every queue for Host shutdown; later queue work is refused.
    pub(crate) fn shutdown(&self) {
        let instances = self.lock();
        self.shut_down.store(true, Ordering::Release);
        for instance in instances.values() {
            instance.close();
        }
    }

    fn delete_stored(
        &self,
        database: &Database,
        project_id: &str,
        removed: Vec<Arc<SessionInstance>>,
    ) {
        if removed.is_empty() {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let (database, project_id) = (database.clone(), project_id.to_owned());
        handle.spawn(async move {
            let result = database
                .write(move |db| {
                    let tx = db.transaction().map_err(|error| error.to_string())?;
                    // Holding each instance's store lock orders this delete against its
                    // writes: earlier ones are deleted here, later ones see it closed.
                    let mut held = Vec::with_capacity(removed.len());
                    for instance in &removed {
                        let mut stored = instance
                            .stored
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        stored.closed = true;
                        storage::delete_session_queue_instance(
                            &tx,
                            &project_id,
                            &instance.key,
                            instance.id,
                        )?;
                        held.push(stored);
                    }
                    tx.commit().map_err(|error| error.to_string())
                })
                .await;
            if let Err(error) = result {
                log::warn!(target: "chat-queue", "failed to delete queues of a deleted session: {error}");
            }
        });
    }

    pub(crate) fn version(&self, session_key: &str) -> u64 {
        self.store.get().map_or(0, |(_, events)| {
            events
                .sessions()
                .get(session_key)
                .map_or(0, |channel| channel.version())
        })
    }

    pub(crate) fn observe_pi(&self, session_key: &str, steering: &[String], follow_up: &[String]) {
        self.update(session_key, |queue| {
            (queue.observe_pi(steering, follow_up), ())
        });
    }

    pub(crate) fn pi_stopped(&self, session_key: &str) {
        self.update(session_key, |queue| (queue.pi_stopped(), ()));
    }

    /// Publishes the instance's queue; the caller holds the instance lock, so
    /// patches leave in the order the queue changed.
    fn publish_locked(
        &self,
        instance: &Arc<SessionInstance>,
        queue: &SessionQueue,
    ) -> Option<QueueWrite> {
        let (_, events) = self.store.get()?;
        let version = publish_queue(events, &instance.key, queue);
        let rows = queue.entries().iter().map(entry_row).collect();
        Some(QueueWrite {
            instance: Arc::clone(instance),
            version,
            rows,
        })
    }

    fn persist(&self, write: QueueWrite) {
        let QueueWrite {
            instance,
            version,
            rows,
        } = write;
        let Some((database, _)) = self.store.get() else {
            return;
        };
        let Some(project_id) = project_of(&instance.key) else {
            return;
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let database = database.clone();
        handle.spawn(async move {
            let key = instance.key.clone();
            let result = database
                .write(move |db| {
                    let mut stored = instance
                        .stored
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    // Writes may finish out of order or after the instance was deleted;
                    // never replace a newer queue or bring a deleted one back.
                    if stored.closed || stored.written >= version {
                        return Ok(());
                    }
                    write_rows(db, &project_id, &instance, &rows, stored.lifts)?;
                    stored.written = version;
                    Ok(())
                })
                .await;
            if let Err(error) = result {
                log::warn!(target: "chat-queue", "failed to persist queue for {key}: {error}");
            }
        });
    }
}

fn publish_queue(events: &RuntimeEventBus, session_key: &str, queue: &SessionQueue) -> u64 {
    events
        .sessions()
        .publish(
            session_key,
            PatchKind::Queue,
            json!({ "entries": queue.entries() }),
        )
        .version
}

fn write_rows(
    db: &mut rusqlite::Connection,
    project_id: &str,
    instance: &SessionInstance,
    rows: &[QueueEntryRow],
    lifts: Option<i64>,
) -> Result<bool, String> {
    let tx = db.transaction().map_err(|error| error.to_string())?;
    let replaced =
        storage::replace_session_queue(&tx, project_id, &instance.key, instance.id, rows, lifts)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(replaced)
}

fn project_of(session_key: &str) -> Option<String> {
    serde_json::from_str::<[String; 2]>(session_key)
        .ok()
        .map(|[project, _]| project)
}

fn entry_row(entry: &QueueEntry) -> QueueEntryRow {
    QueueEntryRow {
        entry_id: entry.id.clone(),
        kind: entry.kind.command().to_owned(),
        submission_json: entry.submission.to_string(),
        owner: entry.owner.clone(),
        state: serde_json::to_string(&entry.state).unwrap_or_default(),
        created_at_ms: entry.created_at_ms,
    }
}

fn entry_from_row(row: QueueEntryRow) -> Option<QueueEntry> {
    Some(QueueEntry {
        id: row.entry_id,
        kind: QueueKind::parse(&row.kind)?,
        submission: serde_json::from_str(&row.submission_json).ok()?,
        owner: row.owner,
        state: serde_json::from_str(&row.state).unwrap_or(QueueEntryState::Pending),
        created_at_ms: row.created_at_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, kind: QueueKind, text: &str, state: QueueEntryState) -> QueueEntry {
        QueueEntry {
            id: id.to_owned(),
            kind,
            submission: json!({"text": text, "images": []}),
            owner: "device".to_owned(),
            state,
            created_at_ms: 0,
        }
    }

    fn ids(queue: &SessionQueue) -> Vec<&str> {
        queue
            .entries()
            .iter()
            .map(|entry| entry.id.as_str())
            .collect()
    }

    fn texts(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn steering_is_queued_before_follow_up() {
        let mut queue = SessionQueue::default();
        queue.push(
            entry("f", QueueKind::FollowUp, "f", QueueEntryState::SentToPi),
            "r1".into(),
        );
        queue.push(
            entry("s", QueueKind::Steer, "s", QueueEntryState::SentToPi),
            "r2".into(),
        );
        assert_eq!(ids(&queue), ["s", "f"]);
        assert_eq!(queue.request("r1"), Some("f"));
    }

    #[test]
    fn reconcile_matches_duplicate_text_from_the_tail() {
        let mut queue = SessionQueue::default();
        for id in ["a", "b"] {
            queue.push(
                entry(id, QueueKind::FollowUp, "same", QueueEntryState::SentToPi),
                id.into(),
            );
        }
        assert!(queue.reconcile(&[], &texts(&["same", "same"])));
        assert_eq!(ids(&queue), ["a", "b"]);
        // Pi took the oldest item: the remaining text belongs to the newest entry.
        assert!(queue.reconcile(&[], &texts(&["same"])));
        assert_eq!(ids(&queue), ["b"]);
        assert_eq!(queue.entries()[0].state, QueueEntryState::ObservedByPi);
    }

    #[test]
    fn follow_up_survives_across_turns_until_pi_consumes_it() {
        let mut queue = SessionQueue::default();
        queue.push(
            entry("f", QueueKind::FollowUp, "next", QueueEntryState::SentToPi),
            "r".into(),
        );
        // A queue_update for an unrelated turn arrives before Pi reports this entry.
        assert!(!queue.reconcile(&[], &[]));
        assert_eq!(ids(&queue), ["f"]);
        queue.reconcile(&[], &texts(&["next"]));
        queue.reconcile(&texts(&["steer"]), &texts(&["next"]));
        assert_eq!(queue.entries().len(), 2);
        assert_eq!(queue.entries()[1].id, "f");
        queue.reconcile(&[], &[]);
        assert!(queue.entries().is_empty());
    }

    #[test]
    fn foreign_and_unsent_entries_are_kept_in_order() {
        let mut queue = SessionQueue::default();
        queue.push(
            entry(
                "p",
                QueueKind::FollowUp,
                "pending",
                QueueEntryState::Pending,
            ),
            "r1".into(),
        );
        queue.push(
            entry("s", QueueKind::FollowUp, "sent", QueueEntryState::SentToPi),
            "r2".into(),
        );
        queue.reconcile(&[], &texts(&["cli", "sent"]));
        let order: Vec<_> = queue.entries().iter().map(QueueEntry::message).collect();
        assert_eq!(order, ["cli", "sent", "pending"]);
        assert!(queue.entries()[0].owner.is_empty());
        assert_eq!(queue.entries()[2].state, QueueEntryState::Pending);
    }

    #[test]
    fn restore_keeps_owned_entries_as_pending() {
        let queue = SessionQueue::restored(vec![
            entry("a", QueueKind::Steer, "a", QueueEntryState::ObservedByPi),
            QueueEntry {
                owner: String::new(),
                ..entry(
                    "pi-1",
                    QueueKind::Steer,
                    "cli",
                    QueueEntryState::ObservedByPi,
                )
            },
        ]);
        assert_eq!(ids(&queue), ["a"]);
        assert_eq!(queue.entries()[0].state, QueueEntryState::Pending);
    }

    fn counted(
        sends: &Arc<std::sync::atomic::AtomicUsize>,
        result: Result<Value, PiCommandError>,
    ) -> impl std::future::Future<Output = Result<Value, PiCommandError>> + Send + 'static {
        let sends = Arc::clone(sends);
        async move {
            sends.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            tokio::task::yield_now().await;
            result
        }
    }

    fn count(sends: &Arc<std::sync::atomic::AtomicUsize>) -> usize {
        sends.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[tokio::test]
    async fn retried_prompt_after_a_lost_reply_is_not_sent_twice() {
        let queues = ChatQueues::default();
        let sends = Arc::default();
        let first = queues
            .confirmed("r", counted(&sends, Ok(json!({"disposition": "started"}))))
            .await;
        // The client never saw `first` and retries with the same request id.
        let retry = queues
            .confirmed("r", counted(&sends, Ok(json!(null))))
            .await;
        assert_eq!(first.unwrap(), retry.unwrap());
        assert_eq!(count(&sends), 1);
    }

    #[tokio::test]
    async fn only_a_refused_prompt_is_sent_again() {
        let queues = ChatQueues::default();
        let sends = Arc::default();
        let timed_out = PiCommandError::OutcomeUnknown("no reply".into());
        assert!(
            queues
                .confirmed("lost", counted(&sends, Err(timed_out)))
                .await
                .is_err()
        );
        // Pi may have taken a prompt whose reply timed out; never send it twice.
        let retry = queues
            .confirmed("lost", counted(&sends, Ok(json!(1))))
            .await;
        assert!(matches!(retry, Err(PiCommandError::OutcomeUnknown(_))));
        let refused = PiCommandError::NotAccepted("not running".into());
        assert!(
            queues
                .confirmed("refused", counted(&sends, Err(refused)))
                .await
                .is_err()
        );
        let resent = queues
            .confirmed("refused", counted(&sends, Ok(json!(2))))
            .await;
        assert_eq!(resent.unwrap(), json!(2));
        assert_eq!(count(&sends), 3);
    }

    #[tokio::test]
    async fn concurrent_retries_share_one_send() {
        let queues = ChatQueues::default();
        let sends = Arc::default();
        let (a, b) = tokio::join!(
            queues.confirmed("r", counted(&sends, Ok(json!(1)))),
            queues.confirmed("r", counted(&sends, Ok(json!(2))))
        );
        assert_eq!(a.unwrap(), b.unwrap());
        assert_eq!(count(&sends), 1);
    }

    #[tokio::test]
    async fn prompt_is_not_resent_after_the_request_is_cancelled() {
        let queues = ChatQueues::default();
        let sends: Arc<std::sync::atomic::AtomicUsize> = Arc::default();
        let (sent, sent_rx) = tokio::sync::oneshot::channel();
        let (release, released) = tokio::sync::oneshot::channel::<()>();
        let counter = Arc::clone(&sends);
        let mut request = Box::pin(queues.confirmed("request", async move {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = sent.send(());
            let _ = released.await;
            Ok(json!({"accepted": true}))
        }));
        tokio::select! {
            _ = &mut request => panic!("first request should wait for Pi"),
            result = sent_rx => result.unwrap(),
        }
        // The HTTP client disconnects while Pi still has the prompt.
        drop(request);
        let _ = release.send(());
        let retry = queues
            .confirmed("request", counted(&sends, Ok(json!(null))))
            .await;
        assert_eq!(retry.unwrap(), json!({"accepted": true}));
        assert_eq!(count(&sends), 1);
    }

    #[tokio::test]
    async fn queue_patches_leave_the_legacy_event_stream_untouched() {
        let events = RuntimeEventBus::default();
        let mut receiver = events.subscribe_web();
        let queues = ChatQueues::default();
        queues
            .store
            .set((Database::open_in_memory().unwrap(), events.clone()))
            .ok();
        let global = |generation| {
            crate::events::RuntimeEventEnvelope::session(
                "chat".to_owned(),
                "project".to_owned(),
                crate::events::RuntimeEvent::ProcessState {
                    generation,
                    state: crate::events::PiProcessState::Running,
                },
            )
        };
        events.send(global(1));
        queues.observe_pi("chat", &[], &["queued".to_owned()]);
        events.send(global(2));
        events.send(global(3));
        let observed: Vec<_> = (0..3)
            .map(|_| {
                receiver
                    .try_recv()
                    .map(|event| event.event.event.generation())
            })
            .collect();
        assert_eq!(observed, vec![Ok(Some(1)), Ok(Some(2)), Ok(Some(3))]);
        assert_eq!(queues.version("chat"), 1);
    }

    #[test]
    fn rebuild_holds_pi_reports_until_the_replay_finishes() {
        let mut queue = SessionQueue::default();
        for id in ["a", "b"] {
            queue.push(
                entry(id, QueueKind::FollowUp, id, QueueEntryState::ObservedByPi),
                id.into(),
            );
        }
        // A second client removes `a` while the first edit is replaying.
        queue.remove("a");
        queue.begin_rebuild();
        let replay = queue.replay();
        assert_eq!(replay.len(), 1);
        // Clearing reports an empty queue; it must not drop the replayed entry.
        assert!(!queue.observe_pi(&[], &[]));
        assert!(!queue.observe_pi(&[], &texts(&["b"])));
        assert_eq!(ids(&queue), ["b"]);
        queue.finish_rebuild();
        assert_eq!(queue.entries()[0].state, QueueEntryState::ObservedByPi);
    }

    #[test]
    fn stop_returns_cleared_entries_with_their_submissions() {
        let mut queue = SessionQueue::default();
        queue.push(
            entry("a", QueueKind::Steer, "a", QueueEntryState::ObservedByPi),
            "r".into(),
        );
        let held: Vec<_> = queue.in_pi().cloned().collect();
        // Pi's empty report may arrive before Stop returns.
        queue.observe_pi(&[], &[]);
        let cleared = queue.take_cleared(held, &texts(&["a"]), &texts(&["cli"]));
        let restored: Vec<_> = cleared.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(restored, ["a", "pi-1"]);
        assert!(queue.entries().is_empty());
    }

    #[tokio::test]
    async fn host_restart_restores_queues_without_resending() {
        let database = Database::open_in_memory().unwrap();
        database
            .write(|db| {
                db.execute_batch(
                    "INSERT INTO connections(id,name,kind_json,updated_at_ms)
                       VALUES('local','Local','{\"type\":\"local\"}',0);
                     INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
                       VALUES('p','local','P','/p','{}',0,0);",
                )
                .map_err(|error| error.to_string())?;
                let tx = db.transaction().map_err(|error| error.to_string())?;
                let row = entry_row(&entry("a", QueueKind::FollowUp, "a", QueueEntryState::ObservedByPi));
                storage::replace_session_queue(&tx, "p", r#"["p","/s.jsonl"]"#, 1, &[row], None)?;
                tx.commit().map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        let events = RuntimeEventBus::for_host();
        let queues = Arc::new(ChatQueues::default());
        let (restoring, db, bus) = (Arc::clone(&queues), database.clone(), events.clone());
        tokio::task::spawn_blocking(move || restoring.initialize(db, bus))
            .await
            .unwrap();
        let key = r#"["p","/s.jsonl"]"#;
        queues.read(key, |queue| {
            assert_eq!(ids(queue), ["a"]);
            assert_eq!(queue.entries()[0].state, QueueEntryState::Pending);
        });
        assert_eq!(queues.version(key), 1);
    }

    #[tokio::test]
    async fn an_old_instances_cleanup_deletes_only_its_own_rows() {
        const KEY: &str = r#"["p","/s.jsonl"]"#;
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let queues = ChatQueues::default();
        queues
            .store
            .set((db.clone(), RuntimeEventBus::for_host()))
            .ok();
        let old = queues.instance(KEY).unwrap();
        let seed = |db: &Database, id: u64, text: &'static str| {
            db.write_blocking(move |conn| {
                let tx = conn.transaction().map_err(|e| e.to_string())?;
                storage::replace_session_queue(
                    &tx,
                    "p",
                    KEY,
                    id,
                    &[entry_row(&entry(
                        text,
                        QueueKind::FollowUp,
                        text,
                        QueueEntryState::Pending,
                    ))],
                    None,
                )?;
                tx.commit().map_err(|e| e.to_string())
            })
            .unwrap();
        };
        seed(&db, old.id, "old");
        queues.forget_session("p", &["/s.jsonl"]);
        queues.revive_now(KEY);
        let successor = queues.instance(KEY).unwrap();
        seed(&db, successor.id, "new");
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let rows = db.read(storage::list_session_queues).await.unwrap();
                if rows.iter().all(|row| row.3.entry_id != "old") {
                    assert_eq!(
                        rows.iter()
                            .map(|row| row.3.entry_id.as_str())
                            .collect::<Vec<_>>(),
                        ["new"]
                    );
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("old cleanup did not run");
    }

    fn seed_saved_session(db: &Database) {
        db.write_blocking(|db| db.execute_batch(
            "INSERT INTO connections(id,name,kind_json,updated_at_ms) VALUES('local','Local','{\"type\":\"local\"}',0);
             INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms) VALUES('p','local','P','/p','{}',0,0);
             INSERT INTO sessions(session_path,connection_id,project_id,pi_session_id,cwd,created_at,updated_at,message_count,file_size,file_mtime_ns,last_offset,indexed_at_ms)
             VALUES('/s.jsonl','local','p','pi','/p','t','t',0,0,0,0,0);"
        ).map_err(|e| e.to_string())).unwrap();
    }

    #[tokio::test]
    async fn a_restart_after_an_index_delete_does_not_restore_its_queue() {
        const KEY: &str = r#"["p","/s.jsonl"]"#;
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        db.write_blocking(|conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let old = entry_row(&entry(
                "old",
                QueueKind::FollowUp,
                "old",
                QueueEntryState::Pending,
            ));
            storage::replace_session_queue(&tx, "p", KEY, 1, &[old], None)?;
            let (removed, _) = storage::remove_missing_sessions(&tx, "p", &[])?;
            assert_eq!(removed, 1);
            tx.commit().map_err(|e| e.to_string())
        })
        .unwrap();
        // A restart right after the index commit, before any detached cleanup runs.
        let restarted = ChatQueues::default();
        restarted.initialize(db, RuntimeEventBus::for_host());
        assert!(
            restarted.snapshot(KEY).0.is_empty(),
            "the deleted queue was restored"
        );
    }

    #[test]
    fn a_late_write_after_an_index_delete_does_not_restore_its_queue() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let queues = ChatQueues::default();
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        rt.block_on(async {
            let key = r#"["p","/s.jsonl"]"#;
            queues.update(key, |queue| {
                queue.push(
                    entry(
                        "late",
                        QueueKind::FollowUp,
                        "late",
                        QueueEntryState::Pending,
                    ),
                    "r".into(),
                );
                (true, ())
            });
            let instance = queues.instance(key).unwrap();
            db.write_blocking(|db| {
                let tx = db.transaction().map_err(|error| error.to_string())?;
                assert_eq!(storage::remove_missing_sessions(&tx, "p", &[])?.0, 1);
                tx.commit().map_err(|error| error.to_string())
            })
            .unwrap();
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                loop {
                    if instance
                        .stored
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .written
                        >= 1
                    {
                        break;
                    }
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("late persistence did not finish");
            let restarted = ChatQueues::default();
            restarted.initialize(db, RuntimeEventBus::for_host());
            assert!(
                restarted.snapshot(key).0.is_empty(),
                "late persist restored a queue after index deletion"
            );
        });
    }

    #[test]
    fn a_revived_key_stores_its_new_queue_again() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let queues = ChatQueues::default();
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        rt.block_on(async {
            let key = r#"["p","/s.jsonl"]"#;
            db.write_blocking(|db| {
                let tx = db.transaction().map_err(|error| error.to_string())?;
                let (_, names) = storage::remove_missing_sessions(&tx, "p", &[])?;
                tx.commit().map_err(|error| error.to_string())?;
                Ok(names)
            })
            .map(|names| {
                let names: Vec<&str> = names.iter().map(String::as_str).collect();
                queues.forget_session("p", &names);
            })
            .unwrap();
            queues.revive_now(key);
            let instance = queues.instance(key).unwrap();
            queues.update(key, |queue| {
                queue.push(
                    entry("new", QueueKind::FollowUp, "new", QueueEntryState::Pending),
                    "r".into(),
                );
                (true, ())
            });
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                while instance
                    .stored
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .written
                    < 1
                {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the revived queue was never written");
            let restarted = ChatQueues::default();
            restarted.initialize(db, RuntimeEventBus::for_host());
            assert_eq!(restarted.snapshot(key).0.len(), 1);
        });
    }

    #[test]
    fn a_restored_file_keeps_its_new_queue_after_a_restart() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let saved = db
            .read_blocking(|db| storage::get_session(db, "/s.jsonl", Some("p")))
            .unwrap()
            .unwrap();
        remove_saved_session(&db);

        let restarted = ChatQueues::default();
        restarted.initialize(db.clone(), RuntimeEventBus::for_host());
        db.write_blocking(|db| storage::upsert_session(db, &saved))
            .unwrap();
        rt.block_on(async {
            let key = r#"["p","/s.jsonl"]"#;
            restarted.revive_now(key);
            let instance = enqueue_pending(&restarted, key, "restored");
            wait_for_write(&instance, 1).await;
            let after_write = ChatQueues::default();
            after_write.initialize(db, RuntimeEventBus::for_host());
            assert_eq!(
                after_write.snapshot(key).0.len(),
                1,
                "a restored file lost its new queue across restart"
            );
        });
    }

    #[test]
    fn a_revived_instance_cannot_lift_a_later_tombstone() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let saved = db
            .read_blocking(|db| storage::get_session(db, "/s.jsonl", Some("p")))
            .unwrap()
            .unwrap();
        let queues = ChatQueues::default();
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        let removed = remove_saved_session(&db);
        queues.forget_session("p", &removed.iter().map(String::as_str).collect::<Vec<_>>());
        db.write_blocking(|db| storage::upsert_session(db, &saved))
            .unwrap();
        rt.block_on(async {
            let key = r#"["p","/s.jsonl"]"#;
            queues.revive_now(key);
            let instance = enqueue_pending(&queues, key, "first");
            wait_for_write(&instance, 1).await;
            assert_eq!(
                db.read(storage::list_session_queues).await.unwrap().len(),
                1
            );
            let same_instance = enqueue_pending(&queues, key, "late");
            assert!(Arc::ptr_eq(&instance, &same_instance));
            remove_saved_session(&db);
            // The index transaction has committed; its asynchronous caller has not forgotten the instance yet.
            wait_for_write(&instance, 2).await;
            let restarted = ChatQueues::default();
            restarted.initialize(db, RuntimeEventBus::for_host());
            assert!(
                restarted.snapshot(key).0.is_empty(),
                "an already-revived instance removed the next deletion's tombstone"
            );
        });
    }

    #[test]
    fn a_deletion_during_a_start_keeps_its_tombstone() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let queues = Arc::new(ChatQueues::default());
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        rt.block_on(async {
            let key = r#"["p","/s.jsonl"]"#;
            let old = enqueue_pending(&queues, key, "old");
            wait_for_write(&old, 1).await;
            let (release, hold) = std::sync::mpsc::channel();
            let occupied = tokio::task::spawn_blocking(move || hold.recv().unwrap());
            let before = queues.seal(key).unwrap();
            let starting_queues = Arc::clone(&queues);
            let revive = tokio::task::spawn_blocking(move || starting_queues.revive(key, before));
            let removed = remove_saved_session(&db);
            queues.forget_session("p", &removed.iter().map(String::as_str).collect::<Vec<_>>());
            assert!(queues.ensure_open(&old).is_err());
            assert!(queues.instance(key).is_err());
            release.send(()).unwrap();
            occupied.await.unwrap();
            revive.await.unwrap().unwrap();
            if queues.instance(key).is_ok() {
                let late = enqueue_pending(&queues, key, "late");
                assert!(!Arc::ptr_eq(&old, &late));
                wait_for_write(&late, 1).await;
            }
            let restarted = ChatQueues::default();
            restarted.initialize(db, RuntimeEventBus::for_host());
            assert!(
                restarted.snapshot(key).0.is_empty(),
                "the deleted session's queue was restored after its stale spawn lifted the newer tombstone"
            );
        });
    }

    #[test]
    fn a_failed_tombstone_read_keeps_the_key_sealed() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let saved = db
            .read_blocking(|db| storage::get_session(db, "/s.jsonl", Some("p")))
            .unwrap()
            .unwrap();
        remove_saved_session(&db);
        let queues = ChatQueues::default();
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        db.write_blocking(|db| storage::upsert_session(db, &saved))
            .unwrap();
        let key = r#"["p","/s.jsonl"]"#;
        let before = queues.seal(key).unwrap();
        db.write_blocking(|db| {
            db.execute_batch("ALTER TABLE session_queue_tombstones RENAME TO sealed;")
                .map_err(|error| error.to_string())
        })
        .unwrap();
        assert!(queues.revive(key, before).is_err());
        db.write_blocking(|db| {
            db.execute_batch("ALTER TABLE sealed RENAME TO session_queue_tombstones;")
                .map_err(|error| error.to_string())
        })
        .unwrap();
        if queues.instance(key).is_ok() {
            rt.block_on(async {
                let accepted = enqueue_pending(&queues, key, "accepted");
                wait_for_write(&accepted, 1).await;
            });
            let restarted = ChatQueues::default();
            restarted.initialize(db, RuntimeEventBus::for_host());
            assert_eq!(
                restarted.snapshot(key).0.len(),
                1,
                "accepted queue entry disappeared across restart after a one-time revival read failure"
            );
        }
    }

    #[test]
    fn a_failed_tombstone_read_reports_queue_unavailability_until_revival() {
        for before_start in [true, false] {
            let db = Database::open_in_memory().unwrap();
            seed_saved_session(&db);
            remove_saved_session(&db);
            let queues = ChatQueues::default();
            queues.initialize(db.clone(), RuntimeEventBus::for_host());
            let key = r#"["p","/s.jsonl"]"#;
            let before = queues.seal(key).unwrap();
            db.write_blocking(|db| {
                db.execute_batch("ALTER TABLE session_queue_tombstones RENAME TO sealed;")
                    .map_err(|error| error.to_string())
            })
            .unwrap();
            if before_start {
                assert!(queues.seal(key).is_err());
            } else {
                assert!(queues.revive(key, before).is_err());
            }
            db.write_blocking(|db| {
                db.execute_batch("ALTER TABLE sealed RENAME TO session_queue_tombstones;")
                    .map_err(|error| error.to_string())
            })
            .unwrap();
            assert_eq!(
                queues.instance(key).err().as_deref(),
                Some("the session queue is unavailable; restart the session to try again"),
                "tombstone read failed before start: {before_start}"
            );
            queues.revive_now(key);
            assert!(queues.instance(key).is_ok());
            queues.forget_session("p", &["/s.jsonl"]);
            assert_eq!(queues.instance(key).err().as_deref(), Some(DELETED_SESSION));
        }
    }

    #[test]
    fn a_deletion_finished_after_the_revive_read_stays_sealed() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let db = Database::open_in_memory().unwrap();
        seed_saved_session(&db);
        let saved = db
            .read_blocking(|db| storage::get_session(db, "/s.jsonl", Some("p")))
            .unwrap()
            .unwrap();
        let queues = ChatQueues::default();
        queues.initialize(db.clone(), RuntimeEventBus::for_host());
        let key = r#"["p","/s.jsonl"]"#;
        let removed = remove_saved_session(&db);
        queues.forget_session("p", &removed.iter().map(String::as_str).collect::<Vec<_>>());
        db.write_blocking(|db| storage::upsert_session(db, &saved))
            .unwrap();
        let before = queues.seal(key).unwrap();
        let mut second = Seal::default();
        queues
            .revive_after_read(key, before, || {
                let removed = remove_saved_session(&db);
                queues.forget_session("p", &removed.iter().map(String::as_str).collect::<Vec<_>>());
                second = queues.seal(key).unwrap();
                assert!(second.tombstone.is_some() && second != before);
                assert!(matches!(queues.instance(key), Err(error) if error == DELETED_SESSION));
            })
            .unwrap();
        assert!(second.tombstone.is_some());

        let accepted = rt.block_on(async {
            if let Err(error) = queues.instance(key) {
                assert_eq!(error, DELETED_SESSION);
                return false;
            }
            let late = enqueue_pending(&queues, key, "late");
            wait_for_write(&late, 1).await;
            assert_eq!(queues.snapshot(key).0.len(), 1);
            true
        });
        assert_eq!(queues.seal(key).unwrap(), second);
        let restarted = ChatQueues::default();
        restarted.initialize(db, RuntimeEventBus::for_host());
        assert!(restarted.snapshot(key).0.is_empty());
        assert!(
            !accepted,
            "revive reopened a fully deleted key and accepted a queue update that vanished on restart"
        );
    }

    fn remove_saved_session(db: &Database) -> Vec<String> {
        db.write_blocking(|db| {
            let tx = db.transaction().map_err(|error| error.to_string())?;
            let (count, removed) = storage::remove_missing_sessions(&tx, "p", &[])?;
            assert_eq!(count, 1);
            tx.commit().map_err(|error| error.to_string())?;
            Ok(removed)
        })
        .unwrap()
    }

    fn enqueue_pending(queues: &ChatQueues, key: &str, text: &str) -> Arc<SessionInstance> {
        let instance = queues.instance(key).unwrap();
        queues
            .try_update_instance(&instance, |queue| {
                queue.push(
                    entry(text, QueueKind::FollowUp, text, QueueEntryState::Pending),
                    text.into(),
                );
                (true, ())
            })
            .unwrap();
        instance
    }

    async fn wait_for_write(instance: &SessionInstance, version: u64) {
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            while instance.stored.lock().unwrap().written < version {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the queue persistence attempt did not finish");
    }

    #[test]
    fn a_rebuild_does_not_resend_unconfirmed_entries() {
        let mut queue = SessionQueue::default();
        queue.push(
            entry(
                "unknown",
                QueueKind::FollowUp,
                "maybe accepted",
                QueueEntryState::Unconfirmed,
            ),
            "request".into(),
        );
        queue.begin_rebuild();
        queue.observe_pi(&[], &[]);
        assert!(
            queue.replay().is_empty(),
            "unconfirmed input was replayed without user confirmation"
        );
    }

    #[tokio::test]
    async fn get_matches_its_version_between_a_change_and_its_patch() {
        let queues = ChatQueues::default();
        let events = RuntimeEventBus::for_host();
        queues
            .store
            .set((Database::open_in_memory().unwrap(), events.clone()))
            .ok();
        let key = "s";
        queues.observe_pi(key, &[], &texts(&["previous"]));
        // A change that has not been published yet must not show up in `get`.
        queues
            .instance(key)
            .unwrap()
            .lock()
            .queue
            .observe_pi(&[], &texts(&["next"]));
        let (entries, version) = queues.snapshot(key);
        let channel = events.sessions().get(key).unwrap();
        let crate::events::SyncResult::Patches(patches) = channel.sync(0) else {
            panic!("expected replay");
        };
        assert_eq!(version, patches[0].version);
        assert_eq!(json!(entries), patches[0].body["entries"]);
    }

    #[tokio::test]
    async fn deleting_a_session_drops_its_queue_and_pending_writes() {
        let database = Database::open_in_memory().unwrap();
        database
            .write(|db| {
                db.execute_batch(
                    "INSERT INTO connections(id,name,kind_json,updated_at_ms)
                       VALUES('local','Local','{\"type\":\"local\"}',0);
                     INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
                       VALUES('p','local','P','/p','{}',0,0);",
                )
                .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        let events = RuntimeEventBus::for_host();
        let queues = Arc::new(ChatQueues::default());
        let (restoring, db, bus) = (Arc::clone(&queues), database.clone(), events.clone());
        tokio::task::spawn_blocking(move || restoring.initialize(db, bus))
            .await
            .unwrap();
        let key = r#"["p","/s.jsonl"]"#;
        queues.update(key, |queue| {
            queue.push(
                entry("a", QueueKind::FollowUp, "a", QueueEntryState::SentToPi),
                "r".into(),
            );
            (true, ())
        });
        // The write queued above runs after the session is deleted.
        queues.forget_session("p", &["/s.jsonl"]);
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let rows = database.read(storage::list_session_queues).await.unwrap();
        assert!(
            rows.is_empty(),
            "a deleted session's queue was written back"
        );
        assert!(queues.read(key, |queue| queue.entries().is_empty()));
        assert!(events.sessions().get(key).is_none());
        assert_eq!(queues.version(key), 0);
    }

    #[test]
    fn command_carries_images_and_title_prompt() {
        let queued = QueueEntry {
            submission: json!({
                "text": "draft",
                "message": "draft [image 1]",
                "images": [{"id": "i", "name": "a.png", "data": "AQID", "mimeType": "image/png"}],
            }),
            ..entry("e", QueueKind::FollowUp, "", QueueEntryState::Pending)
        };
        assert_eq!(
            queued.command(),
            json!({
                "type": "follow_up",
                "message": "draft [image 1]",
                "piloStartIfIdle": true,
                "piloTitlePrompt": "draft",
                "images": [{"type": "image", "data": "AQID", "mimeType": "image/png"}],
            })
        );
    }
}
