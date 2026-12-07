use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};

use crate::events::{
    PatchKind, PiProcessState, RuntimeEvent, RuntimeEventBus, RuntimeEventEnvelope,
    SequencedRuntimeEvent,
    turn_projection::{TurnLimits, TurnLive, TurnProjection},
};
use pilo_protocol::markers::STREAM_GUARD;
use serde_json::json;

use crate::{
    server_pi::SessionSnapshotReader,
    session_history::{
        RemoteTranscriptBase, SessionHistoryCache, TranscriptBase, empty_transcript_history,
        read_remote_transcript_history, read_transcript_history, record_remote_transcript_base,
        record_transcript_base,
    },
    transcript::{TranscriptSnapshot, TranscriptWindow},
};

#[derive(Clone, Copy)]
pub(super) enum PromptMode {
    Idle,
    Steer,
    Queued,
}

pub(super) struct PromptStart {
    pub(super) generation: u64,
    pub(super) path: Option<String>,
    pub(super) id: Option<String>,
    pub(super) mode: PromptMode,
}

pub(super) struct SessionTurn {
    session_key: String,
    pub(super) closed: Arc<AtomicBool>,
    enabled: bool,
    in_memory: bool,
    track_started_draft: bool,
    pub(super) auto_title: Mutex<super::auto_title::AutoTitle>,
    pub(super) history_reply: Mutex<Option<super::transcript::HistoryReply>>,
    pub(super) history_rpc: tokio::sync::Mutex<()>,
    may_be_unwritten: AtomicBool,
    remote: Option<SessionSnapshotReader>,
    state: Mutex<TurnState>,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartedDraft {
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    started_at: Option<i64>,
}

enum TurnBase {
    Local(Arc<TranscriptBase>),
    Remote(RemoteTranscriptBase),
    /// Pi had not written the new session file yet, so the turn starts on an empty prefix.
    Unwritten,
    InMemory,
}

impl TurnBase {
    fn size(&self) -> u64 {
        match self {
            Self::Local(base) => base.size,
            Self::Remote(base) => base.size(),
            Self::Unwritten | Self::InMemory => 0,
        }
    }
}

/// Whether a session read failed because the file does not exist (yet); the
/// Server reports the I/O error text, which ends with the OS error code.
fn unwritten_session_error(error: &str) -> bool {
    error.ends_with("(os error 2)")
}

async fn local_session_unwritten(path: &str) -> bool {
    matches!(
        tokio::fs::metadata(path).await,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    )
}

fn elapsed_ms(started_at: Option<(i64, Instant)>) -> Option<u64> {
    started_at.and_then(|(_, instant)| u64::try_from(instant.elapsed().as_millis()).ok())
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ExpectedUser {
    Initial(Option<String>),
    Steer(Option<String>),
    FollowUp(Option<String>),
}

impl ExpectedUser {
    fn id(&self) -> Option<&str> {
        match self {
            Self::Initial(id) | Self::Steer(id) | Self::FollowUp(id) => id.as_deref(),
        }
    }
}

struct TurnState {
    base: Option<Arc<TurnBase>>,
    projection: TurnProjection,
    generation: u64,
    turn_id: Option<u64>,
    sequence: u64,
    revision: u64,
    history_revision: u64,
    running: bool,
    started_at: Option<(i64, Instant)>,
    abort_unconfirmed: bool,
    awaiting_agent_start: bool,
    step_has_output: bool,
    last_text_snapshot: String,
    expected_users: VecDeque<ExpectedUser>,
    prompt_id: Option<String>,
    started_draft: Option<StartedDraft>,
}

#[derive(Clone, Copy)]
struct PatchCut {
    generation: u64,
    turn_id: Option<u64>,
    started_at: Option<(i64, Instant)>,
    abort_unconfirmed: bool,
    truncated: bool,
}

impl TurnState {
    fn patch_cut(&self) -> PatchCut {
        PatchCut {
            generation: self.generation,
            turn_id: self.turn_id,
            started_at: self.started_at,
            abort_unconfirmed: self.abort_unconfirmed,
            truncated: matches!(self.projection.snapshot().live, TurnLive::Truncated),
        }
    }

    fn idle(&self) -> bool {
        matches!(self.projection.snapshot().live, TurnLive::Idle)
    }

    fn active(&self) -> bool {
        matches!(self.projection.snapshot().live, TurnLive::Active { .. })
    }

    fn reset(&mut self) {
        self.base = None;
        self.projection.settle();
        self.running = false;
        self.started_at = None;
        self.abort_unconfirmed = false;
        self.awaiting_agent_start = false;
        self.step_has_output = false;
        self.last_text_snapshot.clear();
        self.expected_users.clear();
        self.prompt_id = None;
        self.revision = self.revision.wrapping_add(1);
        self.history_revision = self.history_revision.wrapping_add(1);
    }

    fn generation(&mut self, generation: u64) -> bool {
        if generation < self.generation {
            return false;
        }
        if generation > self.generation {
            self.reset();
            self.started_draft = None;
            self.generation = generation;
        }
        true
    }

    fn take_expected_user(&mut self) -> Option<ExpectedUser> {
        let index = self
            .expected_users
            .iter()
            .position(|pending| matches!(pending, ExpectedUser::Initial(_)))
            .or_else(|| {
                self.expected_users
                    .iter()
                    .position(|pending| matches!(pending, ExpectedUser::Steer(_)))
            })
            .or_else(|| {
                self.expected_users
                    .iter()
                    .position(|pending| matches!(pending, ExpectedUser::FollowUp(_)))
            })?;
        self.expected_users.remove(index)
    }

    fn cancel_user(&mut self, id: Option<&str>) {
        if let Some(index) = self
            .expected_users
            .iter()
            .position(|pending| pending.id() == id)
        {
            self.expected_users.remove(index);
        }
    }

    fn cancel_queued(&mut self) {
        self.expected_users
            .retain(|pending| matches!(pending, ExpectedUser::Initial(_)));
    }
}

impl SessionTurn {
    fn channel_version(&self, events: &RuntimeEventBus) -> u64 {
        events
            .sessions()
            .get(&self.session_key)
            .map_or(0, |channel| channel.version())
    }

    fn publish_change(
        &self,
        events: &RuntimeEventBus,
        state: &mut TurnState,
        before: PatchCut,
        observed: Option<(&RuntimeEventEnvelope, bool)>,
    ) {
        let live = state.projection.snapshot().live;
        let reattached = observed.is_some_and(|(envelope, _)| {
            matches!(
                &envelope.event,
                RuntimeEvent::PiReattached { active: true, .. }
            )
        });
        let replaced = before.generation != state.generation || reattached;
        state.turn_id = if matches!(live, TurnLive::Idle) {
            None
        } else if let Some(id) = before.turn_id.filter(|_| !replaced) {
            Some(id)
        } else {
            // The channel's version floor survives Pi process and channel replacement.
            Some(events.sessions().channel(&self.session_key).version() + 1)
        };
        let mut ops = Vec::new();
        if replaced || before.turn_id.is_none() {
            let turn = match &live {
                TurnLive::Active { events } => {
                    let mut turn = json!({
                        "turnId": state.turn_id,
                        "generation": state.generation,
                        "events": events,
                    });
                    if let Some((started_at, _)) = state.started_at {
                        turn["startedAtMs"] = json!(started_at);
                    }
                    if let Some(images) = state.projection.user_images() {
                        turn["userImages"] = json!(images);
                    }
                    Some(turn)
                }
                _ => None,
            };
            if let Some(id) = before.turn_id {
                ops.push(json!({ "op": "replace_tail", "fromTurnId": id, "turns": turn.into_iter().collect::<Vec<_>>() }));
            } else if let Some(turn) = turn {
                ops.push(json!({ "op": "append_turn", "turn": turn }));
            }
        } else if let Some(id) = before.turn_id {
            let mut fields = serde_json::Map::new();
            if let Some((envelope, retained)) = observed {
                let settled = matches!(
                    envelope.event,
                    RuntimeEvent::AssistantMessageEnd { .. }
                        | RuntimeEvent::PiReattached { active: false, .. }
                        | RuntimeEvent::RuntimeError { .. }
                        | RuntimeEvent::ProcessState {
                            state: PiProcessState::Stopped | PiProcessState::Failed,
                            ..
                        }
                );
                if settled {
                    fields.insert("settled".into(), json!(envelope.event));
                } else if retained {
                    fields.insert("events".into(), json!([envelope.event]));
                    if !envelope.images.is_empty()
                        && let Some(images) = state.projection.user_images()
                        && let Some(last) = images.last()
                    {
                        fields.insert("userImages".into(), json!([last]));
                    }
                }
                if (settled || retained)
                    && let Some(timestamp) = envelope.timestamp_ms
                {
                    fields.insert("timestampMs".into(), json!(timestamp));
                }
            }
            if state.turn_id.is_none() && !fields.contains_key("settled") {
                ops.push(json!({ "op": "replace_tail", "fromTurnId": id, "turns": [] }));
            } else {
                if before.started_at != state.started_at {
                    fields.insert(
                        "liveStartedAtMs".into(),
                        json!(state.started_at.map(|(ms, _)| ms)),
                    );
                }
                if before.started_at != state.started_at || fields.contains_key("settled") {
                    let started_at = if fields.contains_key("settled") {
                        before.started_at
                    } else {
                        state.started_at
                    };
                    fields.insert("liveElapsedMs".into(), json!(elapsed_ms(started_at)));
                }
                if before.abort_unconfirmed != state.abort_unconfirmed {
                    fields.insert("abortUnconfirmed".into(), json!(state.abort_unconfirmed));
                }
                if !fields.is_empty() {
                    ops.push(json!({ "op": "update_turn", "turnId": id, "fields": fields }));
                }
            }
        }
        if matches!(live, TurnLive::Truncated)
            && (!before.truncated || replaced || before.turn_id.is_none())
        {
            ops.push(json!({ "op": "truncate", "turnId": state.turn_id }));
        }
        if !ops.is_empty() {
            let live = match live {
                TurnLive::Idle => "idle",
                TurnLive::Active { .. } => "active",
                TurnLive::Truncated => "truncated",
            };
            events.sessions().publish_with_state(
                &self.session_key,
                PatchKind::Transcript,
                json!({ "ops": ops }),
                json!({ "generation": state.generation, "turnId": state.turn_id, "live": live }),
            );
        }
    }

    pub(super) async fn snapshot(
        &self,
        events: &RuntimeEventBus,
        session_key: &str,
        path: Option<String>,
        window: TranscriptWindow,
        history_cache: &tokio::sync::Mutex<SessionHistoryCache>,
        project_id: &str,
    ) -> Result<TranscriptSnapshot, String> {
        let Some(reader) = &self.remote else {
            return self
                .snapshot_with_reader(events, session_key, window, |base| {
                    let path = path.clone();
                    async move {
                        match (path, base) {
                            (Some(path), base) => {
                                let unanchored = base.is_none();
                                let result = read_transcript_history(
                                    path.clone(),
                                    base,
                                    window,
                                    history_cache,
                                    project_id,
                                )
                                .await;
                                if result.is_ok() {
                                    self.mark_persisted();
                                } else if unanchored
                                    && self.may_be_unwritten.load(Ordering::Acquire)
                                    && local_session_unwritten(&path).await
                                {
                                    return empty_transcript_history(window);
                                }
                                result
                            }
                            (None, None) => empty_transcript_history(window),
                            (None, Some(_)) => Err("transcript source is unavailable".to_owned()),
                        }
                    }
                })
                .await;
        };
        self.snapshot_with_source(events, session_key, window, |base| {
            let path = path.clone();
            async move {
                match (path, base.as_deref()) {
                    (Some(path), base) => {
                        let base = match base {
                            Some(TurnBase::Remote(base)) => Some(base),
                            Some(TurnBase::Unwritten) => return empty_transcript_history(window),
                            None => None,
                            _ => return Err("transcript source has changed".to_owned()),
                        };
                        let client = reader
                            .server_client()
                            .ok_or_else(|| "transcript source is unavailable".to_owned())?;
                        let result = read_remote_transcript_history(
                            &client,
                            project_id,
                            &path,
                            base,
                            window,
                            history_cache,
                        )
                        .await;
                        match result {
                            Err(error)
                                if base.is_none()
                                    && self.may_be_unwritten.load(Ordering::Acquire)
                                    && unwritten_session_error(&error) =>
                            {
                                empty_transcript_history(window)
                            }
                            Ok(history) => {
                                self.mark_persisted();
                                Ok(history)
                            }
                            Err(error) => Err(error),
                        }
                    }
                    (None, None) => empty_transcript_history(window),
                    (None, Some(_)) => Err("transcript source is unavailable".to_owned()),
                }
            }
        })
        .await
    }

    async fn snapshot_with_reader<
        F: std::future::Future<Output = Result<serde_json::Value, String>>,
    >(
        &self,
        events: &RuntimeEventBus,
        session_key: &str,
        window: TranscriptWindow,
        mut read: impl FnMut(Option<Arc<TranscriptBase>>) -> F,
    ) -> Result<TranscriptSnapshot, String> {
        self.snapshot_with_source(events, session_key, window, |base| {
            let read = match base.as_deref() {
                Some(TurnBase::Local(base)) => Ok(Some(read(Some(Arc::clone(base))))),
                Some(TurnBase::Unwritten) => Ok(None),
                None => Ok(Some(read(None))),
                _ => Err("transcript source has changed".to_owned()),
            };
            async move {
                match read? {
                    Some(read) => read.await,
                    None => empty_transcript_history(window),
                }
            }
        })
        .await
    }

    pub(super) async fn snapshot_in_memory<
        F: std::future::Future<Output = Result<serde_json::Value, String>>,
    >(
        &self,
        events: &RuntimeEventBus,
        session_key: &str,
        window: TranscriptWindow,
        mut read: impl FnMut() -> F,
    ) -> Result<TranscriptSnapshot, String> {
        self.snapshot_with_source(events, session_key, window, |_| read())
            .await
    }

    async fn snapshot_with_source<
        F: std::future::Future<Output = Result<serde_json::Value, String>>,
    >(
        &self,
        events: &RuntimeEventBus,
        session_key: &str,
        window: TranscriptWindow,
        mut read: impl FnMut(Option<Arc<TurnBase>>) -> F,
    ) -> Result<TranscriptSnapshot, String> {
        for attempt in 0..3 {
            let (
                projection,
                user_images,
                base,
                generation,
                turn_id,
                revision,
                history_revision,
                event_sequence,
                version,
                started_at,
                abort_unconfirmed,
            ) = events.with_publish_lock(|| {
                let state = self
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                (
                    state.projection.snapshot(),
                    state.projection.user_images(),
                    state.base.clone(),
                    state.generation,
                    state.turn_id,
                    state.revision,
                    state.history_revision,
                    events.latest_sequence(),
                    self.channel_version(events),
                    state.started_at,
                    state.abort_unconfirmed,
                )
            });
            let mut live = projection.live;
            let history = if self.in_memory {
                let result = read(base.clone()).await;
                if !events.with_publish_lock(|| {
                    let state = self
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    state.generation == generation
                        && state.turn_id == turn_id
                        && state.history_revision == history_revision
                }) {
                    continue;
                }
                result?
            } else if matches!(live, TurnLive::Truncated) {
                empty_transcript_history(window)?
            } else {
                let result = read(base.clone()).await;
                if matches!(live, TurnLive::Idle)
                    && !events.with_publish_lock(|| {
                        let state = self
                            .state
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        state.generation == generation && state.revision == revision
                    })
                {
                    continue;
                }
                match result {
                    Ok(history) => history,
                    Err(_) if matches!(live, TurnLive::Idle) && attempt < 2 => continue,
                    Err(_) => {
                        if let Some(base) = &base
                            && events.with_publish_lock(|| {
                                let mut state = self
                                    .state
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                                if state
                                    .base
                                    .as_ref()
                                    .is_some_and(|current| Arc::ptr_eq(current, base))
                                    && !self.closed.load(Ordering::Acquire)
                                {
                                    let before = state.patch_cut();
                                    state.projection.truncate();
                                    state.revision = state.revision.wrapping_add(1);
                                    self.publish_change(events, &mut state, before, None);
                                    true
                                } else {
                                    false
                                }
                            })
                        {
                            continue;
                        }
                        live = TurnLive::Truncated;
                        empty_transcript_history(window)?
                    }
                }
            };
            let live_started_at_ms = started_at
                .filter(|_| matches!(live, TurnLive::Active { .. }))
                .map(|(timestamp, _)| timestamp);
            // A truncated turn can still have a known start, e.g. a queued user echo.
            let live_elapsed_ms =
                elapsed_ms(started_at.filter(|_| !matches!(live, TurnLive::Idle)));
            return Ok(TranscriptSnapshot {
                version,
                event_sequence,
                session_key: session_key.to_owned(),
                generation,
                turn_id,
                history,
                live_started_at_ms,
                live_elapsed_ms,
                abort_unconfirmed,
                live_user_images: if matches!(live, TurnLive::Active { .. }) {
                    user_images
                } else {
                    None
                },
                live,
            });
        }
        Err("session changed while transcript was being read; retry the snapshot".to_owned())
    }

    pub(super) fn new(session_key: &str, enabled: bool) -> Self {
        let mut projection = TurnProjection::new(TurnLimits {
            max_events: 2048,
            max_bytes: 16 * 1024 * 1024,
        });
        if !enabled {
            projection.truncate();
        }
        Self {
            session_key: session_key.to_owned(),
            closed: Arc::default(),
            enabled,
            in_memory: false,
            track_started_draft: false,
            auto_title: Mutex::default(),
            history_reply: Mutex::default(),
            history_rpc: tokio::sync::Mutex::default(),
            may_be_unwritten: AtomicBool::new(false),
            remote: None,
            state: Mutex::new(TurnState {
                base: None,
                projection,
                generation: 0,
                turn_id: None,
                sequence: 0,
                revision: 0,
                history_revision: 0,
                running: false,
                started_at: None,
                abort_unconfirmed: false,
                awaiting_agent_start: false,
                step_has_output: false,
                last_text_snapshot: String::new(),
                expected_users: VecDeque::new(),
                prompt_id: None,
                started_draft: None,
            }),
        }
    }

    pub(super) fn new_in_memory(session_key: &str) -> Self {
        Self {
            in_memory: true,
            ..Self::new(session_key, true)
        }
    }

    pub(super) fn new_remote(session_key: &str, reader: SessionSnapshotReader) -> Self {
        Self {
            remote: Some(reader),
            ..Self::new(session_key, true)
        }
    }

    pub(super) fn allow_unwritten(mut self) -> Self {
        self.track_started_draft = true;
        self.may_be_unwritten.store(true, Ordering::Release);
        self
    }

    pub(super) fn started_draft(&self, generation: u64) -> Option<StartedDraft> {
        if !self.track_started_draft {
            return None;
        }
        let state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if generation != state.generation {
            return None;
        }
        state.started_draft.clone()
    }

    pub(super) fn mark_persisted(&self) {
        self.may_be_unwritten.store(false, Ordering::Release);
    }

    pub(super) async fn send_prompt<F: std::future::Future<Output = Result<(), String>>>(
        &self,
        events: &RuntimeEventBus,
        start: PromptStart,
        send: impl FnOnce() -> F,
    ) -> Result<(), String> {
        self.prepare_prompt(
            events,
            start.generation,
            start.path,
            start.id.clone(),
            start.mode,
        )
        .await;
        let result = send().await;
        if result.is_err() {
            self.prompt_failed(events, start.id.as_deref());
        }
        result
    }

    async fn prepare_prompt(
        &self,
        events: &RuntimeEventBus,
        generation: u64,
        path: Option<String>,
        prompt_id: Option<String>,
        mode: PromptMode,
    ) {
        self.prepare_prompt_with_base(events, generation, prompt_id, mode, || async {
            match (path, &self.remote) {
                _ if self.in_memory => Some(TurnBase::InMemory),
                (Some(path), Some(reader)) => match reader.server_client() {
                    // A slow or unavailable history probe must not block sending a prompt.
                    Some(client) => match tokio::time::timeout(
                        std::time::Duration::from_secs(2),
                        record_remote_transcript_base(&client, path),
                    )
                    .await
                    {
                        Ok(Ok(base)) => Some(TurnBase::Remote(base)),
                        Ok(Err(error))
                            if self.may_be_unwritten.load(Ordering::Acquire)
                                && unwritten_session_error(&error) =>
                        {
                            Some(TurnBase::Unwritten)
                        }
                        _ => None,
                    },
                    None => None,
                },
                (Some(path), None) => {
                    if self.may_be_unwritten.load(Ordering::Acquire)
                        && local_session_unwritten(&path).await
                    {
                        Some(TurnBase::Unwritten)
                    } else {
                        tokio::task::spawn_blocking(move || record_transcript_base(path))
                            .await
                            .ok()
                            .flatten()
                            .map(TurnBase::Local)
                    }
                }
                (None, _) => self
                    .may_be_unwritten
                    .load(Ordering::Acquire)
                    .then_some(TurnBase::Unwritten),
            }
        })
        .await;
    }

    async fn prepare_prompt_with_base<F: std::future::Future<Output = Option<TurnBase>>>(
        &self,
        events: &RuntimeEventBus,
        generation: u64,
        prompt_id: Option<String>,
        mode: PromptMode,
        read_base: impl FnOnce() -> F,
    ) {
        let token = events.with_publish_lock(|| {
            if self.closed.load(Ordering::Acquire) {
                return None;
            }
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = state.patch_cut();
            if !state.generation(generation) {
                return None;
            }
            if !self.enabled {
                state.projection.truncate();
                self.publish_change(events, &mut state, before, None);
                return None;
            }
            if before.generation != generation {
                self.publish_change(events, &mut state, before, None);
            }
            match mode {
                PromptMode::Steer => {
                    if state.active() {
                        state
                            .expected_users
                            .push_back(ExpectedUser::Steer(prompt_id.clone()));
                    }
                    None
                }
                PromptMode::Queued => {
                    if state.active() {
                        state
                            .expected_users
                            .push_back(ExpectedUser::FollowUp(prompt_id.clone()));
                    }
                    None
                }
                PromptMode::Idle if state.idle() && !state.running => {
                    Some((state.generation, state.history_revision))
                }
                PromptMode::Idle => None,
            }
        });
        let Some(token) = token else {
            return;
        };
        let base = read_base().await;
        events.with_publish_lock(|| {
            if self.closed.load(Ordering::Acquire) {
                return;
            }
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if state.generation != token.0 {
                return;
            }
            let before = state.patch_cut();
            if state.history_revision != token.1 || !state.idle() || state.running {
                state.projection.truncate();
                state.prompt_id = prompt_id;
                self.publish_change(events, &mut state, before, None);
                return;
            }
            if let Some(base) = base.filter(|base| {
                !matches!(base, TurnBase::Unwritten)
                    || self.may_be_unwritten.load(Ordering::Acquire)
            }) {
                if !matches!(base, TurnBase::Unwritten) {
                    self.mark_persisted();
                }
                state.projection.begin(base.size());
                state.base = Some(Arc::new(base));
                state.awaiting_agent_start = true;
            } else {
                state.projection.truncate();
            }
            state
                .expected_users
                .push_back(ExpectedUser::Initial(prompt_id.clone()));
            state.prompt_id = prompt_id;
            state.revision = state.revision.wrapping_add(1);
            self.publish_change(events, &mut state, before, None);
        });
    }

    pub(super) fn prompt_failed(&self, events: &RuntimeEventBus, prompt_id: Option<&str>) {
        events.with_publish_lock(|| {
            if self.closed.load(Ordering::Acquire) {
                return;
            }
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if self.enabled && state.prompt_id.as_deref() == prompt_id && !state.running {
                let before = state.patch_cut();
                state.reset();
                self.publish_change(events, &mut state, before, None);
            } else {
                state.cancel_user(prompt_id);
            }
        });
    }

    pub(super) fn agent_start(&self, events: &RuntimeEventBus, generation: u64) {
        events.with_publish_lock(|| {
            if self.closed.load(Ordering::Acquire) {
                return;
            }
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = state.patch_cut();
            if !state.generation(generation) {
                return;
            }
            if !self.enabled || !state.awaiting_agent_start {
                state.projection.truncate();
            }
            state.awaiting_agent_start = false;
            state.running = true;
            state.abort_unconfirmed = false;
            state.revision = state.revision.wrapping_add(1);
            self.publish_change(events, &mut state, before, None);
        });
    }

    pub(super) fn close(&self, events: &RuntimeEventBus) {
        events.with_publish_lock(|| {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let before = state.patch_cut();
            if before.turn_id.is_some() {
                let outcome = RuntimeEventEnvelope::global(RuntimeEvent::ProcessState {
                    generation: state.generation,
                    state: PiProcessState::Stopped,
                });
                state.reset();
                self.publish_change(events, &mut state, before, Some((&outcome, false)));
            }
        });
    }

    // Called only inside RuntimeEventBus's sequence-assignment lock.
    pub(super) fn observe(&self, events: &RuntimeEventBus, sequenced: &SequencedRuntimeEvent) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.sequence = sequenced.sequence;
        state.revision = state.revision.wrapping_add(1);
        let event = &sequenced.event.event;
        let before = state.patch_cut();
        if let Some(generation) = event.generation()
            && !state.generation(generation)
        {
            return;
        }
        let retained = self.project_observed(&mut state, &sequenced.event);
        self.publish_change(
            events,
            &mut state,
            before,
            Some((&sequenced.event, retained)),
        );
    }

    fn project_observed(&self, state: &mut TurnState, envelope: &RuntimeEventEnvelope) -> bool {
        let event = &envelope.event;
        if let RuntimeEvent::ExtensionUiRequest { request, .. } = event
            && request.method == "setWidget"
            && request.widget_key.as_deref() == Some(STREAM_GUARD)
        {
            let status = request
                .widget_lines
                .as_ref()
                .and_then(|lines| lines.first());
            state.abort_unconfirmed = status.is_some_and(|status| status == "abort_unconfirmed");
            return false;
        }
        if !self.enabled {
            state.projection.truncate();
            return false;
        }
        match event {
            RuntimeEvent::PiReattached { active, .. } => {
                let abort_unconfirmed = state.abort_unconfirmed;
                state.reset();
                if *active {
                    state.abort_unconfirmed = abort_unconfirmed;
                    state.projection.truncate();
                }
                state.running = *active;
                return false;
            }
            RuntimeEvent::AssistantMessageEnd { .. } => {
                if !self.in_memory {
                    self.mark_persisted();
                }
                state.reset();
                return false;
            }
            RuntimeEvent::UserMessageStart { text, .. } => {
                if self.track_started_draft && state.started_draft.is_none() {
                    // Keep a bounded sidebar title even after this turn settles.
                    state.started_draft = Some(StartedDraft {
                        title: text.trim_start().chars().take(160).collect(),
                        started_at: envelope.timestamp_ms,
                    });
                }
                state.running = true;
                state.abort_unconfirmed = false;
                state.step_has_output = false;
                state.last_text_snapshot.clear();
                state.started_at = envelope.timestamp_ms.map(|ms| (ms, Instant::now()));
                if state.take_expected_user().is_none() {
                    state.projection.truncate();
                    return false;
                }
            }
            RuntimeEvent::AssistantMessageStart { .. } => {
                state.running = true;
                state.step_has_output = false;
                if !state.active() {
                    state.projection.truncate();
                    return false;
                }
                if state.started_at.is_none() {
                    state.started_at = envelope.timestamp_ms.map(|ms| (ms, Instant::now()));
                }
            }
            RuntimeEvent::AssistantTextSnapshot { text, .. } => {
                state.running = true;
                if text != &state.last_text_snapshot {
                    state.step_has_output = true;
                    state.last_text_snapshot.clone_from(text);
                }
                if !state.active() {
                    state.projection.truncate();
                    return false;
                }
            }
            RuntimeEvent::AssistantTextDelta { delta, .. }
            | RuntimeEvent::AssistantThinkingDelta { delta, .. } => {
                state.running = true;
                if !delta.is_empty() {
                    state.step_has_output = true;
                }
                if !state.active() {
                    state.projection.truncate();
                    return false;
                }
            }
            RuntimeEvent::AssistantThinkingStart { .. }
            | RuntimeEvent::AssistantThinkingEnd { .. }
            | RuntimeEvent::ToolExecutionStart { .. }
            | RuntimeEvent::ToolExecutionUpdate { .. }
            | RuntimeEvent::ToolExecutionEnd { .. } => {
                state.running = true;
                state.step_has_output = true;
                if !state.active() {
                    state.projection.truncate();
                    return false;
                }
            }
            RuntimeEvent::AutoRetryStart { .. } => {
                state.running = true;
                state.abort_unconfirmed = false;
                // Transient errors before any visible output (e.g. 503/429 with
                // empty content) leave no rolled-back content in the projection,
                // so accept the retry's next agent_start instead of truncating.
                if state.active() && !state.step_has_output {
                    state.awaiting_agent_start = true;
                } else {
                    state.projection.truncate();
                }
                return false;
            }
            RuntimeEvent::CompactionStart { .. } => {
                state.history_revision = state.history_revision.wrapping_add(1);
                return false;
            }
            RuntimeEvent::CompactionEnd {
                will_retry: true, ..
            } => {
                state.history_revision = state.history_revision.wrapping_add(1);
                if state.active() || state.running {
                    state.projection.truncate();
                }
                return false;
            }
            RuntimeEvent::CompactionEnd {
                will_retry: false,
                aborted: false,
                result: Some(_),
                ..
            } => {
                state.history_revision = state.history_revision.wrapping_add(1);
                state.step_has_output = false;
                state.last_text_snapshot.clear();
                state.started_at = None;
            }
            RuntimeEvent::CompactionEnd { .. } => {
                return false;
            }
            RuntimeEvent::RuntimeError { .. }
            | RuntimeEvent::ProcessState {
                state: PiProcessState::Failed | PiProcessState::Stopped,
                ..
            } => {
                state.history_revision = state.history_revision.wrapping_add(1);
                state.started_at = None;
                state.abort_unconfirmed = false;
                if state.active() {
                    state.projection.truncate();
                }
                return false;
            }
            RuntimeEvent::RpcMessage { message, .. }
                if message["type"] == "response"
                    && matches!(
                        message["command"].as_str(),
                        Some("prompt" | "steer" | "follow_up")
                    ) =>
            {
                let id = message.get("id").and_then(serde_json::Value::as_str);
                if message["success"] == false
                    || message
                        .pointer("/data/disposition")
                        .is_some_and(|value| value == "handled")
                {
                    if id == state.prompt_id.as_deref() {
                        if !state.running {
                            state.reset();
                            return false;
                        }
                        state.projection.truncate();
                    }
                    state.cancel_user(id);
                } else if message
                    .pointer("/data/disposition")
                    .is_some_and(|value| value == "queued")
                    && id == state.prompt_id.as_deref()
                {
                    state.projection.truncate();
                    state.cancel_user(id);
                }
            }
            RuntimeEvent::RpcMessage { message, .. }
                if message["type"] == "response"
                    && message["command"] == "clear_queue"
                    && message["success"] == true =>
            {
                state.cancel_queued();
            }
            _ => {}
        }
        if state.active() {
            if envelope.images.is_empty() {
                state.projection.push(event.clone());
            } else {
                state
                    .projection
                    .push_with_images(event.clone(), envelope.images.clone());
            }
            return state.active();
        }
        false
    }
}

#[cfg(test)]
#[path = "transcript_proof.rs"]
mod proof;

#[cfg(test)]
#[path = "turn_projection_tests.rs"]
mod tests;
