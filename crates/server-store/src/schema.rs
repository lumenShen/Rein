//! schema 定义、迁移表与全部 SQL 语句。
//!
//! 迁移只向前：`PRAGMA user_version` 记录已执行版本，每条迁移与版本号更新在**同一个事务**
//! 内完成，重复调用 [`crate::ServerStore::migrate`] 幂等。
//!
//! ## 表结构与“最小表”草图的差异（必须显式记录）
//!
//! 1. `events` 多了 `v` / `channel` / `op_id` / `causation_id` 四列。
//!    [`rein_protocol::EventEnvelope`] 是权威事件类型，这几列是它的一部分：落库时丢掉，
//!    补发出去的事件就与原事件不等（客户端会看到 `op_id` 丢失、`channel` 被猜成
//!    `stream_id`），ACK 与补发对同一条事件给出两个不同的形状。事件表是唯一真相，
//!    所以必须无损。
//! 2. `events.event_id` 保留草图要求的列。v2 的 `EventEnvelope` **没有**独立事件 ID，
//!    这里填入由 `(account_id, stream_id, seq)` 派生的稳定标识：服务端序号本身就是事件
//!    在流内的唯一身份，派生值可复现、可用于日志检索，也不需要为本 crate 引入 uuid 依赖。
//!    将来协议若真的加上 `event_id`，只需在写入处改填真实值（列已就位）。
//! 3. `idempotency` 的主键是 `(account_id, device_id, op_id)` 而不是草图的
//!    `(account_id, op_id)`。[`rein_server_core::ports::IdempotencyStore`] 的唯一键定义
//!    就是三元组，`lookup` 也按 `device_id` 查询；把 `device_id` 从主键里删掉会让两个
//!    设备的同号 `op_id` 互相顶掉：后者的 `lookup` 命中前者、拿到别人的 ACK，正是幂等表
//!    要防的串号。同时补齐重建 [`StoredOp`] 所需的列（`device_id` / `server_ts` /
//!    `revision` / `kind` / `command_payload` / `event_json`），否则
//!    “重复提交返回首次 ACK”这条语义无法实现（规范 4.4 要求 ACK 里带首次权威事件）。
//!
//! ## 为什么 `streams` 与 `events` 分开
//!
//! `streams.last_seq` 是定序器的热点行，`events` 是追加型的大表。定序只需要一行读改写，
//! 不必扫事件表；`ReplayWindow::high_water` 也因此是一次主键查询而不是 `MAX(seq)`。

/// 一条 schema 迁移。
///
/// 与 `rein-storage` 的同名类型形状一致，但本 crate 在分层上不能依赖 `rein-storage`
/// （那是客户端存储接口），因此本地定义一份最小结构。语义必须保持一致：
/// `version` 从 1 连续递增，`sql` 在一个事务内整段执行。
#[derive(Debug, Clone, Copy)]
pub struct Migration {
    /// 从 1 开始的连续版本号，同时写入数据库的 `user_version`。
    pub version: u32,
    /// 可读名称，用于故障定位。
    pub name: &'static str,
    /// 在事务内执行的 SQL 脚本。
    pub sql: &'static str,
    /// SQL 之后、**同一事务内**还要执行的数据回填。
    ///
    /// 回填需要用领域类型解码 JSON 载荷，SQL 表达不了；但“建表”与“填数据”必须同事务，
    /// 否则崩溃会留下「表建了、数据没回填、`user_version` 前进了」这种没人能发现的半成品
    /// （读路径会看到空投影，虽然能回退，但白丢一次本来可以原子完成的升级）。
    pub backfill: MigrationBackfill,
}

/// 迁移的数据回填种类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MigrationBackfill {
    /// 纯 schema 变更，不需要回填。
    #[default]
    None,
    /// 从 `events` 回填 v3 的两张投影表。
    Projections,
}

/// v1：服务端持久化的完整初始 schema。
///
/// 六张表对应六个端口：`streams`（定序）、`idempotency`（幂等）、`events`（权威事件）、
/// `outbox`（扇出缓冲）、`revisions`（乐观并发）、`conversations`（会话归属）。
///
/// 特意不加外键：`events` 与 `outbox` 的清理、`streams` 的重建将来可能分开进行，
/// 外键只会把“先删哪张表”的耦合带进来；一致性由本 crate 的写入路径（同事务）保证。
const MIGRATION_V1_SQL: &str = "
CREATE TABLE streams (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    last_seq INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, stream_id)
);

CREATE TABLE events (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    actor_device TEXT NOT NULL,
    server_ts INTEGER NOT NULL,
    correlation_id TEXT,
    payload TEXT NOT NULL,
    v INTEGER NOT NULL,
    channel TEXT NOT NULL,
    op_id TEXT,
    causation_id TEXT,
    PRIMARY KEY (account_id, stream_id, seq)
);

CREATE INDEX idx_events_kind ON events (account_id, stream_id, kind);

CREATE TABLE idempotency (
    account_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    device_id TEXT NOT NULL,
    server_ts INTEGER NOT NULL,
    revision INTEGER,
    kind TEXT NOT NULL,
    command_payload TEXT NOT NULL,
    event_json TEXT NOT NULL,
    PRIMARY KEY (account_id, device_id, op_id)
);

CREATE TABLE revisions (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, stream_id)
);

CREATE TABLE conversations (
    conversation_id TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX idx_conversations_account ON conversations (account_id);

CREATE TABLE outbox (
    account_id TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    event_id TEXT NOT NULL,
    enqueued_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, stream_id, seq)
);
";

/// v2：会话列表索引（`GET /v1/conversations` 的数据源）。
///
/// # 为什么需要一张独立表，而不是从 `events` 反推
///
/// 服务端**没有**“列出所有流”的接口：`events` / `streams` 只按 `(account_id, stream_id)`
/// 建索引，`SELECT DISTINCT stream_id WHERE account_id = ?` 是一次全表扫描——会话越多越慢，
/// 而且 `streams` 里还有 `agenda:` / `timer:` / `run:` 等大量非会话流，反推之后还得再过滤。
/// 更根本的问题是：**空会话**（刚建、还没发消息）在事件表里根本不存在，反推永远看不到它。
/// 会话侧栏必须能显示“刚建好但还没说话”的会话，因此需要一条会话自己的记录。
///
/// # 为什么新表叫 `conversation_index` 而不是 `conversations`
///
/// v1 的 `conversations` 已经存在，它是**归属表**（`conversation_id` 单列主键 →
/// `account_id`），是写路径的授权依据（见 [`crate::ServerStore::register_conversation`]）。
/// 那张表的主键是“会话全局唯一”，本表的主键是“(账号, 会话)”，两者的不变式不同，不能
/// 合并：把归属表改成复合主键会允许同一个 `conv_<uuid>` 被两个账号各存一行，归属查询
/// 就不再是确定答案。索引表是**派生视图**（可从会话流重建），归属表是**权威事实**，
/// 分开两张表才能各自表达自己的约束。
///
/// # 为什么索引里要有 `title`
///
/// 标题是用户可见的会话元数据，只存在于请求里，不来自 `conv:` 流的事件。服务端不存它，
/// 侧栏就只能显示 ID。`title` 可为 `NULL`（未命名会话），更新时 `COALESCE` 保留旧值。
const MIGRATION_V2_SQL: &str = "
CREATE TABLE conversation_index (
    account_id      TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    title           TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (account_id, conversation_id)
);

CREATE INDEX idx_conversation_index_updated
    ON conversation_index (account_id, updated_at DESC, conversation_id);
";

/// v3：日程 / 番茄钟投影表。
///
/// # 为什么要有投影表
///
/// 日程写端点要按「该条目当前 revision + 1」写事件，读端点要给出「当前有哪些条目」；
/// 这两件事此前都靠把 `agenda:<acc>` / `timer:main` 整条流从 0 重放一遍。事件多了之后
/// 每次写、每次轮询都是 O(事件数)：1000 条历史意味着每次请求都要分页读 1000 条并逐条
/// 解码 JSON。投影表把「当前状态」直接落库，读路径退化成一次按主键/索引的查询。
///
/// # 为什么是两张表而不是一张
///
/// 两者的键与基数完全不同：日程是「一个账号 N 个条目」，番茄钟是「一个账号一份文档」。
/// 合成一张表要么给番茄钟造一个假条目 ID，要么让日程查询每次都过滤 `kind` 列——
/// 前者的键是编出来的，后者会让主键失去意义。
///
/// # 为什么 `seq` 与 `revision` 都存
///
/// - `seq` 是「最后一次写入它的流序号」，读路径用它判断投影是否追平了流高水位
///   （`MAX(seq) == streams.last_seq`）；写路径用它做乱序写入的单调保护；
/// - `revision` 是领域对象自己的版本，写路径直接用它算「下一个 revision」。
///   两者不是一回事：一条 upsert 可以带任意 revision（客户端历史、插件直写），
///   但它的流序号一定大于它之前的所有事件。
///
/// # 没有外键
///
/// 与 v1 同一立场：投影是派生视图，`events` 的清理与投影的重建将来会分开进行，
/// 外键只会把「先删哪张表」的耦合带进来。
const MIGRATION_V3_SQL: &str = "
CREATE TABLE agenda_projection (
    account_id   TEXT NOT NULL,
    item_id      TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    revision     INTEGER NOT NULL,
    seq          INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (account_id, item_id)
);

CREATE INDEX idx_agenda_projection_seq ON agenda_projection (account_id, seq);

CREATE TABLE timer_projection (
    account_id   TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    revision     INTEGER NOT NULL,
    seq          INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (account_id)
);
";

/// v4：**投影水位表**。
///
/// 为什么需要它：v3 的 `agenda_projection` 用 `MAX(seq)` 当高水位，而删除事件会把
/// 那一行整个删掉——行没了，`MAX(seq)` 就退回到剩余行的最大值，永远追不上
/// `streams.last_seq`。结果是一次删除之后读路径**永久**回退到折叠（正确但 O(n)）。
///
/// `projection_state` 记「这个账号已经应用到哪个流序号」，删除也推进它，
/// 于是「投影是否追平」的判定不再依赖「表里还有没有行」。
///
/// 回填从 `events` 直接算，**不能**用 `agenda_projection` 的 `MAX(seq)`：
/// 被删除的那些事件已经不在投影表里，而它们的序号正是这次要补的。
const MIGRATION_V4_SQL: &str = "
CREATE TABLE IF NOT EXISTS projection_state (
    account_id TEXT PRIMARY KEY,
    agenda_seq INTEGER NOT NULL DEFAULT 0,
    -- 被跳过的坏载荷数。投影路径**不折叠**，所以它拿不到折叠时的计数；
    -- 这个列让「这份快照少了东西」在走投影时依然可见，而不是静默归零。
    agenda_corrupt INTEGER NOT NULL DEFAULT 0
);

INSERT INTO projection_state (account_id, agenda_seq)
SELECT account_id, MAX(seq) FROM events
WHERE kind IN ('agenda.item_upserted', 'agenda.item_deleted')
GROUP BY account_id
ON CONFLICT (account_id) DO UPDATE SET agenda_seq = MAX(agenda_seq, excluded.agenda_seq);
";

/// 全部迁移，版本号必须从 1 连续递增。
///
/// 注意：版本号由 `validate_migrations` 从 1 连续校验，**不能**直接跳到某个“看起来
/// 与客户端 storage 对齐”的号；这里的 v2 是服务端存储自己的第二条迁移。
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "server_command_log",
        sql: MIGRATION_V1_SQL,
        backfill: MigrationBackfill::None,
    },
    Migration {
        version: 2,
        name: "conversation_list_index",
        sql: MIGRATION_V2_SQL,
        backfill: MigrationBackfill::None,
    },
    Migration {
        version: 3,
        name: "agenda_timer_projections",
        sql: MIGRATION_V3_SQL,
        // 已有库里的历史事件必须一次性折进投影，否则升级后第一次读会回退折叠，
        // 而那次折叠的意义只是「把 v2 的历史补上」——迁移正是唯一该做这件事的时刻。
        backfill: MigrationBackfill::Projections,
    },
    Migration {
        version: 4,
        name: "projection_watermark",
        sql: MIGRATION_V4_SQL,
        // 回填写在 SQL 里（从 `events` 聚合），因为需要的正是那些**已经不在投影表里**
        // 的事件序号——这正是本项目要修的缺陷。
        backfill: MigrationBackfill::None,
    },
];

pub(crate) const SELECT_LAST_SEQ: &str =
    "SELECT last_seq FROM streams WHERE account_id = ?1 AND stream_id = ?2";

pub(crate) const UPSERT_LAST_SEQ: &str = "
INSERT INTO streams (account_id, stream_id, last_seq, created_at)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (account_id, stream_id) DO UPDATE SET last_seq = excluded.last_seq
";

pub(crate) const SELECT_EVENT_EXISTS: &str =
    "SELECT seq FROM events WHERE account_id = ?1 AND stream_id = ?2 AND seq = ?3";

pub(crate) const SELECT_EVENT_BY_KEY: &str = "
SELECT account_id, stream_id, seq, event_id, kind, actor_device, server_ts,
       correlation_id, payload, v, channel, op_id, causation_id
FROM events WHERE account_id = ?1 AND stream_id = ?2 AND seq = ?3
";

/// 读一段连续序号区间（补发用）。`seq > ?3 AND seq <= ?4` 让分页边界由调用方给出。
///
/// 列顺序必须与 [`SELECT_EVENT_BY_KEY`] 完全一致（两处都是手写展开的同一份列表：
/// `concat!` 只接受字面量，不能把公共列名抽成常量后拼接）。
pub(crate) const SELECT_EVENT_RANGE: &str = "
SELECT account_id, stream_id, seq, event_id, kind, actor_device, server_ts,
       correlation_id, payload, v, channel, op_id, causation_id
FROM events WHERE account_id = ?1 AND stream_id = ?2 AND seq > ?3 AND seq <= ?4
ORDER BY seq ASC
";

pub(crate) const SELECT_EVENT_SEQS: &str =
    "SELECT seq FROM events WHERE account_id = ?1 AND stream_id = ?2 ORDER BY seq ASC";

pub(crate) const INSERT_EVENT: &str = "
INSERT INTO events (
    account_id, stream_id, seq, event_id, kind, actor_device, server_ts,
    correlation_id, payload, v, channel, op_id, causation_id
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
";

pub(crate) const COUNT_EVENTS: &str =
    "SELECT COUNT(*) FROM events WHERE account_id = ?1 AND stream_id = ?2";

pub(crate) const SELECT_REQUEST_HASH: &str = "
SELECT request_hash FROM idempotency
WHERE account_id = ?1 AND device_id = ?2 AND op_id = ?3
";

pub(crate) const SELECT_STORED_OP: &str = "
SELECT account_id, device_id, op_id, request_hash, stream_id, seq, server_ts,
       revision, kind, command_payload, event_json
FROM idempotency
WHERE account_id = ?1 AND device_id = ?2 AND op_id = ?3
";

pub(crate) const INSERT_STORED_OP: &str = "
INSERT INTO idempotency (
    account_id, op_id, request_hash, stream_id, seq, created_at,
    device_id, server_ts, revision, kind, command_payload, event_json
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
";

pub(crate) const SELECT_REVISION: &str =
    "SELECT revision FROM revisions WHERE account_id = ?1 AND stream_id = ?2";

/// 事件追加时推进 revision（与内存实现一致：事件与 revision 同事务前进）。
///
/// 为什么把 +1 放在 `append` 里而不是让调用方 `set_revision`：`CommandService` 先读
/// revision、再追加事件、最后才写幂等记录，中间没有可用的 `UnitOfWork`。把 revision 与
/// 事件放在同一个事务里，至少保证“有事件就一定有对应的 revision”，不会出现快照与 cursor
/// 撕裂（规范 4.4）。
pub(crate) const BUMP_REVISION: &str = "
INSERT INTO revisions (account_id, stream_id, revision, updated_at)
VALUES (?1, ?2, 1, ?3)
ON CONFLICT (account_id, stream_id) DO UPDATE SET
    revision = revisions.revision + 1,
    updated_at = excluded.updated_at
";

/// 显式设定 revision：只用于装配/迁移/测试，写入前由调用方校验单调不减。
pub(crate) const UPSERT_REVISION: &str = "
INSERT INTO revisions (account_id, stream_id, revision, updated_at)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (account_id, stream_id) DO UPDATE SET
    revision = excluded.revision,
    updated_at = excluded.updated_at
";

pub(crate) const SELECT_CONVERSATION_OWNER: &str =
    "SELECT account_id FROM conversations WHERE conversation_id = ?1";

pub(crate) const INSERT_CONVERSATION: &str =
    "INSERT INTO conversations (conversation_id, account_id, created_at) VALUES (?1, ?2, ?3)";

pub(crate) const COUNT_CONVERSATIONS: &str = "SELECT COUNT(*) FROM conversations";

/// outbox 入队：重复入队按幂等处理。
///
/// `outbox` 是扇出缓冲而不是账本：同一条事件被重复入队（重试、崩溃后重放）不应该让
/// 写命令失败——投递语义本来就是至少一次，发布器按 `(account, stream, seq)` 去重即可。
pub(crate) const INSERT_OUTBOX: &str = "
INSERT INTO outbox (account_id, stream_id, seq, event_id, enqueued_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (account_id, stream_id, seq) DO NOTHING
";

pub(crate) const SELECT_OUTBOX_KEYS: &str = "
SELECT account_id, stream_id, seq FROM outbox
ORDER BY enqueued_at ASC, account_id ASC, stream_id ASC, seq ASC
LIMIT ?1
";

pub(crate) const DELETE_OUTBOX_ROW: &str =
    "DELETE FROM outbox WHERE account_id = ?1 AND stream_id = ?2 AND seq = ?3";

pub(crate) const COUNT_OUTBOX: &str = "SELECT COUNT(*) FROM outbox";

/// 该账号当前最大的 `updated_at`（`NULL` 表示还没有任何会话）。
///
/// 会话索引的 `updated_at` 是**服务端写入顺序时间**，不是纯粹的墙钟：每次写入都取
/// `max(调用方给的时刻, 本账号当前最大值 + 1)`。没有这一步时，同一毫秒内“建会话 + 发消息”
/// 会让两个会话并列，`ORDER BY updated_at DESC` 只能退化成按会话 ID 排序——用户看到
/// “刚发过消息的会话没有排到最前”，而这是本端点唯一要保证的事情。
/// 这一下 `+1` 只会在同一毫秒内连续写入或时钟回拨时生效，正常情况下 `at` 就是当前时刻。
pub(crate) const SELECT_CONVERSATION_MAX_UPDATED: &str =
    "SELECT MAX(updated_at) FROM conversation_index WHERE account_id = ?1";

/// 建会话/改名：插入或更新索引行。
///
/// - `title` 为 `NULL` 时**不覆盖**已有标题（`COALESCE(excluded.title, 旧值)`）：重复
///   `POST /v1/conversations` 或装配重放不该把用户命名的标题清掉；
/// - `created_at` 只在插入时生效，冲突时保持首行——会话的“创建时间”不能被后来的写入改写；
/// - `updated_at` 由调用方传入**已经算好的**写入顺序时间（见
///   [`SELECT_CONVERSATION_MAX_UPDATED`]）；`MAX(excluded.updated_at, 旧值 + 1)` 是最后
///   一道保险：即使调用方直接执行这条 SQL，同一会话也绝不会回退。
pub(crate) const UPSERT_CONVERSATION_INDEX: &str = "
INSERT INTO conversation_index (account_id, conversation_id, title, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (account_id, conversation_id) DO UPDATE SET
    title = COALESCE(excluded.title, conversation_index.title),
    updated_at = MAX(excluded.updated_at, conversation_index.updated_at + 1)
";

/// 发消息：只推进 `updated_at`，**绝不**碰标题，也不覆盖 `created_at`。
///
/// 为什么发消息与建会话要分成两条语句：消息路径只带来“有活动”这一个事实，它没有标题，
/// 也不该有权改标题。用一条“更新一切”的语句会让一次重试把标题写成 `NULL`。
///
/// 为什么没有索引行时也要插入：索引表是 v2 才有的派生视图，v1 时代已经登记过的会话
/// （或经由 WS 直接写的会话）没有行。发消息时插入一行（`title = NULL`）让它们自然进入
/// 列表，而不是永远看不见——这比“只更新已存在的行”更接近“列表反映真实活动”。
pub(crate) const TOUCH_CONVERSATION_INDEX: &str = "
INSERT INTO conversation_index (account_id, conversation_id, title, created_at, updated_at)
VALUES (?1, ?2, NULL, ?3, ?3)
ON CONFLICT (account_id, conversation_id) DO UPDATE SET
    updated_at = MAX(excluded.updated_at, conversation_index.updated_at + 1)
";

/// 会话列表：按最近活动倒序；`conversation_id` 升序只用于同一毫秒内的确定性排序
/// （与索引 `idx_conversation_index_updated` 的列顺序一致，避免额外排序）。
pub(crate) const SELECT_CONVERSATIONS: &str = "
SELECT conversation_id, title, created_at, updated_at
FROM conversation_index
WHERE account_id = ?1
ORDER BY updated_at DESC, conversation_id ASC
LIMIT ?2
";

/// 某流最后一条消息事件的原始载荷（预览用）。
///
/// `kind` 作为参数传入而不是写死 `'message.created'`：事件种类常量在 `rein-protocol`，
/// SQL 字面量抄一份就会在协议改名时悄悄失效（查询变成“永远没有预览”）。
/// `(account_id, stream_id, seq)` 是主键，倒序扫描 + `LIMIT 1` 是一次索引查找。
pub(crate) const SELECT_LAST_MESSAGE_PAYLOAD: &str = "
SELECT payload FROM events
WHERE account_id = ?1 AND stream_id = ?2 AND kind = ?3
ORDER BY seq DESC
LIMIT 1
";

/// 该账号的全部投影条目，按写入顺序（`seq`）升序。
///
/// `LIMIT ?2` 传 `-1` 表示不设上限（SQLite 的约定）：读路径要在过滤/分页之前拿到全量
/// 条目，按 `limit` 截断会让快照「看起来完整、实际缺条目」。条目数本来就受日程页规模
/// 约束，全量读与折叠路径的内存占用同级。
pub(crate) const SELECT_AGENDA_PROJECTION: &str = "
SELECT item_id, payload_json, revision, seq, updated_at
FROM agenda_projection
WHERE account_id = ?1
ORDER BY seq ASC, item_id ASC
LIMIT ?2
";

/// 单条日程投影。写路径用它做 **PATCH 合并**：请求里没给的字段保留原值。
///
/// 没有它就只能「整体替换」——那样改标题会清空备注、把来源重置成缺省值，
/// 而且不会报错（2026-12-11 发现）。
pub(crate) const SELECT_AGENDA_ITEM: &str = "
SELECT item_id, payload_json, revision, seq, updated_at
FROM agenda_projection
WHERE account_id = ?1 AND item_id = ?2
";

/// 投影的高水位：最后一次写入任何条目的流序号；表为空时是 `NULL`。
///
/// 读路径把它与 `streams.last_seq` 比较：相等才认为投影完整（见 `crate::projection`）。
pub(crate) const SELECT_AGENDA_PROJECTION_HIGH_WATER: &str =
    "SELECT MAX(seq) FROM agenda_projection WHERE account_id = ?1";

/// 投影水位：该账号已经应用到哪个流序号（删除也推进它）。
pub(crate) const SELECT_PROJECTION_WATERMARK: &str =
    "SELECT agenda_seq, agenda_corrupt FROM projection_state WHERE account_id = ?1";

/// 推进水位，永不回退（`MAX`）。
pub(crate) const UPSERT_PROJECTION_WATERMARK: &str = "
INSERT INTO projection_state (account_id, agenda_seq, agenda_corrupt) VALUES (?1, ?2, ?3)
ON CONFLICT (account_id) DO UPDATE SET
    agenda_seq = MAX(agenda_seq, excluded.agenda_seq),
    agenda_corrupt = MAX(agenda_corrupt, excluded.agenda_corrupt)
";

/// 单个条目当前的 `(revision, seq)`；条目不存在时为 `NULL`。
pub(crate) const SELECT_AGENDA_PROJECTION_ITEM: &str =
    "SELECT revision, seq FROM agenda_projection WHERE account_id = ?1 AND item_id = ?2";

/// 写入/覆盖一条投影（upsert）。
///
/// `WHERE excluded.seq > agenda_projection.seq`：投影对 `seq` 单调。正常写路径的序号
/// 递增，这条件恒真；它防的是「多连接/重放把一条更旧的事件写到更新的事件之后」——
/// 没有这条件时，一条迟到的旧事件会把投影回退成旧状态，而高水位检查看不出来
/// （`seq` 也被改成旧值，反而会触发回退，但那是一次不必要的全量折叠）。
pub(crate) const UPSERT_AGENDA_PROJECTION: &str = "
INSERT INTO agenda_projection (account_id, item_id, payload_json, revision, seq, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT (account_id, item_id) DO UPDATE SET
    payload_json = excluded.payload_json,
    revision = excluded.revision,
    seq = excluded.seq,
    updated_at = excluded.updated_at
WHERE excluded.seq > agenda_projection.seq
";

/// 删除一条投影。`seq < ?3` 同样是为了单调：迟到的删除事件不能删掉之后又写入的条目。
pub(crate) const DELETE_AGENDA_PROJECTION: &str = "
DELETE FROM agenda_projection
WHERE account_id = ?1 AND item_id = ?2 AND seq < ?3
";

/// 该账号的番茄钟投影（单行）。
pub(crate) const SELECT_TIMER_PROJECTION: &str = "
SELECT payload_json, revision, seq, updated_at
FROM timer_projection
WHERE account_id = ?1
";

/// 写入/覆盖番茄钟投影（单行 upsert），`seq` 单调保护同日程。
pub(crate) const UPSERT_TIMER_PROJECTION: &str = "
INSERT INTO timer_projection (account_id, payload_json, revision, seq, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (account_id) DO UPDATE SET
    payload_json = excluded.payload_json,
    revision = excluded.revision,
    seq = excluded.seq,
    updated_at = excluded.updated_at
WHERE excluded.seq > timer_projection.seq
";

/// 清空两张投影表（运维重建用；与回填在同一个事务里）。
pub(crate) const CLEAR_PROJECTIONS: &str =
    "DELETE FROM agenda_projection; DELETE FROM timer_projection;";

/// 回填要扫描的事件：只取会进入投影的三种 kind。
///
/// `ORDER BY seq ASC` 是正确性要求：同一 `item_id` 的多条 upsert 必须按流序覆盖，
/// 删除必须排在它之前的 upsert 之后（否则回填出的状态取决于扫描顺序而不是历史）。
/// 事件种类由调用方以参数传入，不在 SQL 里抄字面量（理由同
/// [`SELECT_LAST_MESSAGE_PAYLOAD`]）。
pub(crate) const SELECT_PROJECTION_EVENTS: &str = "
SELECT account_id, stream_id, seq, kind, payload, server_ts
FROM events
WHERE kind IN (?1, ?2, ?3)
ORDER BY account_id ASC, stream_id ASC, seq ASC
";
