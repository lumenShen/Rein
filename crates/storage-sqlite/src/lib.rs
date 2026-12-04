//! # Rein SQLite 本地存储
//!
//! Windows/Android 本地库实现（Web 使用 IndexedDB 桥接，服务端使用 PostgreSQL）。
//! 设计约束（见规范 3.4）：
//!
//! - 客户端本地库是离线缓存与待同步队列，不是第二权威源。
//! - 事件应用必须在单个事务内完成“业务投影 + `applied_ops` + stream cursor”，
//!   任何失败都回滚，cursor 不前进。
//! - cursor 按 `account_id + stream_id` 独立保存，不使用全账号共享序号。
//! - 迁移只向前：`PRAGMA user_version` 记录已执行版本，重复调用 `migrate` 幂等。
//!
//! 线程模型：内部是 `std::sync::Mutex<rusqlite::Connection>`，接口保持同步；
//! 调用方负责把数据库操作放到 UI 线程之外（规范 2.4 禁止在 UI 线程执行数据库操作）。
//! 同一进程内多条线程共享一个 [`SqliteStore`] 即可，跨进程并发依赖 SQLite 自身的锁。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rein_domain::agenda::{AgendaItem, AgendaStatus};
use rein_domain::ids::{AccountId, EntityId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_storage::error::StorageError;
use rein_storage::migrations::{Migration, validate_migrations};
use rein_storage::repo::{
    AgendaRepository, AppliedOpStore, ApplyOutcome, CursorStore, EventStore, OutboxStore,
    PendingOp, PendingOpState,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

/// SQLite 扩展错误码：主键冲突。
const SQLITE_CONSTRAINT_PRIMARYKEY: i32 = 1555;
/// SQLite 扩展错误码：唯一索引冲突。
const SQLITE_CONSTRAINT_UNIQUE: i32 = 2067;

/// v1：本地通用表。
///
/// `applied_ops` 同时保存 `stream_id` 与 `seq`，用于排查“事件已应用但 cursor 缺失”
/// 这类不一致；该表的主键在 v3 被重建为 `(account_id, stream_id, seq)`，v1 保持历史
/// 形状不动，避免已升级过的本地库因改写在位迁移而漏升级。
/// `agenda_items.doc` 存完整投影 JSON，其余列只用于索引与区间查询。
const MIGRATION_V1_SQL: &str = "
CREATE TABLE stream_cursors (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    last_seq INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, stream_id)
);

CREATE TABLE pending_ops (
    account_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    PRIMARY KEY (account_id, op_id)
);

CREATE TABLE applied_ops (
    account_id TEXT NOT NULL,
    actor_device_id TEXT NOT NULL DEFAULT '',
    op_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, actor_device_id, op_id)
);

CREATE TABLE agenda_items (
    account_id TEXT NOT NULL,
    id TEXT NOT NULL,
    source_plugin TEXT NOT NULL,
    source_entity_id TEXT NOT NULL,
    projection_key TEXT NOT NULL,
    start_at_utc INTEGER NOT NULL,
    end_at_utc INTEGER NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    doc TEXT NOT NULL,
    PRIMARY KEY (account_id, id),
    UNIQUE (account_id, projection_key)
);

CREATE TABLE plugin_states (
    account_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    installed INTEGER NOT NULL,
    enabled INTEGER NOT NULL,
    version TEXT,
    migration_version INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, plugin_id)
);

CREATE TABLE timer_docs (
    account_id TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    doc TEXT NOT NULL,
    PRIMARY KEY (account_id, doc_id)
);

CREATE INDEX idx_agenda_range ON agenda_items (account_id, start_at_utc);
CREATE INDEX idx_pending_state ON pending_ops (account_id, state);
";

/// v2：按流与序号查询已应用事件，用于补发与一致性排查。
const MIGRATION_V2_SQL: &str = "
CREATE INDEX idx_applied_seq ON applied_ops (account_id, stream_id, seq);
";

/// v3：`applied_ops` 语义改为“已应用事件记录”，主键换成 `(account_id, stream_id, seq)`。
///
/// v1 的主键 `(account_id, actor_device_id, op_id)` 与事件应用模型冲突：
/// 同一 `op_id` 的多个事件（一次写命令可能产出多条事件）会撞主键；`cursor` 调低后
/// 重放旧事件也会撞主键，导致整个事务回滚、同步永久卡住。
///
/// SQLite 不能就地修改主键，只能重建表；旧数据按新主键去重迁入。op 级幂等由服务端
/// `idempotent_ops` 与客户端 `pending_ops` / ACK 保证，本表只做事件级去重与排查
/// （规范 3.4 的 `applied_ops` 表因此与本地实现存在差异）。
const MIGRATION_V3_SQL: &str = "
CREATE TABLE applied_ops_v3 (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    actor_device_id TEXT NOT NULL DEFAULT '',
    op_id TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, stream_id, seq)
);

INSERT OR IGNORE INTO applied_ops_v3 (account_id, stream_id, seq, actor_device_id, op_id, applied_at)
SELECT account_id, stream_id, seq, actor_device_id, op_id, applied_at FROM applied_ops;

DROP TABLE applied_ops;
ALTER TABLE applied_ops_v3 RENAME TO applied_ops;
CREATE INDEX idx_applied_seq ON applied_ops (account_id, stream_id, seq);
";

/// 本地库全部迁移，版本号必须从 1 连续递增。
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_schema",
        sql: MIGRATION_V1_SQL,
    },
    Migration {
        version: 2,
        name: "applied_seq_index",
        sql: MIGRATION_V2_SQL,
    },
    Migration {
        version: 3,
        name: "applied_events_primary_key",
        sql: MIGRATION_V3_SQL,
    },
];

const UPSERT_AGENDA_SQL: &str = "
INSERT INTO agenda_items (
    account_id, id, source_plugin, source_entity_id, projection_key,
    start_at_utc, end_at_utc, status, revision, doc
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (account_id, id) DO UPDATE SET
    source_plugin = excluded.source_plugin,
    source_entity_id = excluded.source_entity_id,
    projection_key = excluded.projection_key,
    start_at_utc = excluded.start_at_utc,
    end_at_utc = excluded.end_at_utc,
    status = excluded.status,
    revision = excluded.revision,
    doc = excluded.doc
";

const SELECT_AGENDA_DOC: &str = "SELECT doc FROM agenda_items WHERE account_id = ?1 AND id = ?2";

const SELECT_AGENDA_RANGE: &str = "
SELECT doc FROM agenda_items
WHERE account_id = ?1 AND start_at_utc < ?2 AND end_at_utc > ?3
ORDER BY start_at_utc ASC
";

const SELECT_CURSOR: &str =
    "SELECT last_seq FROM stream_cursors WHERE account_id = ?1 AND stream_id = ?2";

const UPSERT_CURSOR: &str = "
INSERT INTO stream_cursors (account_id, stream_id, last_seq, updated_at)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (account_id, stream_id) DO UPDATE SET
    last_seq = excluded.last_seq,
    updated_at = excluded.updated_at
";

/// 已应用事件记录。
///
/// 用 `INSERT OR IGNORE` 而不是普通 `INSERT`：事件应用本身按 `(account_id, stream_id, seq)`
/// 幂等（cursor 先做过重复判定），业务 upsert/delete 也幂等；cursor 被快照调低后重放旧
/// 事件时，这里只忽略已有记录，不得让整个事务回滚卡住同步。
const INSERT_APPLIED_EVENT: &str = "
INSERT OR IGNORE INTO applied_ops (account_id, stream_id, seq, actor_device_id, op_id, applied_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
";

const SELECT_PENDING_OPS: &str = "
SELECT account_id, op_id, stream_id, kind, payload, state, created_at, retry_count, last_error
FROM pending_ops
WHERE account_id = ?1 AND state IN ('pending', 'sending')
ORDER BY created_at ASC, op_id ASC
";

const SELECT_PENDING_OP: &str = "
SELECT account_id, op_id, stream_id, kind, payload, state, created_at, retry_count, last_error
FROM pending_ops
WHERE account_id = ?1 AND op_id = ?2
";

const INSERT_PENDING_SQL: &str = "
INSERT INTO pending_ops (
    account_id, op_id, stream_id, kind, payload, state, created_at, retry_count, last_error
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
";

/// 幂等入队：同一 `op_id` 重复入队保留首次入队的内容与状态，避免重试时改写请求体
/// （同一 `op_id` 对应不同 payload 会被服务端按协议错误拒绝）。
const INSERT_PENDING_IGNORE_SQL: &str = "
INSERT INTO pending_ops (
    account_id, op_id, stream_id, kind, payload, state, created_at, retry_count, last_error
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT (account_id, op_id) DO NOTHING
";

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
        // 内存库无法启用 WAL（:memory: 始终是 rollback journal），只在文件库上把 WAL
        // 失败当作错误；内存库忽略失败，避免测试与一次性缓存被 journal 模式拦住。
        if let Err(err) = conn.query_row("PRAGMA journal_mode = WAL", [], |row| {
            row.get::<_, String>(0)
        }) {
            if file_backed {
                return Err(map_sqlite_error(&err));
            }
        }
        Ok(())
    }

    fn connection(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        self.conn
            .lock()
            .map_err(|_| StorageError::Unavailable("sqlite mutex poisoned".to_owned()))
    }
}

impl AgendaRepository for SqliteStore {
    fn upsert_agenda_item(&mut self, item: &AgendaItem) -> Result<(), StorageError> {
        let conn = self.connection()?;
        upsert_agenda_row(&conn, item)
    }

    fn get_agenda_item(
        &self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<Option<AgendaItem>, StorageError> {
        let conn = self.connection()?;
        let doc: Option<String> = conn
            .query_row(
                SELECT_AGENDA_DOC,
                params![account_id.to_string(), id.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        doc.as_deref().map(parse_agenda_doc).transpose()
    }

    fn list_agenda_between(
        &self,
        account_id: AccountId,
        from: Timestamp,
        to: Timestamp,
    ) -> Result<Vec<AgendaItem>, StorageError> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_AGENDA_RANGE)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![account_id.to_string(), to.as_millis(), from.as_millis()],
                |row| row.get::<_, String>(0),
            )
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let doc = row.map_err(|err| map_sqlite_error(&err))?;
            parse_agenda_doc(&doc)
        })
        .collect()
    }

    fn delete_agenda_item(
        &mut self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn
            .execute(
                "DELETE FROM agenda_items WHERE account_id = ?1 AND id = ?2",
                params![account_id.to_string(), id.to_string()],
            )
            .map_err(|err| map_sqlite_error(&err))?;
        Ok(affected > 0)
    }

    fn create_agenda_item_with_pending(
        &mut self,
        item: &AgendaItem,
        op: &PendingOp,
    ) -> Result<(), StorageError> {
        if item.account_id != op.account_id {
            return Err(StorageError::Conflict(format!(
                "日程条目账号 {} 与写操作账号 {} 不一致",
                item.account_id, op.account_id
            )));
        }
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：投影写入与 outbox 入队必须一起提交或一起回滚，
        // 任何一步失败都不会留下“幽灵条目”或永远发不出去的操作。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        upsert_agenda_row(&tx, item)?;
        insert_pending_row(&tx, op, false)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }
}

impl CursorStore for SqliteStore {
    fn cursor(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, StorageError> {
        let conn = self.connection()?;
        read_cursor(&conn, account_id, stream_id)
    }

    fn set_cursor(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
        cursor: u64,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        let last_seq = i64::try_from(cursor)
            .map_err(|_| StorageError::Serialization("cursor 超出 i64 范围".to_owned()))?;
        conn.execute(
            UPSERT_CURSOR,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                last_seq,
                Timestamp::system_now().as_millis(),
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }
}

impl OutboxStore for SqliteStore {
    fn enqueue_pending(&mut self, op: &PendingOp) -> Result<(), StorageError> {
        let conn = self.connection()?;
        insert_pending_row(&conn, op, true)
    }

    fn pending_ops(&self, account_id: AccountId) -> Result<Vec<PendingOp>, StorageError> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_PENDING_OPS)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(params![account_id.to_string()], PendingRow::read)
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let row = row.map_err(|err| map_sqlite_error(&err))?;
            row.into_pending_op()
        })
        .collect()
    }

    fn pending_op(
        &self,
        account_id: AccountId,
        op_id: OpId,
    ) -> Result<Option<PendingOp>, StorageError> {
        let conn = self.connection()?;
        let row: Option<PendingRow> = conn
            .query_row(
                SELECT_PENDING_OP,
                params![account_id.to_string(), op_id.to_string()],
                PendingRow::read,
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        row.map(PendingRow::into_pending_op).transpose()
    }

    fn update_pending_state(
        &mut self,
        account_id: AccountId,
        op_id: OpId,
        state: PendingOpState,
        last_error: Option<&str>,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "UPDATE pending_ops SET state = ?3, last_error = ?4
             WHERE account_id = ?1 AND op_id = ?2",
            params![
                account_id.to_string(),
                op_id.to_string(),
                pending_state_text(state),
                last_error,
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        // 记录不存在视为幂等成功：ACK 可能被重复投递，或该 op 已从 outbox 清理；
        // 此时返回 NotFound 只会让上层重传流程误判为失败。
        Ok(())
    }
}

impl AppliedOpStore for SqliteStore {
    fn is_applied(&self, account_id: AccountId, op_id: OpId) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM applied_ops WHERE account_id = ?1 AND op_id = ?2)",
            params![account_id.to_string(), op_id.to_string()],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error(&err))
    }
}

impl EventStore for SqliteStore {
    fn apply_event(&mut self, envelope: &EventEnvelope) -> Result<ApplyOutcome, StorageError> {
        let account_id = envelope.account_id;
        let stream_id = &envelope.stream_id;
        let seq: u64 = envelope.seq;
        let applied_at = envelope.server_ts.as_millis();
        let kind = envelope.kind.as_str();

        // 结构校验：seq 从 1 开始，0 表示“尚未分配”，绝不能落库（规范 4.2）。
        if seq == 0 {
            return Err(StorageError::Unsupported(
                "事件 seq 必须从 1 开始".to_owned(),
            ));
        }
        // 白名单：只处理已实现投影的事件种类。未知或尚未实现的事件无法安全忽略，
        // 必须显式失败并保持 cursor 不动（规范 4.2），绝不静默推进 cursor 让投影
        // 永久缺失；后续实现新投影时再把对应 kind 加入这里。
        let implemented = matches!(
            kind,
            rein_protocol::event::AGENDA_ITEM_UPSERTED | rein_protocol::event::AGENDA_ITEM_DELETED
        );
        if !implemented {
            return Err(StorageError::Unsupported(format!(
                "事件种类未实现，禁止推进 cursor: {kind}"
            )));
        }

        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：先取写锁再读 cursor，避免与其它进程写者交错产生“读了旧 cursor
        // 再写新事件”的竞态。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;

        let cursor = read_cursor(&tx, account_id, stream_id)?.unwrap_or(0);
        if seq <= cursor {
            // 事务内没有任何写入；直接返回，drop 时回滚空事务。
            return Ok(ApplyOutcome::Duplicate { cursor });
        }
        if seq > cursor.saturating_add(1) {
            // 序号空洞：暂停该流，调用方请求补发或快照；不得先应用后继事件。
            return Ok(ApplyOutcome::Gap { cursor, got: seq });
        }

        match kind {
            rein_protocol::event::AGENDA_ITEM_UPSERTED => {
                apply_agenda_upsert(&tx, account_id, &envelope.payload)?;
            }
            rein_protocol::event::AGENDA_ITEM_DELETED => {
                apply_agenda_delete(&tx, account_id, &envelope.payload)?;
            }
            // 白名单已在上方校验；保留显式分支是为了新增 kind 时编译器能提醒同步两处。
            _ => {
                return Err(StorageError::Unsupported(format!(
                    "事件种类未实现，禁止推进 cursor: {kind}"
                )));
            }
        }

        // `op_id` 是 Option：服务端扇出的部分事件没有客户端操作 ID，但列非空，
        // 因此用 `seq:<stream>:<seq>` 生成稳定占位文本；该占位只用于本表，
        // 不会出现在协议或日志里冒充真实 op_id。
        let applied_op_id = envelope.op_id.map_or_else(
            || format!("seq:{stream_id}:{seq}"),
            |op_id| op_id.to_string(),
        );
        // `actor_device_id` 同样是 Option（服务端生成的事件可为空）；列非空，
        // 空来源统一存空字符串，仅用于排查，不参与事件级去重。
        let actor_device_id = envelope
            .actor_device_id
            .map_or_else(String::new, |device_id| device_id.to_string());
        let seq_column = i64::try_from(seq)
            .map_err(|_| StorageError::Serialization("事件 seq 超出 i64 范围".to_owned()))?;
        // 事件级记录按 `(account_id, stream_id, seq)` 去重：cursor 被快照调低后重放旧
        // 事件只忽略已有记录，不让主键冲突把整个事务回滚卡住。
        tx.execute(
            INSERT_APPLIED_EVENT,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                seq_column,
                actor_device_id,
                applied_op_id,
                applied_at,
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;

        tx.execute(
            UPSERT_CURSOR,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                seq_column,
                applied_at
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;

        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(ApplyOutcome::Applied { cursor: seq })
    }
}

/// 一条 outbox 记录的原始文本列，先取出再由 [`PendingRow::into_pending_op`] 解析，
/// 以便把 ID 解析失败映射成 `Corrupt` 而不是伪装成 SQLite 错误。
struct PendingRow {
    account_id: String,
    op_id: String,
    stream_id: String,
    kind: String,
    payload: String,
    state: String,
    created_at: i64,
    retry_count: i64,
    last_error: Option<String>,
}

impl PendingRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            op_id: row.get(1)?,
            stream_id: row.get(2)?,
            kind: row.get(3)?,
            payload: row.get(4)?,
            state: row.get(5)?,
            created_at: row.get(6)?,
            retry_count: row.get(7)?,
            last_error: row.get(8)?,
        })
    }

    fn into_pending_op(self) -> Result<PendingOp, StorageError> {
        let payload = serde_json::from_str(&self.payload).map_err(|err| {
            StorageError::Corrupt(format!("pending_ops.payload 不是合法 JSON：{err}"))
        })?;
        let retry_count = u32::try_from(self.retry_count).map_err(|_| {
            StorageError::Corrupt(format!(
                "pending_ops.retry_count 非法：{}",
                self.retry_count
            ))
        })?;
        Ok(PendingOp {
            account_id: parse_account_id(&self.account_id)?,
            op_id: parse_op_id(&self.op_id)?,
            stream_id: parse_stream_id(&self.stream_id)?,
            kind: self.kind,
            payload,
            state: parse_pending_state(&self.state)?,
            created_at: Timestamp::from_millis(self.created_at),
            retry_count,
            last_error: self.last_error,
        })
    }
}

/// 写入一条 outbox 记录。
///
/// `ignore_existing` 为 `true` 时同一 `op_id` 重复入队保持幂等（保留首次入队的请求体）；
/// 为 `false` 时主键冲突返回 [`StorageError::Conflict`]，供“乐观投影 + 入队”原子事务使用，
/// 避免用新请求体覆盖已入队记录。
fn insert_pending_row(
    conn: &Connection,
    op: &PendingOp,
    ignore_existing: bool,
) -> Result<(), StorageError> {
    let payload = serde_json::to_string(&op.payload)
        .map_err(|err| StorageError::Serialization(err.to_string()))?;
    let sql = if ignore_existing {
        INSERT_PENDING_IGNORE_SQL
    } else {
        INSERT_PENDING_SQL
    };
    conn.execute(
        sql,
        params![
            op.account_id.to_string(),
            op.op_id.to_string(),
            op.stream_id.to_string(),
            op.kind,
            payload,
            pending_state_text(op.state),
            op.created_at.as_millis(),
            i64::from(op.retry_count),
            op.last_error,
        ],
    )
    .map_err(|err| {
        if !ignore_existing && is_unique_violation(&err) {
            StorageError::Conflict(format!("写操作已在 outbox 中：{}", op.op_id))
        } else {
            map_sqlite_error(&err)
        }
    })?;
    Ok(())
}

fn upsert_agenda_row(conn: &Connection, item: &AgendaItem) -> Result<(), StorageError> {
    let doc =
        serde_json::to_string(item).map_err(|err| StorageError::Serialization(err.to_string()))?;
    let projection_key = item.projection_key().to_string();
    let revision = i64::try_from(item.revision)
        .map_err(|_| StorageError::Serialization("agenda revision 超出 i64 范围".to_owned()))?;
    let result = conn.execute(
        UPSERT_AGENDA_SQL,
        params![
            item.account_id.to_string(),
            item.id.to_string(),
            item.source_plugin.to_string(),
            item.source_entity_id,
            projection_key,
            item.start_at_utc.as_millis(),
            item.end_at_utc.as_millis(),
            agenda_status_text(item.status),
            revision,
            doc,
        ],
    );
    match result {
        Ok(_) => Ok(()),
        // 主键 (account_id, id) 的冲突由 ON CONFLICT 分支吸收；走到这里的唯一冲突只可能是
        // (account_id, projection_key) 被另一条 id 占用——同一投影不允许两个实体。
        Err(err) if is_unique_violation(&err) => Err(StorageError::Conflict(format!(
            "投影唯一键已被其它日程条目占用：{}",
            item.projection_key()
        ))),
        Err(err) => Err(map_sqlite_error(&err)),
    }
}

fn apply_agenda_upsert(
    tx: &Transaction<'_>,
    account_id: AccountId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let item: AgendaItem = serde_json::from_value(payload.clone()).map_err(|err| {
        StorageError::Serialization(format!("agenda.item_upserted 载荷无法解析：{err}"))
    })?;
    if item.account_id != account_id {
        return Err(StorageError::Conflict(format!(
            "事件账号 {account_id} 与日程条目账号 {} 不一致",
            item.account_id
        )));
    }
    upsert_agenda_row(tx, &item)
}

fn apply_agenda_delete(
    tx: &Transaction<'_>,
    account_id: AccountId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let raw_id = payload
        .get("id")
        .and_then(|value| value.as_str())
        .ok_or_else(|| {
            StorageError::Serialization("agenda.item_deleted 缺少字符串 id".to_owned())
        })?;
    let id = parse_entity_id(raw_id)?;
    // 删除幂等：本地没有该投影时静默成功（可能从未投影或已被另一事件删除）。
    tx.execute(
        "DELETE FROM agenda_items WHERE account_id = ?1 AND id = ?2",
        params![account_id.to_string(), id.to_string()],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 解析事件载荷里的日程实体 ID。
///
/// `AgendaItem` 的 serde 形状把 `EntityId` 序列化成裸 UUID（domain 是 `#[serde(transparent)]`
/// 包装），而日志与协议示例使用带 `ent_` 前缀的文本。两种表示都接受，避免删除事件因
/// 表示差异永久卡住 cursor；两种都解析失败才视为载荷错误。
fn parse_entity_id(raw: &str) -> Result<EntityId, StorageError> {
    EntityId::parse(raw)
        .or_else(|_| EntityId::parse(&format!("{}{raw}", EntityId::PREFIX)))
        .map_err(|err| StorageError::Serialization(format!("日程 id 非法：{err}")))
}

fn read_cursor(
    conn: &Connection,
    account_id: AccountId,
    stream_id: &StreamId,
) -> Result<Option<u64>, StorageError> {
    let raw: Option<i64> = conn
        .query_row(
            SELECT_CURSOR,
            params![account_id.to_string(), stream_id.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    raw.map(|value| {
        u64::try_from(value)
            .map_err(|_| StorageError::Corrupt(format!("stream_cursors.last_seq 非法：{value}")))
    })
    .transpose()
}

fn parse_agenda_doc(doc: &str) -> Result<AgendaItem, StorageError> {
    serde_json::from_str(doc)
        .map_err(|err| StorageError::Corrupt(format!("agenda_items.doc 不是合法投影：{err}")))
}

fn pending_state_text(state: PendingOpState) -> &'static str {
    match state {
        PendingOpState::Pending => "pending",
        PendingOpState::Sending => "sending",
        PendingOpState::Accepted => "accepted",
        PendingOpState::Rejected => "rejected",
    }
}

fn parse_pending_state(raw: &str) -> Result<PendingOpState, StorageError> {
    match raw {
        "pending" => Ok(PendingOpState::Pending),
        "sending" => Ok(PendingOpState::Sending),
        "accepted" => Ok(PendingOpState::Accepted),
        "rejected" => Ok(PendingOpState::Rejected),
        other => Err(StorageError::Corrupt(format!(
            "pending_ops.state 非法：{other}"
        ))),
    }
}

fn agenda_status_text(status: AgendaStatus) -> &'static str {
    match status {
        AgendaStatus::Proposed => "proposed",
        AgendaStatus::Confirmed => "confirmed",
        AgendaStatus::Cancelled => "cancelled",
    }
}

fn parse_account_id(raw: &str) -> Result<AccountId, StorageError> {
    AccountId::parse(raw).map_err(|err| StorageError::Corrupt(format!("account_id 非法：{err}")))
}

fn parse_op_id(raw: &str) -> Result<OpId, StorageError> {
    OpId::parse(raw).map_err(|err| StorageError::Corrupt(format!("op_id 非法：{err}")))
}

fn parse_stream_id(raw: &str) -> Result<StreamId, StorageError> {
    StreamId::parse(raw).map_err(|err| StorageError::Corrupt(format!("stream_id 非法：{err}")))
}

fn user_version(conn: &Connection) -> Result<u32, StorageError> {
    let raw: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|err| map_sqlite_error(&err))?;
    u32::try_from(raw)
        .map_err(|_| StorageError::Corrupt(format!("PRAGMA user_version 非法：{raw}")))
}

fn is_unique_violation(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(code, _)
            if code.code == rusqlite::ErrorCode::ConstraintViolation
                && matches!(
                    code.extended_code,
                    SQLITE_CONSTRAINT_PRIMARYKEY | SQLITE_CONSTRAINT_UNIQUE
                )
    )
}

fn map_sqlite_error(err: &rusqlite::Error) -> StorageError {
    match err {
        rusqlite::Error::SqliteFailure(code, _) => match code.code {
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                StorageError::Unavailable(format!("SQLite 繁忙：{err}"))
            }
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => {
                StorageError::Corrupt(format!("SQLite 数据文件损坏：{err}"))
            }
            _ => StorageError::Backend(format!("SQLite 错误：{err}")),
        },
        _ => StorageError::Backend(format!("SQLite 错误：{err}")),
    }
}
