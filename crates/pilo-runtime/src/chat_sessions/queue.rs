//! Host-owned steer / follow-up queue for each chat session.
//!
//! Clients edit the queue through Host APIs; the Host sends entries to Pi and
//! reconciles them with Pi's `queue_update`, which reports message text only.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex as StdMutex, OnceLock, Weak},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    events::{PatchKind, RuntimeEvent, RuntimeEventBus, RuntimeEventEnvelope},
    storage::{self, Database, QueueEntryRow},
};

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
            QueueEntryState::SentToPi | QueueEntryState::ObservedByPi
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
        let position = match entry.kind {
            QueueKind::Steer => self
                .entries
                .iter()
                .position(|queued| queued.kind == QueueKind::FollowUp)
                .unwrap_or(self.entries.len()),
            QueueKind::FollowUp => self.entries.len(),
        };
        self.entries.insert(position, entry);
    }

    pub(crate) fn remove(&mut self, id: &str) -> Option<QueueEntry> {
        let index = self.entries.iter().position(|entry| entry.id == id)?;
        Some(self.entries.remove(index))
    }

    pub(crate) fn clear(&mut self) -> Vec<QueueEntry> {
        std::mem::take(&mut self.entries)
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

    /// Holds Pi's reports and returns the commands that replay every entry Pi had.
    pub(crate) fn begin_rebuild(&mut self) -> Vec<(String, Value)> {
        self.rebuilding = Some(None);
        self.entries
            .iter_mut()
            .filter(|entry| entry.in_pi())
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
                QueueEntryState::SentToPi | QueueEntryState::ObservedByPi => {
                    candidates.push(Some(entry))
                }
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
                            entry.kind == kind && entry.state == QueueEntryState::SentToPi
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

/// The Host's queues for every session, published as `Queue` patches and
/// persisted so a Host restart keeps them.
#[derive(Default)]
pub(crate) struct ChatQueues {
    sessions: StdMutex<HashMap<String, SessionQueue>>,
    gates: StdMutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
    revisions: Arc<StdMutex<HashMap<String, u64>>>,
    store: OnceLock<(Database, RuntimeEventBus)>,
    prompts: StdMutex<VecDeque<(String, Arc<PromptOutcome>)>>,
}

/// The confirmed result of one client prompt request.
pub(crate) type PromptOutcome = tokio::sync::OnceCell<Result<Value, String>>;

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
        let mut restored: HashMap<String, Vec<QueueEntry>> = HashMap::new();
        for (_, session_key, row) in rows {
            if let Some(entry) = entry_from_row(row) {
                restored.entry(session_key).or_default().push(entry);
            }
        }
        let keys: Vec<_> = restored.keys().cloned().collect();
        self.lock().extend(
            restored
                .into_iter()
                .map(|(key, entries)| (key, SessionQueue::restored(entries))),
        );
        let _ = self.store.set((database, events));
        for key in keys {
            self.publish(&key);
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, SessionQueue>> {
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Serializes Host edits of one session's queue against each other.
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

    /// Runs `change` on the session's queue and publishes the result when it reports a change.
    pub(crate) fn update<T>(
        &self,
        session_key: &str,
        change: impl FnOnce(&mut SessionQueue) -> (bool, T),
    ) -> T {
        let (changed, value) = change(self.lock().entry(session_key.to_owned()).or_default());
        if changed {
            self.publish(session_key);
        }
        value
    }

    pub(crate) fn read<T>(&self, session_key: &str, read: impl FnOnce(&SessionQueue) -> T) -> T {
        let sessions = self.lock();
        match sessions.get(session_key) {
            Some(queue) => read(queue),
            None => read(&SessionQueue::default()),
        }
    }

    /// Runs `send` once per request key. A retry while it runs, or after it
    /// succeeded, gets the same result; a failed send may be retried.
    pub(crate) async fn confirmed<F, Fut>(&self, key: &str, send: F) -> Result<Value, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Value, String>>,
    {
        let outcome = {
            let mut prompts = self
                .prompts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            match prompts.iter().find(|(request, _)| request == key) {
                Some((_, outcome)) => Arc::clone(outcome),
                None => {
                    if prompts.len() >= RECENT_PROMPTS {
                        prompts.pop_front();
                    }
                    let outcome = Arc::new(PromptOutcome::new());
                    prompts.push_back((key.to_owned(), Arc::clone(&outcome)));
                    outcome
                }
            }
        };
        let result = outcome.get_or_init(send).await.clone();
        if result.is_err() {
            self.prompts
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain(|(request, held)| request != key || !Arc::ptr_eq(held, &outcome));
        }
        result
    }

    pub(crate) fn version(&self, session_key: &str) -> u64 {
        self.store.get().map_or(0, |(_, events)| {
            events.sessions().channel(session_key).version()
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

    fn publish(&self, session_key: &str) {
        let Some((database, events)) = self.store.get() else {
            return;
        };
        // Publish under the sessions lock so patches leave in the order the queue changed.
        let sessions = self.lock();
        let entries = sessions
            .get(session_key)
            .map(SessionQueue::entries)
            .unwrap_or_default();
        let body = json!({ "entries": entries });
        let rows: Vec<_> = entries.iter().map(entry_row).collect();
        let patch = events
            .sessions()
            .channel(session_key)
            .publish(PatchKind::Queue, body);
        if let Some(project_id) = project_of(session_key) {
            events.send(RuntimeEventEnvelope::session(
                session_key.to_owned(),
                project_id,
                RuntimeEvent::SessionPatch {
                    version: patch.version,
                    kind: patch.kind,
                    body: patch.body.clone(),
                },
            ));
        }
        drop(sessions);
        self.persist(database, session_key, patch.version, rows);
    }

    fn persist(
        &self,
        database: &Database,
        session_key: &str,
        version: u64,
        rows: Vec<QueueEntryRow>,
    ) {
        let Some(project_id) = project_of(session_key) else {
            return;
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let database = database.clone();
        let revisions = Arc::clone(&self.revisions);
        let session_key = session_key.to_owned();
        handle.spawn(async move {
            let key = session_key.clone();
            let result = database
                .write(move |db| {
                    let mut revisions = revisions
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    let written = revisions.entry(key.clone()).or_default();
                    // Writes may finish out of order; never replace a newer queue.
                    if *written >= version {
                        return Ok(());
                    }
                    let tx = db.transaction().map_err(|error| error.to_string())?;
                    storage::replace_session_queue(&tx, &project_id, &key, &rows)?;
                    tx.commit().map_err(|error| error.to_string())?;
                    *written = version;
                    Ok(())
                })
                .await;
            if let Err(error) = result {
                log::warn!(target: "chat-queue", "failed to persist queue for {session_key}: {error}");
            }
        });
    }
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

    #[tokio::test]
    async fn retried_prompt_after_a_lost_reply_is_not_sent_twice() {
        let queues = ChatQueues::default();
        let sends = std::sync::atomic::AtomicUsize::new(0);
        let send = || async {
            sends.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(json!({"disposition": "started"}))
        };
        let first = queues.confirmed("r", send).await;
        // The client never saw `first` and retries with the same request id.
        let retry = queues.confirmed("r", send).await;
        assert_eq!(first, retry);
        assert_eq!(sends.load(std::sync::atomic::Ordering::SeqCst), 1);
        let failed = queues
            .confirmed("other", || async { Err("Pi stopped".to_owned()) })
            .await;
        assert!(failed.is_err());
        let resent = queues
            .confirmed("other", || async { Ok(json!({"disposition": "started"})) })
            .await;
        assert!(resent.is_ok(), "a failed send must stay retryable");
    }

    #[tokio::test]
    async fn concurrent_retries_share_one_send() {
        let queues = ChatQueues::default();
        let sends = std::sync::atomic::AtomicUsize::new(0);
        let send = || async {
            sends.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            tokio::task::yield_now().await;
            Ok(json!(1))
        };
        let (a, b) = tokio::join!(queues.confirmed("r", send), queues.confirmed("r", send));
        assert_eq!(a, b);
        assert_eq!(sends.load(std::sync::atomic::Ordering::SeqCst), 1);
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
        let replay = queue.begin_rebuild();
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
                storage::replace_session_queue(&tx, "p", r#"["p","/s.jsonl"]"#, &[row])?;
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
