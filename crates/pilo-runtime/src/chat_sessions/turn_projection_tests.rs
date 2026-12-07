use std::{
    fs::OpenOptions,
    io::Write,
    path::PathBuf,
    sync::{
        Arc, Barrier, Mutex as StdMutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use serde_json::{Value, json};

use super::*;
use crate::{
    chat_sessions::event_sink::ChatEventSink,
    events::{
        EventBatch, EventQueueLimits, RuntimeEventEnvelope, RuntimeEventSink, RuntimeLogStream,
        SessionPatch, SyncResult,
    },
};

static FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

struct Jsonl(PathBuf);

impl Jsonl {
    fn new(bytes: &[u8]) -> Self {
        let path = std::env::temp_dir().join(format!(
            "pilo-turn-{}-{}.jsonl",
            std::process::id(),
            FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::write(&path, bytes).unwrap();
        Self(path)
    }

    fn path(&self) -> String {
        self.0.to_str().unwrap().to_owned()
    }
}

impl Drop for Jsonl {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(super) fn sink(local: bool) -> ChatEventSink {
    let turn = Arc::new(SessionTurn::new("session", local));
    let closed = Arc::clone(&turn.closed);
    ChatEventSink {
        events: RuntimeEventBus::default(),
        turn,
        session_key: "session".to_owned(),
        project_id: "project".to_owned(),
        control_reply: Arc::new(StdMutex::new(None)),
        initialization_stderr: Arc::new(StdMutex::new(String::new())),
        session_path: Arc::new(StdMutex::new(None)),
        no_session: false,
        draft: None,
        active_turn: Arc::new(AtomicBool::new(false)),
        compacting: Arc::new(AtomicBool::new(false)),
        pending_prompt_id: Arc::new(StdMutex::new(None)),
        closed,
        queues: Arc::default(),
        run_config_runtime: None,
    }
}

fn start(file: &Jsonl, mode: PromptMode) -> PromptStart {
    PromptStart {
        generation: 1,
        path: Some(file.path()),
        id: Some("prompt-1".to_owned()),
        mode,
    }
}

async fn prepare(sink: &ChatEventSink, file: &Jsonl) {
    sink.turn
        .send_prompt(&sink.events, start(file, PromptMode::Idle), || async {
            Ok(())
        })
        .await
        .unwrap();
}

fn live(sink: &ChatEventSink) -> TurnLive {
    sink.events
        .with_publish_lock(|| sink.turn.state.lock().unwrap().projection.snapshot().live)
}

fn user() -> RuntimeEvent {
    RuntimeEvent::UserMessageStart {
        generation: 1,
        text: "prompt".to_owned(),
    }
}
fn text(delta: &str) -> RuntimeEvent {
    RuntimeEvent::AssistantTextDelta {
        generation: 1,
        delta: delta.to_owned(),
    }
}
fn settled() -> RuntimeEvent {
    RuntimeEvent::AssistantMessageEnd {
        generation: 1,
        stop_reason: Some("stop".to_owned()),
        error_message: None,
        usage: None,
    }
}
fn agent_start(sink: &ChatEventSink) {
    sink.turn.agent_start(&sink.events, 1);
}

#[tokio::test]
async fn temporary_snapshot_recovers_completed_turn_after_patch_eviction() {
    let mut sink = sink(true);
    sink.turn = Arc::new(SessionTurn::new_in_memory(&sink.session_key));
    sink.closed = Arc::clone(&sink.turn.closed);
    sink.no_session = true;
    sink.turn
        .send_prompt(
            &sink.events,
            PromptStart {
                generation: 1,
                path: None,
                id: Some("temporary-prompt".into()),
                mode: PromptMode::Idle,
            },
            || async { Ok(()) },
        )
        .await
        .unwrap();
    agent_start(&sink);
    sink.send(user());
    sink.send(text("completed reply"));
    let channel = sink.events.sessions().get(&sink.session_key).unwrap();
    for _ in 0..300 {
        sink.events
            .sessions()
            .publish(&sink.session_key, PatchKind::Binding, json!({}));
    }
    assert!(matches!(channel.sync(0), SyncResult::Snapshot(_)));
    let mut reads = 0;
    let snapshot = sink
        .turn
        .snapshot_in_memory(
            &sink.events,
            &sink.session_key,
            TranscriptWindow::default(),
            || {
                reads += 1;
                if reads == 1 {
                    sink.send(settled());
                    return std::future::ready(empty_transcript_history(TranscriptWindow::default()));
                }
                std::future::ready(
                crate::session_history::project_temporary_history(
                    [br#"{"type":"message","id":"u","parentId":null,"message":{"role":"user","content":"prompt"}}
{"type":"message","id":"a","parentId":"u","message":{"role":"assistant","content":[{"type":"text","text":"completed reply"}],"stopReason":"stop"}}
"#.to_vec()],
                    TranscriptWindow::default(),
                    Some("a".into()),
                    false,
                ))
            },
        )
        .await
        .unwrap();
    assert_eq!(snapshot.version, channel.version());
    assert_eq!(reads, 2);
    assert_eq!(snapshot.live, TurnLive::Idle);
    let wire = json!(snapshot);
    assert_eq!(wire["history"]["history"]["events"][0]["text"], "prompt");
    assert_eq!(
        wire["history"]["history"]["events"][2]["delta"],
        "completed reply"
    );
    assert_eq!(
        wire["history"]["history"]["events"][3]["type"],
        "assistant_turn_end"
    );
}

fn patches(sink: &ChatEventSink, since: u64) -> Vec<Arc<SessionPatch>> {
    let SyncResult::Patches(patches) = sink
        .events
        .sessions()
        .get(&sink.session_key)
        .unwrap()
        .sync(since)
    else {
        panic!("expected retained patches");
    };
    patches
}

#[tokio::test]
async fn transcript_patches_append_update_and_settle_with_projected_metadata() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send_user_message_start(
        1,
        "prompt".into(),
        json!([{"type":"image","data":"AA==","mimeType":"image/png"}]),
    );
    let observed = [
        RuntimeEvent::AssistantMessageStart { generation: 1 },
        text("one"),
        text("two"),
        RuntimeEvent::ToolExecutionStart {
            generation: 1,
            tool_call_id: "t".into(),
            tool_name: "read".into(),
            args: json!({"path":"README.md"}),
        },
        RuntimeEvent::ToolExecutionUpdate {
            generation: 1,
            tool_call_id: "t".into(),
            tool_name: "read".into(),
            args: json!({}),
            partial_result: json!({"content":"partial"}),
        },
        RuntimeEvent::ToolExecutionEnd {
            generation: 1,
            tool_call_id: "t".into(),
            tool_name: "read".into(),
            result: json!({"content":"done"}),
            is_error: false,
        },
    ];
    for (index, event) in observed.iter().enumerate() {
        sink.send_at(event.clone(), 100 + index as i64);
    }
    sink.send_at(settled(), 110);

    let patches = patches(&sink, 0);
    assert_eq!(patches.len(), observed.len() + 3);
    assert!(
        patches
            .iter()
            .all(|patch| patch.kind == PatchKind::Transcript)
    );
    let id = patches[0].body["ops"][0]["turn"]["turnId"]
        .as_u64()
        .unwrap();
    assert_eq!(
        patches[0].body,
        json!({"ops":[{"op":"append_turn","turn":{"turnId":id,"generation":1,"events":[]}}]})
    );
    assert_eq!(
        patches[1].body["ops"][0]["fields"]["events"],
        json!([user()])
    );
    let images = &patches[1].body["ops"][0]["fields"]["userImages"][0];
    assert_eq!(images["userIndex"], 0);
    assert_eq!(images["images"][0]["mimeType"], "image/png");
    for (index, (patch, event)) in patches[2..].iter().zip(&observed).enumerate() {
        let op = &patch.body["ops"][0];
        assert_eq!(op["op"], "update_turn");
        assert_eq!(op["turnId"], id);
        assert_eq!(op["fields"]["events"], json!([event]));
        assert_eq!(op["fields"]["timestampMs"], 100 + index as i64);
    }
    let op = &patches.last().unwrap().body["ops"][0];
    assert_eq!(op["fields"]["settled"], json!(settled()));
    assert_eq!(op["fields"]["liveStartedAtMs"], Value::Null);
    assert!(op["fields"]["liveElapsedMs"].is_number());
    assert_eq!(
        sink.events
            .sessions()
            .get(&sink.session_key)
            .unwrap()
            .snapshot()
            .state[&PatchKind::Transcript],
        json!({"generation":1,"turnId":null,"live":"idle"})
    );
}

#[tokio::test]
async fn transcript_patches_replace_generations_and_invalidate_reattached_tails() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    let first = patches(&sink, 0).pop().unwrap();
    let first_id = first.body["ops"][0]["turn"]["turnId"].as_u64().unwrap();
    sink.send(RuntimeEvent::ProcessState {
        generation: 2,
        state: PiProcessState::Starting,
    });
    sink.send(text("stale"));
    let after_restart = patches(&sink, first.version);
    assert_eq!(after_restart.len(), 1);
    assert_eq!(
        after_restart[0].body,
        json!({"ops":[{"op":"replace_tail","fromTurnId":first_id,"turns":[]}]})
    );
    let mut next = start(&file, PromptMode::Idle);
    next.generation = 2;
    sink.turn
        .send_prompt(&sink.events, next, || async { Ok(()) })
        .await
        .unwrap();
    let next = patches(&sink, after_restart[0].version).pop().unwrap();
    let second_id = next.body["ops"][0]["turn"]["turnId"].as_u64().unwrap();
    assert!(second_id > first_id);
    sink.send(RuntimeEvent::PiReattached {
        generation: 2,
        active: true,
        compacting: false,
    });
    let reattached = patches(&sink, next.version).pop().unwrap();
    let third_id = reattached.body["ops"][1]["turnId"].as_u64().unwrap();
    assert!(third_id > second_id);
    assert_eq!(
        reattached.body,
        json!({"ops":[{"op":"replace_tail","fromTurnId":second_id,"turns":[]},{"op":"truncate","turnId":third_id}]})
    );
    let channel = sink.events.sessions().get(&sink.session_key).unwrap();
    let SyncResult::Snapshot(snapshot) = channel.sync(u64::MAX) else {
        panic!("expected a snapshot for an invalid cursor");
    };
    assert_eq!(snapshot.version, reattached.version);
    assert_eq!(
        snapshot.state[&PatchKind::Transcript],
        json!({"generation":2,"turnId":third_id,"live":"truncated"})
    );
}

#[tokio::test]
async fn transcript_patch_cut_includes_other_kinds_and_replays_events_after_the_read_started() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(text("before"));
    let other = sink
        .events
        .sessions()
        .publish(&sink.session_key, PatchKind::Binding, json!({}));
    let tool = RuntimeEvent::ToolExecutionStart {
        generation: 1,
        tool_call_id: "t".into(),
        tool_name: "read".into(),
        args: json!({}),
    };
    let cut = sink
        .turn
        .snapshot_with_reader(
            &sink.events,
            &sink.session_key,
            TranscriptWindow::default(),
            |_| async {
                sink.send(tool.clone());
                sink.send(text("after"));
                Ok(json!({}))
            },
        )
        .await
        .unwrap();
    let TurnLive::Active { events } = cut.live else {
        panic!("expected an active cut");
    };
    assert_eq!(cut.version, other.version);
    let later = patches(&sink, cut.version);
    assert_eq!(later.len(), 2);
    let mut reconstructed = events.iter().map(|event| json!(event)).collect::<Vec<_>>();
    for patch in &later {
        let op = &patch.body["ops"][0];
        assert_eq!(op["turnId"], json!(cut.turn_id));
        reconstructed.extend(op["fields"]["events"].as_array().unwrap().iter().cloned());
    }
    let head = sink
        .turn
        .snapshot_with_reader(
            &sink.events,
            &sink.session_key,
            TranscriptWindow::default(),
            |_| async { Ok(json!({})) },
        )
        .await
        .unwrap();
    assert_eq!(head.version, later.last().unwrap().version);
    assert_eq!(head.turn_id, cut.turn_id);
    assert_eq!(json!(head.live)["events"], json!(reconstructed));
}

#[tokio::test]
async fn failed_history_read_cuts_the_snapshot_at_its_truncation_patch() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    let before = patches(&sink, 0).pop().unwrap();
    let snapshot = sink
        .turn
        .snapshot_with_reader(
            &sink.events,
            &sink.session_key,
            TranscriptWindow::default(),
            |_| async { Err("history unavailable".to_owned()) },
        )
        .await
        .unwrap();
    let truncated = patches(&sink, before.version).pop().unwrap();
    assert_eq!(snapshot.version, truncated.version);
    assert_eq!(snapshot.live, TurnLive::Truncated);
    assert_eq!(
        truncated.body,
        json!({"ops":[{"op":"truncate","turnId":snapshot.turn_id}]})
    );
}

#[tokio::test]
async fn transcript_patches_stop_retaining_after_overflow_and_close_the_turn() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    let mut all = sink.events.sessions().subscribe_all();
    sink.send(text(&"x".repeat(64 * 1024)));
    let notice = all.try_recv().unwrap();
    assert!(notice.truncated);
    assert_eq!(notice.body, Value::Null);
    assert_eq!(
        patches(&sink, notice.version - 1)[0].version,
        notice.version
    );

    sink.send(text(&"x".repeat(16 * 1024 * 1024)));
    let truncate = all.try_recv().unwrap();
    assert_eq!(truncate.body["ops"][0]["op"], "truncate");
    assert_eq!(live(&sink), TurnLive::Truncated);
    sink.send(text("not retained"));
    assert!(all.try_recv().is_err());
    sink.closed.store(true, Ordering::Release);
    sink.turn.close(&sink.events);
    agent_start(&sink);
    let stop = all.try_recv().unwrap();
    assert_eq!(stop.body["ops"][0]["fields"]["settled"]["state"], "stopped");
    assert!(all.try_recv().is_err());
}

#[tokio::test]
async fn base_is_captured_before_the_prompt_writer_runs() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    sink.turn
        .send_prompt(&sink.events, start(&file, PromptMode::Idle), || async {
            let snapshot = sink.turn.state.lock().unwrap().projection.snapshot();
            assert_eq!(snapshot.base_size, Some(3));
            assert!(matches!(snapshot.live, TurnLive::Active { .. }));
            OpenOptions::new()
                .append(true)
                .open(&file.0)
                .unwrap()
                .write_all(b"{\"role\":\"user\"}\n")
                .unwrap();
            Ok(())
        })
        .await
        .unwrap();
    assert!(std::fs::metadata(&file.0).unwrap().len() > 3);
    assert_eq!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size,
        Some(3)
    );
}

#[tokio::test]
async fn concurrent_publishers_project_the_bus_sequence_order() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    let barrier = Arc::new(Barrier::new(8));
    let threads = (0..8)
        .map(|worker| {
            let sink = sink.clone();
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                for index in 0..32 {
                    sink.send(RuntimeEvent::AssistantTextSnapshot {
                        generation: 1,
                        text: format!("{worker}:{index}"),
                    });
                }
            })
        })
        .collect::<Vec<_>>();
    for thread in threads {
        thread.join().unwrap();
    }
    let replay = sink.events.replay_after(0).unwrap();
    let mut expected = TurnProjection::new(TurnLimits {
        max_events: 2048,
        max_bytes: 16 * 1024 * 1024,
    });
    assert!(expected.begin(3));
    for event in &replay {
        expected.push(event.event.event.clone());
    }
    sink.events.with_publish_lock(|| {
        let state = sink.turn.state.lock().unwrap();
        assert_eq!(state.projection.snapshot(), expected.snapshot());
        assert_eq!(state.sequence, replay.last().unwrap().sequence);
        assert_eq!(state.sequence, sink.events.latest_sequence());
    });
}

#[tokio::test]
async fn idle_events_leave_idle_and_do_not_poison_the_next_prompt() {
    let sink = sink(true);
    for event in [
        RuntimeEvent::ProcessState {
            generation: 1,
            state: PiProcessState::Running,
        },
        RuntimeEvent::RpcMessage {
            generation: 1,
            message: json!({"type": "response", "command": "get_state", "success": true}),
        },
        RuntimeEvent::RuntimeLog {
            generation: 1,
            stream: RuntimeLogStream::Stderr,
            message: "diagnostic".to_owned(),
        },
        RuntimeEvent::QueueUpdate {
            generation: 1,
            steering: vec![],
            follow_up: vec![],
        },
        RuntimeEvent::CompactionStart {
            generation: 1,
            reason: "manual".to_owned(),
        },
        RuntimeEvent::CompactionEnd {
            generation: 1,
            reason: "manual".to_owned(),
            result: None,
            aborted: false,
            will_retry: false,
            error_message: None,
        },
    ] {
        sink.send(event);
        assert_eq!(live(&sink), TurnLive::Idle);
    }
    let file = Jsonl::new(b"{}\n");
    prepare(&sink, &file).await;
    let TurnLive::Active { events } = live(&sink) else {
        panic!("next prompt must be active");
    };
    assert!(events.is_empty());
    sink.send(user());
    let TurnLive::Active { events } = live(&sink) else {
        panic!("prompt user echo must stay active");
    };
    assert_eq!(events.len(), 1);
}

#[tokio::test]
async fn prepare_prompt_tolerates_non_history_events_but_truncates_on_history_changes() {
    let file = Jsonl::new(b"{}\n");
    {
        let sink = sink(true);
        sink.turn
            .prepare_prompt_with_base(
                &sink.events,
                1,
                Some("prompt-non-history".to_owned()),
                PromptMode::Idle,
                || async {
                    // Non-history events advance sequence and revision while base is read.
                    sink.send(RuntimeEvent::RpcMessage {
                        generation: 1,
                        message: json!({"type": "response", "command": "get_state", "success": true}),
                    });
                    sink.send(RuntimeEvent::RuntimeLog {
                        generation: 1,
                        stream: RuntimeLogStream::Stderr,
                        message: "diagnostic".to_owned(),
                    });
                    sink.send(RuntimeEvent::QueueUpdate {
                        generation: 1,
                        steering: vec![],
                        follow_up: vec![],
                    });
                    record_transcript_base(file.path()).map(TurnBase::Local)
                },
            )
            .await;
        assert!(matches!(live(&sink), TurnLive::Active { .. }));
        agent_start(&sink);
        sink.send(user());
        assert!(matches!(live(&sink), TurnLive::Active { .. }));
    }

    for invalidating in [
        RuntimeEvent::CompactionStart {
            generation: 1,
            reason: "manual".to_owned(),
        },
        RuntimeEvent::RuntimeError {
            generation: 1,
            code: crate::events::RuntimeErrorCode::ProcessIo,
            message: "io failed".to_owned(),
        },
        RuntimeEvent::ProcessState {
            generation: 1,
            state: PiProcessState::Failed,
        },
        RuntimeEvent::ProcessState {
            generation: 1,
            state: PiProcessState::Stopped,
        },
    ] {
        let sink = sink(true);
        sink.turn
            .prepare_prompt_with_base(
                &sink.events,
                1,
                Some("prompt-history-changed".to_owned()),
                PromptMode::Idle,
                || async {
                    sink.send(invalidating);
                    record_transcript_base(file.path()).map(TurnBase::Local)
                },
            )
            .await;
        assert_eq!(live(&sink), TurnLive::Truncated);
    }
}

#[test]
fn autonomous_and_attached_turns_are_truncated() {
    for event in [
        user(),
        RuntimeEvent::AssistantMessageStart { generation: 1 },
        RuntimeEvent::PiReattached {
            generation: 1,
            active: true,
            compacting: false,
        },
    ] {
        let sink = sink(true);
        sink.send(event);
        assert_eq!(live(&sink), TurnLive::Truncated);
    }
    let sink = sink(true);
    agent_start(&sink);
    assert_eq!(live(&sink), TurnLive::Truncated);
}

#[tokio::test]
async fn unexpected_user_echoes_and_second_agent_runs_truncate() {
    let file = Jsonl::new(b"{}\n");
    for raw_restart in [false, true] {
        let sink = sink(true);
        prepare(&sink, &file).await;
        agent_start(&sink);
        sink.send(user());
        if raw_restart {
            agent_start(&sink);
        } else {
            sink.send(user());
        }
        assert_eq!(live(&sink), TurnLive::Truncated);
    }
}

#[tokio::test]
async fn queued_follow_up_echoes_remain_in_the_recorded_turn() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(text("before"));
    let mut follow_up = start(&file, PromptMode::Queued);
    follow_up.id = Some("follow-up-1".to_owned());
    sink.turn
        .send_prompt(&sink.events, follow_up, || async { Ok(()) })
        .await
        .unwrap();
    sink.send(RuntimeEvent::RpcMessage {
        generation: 1,
        message: json!({
            "type": "response",
            "command": "prompt",
            "id": "follow-up-1",
            "success": true,
            "data": { "disposition": "queued" }
        }),
    });
    let version_before = sink
        .events
        .sessions()
        .get(&sink.session_key)
        .unwrap()
        .version();
    sink.send(RuntimeEvent::UserMessageStart {
        generation: 1,
        text: "follow-up".to_owned(),
    });
    sink.send(text("after"));
    let TurnLive::Active { events } = live(&sink) else {
        panic!("queued follow-up must stay live in the recorded turn");
    };
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event.as_ref(), RuntimeEvent::UserMessageStart { .. }))
            .count(),
        2
    );
    let emitted = patches(&sink, version_before);
    assert_eq!(emitted.len(), 2);
    assert_eq!(
        emitted[0].body["ops"][0]["fields"]["events"][0]["type"],
        "user_message_start"
    );
    assert_eq!(
        emitted[0].body["ops"][0]["fields"]["events"][0]["text"],
        "follow-up"
    );
    assert_eq!(
        emitted[1].body["ops"][0]["fields"]["events"][0]["delta"],
        "after"
    );
}

#[tokio::test]
async fn steer_echoes_take_priority_over_queued_follow_ups() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    let mut follow_up = start(&file, PromptMode::Queued);
    follow_up.id = Some("follow-up-1".to_owned());
    sink.turn
        .send_prompt(&sink.events, follow_up, || async { Ok(()) })
        .await
        .unwrap();
    let mut steer = start(&file, PromptMode::Steer);
    steer.id = Some("steer-1".to_owned());
    sink.turn
        .send_prompt(&sink.events, steer, || async { Ok(()) })
        .await
        .unwrap();
    // Pi delivers steer before follow-up.
    sink.send(user());
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
    // If follow-up is then rejected, no expected user remains.
    sink.send(RuntimeEvent::RpcMessage {
        generation: 1,
        message: json!({
            "type": "response",
            "command": "follow_up",
            "id": "follow-up-1",
            "success": false
        }),
    });
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
    sink.send(user());
    assert_eq!(live(&sink), TurnLive::Truncated);
}

#[tokio::test]
async fn steer_echoes_remain_in_the_recorded_turn() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(text("before"));
    let mut steer = start(&file, PromptMode::Steer);
    steer.id = Some("steer-1".to_owned());
    sink.turn
        .send_prompt(&sink.events, steer, || async { Ok(()) })
        .await
        .unwrap();
    sink.send(RuntimeEvent::RpcMessage {
        generation: 1,
        message: json!({
            "type": "response",
            "command": "prompt",
            "id": "steer-1",
            "success": true,
            "data": { "disposition": "queued" }
        }),
    });
    sink.send(user());
    sink.send(text("after"));
    let TurnLive::Active { events } = live(&sink) else {
        panic!("steer must not reset the turn");
    };
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event.as_ref(), RuntimeEvent::UserMessageStart { .. }))
            .count(),
        2
    );
    assert_eq!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size,
        Some(3)
    );
}

#[tokio::test]
async fn clear_queue_cancels_queued_inputs_so_unexpected_echoes_still_truncate() {
    let file = Jsonl::new(b"{}\n");
    for mode in [PromptMode::Steer, PromptMode::Queued] {
        let sink = sink(true);
        prepare(&sink, &file).await;
        agent_start(&sink);
        sink.send(user());
        let mut queued = start(&file, mode);
        queued.id = Some("queued-2".to_owned());
        sink.turn
            .send_prompt(&sink.events, queued, || async { Ok(()) })
            .await
            .unwrap();
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: json!({
                "type": "response",
                "command": "prompt",
                "id": "queued-2",
                "success": true,
                "data": { "disposition": "queued" }
            }),
        });
        sink.send(RuntimeEvent::RpcMessage {
            generation: 1,
            message: json!({
                "type": "response",
                "command": "clear_queue",
                "id": "clear-1",
                "success": true
            }),
        });
        assert!(matches!(live(&sink), TurnLive::Active { .. }));
        sink.send(user());
        assert_eq!(live(&sink), TurnLive::Truncated);
    }
}

#[tokio::test]
async fn retry_after_output_and_retrying_compaction_invalidate_a_recorded_turn() {
    let file = Jsonl::new(b"{}\n");
    for (preceding, event) in [
        (
            Some(text("partial output before error")),
            RuntimeEvent::AutoRetryStart {
                generation: 1,
                attempt: 1,
                max_attempts: 3,
                delay_ms: 10,
                error_message: "retry".to_owned(),
            },
        ),
        (
            None,
            RuntimeEvent::CompactionEnd {
                generation: 1,
                reason: "auto".to_owned(),
                result: None,
                aborted: false,
                will_retry: true,
                error_message: None,
            },
        ),
    ] {
        let sink = sink(true);
        prepare(&sink, &file).await;
        agent_start(&sink);
        sink.send(user());
        sink.send(RuntimeEvent::AssistantMessageStart { generation: 1 });
        if let Some(preceding) = preceding {
            sink.send(preceding);
        }
        sink.send(event);
        assert_eq!(live(&sink), TurnLive::Truncated);
        sink.send(settled());
        assert_eq!(live(&sink), TurnLive::Idle);
    }
}

#[tokio::test]
async fn empty_step_auto_retry_and_mid_turn_compaction_stay_active() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(RuntimeEvent::AssistantMessageStart { generation: 1 });
    sink.send(text("step one"));
    sink.send(RuntimeEvent::AssistantTextSnapshot {
        generation: 1,
        text: "step one".to_owned(),
    });
    // Step 2 fails with 503 before emitting any content; its message_end
    // echoes the same finalized text snapshot, then Pi retries.
    sink.send(RuntimeEvent::AssistantMessageStart { generation: 1 });
    sink.send(RuntimeEvent::AssistantTextSnapshot {
        generation: 1,
        text: "step one".to_owned(),
    });
    sink.send(RuntimeEvent::AutoRetryStart {
        generation: 1,
        attempt: 1,
        max_attempts: 3,
        delay_ms: 10,
        error_message: "503".to_owned(),
    });
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
    // The retry's agent_start is accepted without truncating.
    agent_start(&sink);
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
    sink.send(RuntimeEvent::AssistantMessageStart { generation: 1 });
    sink.send(text(" after retry"));

    // Mid-turn compaction without will_retry keeps the projection active
    // and records the compaction marker in the live events.
    sink.send(RuntimeEvent::CompactionStart {
        generation: 1,
        reason: "threshold".to_owned(),
    });
    let compaction_end = RuntimeEvent::CompactionEnd {
        generation: 1,
        reason: "threshold".to_owned(),
        result: Some(json!({ "summary": "compacted", "tokensBefore": 2000 })),
        aborted: false,
        will_retry: false,
        error_message: None,
    };
    sink.send(compaction_end.clone());
    match live(&sink) {
        TurnLive::Active { events } => {
            assert!(events.iter().any(|event| event.as_ref() == &compaction_end));
        }
        other => panic!("expected active projection after compaction, got {other:?}"),
    }
    sink.send(settled());
    assert_eq!(live(&sink), TurnLive::Idle);
}

#[tokio::test]
async fn failed_or_rejected_queued_inputs_do_not_authorize_unexpected_echoes() {
    let file = Jsonl::new(b"{}\n");
    for (mode, command) in [
        (PromptMode::Steer, "prompt"),
        (PromptMode::Queued, "follow_up"),
    ] {
        for transport_failure in [false, true] {
            let sink = sink(true);
            prepare(&sink, &file).await;
            agent_start(&sink);
            sink.send(user());
            let mut queued = start(&file, mode);
            queued.id = Some("queued-2".to_owned());
            let _ = sink
                .turn
                .send_prompt(&sink.events, queued, || async {
                    if transport_failure {
                        Err("write failed".to_owned())
                    } else {
                        Ok(())
                    }
                })
                .await;
            if !transport_failure {
                sink.send(RuntimeEvent::RpcMessage { generation: 1, message: json!({"type":"response", "command":command, "id":"queued-2", "success":false}) });
            }
            assert!(matches!(live(&sink), TurnLive::Active { .. }));
            sink.send(user());
            assert_eq!(live(&sink), TurnLive::Truncated);
        }
    }
}

#[tokio::test]
async fn remote_snapshot_is_truncated_without_reading_history() {
    let turn = SessionTurn::new("remote-session", false);
    let events = RuntimeEventBus::default();
    let mut reads = 0;
    let snapshot = turn
        .snapshot_with_reader(
            &events,
            "remote-session",
            TranscriptWindow::default(),
            |_| {
                reads += 1;
                async { Ok(json!({"unexpected": true})) }
            },
        )
        .await
        .unwrap();

    assert_eq!(reads, 0);
    assert_eq!(snapshot.live, TurnLive::Truncated);
    assert_eq!(snapshot.history["history"]["events"], json!([]));
}

#[tokio::test]
async fn remote_stays_truncated_across_start_settle_and_restart() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(false);
    assert_eq!(live(&sink), TurnLive::Truncated);
    prepare(&sink, &file).await;
    for event in [
        user(),
        text("reply"),
        settled(),
        RuntimeEvent::ProcessState {
            generation: 2,
            state: PiProcessState::Starting,
        },
    ] {
        sink.send(event);
        assert_eq!(live(&sink), TurnLive::Truncated);
    }
}

#[tokio::test]
async fn settle_clears_the_turn_and_next_prompt_advances_the_base() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(text("reply"));
    sink.send(settled());
    assert_eq!(live(&sink), TurnLive::Idle);
    assert_eq!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size,
        None
    );
    std::fs::write(&file.0, b"{}\n{}\n").unwrap();
    prepare(&sink, &file).await;
    assert_eq!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size,
        Some(6)
    );
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
}

#[tokio::test]
async fn generation_changes_and_reattach_discard_the_old_projection() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    sink.send(user());
    sink.send(text("old"));
    sink.send(RuntimeEvent::ProcessState {
        generation: 2,
        state: PiProcessState::Starting,
    });
    assert_eq!(live(&sink), TurnLive::Idle);
    sink.send(text("late old generation"));
    assert_eq!(live(&sink), TurnLive::Idle);
    let mut next = start(&file, PromptMode::Idle);
    next.generation = 2;
    sink.turn
        .send_prompt(&sink.events, next, || async { Ok(()) })
        .await
        .unwrap();
    assert!(matches!(live(&sink), TurnLive::Active { .. }));
    sink.send(RuntimeEvent::PiReattached {
        generation: 2,
        active: true,
        compacting: false,
    });
    assert_eq!(live(&sink), TurnLive::Truncated);
    sink.send(RuntimeEvent::PiReattached {
        generation: 2,
        active: false,
        compacting: true,
    });
    assert_eq!(live(&sink), TurnLive::Idle);
}

#[tokio::test]
async fn unsafe_boundaries_truncate_and_transport_failures_release_the_pending_turn() {
    let partial = Jsonl::new(b"{}");
    for path in [
        None,
        Some(partial.path()),
        Some(format!("{}.missing", partial.path())),
    ] {
        let sink = sink(true);
        let mut request = start(&partial, PromptMode::Idle);
        request.path = path;
        sink.turn
            .send_prompt(&sink.events, request, || async { Ok(()) })
            .await
            .unwrap();
        assert_eq!(live(&sink), TurnLive::Truncated);
        sink.send(settled());
        assert_eq!(live(&sink), TurnLive::Idle);
    }
    let file = Jsonl::new(b"");
    let sink = sink(true);
    assert!(
        sink.turn
            .send_prompt(&sink.events, start(&file, PromptMode::Idle), || async {
                Err("writer failed".to_owned())
            })
            .await
            .is_err()
    );
    assert_eq!(live(&sink), TurnLive::Idle);
    prepare(&sink, &file).await;
    assert_eq!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size,
        Some(0)
    );
}

#[tokio::test]
async fn prompt_rejected_or_handled_without_a_turn_returns_to_idle() {
    let file = Jsonl::new(b"{}\n");
    for (success, disposition) in [(false, "rejected"), (true, "handled")] {
        let sink = sink(true);
        prepare(&sink, &file).await;
        sink.send(RuntimeEvent::RpcMessage { generation: 1, message: json!({"type":"response", "command":"prompt", "id":"prompt-1", "success":success, "data":{"disposition":disposition}}) });
        assert_eq!(live(&sink), TurnLive::Idle);
        prepare(&sink, &file).await;
        assert!(matches!(live(&sink), TurnLive::Active { .. }));
    }
}

#[tokio::test]
async fn projection_only_delta_reaches_patch_without_affecting_client_streams() {
    let file = Jsonl::new(b"{}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    let reference = RuntimeEventBus::default();
    let limits = EventQueueLimits {
        max_events: 32,
        max_bytes: 256 * 1024,
    };
    let mut wired_stream = sink.events.subscribe_events(limits);
    let mut reference_stream = reference.subscribe_events(limits);
    let mut wired_web = sink.events.subscribe_web();
    let mut reference_web = reference.subscribe_web();
    let since = sink.events.sessions().channel(&sink.session_key).version();
    let after = sink.events.latest_sequence();
    for event in [
        user(),
        text("a"),
        text("b"),
        RuntimeEvent::AssistantThinkingStart { generation: 1 },
        RuntimeEvent::AssistantThinkingDelta {
            generation: 1,
            delta: "think".to_owned(),
        },
        RuntimeEvent::AssistantThinkingEnd { generation: 1 },
        settled(),
    ] {
        sink.send(event.clone());
        if matches!(
            event,
            RuntimeEvent::AssistantTextDelta { .. }
                | RuntimeEvent::AssistantThinkingStart { .. }
                | RuntimeEvent::AssistantThinkingDelta { .. }
                | RuntimeEvent::AssistantThinkingEnd { .. }
        ) {
            assert!(matches!(
                wired_web.try_recv(),
                Err(tokio::sync::broadcast::error::TryRecvError::Empty)
            ));
            continue;
        }
        let wired = wired_web.try_recv().unwrap();
        let mut envelope =
            RuntimeEventEnvelope::session("session".to_owned(), "project".to_owned(), event);
        envelope.timestamp_ms = wired.event.timestamp_ms;
        reference.send(envelope);
        assert_eq!(
            serde_json::to_vec(wired.as_ref()).unwrap(),
            serde_json::to_vec(reference_web.try_recv().unwrap().as_ref()).unwrap()
        );
    }
    let Some(EventBatch::Events(wired_events)) = wired_stream.try_next_batch(32) else {
        panic!("expected wired stream events");
    };
    let Some(EventBatch::Events(reference_events)) = reference_stream.try_next_batch(32) else {
        panic!("expected reference stream events");
    };
    assert_eq!(
        serde_json::to_vec(&wired_events).unwrap(),
        serde_json::to_vec(&reference_events).unwrap()
    );
    assert_eq!(wired_events.len(), 2);
    let replay = sink.events.replay_after(after).unwrap();
    assert_eq!(
        serde_json::to_vec(&replay).unwrap(),
        serde_json::to_vec(&wired_events).unwrap()
    );
    assert!(patches(&sink, since).iter().any(|patch| {
        patch.kind == PatchKind::Transcript
            && patch.body["ops"][0]["fields"]["events"][0]["type"] == "assistant_text_delta"
            && patch.body["ops"][0]["fields"]["events"][0]["delta"] == "a"
    }));
}

#[tokio::test]
async fn message_ends_and_tool_execution_keep_the_turn_active_until_agent_settled() {
    #[derive(Debug, Default, PartialEq)]
    struct Transcript(Vec<Value>);

    impl Transcript {
        fn assistant(&mut self) -> &mut Value {
            if self
                .0
                .last()
                .is_none_or(|message| message["role"] != "assistant")
            {
                self.0
                    .push(json!({"role":"assistant", "blocks":[], "complete":false}));
            }
            self.0.last_mut().unwrap()
        }

        fn apply(&mut self, event: &Value) {
            match event["type"].as_str().unwrap() {
                "user_message_start" => {
                    self.0.push(json!({"role":"user", "text":event["text"]}));
                }
                "assistant_message_start" => {
                    self.assistant();
                }
                "assistant_text_delta" => {
                    let delta = event["delta"].as_str().unwrap();
                    let blocks = self.assistant()["blocks"].as_array_mut().unwrap();
                    if let Some(block) = blocks.last_mut().filter(|block| block["type"] == "text") {
                        block["text"] =
                            json!(format!("{}{}", block["text"].as_str().unwrap(), delta));
                    } else {
                        blocks.push(json!({"type":"text", "text":delta}));
                    }
                }
                "assistant_text_snapshot" => {
                    let text: String = self.assistant()["blocks"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|block| block["type"] == "text")
                        .map(|block| block["text"].as_str().unwrap())
                        .collect();
                    assert_eq!(event["text"], text);
                }
                "tool_execution_start" => {
                    self.assistant()["blocks"].as_array_mut().unwrap().push(json!({
                        "type":"tool", "toolCallId":event["toolCallId"], "toolName":event["toolName"],
                        "args":event["args"], "result":null, "isError":false,
                    }));
                }
                "tool_execution_update" | "tool_execution_end" => {
                    let block = self.assistant()["blocks"]
                        .as_array_mut()
                        .unwrap()
                        .iter_mut()
                        .find(|block| {
                            block["type"] == "tool" && block["toolCallId"] == event["toolCallId"]
                        })
                        .unwrap();
                    if event["type"] == "tool_execution_update" {
                        block["result"] = event["partialResult"].clone();
                    } else {
                        block["result"] = event["result"].clone();
                        block["isError"] = event["isError"].clone();
                    }
                }
                "assistant_message_end" | "assistant_turn_end" => {
                    let message = self.assistant();
                    message["complete"] = json!(true);
                    message["stopReason"] = event["stopReason"].clone();
                    message["errorMessage"] = event["errorMessage"].clone();
                    message["usage"] = event["usage"].clone();
                }
                other => panic!("unexpected transcript event: {other}"),
            }
        }
    }

    let file = Jsonl::new(b"{\"type\":\"session\",\"version\":3,\"id\":\"test\"}\n");
    let sink = sink(true);
    prepare(&sink, &file).await;
    agent_start(&sink);
    let mut adapter = crate::pi_events::PiEventAdapter::default();
    let mut published = Vec::new();
    let mut assistant_message_ends = 0;
    let mut publish = |raw: Value| {
        if raw["type"] == "message_end" && raw["message"]["role"] == "assistant" {
            assistant_message_ends += 1;
        }
        for event in adapter.adapt(1, &raw) {
            assert_eq!(
                matches!(event, RuntimeEvent::AssistantMessageEnd { .. }),
                raw["type"] == "agent_settled"
            );
            sink.send(event.clone());
            published.push(event);
            if raw["type"] != "agent_settled" {
                assert!(matches!(live(&sink), TurnLive::Active { .. }), "{raw}");
            }
        }
        if raw["type"] == "agent_settled" {
            assert_eq!(live(&sink), TurnLive::Idle);
        } else {
            assert!(matches!(live(&sink), TurnLive::Active { .. }), "{raw}");
        }
    };
    let persist = |id: &str, parent: Option<&str>, message: &Value| {
        let entry = json!({"type":"message", "id":id, "parentId":parent, "message":message});
        writeln!(
            OpenOptions::new().append(true).open(&file.0).unwrap(),
            "{entry}"
        )
        .unwrap();
    };

    let user = json!({"role":"user", "content":[{"type":"text", "text":"List the files, then summarize."}]});
    publish(json!({"type":"message_start", "message":user}));
    publish(json!({"type":"message_end", "message":user}));
    persist("user", None, &user);

    publish(json!({"type":"message_start", "message":{"role":"assistant"}}));
    publish(
        json!({"type":"message_update", "assistantMessageEvent":{"type":"text_delta", "delta":"Listing files."}}),
    );
    let first = json!({"role":"assistant", "content":[
        {"type":"text", "text":"Listing files."},
        {"type":"toolCall", "id":"call-1", "name":"bash", "arguments":{"command":"ls"}},
    ], "stopReason":"toolUse"});
    publish(json!({"type":"message_end", "message":first}));
    persist("assistant-1", Some("user"), &first);

    publish(
        json!({"type":"tool_execution_start", "toolCallId":"call-1", "toolName":"bash", "args":{"command":"ls"}}),
    );
    publish(
        json!({"type":"tool_execution_update", "toolCallId":"call-1", "toolName":"bash", "args":{"command":"ls"}, "partialResult":{"content":[{"type":"text", "text":"a.txt\n"}]}}),
    );
    let result = json!({"content":[{"type":"text", "text":"a.txt\nb.txt\n"}]});
    publish(
        json!({"type":"tool_execution_end", "toolCallId":"call-1", "toolName":"bash", "result":result, "isError":false}),
    );
    let tool = json!({"role":"toolResult", "toolCallId":"call-1", "toolName":"bash", "content":result["content"], "isError":false});
    publish(json!({"type":"message_end", "message":tool}));
    persist("tool", Some("assistant-1"), &tool);

    publish(json!({"type":"message_start", "message":{"role":"assistant"}}));
    publish(
        json!({"type":"message_update", "assistantMessageEvent":{"type":"text_delta", "delta":"There are two files."}}),
    );
    let second = json!({"role":"assistant", "content":[{"type":"text", "text":"There are two files."}], "stopReason":"stop"});
    publish(json!({"type":"message_end", "message":second}));
    persist("assistant-2", Some("tool"), &second);

    let TurnLive::Active { events } = live(&sink) else {
        panic!("second message_end settled the turn");
    };
    let mut projected = Transcript::default();
    for event in events.iter() {
        projected.apply(&serde_json::to_value(&**event).unwrap());
    }
    publish(json!({"type":"agent_settled"}));
    assert_eq!(assistant_message_ends, 2);
    let mut raw = Transcript::default();
    for event in &published {
        raw.apply(&serde_json::to_value(event).unwrap());
    }
    projected.apply(&serde_json::to_value(published.last().unwrap()).unwrap());
    assert_eq!(projected, raw);

    let snapshot =
        crate::session_history::full_history_snapshot_for_test(&std::fs::read(&file.0).unwrap());
    let mut history = Transcript::default();
    for event in snapshot["history"]["events"].as_array().unwrap() {
        history.apply(event);
    }
    assert_eq!(history, raw);
    assert_eq!(history.0.len(), 2);
    assert_eq!(history.0[1]["blocks"].as_array().unwrap().len(), 3);
    assert!(
        sink.turn
            .state
            .lock()
            .unwrap()
            .projection
            .snapshot()
            .base_size
            .is_none()
    );
}
