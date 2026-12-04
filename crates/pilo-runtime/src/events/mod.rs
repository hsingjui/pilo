use std::{
    collections::{HashMap, VecDeque},
    io::{self, Write},
    sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use serde_json::json;
use tokio::sync::{broadcast, watch};

use super::debug_trace::runtime_trace;

mod live_images;
mod model;
#[cfg(test)]
mod recovery_tests;
mod session_channel;
mod session_reads;
mod stream;
mod trace;
pub mod turn_projection;

pub(crate) use live_images::LIVE_IMAGE_PREFIX;
pub use model::*;
pub use session_channel::{
    ChannelLease, PatchKind, SessionChannel, SessionChannels, SessionPatch, SessionSnapshot,
    SyncResult,
};
pub use stream::{EventBatch, EventQueueLimits, EventStream};
use trace::traceable_runtime_event;

const WEB_EVENT_CHANNEL_CAPACITY: usize = 512;
const WEB_EVENT_CHANNEL_MAX_BYTES: usize = 64 * 1024 * 1024;
const WEB_EVENT_REPLAY_CAPACITY: usize = 2048;
const WEB_EVENT_REPLAY_MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Default)]
struct EventReplay {
    // Shared with the live web queue: both buffers usually hold the same events.
    events: VecDeque<(Arc<SequencedRuntimeEvent>, usize)>,
    bytes: usize,
}

impl EventReplay {
    fn clear(&mut self) {
        self.events.clear();
        self.bytes = 0;
    }
}

#[derive(Default)]
struct WebEventQueue {
    buffer: EventReplay,
    // Only the latest nonempty queue per live session; independent of replay eviction.
    pending_chat_queues: HashMap<String, Arc<SequencedRuntimeEvent>>,
    latest_sequence: u64,
    enabled: bool,
}

impl WebEventQueue {
    fn observe_chat_queue(&mut self, event: &Arc<SequencedRuntimeEvent>) {
        let Some(key) = &event.event.session_key else {
            return;
        };
        match &event.event.event {
            RuntimeEvent::QueueUpdate {
                steering,
                follow_up,
                ..
            } => {
                if steering.is_empty() && follow_up.is_empty() {
                    self.pending_chat_queues.remove(key);
                } else {
                    self.pending_chat_queues
                        .insert(key.clone(), Arc::clone(event));
                }
            }
            RuntimeEvent::ProcessState { state, .. } if *state != PiProcessState::Running => {
                self.pending_chat_queues.remove(key);
            }
            _ => {}
        }
    }
}

pub(crate) struct WebEventReceiver {
    queue: Arc<StdMutex<WebEventQueue>>,
    notifications: watch::Receiver<()>,
    next_sequence: u64,
}

impl WebEventReceiver {
    pub(crate) fn try_recv(
        &mut self,
    ) -> Result<Arc<SequencedRuntimeEvent>, broadcast::error::TryRecvError> {
        let queue = self
            .queue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((first, _)) = queue.buffer.events.front() {
            if self.next_sequence < first.sequence {
                let skipped = first.sequence - self.next_sequence;
                self.next_sequence = first.sequence;
                return Err(broadcast::error::TryRecvError::Lagged(skipped));
            }
            if let Ok(offset) = usize::try_from(self.next_sequence - first.sequence)
                && let Some((event, _)) = queue.buffer.events.get(offset)
            {
                self.next_sequence = event.sequence + 1;
                return Ok(Arc::clone(event));
            }
        }
        if self.next_sequence <= queue.latest_sequence {
            let skipped = queue.latest_sequence - self.next_sequence + 1;
            self.next_sequence = queue.latest_sequence + 1;
            return Err(broadcast::error::TryRecvError::Lagged(skipped));
        }
        Err(broadcast::error::TryRecvError::Empty)
    }

    pub(crate) async fn recv(
        &mut self,
    ) -> Result<Arc<SequencedRuntimeEvent>, broadcast::error::RecvError> {
        loop {
            match self.try_recv() {
                Ok(event) => return Ok(event),
                Err(broadcast::error::TryRecvError::Lagged(skipped)) => {
                    return Err(broadcast::error::RecvError::Lagged(skipped));
                }
                Err(broadcast::error::TryRecvError::Closed) => {
                    return Err(broadcast::error::RecvError::Closed);
                }
                Err(broadcast::error::TryRecvError::Empty) => {}
            }
            self.notifications
                .changed()
                .await
                .map_err(|_| broadcast::error::RecvError::Closed)?;
        }
    }
}

fn decimal_digits(mut value: u64) -> usize {
    let mut digits = 1;
    while value >= 10 {
        value /= 10;
        digits += 1;
    }
    digits
}

#[derive(Default)]
pub(crate) struct PayloadSize(pub(crate) usize);

impl Write for PayloadSize {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SequencedRuntimeEvent {
    pub sequence: u64,
    #[serde(flatten)]
    pub event: RuntimeEventEnvelope,
}

#[derive(Clone)]
pub struct RuntimeEventBus {
    streams: Arc<StdMutex<stream::StreamRegistry>>,
    web_sender: watch::Sender<()>,
    web_queue: Arc<StdMutex<WebEventQueue>>,
    replay: Arc<StdMutex<EventReplay>>,
    sequence: Arc<AtomicU64>,
    session_read_database: Arc<StdMutex<Option<super::storage::Database>>>,
    external_read_activity: session_reads::ExternalReadActivity,
    external_activity_refreshes: session_reads::ExternalActivityRefreshes,
    session_completions: Arc<StdMutex<session_reads::SessionCompletionQueue>>,
    live_images: Arc<StdMutex<live_images::LiveImages>>,
    sessions: SessionChannels,
}

impl Default for RuntimeEventBus {
    fn default() -> Self {
        let (web_sender, _) = watch::channel(());
        Self {
            streams: Arc::new(StdMutex::new(stream::StreamRegistry::default())),
            web_sender,
            web_queue: Arc::new(StdMutex::new(WebEventQueue {
                enabled: true,
                ..WebEventQueue::default()
            })),
            replay: Arc::new(StdMutex::new(EventReplay::default())),
            sequence: Arc::new(AtomicU64::new(0)),
            session_read_database: Arc::new(StdMutex::new(None)),
            external_read_activity: Arc::new(StdMutex::new(HashMap::new())),
            external_activity_refreshes: Arc::new(StdMutex::new(HashMap::new())),
            session_completions: Arc::new(StdMutex::new(
                session_reads::SessionCompletionQueue::default(),
            )),
            live_images: Arc::default(),
            sessions: SessionChannels::default(),
        }
    }
}

impl RuntimeEventBus {
    pub(crate) fn sessions(&self) -> &SessionChannels {
        &self.sessions
    }

    pub(crate) fn remember_live_images(
        &self,
        project_id: &str,
        session_key: &str,
        content: Vec<serde_json::Value>,
    ) -> Vec<LiveUserImage> {
        self.live_images
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remember(project_id, session_key, content)
    }

    pub(crate) async fn read_live_image(
        &self,
        project_id: &str,
        session_key: &str,
        image_id: &str,
    ) -> Result<Vec<u8>, String> {
        let data = self
            .live_images
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(project_id, session_key, image_id)
            .ok_or_else(|| "live chat image is no longer available".to_owned())?;
        tokio::task::spawn_blocking(move || live_images::decode(&data))
            .await
            .map_err(|error| format!("live chat image decode task failed: {error}"))?
    }

    pub(crate) fn with_publish_lock<T>(&self, action: impl FnOnce() -> T) -> T {
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        action()
    }

    pub(crate) fn snapshot_sequence(&self) -> u64 {
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.latest_sequence()
    }

    pub(crate) fn subscribe_events(&self, limits: EventQueueLimits) -> EventStream {
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        EventStream::subscribe(&self.streams, self.latest_sequence(), limits)
    }

    pub(crate) fn close_streams(&self) {
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.streams
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .close();
    }

    /// Host bus: Web events are buffered only while Remote WebUI runs.
    pub(crate) fn for_host() -> Self {
        let bus = Self::default();
        bus.set_web_events_enabled(false);
        bus
    }

    pub(crate) fn set_web_events_enabled(&self, enabled: bool) {
        // Serialize with send, including sends to sockets still shutting down.
        let mut replay = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut queue = self
            .web_queue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        queue.enabled = enabled;
        if !enabled {
            replay.clear();
            queue.buffer.clear();
        }
    }

    pub(crate) fn subscribe_web(&self) -> WebEventReceiver {
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        WebEventReceiver {
            queue: Arc::clone(&self.web_queue),
            notifications: self.web_sender.subscribe(),
            next_sequence: self.latest_sequence() + 1,
        }
    }

    pub(crate) fn latest_sequence(&self) -> u64 {
        self.sequence.load(Ordering::Acquire)
    }

    pub(crate) fn forget_chat_queue(&self, session_key: &str) {
        // Serialize with sends that passed the open check just before closing.
        let _publish_guard = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.web_queue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pending_chat_queues
            .remove(session_key);
    }

    pub(crate) fn web_chat_queue_snapshot(&self) -> (u64, Vec<Arc<SequencedRuntimeEvent>>) {
        let queue = self
            .web_queue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        (
            queue.latest_sequence,
            queue.pending_chat_queues.values().cloned().collect(),
        )
    }

    pub(crate) fn replay_after(&self, sequence: u64) -> Option<Vec<Arc<SequencedRuntimeEvent>>> {
        let replay = self
            .replay
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if sequence > 0
            && replay.events.front().map_or_else(
                || sequence < self.latest_sequence(),
                |(first, _)| first.sequence > sequence.saturating_add(1),
            )
        {
            return None;
        }
        Some(
            replay
                .events
                .iter()
                .filter(|(event, _)| event.sequence > sequence)
                .map(|(event, _)| Arc::clone(event))
                .collect(),
        )
    }

    pub(crate) fn send(&self, event: RuntimeEventEnvelope) {
        self.send_observed(event, || true, |_| {});
    }

    pub(crate) fn send_observed(
        &self,
        mut event: RuntimeEventEnvelope,
        is_open: impl FnOnce() -> bool,
        observe: impl FnOnce(&SequencedRuntimeEvent),
    ) {
        let projection_only = matches!(
            &event.event,
            RuntimeEvent::AssistantTextDelta { .. }
                | RuntimeEvent::AssistantThinkingStart { .. }
                | RuntimeEvent::AssistantThinkingDelta { .. }
                | RuntimeEvent::AssistantThinkingEnd { .. }
                | RuntimeEvent::ToolExecutionStart { .. }
                | RuntimeEvent::ToolExecutionUpdate { .. }
                | RuntimeEvent::ToolExecutionEnd { .. }
                | RuntimeEvent::AssistantUsageUpdate { .. }
        );
        // Stamp before buffering so live delivery and reconnect replay share the same clock.
        if event.timestamp_ms.is_none()
            && matches!(
                &event.event,
                RuntimeEvent::UserMessageStart { .. }
                    | RuntimeEvent::AssistantMessageStart { .. }
                    | RuntimeEvent::AssistantThinkingStart { .. }
                    | RuntimeEvent::AssistantThinkingDelta { .. }
                    | RuntimeEvent::AssistantThinkingEnd { .. }
            )
        {
            event.timestamp_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .and_then(|duration| i64::try_from(duration.as_millis()).ok());
        }
        // Measure the envelope's serialized bytes outside the global replay lock;
        // `SequencedRuntimeEvent` inserts `"sequence":<n>,` right after the opening `{`.
        let mut envelope_size = PayloadSize::default();
        let envelope_bytes = if serde_json::to_writer(&mut envelope_size, &event).is_ok() {
            Some(envelope_size.0)
        } else {
            None
        };
        let (sequenced, payload_bytes) = {
            let mut replay = self
                .replay
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if !is_open() {
                return;
            }
            // A projection-only event belongs to the current public cut but
            // cannot consume a sequence: Web receivers index a contiguous queue.
            let sequence = if projection_only {
                self.latest_sequence()
            } else {
                self.sequence.fetch_add(1, Ordering::AcqRel) + 1
            };
            let bytes = match envelope_bytes {
                Some(base) => base.saturating_add(12 + decimal_digits(sequence)),
                None => usize::MAX,
            };
            // One allocation is shared by replay, the web queue and every reader.
            let sequenced = Arc::new(SequencedRuntimeEvent { sequence, event });
            observe(&sequenced);
            if !projection_only {
                // Publish under the same lock so concurrent sessions keep sequence order.
                self.streams
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .publish(&sequenced, bytes);
                let mut queue = self
                    .web_queue
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                queue.latest_sequence = sequence;
                queue.observe_chat_queue(&sequenced);
                if queue.enabled {
                    // Events above the replay limit leave a gap; the live queue has its own limit.
                    if bytes > WEB_EVENT_REPLAY_MAX_BYTES {
                        replay.clear();
                    } else {
                        while replay.events.len() >= WEB_EVENT_REPLAY_CAPACITY
                            || replay.bytes.saturating_add(bytes) > WEB_EVENT_REPLAY_MAX_BYTES
                        {
                            let Some((_, evicted_bytes)) = replay.events.pop_front() else {
                                break;
                            };
                            replay.bytes -= evicted_bytes;
                        }
                        replay.bytes += bytes;
                        replay.events.push_back((Arc::clone(&sequenced), bytes));
                    }
                    if self.web_sender.receiver_count() == 0 || bytes > WEB_EVENT_CHANNEL_MAX_BYTES
                    {
                        queue.buffer.clear();
                    } else {
                        while queue.buffer.events.len() >= WEB_EVENT_CHANNEL_CAPACITY
                            || queue.buffer.bytes.saturating_add(bytes)
                                > WEB_EVENT_CHANNEL_MAX_BYTES
                        {
                            let Some((_, evicted_bytes)) = queue.buffer.events.pop_front() else {
                                break;
                            };
                            queue.buffer.bytes -= evicted_bytes;
                        }
                        queue.buffer.bytes += bytes;
                        queue
                            .buffer
                            .events
                            .push_back((Arc::clone(&sequenced), bytes));
                    }
                    let _ = self.web_sender.send(());
                }
            }
            (sequenced, bytes)
        };
        if let Some((event_type, detail)) = traceable_runtime_event(&sequenced.event.event) {
            runtime_trace(
                "event.publish",
                sequenced.event.session_key.as_deref(),
                None,
                json!({
                    "sequence": sequenced.sequence,
                    "payloadBytes": payload_bytes,
                    "event": event_type,
                    "eventDetail": detail,
                }),
            );
        }
    }
}

pub trait RuntimeEventSink: Clone + Send + Sync + 'static {
    fn send(&self, event: RuntimeEvent);

    fn send_user_message_start(&self, generation: u64, text: String, _content: serde_json::Value) {
        self.send(RuntimeEvent::UserMessageStart { generation, text });
    }

    fn send_at(&self, event: RuntimeEvent, _timestamp_ms: i64) {
        self.send(event);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::token_usage::TokenUsage;

    #[test]
    fn runtime_event_has_stable_chat_shape() {
        let event = RuntimeEvent::AssistantMessageEnd {
            generation: 7,
            stop_reason: Some("stop".to_owned()),
            error_message: None,
            usage: Some(TokenUsage {
                input: 10,
                output: 5,
                cache_read: 20,
                cache_write: 2,
                total: 37,
                cost: Some(0.01),
            }),
        };

        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "type": "assistant_message_end",
                "generation": 7,
                "stopReason": "stop",
                "errorMessage": null,
                "usage": {
                    "input": 10,
                    "output": 5,
                    "cacheRead": 20,
                    "cacheWrite": 2,
                    "total": 37,
                    "cost": 0.01
                }
            })
        );
    }

    #[test]
    fn session_envelope_keeps_routing_metadata_and_event_shape() {
        let envelope = RuntimeEventEnvelope::session(
            "chat-1".to_owned(),
            "project-1".to_owned(),
            RuntimeEvent::AssistantTextDelta {
                generation: 4,
                delta: "hello".to_owned(),
            },
        );

        assert_eq!(
            serde_json::to_value(envelope).unwrap(),
            serde_json::json!({
                "sessionKey": "chat-1",
                "projectId": "project-1",
                "type": "assistant_text_delta",
                "generation": 4,
                "delta": "hello"
            })
        );
    }

    #[test]
    fn raw_rpc_event_keeps_runtime_foundation_contract() {
        let event = RuntimeEvent::RpcMessage {
            generation: 8,
            message: serde_json::json!({ "type": "queue_update" }),
        };

        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "type": "rpc_message",
                "generation": 8,
                "message": { "type": "queue_update" }
            })
        );
    }

    #[test]
    fn tool_execution_event_keeps_frontend_field_names() {
        let event = RuntimeEvent::ToolExecutionEnd {
            generation: 9,
            tool_call_id: "call-1".to_owned(),
            tool_name: "bash".to_owned(),
            result: serde_json::json!({ "content": [] }),
            is_error: false,
        };

        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "type": "tool_execution_end",
                "generation": 9,
                "toolCallId": "call-1",
                "toolName": "bash",
                "result": { "content": [] },
                "isError": false
            })
        );
    }

    #[tokio::test]
    async fn web_subscribers_share_one_ordered_event_stream() {
        let bus = RuntimeEventBus::default();
        let mut first = bus.subscribe_web();
        let mut second = bus.subscribe_web();

        bus.send(RuntimeEventEnvelope::session(
            "chat-1".to_owned(),
            "project-1".to_owned(),
            RuntimeEvent::AssistantTextSnapshot {
                generation: 1,
                text: "hello".to_owned(),
            },
        ));

        let first_event = first.recv().await.unwrap();
        let second_event = second.recv().await.unwrap();
        assert_eq!(first_event.sequence, 1);
        assert_eq!(second_event.sequence, 1);
        assert_eq!(first_event.event.session_key.as_deref(), Some("chat-1"));
        assert_eq!(second_event.event.project_id.as_deref(), Some("project-1"));

        let replay = bus.replay_after(0).unwrap();
        assert_eq!(replay.len(), 1);
        assert_eq!(replay[0].sequence, 1);
        assert_eq!(bus.latest_sequence(), 1);
    }

    #[test]
    fn thinking_events_are_timestamped_for_the_observer() {
        let bus = RuntimeEventBus::default();
        for event in [
            RuntimeEvent::AssistantThinkingStart { generation: 1 },
            RuntimeEvent::AssistantThinkingEnd { generation: 1 },
        ] {
            bus.send_observed(
                RuntimeEventEnvelope::global(event),
                || true,
                |event| {
                    assert!(event.event.timestamp_ms.unwrap() > 0);
                },
            );
        }
    }

    #[test]
    fn thinking_publication_preserves_existing_timestamps() {
        let bus = RuntimeEventBus::default();
        let mut event = RuntimeEventEnvelope::session(
            "chat-1".to_owned(),
            "project-1".to_owned(),
            RuntimeEvent::AssistantThinkingDelta {
                generation: 1,
                delta: "thinking".to_owned(),
            },
        );
        event.timestamp_ms = Some(1_000);
        bus.send_observed(
            event,
            || true,
            |event| {
                assert_eq!(event.event.timestamp_ms, Some(1_000));
            },
        );
    }

    #[test]
    fn replay_reports_a_gap_after_buffer_eviction() {
        let bus = RuntimeEventBus::default();
        // Send one event past the replay window plus one more, so sequences 1 and 2
        // are both evicted and a client that last saw sequence 1 has a real gap.
        for generation in 0..=(WEB_EVENT_REPLAY_CAPACITY as u64 + 1) {
            bus.send(RuntimeEventEnvelope::global(
                RuntimeEvent::AssistantMessageEnd {
                    generation,
                    stop_reason: Some("stop".to_owned()),
                    error_message: None,
                    usage: None,
                },
            ));
        }

        assert!(bus.replay_after(1).is_none());
        let latest = bus.latest_sequence();
        let replay = bus.replay_after(latest.saturating_sub(1)).unwrap();
        assert_eq!(replay.len(), 1);
        assert_eq!(replay[0].sequence, latest);
    }

    #[test]
    fn concurrent_publishers_keep_replay_and_broadcast_sequence_order() {
        let bus = RuntimeEventBus::default();
        let mut subscriber = bus.subscribe_web();
        std::thread::scope(|scope| {
            for _ in 0..4 {
                let bus = bus.clone();
                scope.spawn(move || {
                    for generation in 0..64 {
                        bus.send(RuntimeEventEnvelope::global(
                            RuntimeEvent::AssistantTextSnapshot {
                                generation,
                                text: "x".to_owned(),
                            },
                        ));
                    }
                });
            }
        });
        let replay = bus.replay_after(0).unwrap();
        assert_eq!(replay.len(), 256);
        for (index, event) in replay.iter().enumerate() {
            assert_eq!(event.sequence, index as u64 + 1);
            assert_eq!(subscriber.try_recv().unwrap().sequence, event.sequence);
        }
    }

    #[test]
    fn replay_evicts_large_payloads_by_bytes_before_reaching_event_count_limit() {
        let bus = RuntimeEventBus::default();
        for generation in 0..5 {
            bus.send(RuntimeEventEnvelope::global(
                RuntimeEvent::AssistantTextSnapshot {
                    generation,
                    text: "x".repeat(WEB_EVENT_REPLAY_MAX_BYTES / 4),
                },
            ));
        }
        let replay = bus.replay.lock().unwrap();
        assert!(replay.bytes <= WEB_EVENT_REPLAY_MAX_BYTES);
        assert!(replay.events.len() < 5);
        drop(replay);
        assert!(bus.replay_after(1).is_none());
        assert_eq!(bus.replay_after(4).unwrap()[0].sequence, 5);
    }

    #[tokio::test]
    async fn oversized_event_is_delivered_live_but_requires_replay_resync() {
        let bus = RuntimeEventBus::default();
        bus.send(RuntimeEventEnvelope::global(
            RuntimeEvent::AssistantMessageStart { generation: 1 },
        ));
        let mut subscriber = bus.subscribe_web();
        bus.send(RuntimeEventEnvelope::global(
            RuntimeEvent::AssistantTextSnapshot {
                generation: 1,
                text: "x".repeat(WEB_EVENT_REPLAY_MAX_BYTES + 1),
            },
        ));
        assert_eq!(subscriber.recv().await.unwrap().sequence, 2);
        assert!(bus.replay_after(1).is_none());
        assert!(bus.replay_after(2).unwrap().is_empty());
        let replay = bus.replay.lock().unwrap();
        assert_eq!(replay.bytes, 0);
        assert!(replay.events.is_empty());
    }

    #[test]
    fn sequenced_event_serialization_flattens_routing_and_runtime_fields() {
        let event = SequencedRuntimeEvent {
            sequence: 42,
            event: RuntimeEventEnvelope::session(
                "chat-1".to_owned(),
                "project-1".to_owned(),
                RuntimeEvent::AssistantMessageEnd {
                    generation: 3,
                    stop_reason: Some("stop".to_owned()),
                    error_message: None,
                    usage: None,
                },
            ),
        };

        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "sequence": 42,
                "sessionKey": "chat-1",
                "projectId": "project-1",
                "type": "assistant_message_end",
                "generation": 3,
                "stopReason": "stop",
                "errorMessage": null,
                "usage": null
            })
        );
    }
}
