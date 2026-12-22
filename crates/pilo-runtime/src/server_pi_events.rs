use pilo_protocol::markers;
use serde_json::{Value, json};

use super::{
    debug_trace::runtime_trace,
    events::{RuntimeEvent, RuntimeEventSink},
    pi_events::PiEventAdapter,
    token_usage::TokenUsage,
};

const MAX_BUFFERED_RUNTIME_EVENTS: usize = 128;

pub(super) fn trace_pi_transport_event(stream_id: &str, data: &Value) {
    let Some(event_type) = data.get("type").and_then(Value::as_str) else {
        return;
    };
    if event_type == "extension_ui_request"
        && data.get("method").and_then(Value::as_str) == Some("setWidget")
    {
        match data.get("widgetKey").and_then(Value::as_str) {
            Some(markers::STREAM_GUARD) => trace_stream_guard(stream_id, data),
            Some(markers::NEXT_PROMPT_READY) => runtime_trace(
                "next_prompt.ready",
                None,
                Some(stream_id),
                json!({ "ready": data.get("widgetLines") == Some(&json!(["ready"])) }),
            ),
            Some(markers::NEXT_PROMPT) => {
                let Some(lines) = data.get("widgetLines").and_then(Value::as_array) else {
                    return;
                };
                let Some(line) = lines.first().and_then(Value::as_str) else {
                    return;
                };
                if lines.len() != 1 || line.len() > 4096 {
                    return;
                }
                let Ok(result) = serde_json::from_str::<Value>(line) else {
                    return;
                };
                // Project only bounded diagnostic metadata, never the suggestion body.
                let mut detail = serde_json::Map::new();
                for key in ["requestId", "status", "reason", "stopReason"] {
                    if let Some(value) = result.get(key).and_then(Value::as_str)
                        && value.len() <= 128
                        && value.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
                        })
                    {
                        detail.insert(key.to_owned(), json!(value));
                    }
                }
                for key in ["revision", "elapsedMs", "outputTokens", "reasoningTokens"] {
                    if let Some(value) = result.get(key).and_then(Value::as_u64) {
                        detail.insert(key.to_owned(), json!(value));
                    }
                }
                runtime_trace(
                    "next_prompt.result",
                    None,
                    Some(stream_id),
                    Value::Object(detail),
                );
            }
            _ => {}
        }
        return;
    }
    if !matches!(
        event_type,
        "response"
            | "agent_start"
            | "agent_end"
            | "agent_settled"
            | "turn_start"
            | "turn_end"
            | "message_start"
            | "message_end"
            | "tool_execution_start"
            | "tool_execution_end"
            | "queue_update"
            | "compaction_start"
            | "compaction_end"
            | "auto_retry_start"
            | "auto_retry_end"
    ) {
        return;
    }
    runtime_trace(
        "server_pi.recv",
        None,
        Some(stream_id),
        json!({
            "event": event_type,
            "id": data.get("id"),
            "command": data.get("command"),
            "success": data.get("success"),
            "role": data.pointer("/message/role"),
            "stopReason": data.pointer("/message/stopReason"),
            "willRetry": data.get("willRetry"),
            "toolCallId": data.get("toolCallId"),
            "toolName": data.get("toolName"),
        }),
    );
}

fn trace_stream_guard(stream_id: &str, data: &Value) {
    let Some(lines) = data.get("widgetLines").and_then(Value::as_array) else {
        return;
    };
    let [status, reason, last_progress, age] = lines.as_slice() else {
        return;
    };
    let (Some(status), Some(reason), Some(last_progress), Some(age_ms)) = (
        status.as_str(),
        reason.as_str(),
        last_progress.as_str(),
        age.as_str().and_then(|value| value.parse::<u64>().ok()),
    ) else {
        return;
    };
    if !matches!(
        status,
        "abort_requested"
            | "abort_unconfirmed"
            | "abort_confirmed"
            | "settled_without_abort"
            | "abort_superseded"
    ) || !matches!(reason, "event_idle" | "progress_idle")
        || !matches!(
            last_progress,
            "none"
                | "turn_start"
                | "request_start"
                | "text_delta"
                | "thinking_delta"
                | "toolcall_delta"
        )
    {
        return;
    }
    runtime_trace(
        "chat.stream_guard.abort",
        None,
        Some(stream_id),
        json!({
            "status": status,
            "reason": reason,
            "lastProgress": last_progress,
            "lastProgressAgeMs": age_ms,
            "ok": status != "abort_unconfirmed",
        }),
    );
}

pub(super) fn adapt_pi_rpc(
    adapter: &mut PiEventAdapter,
    generation: u64,
    data: Value,
) -> Vec<RuntimeEvent> {
    let adapted = adapter.adapt(generation, &data);
    let mut events = Vec::new();
    match data["type"].as_str() {
        Some("response") => events.push(RuntimeEvent::RpcMessage {
            generation,
            message: data,
        }),
        Some("message_end") => {
            let message = &data["message"];
            if let Some(role @ ("user" | "assistant" | "toolResult")) = message["role"].as_str() {
                let context_tokens = if role == "assistant"
                    && !matches!(message["stopReason"].as_str(), Some("aborted" | "error"))
                {
                    TokenUsage::from_json(message.get("usage"))
                        .map(|usage| usage.total)
                        .filter(|total| *total > 0)
                } else {
                    None
                };
                // Clients can refresh the session projection without replaying content or images.
                events.push(RuntimeEvent::RpcMessage {
                    generation,
                    message: json!({ "type": "message_end", "contextTokens": context_tokens }),
                });
            }
        }
        _ => {}
    }
    events.extend(adapted);

    events
}

pub(super) fn push_coalesced_runtime_event(buffer: &mut Vec<RuntimeEvent>, event: RuntimeEvent) {
    match event {
        RuntimeEvent::AssistantTextDelta { generation, delta } => {
            if let Some(RuntimeEvent::AssistantTextDelta {
                generation: previous_generation,
                delta: previous_delta,
            }) = buffer.last_mut()
                && *previous_generation == generation
            {
                previous_delta.push_str(&delta);
                return;
            }
            buffer.push(RuntimeEvent::AssistantTextDelta { generation, delta });
        }
        RuntimeEvent::AssistantThinkingDelta { generation, delta } => {
            if let Some(RuntimeEvent::AssistantThinkingDelta {
                generation: previous_generation,
                delta: previous_delta,
            }) = buffer.last_mut()
                && *previous_generation == generation
            {
                previous_delta.push_str(&delta);
                return;
            }
            buffer.push(RuntimeEvent::AssistantThinkingDelta { generation, delta });
        }
        RuntimeEvent::ToolExecutionUpdate {
            generation,
            tool_call_id,
            tool_name,
            args,
            partial_result,
        } => {
            if let Some(RuntimeEvent::ToolExecutionUpdate {
                generation: previous_generation,
                tool_call_id: previous_tool_call_id,
                tool_name: previous_tool_name,
                args: previous_args,
                partial_result: previous_partial_result,
            }) = buffer.last_mut()
                && *previous_generation == generation
                && *previous_tool_call_id == tool_call_id
            {
                *previous_tool_name = tool_name;
                *previous_args = args;
                *previous_partial_result = partial_result;
                return;
            }
            buffer.push(RuntimeEvent::ToolExecutionUpdate {
                generation,
                tool_call_id,
                tool_name,
                args,
                partial_result,
            });
        }
        other => buffer.push(other),
    }
}

pub(super) fn flush_runtime_events<S: RuntimeEventSink>(sink: &S, buffer: &mut Vec<RuntimeEvent>) {
    for event in buffer.drain(..) {
        sink.send(event);
    }
}

pub(super) fn dispatch_runtime_event<S: RuntimeEventSink>(
    sink: &S,
    buffer: &mut Vec<RuntimeEvent>,
    event: RuntimeEvent,
) {
    let buffered = matches!(
        event,
        RuntimeEvent::AssistantTextDelta { .. }
            | RuntimeEvent::AssistantThinkingDelta { .. }
            | RuntimeEvent::ToolExecutionUpdate { .. }
    );
    if buffered {
        push_coalesced_runtime_event(buffer, event);
        if buffer.len() >= MAX_BUFFERED_RUNTIME_EVENTS {
            flush_runtime_events(sink, buffer);
        }
        return;
    }

    flush_runtime_events(sink, buffer);
    sink.send(event);
}

pub(super) fn dispatch_pi_rpc<S: RuntimeEventSink>(
    sink: &S,
    buffer: &mut Vec<RuntimeEvent>,
    adapter: &mut PiEventAdapter,
    generation: u64,
    mut data: Value,
) {
    let events = if data["type"] == "message_start" {
        adapter.adapt(generation, &data)
    } else {
        adapt_pi_rpc(adapter, generation, data.take())
    };
    for event in events {
        if let RuntimeEvent::UserMessageStart { generation, text } = event {
            flush_runtime_events(sink, buffer);
            sink.send_user_message_start(generation, text, data["message"]["content"].take());
            continue;
        }
        if matches!(&event, RuntimeEvent::AssistantMessageEnd { .. }) {
            let timestamp_ms = adapter
                .take_completed_at_ms()
                .unwrap_or_else(|| crate::storage::now_ms() as i64);
            flush_runtime_events(sink, buffer);
            sink.send_at(event, timestamp_ms);
        } else {
            dispatch_runtime_event(sink, buffer, event);
        }
    }
}
