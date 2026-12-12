//! 统一后端：把「进程内内存」与「SQLite 持久化」收敛成同一个类型。
//!
//! # 为什么需要这一层
//!
//! [`rein_server_core::CommandService`] 是泛型的，而 [`crate::AppState`] 只能持有一个具体
//! 类型；「用哪个后端」又是**启动配置**（`REIN_SERVER_STORE`）决定的运行期事实。
//! 把两者放进一个枚举之后，网关与所有端点只认识 [`Backend`]，不需要为每个后端写一份
//! 网关，也不需要在运行期做 `dyn` 分发（端口 trait 有 `&mut self` 与泛型约束，
//! 装箱会把 `CommandService` 的约束拆散）。
//!
//! # 为什么这里只做转发
//!
//! 业务规则（幂等、revision 冲突、定序顺序、`conv:` 归属校验）在 `rein-server-core`；
//! 存储语义（事务边界、崩溃后留下的序号空洞如何表现）在各后端内部。装配层一旦开始
//! “补逻辑”——例如在网关上重新翻译一遍 SQLite 错误、或替后端去重事件——两条通路的
//! 行为就会分化。而它们**对外必须完全一致**：客户端不关心服务端用的是哪个库，只关心
//! `seq`、`cursor`、`has_more` 与事件字段。
//!
//! # 两份 `ReplayOutcome` 为什么必须逐字段对齐
//!
//! `rein-server-store` 自带一份 [`rein_server_store::ReplayOutcome`] /
//! `ReplayGapReason`：分层依赖表（`scripts/check-layering.mjs`）不允许它依赖
//! `rein-server-sync`，所以两边各定义一份、字段 1:1。本模块负责把两者**逐字段**映射到
//! 统一的 [`ReplayResult`] / [`ReplayGap`]。
//!
//! 为什么不能“共享一个近似类型”了事：
//!
//! - `Events { cursor, has_more, events }` 与 `SnapshotRequired { cursor, reason }` 的每个
//!   字段都直接决定客户端行为。例如把「未知流的空增量」(`cursor = 0`, `Events`) 与
//!   「未知流快照要求」(`cursor = 0`, `UnknownStream`) 混成一个，客户端会把一次正常的
//!   首次订阅当成“本地状态不可信”，或者反过来把真正的空洞当成已追平；
//! - 同一组命令打到两种后端，[`Backend::replay_page`] 的返回值必须**完全相等**
//!   （`tests/backend.rs` 里有一条对照测试守着这一点）。这是“同一 seq 不能有两种形状”
//!   的唯一护栏：一旦某一边改了 `has_more` 的推导或 `cursor` 的取值，对照测试立刻失败。
//!
//! [`Backend::replay_page`] 的映射函数用**穷尽 match**（不写 `_ =>`）：任一 crate 新增
//! `ReplayGapReason` 变体都会让这里编译失败，提醒“两边必须同时改”。
//!
//! # 会话列表：两种后端必须给出同一份列表
//!
//! `GET /v1/conversations` 的语义是“这个账号有哪些会话、按最近活动怎么排、最后一条消息
//! 是什么”。它不能从事件表反推（服务端没有枚举流的接口，空会话也不在事件表里），所以
//! 两种后端各自维护一份**索引**：SQLite 用 v2 迁移建的 `conversation_index` 表，内存用
//! [`MemoryBackend`] 里的 `BTreeMap`。装配层的职责与补发一致：把两份实现折叠成同一个
//! [`ConversationSummary`]，排序键、`limit` 归一化与预览截断都在这一层统一（见
//! [`message_preview`]），不允许出现“内存模式的会话顺序与 SQLite 模式不同”。
//!
//! # 投影：只有 SQLite 后端有
//!
//! 日程与番茄钟的读路径优先查 `agenda_projection` / `timer_projection`（v3 迁移建的
//! 派生表），投影落后于流高水位时回退到折叠。内存后端**不维护**投影，恒返回
//! [`ProjectionView::Unsupported`]：
//!
//! - 它的事件本来就在进程内存里，多存一份投影不会让任何操作变快；
//! - 更重要的是，折叠规则（整份覆盖、删除幂等、账号校验）现在有两份实现（SQLite 投影、
//!   路由层折叠）。再给内存后端写第三份，等于给「同一份历史折出两种状态」多开一个入口，
//!   而本仓库反复强调折叠规则只能有一份。
//!
//! 因此 `GET /v1/agenda` 的 `source` 诊断字段在两种后端下不同（`projection` / `fold`），
//! 但 `items`、`cursor`、`has_more`、`corrupt_events` 与写路径算出的 `revision` 必须完全
//! 一致——`tests/projection_routes.rs` 有一条对照用例守着这一点。

use std::collections::BTreeMap;
use std::fmt;
use std::ops::{Deref, DerefMut};

use rein_domain::ids::{AccountId, ConversationId, DeviceId, EntityId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_protocol::event::MESSAGE_CREATED;
use rein_server_core::ServerError;
use rein_server_core::ports::{
    ConversationPort, EventSink, IdempotencyStore, OutboxQueue, ReplayWindow, RevisionStore,
    Sequencer, StoredOp,
};
use rein_server_store::{
    AccountDeletionReport, ConversationRow, ProjectedAgendaItem, ProjectedTimer, RegistrationError,
    ServerStore, StoreError,
};
use rein_server_sync::{
    ConversationRegistrationError, InMemoryBackend, RetentionPolicy, StreamSnapshot,
};

/// 装配层的统一错误。
///
/// 两套后端各有一套错误模型（端口层 [`ServerError`]、存储层 [`StoreError`]、登记
/// [`RegistrationError`]）。网关只需要“能不能用”与“一句可读的原因”，不需要按后端
/// 分支处理，因此这里折成一个类型；折叠是**无信息损失**的搬运（保留原始错误作为
/// `source`），不改变任何语义。
#[derive(Debug)]
pub enum BackendError {
    /// 端口层错误（内存后端直接用这套）。
    Port(ServerError),
    /// SQLite 后端错误。
    Store(StoreError),
    /// 会话已登记给其他账号（两种后端各自的“拒绝登记”变体折叠到这里）。
    ConversationOwnedByOther {
        /// 冲突的会话 ID。
        conversation_id: ConversationId,
    },
    /// 该后端类别没有实现这个维护操作（例如 SQLite 后端没有快照表/保留窗口裁剪）。
    Unsupported(&'static str),
}

impl fmt::Display for BackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Port(error) => write!(f, "{error}"),
            Self::Store(error) => write!(f, "{error}"),
            Self::ConversationOwnedByOther { conversation_id } => {
                write!(f, "会话已归属其他账号: {conversation_id}")
            }
            Self::Unsupported(operation) => write!(f, "{operation}"),
        }
    }
}

impl std::error::Error for BackendError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Port(error) => Some(error),
            Self::Store(error) => Some(error),
            Self::ConversationOwnedByOther { .. } | Self::Unsupported(_) => None,
        }
    }
}

impl From<ServerError> for BackendError {
    fn from(error: ServerError) -> Self {
        Self::Port(error)
    }
}

impl From<StoreError> for BackendError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<BackendError> for ServerError {
    /// 折叠回端口错误，供“把错误变成协议帧”的调用点使用。
    ///
    /// 已经是 [`ServerError`] 的原样返回（不重复包一层，否则日志里会出现
    /// “后端故障: 后端故障: …”）；其余按 [`ServerError::Backend`] 折叠——
    /// 协议层的错误码集合里没有“数据坏了/这一档操作不支持”，细节只进服务端日志。
    fn from(error: BackendError) -> Self {
        match error {
            BackendError::Port(error) => error,
            other => Self::Backend(other.to_string()),
        }
    }
}

/// 一页补发结果。
///
/// `cursor` 是本次补发到的位置，`has_more` 告诉调用方是否还有后续；两者与后端无关，
/// 由映射函数逐字段搬运（见模块文档）。
#[derive(Debug, Clone, PartialEq)]
pub struct ReplayPage {
    /// 本次返回的事件（按 `seq` 升序、从请求 cursor + 1 开始且连续）。
    pub events: Vec<EventEnvelope>,
    /// 本次补发到的位置。
    pub cursor: u64,
    /// 是否还有后续事件。
    pub has_more: bool,
}

/// 一次投影读取的结果。
///
/// 把「后端没有投影表」与「投影不可信」显式化成两个变体，而不是让调用方去猜 `None`
/// 的含义：前者是后端能力（内存后端没有投影，见模块文档），后者是数据状态。两者的
/// 正确反应相同——**回退到折叠**——但原因不同，日志与运维判断依赖这个区别。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectionView<T> {
    /// 该后端没有投影表（内存后端）。调用方必须走折叠。
    Unsupported,
    /// 投影落后于流高水位（或表为空而流非空）：不可信，调用方必须走折叠。
    ///
    /// 回退时已经在 [`Backend::warn_stale_projection`] 里记了 `warn!`（含账号与两个
    /// 高水位），否则「投影坏了但没人知道」。
    Stale,
    /// 投影可用。
    Ready(T),
}

/// 日程投影的一次快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgendaProjectionView {
    /// 当前条目（口径与 `GET /v1/agenda` 的 `items` 一致：一份完整 `AgendaItem` 的 JSON）。
    pub items: Vec<ProjectedAgendaItem>,
    /// 本次快照覆盖到的流高水位（与折叠路径的 `cursor` 同义）。
    pub cursor: u64,
    /// 写入投影时被跳过的坏载荷数。
    ///
    /// 投影路径**不折叠**，拿不到折叠时的 `corrupt` 计数；这个值来自 `projection_state`。
    /// 不加它，走投影时 `corrupt_events` 会恒为 0——等于告诉调用方「快照完整」，
    /// 而实际上可能少了一条。
    pub corrupt: u32,
}

/// 番茄钟投影的一次快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimerProjectionView {
    /// 当前文档；该账号从未用过番茄钟时为 `None`（调用方按 idle 处理）。
    pub doc: Option<ProjectedTimer>,
    /// 本次快照覆盖到的流高水位。
    pub cursor: u64,
}

/// 为什么不能增量补发、必须重新快照。
///
/// 变体集合与 `rein-server-sync` / `rein-server-store` 的 `ReplayGapReason` 一一对应。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReplayGap {
    /// 客户端 cursor 超过服务端高水位（服务端状态回滚/换实例），或请求窗口超限。
    WindowExceeded,
    /// 需要的事件不可得（保留窗口淘汰，或流中间存在空洞）。
    Trimmed,
    /// 客户端声称已有历史，但服务端从未建立该流。
    UnknownStream,
}

impl fmt::Display for ReplayGap {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::WindowExceeded => "window_exceeded",
            Self::Trimmed => "trimmed",
            Self::UnknownStream => "unknown_stream",
        })
    }
}

/// 统一的补发结果：两种后端的 `ReplayOutcome` 都映射到这里。
#[derive(Debug, Clone, PartialEq)]
pub enum ReplayResult {
    /// 增量可用。
    Events(ReplayPage),
    /// 增量不可用：调用方必须改发快照或要求重新同步。
    SnapshotRequired {
        /// 服务端高水位（或请求位置，取决于 `reason`）。
        cursor: u64,
        /// 为什么不能补发。
        reason: ReplayGap,
    },
}

fn memory_gap(reason: rein_server_sync::ReplayGapReason) -> ReplayGap {
    use rein_server_sync::ReplayGapReason as Source;
    // 穷尽 match（不写 `_ =>`）：`server-sync` 新增变体时这里必须回来同步。
    match reason {
        Source::WindowExceeded => ReplayGap::WindowExceeded,
        Source::Trimmed => ReplayGap::Trimmed,
        Source::UnknownStream => ReplayGap::UnknownStream,
    }
}

fn store_gap(reason: rein_server_store::ReplayGapReason) -> ReplayGap {
    use rein_server_store::ReplayGapReason as Source;
    // 同上：`server-store` 与 `server-sync` 的变体集合必须始终一致。
    match reason {
        Source::WindowExceeded => ReplayGap::WindowExceeded,
        Source::Trimmed => ReplayGap::Trimmed,
        Source::UnknownStream => ReplayGap::UnknownStream,
    }
}

fn memory_outcome(outcome: rein_server_sync::ReplayOutcome) -> ReplayResult {
    use rein_server_sync::ReplayOutcome as Source;
    match outcome {
        Source::Events {
            events,
            cursor,
            has_more,
        } => ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        }),
        Source::SnapshotRequired { cursor, reason } => ReplayResult::SnapshotRequired {
            cursor,
            reason: memory_gap(reason),
        },
    }
}

fn store_outcome(outcome: rein_server_store::ReplayOutcome) -> ReplayResult {
    use rein_server_store::ReplayOutcome as Source;
    match outcome {
        Source::Events {
            events,
            cursor,
            has_more,
        } => ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        }),
        Source::SnapshotRequired { cursor, reason } => ReplayResult::SnapshotRequired {
            cursor,
            reason: store_gap(reason),
        },
    }
}

/// 服务端写路径 + 补发路径的后端。
///
/// 六个写路径端口与 [`ReplayWindow`] 逐个转发；其余方法（[`Backend::replay_page`] 等）
/// 是装配层额外需要的统一入口。
#[derive(Debug)]
pub enum Backend {
    /// 进程内内存后端（默认；重启即丢，仅用于开发与测试）。
    Memory(MemoryBackend),
    /// SQLite 持久化后端（`REIN_SERVER_STORE=sqlite:<path>`）。
    Sqlite(ServerStore),
}

/// 内存后端的会话列表索引。
///
/// `InMemoryBackend` 只有 `conv:` 的**归属**表（`conversation_id -> account`）：它能回答
/// “这个会话属于谁”，回答不了“这个账号有哪些会话、按最近活动怎么排”。服务端没有枚举
/// 流的接口（见 `rein-server-store` 的模块文档），SQLite 后端用 `conversation_index` 表
/// 存这份索引，内存后端因此也必须有一份等价状态。
///
/// 为什么不干脆让内存模式返回空列表：默认的开发后端就是内存，侧栏会永远看不到自己刚建
/// 的会话，而接口返回 200 与 `[]`——那是**看起来成功**的空数据，比报错难查得多。
/// 两种后端必须给出同一组会话、同一个顺序、同一条预览。
///
/// 索引仍然只是派生视图：权威内容是 `conv:` 流里的事件，预览也从流里读。
#[derive(Debug, Default)]
pub struct MemoryBackend {
    ports: InMemoryBackend,
    conversations: BTreeMap<(AccountId, ConversationId), MemoryConversation>,
}

/// 内存索引的一行（字段与 `conversation_index` 表一一对应）。
#[derive(Debug)]
struct MemoryConversation {
    title: Option<String>,
    created_at: Timestamp,
    updated_at: Timestamp,
}

impl Backend {
    /// 读单条日程投影（PATCH 合并用）。
    ///
    /// 内存后端没有 `agenda_projection` 表——它每次从流里折叠。所以这里返回
    /// `None`，写路径退化成整体替换。**这是已知的不对等**：内存后端只用于
    /// 开发与测试，而「改标题清空备注」的问题在 SQLite 上更值得先修。
    /// 如果要让内存后端也支持 PATCH，需要给它加一份投影缓存。
    pub fn agenda_item(
        &self,
        account_id: AccountId,
        item_id: EntityId,
    ) -> Result<Option<rein_server_store::ProjectedAgendaItem>, BackendError> {
        match self {
            Self::Memory(_) => Ok(None),
            Self::Sqlite(store) => store
                .agenda_item(account_id, item_id)
                .map_err(BackendError::from),
        }
    }
}

impl Deref for MemoryBackend {
    type Target = InMemoryBackend;

    fn deref(&self) -> &Self::Target {
        &self.ports
    }
}

impl DerefMut for MemoryBackend {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.ports
    }
}

impl MemoryBackend {
    /// 空后端。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 写入会话索引；语义与 `rein_server_store::ServerStore::upsert_conversation` 逐条一致。
    ///
    /// `touch_only` 的两种含义（建会话 vs 发消息）见存储层的文档；这里复述唯一容易写错的
    /// 一点：`updated_at` 是**服务端写入顺序时间**（`max(at, 账号当前最大值 + 1)`），
    /// 与 SQLite 后端的算法逐字相同。没有这一步时，同一毫秒内的建会话与发消息会并列，
    /// 侧栏顺序退化成按会话 ID 排序。
    pub fn upsert_conversation(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
        title: Option<&str>,
        at: Timestamp,
        touch_only: bool,
    ) {
        use std::collections::btree_map::Entry;

        // 与 SQL 的 `SELECT MAX(updated_at) WHERE account_id = ?` 同义。
        // 内存后端是开发/测试路径，数据量小，直接线性取最大值比再维护一份“账号水位”
        // 更不容易出错（多一份派生状态就多一处需要同步的地方）。
        let floor = self
            .conversations
            .iter()
            .filter(|((row_account, _), _)| *row_account == account)
            .map(|(_, entry)| entry.updated_at.as_millis())
            .max()
            .unwrap_or(0);
        let next = at.as_millis().max(floor.saturating_add(1));

        match self.conversations.entry((account, conversation)) {
            Entry::Occupied(mut occupied) => {
                let entry = occupied.get_mut();
                // 发消息只证明“有活动”，没有改标题的权限：把标题写成 `None` 会让一次
                // 幂等重试抹掉用户命名的会话。
                if !touch_only && let Some(title) = title {
                    entry.title = Some(title.to_owned());
                }
                entry.updated_at = Timestamp::from_millis(next);
            }
            Entry::Vacant(vacant) => {
                vacant.insert(MemoryConversation {
                    // `touch_only` 的插入分支不带标题（v1 时代的老会话没有标题可用）。
                    title: if touch_only {
                        None
                    } else {
                        title.map(str::to_owned)
                    },
                    created_at: at,
                    updated_at: Timestamp::from_millis(next),
                });
            }
        }
    }

    /// 该账号的会话列表，按 `updated_at` 倒序；排序键与 SQL 的
    /// `ORDER BY updated_at DESC, conversation_id ASC` 完全一致。
    #[must_use]
    pub fn list_conversations(&self, account: AccountId, limit: usize) -> Vec<ConversationRow> {
        let limit = rein_server_store::clamp_conversation_limit(limit);
        let mut rows: Vec<ConversationRow> = self
            .conversations
            .iter()
            .filter(|((row_account, _), _)| *row_account == account)
            .map(|((_, conversation), entry)| ConversationRow {
                conversation_id: *conversation,
                title: entry.title.clone(),
                created_at: entry.created_at,
                updated_at: entry.updated_at,
            })
            .collect();
        rows.sort_by(|left, right| {
            right
                .updated_at
                .as_millis()
                .cmp(&left.updated_at.as_millis())
                .then_with(|| left.conversation_id.cmp(&right.conversation_id))
        });
        rows.truncate(limit);
        rows
    }

    /// 会话流里最后一条 `message.created` 的完整正文。
    ///
    /// 内存实现按 `seq` 倒序找第一条消息事件：开发/测试数据量小，直接读流比再维护一份
    /// “最后消息”副本更不容易出错（多一份副本就多一处需要与事件同步的状态）。
    #[must_use]
    pub fn last_message_text(
        &self,
        account: AccountId,
        conversation: ConversationId,
    ) -> Option<String> {
        self.ports
            .events_for(account, &StreamId::conversation(conversation))
            .iter()
            .rev()
            .find(|event| event.kind.as_str() == MESSAGE_CREATED)
            .and_then(|event| {
                event
                    .payload
                    .get("text")
                    .and_then(serde_json::Value::as_str)
            })
            .map(str::to_owned)
    }

    /// 删除某账号在内存索引里的全部会话行，返回删除行数。
    ///
    /// 这是 `conversation_index` 表的内存等价物。它**必须**与
    /// [`rein_server_sync::memory::InMemoryBackend::purge_account`] 一起执行（同一个
    /// `&mut Backend` 借用里）：只清事件不清索引，侧栏会继续列出标题、预览却读不到正文；
    /// 只清索引不清事件，导出端点还能把“已删除”的消息导出来。
    fn delete_conversation_index(&mut self, account: AccountId) -> u64 {
        let mut removed = 0u64;
        self.conversations.retain(|(row_account, _), _| {
            if *row_account == account {
                removed = removed.saturating_add(1);
                false
            } else {
                true
            }
        });
        removed
    }
}

/// 会话列表的一行（对外统一视图）。
///
/// 比 [`ConversationRow`] 多一个 `last_message_preview`：它是从 `conv:` 流读出的派生内容。
/// 两个后端各自取出原始正文，截断规则只在 [`message_preview`] 实现一次——否则同一份数据
/// 在 `memory` 与 `sqlite` 两种部署下会显示成两种长度，测试也守不住。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationSummary {
    /// 会话 ID。
    pub conversation_id: ConversationId,
    /// 用户给的标题；未命名为 `None`。
    pub title: Option<String>,
    /// 索引首次写入时间。
    pub created_at: Timestamp,
    /// 最近一次活动时间（建会话或消息被接受）。
    pub updated_at: Timestamp,
    /// 最后一条消息正文的预览；没有消息时为 `None`（不是空字符串）。
    pub last_message_preview: Option<String>,
}

/// 侧栏预览的最大字符数。
pub const CONVERSATION_PREVIEW_CHARS: usize = 40;

/// 把完整正文变成预览：取前 [`CONVERSATION_PREVIEW_CHARS`] 个字符，被截断时补 `…`。
///
/// 空白正文返回 `None`：返回空字符串会让前端渲染出一个“看起来有预览”的空气泡，
/// 与“这条会话还没有消息”无法区分（见 [`crate::routes_conversations_list`] 的模块文档）。
#[must_use]
pub fn message_preview(text: &str) -> Option<String> {
    if text.trim().is_empty() {
        return None;
    }
    let mut preview: String = text.chars().take(CONVERSATION_PREVIEW_CHARS).collect();
    if text.chars().nth(CONVERSATION_PREVIEW_CHARS).is_some() {
        preview.push('…');
    }
    Some(preview)
}

impl Default for Backend {
    /// 占位后端，**只**供 `std::mem::take` 式的“搬出 → 放回”使用（见
    /// [`crate::routes_run`] 的 `with_publisher` 与 `AppState::with_backend_mut`）。
    ///
    /// 搬出点与放回点之间持有同一把锁，且放回由 `catch_unwind` 保证，因此占位值从不
    /// 被当作真实后端读写；选内存实现只是因为它的构造不会失败（占位不该有失败路径）。
    fn default() -> Self {
        Self::Memory(MemoryBackend::new())
    }
}

impl Backend {
    /// 内存后端。
    #[must_use]
    pub fn memory() -> Self {
        Self::Memory(MemoryBackend::new())
    }

    /// SQLite 后端（调用方应先用 [`ServerStore::open`] + [`ServerStore::migrate`]）。
    #[must_use]
    pub fn sqlite(store: ServerStore) -> Self {
        Self::Sqlite(store)
    }

    /// 后端类别，出现在 `/v1/protocol` 的 `server_store` 字段与启动摘要里。
    ///
    /// 用 `'static str` 而不是枚举：它直接作为对外自述的取值，多一层类型只会多一次
    /// 映射；取值集合由这里与 [`crate::protocol`] 共同固定。
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Memory(_) => "memory",
            Self::Sqlite(_) => "sqlite",
        }
    }

    /// 统一的增量补发入口（关键映射点，见模块文档）。
    ///
    /// # Errors
    ///
    /// 分页大小越界、存储故障，或读回的事件行无法解码时返回错误。
    pub fn replay_page(
        &self,
        account: AccountId,
        stream: &StreamId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<ReplayResult, BackendError> {
        match self {
            Self::Memory(ports) => Ok(memory_outcome(ports.replay(
                account,
                stream,
                after_seq_exclusive,
                limit,
            )?)),
            Self::Sqlite(store) => Ok(store_outcome(store.replay(
                account,
                stream,
                after_seq_exclusive,
                limit,
            )?)),
        }
    }

    /// 该流当前的高水位；流从未建立时为 0。
    ///
    /// 与 [`ReplayWindow::high_water`] 同源，但统一成 `Result`：SQLite 读 `streams.last_seq`
    /// 可能失败，`subscribe` 必须在“读不到高水位”时拒绝而不是猜一个值。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn last_seq(&self, account: AccountId, stream: &StreamId) -> Result<u64, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.last_seq(account, stream)),
            Self::Sqlite(store) => Ok(store.last_seq(account, stream)?),
        }
    }

    /// 登记会话归属（`conv:<id>` 流的权威所有者）。
    ///
    /// 同一会话登记给同一账号是幂等成功；登记给别的账号是确定性拒绝（不覆盖原所有者）。
    ///
    /// # Errors
    ///
    /// 会话已归属其他账号，或存储故障时返回错误。
    pub fn register_conversation(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
    ) -> Result<(), BackendError> {
        match self {
            Self::Memory(ports) => {
                ports
                    .register_conversation(account, conversation)
                    .map_err(|error| match error {
                        ConversationRegistrationError::OwnedByOther { conversation_id } => {
                            BackendError::ConversationOwnedByOther { conversation_id }
                        }
                    })
            }
            Self::Sqlite(store) => {
                store
                    .register_conversation(account, conversation)
                    .map_err(|error| match error {
                        RegistrationError::OwnedByOther { conversation_id } => {
                            BackendError::ConversationOwnedByOther { conversation_id }
                        }
                        RegistrationError::Store(store) => BackendError::Store(store),
                    })
            }
        }
    }

    /// 会话的权威所有者；不存在（或存储暂时不可读）时为 `None`。
    ///
    /// 失败方向是 fail closed：调用方把 `None` 当成“会话不存在/不属于你”而拒绝写入。
    #[must_use]
    pub fn conversation_owner(&self, conversation: ConversationId) -> Option<AccountId> {
        match self {
            Self::Memory(ports) => ports.conversation_owner(conversation),
            Self::Sqlite(store) => ConversationPort::conversation_owner(store, conversation),
        }
    }

    /// 写入会话列表索引（建会话或“消息已接受”）。
    ///
    /// 两种后端的语义必须一致：`touch_only = false` 插入或更新（`title = None` 保留旧标题），
    /// `touch_only = true` 只推进 `updated_at`。实现细节见
    /// [`MemoryBackend::upsert_conversation`] 与 `rein_server_store` 的同名方法。
    ///
    /// 索引是派生视图：调用方在“消息已落库”之后写失败时，应记录错误并继续返回消息 ACK，
    /// 不能把一条已提交的消息说成写入失败。
    ///
    /// # Errors
    ///
    /// SQLite 后端存储故障时返回错误；内存后端不会失败。
    pub fn upsert_conversation(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
        title: Option<&str>,
        at: Timestamp,
        touch_only: bool,
    ) -> Result<(), BackendError> {
        match self {
            Self::Memory(ports) => {
                ports.upsert_conversation(account, conversation, title, at, touch_only);
                Ok(())
            }
            Self::Sqlite(store) => {
                Ok(store.upsert_conversation(account, conversation, title, at, touch_only)?)
            }
        }
    }

    /// 该账号的会话列表，按最近活动倒序（`GET /v1/conversations` 的唯一数据来源）。
    ///
    /// 预览由各后端从 `conv:` 流取出**完整正文**，再由 [`message_preview`] 统一截断；
    /// 让两种后端在同一个位置使用同一条规则，是“同一请求不能有两种响应”的一部分
    /// （见模块文档）。
    ///
    /// # Errors
    ///
    /// SQLite 后端存储故障，或索引行无法解码时返回错误；内存后端不会失败。
    pub fn list_conversations(
        &self,
        account: AccountId,
        limit: usize,
    ) -> Result<Vec<ConversationSummary>, BackendError> {
        let limit = rein_server_store::clamp_conversation_limit(limit);
        match self {
            Self::Memory(ports) => Ok(ports
                .list_conversations(account, limit)
                .into_iter()
                .map(|row| ConversationSummary {
                    conversation_id: row.conversation_id,
                    title: row.title,
                    created_at: row.created_at,
                    updated_at: row.updated_at,
                    last_message_preview: ports
                        .last_message_text(account, row.conversation_id)
                        .as_deref()
                        .and_then(message_preview),
                })
                .collect()),
            Self::Sqlite(store) => {
                let rows = store.list_conversations(account, limit)?;
                let mut summaries = Vec::with_capacity(rows.len());
                for row in rows {
                    let text = store.last_message_text(account, row.conversation_id)?;
                    summaries.push(ConversationSummary {
                        conversation_id: row.conversation_id,
                        title: row.title,
                        created_at: row.created_at,
                        updated_at: row.updated_at,
                        last_message_preview: text.as_deref().and_then(message_preview),
                    });
                }
                Ok(summaries)
            }
        }
    }

    /// 删除某账号在两种后端里的全部业务数据（不可逆），返回各表实际删除的行数。
    ///
    /// # 两种后端的口径
    ///
    /// SQLite 后端把整组 `DELETE` 放进一个事务（见
    /// [`rein_server_store::ServerStore::delete_account_data`]）；内存后端逐个 map 按账号
    /// `retain`（见 [`rein_server_sync::memory::InMemoryBackend::purge_account`]），**真的**
    /// 移除事件、流、幂等记录与会话归属，而不是返回一个“成功但什么都没删”的 200。
    ///
    /// `agenda_items` / `timer_projection` / `projection_state` 在内存后端恒为 0：
    /// 内存后端没有投影表（见模块文档），这个 0 是“该后端没有这张表”，不是“表里没有行”。
    /// 日程条目本身仍随 `agenda:` 流的事件一起删除，`GET /v1/agenda` 删除后立即读空。
    ///
    /// # 为什么在 `&mut self` 上
    ///
    /// 删除必须挡住并发的写入：调用方（HTTP 端点）通过 [`crate::AppState::with_backend_mut`]
    /// 持有写路径的锁完成这一次借用，期间不会有新事件插进删除与提交之间。
    ///
    /// # Errors
    ///
    /// SQLite 存储故障（磁盘满、库损坏、加锁超时）时返回错误，事务已回滚；内存后端不会
    /// 失败。调用方不得把错误当成“部分删除成功”。
    pub fn delete_account(
        &mut self,
        account: AccountId,
    ) -> Result<AccountDeletionReport, BackendError> {
        match self {
            Self::Memory(ports) => {
                let purge = ports.purge_account(account);
                let conversation_index = ports.delete_conversation_index(account);
                Ok(AccountDeletionReport {
                    events: purge.events,
                    streams: purge.streams,
                    conversation_index,
                    conversations: purge.conversations,
                    agenda_items: 0,
                    timer_projection: 0,
                    projection_state: 0,
                    idempotency: purge.idempotency,
                    revisions: purge.revisions,
                    outbox: purge.outbox,
                })
            }
            Self::Sqlite(store) => Ok(store.delete_account_data(account)?),
        }
    }

    /// 取走最多 `limit` 条待投递事件（outbox 消费端）。
    /// 两种后端的 outbox 形状不同，这里做的是**等价的机械搬运**，不是新语义：
    ///
    /// - SQLite：`BEGIN IMMEDIATE` 里“读出 + 删除”，同一条事件不会被两个发布者拿到；
    /// - 内存：`due_outbox` 读出到期条目后逐条 `mark_published`（内存 outbox 不删除
    ///   条目，`mark_published` 就是它的“已领取”标记）。
    ///
    /// 两边都是“读即领取”，失败时都不会静默丢掉一条扇出事件。
    ///
    /// # Errors
    ///
    /// 存储故障，或 outbox 条目找不到对应事件（数据不一致）时返回错误。
    pub fn drain_outbox(&mut self, limit: usize) -> Result<Vec<EventEnvelope>, BackendError> {
        match self {
            Self::Memory(ports) => {
                let now = Timestamp::system_now();
                let claimed: Vec<(u64, EventEnvelope)> = ports
                    .due_outbox(now)
                    .into_iter()
                    .take(limit)
                    .map(|entry| (entry.id, entry.event.clone()))
                    .collect();
                for (id, _) in &claimed {
                    ports.mark_published(*id, now)?;
                }
                Ok(claimed.into_iter().map(|(_, event)| event).collect())
            }
            Self::Sqlite(store) => Ok(store.drain_outbox(limit)?),
        }
    }

    /// 尚未投递的 outbox 条目数。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn outbox_len(&self) -> Result<u64, BackendError> {
        match self {
            Self::Memory(ports) => {
                // 内存 outbox 不删除已发布条目，所以“待投递”= 总数 - 已发布 id 数。
                let total = u64::try_from(ports.outbox_len()).unwrap_or(u64::MAX);
                let published = u64::try_from(ports.published_ids().len()).unwrap_or(u64::MAX);
                Ok(total.saturating_sub(published))
            }
            Self::Sqlite(store) => Ok(store.outbox_len()?),
        }
    }

    /// 某流的全部事件（按 `seq` 升序）。观测与测试用。
    ///
    /// # Errors
    ///
    /// SQLite 后端读取失败，或流的历史超出单页上限（此时应当分页读取，
    /// 而不是把整条流塞进内存）时返回错误。
    pub fn events_for(
        &self,
        account: AccountId,
        stream: &StreamId,
    ) -> Result<Vec<EventEnvelope>, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.events_for(account, stream)),
            Self::Sqlite(_) => {
                match self.replay_page(account, stream, 0, rein_server_store::MAX_REPLAY_LIMIT)? {
                    ReplayResult::Events(page) if page.has_more => Err(BackendError::Unsupported(
                        "该流的历史超过单页上限：请分页补发，不要一次读出整条流",
                    )),
                    ReplayResult::Events(page) => Ok(page.events),
                    ReplayResult::SnapshotRequired { reason, .. } => Err(
                        BackendError::Unsupported(if reason == ReplayGap::UnknownStream {
                            "该流从未建立：没有可读出的事件"
                        } else {
                            "该流的历史不可增量读出（存在空洞或被裁剪）：请分页补发或重快照"
                        }),
                    ),
                }
            }
        }
    }

    /// 某流最新业务快照。SQLite 后端没有快照表，恒为 `None`。
    ///
    /// 返回 `None` 时订阅路径会改发 `resync_required`（fail closed）：绝不把“没有快照”
    /// 说成“状态已同步”。
    ///
    /// # Errors
    ///
    /// 内存后端不会失败；保留 `Result` 是为了与真实存储的端口形状一致。
    pub fn snapshot_for(
        &self,
        account: AccountId,
        stream: &StreamId,
    ) -> Result<Option<StreamSnapshot>, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.snapshot_for(account, stream)?),
            // SQLite 后端没有快照端口（`CommandPorts` 里没有它）。这里如实返回“没有”，
            // 而不是编一份“当前 revision 的快照”：客户端会把那份空壳当成完整状态。
            Self::Sqlite(_) => Ok(None),
        }
    }

    /// 保存业务快照（仅内存后端支持）。
    ///
    /// # Errors
    ///
    /// 快照高水位与流 cursor 不一致，或后端不支持快照时返回错误。
    pub fn record_snapshot(&mut self, snapshot: StreamSnapshot) -> Result<(), BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.record_snapshot(snapshot)?),
            Self::Sqlite(_) => Err(BackendError::Unsupported(
                "SQLite 后端没有快照表：record_snapshot 不可用",
            )),
        }
    }

    /// 按保留窗口裁剪某流头部（仅内存后端支持）。
    ///
    /// # Errors
    ///
    /// 策略非法，或后端未实现裁剪时返回错误。
    pub fn trim_stream(
        &mut self,
        account: AccountId,
        stream: &StreamId,
        policy: RetentionPolicy,
        now: Timestamp,
    ) -> Result<usize, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.trim_stream(account, stream, policy, now)?),
            // SQLite 后端尚未实现裁剪（`retained_from` 恒为 1，见 server-store 的模块文档）。
            // 返回错误而不是 `Ok(0)`：后者会让运维以为“裁剪成功但没有事件可裁”，
            // 而真实情况是“这个后端根本不会裁剪”。
            Self::Sqlite(_) => Err(BackendError::Unsupported(
                "SQLite 后端尚未实现保留窗口裁剪：trim_stream 不可用",
            )),
        }
    }

    /// 仍可增量补发的最小 `seq`（`1` 表示从未淘汰）。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误（SQLite 读保留水位可能失败）。
    pub fn retained_from_seq(
        &self,
        account: AccountId,
        stream: &StreamId,
    ) -> Result<u64, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.retained_from_seq(account, stream)),
            Self::Sqlite(store) => Ok(ReplayWindow::retained_from(store, account, stream)?),
        }
    }

    /// 当前 doc revision；流未建立时为 `None`。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn current_revision(
        &self,
        account: AccountId,
        stream: &StreamId,
    ) -> Result<Option<u64>, BackendError> {
        match self {
            Self::Memory(ports) => Ok(ports.current_revision(account, stream)),
            Self::Sqlite(store) => Ok(RevisionStore::revision(store, account, stream)?),
        }
    }

    /// 该账号的日程投影快照；`limit == 0` 表示不取上限。
    ///
    /// # 三种结果
    ///
    /// - [`ProjectionView::Unsupported`]：内存后端没有投影表；
    /// - [`ProjectionView::Stale`]：投影的 `MAX(seq)` 与 `streams.last_seq` 不相等
    ///   （含「表为空而流非空」），不可信；
    /// - [`ProjectionView::Ready`]：条目与流高水位描述同一个时刻。
    ///
    /// 前两种都必须回退到折叠：落后的投影与完整投影在结果上**看起来一样**，照用会返回
    /// 「看起来完整、实际缺条目」的快照（见 `rein_server_store::projection` 的模块文档）。
    ///
    /// # Errors
    ///
    /// 读高水位/投影失败，或投影行无法解码时返回错误。
    pub fn agenda_projection(
        &self,
        account: AccountId,
        limit: usize,
    ) -> Result<ProjectionView<AgendaProjectionView>, BackendError> {
        let stream = StreamId::agenda(account);
        match self {
            Self::Memory(_) => Ok(ProjectionView::Unsupported),
            Self::Sqlite(store) => {
                let last_seq = store.last_seq(account, &stream)?;
                let projection_seq = store.agenda_projection_high_water(account)?;
                if !projection_is_current(projection_seq, last_seq) {
                    Self::warn_stale_projection("日程", account, &stream, last_seq, projection_seq);
                    return Ok(ProjectionView::Stale);
                }
                let corrupt = store
                    .agenda_watermark(account)?
                    .map(|(_, corrupt)| corrupt)
                    .unwrap_or(0);
                Ok(ProjectionView::Ready(AgendaProjectionView {
                    items: store.agenda_projection(account, limit)?,
                    cursor: last_seq,
                    corrupt,
                }))
            }
        }
    }

    /// 该账号的番茄钟投影。
    ///
    /// 判据与日程相同（单行 `seq` 对 `streams.last_seq`）；`Ready` 时 `doc == None` 表示
    /// 该账号从未用过番茄钟（流为空、投影为空），调用方按 idle 处理。
    ///
    /// # Errors
    ///
    /// 读高水位/投影失败，或投影行无法解码时返回错误。
    pub fn timer_projection(
        &self,
        account: AccountId,
    ) -> Result<ProjectionView<TimerProjectionView>, BackendError> {
        let stream = StreamId::timer();
        match self {
            Self::Memory(_) => Ok(ProjectionView::Unsupported),
            Self::Sqlite(store) => {
                let last_seq = store.last_seq(account, &stream)?;
                let doc = store.timer_projection(account)?;
                let projection_seq = doc.as_ref().map(|row| row.seq);
                if !projection_is_current(projection_seq, last_seq) {
                    Self::warn_stale_projection(
                        "番茄钟",
                        account,
                        &stream,
                        last_seq,
                        projection_seq,
                    );
                    return Ok(ProjectionView::Stale);
                }
                Ok(ProjectionView::Ready(TimerProjectionView {
                    doc,
                    cursor: last_seq,
                }))
            }
        }
    }

    /// 某个日程条目当前的 `(revision, seq)`，口径同 [`Backend::agenda_projection`]。
    ///
    /// `Ready(None)` 表示投影可信但条目当前不存在（从未写入或已删除）：写路径据此把
    /// 「新建」与「删除不存在的条目」区分开。
    ///
    /// # Errors
    ///
    /// 读高水位/投影失败，或投影行无法解码时返回错误。
    pub fn agenda_item_revision(
        &self,
        account: AccountId,
        item_id: EntityId,
    ) -> Result<ProjectionView<Option<(u64, u64)>>, BackendError> {
        let stream = StreamId::agenda(account);
        match self {
            Self::Memory(_) => Ok(ProjectionView::Unsupported),
            Self::Sqlite(store) => {
                let last_seq = store.last_seq(account, &stream)?;
                let projection_seq = store.agenda_projection_high_water(account)?;
                if !projection_is_current(projection_seq, last_seq) {
                    Self::warn_stale_projection("日程", account, &stream, last_seq, projection_seq);
                    return Ok(ProjectionView::Stale);
                }
                Ok(ProjectionView::Ready(
                    store.agenda_item_revision(account, item_id)?,
                ))
            }
        }
    }

    /// 「投影落后于流高水位」的统一告警。
    ///
    /// 必须带账号与两个高水位：只说「回退到折叠」无法区分「投影从未建立」与「投影停在
    /// 三条事件之前」，后者通常意味着写路径有 bug 或数据被外部改动。
    fn warn_stale_projection(
        label: &'static str,
        account: AccountId,
        stream: &StreamId,
        stream_last_seq: u64,
        projection_seq: Option<u64>,
    ) {
        tracing::warn!(
            account = %account,
            stream = %stream,
            stream_last_seq,
            projection_seq = ?projection_seq,
            "{}投影落后于流高水位，回退到折叠（宁可慢，不可返回缺条目的快照）",
            label
        );
    }
}

/// 投影是否追平了流高水位：`None`（空表）等价于 0，因此「空表 + 空流」视为一致，
/// 「空表 + 非空流」视为落后。
fn projection_is_current(projection_seq: Option<u64>, stream_last_seq: u64) -> bool {
    projection_seq.unwrap_or(0) == stream_last_seq
}

impl Sequencer for Backend {
    fn next_seq(&mut self, account: AccountId, stream_id: &StreamId) -> Result<u64, ServerError> {
        match self {
            // 方法调用会沿 `Deref` 落到 `InMemoryBackend` 的同名端口实现；
            // 写成 `ports.next_seq(...)` 而不是 UFCS，是为了让 `MemoryBackend`
            // 只需要包住 `InMemoryBackend`，不必把六个端口再实现一遍。
            Self::Memory(ports) => ports.next_seq(account, stream_id),
            Self::Sqlite(store) => Sequencer::next_seq(store, account, stream_id),
        }
    }
}

impl IdempotencyStore for Backend {
    fn lookup(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, ServerError> {
        match self {
            Self::Memory(ports) => ports.lookup(account_id, device_id, op_id),
            Self::Sqlite(store) => IdempotencyStore::lookup(store, account_id, device_id, op_id),
        }
    }

    fn record(&mut self, op: StoredOp) -> Result<(), ServerError> {
        match self {
            Self::Memory(ports) => ports.record(op),
            Self::Sqlite(store) => IdempotencyStore::record(store, op),
        }
    }
}

impl EventSink for Backend {
    fn append(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        match self {
            Self::Memory(ports) => ports.append(event),
            Self::Sqlite(store) => EventSink::append(store, event),
        }
    }
}

impl OutboxQueue for Backend {
    fn enqueue(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        match self {
            Self::Memory(ports) => ports.enqueue(event),
            Self::Sqlite(store) => OutboxQueue::enqueue(store, event),
        }
    }
}

impl RevisionStore for Backend {
    fn revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, ServerError> {
        match self {
            Self::Memory(ports) => ports.revision(account_id, stream_id),
            Self::Sqlite(store) => RevisionStore::revision(store, account_id, stream_id),
        }
    }
}

impl ConversationPort for Backend {
    fn conversation_owner(&self, conversation_id: ConversationId) -> Option<AccountId> {
        // 转发而非复制实现：`Backend::conversation_owner` 是同一个入口的具名版本。
        Backend::conversation_owner(self, conversation_id)
    }
}

impl ReplayWindow for Backend {
    fn retained_from(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        match self {
            Self::Memory(ports) => ports.retained_from(account_id, stream_id),
            Self::Sqlite(store) => ReplayWindow::retained_from(store, account_id, stream_id),
        }
    }

    fn high_water(&self, account_id: AccountId, stream_id: &StreamId) -> Result<u64, ServerError> {
        match self {
            Self::Memory(ports) => ports.high_water(account_id, stream_id),
            Self::Sqlite(store) => ReplayWindow::high_water(store, account_id, stream_id),
        }
    }
}
