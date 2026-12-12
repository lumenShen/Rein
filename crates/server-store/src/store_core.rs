//! `server-store` 的 `impl ServerStore` 片段：store_core

use crate::error::*;
use crate::imports::*;
use crate::internal::*;
use crate::projection::*;
use crate::schema::*;
use crate::store::*;
use crate::{projection, schema};

impl ServerStore {
    /// 打开（或创建）文件库。
    ///
    /// **不自动创建父目录**：库被建到意外路径（例如工作目录拼错）时，进程会在最不该
    /// 出错的时候“成功启动”，随后所有账号的数据都落进一个即将被清理的临时目录。
    /// 父目录不存在直接报错，由部署脚本显式创建。
    ///
    /// 只打开连接，不执行迁移；调用方随后必须调用 [`ServerStore::migrate`]。
    ///
    /// # Errors
    ///
    /// 父目录不存在/不是目录、或 SQLite 打开失败时返回 [`StoreError::Backend`]。
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let path = path.as_ref();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
            && !parent.is_dir()
        {
            return Err(StoreError::Backend(format!(
                "SQLite 父目录不存在或不是目录: {}（本实现不自动建目录，避免把库建到意外路径）",
                parent.display()
            )));
        }
        let conn = Connection::open(path).map_err(|error| map_sqlite_error(&error))?;
        Self::configure(&conn, true)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: Some(path.to_path_buf()),
            last_backfill: Mutex::new(None),
        })
    }

    /// 打开内存库，仅用于测试与一次性开发。
    ///
    /// # Errors
    ///
    /// SQLite 打开或配置失败时返回 [`StoreError::Backend`]。
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory().map_err(|error| map_sqlite_error(&error))?;
        Self::configure(&conn, false)?;
        Ok(Self {
            conn: Mutex::new(conn),
            path: None,
            last_backfill: Mutex::new(None),
        })
    }

    /// 执行所有尚未应用的迁移，重复调用幂等。
    ///
    /// 每条迁移与 `user_version` 更新在同一个事务内完成：中途崩溃要么整条生效、
    /// 要么完全不生效，不会出现“表建好了但版本号没写”的半成品。需要数据回填的迁移
    /// （v3 的投影表）把回填也放进**同一个**事务，理由见 [`Migration::backfill`]。
    ///
    /// # Errors
    ///
    /// 迁移表版本号不连续、库版本高于本程序支持的版本，或 SQL 执行失败时返回错误。
    pub fn migrate(&self) -> Result<(), StoreError> {
        validate_migrations(MIGRATIONS)?;
        let mut conn = self.connection()?;
        let current = user_version(&conn)?;
        let latest = MIGRATIONS.last().map_or(0, |migration| migration.version);
        if current > latest {
            // 迁移只向前：旧程序读写新 schema 会把“未知列”当成不存在，静默丢数据。
            return Err(StoreError::Unsupported(format!(
                "数据库 user_version={current} 高于本程序支持的 {latest}"
            )));
        }
        for migration in MIGRATIONS {
            if migration.version <= current {
                continue;
            }
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|error| map_sqlite_error(&error))?;
            tx.execute_batch(migration.sql).map_err(|error| {
                StoreError::Backend(format!("执行迁移 {} 失败：{error}", migration.name))
            })?;
            if migration.backfill == MigrationBackfill::Projections {
                // 回填与上面的 DDL 在同一个事务里：崩溃不会留下「表建了、数据没回填、
                // 版本前进了」的半成品（见 projection 模块文档）。
                let report = projection::backfill(&tx).map_err(|error| {
                    StoreError::Backend(format!("迁移 {} 的投影回填失败：{error}", migration.name))
                })?;
                tracing::info!(
                    migration = migration.name,
                    applied = report.applied,
                    skipped = report.skipped,
                    "投影回填完成"
                );
                match self.last_backfill.lock() {
                    Ok(mut slot) => *slot = Some(report),
                    Err(_) => {
                        // 槽位被毒化只影响诊断读数，不能让一次成功的迁移变成失败。
                        tracing::warn!("回填统计的槽位被毒化（持有线程 panic），统计只留在日志里");
                    }
                }
            }
            tx.pragma_update(None, "user_version", migration.version)
                .map_err(|error| map_sqlite_error(&error))?;
            tx.commit().map_err(|error| map_sqlite_error(&error))?;
        }
        Ok(())
    }

    /// 本进程最近一次迁移回填的统计；没有执行过带回填的迁移时为 `None`。
    ///
    /// 升级到 v3 之后，`skipped > 0` 意味着历史事件里有载荷解不开的条目：它们不会进投影，
    /// 读路径会在高水位对不上时回退折叠，并在 `corrupt_events` 里如实计数。
    #[must_use]
    pub fn last_backfill(&self) -> Option<BackfillReport> {
        self.last_backfill.lock().ok().and_then(|slot| *slot)
    }

    /// 从 `events` 重建两张投影表（运维修复用）。
    ///
    /// 投影是派生视图，重建永远安全：清空 + 回填在**同一个事务**里完成，期间不会有
    /// 「表是空的、版本却已推进」的窗口。重建后读路径重新走投影。
    ///
    /// 什么时候需要它：升级 v3 时回填跳过了坏载荷后来被修复、或有人手工改过投影表。
    /// 正常情况下不需要调用——写路径会一直维护投影。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误；载荷层面的问题只跳过并计数（与迁移回填同一语义）。
    pub fn rebuild_projections(&self) -> Result<BackfillReport, StoreError> {
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        tx.execute_batch(schema::CLEAR_PROJECTIONS)
            .map_err(|error| map_sqlite_error(&error))?;
        let report = projection::backfill(&tx)?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        tracing::info!(
            applied = report.applied,
            skipped = report.skipped,
            "投影重建完成"
        );
        match self.last_backfill.lock() {
            Ok(mut slot) => *slot = Some(report),
            Err(_) => tracing::warn!("回填统计的槽位被毒化（持有线程 panic），统计只留在日志里"),
        }
        Ok(report)
    }

    /// 当前 schema 版本（0 表示尚未迁移）。
    ///
    /// # Errors
    ///
    /// 读取 `PRAGMA user_version` 失败或值非法时返回错误。
    pub fn schema_version(&self) -> Result<u32, StoreError> {
        let conn = self.connection()?;
        user_version(&conn)
    }

    /// 数据库文件路径；内存库为 `None`。
    #[must_use]
    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub(crate) fn connection(&self) -> Result<MutexGuard<'_, Connection>, StoreError> {
        self.conn
            .lock()
            .map_err(|_| StoreError::Backend("SQLite 连接锁被毒化（持有线程 panic）".to_owned()))
    }

    pub(crate) fn configure(conn: &Connection, file_backed: bool) -> Result<(), StoreError> {
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|error| map_sqlite_error(&error))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|error| map_sqlite_error(&error))?;
        // 先确定同步模式：能否容忍「非 WAL」取决于它。
        //
        // - `FULL`：每次提交两次 fsync；rollback-journal 下也是安全的。
        // - `NORMAL`：只保证「写入 WAL 文件」，**仅在 WAL 模式下**不会损坏数据库。
        //
        // 选 `NORMAL` 的代价写在明处：崩溃可能丢最近若干条已 ACK 的事件（不损坏库）。
        // 客户端有 outbox 重发、服务端有 `(account, device, op_id)` 幂等表兜住重放；
        // 要求「已 ACK 绝不丢」的部署必须显式设 `REIN_SQLITE_SYNCHRONOUS=FULL`。
        let synchronous = std::env::var("REIN_SQLITE_SYNCHRONOUS")
            .ok()
            .map(|raw| raw.trim().to_ascii_uppercase())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "NORMAL".to_owned());
        if !matches!(synchronous.as_str(), "FULL" | "NORMAL" | "OFF") {
            return Err(StoreError::Backend(format!(
                "REIN_SQLITE_SYNCHRONOUS 取值非法: {synchronous}（只接受 FULL / NORMAL / OFF）"
            )));
        }

        // 切 WAL，并**校验返回值**，而不是只检查 `Err`。
        // 在不支持 WAL 的文件系统（SMB/NFS、部分容器卷）上 SQLite 不会报错，
        // 而是静默留在 rollback-journal 模式；而 `NORMAL` 在 rollback-journal 下
        // 是官方文档明确写过的「断电可能损坏数据库」组合。只检查 `Err` 会把这个
        // 损坏风险原样带进生产——这比丢几条事件严重得多。
        let journal: String = conn
            .query_row("PRAGMA journal_mode = WAL", [], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|error| map_sqlite_error(&error))?;
        let is_wal = journal.eq_ignore_ascii_case("wal");
        if file_backed && !is_wal && synchronous != "FULL" {
            return Err(StoreError::Backend(format!(
                "journal_mode 回落到 {journal}（文件系统不支持 WAL）：此时 REIN_SQLITE_SYNCHRONOUS={synchronous} 在断电时可能损坏数据库。请改用本地磁盘，或显式设置 REIN_SQLITE_SYNCHRONOUS=FULL 后重试。"
            )));
        }
        conn.execute_batch(&format!("PRAGMA synchronous = {synchronous};"))
            .map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }
}
