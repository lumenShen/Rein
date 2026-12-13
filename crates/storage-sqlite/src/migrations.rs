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

/// v9：消息结构化。
///
/// 三个新列：
/// - `parts`：消息的 JSON 数组（`rein_domain::message::MessagePart`）。`NULL` 表示
///   "升级前写下的老消息"，读取时按单段 `Text` 合成，不丢内容。
/// - `state`：`streaming`/`final`/`failed`/`stopped`。老行一律 `final`——它们确实是
///   写完的，不能因为升级就把历史消息标成"还在生成"。
/// - `run_id`：这条回复由哪次 Run 生成；用户消息为 `NULL`。
///
/// 不新增 `is_final` 列：它和 `state` 是同一份信息的两种写法，两个来源迟早会打架。
const MIGRATION_V9_SQL: &str = "
ALTER TABLE messages ADD COLUMN parts TEXT;
ALTER TABLE messages ADD COLUMN state TEXT NOT NULL DEFAULT 'final';
ALTER TABLE messages ADD COLUMN run_id TEXT;
ALTER TABLE messages ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
UPDATE messages SET search_text = text;
";

/// v10 的版本号（全文索引）。
pub(crate) const MIGRATION_V10_VERSION: u32 = 10;

/// v10：全文索引。
///
/// 用 external content（`content='messages'`）：索引不复制正文，只存倒排，
/// 正文仍以 `messages.text` 为唯一事实来源。触发器保证"写入即索引"，
/// 否则会出现"消息在、搜不到"。
///
/// 分词器选 `trigram`：中文用默认的 `unicode61` 时，一整串汉字会被当成**一个** token，
/// 「课表」永远搜不到。trigram 的代价是**只匹配 ≥3 个字符**——两字查询由
/// `search_messages` 降级成 LIKE，规则写在那边。
///
/// 索引列是 `search_text`（正文 + `[步骤]` + `[卡片]` + `[附件]`），
/// 由 `rein_domain::message::Message::search_projection` 生成。审批 part 不进索引。
const MIGRATION_V10_SQL: &str = "
CREATE VIRTUAL TABLE messages_fts USING fts5(
    search_text,
    content='messages',
    content_rowid='rowid',
    tokenize='trigram'
);
INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
END;
CREATE TRIGGER messages_fts_au AFTER UPDATE ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
    INSERT INTO messages_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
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
    Migration {
        version: 9,
        name: "message_parts_and_state",
        sql: MIGRATION_V9_SQL,
    },
    Migration {
        version: MIGRATION_V10_VERSION,
        name: "message_full_text_index",
        sql: MIGRATION_V10_SQL,
    },
];

#[cfg(test)]
mod fts_probe {
    /// FTS5 编译探针。
    ///
    /// 全文搜索依赖 SQLite 的 FTS5 模块；`rusqlite` 用 `bundled` 构建，但"编译进去了"与
    /// "这份二进制真的能用"是两件事。迁移 v10 一旦建表失败，整个本地库会卡在升级中途，
    /// 所以先在这里把它钉成一条测试：探针为假时，后续所有搜索相关测试都必须走 LIKE 降级。
    #[test]
    fn fts5_is_available_in_this_build() {
        let conn = rusqlite::Connection::open_in_memory().expect("内存库可以打开");
        let enabled: i64 = conn
            .query_row(
                "SELECT sqlite_compileoption_used('ENABLE_FTS5')",
                [],
                |row| row.get(0),
            )
            .expect("编译选项查询必须成功");
        assert_eq!(
            enabled, 1,
            "这份 SQLite 构建没有 FTS5，搜索必须走 LIKE 降级"
        );
    }

    /// trigram 分词器探针。
    ///
    /// 中文按字分词对短语搜索几乎无用（`unicode61` 会把一整串中文当成一个 token），
    /// `trigram` 才能命中中文短语。它要求 SQLite ≥ 3.34，所以钉一条测试。
    ///
    /// **但它只匹配 ≥ 3 个字符**（trigram 的固有性质）：两字查询（「课表」「日程」）
    /// 必须走 LIKE 降级。这条规则写在 `search_messages` 里，由那里的单测覆盖。
    #[test]
    fn trigram_tokenizer_is_available_and_matches_three_chars_or_more() {
        let conn = rusqlite::Connection::open_in_memory().expect("内存库可以打开");
        conn.execute_batch(
            "CREATE VIRTUAL TABLE probe USING fts5(body, tokenize='trigram');
             INSERT INTO probe(body) VALUES ('今天下午的课表安排');
             SELECT 1;",
        )
        .expect("trigram 分词器必须可用");

        let long: i64 = conn
            .query_row(
                "SELECT count(*) FROM probe WHERE probe MATCH ?1",
                ["下午的课"],
                |row| row.get(0),
            )
            .expect("三字以上应走 MATCH");
        assert_eq!(long, 1, "trigram 必须能命中三字以上的中文短语");

        // 两字：trigram 匹配不到。这不是 bug，而是"两字查询必须换 LIKE"的证据。
        let short: i64 = conn
            .query_row(
                "SELECT count(*) FROM probe WHERE probe MATCH ?1",
                ["课表"],
                |row| row.get(0),
            )
            .expect("两字查询本身不报错");
        assert_eq!(
            short, 0,
            "trigram 对两字查询无能为力，搜索层必须降级到 LIKE"
        );
    }
}
