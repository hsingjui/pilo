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
    transcript::{TranscriptSnapshot, TranscriptWindow},
};

pub(super) const HISTORY_MARKER: &str = "pilo.transcript-history.v1";
pub(super) const HISTORY_RPC_PREFIX: &str = "pilo-transcript-history-";
static HISTORY_RPC_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Deserialize, PartialEq, Eq, Serialize)]
struct HistoryCursor {
    id: String,
    end: Option<usize>,
}

#[derive(Deserialize)]
struct HistoryPage {
    id: String,
    leaf: Option<String>,
    cursor: Option<HistoryCursor>,
    jsonl: Option<String>,
    error: Option<String>,
}

pub(super) struct HistoryReply {
    id: String,
    reply: oneshot::Sender<Result<(String, HistoryPage), String>>,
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
            let _ = reply.reply.send(Ok((request.id.clone(), page)));
        }
    }

    pub(super) fn receive_history_error(&self, id: &str, message: &serde_json::Value) {
        if message["success"] != false {
            return;
        }
        let mut pending = self
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if pending.as_ref().is_some_and(|reply| reply.id == id)
            && let Some(reply) = pending.take()
        {
            let _ = reply.reply.send(Err(message["error"]
                .as_str()
                .unwrap_or("Pi transcript history command failed")
                .to_owned()));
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
        loop {
            let page = self
                .read_history_page(leaf.as_ref(), cursor.as_ref(), None)
                .await?;
            if leaf.as_ref().is_some_and(|leaf| *leaf != page.leaf) {
                return Err("Pi transcript branch changed while paging".to_owned());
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
        tokio::task::spawn_blocking(move || {
            crate::session_history::project_temporary_history(pages, window, leaf.flatten())
        })
        .await
        .map_err(|error| format!("Pi transcript projection failed: {error}"))?
    }

    async fn read_history_page(
        &self,
        leaf: Option<&Option<String>>,
        cursor: Option<&HistoryCursor>,
        entry: Option<&str>,
    ) -> Result<HistoryPage, String> {
        let _rpc = self.turn.history_rpc.lock().await;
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
        let mut arguments = json!({"id": id, "cursor": cursor});
        if let Some(entry) = entry {
            arguments["entry"] = json!(entry);
        }
        if let Some(leaf) = leaf {
            arguments["leaf"] = json!(leaf);
        }
        let result = async {
            self.session
                .lock()
                .await
                .send_rpc(json!({
                    "id": id,
                    "type": "prompt",
                    "message": format!("/pilo-transcript-history {arguments}"),
                }))
                .await?;
            let (dialog, page) = receiver
                .await
                .map_err(|_| "Pi transcript history reply was cancelled".to_owned())??;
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
                None => Ok(page),
            }
        };
        let result = tokio::time::timeout(Duration::from_secs(5), result).await;
        self.turn
            .history_reply
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        result.map_err(|_| "Pi transcript history page timed out".to_owned())?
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
        let mut cursor = None;
        let mut bytes = VecDeque::new();
        loop {
            let page = process
                .read_history_page(None, cursor.as_ref(), Some(entry))
                .await?;
            let encoded = page
                .jsonl
                .ok_or_else(|| "Pi transcript image page has no data".to_owned())?;
            let page_bytes = STANDARD
                .decode(encoded)
                .map_err(|error| error.to_string())?;
            if page_bytes.is_empty()
                || bytes.iter().map(Vec::len).sum::<usize>() + page_bytes.len() > 32 * 1024 * 1024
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
    }

    pub(crate) async fn transcript_snapshot(
        &self,
        history_cache: &tokio::sync::Mutex<SessionHistoryCache>,
        session_key: &str,
        window: TranscriptWindow,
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
            process
                .turn
                .snapshot_in_memory(&process.events, session_key, window, || {
                    process.temporary_history(window)
                })
                .await?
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
