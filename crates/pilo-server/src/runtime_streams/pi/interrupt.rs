use std::{sync::Arc, time::Duration};

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::Notify;

use super::{PI_INPUT_SEQUENCE, PiSendParams, PiWork, StopMode, pi_send, stop_registered_pi};
use crate::ServerState;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PiInterruptParams {
    stream_id: String,
    queue_owner: Option<String>,
}

pub(super) struct InterruptReplies {
    clear_id: String,
    abort_id: String,
    cleared: Option<Value>,
    aborted: Option<bool>,
    pub(super) stdout_drained: bool,
    changed: Arc<Notify>,
}

impl InterruptReplies {
    pub(super) fn observe(&mut self, command: Option<&str>, id: &str, reply: &Value, idle: bool) {
        match command {
            Some("clear_queue") if id == self.clear_id => {
                self.cleared = Some(if reply["success"] == true {
                    reply["data"].clone()
                } else {
                    Value::Null
                });
            }
            Some("abort") if id == self.abort_id => {
                // Pi acknowledges abort when the Agent is idle, even if a slash
                // command is still in preflight or an extension dialog is open.
                self.aborted = Some(reply["success"] == true && idle);
            }
            _ => return,
        }
        self.changed.notify_one();
    }
}

pub(super) fn owns_queue(work: &PiWork, owner: Option<&str>) -> bool {
    owner.is_some() && work.queue_owner.as_deref() == owner
}

pub(crate) async fn pi_interrupt(
    state: &ServerState,
    params: PiInterruptParams,
) -> Result<Value, String> {
    let PiInterruptParams {
        stream_id,
        queue_owner,
    } = params;
    let owner = queue_owner.as_deref();
    if owner.is_some_and(|owner| owner.is_empty() || owner.len() > 64) {
        return Err("invalid Pi queue owner".to_owned());
    }
    let work = {
        let pi = state.pi.lock().await;
        let Some(process) = pi.get(&stream_id) else {
            return Ok(json!({"stopped": true, "queues": []}));
        };
        if !process.track_work {
            return Err("Pi interrupt requires work tracking".to_owned());
        }
        Arc::clone(&process.work)
    };
    let lock = || {
        work.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    };
    let sequence = PI_INPUT_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let clear_id = format!("pilo-interrupt-clear-{sequence}");
    let abort_id = format!("pilo-interrupt-abort-{sequence}");
    let changed = Arc::new(Notify::new());
    let clear = {
        let mut work = lock();
        if work.interrupt.is_some() {
            return Err("Pi is already stopping".to_owned());
        }
        work.interrupt = Some(InterruptReplies {
            clear_id: clear_id.clone(),
            abort_id: abort_id.clone(),
            cleared: None,
            aborted: None,
            stdout_drained: false,
            changed: Arc::clone(&changed),
        });
        owns_queue(&work, owner)
    };
    let send = |command| {
        pi_send(
            state,
            PiSendParams {
                stream_id: stream_id.clone(),
                command,
            },
        )
    };
    let aborted = tokio::time::timeout(Duration::from_secs(5), async {
        if clear
            && send(json!({
                "type": "pilo_clear_owned_queue", "piloQueueOwner": owner, "id": clear_id,
            }))
            .await
            .is_ok()
        {
            loop {
                if lock()
                    .interrupt
                    .as_ref()
                    .is_some_and(|replies| replies.cleared.is_some())
                {
                    break;
                }
                changed.notified().await;
            }
        }
        send(json!({ "type": "abort", "id": abort_id })).await?;
        loop {
            let result = {
                let work = lock();
                work.interrupt
                    .as_ref()
                    .and_then(|replies| replies.aborted)
                    .map(|aborted| {
                        aborted && !(work.has_queued_input() && owns_queue(&work, owner))
                    })
            };
            if let Some(aborted) = result {
                return Ok::<_, String>(aborted);
            }
            changed.notified().await;
        }
    })
    .await;
    let mut stopped = false;
    let mut error = None;
    if !matches!(aborted, Ok(Ok(true))) {
        match stop_registered_pi(
            &state.pi,
            &state.pi_starts,
            &state.pi_stops,
            &state.pi_output_tasks,
            &stream_id,
            None,
            StopMode::Interrupt(owner),
        )
        .await
        {
            Ok(_) => stopped = true,
            Err(message) => error = Some(message),
        }
    }
    let mut work = lock();
    let mut queues = Vec::new();
    if let Some(reply) = work.interrupt.take() {
        if let Some(cleared) = reply.cleared.filter(Value::is_object) {
            queues.push(cleared);
        }
        if stopped {
            if !reply.stdout_drained {
                error = Some("could not confirm the final Pi queue".to_owned());
            } else if owns_queue(&work, owner) && work.has_queued_input() {
                queues.push(work.queue.clone());
            }
        }
    }
    Ok(json!({ "stopped": stopped, "queues": queues, "error": error }))
}
