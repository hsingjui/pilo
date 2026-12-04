use rusqlite::{Connection as SqliteConnection, OptionalExtension, params};

use pilo_domain::{NextPromptModel, NextPromptSettings, SavedNextPrompt};

use crate::session_history::{PredictionFingerprint, SessionFileFingerprint};

pub(crate) struct SavedNextPromptRecord {
    pub(crate) session_path: String,
    pub(crate) fingerprint: PredictionFingerprint,
    pub(crate) suggestion: SavedNextPrompt,
}

pub(crate) fn get_saved_next_prompt(
    db: &SqliteConnection,
    project_id: &str,
    session_id: &str,
) -> Result<Option<SavedNextPromptRecord>, String> {
    db.query_row(
        "SELECT n.request_id,n.text,n.session_path,n.file_size,n.file_mtime_ns,n.prefix_sha256
         FROM session_next_prompts n
         JOIN projects p ON p.id=n.project_id
         JOIN connection_next_prompt_settings s ON s.connection_id=p.connection_id
         WHERE n.project_id=?1 AND n.session_id=?2 AND s.enabled=1
           AND n.file_size IS NOT NULL AND n.file_mtime_ns IS NOT NULL
           AND (n.text IS NOT NULL OR s.updated_at_ms=n.revision)",
        params![project_id, session_id],
        |row| {
            let text: Option<String> = row.get(1)?;
            Ok(SavedNextPromptRecord {
                session_path: row.get(2)?,
                fingerprint: PredictionFingerprint {
                    file: SessionFileFingerprint {
                        file_size: row.get(3)?,
                        file_mtime_ns: row.get(4)?,
                    },
                    prefix_sha256: row.get(5)?,
                },
                suggestion: SavedNextPrompt {
                    request_id: row.get(0)?,
                    unavailable: text.is_none(),
                    text,
                },
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub(crate) fn put_saved_next_prompt(
    db: &SqliteConnection,
    project_id: &str,
    session_id: &str,
    revision: u64,
    record: &SavedNextPromptRecord,
) -> Result<bool, String> {
    db.execute(
        "INSERT INTO session_next_prompts(
           project_id,session_id,session_path,request_id,revision,text,file_size,file_mtime_ns,prefix_sha256
         )
         SELECT p.id,?2,?3,?4,?5,?6,?7,?8,?9 FROM projects p
         JOIN connection_next_prompt_settings s ON s.connection_id=p.connection_id
         WHERE p.id=?1 AND s.enabled=1 AND s.updated_at_ms=?5
         ON CONFLICT(project_id,session_id) DO UPDATE SET session_path=excluded.session_path,
           request_id=excluded.request_id,revision=excluded.revision,text=excluded.text,
           file_size=excluded.file_size,file_mtime_ns=excluded.file_mtime_ns,
           prefix_sha256=excluded.prefix_sha256",
        params![
            project_id,
            session_id,
            record.session_path,
            record.suggestion.request_id,
            revision,
            record.suggestion.text,
            record.fingerprint.file.file_size,
            record.fingerprint.file.file_mtime_ns,
            record.fingerprint.prefix_sha256,
        ],
    )
    .map(|changed| changed > 0)
    .map_err(|error| error.to_string())
}

pub(crate) fn dismiss_saved_next_prompt(
    db: &SqliteConnection,
    project_id: &str,
    session_id: &str,
    request_id: &str,
) -> Result<bool, String> {
    db.execute(
        "DELETE FROM session_next_prompts WHERE project_id=?1 AND session_id=?2 AND request_id=?3",
        params![project_id, session_id, request_id],
    )
    .map(|changed| changed > 0)
    .map_err(|error| error.to_string())
}

pub(crate) fn clear_next_prompts_for_path(
    db: &SqliteConnection,
    project_id: &str,
    session_path: &str,
) -> Result<Vec<String>, String> {
    let mut statement = db
        .prepare(
            "DELETE FROM session_next_prompts WHERE project_id=?1 AND (session_path=?2 OR session_id=(
               SELECT pi_session_id FROM sessions WHERE project_id=?1 AND session_path=?2
             )) RETURNING session_id",
        )
        .map_err(|error| error.to_string())?;
    statement
        .query_map(params![project_id, session_path], |row| row.get(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|error| error.to_string())
}

pub(crate) fn get_next_prompt_settings(
    db: &SqliteConnection,
    connection_id: &str,
) -> Result<NextPromptSettings, String> {
    if super::get_connection(db, connection_id)?.is_none() {
        return Err(format!("Connection '{connection_id}' was not found"));
    }
    let stored = db.query_row(
        "SELECT enabled,provider,model_id,updated_at_ms FROM connection_next_prompt_settings WHERE connection_id=?1",
        params![connection_id],
        |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?, row.get::<_, i64>(3)?)),
    ).optional().map_err(|error| error.to_string())?;
    let (enabled, provider, model_id, revision) = stored.unwrap_or((false, None, None, 0));
    let model = match (provider, model_id) {
        (Some(provider), Some(id)) => Some(NextPromptModel { provider, id }),
        (None, None) => None,
        _ => return Err("invalid stored prediction model".to_owned()),
    };
    Ok(NextPromptSettings {
        connection_id: connection_id.to_owned(),
        enabled,
        model,
        updated_at_ms: revision as u64,
    })
}

pub(crate) fn set_next_prompt_settings(
    db: &SqliteConnection,
    connection_id: &str,
    enabled: bool,
    model: Option<NextPromptModel>,
) -> Result<NextPromptSettings, String> {
    if super::get_connection(db, connection_id)?.is_none() {
        return Err(format!("Connection '{connection_id}' was not found"));
    }
    if let Some(model) = &model
        && (model.provider.trim().is_empty()
            || model.id.trim().is_empty()
            || model.provider.len() > 256
            || model.id.len() > 512)
    {
        return Err(
            "prediction model provider and id must be nonempty and within limits".to_owned(),
        );
    }
    let revision = db.query_row(
        "INSERT INTO connection_next_prompt_settings(connection_id,enabled,provider,model_id,updated_at_ms) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(connection_id) DO UPDATE SET enabled=excluded.enabled,provider=excluded.provider,model_id=excluded.model_id,updated_at_ms=MAX(excluded.updated_at_ms,connection_next_prompt_settings.updated_at_ms+1)
         RETURNING updated_at_ms",
        params![connection_id, enabled, model.as_ref().map(|model| &model.provider), model.as_ref().map(|model| &model.id), super::now_ms() as i64],
        |row| row.get::<_, i64>(0),
    ).map_err(|error| format!("failed to save next prompt settings: {error}"))?;
    Ok(NextPromptSettings {
        connection_id: connection_id.to_owned(),
        enabled,
        model,
        updated_at_ms: revision as u64,
    })
}
