//! `storage-sqlite` 子模块：migrations

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::message_repo::*;

/// v1：本地通用表。
///
/// `applied_ops` 同时保存 `stream_id` 与 `seq`，用于排查“事件已应用但 cursor 缺失”
/// 这类不一致；该表的主键在 v3 被重建为 `(account_id, stream_id, seq)`，v1 保持历史
/// 形状不动，避免已升级过的本地库因改写在位迁移而漏升级。
/// `agenda_items.doc` 存完整投影 JSON，其余列只用于索引与区间查询。
pub(crate) const MIGRATION_V1_SQL: &str = "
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
pub(crate) const MIGRATION_V2_SQL: &str = "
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
pub(crate) const MIGRATION_V3_SQL: &str = "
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

/// v4：outbox 记录携带乐观并发控制字段。
///
/// 命令帧一直有 `expected_revision` / `correlation_id`，但 `pending_ops` 没有对应列，
/// 导致重连重发时只能丢掉这两个字段——服务端因此永远无法对文档流做并发校验。
/// 两列都可空：历史上已入队的记录没有期望 revision，按“首次写入”处理是安全的。
pub(crate) const MIGRATION_V4_SQL: &str = "
ALTER TABLE pending_ops ADD COLUMN expected_revision INTEGER;
ALTER TABLE pending_ops ADD COLUMN correlation_id TEXT;
";

/// v5：任务实体与它的投影记账。
///
/// `tasks.doc` 存完整 `Task` JSON，其余列只用于索引与查询；`last_projection_key` 是
/// 本表存在的主要理由：任务的投影键含 `start_at_utc`，改期就会换键，只有记住上一次
/// 写入的键才能在写新投影前把旧行删掉（否则时间轴上会留下改期前的孤儿条目）。
/// 该列可空：从未投影过的任务、以及升级前就存在的任务都没有历史键。
pub(crate) const MIGRATION_V5_SQL: &str = "
CREATE TABLE tasks (
    account_id TEXT NOT NULL,
    id TEXT NOT NULL,
    status TEXT NOT NULL,
    due_at INTEGER,
    revision INTEGER NOT NULL,
    last_projection_key TEXT,
    updated_at INTEGER NOT NULL,
    doc TEXT NOT NULL,
    PRIMARY KEY (account_id, id)
);
CREATE INDEX idx_tasks_due ON tasks (account_id, due_at);
";

/// v6：AI Run 投影。
///
/// 一行代表一个 Run 的当前可见状态（状态 + 已累积文本 + 最后应用的事件序号）。
/// 为什么把 `text` 直接存进表而不是只在事件里有：
///
/// - B 中途打开会话时必须立刻渲染“已经生成的部分”，仅有 cursor 只能补出之后的事件，
///   补不出流过去的前文；
/// - 长回答的 delta 有成千上万条，重新从事件表里回放拼文本既慢又要求保留完整历史；
/// - 文本是“投影”而不是权威源：真正的权威仍是 `run:{run_id}` 流上的事件，本表可由
///   事件重建（快照 + 增量），因此允许被 `run.snapshot` 整体替换。
///
/// `last_seq` 是投影水位，与 `stream_cursors.last_seq` 同值（都来自同一事务里的事件
/// `seq`）；保留它是为了让读取方不必再查一次 cursor 就能知道“这段文本覆盖到哪”。
pub(crate) const MIGRATION_V6_SQL: &str = "
CREATE TABLE runs (
    account_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    status TEXT NOT NULL,
    text TEXT NOT NULL,
    last_seq INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, run_id)
);
CREATE INDEX idx_runs_conversation ON runs (account_id, conversation_id, updated_at);
";

/// v7：会话归属与消息正文投影。
///
/// 两张表必须一起存在，理由不是“方便”，而是不变量：
///
/// - `conv:{conversation_id}` 只是事件流名，**不是**归属记录。本地没有会话行时，会话
///   列表无数据源，用户只能靠猜流名打开会话；`message.created` 投影也就无法与“本账号
///   有这个会话”对齐。
/// - 消息与它所属的会话在同一个事务里写（见 `apply_message_created`），因此“有消息却
///   没有会话行”这种撕裂状态在提交后不可能出现，B 打开会话时一定能在列表里看到它。
///
/// 列的选择：
/// - `conversations.title` 可空：新会话尚未命名是正常状态，不设默认值以免把占位文案
///   写死进库；
/// - `messages.seq` 直接取事件序号。同一会话内的消息由同一条流的 `seq` 定序，天然严格
///   全序，分页（`seq > after_seq_exclusive`）因此可以直接走
///   `(account_id, conversation_id, seq)` 索引，不需要第二套自增序号；
/// - 两张表的主键都带 `account_id`：本地库可以同时保存多个账号（切号不重建库），
///   归属因此是显式数据，而不是从流名推出来的。
pub(crate) const MIGRATION_V7_SQL: &str = "
CREATE TABLE conversations (
    account_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    title TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id)
);

CREATE TABLE messages (
    account_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id, message_id)
);
CREATE INDEX idx_messages_conversation ON messages (account_id, conversation_id, seq);
";

/// v8：任务排序索引列、会话/事件列表索引，并清掉重复索引。
///
/// `tasks.created_at` 是**可空的索引列**，不是第二权威：权威仍是 `tasks.doc` 里的
/// `created_at`。加这一列只为了让 [`TaskRepository::list_tasks`] 把排序与截断下推到
/// SQL——旧实现每次都要把整张表反序列化再在 Rust 里排序，任务一多，列表就是
/// O(全表 JSON) 的开销。
///
/// 为什么允许 NULL：老库里可能已有无法解析的 `doc`（坏 JSON）。回填失败的行留 NULL
/// 表示“未知”，由迁移日志按行数告警；这样的行本身也反序列化不出来，读取时会照旧报
/// `Corrupt`，不会因为迁移被静默丢弃。
///
/// 三个新索引都对应一条真实的读取语句：
/// - `idx_tasks_order` 与 `list_tasks` 的 `ORDER BY (due_at IS NULL), due_at, created_at, id`
///   逐列对应，避免额外的排序临时 B 树；
/// - `idx_conversations_updated` 支撑会话列表的 `ORDER BY updated_at`（倒序扫描同一索引）；
/// - `idx_applied_op` 支撑 `is_applied` 的 `(account_id, op_id)` 等值查询：v3 的主键是
///   `(account_id, stream_id, seq)`，按 `op_id` 查只能全表扫。
///
/// `idx_applied_seq` 与 v3 主键 `(account_id, stream_id, seq)` 完全重复，纯写放大，删掉。
pub(crate) const MIGRATION_V8_SQL: &str = "
ALTER TABLE tasks ADD COLUMN created_at INTEGER;

CREATE INDEX idx_tasks_order ON tasks (account_id, due_at, created_at, id);
CREATE INDEX idx_conversations_updated ON conversations (account_id, updated_at, conversation_id);
CREATE INDEX idx_applied_op ON applied_ops (account_id, op_id);

DROP INDEX IF EXISTS idx_applied_seq;
";

/// v8 的版本号。
///
/// 回填要在 Rust 侧解析 JSON，只能与迁移 SQL 共用同一个事务（由 `migrate` 保证），
/// 因此执行器需要知道“哪一条迁移还有代码侧补步骤”。
pub(crate) const MIGRATION_V8_VERSION: u32 = 8;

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
    Migration {
        version: 4,
        name: "pending_ops_command_metadata",
        sql: MIGRATION_V4_SQL,
    },
    Migration {
        version: 5,
        name: "tasks",
        sql: MIGRATION_V5_SQL,
    },
    Migration {
        version: 6,
        name: "runs",
        sql: MIGRATION_V6_SQL,
    },
    Migration {
        version: 7,
        name: "conversations_and_messages",
        sql: MIGRATION_V7_SQL,
    },
    Migration {
        version: MIGRATION_V8_VERSION,
        name: "task_order_and_lookup_indexes",
        sql: MIGRATION_V8_SQL,
    },
];
