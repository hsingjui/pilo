use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Weak},
};

use super::host_paths::HostPaths;
use pilo_protocol::SessionFile;
use rusqlite::{Connection as SqliteConnection, Transaction, TransactionBehavior};
use serde_json::Value;

use pilo_domain::{ConnectionKind, Project, SessionIndexEntry, SessionReconcileResult};
use pilo_shared::paths::windows_compare_key;

use super::{
    pi_workspace,
    server_client::{ServerClient, ServerManager},
    storage,
};

#[derive(Clone, Copy)]
pub(crate) enum SessionScanClient<'a> {
    Managed(&'a ServerManager),
    Existing(&'a ServerClient),
}

const INITIAL_SESSION_INDEX_LIMIT: usize = 10;
pub const BACKGROUND_SESSION_INDEX_BATCH: usize = 64;
/// 会话头 cwd 是否属于该项目。Windows 上 `fs::canonicalize` 会把项目路径写成
/// `\\?\C:\...`，而 Pi 写入会话头的 cwd 是普通形式；两者是同一目录，比较前必须归一化，
/// 否则带前缀的项目会把所有会话都过滤掉（索引永远为空）。
fn session_cwd_matches(header_cwd: Option<&str>, project_path: &str, local_windows: bool) -> bool {
    let Some(cwd) = header_cwd else {
        return false;
    };
    cwd == project_path
        || (local_windows && windows_compare_key(cwd) == windows_compare_key(project_path))
}

#[derive(Default)]
pub struct BackgroundSessionIndexManager {
    projects: HashMap<String, BackgroundSessionIndexProject>,
    scan_locks: HashMap<String, Weak<tokio::sync::Mutex<()>>>,
}

#[derive(Default)]
struct BackgroundSessionIndexProject {
    running: bool,
    generation: u64,
    pending_paths: BTreeMap<String, u64>,
}

impl BackgroundSessionIndexManager {
    pub(crate) fn scan_lock(&mut self, project_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.scan_locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = self.scan_locks.get(project_id).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        self.scan_locks
            .insert(project_id.to_owned(), Arc::downgrade(&lock));
        lock
    }

    pub fn enqueue(&mut self, project_id: &str, paths: Vec<String>) -> bool {
        if paths.is_empty() {
            return false;
        }
        let state = self.projects.entry(project_id.to_owned()).or_default();
        state.generation = state.generation.wrapping_add(1).max(1);
        let generation = state.generation;
        for path in paths {
            state.pending_paths.insert(path, generation);
        }
        if state.running {
            false
        } else {
            state.running = true;
            true
        }
    }

    pub fn next_batch_or_finish(
        &mut self,
        project_id: &str,
        limit: usize,
    ) -> Option<Vec<(String, u64)>> {
        let empty = self
            .projects
            .get(project_id)
            .is_none_or(|state| state.pending_paths.is_empty());
        if empty {
            self.projects.remove(project_id);
            return None;
        }
        let state = self.projects.get(project_id)?;
        Some(
            state
                .pending_paths
                .iter()
                .take(limit)
                .map(|(path, generation)| (path.clone(), *generation))
                .collect(),
        )
    }

    pub fn complete_batch(&mut self, project_id: &str, batch: &[(String, u64)]) {
        let Some(state) = self.projects.get_mut(project_id) else {
            return;
        };
        for (path, completed_generation) in batch {
            if state.pending_paths.get(path) == Some(completed_generation) {
                state.pending_paths.remove(path);
            }
        }
    }

    pub fn worker_aborted(&mut self, project_id: &str) {
        let remove = match self.projects.get_mut(project_id) {
            Some(state) => {
                state.running = false;
                state.pending_paths.is_empty()
            }
            None => false,
        };
        if remove {
            self.projects.remove(project_id);
        }
    }
}

#[derive(Debug)]
struct SessionFileMeta {
    path: String,
    size: u64,
    mtime_ns: u64,
    header: Value,
    unchanged: bool,
    deferred: bool,
    name: Option<String>,
    first_user_message_preview: Option<String>,
    name_scanned: bool,
}

impl SessionFileMeta {
    /// The fingerprint to store when this scan searched the whole file for a name.
    fn name_scan(&self) -> Option<(u64, u64)> {
        self.name_scanned.then_some((self.size, self.mtime_ns))
    }
}

pub struct SessionReconcileWork {
    pub result: SessionReconcileResult,
    pub deferred_paths: Vec<String>,
    /// Every name that keyed a session the scan found gone.
    pub removed_names: Vec<String>,
}

// Index writes read (get_session) and then write in the same transaction. Under WAL a deferred
// transaction that already holds a read snapshot cannot be upgraded to a write when another
// writer committed in the meantime: SQLite fails immediately with SQLITE_BUSY and busy_timeout
// does not apply. BEGIN IMMEDIATE takes the write lock up front so contention is waited out.
fn write_transaction(db: &mut SqliteConnection) -> Result<Transaction<'_>, String> {
    db.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())
}

pub(crate) async fn reconcile(
    host_paths: &HostPaths,
    database: &storage::Database,
    client: SessionScanClient<'_>,
    project: &Project,
) -> Result<SessionReconcileWork, String> {
    let id = project.id.clone();
    if project.default_workspace_pending() {
        return Ok(SessionReconcileWork {
            result: SessionReconcileResult {
                sessions: database
                    .read(move |db| storage::list_sessions(db, &id))
                    .await?,
                ..SessionReconcileResult::default()
            },
            deferred_paths: Vec::new(),
            removed_names: Vec::new(),
        });
    }
    let session_project =
        pi_workspace::resolve_session_project_with_paths(host_paths, database, project).await?;
    let (cached, name_scans) = database
        .read(move |db| {
            Ok((
                storage::list_sessions(db, &id)?,
                storage::session_name_scans(db, &id)?,
            ))
        })
        .await?;
    let files = scan_files(
        client,
        &session_project,
        &cached,
        &name_scans,
        Some(INITIAL_SESSION_INDEX_LIMIT),
        &[],
    )
    .await?;
    let project = project.clone();
    database
        .write(move |db| apply_reconcile(db, &project, &session_project, &cached, files))
        .await
}

fn apply_reconcile(
    db: &mut SqliteConnection,
    project: &Project,
    session_project: &Project,
    cached: &[SessionIndexEntry],
    mut files: Vec<SessionFileMeta>,
) -> Result<SessionReconcileWork, String> {
    // Cold-start scans from pilo-server can arrive in worker completion order
    // rather than mtime order. Sort newest-first so duplicate pi_session_id
    // resolution matches reconcile_paths deterministically.
    files.sort_by(|left, right| {
        right
            .mtime_ns
            .cmp(&left.mtime_ns)
            .then_with(|| right.path.cmp(&left.path))
    });
    let cached_by_path = cached
        .iter()
        .map(|session| (session.session_path.as_str(), session))
        .collect::<HashMap<_, _>>();
    let mut result = SessionReconcileResult::default();
    let mut seen = Vec::with_capacity(files.len());
    let mut seen_pi_ids = HashSet::with_capacity(files.len());
    let mut deferred_paths = Vec::new();
    let local_windows =
        cfg!(windows) && matches!(session_project.connection.kind, ConnectionKind::Local);
    let transaction = write_transaction(db)?;

    for file in files {
        let previous = cached_by_path.get(file.path.as_str()).copied();
        if file.unchanged {
            if let Some(prev) = previous
                && seen_pi_ids.insert(prev.pi_session_id.clone())
            {
                seen.push(file.path);
                result.unchanged += 1;
            }
            continue;
        }
        if file.deferred {
            if let Some(prev) = previous
                && !seen_pi_ids.insert(prev.pi_session_id.clone())
            {
                continue;
            }
            seen.push(file.path.clone());
            deferred_paths.push(file.path);
            continue;
        }
        if file.header.get("type").and_then(Value::as_str) != Some("session")
            || file
                .header
                .get("id")
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
        {
            // A parse failure is not a deletion; retain the last usable index entry.
            if let Some(prev) = previous
                && seen_pi_ids.insert(prev.pi_session_id.clone())
            {
                seen.push(file.path);
            }
            continue;
        }
        if !session_cwd_matches(
            file.header.get("cwd").and_then(Value::as_str),
            &session_project.path,
            local_windows,
        ) {
            continue;
        }

        let name_scan = file.name_scan();
        let entry = build_index_entry(project, file, previous)?;
        if !seen_pi_ids.insert(entry.pi_session_id.clone()) {
            // A newer file in this scan already owns this pi_session_id.
            continue;
        }
        if let Some((existing_path, _)) =
            storage::find_session_by_pi_id(&transaction, &project.id, &entry.pi_session_id)?
            && existing_path != entry.session_path
        {
            storage::delete_session_index_row(&transaction, &project.id, &existing_path)?;
        }
        seen.push(entry.session_path.clone());
        storage::upsert_session(&transaction, &entry)?;
        storage::set_session_name_scan(&transaction, &project.id, &entry.session_path, name_scan)?;
        if previous.is_some() {
            result.updated += 1;
        } else {
            result.added += 1;
        }
    }

    let (removed, removed_names) =
        storage::remove_missing_sessions(&transaction, &project.id, &seen)?;
    result.removed = removed;
    transaction.commit().map_err(|error| error.to_string())?;
    result.sessions = storage::list_sessions(db, &project.id)?;
    Ok(SessionReconcileWork {
        result,
        deferred_paths,
        removed_names,
    })
}

pub(crate) async fn reconcile_paths(
    host_paths: &HostPaths,
    database: &storage::Database,
    client: SessionScanClient<'_>,
    project: &Project,
    paths: &[String],
    removed_paths: &[String],
) -> Result<(usize, Vec<String>), String> {
    if paths.is_empty() && removed_paths.is_empty() {
        return Ok((0, Vec::new()));
    }
    let session_project =
        pi_workspace::resolve_session_project_with_paths(host_paths, database, project).await?;
    let files = if paths.is_empty() {
        Vec::new()
    } else {
        scan_files(client, &session_project, &[], &HashMap::new(), None, paths).await?
    };
    let project = project.clone();
    let removed_paths = removed_paths.to_vec();
    database
        .write(move |db| {
            apply_reconcile_paths(db, &project, &session_project, files, &removed_paths)
        })
        .await
}

fn apply_reconcile_paths(
    db: &mut SqliteConnection,
    project: &Project,
    session_project: &Project,
    files: Vec<SessionFileMeta>,
    removed_paths: &[String],
) -> Result<(usize, Vec<String>), String> {
    let local_windows =
        cfg!(windows) && matches!(session_project.connection.kind, ConnectionKind::Local);
    let transaction = write_transaction(db)?;
    let mut changed = 0_usize;
    let mut removed_names = Vec::new();
    for path in removed_paths {
        let names = storage::remove_session_for_project(&transaction, &project.id, path)?;
        if !names.is_empty() {
            changed += 1;
            removed_names.extend(names);
        }
    }
    for file in files {
        if file.unchanged || file.deferred {
            continue;
        }
        if file.header.get("type").and_then(Value::as_str) != Some("session")
            || file
                .header
                .get("id")
                .and_then(Value::as_str)
                .is_none_or(str::is_empty)
        {
            continue;
        }
        if !session_cwd_matches(
            file.header.get("cwd").and_then(Value::as_str),
            &session_project.path,
            local_windows,
        ) {
            continue;
        }
        let previous = storage::get_session(&transaction, &file.path, Some(&project.id))?;
        let name_scan = file.name_scan();
        let entry = build_index_entry(project, file, previous.as_ref())?;
        if let Some((existing_path, existing_mtime_ns)) =
            storage::find_session_by_pi_id(&transaction, &project.id, &entry.pi_session_id)?
            && existing_path != entry.session_path
        {
            if (entry.file_mtime_ns, entry.session_path.as_str())
                > (existing_mtime_ns, existing_path.as_str())
            {
                storage::delete_session_index_row(&transaction, &project.id, &existing_path)?;
            } else {
                continue;
            }
        }
        storage::upsert_session(&transaction, &entry)?;
        storage::set_session_name_scan(&transaction, &project.id, &entry.session_path, name_scan)?;
        changed += 1;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok((changed, removed_names))
}

async fn scan_files(
    client: SessionScanClient<'_>,
    project: &Project,
    cached: &[SessionIndexEntry],
    name_scans: &HashMap<String, (u64, u64)>,
    summary_limit: Option<usize>,
    paths: &[String],
) -> Result<Vec<SessionFileMeta>, String> {
    let known = cached
        .iter()
        .map(|session| known_file(session, name_scans))
        .collect::<Vec<_>>();
    let params = serde_json::json!({
        "project": project.path,
        "known": known,
        "summaryLimit": summary_limit,
        "paths": paths,
    });
    let files: Vec<SessionFile> = match client {
        SessionScanClient::Managed(servers) => {
            servers
                .request_typed(&project.connection, "session.scan", params)
                .await?
        }
        // A background watcher must not reconnect or replace a newer client.
        SessionScanClient::Existing(client) => serde_json::from_value(
            client.request("session.scan", params).await?,
        )
        .map_err(|error| format!("invalid pilo-server response for session.scan: {error}"))?,
    };
    Ok(files
        .into_iter()
        .map(|file| SessionFileMeta {
            path: file.path,
            size: file.size,
            mtime_ns: file.mtime_ns,
            header: file.header,
            unchanged: file.unchanged,
            deferred: file.deferred,
            name: file.name,
            first_user_message_preview: file.first_user_message_preview,
            name_scanned: file.name_scanned,
        })
        .collect())
}

/// One indexed file as `session.scan` compares it. An untitled file asks
/// pilo-server to recover its name, unless the Host stored that this very
/// fingerprint was already searched whole: pilo-server's own progress is lost
/// when it restarts, and searching every untitled file again is a full read.
fn known_file(session: &SessionIndexEntry, name_scans: &HashMap<String, (u64, u64)>) -> Value {
    let untitled = session
        .name
        .as_deref()
        .is_none_or(|name| name.trim().is_empty());
    let confirmed =
        name_scans.get(&session.session_path) == Some(&(session.file_size, session.file_mtime_ns));
    serde_json::json!({
        "path": session.session_path,
        "size": session.file_size,
        "mtimeNs": session.file_mtime_ns,
        "recoverName": untitled && !confirmed,
    })
}

fn build_index_entry(
    project: &Project,
    file: SessionFileMeta,
    previous: Option<&SessionIndexEntry>,
) -> Result<SessionIndexEntry, String> {
    let pi_session_id = file
        .header
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("session '{}' has no id", file.path))?
        .to_owned();
    // Local-Pi SSH sessions are stored under a local anchor directory, but
    // the indexed workspace identity remains the authoritative remote cwd.
    let cwd = project.path.clone();
    let created_at = file
        .header
        .get("timestamp")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();

    Ok(SessionIndexEntry {
        connection_id: project.connection.id.clone(),
        project_id: project.id.clone(),
        pi_session_id,
        session_path: file.path,
        name: file
            .name
            .or_else(|| previous.and_then(|value| value.name.clone())),
        cwd,
        created_at: created_at.clone(),
        updated_at: previous
            .map(|value| value.updated_at.clone())
            .unwrap_or(created_at),
        message_count: previous.map(|value| value.message_count).unwrap_or(0),
        last_message_at: previous.and_then(|value| value.last_message_at.clone()),
        first_user_message_preview: file
            .first_user_message_preview
            .or_else(|| previous.and_then(|value| value.first_user_message_preview.clone())),
        file_size: file.size,
        file_mtime_ns: file.mtime_ns,
        // Indexing extracts metadata, not full history, even when a missing title needs a full
        // streaming scan. Record the observed size rather than a full-history parser cursor.
        last_offset: file.size,
        indexed_at_ms: storage::now_ms(),
        pinned: previous.is_some_and(|value| value.pinned),
        title_override: previous.and_then(|value| value.title_override.clone()),
        archived_at: previous.and_then(|value| value.archived_at),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pilo_domain::{Connection, ConnectionKind, ProjectMetadata};

    fn test_project() -> Project {
        Project {
            id: "project:local:/work".to_owned(),
            name: "work".to_owned(),
            path: "/work".to_owned(),
            connection: Connection {
                id: "local".to_owned(),
                name: "Local".to_owned(),
                pi_executable: None,
                pi_runtime: pilo_domain::PiRuntime::default(),
                kind: ConnectionKind::Local,
                shown_in_home: true,
            },
            metadata: ProjectMetadata {
                cwd: "/work".to_owned(),
                git_branch: Some("main".to_owned()),
                pi_version: "1.0.0".to_owned(),
                refreshed_at_ms: 1,
            },
            created_at_ms: 1,
            last_opened_at_ms: 1,
        }
    }

    #[test]
    fn lightweight_index_uses_scan_summary_without_parsing_session_body() {
        let project = test_project();
        let entry = build_index_entry(
            &project,
            SessionFileMeta {
                path: "/sessions/a.jsonl".to_owned(),
                size: 500 * 1024 * 1024,
                mtime_ns: 42,
                header: serde_json::json!({
                    "type": "session",
                    "id": "session-a",
                    "timestamp": "2026-01-01T00:00:00.000Z",
                    "cwd": "/work"
                }),
                unchanged: false,
                deferred: false,
                name: Some("Indexed name".to_owned()),
                first_user_message_preview: Some("hello world".to_owned()),
                name_scanned: false,
            },
            None,
        )
        .unwrap();

        assert_eq!(entry.name.as_deref(), Some("Indexed name"));
        assert_eq!(
            entry.first_user_message_preview.as_deref(),
            Some("hello world")
        );
        assert_eq!(entry.message_count, 0);
        assert_eq!(entry.last_message_at, None);
        assert_eq!(entry.last_offset, entry.file_size);
    }

    #[test]
    fn lightweight_index_preserves_cached_summary_when_scan_has_no_new_summary() {
        let project = test_project();
        let previous = SessionIndexEntry {
            connection_id: "local".to_owned(),
            project_id: project.id.clone(),
            pi_session_id: "session-a".to_owned(),
            session_path: "/sessions/a.jsonl".to_owned(),
            name: Some("Existing name".to_owned()),
            cwd: "/work".to_owned(),
            created_at: "2026-01-01T00:00:00.000Z".to_owned(),
            updated_at: "2026-01-01T00:00:00.000Z".to_owned(),
            message_count: 99,
            last_message_at: Some("2026-01-01T01:00:00.000Z".to_owned()),
            first_user_message_preview: Some("existing preview".to_owned()),
            file_size: 100,
            file_mtime_ns: 1,
            last_offset: 100,
            indexed_at_ms: 1,
            pinned: true,
            title_override: None,
            archived_at: None,
        };
        let entry = build_index_entry(
            &project,
            SessionFileMeta {
                path: previous.session_path.clone(),
                size: 200,
                mtime_ns: 2,
                header: serde_json::json!({
                    "type": "session",
                    "id": "session-a",
                    "timestamp": "2026-01-01T00:00:00.000Z",
                    "cwd": "/work"
                }),
                unchanged: false,
                deferred: false,
                name: None,
                first_user_message_preview: None,
                name_scanned: false,
            },
            Some(&previous),
        )
        .unwrap();

        assert_eq!(entry.name, previous.name);
        assert_eq!(
            entry.first_user_message_preview,
            previous.first_user_message_preview
        );
        assert_eq!(entry.message_count, previous.message_count);
        assert_eq!(entry.last_message_at, previous.last_message_at);
        assert_eq!(entry.last_offset, 200);
        assert!(entry.pinned);
    }

    #[test]
    fn background_index_manager_merges_pending_paths_without_starting_a_second_worker() {
        let mut manager = BackgroundSessionIndexManager::default();
        assert!(manager.enqueue("project", vec!["b".to_owned(), "a".to_owned()]));
        assert!(!manager.enqueue("project", vec!["c".to_owned()]));

        let first = manager.next_batch_or_finish("project", 2).unwrap();
        assert_eq!(
            first
                .iter()
                .map(|(path, _)| path.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b"]
        );

        assert!(!manager.enqueue("project", vec!["a".to_owned()]));
        manager.complete_batch("project", &first);
        let second = manager.next_batch_or_finish("project", 8).unwrap();
        assert_eq!(
            second
                .iter()
                .map(|(path, _)| path.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "c"]
        );
        manager.complete_batch("project", &second);
        assert!(manager.next_batch_or_finish("project", 8).is_none());
    }

    #[test]
    fn background_index_manager_keeps_inflight_paths_after_worker_abort() {
        let mut manager = BackgroundSessionIndexManager::default();
        assert!(manager.enqueue("project", vec!["a".to_owned()]));
        let first = manager.next_batch_or_finish("project", 8).unwrap();
        assert_eq!(first[0].0, "a");

        manager.worker_aborted("project");
        assert!(manager.enqueue("project", vec!["b".to_owned()]));
        let retried = manager.next_batch_or_finish("project", 8).unwrap();
        assert_eq!(
            retried
                .iter()
                .map(|(path, _)| path.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b"]
        );
    }

    #[test]
    fn session_cwd_matches_verbatim_project_paths() {
        for (header_cwd, project_path, expected) in [
            (Some(r"E:\my_projects\pilo"), r"E:\my_projects\pilo", true),
            (
                Some(r"E:\my_projects\pilo"),
                r"\\?\E:\my_projects\pilo",
                true,
            ),
            (
                Some(r"\\?\E:\my_projects\pilo"),
                r"E:\my_projects\pilo",
                true,
            ),
            (None, r"E:\my_projects\pilo", false),
            (
                Some(r"E:\my_projects\other"),
                r"\\?\E:\my_projects\pilo",
                false,
            ),
            (Some("/root/code/pilo"), "/root/code/pilo", true),
            (Some("/root/code/pilo"), "/root/code/other", false),
        ] {
            assert_eq!(
                session_cwd_matches(header_cwd, project_path, true),
                expected,
                "cwd={header_cwd:?} project={project_path}"
            );
        }
    }

    #[test]
    fn verbatim_windows_paths_lose_their_prefix() {
        use pilo_shared::paths::strip_verbatim;

        for (input, expected) in [
            (r"\\?\UNC\server\share\code", r"\\server\share\code"),
            (r"\\?\E:\my_projects\pilo", r"E:\my_projects\pilo"),
            (r"E:\my_projects\pilo", r"E:\my_projects\pilo"),
            ("/root/code/pilo", "/root/code/pilo"),
        ] {
            assert_eq!(strip_verbatim(input), expected, "input={input}");
        }
    }

    #[test]
    fn session_cwd_uses_windows_comparison_only_for_local_windows() {
        assert!(session_cwd_matches(
            Some("//?/e:/My_Projects/Pilo"),
            r"E:\my_projects\pilo",
            true
        ));
        assert!(!session_cwd_matches(
            Some("/root/Code/pilo"),
            "/root/code/pilo",
            false
        ));
    }

    fn indexed(name: Option<&str>, file_size: u64, file_mtime_ns: u64) -> SessionIndexEntry {
        SessionIndexEntry {
            connection_id: "local".to_owned(),
            project_id: test_project().id,
            pi_session_id: "session-a".to_owned(),
            session_path: "/sessions/a.jsonl".to_owned(),
            name: name.map(str::to_owned),
            cwd: "/work".to_owned(),
            created_at: String::new(),
            updated_at: String::new(),
            message_count: 0,
            last_message_at: None,
            first_user_message_preview: None,
            file_size,
            file_mtime_ns,
            last_offset: file_size,
            indexed_at_ms: 0,
            pinned: false,
            title_override: None,
            archived_at: None,
        }
    }

    #[test]
    fn confirmed_untitled_fingerprint_skips_name_recovery_until_the_file_changes() {
        let scans = HashMap::from([("/sessions/a.jsonl".to_owned(), (100, 7))]);
        let recover = |session: &SessionIndexEntry, scans: &HashMap<String, (u64, u64)>| {
            known_file(session, scans)["recoverName"].as_bool().unwrap()
        };

        // Searched whole at this size and mtime: no full read after a server restart.
        assert!(!recover(&indexed(None, 100, 7), &scans));
        assert!(!recover(&indexed(Some("  "), 100, 7), &scans));
        // The file changed since, or was never confirmed: recover as before.
        assert!(recover(&indexed(None, 120, 8), &scans));
        assert!(recover(&indexed(None, 100, 7), &HashMap::new()));
        // A named file never asks.
        assert!(!recover(&indexed(Some("Title"), 120, 8), &HashMap::new()));
    }

    #[test]
    fn name_scan_fingerprints_round_trip_through_the_index() {
        let db = storage::Database::open_in_memory().unwrap();
        db.write_blocking(|db| {
            let mut project = test_project();
            project.connection = storage::ensure_local_connection(db).unwrap();
            storage::upsert_project(db, &project).unwrap();
            let session = indexed(None, 100, 7);
            storage::upsert_session(db, &session).unwrap();
            assert!(
                storage::session_name_scans(db, &project.id)
                    .unwrap()
                    .is_empty()
            );

            storage::set_session_name_scan(db, &project.id, &session.session_path, Some((100, 7)))
                .unwrap();
            // Reindexing the row keeps the fingerprint; only an explicit write replaces it.
            storage::upsert_session(db, &session).unwrap();
            assert_eq!(
                storage::session_name_scans(db, &project.id).unwrap(),
                HashMap::from([(session.session_path.clone(), (100, 7))])
            );

            storage::set_session_name_scan(db, &project.id, &session.session_path, None).unwrap();
            assert!(
                storage::session_name_scans(db, &project.id)
                    .unwrap()
                    .is_empty()
            );
            Ok(())
        })
        .unwrap();
    }

    fn scanned_file(path: &str, pi_session_id: &str, mtime_ns: u64, name: &str) -> SessionFileMeta {
        SessionFileMeta {
            path: path.to_owned(),
            size: 100,
            mtime_ns,
            header: serde_json::json!({
                "type": "session",
                "id": pi_session_id,
                "timestamp": "2026-01-01T00:00:00.000Z",
                "cwd": "/work"
            }),
            unchanged: false,
            deferred: false,
            name: Some(name.to_owned()),
            first_user_message_preview: None,
            name_scanned: false,
        }
    }

    #[test]
    fn reconcile_replaces_renamed_session_path_without_unique_conflict_and_keeps_aliases() {
        let db = storage::Database::open_in_memory().unwrap();
        let mut project = test_project();
        db.write_blocking(|db| {
            project.connection = storage::ensure_local_connection(db).unwrap();
            storage::upsert_project(db, &project).unwrap();
            let old = indexed(Some("Old title"), 100, 10);
            storage::upsert_session(db, &old).unwrap();
            storage::insert_cli_session_alias(db, &project.id, "req-1", &old.pi_session_id)
                .unwrap();

            let cached = storage::list_sessions(db, &project.id).unwrap();
            let work = apply_reconcile(
                db,
                &project,
                &project,
                &cached,
                vec![scanned_file(
                    "/sessions/a-renamed.jsonl",
                    "session-a",
                    20,
                    "New title",
                )],
            )
            .unwrap();

            assert_eq!(work.result.sessions.len(), 1);
            assert_eq!(
                work.result.sessions[0].session_path,
                "/sessions/a-renamed.jsonl"
            );
            assert_eq!(work.result.sessions[0].name.as_deref(), Some("New title"));
            assert_eq!(
                storage::cli_session_alias(db, &project.id, "req-1").unwrap(),
                Some(("req-1".to_owned(), "session-a".to_owned()))
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reconcile_and_reconcile_paths_keep_newer_file_on_duplicate_pi_session_id() {
        let db = storage::Database::open_in_memory().unwrap();
        let mut project = test_project();
        db.write_blocking(|db| {
            project.connection = storage::ensure_local_connection(db).unwrap();
            storage::upsert_project(db, &project).unwrap();

            // Full reconcile keeps the newest file even if the scan arrives unsorted
            // (for example on a cold start where stats complete out of order).
            let work = apply_reconcile(
                db,
                &project,
                &project,
                &[],
                vec![
                    scanned_file("/sessions/backup.jsonl", "dup-id", 100, "Backup"),
                    scanned_file("/sessions/newest.jsonl", "dup-id", 200, "Newest"),
                ],
            )
            .unwrap();
            assert_eq!(work.result.sessions.len(), 1);
            assert_eq!(
                work.result.sessions[0].session_path,
                "/sessions/newest.jsonl"
            );

            // Deferred/watcher scan of an older duplicate must not fail or overwrite.
            let (changed, _) = apply_reconcile_paths(
                db,
                &project,
                &project,
                vec![scanned_file("/sessions/older.jsonl", "dup-id", 50, "Older")],
                &[],
            )
            .unwrap();
            assert_eq!(changed, 0);
            let sessions = storage::list_sessions(db, &project.id).unwrap();
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0].session_path, "/sessions/newest.jsonl");

            // Watcher scan of an even newer file with the same pi_session_id replaces cleanly.
            let (changed, _) = apply_reconcile_paths(
                db,
                &project,
                &project,
                vec![scanned_file(
                    "/sessions/even-newer.jsonl",
                    "dup-id",
                    300,
                    "Even newer",
                )],
                &[],
            )
            .unwrap();
            assert_eq!(changed, 1);
            let sessions = storage::list_sessions(db, &project.id).unwrap();
            assert_eq!(sessions.len(), 1);
            assert_eq!(sessions[0].session_path, "/sessions/even-newer.jsonl");
            Ok(())
        })
        .unwrap();
    }
}
