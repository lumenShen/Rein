//! `storage-sqlite` 子模块：store

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::migrations::*;
#[allow(unused_imports)]
use crate::projection::*;

/// SQLite 存储。
///
/// 一个实例持有单条连接；所有方法通过互斥锁串行化，因此天然满足
/// “同一时刻只有一个写事务”。`Send + Sync`，可由多个工作线程共享。
pub struct SqliteStore {
    conn: Mutex<Connection>,
    path: Option<PathBuf>,
}

impl fmt::Debug for SqliteStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SqliteStore")
            .field("path", &self.path)
            .finish_non_exhaustive()
    }
}

impl SqliteStore {
    /// 打开（必要时创建）文件数据库，并确保父目录存在。
    ///
    /// 只打开连接，不执行迁移；调用方随后必须调用 [`SqliteStore::migrate`]。
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|err| StorageError::Backend(format!("创建 SQLite 目录失败：{err}")))?;
            }
        }
        let conn = Connection::open(path).map_err(|err| map_sqlite_error(&err))?;
        Self::configure(&conn, true)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: Some(path.to_path_buf()),
        })
    }

    /// 打开内存数据库，仅用于测试与可丢弃缓存。
    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory().map_err(|err| map_sqlite_error(&err))?;
        Self::configure(&conn, false)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: None,
        })
    }

    /// 执行所有尚未应用的迁移，重复调用幂等。
    ///
    /// 每条迁移与 `user_version` 更新在同一个事务内完成：中途崩溃时要么整条生效，
    /// 要么完全不生效，不会出现“表建好了但版本号没写”的半成品。
    ///
    /// # Errors
    ///
    /// 迁移版本号不连续时返回 [`StorageError::Corrupt`]；数据库版本高于当前程序支持的
    /// 最新版本时返回 [`StorageError::Unsupported`]——迁移只向前，旧程序不得读写新 schema。
    pub fn migrate(&self) -> Result<(), StorageError> {
        validate_migrations(MIGRATIONS)?;
        let mut conn = self.connection()?;
        let current = user_version(&conn)?;
        let latest = MIGRATIONS.last().map_or(0, |migration| migration.version);
        if current > latest {
            return Err(StorageError::Unsupported(
                "数据库 schema 版本高于当前程序支持的版本".to_owned(),
            ));
        }
        for migration in MIGRATIONS {
            if migration.version <= current {
                continue;
            }
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|err| map_sqlite_error(&err))?;
            tx.execute_batch(migration.sql).map_err(|err| {
                StorageError::Backend(format!("执行迁移 {} 失败：{err}", migration.name))
            })?;
            // v8 的索引列回填要解析文档 JSON，只能在 Rust 侧做。它必须与迁移 SQL 和
            // `user_version` 在**同一个事务**里提交：否则中途崩溃会留下“列与索引建了、
            // 数据没回填、版本号也没前进”的半成品，下次启动再跑 ALTER TABLE 就会失败。
            if migration.version == MIGRATION_V8_VERSION {
                backfill_task_created_at(&tx)?;
            }
            tx.pragma_update(None, "user_version", migration.version)
                .map_err(|err| map_sqlite_error(&err))?;
            tx.commit().map_err(|err| map_sqlite_error(&err))?;
        }
        Ok(())
    }

    /// 当前 schema 版本（0 表示尚未迁移）。
    pub fn schema_version(&self) -> Result<u32, StorageError> {
        let conn = self.connection()?;
        user_version(&conn)
    }

    /// 数据库文件路径；内存库为 `None`。
    #[must_use]
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    fn configure(conn: &Connection, file_backed: bool) -> Result<(), StorageError> {
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|err| map_sqlite_error(&err))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|err| map_sqlite_error(&err))?;
        // 先确定同步模式：能否容忍「非 WAL」取决于它。
        //
        // WAL 下默认的 `synchronous = FULL` 会为**每一次提交**做一次磁盘刷写。
        // 客户端补发 1000 条事件 = 1000 次提交 = 1000 次 fsync，在 Windows 上就是秒级卡顿，
        // 而这笔开销换来的只是「断电时不丢最后几条已应用事件」。
        //
        // 这里选 `NORMAL`（与 `rein-server-store` 同一策略）：
        // - 进程崩溃 / `kill -9`：数据在 OS page cache，**不丢**；
        // - 断电 / 内核崩溃：可能丢最后若干条已提交事务，但**不会损坏数据库**；
        // - 丢失的那几条由服务端 `replay` + 客户端 cursor 回退补齐，不会静默跳过。
        // 需要「已应用事件绝不丢」的部署可设 `REIN_SQLITE_SYNCHRONOUS=FULL`。
        let synchronous = std::env::var("REIN_SQLITE_SYNCHRONOUS")
            .ok()
            .map(|raw| raw.trim().to_ascii_uppercase())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "NORMAL".to_owned());
        if !matches!(synchronous.as_str(), "FULL" | "NORMAL" | "OFF") {
            return Err(StorageError::Unavailable(format!(
                "REIN_SQLITE_SYNCHRONOUS 取值非法: {synchronous}（只接受 FULL / NORMAL / OFF）"
            )));
        }

        // 切 WAL，并**校验返回值**，而不是只检查 `Err`。
        // 在不支持 WAL 的文件系统（SMB/NFS、部分容器卷）上 SQLite 不会报错，
        // 而是静默留在 rollback-journal 模式；而 `NORMAL` 在 rollback-journal 下
        // 是官方文档明确写过的「断电可能损坏数据库」组合。只检查 `Err` 会把这个
        // 损坏风险原样带进生产——内存库的 journal_mode 是 `memory`，因此只在文件库上判定。
        let journal: String = conn
            .query_row("PRAGMA journal_mode = WAL", [], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|err| map_sqlite_error(&err))?;
        if file_backed && !journal.eq_ignore_ascii_case("wal") && synchronous != "FULL" {
            return Err(StorageError::Unavailable(format!(
                "journal_mode 回落到 {journal}（文件系统不支持 WAL）：此时 REIN_SQLITE_SYNCHRONOUS={synchronous} 在断电时可能损坏数据库。请改用本地磁盘，或显式设置 REIN_SQLITE_SYNCHRONOUS=FULL 后重试。"
            )));
        }
        // WAL 下默认的 `synchronous = FULL` 会为**每一次提交**做一次磁盘刷写。
        // 客户端补发 1000 条事件 = 1000 次提交 = 1000 次 fsync，在 Windows 上就是秒级卡顿，
        // 而这笔开销换来的只是「断电时不丢最后几条已应用事件」。
        //
        // 这里选 `NORMAL`（与 `rein-server-store` 同一策略）：
        // - 进程崩溃 / `kill -9`：数据在 OS page cache，**不丢**；
        // - 断电 / 内核崩溃：可能丢最后若干条已提交事务，但**不会损坏数据库**；
        // - 丢失的那几条由服务端 `replay` + 客户端 cursor 回退补齐，不会静默跳过。
        // 需要「已应用事件绝不丢」的部署可设 `REIN_SQLITE_SYNCHRONOUS=FULL`。
        let synchronous = std::env::var("REIN_SQLITE_SYNCHRONOUS")
            .ok()
            .map(|raw| raw.trim().to_ascii_uppercase())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "NORMAL".to_owned());
        if !matches!(synchronous.as_str(), "FULL" | "NORMAL" | "OFF") {
            return Err(StorageError::Unavailable(format!(
                "REIN_SQLITE_SYNCHRONOUS 取值非法: {synchronous}（只接受 FULL / NORMAL / OFF）"
            )));
        }
        conn.execute_batch(&format!("PRAGMA synchronous = {synchronous};"))
            .map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }

    pub(crate) fn connection(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        self.conn
            .lock()
            .map_err(|_| StorageError::Unavailable("sqlite mutex poisoned".to_owned()))
    }
}
