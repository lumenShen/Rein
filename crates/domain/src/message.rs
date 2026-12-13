//! 会话消息与它的结构化内容（`parts`）。
//!
//! # 为什么消息不能只有一段文本
//!
//! 一条 AI 回复里同时会出现：正文、正在做什么（"查了今天的日程"）、需要用户拍板的动作、
//! 以及一张可点进日程/专注的卡片。把它们拼成一段纯文本，前端就只能靠正则去猜——
//! 猜错了就是"界面把工具调用当正文念出来"。
//!
//! 因此消息是**有状态 + 有结构**的文档：
//!
//! ```text
//! Message { role, state, parts[], run_id, revision }
//!   parts: Text | Step | Approval | Card | Attachment
//! ```
//!
//! # 与其他层的关系（不要越界）
//!
//! - 本模块**不做**权限判断、不查库、不推进 Run 状态机；
//! - `state` 只描述"这条消息还会不会再变"（`Streaming` → 终态），生成过程本身仍归
//!   `rein_agent_core::RunWorker`；
//! - `run_id` 只是回指，方便"这条回复是哪次 Run 生成的"；它不是外键，本模块不校验存在性。
//!
//! # 一个刻意的取舍：风险等级在这里重新定义了一份
//!
//! `rein_agent_core::ToolRisk` 在 `agent-core` 里，而 `domain` 是它下面那层——领域层不能
//! 反向依赖智能体层。所以这里定义 [`RiskLevel`] 作为**线上词汇**，由 `agent-core` 在
//! 生成审批 part 时做 `ToolRisk → RiskLevel` 的映射。两份枚举的取值必须一一对应，
//! 改一处就要改另一处（`crates/agent-core` 有对应测试）。

use crate::error::DomainError;
use crate::ids::{ConversationId, MessageId, RunId};
use crate::time::Timestamp;
use serde::{Deserialize, Serialize};

/// 单条消息最多容纳的 part 数量。
///
/// 上限存在的理由不是"怕大"，而是**怕没有上界**：一个失控的模型可以在一次回复里塞进
/// 上千个步骤，客户端渲染与索引都会被拖垮。64 条足够覆盖"十几个步骤 + 卡片 + 附件"。
pub const MAX_PARTS: usize = 64;

/// 单个文本 part 的字符上限，与 `client-core::MAX_MESSAGE_CHARS` 保持一致。
pub const MAX_TEXT_CHARS: usize = 8_000;

/// 一条消息里所有文本加起来的字符上限。
///
/// 比单条上限宽（允许多段正文），但仍有硬上界：索引与全文搜索都按字符计费。
pub const MAX_TOTAL_TEXT_CHARS: usize = 32_000;

/// 消息作者。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageRole {
    User,
    Assistant,
    System,
}

impl MessageRole {
    /// 稳定字符串（进索引投影与日志）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::System => "system",
        }
    }
}

/// 消息的生命周期状态。
///
/// 只有 [`MessageState::Streaming`] 允许再变；其余三种是终态。用"是否终态"而不是
/// 布尔字段，是为了让写入方无法构造出"失败了但还在流式"这种自相矛盾的消息。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageState {
    /// 还在生成，`parts` 可能继续追加。
    Streaming,
    /// 正常收尾。
    Final,
    /// 生成失败；`parts` 里保留失败前已产出的内容。
    Failed,
    /// 用户停止；`parts` 里保留停止前已产出的内容。
    Stopped,
}

impl MessageState {
    /// 是否终态（终态不可回到 `Streaming`）。
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        !matches!(self, Self::Streaming)
    }

    /// 稳定字符串。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Streaming => "streaming",
            Self::Final => "final",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    /// 从存储/线上的规范字符串解析。
    ///
    /// 未知取值返回错误而不是回退到 `Streaming`：把一条写完的消息读成"还在生成"
    /// 会让它在界面上永远转圈，而把一条失败的消息读成"完成"则会把错误内容当成结论。
    ///
    /// # Errors
    ///
    /// 取值不属于四个已知状态时返回 [`DomainError::InvalidMessage`]。
    pub fn parse(raw: &str) -> Result<Self, DomainError> {
        match raw {
            "streaming" => Ok(Self::Streaming),
            "final" => Ok(Self::Final),
            "failed" => Ok(Self::Failed),
            "stopped" => Ok(Self::Stopped),
            _ => Err(DomainError::InvalidMessage("未知的消息状态")),
        }
    }
}

/// 文本格式。
///
/// `Plain` 表示"不要解释任何标记"——用于用户自己输入的文本，避免把 `**` 当成加粗。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextFormat {
    Plain,
    Markdown,
}

/// 风险等级（线上词汇，见模块文档末尾的取舍说明）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiskLevel {
    /// 只读，免审批。
    ReadOnly,
    /// 改用户自己的数据（可撤销、可修正）。
    WritesOwnData,
    /// 不可逆动作（删除、发送、发布、购买）。
    Destructive,
}

impl RiskLevel {
    /// 稳定字符串。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::WritesOwnData => "writes_own_data",
            Self::Destructive => "destructive",
        }
    }
}

/// 一次步骤的执行状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Running,
    Completed,
    /// 失败（含被审批拒绝）。`Step` 不会再变，重试是新的步骤。
    Failed,
}

/// 审批状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalState {
    Pending,
    Granted,
    Denied,
    /// 令牌/请求过期。与 `Denied` 分开：过期不是用户的决定。
    Expired,
}

/// 附件类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Image,
    File,
    Voice,
    Other,
}

/// 附件元数据。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentMeta {
    pub kind: AttachmentKind,
    pub name: String,
    /// 字节数。
    pub size: u64,
}

/// 卡片载荷。
///
/// 刻意保持扁平：`kind` 是渲染器注册表的键（`"agenda_item"`、`"focus_plan"`…），
/// `route` 是点击后的跳转路径。结构化字段留给各插件自己解释，领域层不猜。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardPayload {
    /// 渲染器键，例如 `agenda_item`。
    pub kind: String,
    /// 卡片标题（进索引）。
    pub title: String,
    /// 卡片正文（进索引）。
    pub body: String,
    /// 点击跳转的站内路径，例如 `/agenda/today`。`None` 表示不可点。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
}

/// 消息的一部分。
///
/// 线上形状是 `{"kind": "text", ...}`：`kind` 是判别式，渲染器按它查表，
/// 未知 `kind` 应当**整条跳过**而不是当成文本渲染。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MessagePart {
    /// 正文。
    Text {
        text: String,
        #[serde(default = "default_text_format")]
        format: TextFormat,
    },
    /// 一步动作（"查了今天的日程"）。用户点"同意"同意的就是这一步。
    Step {
        /// 给人看的一句话；为空时渲染器退回 `tool`。
        title: String,
        /// 工具名（`focus.save_record` 之类），同时是审批的 `action_hash`。
        tool: String,
        status: StepStatus,
    },
    /// 需要用户拍板的动作。
    Approval {
        /// 审批记录 ID（对应 `agent-core::ApprovalGrant::grant_id`）。
        grant_id: String,
        /// 动作的展示名。
        name: String,
        risk: RiskLevel,
        state: ApprovalState,
    },
    /// 可点击的卡片。
    Card { card: CardPayload },
    /// 附件（只放元数据，正文另存）。
    ///
    /// 嵌套一层 `attachment` 而不是把 `kind/name/size` 摊平在 variant 上：serde 的
    /// 内部 tag 是 `kind`，variant 自己再有一个叫 `kind` 的字段会直接编译失败。
    Attachment { attachment: AttachmentMeta },
}

fn default_text_format() -> TextFormat {
    TextFormat::Markdown
}

impl MessagePart {
    /// 用于索引的文本。`None` 表示这部分**不进索引**。
    #[must_use]
    pub fn index_text(&self) -> Option<String> {
        match self {
            Self::Text { text, .. } => Some(text.clone()),
            Self::Step { title, tool, .. } => Some(format!("[步骤] {title} {tool}")),
            Self::Card { card } => Some(format!("[卡片] {} {}", card.title, card.body)),
            Self::Attachment { attachment } => Some(format!("[附件] {}", attachment.name)),
            // 审批状态易变、纯过程噪声：进索引只会让"搜索'同意'"命中一堆历史弹窗。
            // 需要审计时应查审批表，而不是全文索引。
            Self::Approval { .. } => None,
        }
    }
}

/// 一条会话消息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub message_id: MessageId,
    pub conversation_id: ConversationId,
    pub role: MessageRole,
    pub state: MessageState,
    pub parts: Vec<MessagePart>,
    /// 生成这条回复的 Run（用户消息为 `None`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<RunId>,
    pub created_at: Timestamp,
    /// 乐观并发用的版本号，从 1 开始。
    pub revision: u64,
}

impl Message {
    /// 构造一条消息。
    ///
    /// 不在构造期做校验：调用方可能先建一条 `Streaming` 的空消息占位，随后追加 part。
    /// 校验发生在**落库前**（[`Message::validate`]）。
    #[must_use]
    pub fn new(
        message_id: MessageId,
        conversation_id: ConversationId,
        role: MessageRole,
        created_at: Timestamp,
    ) -> Self {
        Self {
            message_id,
            conversation_id,
            role,
            state: MessageState::Streaming,
            parts: Vec::new(),
            run_id: None,
            created_at,
            revision: 1,
        }
    }

    /// 追加一个 part。超过 [`MAX_PARTS`] 时返回错误而不是静默丢弃。
    ///
    /// # Errors
    ///
    /// 已达上限时返回 [`DomainError::InvalidMessage`]。
    pub fn push_part(&mut self, part: MessagePart) -> Result<(), DomainError> {
        if self.parts.len() >= MAX_PARTS {
            return Err(DomainError::InvalidMessage("消息的 part 数量超过上限"));
        }
        self.parts.push(part);
        Ok(())
    }

    /// 结构校验。落库前必须调用。
    ///
    /// 规则（顺序固定，便于测试稳定）：
    /// 1. 至少有一个 part；
    /// 2. part 数量不超过 [`MAX_PARTS`]；
    /// 3. 文本 part 去空白后非空，且单条不超过 [`MAX_TEXT_CHARS`]；
    /// 4. 所有文本合计不超过 [`MAX_TOTAL_TEXT_CHARS`]；
    /// 5. `Step.tool`、`Card.title`、`Attachment.name` 非空（它们是索引与渲染的必要字段）。
    ///
    /// # Errors
    ///
    /// 违反上述任一条时返回 [`DomainError::InvalidMessage`]。
    pub fn validate(&self) -> Result<(), DomainError> {
        if self.parts.is_empty() {
            return Err(DomainError::InvalidMessage("消息至少需要一个 part"));
        }
        if self.parts.len() > MAX_PARTS {
            return Err(DomainError::InvalidMessage("消息的 part 数量超过上限"));
        }

        let mut total = 0_usize;
        for part in &self.parts {
            match part {
                MessagePart::Text { text, .. } => {
                    if text.trim().is_empty() {
                        return Err(DomainError::InvalidMessage("文本 part 不能为空"));
                    }
                    let chars = text.chars().count();
                    if chars > MAX_TEXT_CHARS {
                        return Err(DomainError::InvalidMessage("单个文本 part 超过长度上限"));
                    }
                    total += chars;
                }
                MessagePart::Step { tool, .. } => {
                    if tool.trim().is_empty() {
                        return Err(DomainError::InvalidMessage("步骤 part 缺少工具名"));
                    }
                }
                MessagePart::Approval { grant_id, name, .. } => {
                    if grant_id.trim().is_empty() || name.trim().is_empty() {
                        return Err(DomainError::InvalidMessage("审批 part 缺少标识或动作名"));
                    }
                }
                MessagePart::Card { card } => {
                    if card.kind.trim().is_empty() || card.title.trim().is_empty() {
                        return Err(DomainError::InvalidMessage("卡片 part 缺少 kind 或标题"));
                    }
                }
                MessagePart::Attachment { attachment } => {
                    if attachment.name.trim().is_empty() {
                        return Err(DomainError::InvalidMessage("附件 part 缺少文件名"));
                    }
                }
            }
        }
        if total > MAX_TOTAL_TEXT_CHARS {
            return Err(DomainError::InvalidMessage("消息文本总量超过上限"));
        }
        Ok(())
    }

    /// 纯文本投影：只拼 `Text` part。
    ///
    /// 用于老前端、日志与"复制这段"这类只认文本的地方。**不要**用它做索引——
    /// 索引要的是 [`Message::search_projection`]，它包含步骤与卡片。
    #[must_use]
    pub fn plain_text(&self) -> String {
        self.parts
            .iter()
            .filter_map(|part| match part {
                MessagePart::Text { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// 索引投影：正文 + 步骤 + 卡片 + 附件，按出现顺序用换行连接。
    ///
    /// 这个字符串就是 `messages.text` 列存的内容（列名不变，语义从"正文"改成
    /// "可检索投影"）。审批不进去，见 [`MessagePart::index_text`] 的说明。
    #[must_use]
    pub fn search_projection(&self) -> String {
        search_projection(&self.parts)
    }
}

/// 把 parts 投影成可检索文本。
///
/// 独立成自由函数是为了能直接单测"投影规则"，不必构造一整条 Message。
#[must_use]
pub fn search_projection(parts: &[MessagePart]) -> String {
    parts
        .iter()
        .filter_map(MessagePart::index_text)
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_message() -> Message {
        let mut message = Message::new(
            MessageId::new(),
            ConversationId::new(),
            MessageRole::Assistant,
            Timestamp::from_millis(1_796_340_000_000),
        );
        message
            .push_part(MessagePart::Text {
                text: "我看了今天的日程。".to_owned(),
                format: TextFormat::Markdown,
            })
            .unwrap();
        message
            .push_part(MessagePart::Step {
                title: "查看今天的日程".to_owned(),
                tool: "agenda.query".to_owned(),
                status: StepStatus::Completed,
            })
            .unwrap();
        message
            .push_part(MessagePart::Card {
                card: CardPayload {
                    kind: "agenda_item".to_owned(),
                    title: "10:00 课表".to_owned(),
                    body: "计算机网络 3-401".to_owned(),
                    route: Some("/agenda/today".to_owned()),
                },
            })
            .unwrap();
        message
            .push_part(MessagePart::Approval {
                grant_id: "grt_1".to_owned(),
                name: "写入专注记录".to_owned(),
                risk: RiskLevel::WritesOwnData,
                state: ApprovalState::Pending,
            })
            .unwrap();
        message
            .push_part(MessagePart::Attachment {
                attachment: AttachmentMeta {
                    kind: AttachmentKind::File,
                    name: "课表.pdf".to_owned(),
                    size: 1024,
                },
            })
            .unwrap();
        message
    }

    #[test]
    fn parts_use_kind_as_the_discriminant() {
        let json = serde_json::to_value(MessagePart::Text {
            text: "hi".to_owned(),
            format: TextFormat::Plain,
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "text", "text": "hi", "format": "plain"})
        );

        let round: MessagePart = serde_json::from_value(json).unwrap();
        assert_eq!(
            round,
            MessagePart::Text {
                text: "hi".to_owned(),
                format: TextFormat::Plain
            }
        );

        // text 的 format 缺省为 markdown：老端不写这个字段也要能读。
        let defaulted: MessagePart =
            serde_json::from_value(serde_json::json!({"kind": "text", "text": "x"})).unwrap();
        assert_eq!(
            defaulted,
            MessagePart::Text {
                text: "x".to_owned(),
                format: TextFormat::Markdown
            }
        );
    }

    #[test]
    fn message_round_trips_with_all_part_kinds() {
        let message = sample_message();
        let json = serde_json::to_value(&message).unwrap();
        assert_eq!(json["role"], "assistant");
        assert_eq!(json["state"], "streaming");
        assert_eq!(json["parts"].as_array().unwrap().len(), 5);
        let back: Message = serde_json::from_value(json).unwrap();
        assert_eq!(back, message);
    }

    #[test]
    fn search_projection_covers_steps_cards_and_attachments_but_not_approvals() {
        let message = sample_message();
        let indexed = message.search_projection();
        assert!(indexed.contains("我看了今天的日程。"), "正文必须进索引");
        assert!(
            indexed.contains("[步骤] 查看今天的日程 agenda.query"),
            "步骤必须进索引"
        );
        assert!(
            indexed.contains("[卡片] 10:00 课表 计算机网络 3-401"),
            "卡片必须进索引"
        );
        assert!(indexed.contains("[附件] 课表.pdf"), "附件必须进索引");
        assert!(
            !indexed.contains("写入专注记录"),
            "审批不进索引（状态易变，是过程噪声）"
        );
    }

    #[test]
    fn plain_text_only_joins_text_parts() {
        let message = sample_message();
        assert_eq!(message.plain_text(), "我看了今天的日程。");
    }

    #[test]
    fn empty_message_is_invalid() {
        let message = Message::new(
            MessageId::new(),
            ConversationId::new(),
            MessageRole::Assistant,
            Timestamp::from_millis(0),
        );
        assert!(matches!(
            message.validate(),
            Err(DomainError::InvalidMessage("消息至少需要一个 part"))
        ));
    }

    #[test]
    fn blank_text_part_is_invalid() {
        let mut message = sample_message();
        message.parts.clear();
        message
            .push_part(MessagePart::Text {
                text: "   \n".to_owned(),
                format: TextFormat::Plain,
            })
            .unwrap();
        assert!(message.validate().is_err());
    }

    #[test]
    fn oversized_text_is_rejected_before_it_reaches_storage() {
        let mut message = sample_message();
        message.parts.clear();
        message
            .push_part(MessagePart::Text {
                text: "字".repeat(MAX_TEXT_CHARS + 1),
                format: TextFormat::Plain,
            })
            .unwrap();
        assert!(matches!(
            message.validate(),
            Err(DomainError::InvalidMessage("单个文本 part 超过长度上限"))
        ));
    }

    #[test]
    fn push_part_stops_at_the_limit() {
        let mut message = sample_message();
        message.parts.clear();
        for _ in 0..MAX_PARTS {
            message
                .push_part(MessagePart::Attachment {
                    attachment: AttachmentMeta {
                        kind: AttachmentKind::File,
                        name: "a.txt".to_owned(),
                        size: 1,
                    },
                })
                .unwrap();
        }
        assert!(
            message
                .push_part(MessagePart::Attachment {
                    attachment: AttachmentMeta {
                        kind: AttachmentKind::File,
                        name: "b.txt".to_owned(),
                        size: 1,
                    },
                })
                .is_err()
        );
    }

    #[test]
    fn states_report_terminality() {
        assert!(!MessageState::Streaming.is_terminal());
        for state in [
            MessageState::Final,
            MessageState::Failed,
            MessageState::Stopped,
        ] {
            assert!(state.is_terminal(), "{state:?} 必须是终态");
        }
    }
}
