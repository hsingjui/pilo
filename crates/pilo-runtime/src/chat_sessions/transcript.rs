use std::{
    collections::VecDeque,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::oneshot;

use super::{ChatProcess, ChatSessions};
use crate::{
    events::ExtensionUiRequestPayload,
    host_api::ImageReadError,
    session_history::{SessionHistoryCache, extract_history_image_bytes},
    transcript::{TEMPORARY_HISTORY_DEADLINE, TranscriptSnapshot, TranscriptWindow},
};

pub(super) const HISTORY_MARKER: &str = "pilo.transcript-history.v1";
pub(super) const HISTORY_RPC_PREFIX: &str = "pilo-transcript-history-";
const HISTORY_COMMAND: &str = "pilo-transcript-history";
static HISTORY_RPC_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize, PartialEq, Eq, Serialize)]
struct HistoryCursor {
    id: String,
    end: Option<usize>,
    first: Option<String>,
}

#[derive(Deserialize)]
struct HistoryPage {
    id: String,
    leaf: Option<String>,
    cursor: Option<HistoryCursor>,
    jsonl: Option<String>,
    error: Option<String>,
    range: Option<HistoryRange>,
    directory: Option<HistoryDirectory>,
}

#[derive(Deserialize)]
struct HistoryRange {
    start: usize,
    end: usize,
    offset: usize,
    total: usize,
    #[serde(default, rename = "followedByUser")]
    followed_by_user: bool,
    #[serde(default)]
    metadata: serde_json::Value,
}

#[derive(Deserialize)]
struct HistoryDirectory {
    rows: Vec<serde_json::Value>,
    next: Option<usize>,
}

pub(super) struct HistoryReply {
    id: String,
    reply: oneshot::Sender<Result<HistoryResponse, String>>,
}

enum HistoryResponse {
    Commands(serde_json::Value),
    Page(String, Box<HistoryPage>),
}

struct PendingHistoryReply<'a>(&'a super::turn_projection::SessionTurn);

impl Drop for PendingHistoryReply<'_> {
    fn drop(&mut self) {
        self.0
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
    }
}

impl super::turn_projection::SessionTurn {
    pub(super) fn receive_history_page(&self, request: &ExtensionUiRequestPayload) {
        let Some(page) = request
            .message
            .as_deref()
            .and_then(|message| serde_json::from_str::<HistoryPage>(message).ok())
        else {
            return;
        };
        let mut pending = self
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending.as_ref().is_some_and(|reply| reply.id == page.id)
            && let Some(reply) = pending.take()
        {
            let _ = reply.reply.send(Ok(HistoryResponse::Page(
                request.id.clone(),
                Box::new(page),
            )));
        }
    }

    pub(super) fn receive_history_response(&self, id: &str, message: &serde_json::Value) {
        let result = if message["success"] == false {
            Err(message["error"]
                .as_str()
                .unwrap_or("Pi transcript history RPC failed")
                .to_owned())
        } else if message["command"] == "get_commands" {
            Ok(HistoryResponse::Commands(
                message["data"]["commands"].clone(),
            ))
        } else if message["command"] == "prompt" && message["data"]["disposition"] != "handled" {
            Err("Pi did not handle the transcript history extension command".to_owned())
        } else {
            return;
        };
        let mut pending = self
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending.as_ref().is_some_and(|reply| reply.id == id)
            && let Some(reply) = pending.take()
        {
            let _ = reply.reply.send(result);
        }
    }
}

impl ChatProcess {
    async fn temporary_history(
        &self,
        window: TranscriptWindow,
    ) -> Result<serde_json::Value, String> {
        let mut cursor = None;
        let mut leaf = None;
        let mut pages = VecDeque::new();
        let mut range = None;
        let mut directory = None;
        loop {
            let mut arguments = json!({ "cursor": cursor });
            if let Some(pinned) = &leaf {
                arguments["leaf"] = json!(pinned);
            } else if window.message_limit.is_some() {
                arguments["window"] = json!(window);
            }
            let page = self.read_history_page(arguments).await?;
            if leaf.as_ref().is_some_and(|leaf| *leaf != page.leaf) {
                return Err("Pi transcript branch changed while paging".to_owned());
            }
            if leaf.is_none() {
                range = page.range;
                directory = page.directory;
            }
            leaf = Some(page.leaf);
            let encoded = page.jsonl.ok_or("Pi transcript history page has no data")?;
            let bytes = STANDARD
                .decode(encoded)
                .map_err(|error| format!("invalid Pi transcript history page: {error}"))?;
            if page.cursor.is_some() && (bytes.is_empty() || cursor == page.cursor) {
                return Err("Pi transcript history page did not advance".to_owned());
            }
            pages.push_front(bytes);
            cursor = page.cursor;
            if cursor.is_none() {
                break;
            }
        }
        if window.message_limit.is_some() && range.is_none() {
            return Err("Pi transcript history page has no window information".to_owned());
        }
        let mut rows = window.include_message_index.then(Vec::new);
        if let Some(rows) = &mut rows
            && let Some(range) = &range
        {
            loop {
                let page = directory
                    .take()
                    .ok_or("Pi transcript history has no directory")?;
                rows.extend(page.rows);
                let Some(next) = page.next else {
                    break;
                };
                if next != rows.len() || next >= range.total {
                    return Err("Pi transcript history directory did not advance".to_owned());
                }
                let page = self
                    .read_history_page(json!({ "leaf": leaf.as_ref(), "directory": next }))
                    .await?;
                if leaf.as_ref() != Some(&page.leaf) {
                    return Err("Pi transcript branch changed while paging".to_owned());
                }
                directory = page.directory;
            }
            if rows.len() != range.total {
                return Err("Pi transcript history directory has the wrong size".to_owned());
            }
        }
        tokio::task::spawn_blocking(move || {
            let projection_window = if let Some(range) = &range {
                if range.offset > range.start || range.start > range.end || range.end > range.total
                {
                    return Err("invalid Pi transcript history window".to_owned());
                }
                TranscriptWindow {
                    start_message: Some(range.start - range.offset),
                    include_message_index: false,
                    ..window
                }
            } else {
                window
            };
            let mut result = crate::session_history::project_temporary_history(
                pages,
                projection_window,
                leaf.flatten(),
                range.as_ref().is_some_and(|range| range.followed_by_user),
            )?;
            if let Some(range) = range {
                let history = &mut result["history"];
                let count = range.end - range.start;
                if history["windowMessageCount"] != count {
                    return Err("Pi transcript projection did not match its window".to_owned());
                }
                history["windowStartMessage"] = json!(range.start);
                history["totalMessages"] = json!(range.total);
                if let Some(rows) = rows {
                    history["messageIndex"] = json!(rows);
                }
                for key in [
                    "model",
                    "name",
                    "thinkingLevel",
                    "sourceMessageCount",
                    "stats",
                ] {
                    if let Some(value) = range.metadata.get(key) {
                        history[key] = value.clone();
                    }
                }
            }
            Ok(result)
        })
        .await
        .map_err(|error| format!("Pi transcript projection failed: {error}"))?
    }

    async fn read_history_page(
        &self,
        mut arguments: serde_json::Value,
    ) -> Result<HistoryPage, String> {
        let _rpc = self.turn.history_rpc.lock().await;
        let registration = self
            .send_history_rpc(|id| json!({ "id": id, "type": "get_commands" }))
            .await?;
        let HistoryResponse::Commands(commands) = registration else {
            return Err("invalid Pi command registration response".to_owned());
        };
        if !commands.as_array().is_some_and(|commands| {
            commands.iter().any(|command| {
                command["name"] == HISTORY_COMMAND && command["source"] == "extension"
            })
        }) {
            return Err("Pi transcript history extension is not registered".to_owned());
        }
        let response = self
            .send_history_rpc(|id| {
                arguments["id"] = json!(id);
                json!({ "id": id, "type": "pilo_read_transcript_history", "arguments": arguments })
            })
            .await?;
        let HistoryResponse::Page(dialog, page) = response else {
            return Err("invalid Pi transcript history page response".to_owned());
        };
        self.session
            .lock()
            .await
            .send_rpc(json!({
                "type": "extension_ui_response",
                "id": dialog,
                "confirmed": true,
            }))
            .await?;
        match page.error.as_deref() {
            Some(error) => Err(format!("Pi transcript history: {error}")),
            None => Ok(*page),
        }
    }

    async fn send_history_rpc(
        &self,
        command: impl FnOnce(&str) -> serde_json::Value,
    ) -> Result<HistoryResponse, String> {
        let id = format!(
            "{HISTORY_RPC_PREFIX}{}",
            HISTORY_RPC_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        let (reply, receiver) = oneshot::channel();
        *self
            .turn
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(HistoryReply {
            id: id.clone(),
            reply,
        });
        let _pending = PendingHistoryReply(&self.turn);
        self.session.lock().await.send_rpc(command(&id)).await?;
        receiver
            .await
            .map_err(|_| "Pi transcript history reply was cancelled".to_owned())?
    }
}

impl ChatSessions {
    pub(crate) async fn temporary_history_image(
        &self,
        project_id: &str,
        session_key: &str,
        image_id: &str,
    ) -> Result<Vec<u8>, ImageReadError> {
        let (entry, _) = image_id
            .rsplit_once(':')
            .ok_or_else(|| "invalid temporary history image id".to_owned())?;
        let process = self
            .registry
            .lock()
            .await
            .processes
            .get(session_key)
            .filter(|process| {
                process.no_session
                    && process.project_id == project_id
                    && !process.closed.load(Ordering::Acquire)
            })
            .cloned()
            .ok_or_else(|| "temporary chat is not running".to_owned())?;
        let result = tokio::time::timeout(TEMPORARY_HISTORY_DEADLINE, async {
            let mut cursor = None;
            let mut bytes = VecDeque::new();
            loop {
                let page = process
                    .read_history_page(json!({"entry":entry, "cursor":cursor}))
                    .await?;
                let encoded = page
                    .jsonl
                    .ok_or_else(|| "Pi transcript image page has no data".to_owned())?;
                let page_bytes = STANDARD
                    .decode(encoded)
                    .map_err(|error| error.to_string())?;
                if page_bytes.is_empty()
                    || bytes.iter().map(Vec::len).sum::<usize>() + page_bytes.len()
                        > 32 * 1024 * 1024
                {
                    return Err(ImageReadError::TooLarge(
                        "invalid Pi transcript history image size".to_owned(),
                    ));
                }
                bytes.push_front(page_bytes);
                cursor = page.cursor;
                if cursor.is_none() {
                    break;
                }
            }
            extract_history_image_bytes(&bytes.into_iter().flatten().collect::<Vec<_>>(), image_id)
        })
        .await;
        result.map_err(|_| "Pi transcript history image read timed out".to_owned())?
    }

    pub(crate) async fn transcript_snapshot(
        &self,
        history_cache: &tokio::sync::Mutex<SessionHistoryCache>,
        session_key: &str,
        window: TranscriptWindow,
        temporary_history_deadline: Duration,
    ) -> Result<TranscriptSnapshot, String> {
        let process = self
            .registry
            .lock()
            .await
            .processes
            .get(session_key)
            .cloned()
            .ok_or_else(|| "chat session is not running".to_owned())?;
        if process.closed.load(Ordering::Acquire) {
            return Err("chat session is closing".to_owned());
        }
        let path = process
            .session_path
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let snapshot = if process.no_session {
            tokio::time::timeout(
                temporary_history_deadline,
                process
                    .turn
                    .snapshot_in_memory(&process.events, session_key, window, || {
                        process.temporary_history(window)
                    }),
            )
            .await
            .map_err(|_| "Pi transcript history read timed out".to_owned())??
        } else {
            process
                .turn
                .snapshot(
                    &process.events,
                    session_key,
                    path,
                    window,
                    history_cache,
                    &process.project_id,
                )
                .await?
        };
        if process.closed.load(Ordering::Acquire) {
            return Err("chat session is closing".to_owned());
        }
        Ok(snapshot)
    }
}
