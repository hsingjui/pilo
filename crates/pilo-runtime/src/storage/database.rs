use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError, Weak},
    time::Duration,
};

use rusqlite::{Connection, OpenFlags};

use crate::host_paths::HostPaths;

use super::schema::initialize_schema;

const MAX_READERS: usize = 4;

#[derive(Clone)]
pub struct Database(Arc<DatabaseState>);

struct DatabaseState {
    paths: Option<HostPaths>,
    pool: OnceLock<Arc<Pool>>,
    opening: Mutex<()>,
}

struct Pool {
    writer: Mutex<Connection>,
    readers: Mutex<Readers>,
    available: Condvar,
    path: Option<PathBuf>,
}

#[derive(Default)]
struct Readers {
    idle: Vec<Connection>,
    total: usize,
}

struct Reader<'a> {
    pool: &'a Pool,
    connection: Option<Connection>,
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        lock(&self.pool.readers)
            .idle
            .push(self.connection.take().unwrap());
        self.pool.available.notify_one();
    }
}

impl Database {
    pub fn open(paths: &HostPaths) -> Result<Self, String> {
        let database = Self::deferred(paths.clone());
        database.pool()?;
        Ok(database)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        Ok(Self(Arc::new(DatabaseState {
            paths: None,
            pool: OnceLock::from(Arc::new(Pool::open(None)?)),
            opening: Mutex::new(()),
        })))
    }

    pub(crate) fn deferred(paths: HostPaths) -> Self {
        Self(Arc::new(DatabaseState {
            paths: Some(paths),
            pool: OnceLock::new(),
            opening: Mutex::new(()),
        }))
    }

    fn pool(&self) -> Result<&Pool, String> {
        if let Some(pool) = self.0.pool.get() {
            return Ok(pool);
        }
        let _opening = lock(&self.0.opening);
        if let Some(pool) = self.0.pool.get() {
            return Ok(pool);
        }
        let path = self.0.paths.as_ref().unwrap().database_path()?;
        let pool = Pool::for_path(path)?;
        Ok(self.0.pool.get_or_init(|| pool))
    }

    pub async fn read<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        #[cfg(debug_assertions)]
        if let Some(pool) = self.0.pool.get() {
            pool.assert_not_entered();
        }
        let db = self.clone();
        tokio::task::spawn_blocking(move || db.read_blocking(f))
            .await
            .map_err(|error| format!("SQLite read task failed: {error}"))?
    }

    pub async fn write<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        #[cfg(debug_assertions)]
        if let Some(pool) = self.0.pool.get() {
            pool.assert_not_entered();
        }
        let db = self.clone();
        tokio::task::spawn_blocking(move || db.write_blocking(f))
            .await
            .map_err(|error| format!("SQLite write task failed: {error}"))?
    }

    pub fn read_blocking<T>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let pool = self.pool()?;
        #[cfg(debug_assertions)]
        let _entered = pool.enter();
        if let Some(path) = &pool.path {
            let reader = pool.reader(path)?;
            f(reader.connection.as_ref().unwrap())
        } else {
            // A private in-memory index only exists on its writer connection.
            let writer = lock(&pool.writer);
            query_only(&writer, true)?;
            let reset = ResetQueryOnly(&writer);
            f(reset.0)
        }
    }

    pub fn write_blocking<T>(
        &self,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let pool = self.pool()?;
        #[cfg(debug_assertions)]
        let _entered = pool.enter();
        f(&mut lock(&pool.writer))
    }
}

impl Pool {
    #[cfg(debug_assertions)]
    fn assert_not_entered(&self) {
        let id = std::ptr::from_ref(self);
        ENTERED.with(|entered| {
            assert!(
                !entered.borrow().contains(&id),
                "reentrant SQLite pool access"
            );
        });
    }

    #[cfg(debug_assertions)]
    fn enter(&self) -> Entered {
        self.assert_not_entered();
        ENTERED.with(|entered| entered.borrow_mut().push(std::ptr::from_ref(self)));
        Entered
    }
    fn for_path(path: PathBuf) -> Result<Arc<Self>, String> {
        static POOLS: OnceLock<Mutex<HashMap<PathBuf, Weak<Pool>>>> = OnceLock::new();
        let mut pools = lock(POOLS.get_or_init(Mutex::default));
        let path = match (path.parent(), path.file_name()) {
            (Some(parent), Some(file_name)) => {
                std::fs::canonicalize(if parent.as_os_str().is_empty() {
                    Path::new(".")
                } else {
                    parent
                })
                .map(|directory| directory.join(file_name))
                .unwrap_or(path)
            }
            _ => path,
        };
        if let Some(pool) = pools.get(&path).and_then(Weak::upgrade) {
            return Ok(pool);
        }
        pools.retain(|_, pool| pool.strong_count() != 0);
        let pool = Arc::new(Self::open(Some(path.clone()))?);
        pools.insert(path, Arc::downgrade(&pool));
        Ok(pool)
    }

    fn open(path: Option<PathBuf>) -> Result<Self, String> {
        let writer = match &path {
            Some(path) => Connection::open(path),
            None => Connection::open_in_memory(),
        }
        .map_err(|error| format!("failed to open Pilo SQLite index: {error}"))?;
        configure(&writer)?;
        initialize_schema(&writer)?;
        Ok(Self {
            writer: Mutex::new(writer),
            readers: Mutex::default(),
            available: Condvar::new(),
            path,
        })
    }

    fn reader(&self, path: &Path) -> Result<Reader<'_>, String> {
        let mut readers = lock(&self.readers);
        loop {
            if let Some(connection) = readers.idle.pop() {
                return Ok(Reader {
                    pool: self,
                    connection: Some(connection),
                });
            }
            if readers.total < MAX_READERS {
                let connection =
                    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                        .map_err(|error| format!("failed to open Pilo SQLite reader: {error}"))?;
                configure(&connection)?;
                query_only(&connection, true)?;
                readers.total += 1;
                return Ok(Reader {
                    pool: self,
                    connection: Some(connection),
                });
            }
            readers = self
                .available
                .wait(readers)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn configure(connection: &Connection) -> Result<(), String> {
    connection
        .busy_timeout(Duration::from_secs(2))
        .map_err(|error| format!("failed to configure Pilo SQLite busy timeout: {error}"))?;
    connection
        .execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -16000;",
        )
        .map_err(|error| format!("failed to configure Pilo SQLite connection: {error}"))
}

fn query_only(connection: &Connection, enabled: bool) -> Result<(), String> {
    connection
        .pragma_update(None, "query_only", enabled)
        .map_err(|error| format!("failed to configure Pilo SQLite reader: {error}"))
}

struct ResetQueryOnly<'a>(&'a Connection);

impl Drop for ResetQueryOnly<'_> {
    fn drop(&mut self) {
        let _ = query_only(self.0, false);
    }
}

#[cfg(debug_assertions)]
thread_local! {
    static ENTERED: std::cell::RefCell<Vec<*const Pool>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(debug_assertions)]
struct Entered;

#[cfg(debug_assertions)]
impl Drop for Entered {
    fn drop(&mut self) {
        ENTERED.with(|entered| entered.borrow_mut().pop());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn twenty_concurrent_readers_and_writers_share_the_pool() {
        let root = std::env::temp_dir().join(format!(
            "pilo-sqlite-pool-{}-{}",
            std::process::id(),
            crate::storage::now_ms()
        ));
        let paths = HostPaths::new(root.clone(), root.clone()).unwrap();
        let db = Database::open(&paths).unwrap();
        let second = Database::open(&paths).unwrap();
        assert!(Arc::ptr_eq(
            db.0.pool.get().unwrap(),
            second.0.pool.get().unwrap()
        ));
        db.write(|db| {
            db.execute_batch("CREATE TABLE pool_test (id INTEGER PRIMARY KEY)")
                .map_err(|error| error.to_string())
        })
        .await
        .unwrap();
        let ready = Arc::new(tokio::sync::Barrier::new(20));
        let mut tasks = tokio::task::JoinSet::new();
        for task in 0..20 {
            let db = if task % 2 == 0 {
                db.clone()
            } else {
                second.clone()
            };
            let ready = Arc::clone(&ready);
            tasks.spawn(async move {
                ready.wait().await;
                for offset in 0..10 {
                    db.write(move |db| {
                        let tx = db.transaction().map_err(|error| error.to_string())?;
                        tx.execute("INSERT INTO pool_test VALUES (?1)", [task * 10 + offset])
                            .map_err(|error| error.to_string())?;
                        tx.commit().map_err(|error| error.to_string())
                    })
                    .await?;
                    assert!(db.read(count_rows).await? > 0);
                }
                Ok::<_, String>(())
            });
        }
        while let Some(result) = tasks.join_next().await {
            result.unwrap().unwrap();
        }
        assert_eq!(db.read(count_rows).await.unwrap(), 200);
        db.read(|db| {
            assert_eq!(
                db.query_row("PRAGMA query_only", [], |row| row.get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert!(db.execute("DELETE FROM pool_test", []).is_err());
            Ok(())
        })
        .await
        .unwrap();
        let pool = db.pool().unwrap();
        let readers = lock(&pool.readers);
        assert!((1..=MAX_READERS).contains(&readers.total));
        assert_eq!(readers.total, readers.idle.len());
        drop(readers);
        drop(second);
        drop(db);
        std::fs::remove_dir_all(root).unwrap();
    }

    fn count_rows(db: &Connection) -> Result<i64, String> {
        db.query_row("SELECT count(*) FROM pool_test", [], |row| row.get(0))
            .map_err(|error| error.to_string())
    }

    #[cfg(debug_assertions)]
    #[test]
    #[should_panic(expected = "reentrant SQLite pool access")]
    fn reentering_the_writer_through_a_clone_panics() {
        let db = Database::open_in_memory().unwrap();
        let clone = db.clone();
        db.write_blocking(|_| clone.write_blocking(|_| Ok(())))
            .unwrap();
    }
}
