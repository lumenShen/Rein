//! 存储仓储接口的子模块：message

#[allow(unused_imports)]
use super::sync::*;
#[allow(unused_imports)]
use super::types::*;
#[allow(unused_imports)]
use super::*;

/// 消息角色。
///
/// 只有三种取值，且顺序即 AI 上下文里的语义位置。`System` 与 `User` 绝不能互换：把
/// 一条系统提示当成用户输入，等于把工具的约束条件降级成“用户说过的一句话”，模型行为
/// 会整体走偏。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    /// 用户输入。
    User,
    /// AI 回答。
    Assistant,
    /// 系统提示或工具结果。
    System,
}

impl MessageRole {
    /// 规范字符串，与协议载荷、数据库列里的取值一一对应：`user` / `assistant` / `system`。
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::System => "system",
        }
    }

    /// 从规范字符串解析。
    ///
    /// 未知取值返回 [`StorageError::Corrupt`]，**不**静默映射成 [`MessageRole::User`]：
    /// 角色决定这条消息进入 AI 上下文的位置，错一次就会污染后续所有轮次的推理，而且
    /// 这类错误在界面上几乎看不出来（都是一行文本），只能靠“解析失败就失败”来暴露。
    ///
    /// # Errors
    ///
    /// 字符串不是 `user` / `assistant` / `system` 之一时返回 [`StorageError::Corrupt`]。
    pub fn parse(raw: &str) -> Result<Self, StorageError> {
        match raw {
            "user" => Ok(Self::User),
            "assistant" => Ok(Self::Assistant),
            "system" => Ok(Self::System),
            other => Err(StorageError::Corrupt(format!(
                "messages.role 非法：{other}（只允许 user/assistant/system）"
            ))),
        }
    }
}

/// [`MessageRepository::list_messages`] 单次最多返回的行数。
///
/// 上限存在的理由：会话可以很长（一个月的聊天），一次把全部消息读进内存会让切会话变卡。
pub const MESSAGE_PAGE_MAX_LIMIT: usize = 1000;

/// 单条消息的本地投影。
///
/// `text` 保存渲染所需的最终文本，而不是 delta：消息一旦落库就是不可变的成品，
/// 重新从事件流拼装既慢又要求保留全部历史事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MessageView {
    /// 消息标识，同一会话内唯一。
    pub message_id: MessageId,
    /// 所属会话。
    pub conversation_id: ConversationId,
    /// 角色，决定它在 AI 上下文里的位置。
    pub role: MessageRole,
    /// 消息正文（已合并的最终文本，允许为空串）。
    pub text: String,
    /// 消息创建时间（UTC 毫秒）。
    pub created_at: Timestamp,
    /// 会话内的严格递增序号；事件投影路径直接取事件 `seq`。
    ///
    /// 分页与“补到哪一条”都以它为锚，因此它必须在同一会话内唯一且稳定（同一
    /// `message_id` 重复投影按新 `seq` 覆盖写）。
    pub seq: u64,
}

/// 消息仓储。
///
/// 写入方有两条：事件投影（[`EventStore::apply_event`] 的 `message.created` 分支）与
/// 显式回填（[`MessageRepository::append_message`]）。普通 UI 写路径不得直接调
/// `append_message`，否则会出现“消息写了但 cursor 没走、重连后被权威事件覆盖成另一个
/// 版本”的撕裂状态。
pub trait MessageRepository: Send + Sync {
    /// 追加或覆盖一条消息。
    ///
    /// 同一 `(account_id, conversation_id, message_id)` **覆盖写且不因重复报错**：事件
    /// 投影天然会重放（cursor 被快照回退、补发重叠），把重复当错误会让同步永久卡在
    /// 一条早已写入的消息上。覆盖的内容由调用方给出，本接口不做合并。
    fn append_message(
        &mut self,
        account_id: AccountId,
        view: &MessageView,
    ) -> Result<(), StorageError>;

    /// 同一事务内写入消息行与 outbox 记录。
    ///
    /// 分两步写会让“消息可见”和“消息会发送”不再等价：崩溃或进程被杀恰好落在两次
    /// 写入之间，就会留下一条永远发不出去、也不会被权威事件覆盖的本地消息。
    ///
    /// # Errors
    ///
    /// `op.account_id != account_id`、`op.stream_id` 不是 `conv:<view.conversation_id>`、
    /// 或 `op.kind` 不是 `message.created` 时返回 [`StorageError::Conflict`]，且不写任何行。
    fn append_message_with_pending(
        &mut self,
        account_id: AccountId,
        view: &MessageView,
        op: &PendingOp,
    ) -> Result<(), StorageError>;

    /// 读取单条消息；不存在返回 `None`。
    fn get_message(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        id: MessageId,
    ) -> Result<Option<MessageView>, StorageError>;

    /// 按 `seq` 升序读取某会话的消息，只返回 `seq > after_seq_exclusive` 的行。
    ///
    /// 分页参数采用**读路径宽松**策略，而不是报错：
    /// - `limit == 0` 返回空 `Vec`（调用方要“只探测有没有新消息”时很自然）；
    /// - `limit > ` [`MESSAGE_PAGE_MAX_LIMIT`] 截断到上限。
    ///
    /// 理由是读消息是“展示”而不是“写入”：一个越界的分页参数不该让整个会话打不开，
    /// 用户看到的是“少几行”而不是“聊天记录没了”。反过来，写路径（`append_message`）
    /// 仍然严格校验，因为写错的数据会永久留在库里。
    /// 统计该账号下尚未被权威事件确认的本地消息数（`seq = 0`）。
    ///
    /// 单独提供而不是让调用方枚举会话再逐个查：未确认消息**不会**创建会话行
    /// （会话行由 `append_message_with_pending` 或权威投影写入），所以按会话枚举
    /// 会漏掉全部未确认消息——正是诊断时最需要看见的那部分。
    fn count_unconfirmed(&self, account_id: AccountId) -> Result<usize, StorageError>;
    fn list_messages(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<Vec<MessageView>, StorageError>;

    /// 读取该会话里**尚未被服务端确认**的本地消息（`seq == 0`）。
    ///
    /// 为什么需要单独的查询：乐观写入的消息 `seq = 0`，而 [`MessageRepository::list_messages`]
    /// 的分页条件是严格的 `seq > after_seq_exclusive`，任何 `after`（包括 `0`）都取不到它。
    /// 发送后的第一条消息因此会在下一次读列表时凭空消失，直到 ACK 带回权威事件才出现。
    ///
    /// 实现必须走 `(account_id, conversation_id, seq)` 索引（`seq = 0` 是索引等值条件），
    /// 不得为了找出这些行先全量扫一遍 outbox 再逐条回查消息：那是 O(待发队列长度) 次
    /// 额外查询，而待发队列与“这个会话里有几条未确认消息”毫无关系。
    ///
    /// 排序：`created_at` 升序，`message_id` 兜底（`MessageId` 是 UUIDv7，天然按创建
    /// 时间递增），因此与用户实际发送顺序一致。
    ///
    /// `limit` 与 [`MessageRepository::list_messages`] 同规则：`0` 返回空 `Vec`（“只探测
    /// 有没有新消息”），超过 [`MESSAGE_PAGE_MAX_LIMIT`] 截断。
    fn list_unconfirmed(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        limit: usize,
    ) -> Result<Vec<MessageView>, StorageError>;
}
