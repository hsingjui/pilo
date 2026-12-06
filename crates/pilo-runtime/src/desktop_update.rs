//! Desktop software updates requested by local clients (`pilo update`): the Host
//! queues check/install requests for the desktop shell and waits for its receipt.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex as SyncMutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use tokio::{
    sync::{Mutex, mpsc, oneshot, watch},
    time::Instant,
};

use crate::{
    Runtime,
    host_api::{ErrorCode, HostApiError},
    local_ipc::RESPONSE_WRITTEN,
    navigation::CALLER_LEFT,
};

/// How long a request waits for the desktop UI to start taking update requests.
const UI_READY_TIMEOUT: Duration = Duration::from_secs(30);
/// How long the desktop UI has to check for updates and fetch release notes.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// How long the desktop UI has to download, verify and stage an update.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);

/// One software update request for the desktop UI; answered with `DesktopUpdater::complete`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateRequest {
    pub id: u64,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_restart: Option<bool>,
    /// Time left, when taken, to complete it; past that it must not trigger actions.
    pub expires_in_ms: u64,
}

struct Pending {
    receipt: oneshot::Sender<Result<Value, HostApiError>>,
    deadline: Instant,
    caller: Option<watch::Receiver<bool>>,
    response_written: Option<watch::Receiver<bool>>,
}

impl Pending {
    fn time_left(&self) -> Option<Duration> {
        let left = self.deadline.saturating_duration_since(Instant::now());
        (!left.is_zero()
            && !self.receipt.is_closed()
            && !self.caller.as_ref().is_some_and(|caller| *caller.borrow()))
        .then_some(left)
    }
}

/// The queue between local clients (`pilo update`) and the desktop shell's updater.
pub struct DesktopUpdater {
    sender: mpsc::UnboundedSender<DesktopUpdateRequest>,
    receiver: Mutex<mpsc::UnboundedReceiver<DesktopUpdateRequest>>,
    pending: SyncMutex<HashMap<u64, Pending>>,
    ready: watch::Sender<bool>,
    closed: watch::Sender<bool>,
    next_id: AtomicU64,
    ui_ready_timeout: Duration,
    check_timeout: Duration,
    install_timeout: Duration,
}

impl Default for DesktopUpdater {
    fn default() -> Self {
        let (sender, receiver) = mpsc::unbounded_channel();
        Self {
            sender,
            receiver: Mutex::new(receiver),
            pending: SyncMutex::default(),
            ready: watch::channel(false).0,
            closed: watch::channel(false).0,
            next_id: AtomicU64::new(1),
            ui_ready_timeout: UI_READY_TIMEOUT,
            check_timeout: CHECK_TIMEOUT,
            install_timeout: INSTALL_TIMEOUT,
        }
    }
}

impl DesktopUpdater {
    /// Waits for the next update request the desktop UI should handle; `None` once closed.
    /// The first call marks the UI ready. Expired and cancelled requests are skipped.
    pub async fn next(&self) -> Option<DesktopUpdateRequest> {
        self.ready.send_replace(true);
        let mut closed = self.closed.subscribe();
        let mut receiver = self.receiver.lock().await;
        loop {
            if *closed.borrow() {
                return None;
            }
            let mut request = tokio::select! {
                request = receiver.recv() => request?,
                _ = closed.changed() => return None,
            };
            if let Some(left) = self.time_left(request.id) {
                request.expires_in_ms = u64::try_from(left.as_millis()).unwrap_or(u64::MAX);
                return Some(request);
            }
        }
    }

    /// Whether request `id` is still active: its caller is waiting and its deadline
    /// has not passed. The desktop shell checks this before staging or restarting.
    pub fn is_current(&self, id: u64) -> bool {
        self.time_left(id).is_some()
    }

    /// The desktop UI's receipt for request `id`.
    pub fn complete(
        &self,
        id: u64,
        result: Option<Value>,
        error_code: Option<String>,
        error_message: Option<String>,
    ) {
        let _ = self.send_receipt(id, result, error_code, error_message);
    }

    /// Completes the Host call and confirms that local IPC wrote its success frame.
    pub async fn complete_and_wait(
        &self,
        id: u64,
        result: Option<Value>,
        error_code: Option<String>,
        error_message: Option<String>,
    ) -> bool {
        let success = result.is_some() && error_message.is_none();
        let completion = self.send_receipt(id, result, error_code, error_message);
        if !success {
            return true;
        }
        let Some((mut written, deadline)) = completion else {
            return false;
        };
        matches!(
            tokio::time::timeout_at(deadline, written.wait_for(|written| *written)).await,
            Ok(Ok(_))
        )
    }

    fn send_receipt(
        &self,
        id: u64,
        result: Option<Value>,
        error_code: Option<String>,
        error_message: Option<String>,
    ) -> Option<(watch::Receiver<bool>, Instant)> {
        let pending = self.lock_pending().remove(&id)?;
        pending.time_left()?;
        let outcome = match (result, error_message) {
            (_, Some(message)) => Err(HostApiError::new(
                parse_error_code(error_code.as_deref()),
                message,
            )),
            (Some(value), None) => Ok(value),
            (None, None) => Err(HostApiError::internal(
                "the Pilo window returned an empty update response",
            )),
        };
        pending.receipt.send(outcome).ok()?;
        pending
            .response_written
            .map(|written| (written, pending.deadline))
    }

    fn time_left(&self, id: u64) -> Option<Duration> {
        self.lock_pending().get(&id)?.time_left()
    }

    pub fn close(&self) {
        self.closed.send_replace(true);
        self.lock_pending().clear();
    }

    async fn dispatch(
        &self,
        action: &'static str,
        no_restart: Option<bool>,
        timeout: Duration,
    ) -> Result<Value, HostApiError> {
        let caller = CALLER_LEFT.try_with(Clone::clone).ok();
        let mut disconnect = caller.clone();
        let caller_left = async {
            match disconnect.as_mut() {
                Some(left) => {
                    let _ = left.wait_for(|left| *left).await;
                }
                None => std::future::pending().await,
            }
        };
        tokio::pin!(caller_left);
        let mut ready = self.ready.subscribe();
        tokio::select! {
            ready = tokio::time::timeout(self.ui_ready_timeout, ready.wait_for(|ready| *ready)) => {
                ready
                    .map_err(|_| unavailable("the Pilo window did not become ready to handle updates"))?
                    .map_err(|_| unavailable("the Pilo window is closing"))?;
            }
            () = &mut caller_left => return Err(caller_gone()),
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (receipt, answer) = oneshot::channel();
        let deadline = Instant::now() + timeout;
        self.lock_pending().insert(
            id,
            Pending {
                receipt,
                deadline,
                caller,
                response_written: RESPONSE_WRITTEN.try_with(Clone::clone).ok(),
            },
        );
        let request = DesktopUpdateRequest {
            id,
            action: action.to_owned(),
            no_restart,
            expires_in_ms: 0,
        };
        if self.sender.send(request).is_err() {
            self.lock_pending().remove(&id);
            return Err(unavailable("the Pilo window is closing"));
        }
        let outcome = tokio::select! {
            biased;
            () = &mut caller_left => {
                self.lock_pending().remove(&id);
                return Err(caller_gone());
            }
            () = tokio::time::sleep_until(deadline) => {
                self.lock_pending().remove(&id);
                return Err(HostApiError::new(
                    ErrorCode::Timeout,
                    format!("the Pilo window did not complete the update {action} in time"),
                ));
            }
            answer = answer => answer,
        };
        match outcome {
            Ok(result) => result,
            Err(_) => Err(unavailable("the Pilo window is closing")),
        }
    }

    fn lock_pending(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Pending>> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Runtime {
    pub fn desktop_updater(&self) -> Arc<DesktopUpdater> {
        self.desktop_updater.clone()
    }
}

pub(crate) async fn check(runtime: &Runtime) -> Result<Value, HostApiError> {
    runtime
        .desktop_updater
        .dispatch("check", None, runtime.desktop_updater.check_timeout)
        .await
}

pub(crate) async fn install(
    runtime: &Runtime,
    no_restart: Option<bool>,
) -> Result<Value, HostApiError> {
    runtime
        .desktop_updater
        .dispatch(
            "install",
            Some(no_restart.unwrap_or(false)),
            runtime.desktop_updater.install_timeout,
        )
        .await
}

fn parse_error_code(code: Option<&str>) -> ErrorCode {
    match code {
        Some("conflict") => ErrorCode::Conflict,
        Some("unavailable") => ErrorCode::Unavailable,
        Some("invalid_params") => ErrorCode::InvalidParams,
        Some("timeout") => ErrorCode::Timeout,
        _ => ErrorCode::Internal,
    }
}

fn caller_gone() -> HostApiError {
    unavailable("the caller disconnected before the update request completed")
}

fn unavailable(message: &str) -> HostApiError {
    HostApiError::new(ErrorCode::Unavailable, message)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn quick() -> DesktopUpdater {
        let (sender, receiver) = mpsc::unbounded_channel();
        DesktopUpdater {
            sender,
            receiver: Mutex::new(receiver),
            pending: SyncMutex::default(),
            ready: watch::channel(false).0,
            closed: watch::channel(false).0,
            next_id: AtomicU64::new(1),
            ui_ready_timeout: Duration::from_millis(80),
            check_timeout: Duration::from_millis(80),
            install_timeout: Duration::from_millis(80),
        }
    }

    #[tokio::test]
    async fn delivers_check_and_install_results() {
        let updater = Arc::new(DesktopUpdater::default());
        let ui = {
            let updater = updater.clone();
            tokio::spawn(async move {
                let first = updater.next().await.unwrap();
                assert_eq!(first.action, "check");
                assert_eq!(first.no_restart, None);
                updater.complete(
                    first.id,
                    Some(json!({"status": "available", "version": "0.7.0"})),
                    None,
                    None,
                );

                let second = updater.next().await.unwrap();
                assert_eq!(second.action, "install");
                assert_eq!(second.no_restart, Some(true));
                updater.complete(
                    second.id,
                    Some(json!({"status": "ready_to_restart", "version": "0.7.0"})),
                    None,
                    None,
                );
            })
        };

        let checked = updater
            .dispatch("check", None, Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(checked["version"], "0.7.0");

        let installed = updater
            .dispatch("install", Some(true), Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(installed["status"], "ready_to_restart");

        ui.await.unwrap();
        updater.close();
        assert!(updater.next().await.is_none());
    }

    #[tokio::test]
    async fn propagates_error_codes_from_desktop_shell() {
        let updater = Arc::new(DesktopUpdater::default());
        let ui = {
            let updater = updater.clone();
            tokio::spawn(async move {
                let request = updater.next().await.unwrap();
                updater.complete(
                    request.id,
                    None,
                    Some("conflict".into()),
                    Some("cannot install on AppImage".into()),
                );
            })
        };

        let error = updater
            .dispatch("install", Some(false), Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::Conflict);
        assert_eq!(error.message, "cannot install on AppImage");
        ui.await.unwrap();
    }

    #[tokio::test]
    async fn times_out_when_window_not_ready_or_slow() {
        let updater = quick();
        let error = updater
            .dispatch("check", None, updater.check_timeout)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);

        updater.ready.send_replace(true);
        let error = updater
            .dispatch("check", None, updater.check_timeout)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::Timeout);
    }

    #[tokio::test]
    async fn caller_disconnect_cancels_pending_request() {
        let updater = Arc::new(DesktopUpdater::default());
        let (left_tx, left_rx) = watch::channel(false);
        let caller = {
            let updater = updater.clone();
            tokio::spawn(CALLER_LEFT.scope(left_rx, async move {
                updater
                    .dispatch("install", Some(false), Duration::from_secs(5))
                    .await
            }))
        };
        let request = updater.next().await.unwrap();
        assert!(updater.is_current(request.id));
        left_tx.send_replace(true);
        let error = caller.await.unwrap().unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
        assert!(!updater.is_current(request.id));
    }
}
