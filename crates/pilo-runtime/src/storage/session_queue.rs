use rusqlite::{Connection as SqliteConnection, OptionalExtension, Transaction, params};

/// One persisted queue entry; `submission_json` is the composer submission.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct QueueEntryRow {
    pub(crate) entry_id: String,
    pub(crate) kind: String,
    pub(crate) submission_json: String,
    pub(crate) owner: String,
    pub(crate) state: String,
    pub(crate) created_at_ms: u64,
}

/// Every session's queue rows in queue order, grouped by session key, with
/// the id of the queue instance that wrote them.
pub(crate) fn list_session_queues(
    db: &SqliteConnection,
) -> Result<Vec<(String, String, u64, QueueEntryRow)>, String> {
    let mut statement = db
        .prepare(
            "SELECT project_id,session_key,entry_id,kind,submission_json,owner,state,created_at_ms,instance_id
             FROM session_queue q
             WHERE NOT EXISTS (
               SELECT 1 FROM session_queue_tombstones t
               WHERE t.project_id=q.project_id AND t.session_key=q.session_key
             )
             ORDER BY project_id,session_key,instance_id,position",
        )
        .map_err(|error| error.to_string())?;
    statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get::<_, i64>(8)?.max(0) as u64,
                QueueEntryRow {
                    entry_id: row.get(2)?,
                    kind: row.get(3)?,
                    submission_json: row.get(4)?,
                    owner: row.get(5)?,
                    state: row.get(6)?,
                    created_at_ms: row.get::<_, i64>(7)?.max(0) as u64,
                },
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

/// Replaces the rows one queue instance stored; another instance's rows stay.
/// Returns false if a tombstone blocks this instance.
pub(crate) fn replace_session_queue(
    tx: &Transaction<'_>,
    project_id: &str,
    session_key: &str,
    instance_id: u64,
    entries: &[QueueEntryRow],
    lifts: Option<i64>,
) -> Result<bool, String> {
    // A deleted session's queue stays deleted; only an instance revived after
    // that very deletion may lift its tombstone.
    match session_queue_tombstone(tx, project_id, session_key)? {
        None => {}
        Some(tombstone) if Some(tombstone) == lifts => {
            tx.execute(
                "DELETE FROM session_queue_tombstones WHERE id=?1",
                params![tombstone],
            )
            .map_err(|error| error.to_string())?;
        }
        Some(_) => return Ok(false),
    }
    delete_session_queue_instance(tx, project_id, session_key, instance_id)?;
    let mut insert = tx
        .prepare(
            "INSERT INTO session_queue(project_id,session_key,entry_id,position,kind,submission_json,owner,state,created_at_ms,instance_id)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        )
        .map_err(|error| error.to_string())?;
    for (position, entry) in entries.iter().enumerate() {
        insert
            .execute(params![
                project_id,
                session_key,
                entry.entry_id,
                position as i64,
                entry.kind,
                entry.submission_json,
                entry.owner,
                entry.state,
                entry.created_at_ms as i64,
                instance_id as i64,
            ])
            .map_err(|error| error.to_string())?;
    }
    Ok(true)
}

/// Deletes a deleted session's stored queues under every name that keys them.
pub(crate) fn delete_session_queues(
    tx: &Transaction<'_>,
    project_id: &str,
    names: &[String],
) -> Result<(), String> {
    for name in names {
        let key = saved_session_key(project_id, name);
        tx.execute(
            "DELETE FROM session_queue WHERE project_id=?1 AND session_key=?2",
            params![project_id, key],
        )
        .map_err(|error| error.to_string())?;
        // Every deletion gets a fresh tombstone id, so a revival never lifts a later one.
        tx.execute(
            "DELETE FROM session_queue_tombstones WHERE project_id=?1 AND session_key=?2",
            params![project_id, key],
        )
        .map_err(|error| error.to_string())?;
        tx.execute(
            "INSERT INTO session_queue_tombstones(project_id,session_key) VALUES(?1,?2)",
            params![project_id, key],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// The id of the deletion that sealed this key's stored queue, if any.
pub(crate) fn session_queue_tombstone(
    db: &SqliteConnection,
    project_id: &str,
    session_key: &str,
) -> Result<Option<i64>, String> {
    db.query_row(
        "SELECT id FROM session_queue_tombstones WHERE project_id=?1 AND session_key=?2",
        params![project_id, session_key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

/// Every sealed key, as `(project_id, session_key)`.
pub(crate) fn list_session_queue_tombstones(
    db: &SqliteConnection,
) -> Result<Vec<(String, String)>, String> {
    let mut statement = db
        .prepare("SELECT project_id,session_key FROM session_queue_tombstones")
        .map_err(|error| error.to_string())?;
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|error| error.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|error| error.to_string())
}

/// The chat session key the UI uses for a saved session.
pub(crate) fn saved_session_key(project_id: &str, session_path: &str) -> String {
    serde_json::to_string(&[project_id, session_path]).unwrap_or_default()
}

/// Deletes the rows one queue instance stored.
pub(crate) fn delete_session_queue_instance(
    tx: &Transaction<'_>,
    project_id: &str,
    session_key: &str,
    instance_id: u64,
) -> Result<(), String> {
    tx.execute(
        "DELETE FROM session_queue WHERE project_id=?1 AND session_key=?2 AND instance_id=?3",
        params![project_id, session_key, instance_id as i64],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str) -> QueueEntryRow {
        QueueEntryRow {
            entry_id: id.to_owned(),
            kind: "follow_up".to_owned(),
            submission_json: r#"{"text":"t","images":[]}"#.to_owned(),
            owner: "device".to_owned(),
            state: "sent_to_pi".to_owned(),
            created_at_ms: 7,
        }
    }

    #[test]
    fn queue_rows_round_trip_in_order_per_instance() {
        let mut db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        super::super::schema::initialize_schema(&db).unwrap();
        db.execute_batch(
            "INSERT INTO connections(id,name,kind_json,updated_at_ms)
               VALUES('local','Local','{\"type\":\"local\"}',0);
             INSERT INTO projects(id,connection_id,name,path,metadata_json,created_at_ms,last_opened_at_ms)
               VALUES('p','local','P','/p','{}',0,0);",
        )
        .unwrap();
        let key = saved_session_key("p", "/s.jsonl");
        assert_eq!(key, r#"["p","/s.jsonl"]"#);
        let tx = db.transaction().unwrap();
        replace_session_queue(&tx, "p", &key, 1, &[row("b"), row("a")], None).unwrap();
        replace_session_queue(&tx, "p", &key, 2, &[row("c")], None).unwrap();
        tx.commit().unwrap();
        let ids: Vec<_> = list_session_queues(&db)
            .unwrap()
            .into_iter()
            .map(|(_, _, instance, row)| (instance, row.entry_id))
            .collect();
        assert_eq!(
            ids,
            [
                (1, "b".to_owned()),
                (1, "a".to_owned()),
                (2, "c".to_owned())
            ]
        );
        // An old instance's cleanup leaves the replacement instance's rows alone.
        let tx = db.transaction().unwrap();
        delete_session_queue_instance(&tx, "p", &key, 1).unwrap();
        tx.commit().unwrap();
        let left: Vec<_> = list_session_queues(&db)
            .unwrap()
            .into_iter()
            .map(|(_, _, instance, _)| instance)
            .collect();
        assert_eq!(left, [2]);
    }
}
