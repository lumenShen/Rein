//! 存储仓储接口的子模块：conversation

#[allow(unused_imports)]
use super::message::*;
#[allow(unused_imports)]
use super::run::*;
#[allow(unused_imports)]
use super::sync::*;
#[allow(unused_imports)]
use super::task::*;
#[allow(unused_imports)]
use super::*;

/// [`ConversationRepository::list_conversations`] 的默认页大小。
pub const CONVERSATION_PAGE_DEFAULT_LIMIT: usize = 200;

/// [`ConversationRepository::list_conversations`] 单次最多返回的行数。
pub const CONVERSATION_PAGE_MAX_LIMIT: usize = 1000;

/// 会话标题的最大长度（字符数，不是字节）。
///
/// 上限放在存储层而不是 UI：标题会出现在会话列表、侧边栏与通知里，长度失控会直接撑破
/// 布局；更要紧的是三个后端（SQLite / IndexedDB / PostgreSQL）必须共用同一条规则，
/// 否则同一份数据在不同端会有不同的“合法”判定，同步回来才报错。
pub const CONVERSATION_TITLE_MAX_LEN: usize = 120;

/// 会话列表项投影。
///
/// 只保存“打开会话列表就能看到的东西”：标题、创建与更新时间。正文在
/// [`MessageView`] 里，Run 状态在 [`RunView`] 里——把正文塞进会话行会让列表查询被迫
/// 读出整段历史。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationView {
    /// 会话标识。
    pub conversation_id: ConversationId,
    /// 标题；`None` 表示尚未命名（新会话常见），由调用方展示占位文案。
    pub title: Option<String>,
    /// 创建时间（UTC 毫秒）。
    pub created_at: Timestamp,
    /// 最后更新时间（UTC 毫秒），列表按它升序。
    pub updated_at: Timestamp,
}

/// 会话仓储。
///
/// # 为什么本地必须有会话归属记录
///
/// `conv:{conversation_id}` 只是一条事件流，流名本身不记录“这是谁的会话”。若本地没有
/// 会话行：
///
/// - 会话列表没有数据源，用户只能通过“猜到的流名”打开会话；
/// - 本地无法判断某条 `message.created` 是否属于本账号，任何账号都能往别人的会话里写，
///   服务端的归属校验就失去了最后一道本地依据。
///
/// 因此 `message.created` 的投影必须**同时**写消息行与会话行（见
/// [`EventStore::apply_event`]）。只写消息不写会话时，B 打开会话列表根本看不到它，
/// 消息成了“有内容却打不开”的孤儿；只写会话不写消息时，则是一个空壳会话。
pub trait ConversationRepository: Send + Sync {
    /// 写入或覆盖一条会话（整行覆盖，与 [`RunRepository::upsert_run`] 同语义）。
    ///
    /// `title` 超过 [`CONVERSATION_TITLE_MAX_LEN`] 个字符时返回
    /// [`StorageError::Corrupt`]：这是“数据形状无法落库”，重试无用，必须由调用方截断
    /// 后重写。这里不复用 `Serialization`，是因为它不涉及任何 JSON 编解码，用
    /// `Corrupt` 能让上层把它归到“本地数据不可信”而不是“协议不匹配”。
    ///
    /// 覆盖写会连 `created_at` 一起改写：本接口只在“应用权威结果 / 快照回填”这条路径
    /// 使用，调用方给出的就是完整快照。事件投影路径另有更保守的写法（保留标题与
    /// `created_at`，只把 `updated_at` 单调前推）。
    fn upsert_conversation(
        &mut self,
        account_id: AccountId,
        view: &ConversationView,
    ) -> Result<(), StorageError>;

    /// 读取单条会话；不存在返回 `None`。
    fn get_conversation(
        &self,
        account_id: AccountId,
        id: ConversationId,
    ) -> Result<Option<ConversationView>, StorageError>;

    /// 列出某账号的会话，按 `updated_at` **升序**（最近更新的在最后）。
    ///
    /// 升序的理由与 [`RunRepository::list_runs`] 相同：让调用方按“先来后到”追加渲染，
    /// 而不是依赖 UI 反过来排；`conversation_id` 兜底保证同一毫秒内的顺序稳定。
    ///
    /// # `limit`
    ///
    /// 与 [`TaskRepository::list_tasks`] 同为读路径宽松：`0` 用
    /// [`CONVERSATION_PAGE_DEFAULT_LIMIT`]，超过 [`CONVERSATION_PAGE_MAX_LIMIT`] 截断。
    ///
    /// **截断保留“最近更新”的那 `limit` 条**，返回时仍按升序排列：会话列表是侧边栏，
    /// 用户要的永远是最近聊过的几个。若按升序直接截断，会话数超过上限后最新的一批会
    /// 悄悄消失——那才是真正的数据“看起来丢了”。
    fn list_conversations(
        &self,
        account_id: AccountId,
        limit: usize,
    ) -> Result<Vec<ConversationView>, StorageError>;
}
