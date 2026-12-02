use std::sync::{Arc, Mutex as StdMutex, Weak};

use pilo_protocol::{Envelope, MAX_BINARY_PAYLOAD_BYTES};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStderr, ChildStdin, ChildStdout},
    sync::Mutex,
    task::JoinHandle,
};

use super::trace::{fast_rpc_event_type, trace_pi, trace_pi_rpc_line};
use super::{PiStartParams, PiWork, StopMode, stop_registered_pi};
use crate::ServerState;
use crate::output::ServerWriter;

const STALL_CLEAR_QUEUE_ID: &str = "pilo-stall-clear-queue";
const STALL_QUEUE_BARRIER: &str = "pilo.stall-queue-barrier.v1";
const STALL_QUEUE_CLEANUP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

fn should_observe_rpc_event(bytes: &[u8], watch_stalls: bool) -> bool {
    let Some(event_type) = fast_rpc_event_type(bytes) else {
        return true;
    };
    matches!(
        event_type,
        "agent_start"
            | "auto_retry_start"
            | "agent_settled"
            | "tool_execution_start"
            | "tool_execution_end"
            | "compaction_start"
            | "summarization_retry_scheduled"
            | "compaction_end"
            | "summarization_retry_finished"
            | "queue_update"
            | "response"
            | "extension_ui_request"
    ) || (watch_stalls && event_type == "agent_end")
}

pub(super) fn spawn_output_tasks(
    state: &ServerState,
    params: &PiStartParams,
    (stdout, stderr): (ChildStdout, ChildStderr),
    stdin_identity: &Weak<Mutex<ChildStdin>>,
    work: Arc<StdMutex<PiWork>>,
    track_work: bool,
    watch_stalls: bool,
) -> [JoinHandle<()>; 2] {
    let stream_id = params.stream_id.clone();
    let writer = state.writer.clone();
    let pi = Arc::clone(&state.pi);
    let starts = Arc::clone(&state.pi_starts);
    let stops = Arc::clone(&state.pi_stops);
    let outputs = Arc::clone(&state.pi_output_tasks);
    let stdout_identity = Weak::clone(stdin_identity);
    let stdout_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stdout);
        let mut settle_after_stop = None;
        loop {
            match read_rpc_line(&mut reader).await {
                Ok(Some(bytes)) => {
                    trace_pi_rpc_line(&stream_id, &bytes);
                    let mut clear_queue = false;
                    let mut stall_barrier = None;
                    let mut queue_revision = None;
                    if track_work
                        && should_observe_rpc_event(&bytes, watch_stalls)
                        && let Ok(event) = serde_json::from_slice::<Value>(&bytes)
                    {
                        let mut work = work
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        if watch_stalls
                            && event["type"] == "extension_ui_request"
                            && event["method"] == "confirm"
                            && event["title"] == STALL_QUEUE_BARRIER
                            && let Some(id) = event["id"].as_str()
                        {
                            work.clearing_stalled_queue = true;
                            work.stalled_input_closed = true;
                            stall_barrier = Some(id.to_owned());
                        } else {
                            queue_revision = work.observe(&event);
                            if watch_stalls {
                                match event["type"].as_str() {
                                    Some("agent_end") => {
                                        let stalled = work.clearing_stalled_queue
                                            || ended_with_stream_stall(&event);
                                        work.clearing_stalled_queue = stalled;
                                        work.stalled_input_closed = stalled;
                                    }
                                    Some("agent_settled") if work.clearing_stalled_queue => {
                                        clear_queue = work.has_queued_input()
                                            || work.has_pending_chat_input();
                                        work.clearing_stalled_queue = clear_queue;
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    if clear_queue || stall_barrier.is_some() {
                        // Abort leaves Pi's queue intact. Do not let clients restore
                        // their drafts until Pi acknowledges clearing it.
                        let result = tokio::time::timeout(
                            STALL_QUEUE_CLEANUP_TIMEOUT,
                            async {
                                clear_stalled_pi_queue(
                                    &mut reader,
                                    &stdout_identity,
                                    &work,
                                    &writer,
                                    &stream_id,
                                )
                                .await?;
                                if let Some(id) = &stall_barrier {
                                    write_pi_command(
                                        &stdout_identity,
                                        &json!({ "type": "extension_ui_response", "id": id, "confirmed": true }),
                                    )
                                    .await?;
                                }
                                Ok::<(), String>(())
                            },
                        )
                        .await;
                        if !matches!(result, Ok(Ok(()))) {
                            eprintln!(
                                "[runtime-diagnostics] stalled queue cleanup failed streamId={stream_id}: {result:?}"
                            );
                            // While Pi is held at the barrier, message_end has already
                            // reported the stall but no native settlement is possible.
                            settle_after_stop = Some(if stall_barrier.is_some() {
                                br#"{"type":"agent_settled","aborted":true}"#.to_vec()
                            } else {
                                bytes
                            });
                            break;
                        }
                        if stall_barrier.is_some() {
                            // This is a Server/Pi handshake, not a user dialog. Keep
                            // admission closed until the real agent_settled arrives.
                            continue;
                        }
                        work.lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .clearing_stalled_queue = false;
                    }
                    if send_pi_rpc(&writer, &stream_id, bytes, queue_revision)
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Ok(None) => {
                    if let Some(interrupt) = &mut work
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .interrupt
                    {
                        interrupt.stdout_drained = true;
                    }
                    break;
                }
                Err(error) => {
                    let _ = writer
                        .send(Envelope::event(
                            stream_id.clone(),
                            "pi.error",
                            json!({ "message": error.to_string() }),
                        ))
                        .await;
                    break;
                }
            }
        }
        let exit_status = match stop_registered_pi(
            &pi,
            &starts,
            &stops,
            &outputs,
            &stream_id,
            Some(&stdout_identity),
            StopMode::Normal,
        )
        .await
        {
            Ok(Some(status)) => Some(status),
            Ok(None) => return,
            Err(error) => {
                eprintln!(
                    "[runtime-diagnostics] Pi stdout cleanup failed streamId={stream_id} error={error}"
                );
                None
            }
        };
        if let Some(bytes) = settle_after_stop {
            // A failed clear must never leave a process that can replay the old queue.
            let _ = send_pi_rpc(&writer, &stream_id, bytes, None).await;
        }
        let code = exit_status.as_ref().and_then(|status| status.code());
        let success = exit_status.as_ref().is_some_and(|status| status.success());
        trace_pi(
            "pi.stdout_closed",
            &stream_id,
            json!({ "code": code, "success": success }),
        );
        let _ = writer
            .send(Envelope::event(
                stream_id.clone(),
                "pi.stdout_closed",
                json!({ "code": code, "success": success }),
            ))
            .await;
        let _processes = pi.lock().await;
        let output = {
            let mut outputs = outputs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if outputs
                .get(&stream_id)
                .is_some_and(|(identity, _)| identity.ptr_eq(&stdout_identity))
            {
                outputs.remove(&stream_id)
            } else {
                None
            }
        };
        if let Some((_, [_, stderr_task])) = output {
            stderr_task.abort();
            let _ = stderr_task.await;
        }
    });
    let stream_id = params.stream_id.clone();
    let writer = state.writer.clone();
    let stderr_task = tokio::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut buffer = vec![0_u8; 4096];
        loop {
            match reader.read(&mut buffer).await {
                Ok(0) => break,
                Ok(read) => {
                    if writer
                        .send(Envelope::event_with_binary(
                            stream_id.clone(),
                            "pi.stderr",
                            Value::Null,
                            vec![buffer[..read].to_vec()],
                        ))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });
    [stdout_task, stderr_task]
}

fn ended_with_stream_stall(event: &Value) -> bool {
    event["messages"]
        .as_array()
        .and_then(|messages| {
            messages
                .iter()
                .rev()
                .find(|message| message["role"] == "assistant")
        })
        .and_then(|message| message["errorMessage"].as_str())
        .is_some_and(|error| error.starts_with("PILO_STREAM_STALLED:"))
}

async fn clear_stalled_pi_queue<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    stdin: &Weak<Mutex<ChildStdin>>,
    work: &StdMutex<PiWork>,
    writer: &ServerWriter,
    stream_id: &str,
) -> Result<(), String> {
    let mut sent = false;
    loop {
        // An earlier steer may still be awaiting an async Pi input handler.
        let input_pending = work
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .has_pending_chat_input();
        if !sent && !input_pending {
            write_pi_command(
                stdin,
                &json!({ "id": STALL_CLEAR_QUEUE_ID, "type": "clear_queue" }),
            )
            .await?;
            sent = true;
        }
        let bytes = read_rpc_line(reader)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Pi exited before clearing its stalled queue")?;
        trace_pi_rpc_line(stream_id, &bytes);
        let queue_revision = if let Ok(event) = serde_json::from_slice::<Value>(&bytes) {
            if sent
                && event["type"] == "response"
                && event["id"] == STALL_CLEAR_QUEUE_ID
                && event["command"] == "clear_queue"
            {
                return if event["success"].as_bool() == Some(true) {
                    Ok(())
                } else {
                    Err("Pi rejected clear_queue".to_owned())
                };
            }
            work.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .observe(&event)
        } else {
            None
        };
        send_pi_rpc(writer, stream_id, bytes, queue_revision).await?;
    }
}

async fn send_pi_rpc(
    writer: &ServerWriter,
    stream_id: &str,
    bytes: Vec<u8>,
    queue_revision: Option<u64>,
) -> Result<(), String> {
    let data = queue_revision.map_or(Value::Null, |revision| json!({ "queueRevision": revision }));
    writer
        .send(Envelope::event_with_binary(
            stream_id.to_owned(),
            "pi.rpc_json",
            data,
            vec![bytes],
        ))
        .await
}

async fn write_pi_command(stdin: &Weak<Mutex<ChildStdin>>, command: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(command).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    let pipe = stdin.upgrade().ok_or("Pi stdin closed")?;
    let mut pipe = pipe.lock().await;
    pipe.write_all(&bytes)
        .await
        .map_err(|error| error.to_string())?;
    pipe.flush().await.map_err(|error| error.to_string())
}

async fn read_rpc_line<R: AsyncBufRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    loop {
        let buffer = reader.fill_buf().await?;
        if buffer.is_empty() {
            return Ok((!line.is_empty()).then_some(line));
        }
        let newline = memchr::memchr(b'\n', buffer);
        let bytes = newline.unwrap_or(buffer.len());
        if line.len().saturating_add(bytes) > MAX_BINARY_PAYLOAD_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Pi stdout RPC line exceeds the byte limit",
            ));
        }
        line.extend_from_slice(&buffer[..bytes]);
        reader.consume(bytes + usize::from(newline.is_some()));
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}
