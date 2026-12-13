//! `storage-sqlite` 子模块：sql

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::run_repo::*;
#[allow(unused_imports)]
use crate::timer_repo::*;

/// SQLite 扩展错误码：主键冲突。
pub(crate) const SQLITE_CONSTRAINT_PRIMARYKEY: i32 = 1555;

/// SQLite 扩展错误码：唯一索引冲突。
pub(crate) const SQLITE_CONSTRAINT_UNIQUE: i32 = 2067;

/// 任务投影入队使用的写操作种类。
///
/// 与 `client-core` 的 `KIND_AGENDA_ITEM_UPSERTED`、`rein_protocol::event::AGENDA_ITEM_UPSERTED`
/// 同值：协议目前没有把“命令种类”与“事件种类”拆开。这里显式写字符串常量而不是反向
/// 依赖 `client-core`（存储层在分层上位于应用服务之下，不能反过来依赖它）。协议若将来
/// 拆分命令种类，这里与 `client-core` 必须一起改，否则 ACK 与事件投影会对不上。
pub(crate) const KIND_AGENDA_ITEM_UPSERTED: &str = "agenda.item_upserted";

pub(crate) const UPSERT_AGENDA_SQL: &str = "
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

pub(crate) const SELECT_AGENDA_DOC: &str =
    "SELECT doc FROM agenda_items WHERE account_id = ?1 AND id = ?2";

pub(crate) const SELECT_AGENDA_RANGE: &str = "
SELECT doc FROM agenda_items
WHERE account_id = ?1 AND start_at_utc < ?2 AND end_at_utc > ?3
ORDER BY start_at_utc ASC
";

pub(crate) const DELETE_AGENDA_BY_ID: &str =
    "DELETE FROM agenda_items WHERE account_id = ?1 AND id = ?2";

/// 按投影键删除：任务改期时旧键对应的行只能这样删掉（新键不会命中旧行）。
pub(crate) const DELETE_AGENDA_BY_PROJECTION_KEY: &str =
    "DELETE FROM agenda_items WHERE account_id = ?1 AND projection_key = ?2";

/// 按“来源键”删除：不随改期变化的 `source_plugin + source_entity_id`。
///
/// 只在 `tasks.last_projection_key` 为空时兜底使用：那种行没有旧键可查，但确实属于
/// 这条任务的投影来源，留在库里就是孤儿。
pub(crate) const DELETE_AGENDA_BY_OWNER: &str = "
DELETE FROM agenda_items
WHERE account_id = ?1 AND source_plugin = ?2 AND source_entity_id = ?3
";

pub(crate) const SELECT_TASK_DOC: &str = "SELECT doc FROM tasks WHERE account_id = ?1 AND id = ?2";

/// 任务列表：排序与截断都在 SQL 里完成。
///
/// `ORDER BY` 与历史实现（Rust 端 `(due_at.is_none(), due_at, created_at, id)` 比较器）
/// **逐列一致**：`(due_at IS NULL)` 把无截止时间的排最后，其余按 `due_at`、`created_at`
/// 升序，最后用唯一列 `id` 兜底成全序。顺序是用户可见语义，迁移到 SQL 不得改变它。
pub(crate) const SELECT_TASKS: &str = "
SELECT doc FROM tasks
WHERE account_id = ?1
ORDER BY (due_at IS NULL), due_at, created_at, id
LIMIT ?2
";

/// 读取上次写入的投影键。任务改期会换键，只能靠这列找回需要删除的旧行。
pub(crate) const SELECT_TASK_PROJECTION_KEY: &str =
    "SELECT last_projection_key FROM tasks WHERE account_id = ?1 AND id = ?2";

pub(crate) const DELETE_TASK_SQL: &str = "DELETE FROM tasks WHERE account_id = ?1 AND id = ?2";

/// 普通任务覆盖写：**不更新** `last_projection_key`。
///
/// 这条路径不写投影，若在这里把投影键清空，下一次带投影的写入就找不到该删的旧行，
/// 改期后的旧投影会永久留在时间轴上。
///
/// `created_at` 必须跟着文档一起写：它是 `list_tasks` 的排序键，只在 v8 回填时写一次
/// 会让“迁移之后新建的任务”全部排在最前（NULL/旧值），顺序与文档不一致。
pub(crate) const UPSERT_TASK_SQL: &str = "
INSERT INTO tasks (account_id, id, status, due_at, revision, created_at, updated_at, doc)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
ON CONFLICT (account_id, id) DO UPDATE SET
    status = excluded.status,
    due_at = excluded.due_at,
    revision = excluded.revision,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at,
    doc = excluded.doc
";

/// 带投影记账的任务覆盖写：`last_projection_key` 由调用方显式给出（可为 NULL）。
///
/// `NULL` 表示“这条任务当前没有投影”，是取消/无截止时间时清空记账的唯一入口；
/// 若与普通覆盖写共用一条 SQL，两个方向的语义会互相覆盖。
pub(crate) const UPSERT_TASK_WITH_PROJECTION_SQL: &str = "
INSERT INTO tasks (account_id, id, status, due_at, revision, last_projection_key, created_at, updated_at, doc)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
ON CONFLICT (account_id, id) DO UPDATE SET
    status = excluded.status,
    due_at = excluded.due_at,
    revision = excluded.revision,
    last_projection_key = excluded.last_projection_key,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at,
    doc = excluded.doc
";

/// v8 回填：只挑还没填过的行。
///
/// 迁移正常只会执行一次，但“只在 `NULL` 行上写”让回填本身也是幂等的：手工重跑、
/// 或将来把 v8 合并进基线迁移时，不会把已经正确的排序键再写一遍。
pub(crate) const SELECT_TASKS_PENDING_BACKFILL: &str =
    "SELECT account_id, id, doc FROM tasks WHERE created_at IS NULL";

pub(crate) const UPDATE_TASK_CREATED_AT: &str =
    "UPDATE tasks SET created_at = ?1 WHERE account_id = ?2 AND id = ?3";

/// 番茄钟文档的 revision 与快照一起读：`revision` 列是快照版本的冗余副本，用于
/// 乐观写入的“只进不退”判定，避免为了比较版本而反序列化整份 JSON。
pub(crate) const SELECT_TIMER_DOC: &str =
    "SELECT revision, doc FROM timer_docs WHERE account_id = ?1 AND doc_id = ?2";

pub(crate) const SELECT_TIMER_REVISION: &str =
    "SELECT revision FROM timer_docs WHERE account_id = ?1 AND doc_id = ?2";

/// 番茄钟文档覆盖写。
///
/// 这里**不带** `WHERE excluded.revision >= timer_docs.revision` 条件：是否允许覆盖由
/// 调用方（[`upsert_timer_doc_row`]）显式判断，因为两种写路径的策略不同——
/// 乐观写入禁止 revision 回退，权威事件必须无条件覆盖（服务端状态重建时本地跟随）。
pub(crate) const UPSERT_TIMER_DOC: &str = "
INSERT INTO timer_docs (account_id, doc_id, revision, doc)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (account_id, doc_id) DO UPDATE SET
    revision = excluded.revision,
    doc = excluded.doc
";

pub(crate) const DELETE_TIMER_DOC: &str =
    "DELETE FROM timer_docs WHERE account_id = ?1 AND doc_id = ?2";

/// Run 投影读取：状态与累积文本一起取出，`last_seq` 是投影水位。
pub(crate) const SELECT_RUN: &str = "
SELECT run_id, conversation_id, status, text, last_seq, updated_at
FROM runs
WHERE account_id = ?1 AND run_id = ?2
";

/// 会话内的 Run 列表：按 `updated_at` 升序，让调用方按“先来后到”追加渲染。
pub(crate) const SELECT_RUNS_BY_CONVERSATION: &str = "
SELECT run_id, conversation_id, status, text, last_seq, updated_at
FROM runs
WHERE account_id = ?1 AND conversation_id = ?2
ORDER BY updated_at ASC, run_id ASC
";

/// Run 投影覆盖写。
///
/// 只用于“明确知道完整目标行”的两种情形：`RunRepository::upsert_run`（快照回填/修复）
/// 与“本端第一次见到这个 Run”（此时没有旧行可追加）。`run.delta` 的追加、`run.snapshot`
/// 的替换、终态文本的封存都各有专用 UPDATE 语句（见下），不经过这里——把“怎么合并”
/// 留在调用方，SQL 只负责落库，避免同一张表上出现两套互相矛盾的合并规则。
pub(crate) const UPSERT_RUN: &str = "
INSERT INTO runs (account_id, run_id, conversation_id, status, text, last_seq, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
ON CONFLICT (account_id, run_id) DO UPDATE SET
    conversation_id = excluded.conversation_id,
    status = excluded.status,
    text = excluded.text,
    last_seq = excluded.last_seq,
    updated_at = excluded.updated_at
";

/// 只取状态：判断“这一行在不在、是不是终态”，不需要把整段文本读进内存。
pub(crate) const SELECT_RUN_STATUS: &str =
    "SELECT status FROM runs WHERE account_id = ?1 AND run_id = ?2";

/// `run.delta`：在 SQL 里把增量拼到已有文本后面。
///
/// 为什么不用“读全文 → `push_str` → 整行写回”：一条长回答有成千上万条 delta，
/// 每次都要把已累积的 L 字节读出来、在 Rust 里拼好、再整行写回去，总量是 O(L²)；
/// 而列表页与 B 端补发读的正是这同一列。`text = text || ?3` 让拼接发生在存储引擎里，
/// 每次只传新增的那一小段，单条 delta 的成本与“回答已经多长”无关。
pub(crate) const APPEND_RUN_TEXT: &str = "
UPDATE runs SET
    conversation_id = ?2,
    text = text || ?3,
    status = ?4,
    last_seq = ?5,
    updated_at = ?6
WHERE account_id = ?1 AND run_id = ?7
";

/// `run.snapshot` / 终态携带全文：整段替换（快照是完整文本，不是增量）。
pub(crate) const REPLACE_RUN_TEXT: &str = "
UPDATE runs SET
    conversation_id = ?2,
    text = ?3,
    status = ?4,
    last_seq = ?5,
    updated_at = ?6
WHERE account_id = ?1 AND run_id = ?7
";

/// 只推进状态与水位，**不动 `text`**。
///
/// 两种用途：`run.started`（只表达“Worker 开始生成”，不改文本）与终态事件携带空文本
/// （服务端没给全文时保留已生成的部分，见 `apply_run_event` 的规则 3）。
pub(crate) const TOUCH_RUN: &str = "
UPDATE runs SET
    conversation_id = ?2,
    status = ?3,
    last_seq = ?4,
    updated_at = ?5
WHERE account_id = ?1 AND run_id = ?6
";

/// 会话读取：一次取出列表项需要的全部列。
pub(crate) const SELECT_CONVERSATION: &str = "
SELECT conversation_id, title, created_at, updated_at
FROM conversations
WHERE account_id = ?1 AND conversation_id = ?2
";

/// 会话列表：按 `updated_at` 倒序取最近 `limit` 条，再在调用方翻回升序。
///
/// 为什么倒序扫描：索引 `idx_conversations_updated (account_id, updated_at, conversation_id)`
/// 对两个方向都可用（SQLite 能反向遍历 B 树），而“最近更新的 `limit` 条”才是会话列表
/// 真正需要的子集。若按升序直接 `LIMIT`，会话数超过上限后**最新的一批会消失**。
/// 对外顺序仍由调用方翻回 `updated_at` 升序，与历史契约一致。
pub(crate) const SELECT_CONVERSATIONS: &str = "
SELECT conversation_id, title, created_at, updated_at
FROM conversations
WHERE account_id = ?1
ORDER BY updated_at DESC, conversation_id DESC
LIMIT ?2
";

/// 会话整行覆盖写（快照回填路径）。
///
/// `created_at` 也一起覆盖：这条路径的调用方给出的是完整快照，不是增量。事件投影不走
/// 这条 SQL（见 [`UPSERT_CONVERSATION_TOUCH`]），否则每条消息都会把 `created_at`
/// 推到最新消息上。
pub(crate) const UPSERT_CONVERSATION: &str = "
INSERT INTO conversations (account_id, conversation_id, title, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (account_id, conversation_id) DO UPDATE SET
    title = excluded.title,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at
";

/// `message.created` 专用的会话 upsert：**不覆盖**已有标题与 `created_at`。
///
/// 消息事件不携带标题。若沿用整行覆盖的 SQL，每来一条消息都会把用户改过的标题清成
/// `NULL`，并把“会话创建时间”推到最新一条消息上。`updated_at` 用 `max()` 保持单调：
/// 事件乱序补发（cursor 被快照回退后重放）时，会话不能因此在列表里往前跳。
pub(crate) const UPSERT_CONVERSATION_TOUCH: &str = "
INSERT INTO conversations (account_id, conversation_id, title, created_at, updated_at)
VALUES (?1, ?2, NULL, ?3, ?3)
ON CONFLICT (account_id, conversation_id) DO UPDATE SET
    updated_at = max(conversations.updated_at, excluded.updated_at)
";

pub(crate) const SELECT_MESSAGE: &str = "
SELECT message_id, conversation_id, role, text, created_at, seq
FROM messages
WHERE account_id = ?1 AND conversation_id = ?2 AND message_id = ?3
";


/// 读取消息的结构化内容。`parts` 为 `NULL` 表示 v9 之前写入的老消息，由调用方用 `text` 合成。
pub(crate) const SELECT_MESSAGE_CONTENT: &str = "
SELECT parts, state, run_id, text
FROM messages
WHERE account_id = ?1 AND conversation_id = ?2 AND message_id = ?3
";

/// 写入结构化内容与检索投影（`search_text` 是 FTS 的 external content 列）。
///
/// 只 `UPDATE` 不 `INSERT`：`message.committed` 必须发生在 `message.created` 之后，
/// 没有对应行说明顺序错了——凭空插一行会造出没有 `seq` 的消息，破坏分页。
pub(crate) const UPDATE_MESSAGE_CONTENT: &str = "
UPDATE messages
SET parts = ?4, state = ?5, run_id = ?6, search_text = ?7
WHERE account_id = ?1 AND conversation_id = ?2 AND message_id = ?3
";
/// 分页读取：`seq > ?3` 升序，`LIMIT ?4` 由调用方先做宽松截断。
pub(crate) const SELECT_MESSAGES_AFTER: &str = "
SELECT message_id, conversation_id, role, text, created_at, seq
FROM messages
WHERE account_id = ?1 AND conversation_id = ?2 AND seq > ?3
ORDER BY seq ASC
LIMIT ?4
";

/// 本地未确认消息（`seq = 0`）：等值条件直接命中 `idx_messages_conversation`。
///
/// 排序用 `created_at, message_id`：乐观写入时 `created_at` 就是发送时刻，`message_id`
/// 是 UUIDv7（同样随时间递增），因此结果顺序与用户实际发送顺序一致。
pub(crate) const SELECT_UNCONFIRMED_MESSAGES: &str = "
SELECT message_id, conversation_id, role, text, created_at, seq
FROM messages
WHERE account_id = ?1 AND conversation_id = ?2 AND seq = 0
ORDER BY created_at ASC, message_id ASC
LIMIT ?3
";

/// 账号级未确认消息计数（`seq = 0`）。
///
/// 为什么需要单独一条计数：未确认消息**不创建会话行**，所以「列出会话再逐个查」
/// 会得到 0——而这恰恰是诊断「消息为什么没发出去」时最需要看到的数字。
pub(crate) const SELECT_UNCONFIRMED_COUNT: &str = "
SELECT COUNT(*) FROM messages
WHERE account_id = ?1 AND seq = 0
";

/// 消息覆盖写。
///
/// 主键是 `(account_id, conversation_id, message_id)`，冲突时整行覆盖：事件重放
/// （cursor 回退、补发重叠）必须幂等，把重复当错误会让同步卡在一条早已写入的消息上。
pub(crate) const UPSERT_MESSAGE: &str = "
INSERT INTO messages (account_id, conversation_id, message_id, role, text, created_at, seq)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
ON CONFLICT (account_id, conversation_id, message_id) DO UPDATE SET
    role = excluded.role,
    text = excluded.text,
    created_at = excluded.created_at,
    seq = excluded.seq
";

pub(crate) const SELECT_CURSOR: &str =
    "SELECT last_seq FROM stream_cursors WHERE account_id = ?1 AND stream_id = ?2";

pub(crate) const UPSERT_CURSOR: &str = "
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
pub(crate) const INSERT_APPLIED_EVENT: &str = "
INSERT OR IGNORE INTO applied_ops (account_id, stream_id, seq, actor_device_id, op_id, applied_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
";

pub(crate) const SELECT_PENDING_OPS: &str = "
SELECT account_id, op_id, stream_id, kind, expected_revision, correlation_id,
       payload, state, created_at, retry_count, last_error
FROM pending_ops
WHERE account_id = ?1 AND state IN ('pending', 'sending')
ORDER BY created_at ASC, op_id ASC
";

pub(crate) const SELECT_PENDING_OP: &str = "
SELECT account_id, op_id, stream_id, kind, expected_revision, correlation_id,
       payload, state, created_at, retry_count, last_error
FROM pending_ops
WHERE account_id = ?1 AND op_id = ?2
";

pub(crate) const INSERT_PENDING_SQL: &str = "
INSERT INTO pending_ops (
    account_id, op_id, stream_id, kind, expected_revision, correlation_id,
    payload, state, created_at, retry_count, last_error
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
";

/// 幂等入队：同一 `op_id` 重复入队保留首次入队的内容与状态，避免重试时改写请求体
/// （同一 `op_id` 对应不同 payload 会被服务端按协议错误拒绝）。
pub(crate) const INSERT_PENDING_IGNORE_SQL: &str = "
INSERT INTO pending_ops (
    account_id, op_id, stream_id, kind, expected_revision, correlation_id,
    payload, state, created_at, retry_count, last_error
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
ON CONFLICT (account_id, op_id) DO NOTHING
";
