use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection as SqliteConnection, Transaction, TransactionBehavior, params};

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn initialize_schema(db: &SqliteConnection) -> Result<(), String> {
    migrate_legacy_workspaces_schema(db)?;
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS desktop_settings (
           id INTEGER PRIMARY KEY CHECK(id = 1),
           autostart_mode TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS preferences (
           id INTEGER PRIMARY KEY CHECK(id = 1),
           revision INTEGER NOT NULL,
           values_json TEXT NOT NULL,
           migrated INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS theme_settings (
           id INTEGER PRIMARY KEY CHECK(id = 1),
           settings_json TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS connections (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           kind_json TEXT NOT NULL,
           pi_executable TEXT,
           pi_runtime TEXT NOT NULL DEFAULT 'workspace',
           local_pi_resources INTEGER NOT NULL DEFAULT 0,
           shown_in_home INTEGER NOT NULL DEFAULT 0,
           updated_at_ms INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS connection_naming_models (
           connection_id TEXT PRIMARY KEY,
           provider TEXT NOT NULL,
           model_id TEXT NOT NULL,
           updated_at_ms INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS connection_next_prompt_settings (
           connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
           enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
           provider TEXT,
           model_id TEXT,
           updated_at_ms INTEGER NOT NULL,
           CHECK((provider IS NULL AND model_id IS NULL) OR (provider IS NOT NULL AND model_id IS NOT NULL))
         );
         CREATE TABLE IF NOT EXISTS connection_prompt_enhancement_settings (
           connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
           enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
           provider TEXT,
           model_id TEXT,
           updated_at_ms INTEGER NOT NULL,
           CHECK((provider IS NULL AND model_id IS NULL) OR (provider IS NOT NULL AND model_id IS NOT NULL))
         );
         CREATE TABLE IF NOT EXISTS model_cache_keep_alive_settings (
           connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
           provider TEXT NOT NULL,
           model_id TEXT NOT NULL,
           enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
           cache_ttl_seconds INTEGER NOT NULL CHECK(cache_ttl_seconds BETWEEN 10 AND 86400),
           idle_keep_alive_seconds INTEGER NOT NULL DEFAULT 1800 CHECK(idle_keep_alive_seconds BETWEEN 60 AND 86400),
           updated_at_ms INTEGER NOT NULL,
           PRIMARY KEY(connection_id,provider,model_id)
         );
         CREATE TABLE IF NOT EXISTS projects (
           id TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
           name TEXT NOT NULL,
           path TEXT NOT NULL,
           metadata_json TEXT NOT NULL,
           created_at_ms INTEGER NOT NULL,
           last_opened_at_ms INTEGER NOT NULL,
           sort_order INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS idx_projects_recent ON projects(last_opened_at_ms DESC);
         CREATE TABLE IF NOT EXISTS session_next_prompts (
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           session_id TEXT NOT NULL,
           session_path TEXT NOT NULL,
           request_id TEXT NOT NULL,
           revision INTEGER NOT NULL,
           text TEXT,
           file_size INTEGER,
           file_mtime_ns INTEGER,
           prefix_sha256 TEXT,
           PRIMARY KEY(project_id, session_id)
         );
         CREATE INDEX IF NOT EXISTS idx_session_next_prompts_path ON session_next_prompts(project_id, session_path);
         CREATE TABLE IF NOT EXISTS project_model_cache (
           project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
           models_json TEXT NOT NULL,
           commands_json TEXT,
           default_model_json TEXT,
           default_thinking_level TEXT,
           refreshed_at_ms INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS project_model_scopes (
           project_id TEXT PRIMARY KEY,
           models_json TEXT,
           updated_at_ms INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS sessions (
           session_path TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           pi_session_id TEXT NOT NULL,
           name TEXT,
           cwd TEXT NOT NULL,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           message_count INTEGER NOT NULL,
           last_message_at TEXT,
           first_user_message_preview TEXT,
           file_size INTEGER NOT NULL,
           file_mtime_ns INTEGER NOT NULL,
           last_offset INTEGER NOT NULL,
           indexed_at_ms INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS idx_sessions_project_mtime ON sessions(project_id, file_mtime_ns DESC);
         CREATE INDEX IF NOT EXISTS idx_sessions_path ON sessions(session_path);
         CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_project_pi_id ON sessions(project_id, pi_session_id);
         CREATE TABLE IF NOT EXISTS cli_session_aliases (
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           request_id TEXT NOT NULL,
           pi_session_id TEXT NOT NULL,
           PRIMARY KEY(project_id, request_id),
           UNIQUE(project_id, pi_session_id)
         );
         CREATE TABLE IF NOT EXISTS session_draft_bindings (
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           draft_id TEXT NOT NULL,
           session_path TEXT NOT NULL,
           pi_session_id TEXT NOT NULL,
           PRIMARY KEY(project_id, draft_id),
           UNIQUE(project_id, pi_session_id)
         );
         CREATE TABLE IF NOT EXISTS session_ui_state (
           session_path TEXT PRIMARY KEY,
           pinned INTEGER NOT NULL DEFAULT 0,
           title_override TEXT,
           updated_at_ms INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS session_queue (
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           session_key TEXT NOT NULL,
           entry_id TEXT NOT NULL,
           position INTEGER NOT NULL,
           kind TEXT NOT NULL,
           submission_json TEXT NOT NULL,
           owner TEXT NOT NULL,
           state TEXT NOT NULL,
           created_at_ms INTEGER NOT NULL,
           PRIMARY KEY(project_id, session_key, entry_id)
         );
         CREATE TABLE IF NOT EXISTS session_read_revision (
           id INTEGER PRIMARY KEY CHECK(id=1),
           revision INTEGER NOT NULL
         );
         INSERT OR IGNORE INTO session_read_revision(id,revision) VALUES(1,0);
         CREATE TABLE IF NOT EXISTS session_read_state (
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           session_path TEXT NOT NULL,
           completed_revision INTEGER NOT NULL DEFAULT 0,
           read_revision INTEGER NOT NULL DEFAULT 0,
           PRIMARY KEY(project_id, session_path)
         );
         CREATE TABLE IF NOT EXISTS remote_host_config (
           id INTEGER PRIMARY KEY CHECK(id=1),
           enabled INTEGER NOT NULL DEFAULT 0,
           port INTEGER NOT NULL DEFAULT 47653,
           public_base_url TEXT NOT NULL DEFAULT ''
         );
         CREATE TABLE IF NOT EXISTS remote_pairing (
           id INTEGER PRIMARY KEY CHECK(id=1),
           secret_hash TEXT NOT NULL,
           expires_at_ms INTEGER NOT NULL,
           consumed_at_ms INTEGER
         );
         CREATE TABLE IF NOT EXISTS remote_devices (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           pair_ip TEXT NOT NULL DEFAULT '',
           token_hash TEXT NOT NULL UNIQUE,
           created_at_ms INTEGER NOT NULL,
           last_seen_at_ms INTEGER NOT NULL,
           expires_at_ms INTEGER NOT NULL,
           revoked_at_ms INTEGER
         );
         CREATE INDEX IF NOT EXISTS idx_remote_devices_activity
           ON remote_devices(last_seen_at_ms DESC);",
    )
    .map_err(|error| format!("failed to initialize Pilo SQLite schema: {error}"))?;
    ensure_session_project_keys(db)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_queue_tombstones (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           session_key TEXT NOT NULL,
           UNIQUE(project_id, session_key)
         );",
    )
    .map_err(|error| error.to_string())?;
    if !column_exists(db, "session_queue", "instance_id")? {
        db.execute_batch(
            "ALTER TABLE session_queue ADD COLUMN instance_id INTEGER NOT NULL DEFAULT 0;",
        )
        .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "session_ui_state", "archived_at_ms")? {
        db.execute_batch("ALTER TABLE session_ui_state ADD COLUMN archived_at_ms INTEGER;")
            .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "session_ui_state", "run_config_json")? {
        db.execute_batch("ALTER TABLE session_ui_state ADD COLUMN run_config_json TEXT;")
            .map_err(|error| error.to_string())?;
    }
    db.execute_batch("CREATE INDEX IF NOT EXISTS idx_sessions_path ON sessions(session_path);")
        .map_err(|error| format!("failed to ensure Pilo SQLite session index: {error}"))?;
    ensure_session_columns(db)?;
    migrate_mixed_windows_agent_paths(db)?;
    ensure_next_prompt_columns(db)?;
    ensure_connection_columns(db)?;
    ensure_project_columns(db)?;
    ensure_project_model_cache_columns(db)?;
    ensure_persistent_project_model_scopes(db)?;
    ensure_remote_device_columns(db)?;
    migrate_remote_device_access(db)?;
    ensure_remote_host_config_columns(db)?;
    if !column_exists(db, "desktop_settings", "show_shortcut")? {
        db.execute_batch("ALTER TABLE desktop_settings ADD COLUMN show_shortcut TEXT;")
            .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "desktop_settings", "exit_on_close")? {
        db.execute_batch(
            "ALTER TABLE desktop_settings ADD COLUMN exit_on_close INTEGER NOT NULL DEFAULT 0;",
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn the_instance_migration_keeps_older_queue_rows() {
    let db = SqliteConnection::open_in_memory().unwrap();
    initialize_schema(&db).unwrap();
    db.execute_batch(
        "ALTER TABLE session_queue DROP COLUMN instance_id;
         INSERT INTO connections(id,name,kind_json,updated_at_ms) VALUES('local','Local','{\"type\":\"local\"}',0);
         INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms) VALUES('p','local','P','/p','{}',0,0);
         INSERT INTO session_queue(project_id,session_key,entry_id,position,kind,submission_json,owner,state,created_at_ms)
         VALUES('p','key','legacy',0,'follow_up','{\"text\":\"legacy\"}','device','observed_by_pi',0);"
    ).unwrap();
    initialize_schema(&db).unwrap();
    let rows = super::session_queue::list_session_queues(&db).unwrap();
    assert_eq!((rows[0].2, rows[0].3.entry_id.as_str()), (0, "legacy"));
}

#[cfg(test)]
#[test]
fn mixed_windows_agent_paths_migrate_and_merge_colliding_state() {
    let db = SqliteConnection::open_in_memory().unwrap();
    db.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    initialize_schema(&db).unwrap();

    let mixed_a = r"C:\Users\dev\.pi/agent\sessions\--D--Code-pilo--\a.jsonl";
    let native_a = r"C:\Users\dev\.pi\agent\sessions\--D--Code-pilo--\a.jsonl";
    let mixed_b = r"C:\Users\dev\.pi/agent\sessions\--D--Code-pilo--\b.jsonl";
    let native_b = r"C:\Users\dev\.pi\agent\sessions\--D--Code-pilo--\b.jsonl";
    let posix = "/root/.pi/agent/sessions/--root-code-pilo--/p.jsonl";
    let mixed_queue_key = super::session_queue::saved_session_key("win", mixed_a);
    let native_queue_key = super::session_queue::saved_session_key("win", native_a);
    let mixed_tombstone_key = super::session_queue::saved_session_key("win", mixed_b);
    let native_tombstone_key = super::session_queue::saved_session_key("win", native_b);

    db.execute_batch(
        "INSERT INTO connections(id,name,kind_json,updated_at_ms)
           VALUES('local','Local','{\"type\":\"local\"}',0),
                 ('wsl','WSL','{\"type\":\"wsl\",\"distro\":\"Debian\"}',0);
         INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
           VALUES('win','local','pilo','D:\\Code\\pilo','{}',0,0),
                 ('wsl','wsl','pilo','/root/code/pilo','{}',0,0);",
    )
    .unwrap();

    // Seed mixed Windows rows plus colliding native rows written by Pi RPC/run-config.
    db.execute(
        "INSERT INTO sessions(session_path,connection_id,project_id,pi_session_id,cwd,created_at,updated_at,message_count,file_size,file_mtime_ns,last_offset,indexed_at_ms)
         VALUES(?1,'local','win','id-a','D:\\Code\\pilo','','',0,10,100,10,1),
               (?2,'local','win','id-b','D:\\Code\\pilo','','',0,10,100,10,1),
               (?3,'local','win','id-b-native','D:\\Code\\pilo','','',0,20,200,20,2),
               (?4,'wsl','wsl','id-p','/root/code/pilo','','',0,10,100,10,1)",
        params![mixed_a, mixed_b, native_b, posix],
    )
    .unwrap();

    // session_ui_state: mixed_a holds archived_at_ms + title_override; native_a holds run_config_json.
    db.execute(
        "INSERT INTO session_ui_state(project_id,session_path,pinned,title_override,updated_at_ms,archived_at_ms,run_config_json)
         VALUES('win',?1,0,'Custom title',200,150,NULL),
               ('win',?2,0,NULL,100,NULL,'{\"thinking\":\"high\"}'),
               ('win',?3,1,NULL,50,NULL,NULL),
               ('wsl',?4,1,'Posix',50,NULL,NULL)",
        params![mixed_a, native_a, mixed_b, posix],
    )
    .unwrap();

    // session_read_state: colliding mixed_a/native_a must merge monotonically.
    db.execute(
        "INSERT INTO session_read_state(project_id,session_path,completed_revision,read_revision)
         VALUES('win',?1,951,951),
               ('win',?2,945,0),
               ('win',?3,10,5),
               ('wsl',?4,20,20)",
        params![mixed_a, native_a, mixed_b, posix],
    )
    .unwrap();

    db.execute(
        "INSERT INTO session_draft_bindings(project_id,draft_id,session_path,pi_session_id)
         VALUES('win','draft-a',?1,'id-a')",
        params![mixed_a],
    )
    .unwrap();
    db.execute(
        "INSERT INTO session_next_prompts(project_id,session_id,session_path,request_id,revision)
         VALUES('win','id-a',?1,'req-a',1)",
        params![mixed_a],
    )
    .unwrap();
    db.execute(
        "INSERT INTO session_queue(project_id,session_key,entry_id,position,kind,submission_json,owner,state,created_at_ms,instance_id)
         VALUES('win',?1,'e1',0,'follow_up','{}','device','queued',1,1),
               ('win',?1,'e2',1,'follow_up','{}','device','queued',2,1),
               ('win',?2,'e2',0,'follow_up','{}','device','queued',3,1)",
        params![mixed_queue_key, native_queue_key],
    )
    .unwrap();
    db.execute(
        "INSERT INTO session_queue_tombstones(project_id,session_key)
         VALUES('win',?1),('win',?2),('win',?3)",
        params![mixed_queue_key, mixed_tombstone_key, native_tombstone_key],
    )
    .unwrap();

    // Run schema init twice to verify idempotency.
    initialize_schema(&db).unwrap();
    initialize_schema(&db).unwrap();

    let session_paths: Vec<(String, String)> = db
        .prepare("SELECT project_id, session_path FROM sessions ORDER BY 1, 2")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(
        session_paths,
        vec![
            ("win".to_owned(), native_a.to_owned()),
            ("win".to_owned(), native_b.to_owned()),
            ("wsl".to_owned(), posix.to_owned()),
        ]
    );

    let ui_a: (i64, Option<String>, i64, Option<i64>, Option<String>) = db
        .query_row(
            "SELECT pinned, title_override, updated_at_ms, archived_at_ms, run_config_json
             FROM session_ui_state WHERE project_id='win' AND session_path=?1",
            params![native_a],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        ui_a,
        (
            0,
            Some("Custom title".to_owned()),
            200,
            Some(150),
            Some(r#"{"thinking":"high"}"#.to_owned()),
        )
    );
    let ui_count: i64 = db
        .query_row("SELECT COUNT(*) FROM session_ui_state", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(ui_count, 3);

    let read_a: (i64, i64) = db
        .query_row(
            "SELECT completed_revision, read_revision FROM session_read_state
             WHERE project_id='win' AND session_path=?1",
            params![native_a],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(read_a, (951, 951));
    let read_count: i64 = db
        .query_row("SELECT COUNT(*) FROM session_read_state", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(read_count, 3);

    let binding_path: String = db
        .query_row(
            "SELECT session_path FROM session_draft_bindings WHERE project_id='win' AND draft_id='draft-a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(binding_path, native_a);

    let next_prompt_path: String = db
        .query_row(
            "SELECT session_path FROM session_next_prompts WHERE project_id='win' AND session_id='id-a'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(next_prompt_path, native_a);

    let queue_keys: Vec<(String, String)> = db
        .prepare("SELECT session_key, entry_id FROM session_queue ORDER BY entry_id")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(
        queue_keys,
        vec![
            (native_queue_key.clone(), "e1".to_owned()),
            (native_queue_key.clone(), "e2".to_owned()),
        ]
    );

    let tombstones: Vec<String> = db
        .prepare("SELECT session_key FROM session_queue_tombstones ORDER BY session_key")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(tombstones, vec![native_queue_key, native_tombstone_key]);
}

// Paths are local to a connection, not globally unique. Keep indexed UI preferences
// attached to their owning project when upgrading the legacy path-only tables.
fn ensure_session_project_keys(db: &SqliteConnection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let scoped = transaction
        .query_row(
            "SELECT pk FROM pragma_table_info('sessions') WHERE name='project_id'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| error.to_string())?
        != 0;
    if !scoped {
        transaction
            .execute_batch(
                "CREATE TABLE sessions_scoped (
               session_path TEXT NOT NULL,
               connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
               project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
               pi_session_id TEXT NOT NULL,
               name TEXT,
               cwd TEXT NOT NULL,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               message_count INTEGER NOT NULL,
               last_message_at TEXT,
               first_user_message_preview TEXT,
               file_size INTEGER NOT NULL,
               file_mtime_ns INTEGER NOT NULL,
               last_offset INTEGER NOT NULL,
               indexed_at_ms INTEGER NOT NULL,
               PRIMARY KEY(project_id,session_path)
             );
             INSERT INTO sessions_scoped(session_path,connection_id,project_id,pi_session_id,name,cwd,created_at,updated_at,message_count,last_message_at,first_user_message_preview,file_size,file_mtime_ns,last_offset,indexed_at_ms)
               SELECT session_path,connection_id,project_id,pi_session_id,name,cwd,created_at,updated_at,message_count,last_message_at,first_user_message_preview,file_size,file_mtime_ns,last_offset,indexed_at_ms FROM sessions;
             CREATE TABLE session_ui_state_scoped (
               project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
               session_path TEXT NOT NULL,
               pinned INTEGER NOT NULL DEFAULT 0,
               title_override TEXT,
               updated_at_ms INTEGER NOT NULL,
               PRIMARY KEY(project_id,session_path)
             );
             INSERT INTO session_ui_state_scoped
               SELECT s.project_id,u.session_path,u.pinned,u.title_override,u.updated_at_ms
               FROM session_ui_state u JOIN sessions s ON s.session_path=u.session_path;
             DROP TABLE session_ui_state;
             DROP TABLE sessions;
             ALTER TABLE sessions_scoped RENAME TO sessions;
             ALTER TABLE session_ui_state_scoped RENAME TO session_ui_state;
             CREATE INDEX idx_sessions_project_mtime ON sessions(project_id,file_mtime_ns DESC);
             CREATE UNIQUE INDEX idx_sessions_project_pi_id ON sessions(project_id,pi_session_id);",
            )
            .map_err(|error| format!("failed to migrate project-scoped sessions: {error}"))?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

// Removing a project can be temporary; its stable ID restores preferences on re-add.
fn ensure_persistent_project_model_scopes(db: &SqliteConnection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let has_foreign_key = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_list('project_model_scopes'))",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| error.to_string())?
        != 0;
    if has_foreign_key {
        transaction
            .execute_batch(
                "CREATE TABLE project_model_scopes_persistent (
                   project_id TEXT PRIMARY KEY,
                   models_json TEXT,
                   updated_at_ms INTEGER NOT NULL
                 );
                 INSERT INTO project_model_scopes_persistent(project_id,models_json,updated_at_ms)
                   SELECT project_id,models_json,updated_at_ms FROM project_model_scopes;
                 DROP TABLE project_model_scopes;
                 ALTER TABLE project_model_scopes_persistent RENAME TO project_model_scopes;",
            )
            .map_err(|error| {
                format!("failed to migrate persistent project model scopes: {error}")
            })?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn ensure_remote_host_config_columns(db: &SqliteConnection) -> Result<(), String> {
    if !column_exists(db, "remote_host_config", "public_base_url")? {
        db.execute_batch(
            "ALTER TABLE remote_host_config ADD COLUMN public_base_url TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "remote_host_config", "addresses_json")? {
        db.execute_batch("ALTER TABLE remote_host_config ADD COLUMN addresses_json TEXT;")
            .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "remote_host_config", "entry_address_id")? {
        db.execute_batch(
            "ALTER TABLE remote_host_config ADD COLUMN entry_address_id TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "remote_host_config", "managed_lan_ip")? {
        db.execute_batch("ALTER TABLE remote_host_config ADD COLUMN managed_lan_ip TEXT;")
            .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "remote_host_config", "host_id")? {
        db.execute_batch(
            "ALTER TABLE remote_host_config ADD COLUMN host_id TEXT NOT NULL DEFAULT '';",
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn ensure_remote_device_columns(db: &SqliteConnection) -> Result<(), String> {
    if !column_exists(db, "remote_devices", "pair_ip")? {
        db.execute_batch("ALTER TABLE remote_devices ADD COLUMN pair_ip TEXT NOT NULL DEFAULT '';")
            .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "remote_devices", "display_name")? {
        db.execute_batch("ALTER TABLE remote_devices ADD COLUMN display_name TEXT;")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn migrate_remote_device_access(db: &SqliteConnection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let version: u32 = transaction
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if column_exists(&transaction, "remote_devices", "scopes")? {
        // Do not grant workspace access to credentials that were never approved for it.
        transaction
            .execute(
                "UPDATE remote_devices SET revoked_at_ms=?1
             WHERE revoked_at_ms IS NULL AND scopes<>'chat,workspace'",
                [now_ms()],
            )
            .map_err(|error| error.to_string())?;
        transaction
            .execute_batch("ALTER TABLE remote_devices DROP COLUMN scopes;")
            .map_err(|error| error.to_string())?;
    } else if version == 0 {
        // Devices predating the scopes column had chat access only. A fresh DB has no devices.
        super::remote::revoke_all_remote_devices(&transaction, now_ms())?;
    }
    let legacy_pairing = column_exists(&transaction, "remote_pairing", "scopes")?;
    if legacy_pairing || version == 0 {
        super::remote::clear_remote_pairing(&transaction)?;
    }
    if legacy_pairing {
        transaction
            .execute_batch("ALTER TABLE remote_pairing DROP COLUMN scopes;")
            .map_err(|error| error.to_string())?;
    }
    if version == 0 {
        transaction
            .pragma_update(None, "user_version", 1)
            .map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn ensure_connection_columns(db: &SqliteConnection) -> Result<(), String> {
    let has_pi_executable = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('connections') WHERE name='pi_executable')",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|exists| exists != 0)
        .map_err(|error| error.to_string())?;
    if !has_pi_executable {
        db.execute_batch("ALTER TABLE connections ADD COLUMN pi_executable TEXT;")
            .map_err(|error| error.to_string())?;
    }
    db.execute(
        "UPDATE connections SET name='Local' WHERE id='local' AND name='本地'",
        [],
    )
    .map_err(|error| error.to_string())?;
    let has_pi_runtime = column_exists(db, "connections", "pi_runtime")?;
    if !has_pi_runtime {
        db.execute_batch(
            "ALTER TABLE connections ADD COLUMN pi_runtime TEXT NOT NULL DEFAULT 'workspace';",
        )
        .map_err(|error| error.to_string())?;
        // Pi 运行位置从 project 迁移到 connection：旧库按项目记录的值
        // 提升到对应连接（同一连接下存在 local 项目即为 local）。
        if column_exists(db, "projects", "pi_runtime")? {
            db.execute_batch(
                "UPDATE connections SET pi_runtime='local'
                 WHERE id IN (SELECT DISTINCT connection_id FROM projects WHERE pi_runtime='local');",
            )
            .map_err(|error| error.to_string())?;
        }
    }
    if !column_exists(db, "connections", "local_pi_resources")? {
        db.execute_batch(
            "ALTER TABLE connections ADD COLUMN local_pi_resources INTEGER NOT NULL DEFAULT 0;",
        )
        .map_err(|error| error.to_string())?;
    }
    if !column_exists(db, "connections", "shown_in_home")? {
        // 旧库默认只显示 local，其余连接保持隐藏，与旧 localStorage 默认一致。
        db.execute_batch(
            "ALTER TABLE connections ADD COLUMN shown_in_home INTEGER NOT NULL DEFAULT 0;
             UPDATE connections SET shown_in_home=1 WHERE id='local';",
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn column_exists(db: &SqliteConnection, table: &str, name: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
        params![table, name],
        |row| row.get::<_, i64>(0),
    )
    .map(|exists| exists != 0)
    .map_err(|error| error.to_string())
}

/// `name_scanned_*` hold the file size and mtime at which pilo-server last
/// searched the whole file for a session name; a row without a name and with
/// the same fingerprint is confirmed untitled and is not searched again.
fn ensure_session_columns(db: &SqliteConnection) -> Result<(), String> {
    for column in ["name_scanned_size", "name_scanned_mtime_ns"] {
        if !column_exists(db, "sessions", column)? {
            db.execute_batch(&format!(
                "ALTER TABLE sessions ADD COLUMN {column} INTEGER;"
            ))
            .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

const LEGACY_MIXED_WINDOWS_AGENT_DIR: &str = r"\.pi/agent\";
const NATIVE_WINDOWS_AGENT_DIR: &str = r"\.pi\agent\";
const LEGACY_MIXED_WINDOWS_AGENT_DIR_JSON: &str = r"\\.pi/agent\\";

fn normalize_mixed_windows_agent_path(path: &str) -> String {
    path.replace(LEGACY_MIXED_WINDOWS_AGENT_DIR, NATIVE_WINDOWS_AGENT_DIR)
}

/// Earlier Windows builds joined `.pi/agent` as a single component, producing
/// mixed-slash paths (`\.pi/agent\`) in `session.scan` while Pi RPC events used
/// native backslashes (`\.pi\agent\`). Once `agent_dir()` switched to native
/// joins, scanning existing projects collided on `sessions(project_id, pi_session_id)`
/// and split UI/read state across both path spellings. Migrate stored paths in
/// place and merge any colliding state rows without losing preferences or read
/// progress. POSIX paths (`/.pi/agent/`) never contain `\.pi/agent\` and are
/// untouched.
fn migrate_mixed_windows_agent_paths(db: &SqliteConnection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(db, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;

    // 1. sessions (PK: (project_id, session_path), UNIQUE: (project_id, pi_session_id))
    let mixed_sessions: Vec<(String, String)> = {
        let mut statement = transaction
            .prepare(
                "SELECT project_id, session_path FROM sessions
                 WHERE instr(session_path, ?1) > 0",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![LEGACY_MIXED_WINDOWS_AGENT_DIR], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (project_id, old_path) in mixed_sessions {
        let new_path = normalize_mixed_windows_agent_path(&old_path);
        if new_path == old_path {
            continue;
        }
        let target_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE project_id=?1 AND session_path=?2)",
                params![project_id, new_path],
                |row| row.get::<_, i64>(0),
            )
            .map(|exists| exists != 0)
            .map_err(|error| error.to_string())?;
        if target_exists {
            transaction
                .execute(
                    "DELETE FROM sessions WHERE project_id=?1 AND session_path=?2",
                    params![project_id, old_path],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute(
                    "UPDATE sessions SET session_path=?3 WHERE project_id=?1 AND session_path=?2",
                    params![project_id, old_path, new_path],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    // 2. session_ui_state (PK: (project_id, session_path))
    struct UiStateValues {
        pinned: i64,
        title_override: Option<String>,
        updated_at_ms: i64,
        archived_at_ms: Option<i64>,
        run_config_json: Option<String>,
    }
    let mixed_ui_states: Vec<(String, String, UiStateValues)> = {
        let mut statement = transaction
            .prepare(
                "SELECT project_id, session_path, pinned, title_override, updated_at_ms, archived_at_ms, run_config_json
                 FROM session_ui_state
                 WHERE instr(session_path, ?1) > 0",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![LEGACY_MIXED_WINDOWS_AGENT_DIR], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    UiStateValues {
                        pinned: row.get(2)?,
                        title_override: row.get(3)?,
                        updated_at_ms: row.get(4)?,
                        archived_at_ms: row.get(5)?,
                        run_config_json: row.get(6)?,
                    },
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (project_id, old_path, old_state) in mixed_ui_states {
        let new_path = normalize_mixed_windows_agent_path(&old_path);
        if new_path == old_path {
            continue;
        }
        let existing: Option<UiStateValues> = {
            use rusqlite::OptionalExtension;
            transaction
                .query_row(
                    "SELECT pinned, title_override, updated_at_ms, archived_at_ms, run_config_json
                     FROM session_ui_state
                     WHERE project_id=?1 AND session_path=?2",
                    params![project_id, new_path],
                    |row| {
                        Ok(UiStateValues {
                            pinned: row.get(0)?,
                            title_override: row.get(1)?,
                            updated_at_ms: row.get(2)?,
                            archived_at_ms: row.get(3)?,
                            run_config_json: row.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(|error| error.to_string())?
        };
        if let Some(new_state) = existing {
            let merged_title = match (new_state.title_override, old_state.title_override) {
                (Some(native), Some(mixed)) => {
                    if old_state.updated_at_ms > new_state.updated_at_ms {
                        Some(mixed)
                    } else {
                        Some(native)
                    }
                }
                (native, mixed) => native.or(mixed),
            };
            let merged_archived_ms = match (new_state.archived_at_ms, old_state.archived_at_ms) {
                (Some(native), Some(mixed)) => Some(native.max(mixed)),
                (native, mixed) => native.or(mixed),
            };
            let merged_pinned = if merged_archived_ms.is_some() {
                0
            } else if new_state.pinned != 0 || old_state.pinned != 0 {
                1
            } else {
                0
            };
            let merged_run_config = match (new_state.run_config_json, old_state.run_config_json) {
                (Some(native), Some(mixed)) => {
                    if old_state.updated_at_ms > new_state.updated_at_ms {
                        Some(mixed)
                    } else {
                        Some(native)
                    }
                }
                (native, mixed) => native.or(mixed),
            };
            let merged_updated_ms = new_state.updated_at_ms.max(old_state.updated_at_ms);
            transaction
                .execute(
                    "UPDATE session_ui_state
                     SET pinned=?3, title_override=?4, updated_at_ms=?5, archived_at_ms=?6, run_config_json=?7
                     WHERE project_id=?1 AND session_path=?2",
                    params![
                        project_id,
                        new_path,
                        merged_pinned,
                        merged_title,
                        merged_updated_ms,
                        merged_archived_ms,
                        merged_run_config,
                    ],
                )
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "DELETE FROM session_ui_state WHERE project_id=?1 AND session_path=?2",
                    params![project_id, old_path],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute(
                    "UPDATE session_ui_state SET session_path=?3 WHERE project_id=?1 AND session_path=?2",
                    params![project_id, old_path, new_path],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    // 3. session_read_state (PK: (project_id, session_path))
    let mixed_read_states: Vec<(String, String, i64, i64)> = {
        let mut statement = transaction
            .prepare(
                "SELECT project_id, session_path, completed_revision, read_revision
                 FROM session_read_state
                 WHERE instr(session_path, ?1) > 0",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![LEGACY_MIXED_WINDOWS_AGENT_DIR], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (project_id, old_path, completed_revision, read_revision) in mixed_read_states {
        let new_path = normalize_mixed_windows_agent_path(&old_path);
        if new_path == old_path {
            continue;
        }
        transaction
            .execute(
                "INSERT INTO session_read_state(project_id, session_path, completed_revision, read_revision)
                 VALUES(?1, ?2, ?3, ?4)
                 ON CONFLICT(project_id, session_path) DO UPDATE SET
                   completed_revision = MAX(completed_revision, excluded.completed_revision),
                   read_revision = MIN(
                     MAX(completed_revision, excluded.completed_revision),
                     MAX(read_revision, excluded.read_revision)
                   )",
                params![project_id, new_path, completed_revision, read_revision],
            )
            .map_err(|error| error.to_string())?;
        transaction
            .execute(
                "DELETE FROM session_read_state WHERE project_id=?1 AND session_path=?2",
                params![project_id, old_path],
            )
            .map_err(|error| error.to_string())?;
    }

    // 4. session_draft_bindings and session_next_prompts (session_path is not in a unique key)
    transaction
        .execute(
            "UPDATE session_draft_bindings
             SET session_path = replace(session_path, ?1, ?2)
             WHERE instr(session_path, ?1) > 0",
            params![LEGACY_MIXED_WINDOWS_AGENT_DIR, NATIVE_WINDOWS_AGENT_DIR],
        )
        .map_err(|error| error.to_string())?;
    transaction
        .execute(
            "UPDATE session_next_prompts
             SET session_path = replace(session_path, ?1, ?2)
             WHERE instr(session_path, ?1) > 0",
            params![LEGACY_MIXED_WINDOWS_AGENT_DIR, NATIVE_WINDOWS_AGENT_DIR],
        )
        .map_err(|error| error.to_string())?;

    // 5. session_queue (PK: (project_id, session_key, entry_id))
    let mixed_queues: Vec<(String, String, String)> = {
        let mut statement = transaction
            .prepare(
                "SELECT project_id, session_key, entry_id FROM session_queue
                 WHERE instr(session_key, ?1) > 0",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![LEGACY_MIXED_WINDOWS_AGENT_DIR_JSON], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (project_id, old_key, entry_id) in mixed_queues {
        let Ok([key_project, key_path]) = serde_json::from_str::<[String; 2]>(&old_key) else {
            continue;
        };
        let normalized_path = normalize_mixed_windows_agent_path(&key_path);
        if normalized_path == key_path {
            continue;
        }
        let new_key = super::session_queue::saved_session_key(&key_project, &normalized_path);
        let target_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM session_queue WHERE project_id=?1 AND session_key=?2 AND entry_id=?3)",
                params![project_id, new_key, entry_id],
                |row| row.get::<_, i64>(0),
            )
            .map(|exists| exists != 0)
            .map_err(|error| error.to_string())?;
        if target_exists {
            transaction
                .execute(
                    "DELETE FROM session_queue WHERE project_id=?1 AND session_key=?2 AND entry_id=?3",
                    params![project_id, old_key, entry_id],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute(
                    "UPDATE session_queue SET session_key=?4 WHERE project_id=?1 AND session_key=?2 AND entry_id=?3",
                    params![project_id, old_key, entry_id, new_key],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    // 6. session_queue_tombstones (UNIQUE: (project_id, session_key))
    let mixed_tombstones: Vec<(i64, String, String)> = {
        let mut statement = transaction
            .prepare(
                "SELECT id, project_id, session_key FROM session_queue_tombstones
                 WHERE instr(session_key, ?1) > 0",
            )
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![LEGACY_MIXED_WINDOWS_AGENT_DIR_JSON], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    for (id, project_id, old_key) in mixed_tombstones {
        let Ok([key_project, key_path]) = serde_json::from_str::<[String; 2]>(&old_key) else {
            continue;
        };
        let normalized_path = normalize_mixed_windows_agent_path(&key_path);
        if normalized_path == key_path {
            continue;
        }
        let new_key = super::session_queue::saved_session_key(&key_project, &normalized_path);
        let target_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM session_queue_tombstones WHERE project_id=?1 AND session_key=?2)",
                params![project_id, new_key],
                |row| row.get::<_, i64>(0),
            )
            .map(|exists| exists != 0)
            .map_err(|error| error.to_string())?;
        if target_exists {
            transaction
                .execute(
                    "DELETE FROM session_queue_tombstones WHERE id=?1",
                    params![id],
                )
                .map_err(|error| error.to_string())?;
        } else {
            transaction
                .execute(
                    "UPDATE session_queue_tombstones SET session_key=?2 WHERE id=?1",
                    params![id, new_key],
                )
                .map_err(|error| error.to_string())?;
        }
    }

    transaction
        .commit()
        .map_err(|error| format!("failed to migrate mixed Windows session paths: {error}"))
}

fn ensure_next_prompt_columns(db: &SqliteConnection) -> Result<(), String> {
    for (column, kind) in [
        ("file_size", "INTEGER"),
        ("file_mtime_ns", "INTEGER"),
        ("prefix_sha256", "TEXT"),
    ] {
        if !column_exists(db, "session_next_prompts", column)? {
            db.execute_batch(&format!(
                "ALTER TABLE session_next_prompts ADD COLUMN {column} {kind};"
            ))
            .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn ensure_project_columns(db: &SqliteConnection) -> Result<(), String> {
    let has_sort_order = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('projects') WHERE name='sort_order')",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map(|exists| exists != 0)
        .map_err(|error| error.to_string())?;
    if !has_sort_order {
        db.execute_batch(
            "ALTER TABLE projects ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
             UPDATE projects
             SET sort_order=(
               SELECT COUNT(*)
               FROM projects newer
               WHERE newer.connection_id=projects.connection_id
                 AND (
                   newer.last_opened_at_ms>projects.last_opened_at_ms
                   OR (
                     newer.last_opened_at_ms=projects.last_opened_at_ms
                     AND newer.name<projects.name
                   )
                 )
             );",
        )
        .map_err(|error| error.to_string())?;
    }
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_projects_connection_sort
         ON projects(connection_id,sort_order,name);",
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn ensure_project_model_cache_columns(db: &SqliteConnection) -> Result<(), String> {
    let has_column = |name: &str| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('project_model_cache') WHERE name=?1)",
            params![name],
            |row| row.get::<_, i64>(0),
        )
        .map(|exists| exists != 0)
        .map_err(|error| error.to_string())
    };
    if !has_column("commands_json")? {
        db.execute_batch("ALTER TABLE project_model_cache ADD COLUMN commands_json TEXT;")
            .map_err(|error| error.to_string())?;
    }
    if !has_column("default_model_json")? {
        db.execute_batch("ALTER TABLE project_model_cache ADD COLUMN default_model_json TEXT;")
            .map_err(|error| error.to_string())?;
    }
    if !has_column("default_thinking_level")? {
        db.execute_batch("ALTER TABLE project_model_cache ADD COLUMN default_thinking_level TEXT;")
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// 早期版本把项目存为 `workspaces` 表、`sessions.workspace_id` 和 `workspace:` id 前缀。
/// 这里就地改名，否则旧库升级后 project 查询会整体失败。
fn migrate_legacy_workspaces_schema(db: &SqliteConnection) -> Result<(), String> {
    if !table_exists(db, "workspaces")? {
        return Ok(());
    }
    if table_exists(db, "projects")? {
        // 新代码可能已经建出空的 projects 表，改名前先丢弃它。
        let project_count: i64 = db
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if project_count != 0 {
            return Err(
                "cannot migrate legacy workspaces: both 'workspaces' and a non-empty 'projects' table exist"
                    .to_owned(),
            );
        }
        db.execute_batch("DROP TABLE projects")
            .map_err(|error| error.to_string())?;
    }
    db.execute_batch(
        "BEGIN;
         PRAGMA defer_foreign_keys = ON;
         ALTER TABLE workspaces RENAME TO projects;
         ALTER TABLE sessions RENAME COLUMN workspace_id TO project_id;
         UPDATE projects SET id='project:'||substr(id,11) WHERE id LIKE 'workspace:%';
         UPDATE sessions SET project_id='project:'||substr(project_id,11) WHERE project_id LIKE 'workspace:%';
         DROP INDEX IF EXISTS idx_workspaces_recent;
         DROP INDEX IF EXISTS idx_sessions_workspace_updated;
         DROP INDEX IF EXISTS idx_sessions_workspace_pi_id;
         COMMIT;",
    )
    .map_err(|error| format!("failed to migrate legacy workspaces schema: {error}"))?;
    Ok(())
}

pub(super) fn table_exists(db: &SqliteConnection, name: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        params![name],
        |row| row.get::<_, i64>(0),
    )
    .map(|exists| exists != 0)
    .map_err(|error| error.to_string())
}
