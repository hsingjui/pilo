//! Host-owned steer / follow-up queue for each chat session.
//!
//! Clients edit the queue through Host APIs; the Host sends entries to Pi and
//! reconciles them with Pi's `queue_update`, which reports message text only.

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Recent client request ids remembered per session for idempotent retries.
const RECENT_REQUESTS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum QueueKind {
    Steer,
    FollowUp,
}

impl QueueKind {
    pub(crate) const ALL: [Self; 2] = [Self::Steer, Self::FollowUp];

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

    fn in_pi(&self) -> bool {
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

/// Every session's queue, keyed by session key.
#[derive(Default)]
pub(crate) struct SessionQueues {
    pub(crate) sessions: HashMap<String, SessionQueue>,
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
