//! 工具执行：注册表、参数校验、风险分级与一次性审批。
//!
//! # 本模块做到哪一步
//!
//! 服务端的 `ai_runs` 仍然是 `not_implemented`（没有模型、没有 HTTP 入口），所以这里只做到
//! **「工具可以被执行」**：谁去调用它（模型、命令面板、脚本、定时任务）不在本模块范围内。
//! 一旦有了模型，它拿到的就是 [`ToolRegistry::specs`] 这份清单，调用走 [`ToolRegistry::call`]。
//!
//! [`FocusRecordPort`] 目前**只有测试实现**（`tools` 模块的 `MemoryPort`）：服务端接
//! `CommandService` 的那一层要等 AI 路由落地再写，现在写出来没有任何调用方。工具自身
//! 的正确性（参数校验、时间窗、分钟换算、审批门禁）与存储无关，所以先用内存端口锁住。
//!
//! # 三条纪律
//!
//! 1. **风险分级决定门禁**：只读工具直接执行；写自己数据的工具要一次性审批令牌
//!    （复用 [`crate::approval`]，令牌绑定账号 + 设备 + 工具名 + 参数摘要）；破坏性动作在
//!    本层没有白名单，任何工具都不该以它发布。
//! 2. **参数在工具里校验，不在注册表里猜**：注册表只负责「工具存在 + 参数摘要匹配审批」。
//!    让注册表理解每个参数的含义，等于把十种 schema 硬塞进一个函数。
//! 3. **返回值必须是 JSON 对象**：模型与脚本按字段读，返回一个裸数组或字符串会让它们
//!    各自去猜形状。工具自己负责把它整理成对象。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde_json::{Value, json};

use crate::approval::{ApprovalGrant, StandingTable, digest_parameters};
use crate::error::AgentError;

/// 一颗专注最短/最长（与 `rein_domain::focus` 的记录口径一致）。
const MIN_RECORD_MS: i64 = 1_000;
const MAX_RECORD_MS: i64 = 4 * 60 * 60 * 1_000;
const MS_PER_MINUTE: i64 = 60_000;

/// 工具的风险等级。
///
/// 只有 [`ToolRisk::ReadOnly`] 免审批。`WritesOwnData` 会改用户自己的数据（可撤销、可修正），
/// `Destructive` 覆盖不可逆动作（删除、发送、发布、购买）——后者在本层**没有**放行路径，
/// 必须由调用方走专门的确认流程，而不是「有令牌就执行」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolRisk {
    ReadOnly,
    WritesOwnData,
    Destructive,
}

impl ToolRisk {
    /// 是否需要一次性审批令牌。
    #[must_use]
    pub const fn needs_approval(self) -> bool {
        !matches!(self, Self::ReadOnly)
    }

    /// 稳定的字符串标识（进 `specs` 给模型看）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::WritesOwnData => "writes_own_data",
            Self::Destructive => "destructive",
        }
    }
}

/// 工具的静态说明。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolSpec {
    /// 线上名，形如 `focus.list_records`。也是审批的 `action_hash`。
    pub name: &'static str,
    /// 一句话说明（做什么、返回什么）。
    pub summary: &'static str,
    pub risk: ToolRisk,
    /// 参数声明（名字 + 类型），供模型生成参数使用；真正的校验在工具内部。
    pub parameters: &'static [ToolParam],
}

/// 一次工具调用。
#[derive(Debug, Clone, PartialEq)]
pub struct ToolCall {
    pub name: String,
    pub arguments: Value,
}

impl ToolCall {
    /// 构造一次调用。
    #[must_use]
    pub fn new(name: impl Into<String>, arguments: Value) -> Self {
        Self {
            name: name.into(),
            arguments,
        }
    }
}

/// 执行上下文：调用方身份 + 时刻 + 本次执行可用的数据端口。
///
/// 端口是 `Option` 而不是必填：同一份注册表要给多个入口共用（有的入口只读记忆，不碰专注），
/// 缺失的端口在**用到它的工具**里报 [`AgentError::ToolPortMissing`]，而不是让注册表拒绝启动。
pub struct ToolContext<'a> {
    pub account_id: AccountId,
    pub device_id: DeviceId,
    pub now: Timestamp,
    pub focus: Option<&'a dyn FocusRecordPort>,
    /// 记事端口。`None` 表示这台机器上没有可写的位置（工具会明确报错，
    /// 而不是"假装存下来了"）。
    pub notes: Option<&'a dyn NotesPort>,
    /// 日程读取端口。`None` 时 `agenda.list_day` 会明确报"不可用"。
    pub agenda: Option<&'a dyn AgendaPort>,
    /// 日程写入端口。`None` 时 `agenda.add_item` 会明确报"不可用"。
    pub agenda_write: Option<&'a dyn AgendaWritePort>,
    /// 用户画像写入端口。`None` 时 `profile.remember` 会明确报"不可用"。
    pub profile: Option<&'a dyn ProfilePort>,
    /// 长期记忆检索端口（`search_memory` 工具用）。`None` 时工具明确报"不可用"。
    pub memory_search: Option<&'a dyn MemorySearchPort>,
}

/// 参数的类型。
///
/// # 为什么必须给出类型
///
/// 早期实现把所有参数都声明成 `string`（最省事），结果模型发来的数字是 `"3"`，
/// 而工具里 `as_i64()` 拿到 `None`、静默退回默认值——日程被写到了**今天上午九点**。
/// 模型自己发现了这个错并如实报告，但用户看到的是"AI 又说错话了"。
///
/// 类型声明不是给工具校验用的，是给**模型**用的：它按 schema 生成参数，
/// schema 说字符串，它就给字符串。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParamKind {
    /// 文本。
    Text,
    /// 整数。
    Integer,
    /// 小数（例如 15.5 表示下午三点半）。
    Number,
    /// 布尔。
    Boolean,
}

impl ParamKind {
    /// JSON Schema 里的类型名。
    #[must_use]
    pub const fn json_type(self) -> &'static str {
        match self {
            Self::Text => "string",
            Self::Integer => "integer",
            Self::Number => "number",
            Self::Boolean => "boolean",
        }
    }
}

/// 一个参数声明。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToolParam {
    /// 参数名。
    pub name: &'static str,
    /// 类型。
    pub kind: ParamKind,
}

/// 便捷构造：文本参数。
#[must_use]
pub const fn text_param(name: &'static str) -> ToolParam {
    ToolParam {
        name,
        kind: ParamKind::Text,
    }
}

/// 便捷构造：整数参数。
#[must_use]
pub const fn int_param(name: &'static str) -> ToolParam {
    ToolParam {
        name,
        kind: ParamKind::Integer,
    }
}

/// 便捷构造：小数参数。
#[must_use]
pub const fn number_param(name: &'static str) -> ToolParam {
    ToolParam {
        name,
        kind: ParamKind::Number,
    }
}
/// 时间区间参数。
const RANGE_PARAMS: &[ToolParam] = &[int_param("from_ms"), int_param("to_ms")];

/// 记录参数。
const RECORD_PARAMS: &[ToolParam] = &[int_param("started_at_ms"), int_param("ended_at_ms")];

/// 目标循环报告工具的参数。
const GOAL_PARAMS: &[ToolParam] = &[
    text_param("action"),
    text_param("summary"),
    text_param("reason"),
];

/// 画像写入工具的参数。
const PROFILE_REMEMBER_PARAMS: &[ToolParam] = &[text_param("text")];

/// 一个可执行工具。
pub trait Tool {
    /// 静态说明。
    fn spec(&self) -> ToolSpec;
    /// 执行。参数与业务校验都在这里，失败返回结构化错误。
    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError>;
}

/// 一次工具调用的结果。
#[derive(Debug, Clone, PartialEq)]
pub struct ToolOutcome {
    /// 工具返回的结构化值。
    pub value: serde_json::Value,
    /// 这次调用是否由"账号级放行"自动批准（`false` 表示走了人工令牌）。
    ///
    /// 审计日志与设置页都靠它区分"用户点的"和"放行规则替他点的"。
    pub auto_approved: bool,
}

/// 工具注册表。
#[derive(Default)]
pub struct ToolRegistry {
    tools: BTreeMap<&'static str, Box<dyn Tool + Send + Sync>>,
}

// `ToolContext` 里有 `&dyn FocusRecordPort`，`ToolRegistry` 里有 `Box<dyn Tool + Send + Sync>`：
// 两者都无法 derive Debug（trait object 不保证实现）。手写一个只打印**可序列化部分**
// 的实现，既满足 lint，也避免把端口内部状态写进日志。
impl std::fmt::Debug for ToolContext<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ToolContext")
            .field("account_id", &self.account_id)
            .field("device_id", &self.device_id)
            .field("now", &self.now)
            .field("focus", &self.focus.map(|_| "<port>"))
            .finish()
    }
}

impl std::fmt::Debug for ToolRegistry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ToolRegistry")
            .field("tools", &self.tools.keys().collect::<Vec<_>>())
            .finish()
    }
}

impl ToolRegistry {
    /// 空注册表。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 注册一个工具；同名拒绝（见 [`AgentError::DuplicateTool`]）。
    pub fn register(&mut self, tool: Box<dyn Tool + Send + Sync>) -> Result<(), AgentError> {
        let spec = tool.spec();
        if self.tools.contains_key(spec.name) {
            return Err(AgentError::DuplicateTool { name: spec.name });
        }
        self.tools.insert(spec.name, tool);
        Ok(())
    }

    /// 全部工具的说明（给模型看的清单，按名排序）。
    #[must_use]
    pub fn specs(&self) -> Vec<ToolSpec> {
        self.tools.values().map(|tool| tool.spec()).collect()
    }

    /// 执行一次调用。
    ///
    /// 顺序固定：**存在性 → 审批 → 执行**。先查存在性，避免用审批令牌去试探有哪些工具；
    /// 审批在执之前消费，令牌因此一次性（重放会拿到 `ApprovalAlreadyUsed`）。
    pub fn call(
        &self,
        call: &ToolCall,
        ctx: &ToolContext<'_>,
        approval: Option<&mut ApprovalGrant>,
    ) -> Result<Value, AgentError> {
        let Some(tool) = self.tools.get(call.name.as_str()) else {
            return Err(AgentError::UnknownTool {
                name: call.name.clone(),
            });
        };
        let spec = tool.spec();
        if spec.risk.needs_approval() {
            let Some(grant) = approval else {
                return Err(AgentError::ApprovalRequired { tool: spec.name });
            };
            // 动作 = 工具名，参数摘要 = 规范化后的参数：令牌只对这一份参数、这一个工具有效。
            grant.consume(
                ctx.account_id,
                ctx.now,
                ctx.device_id,
                spec.name,
                &digest_parameters(&call.arguments),
            )?;
        }
        tool.execute(&call.arguments, ctx)
    }

    /// 带「账号级放行」的调用。
    ///
    /// 与 [`ToolRegistry::call`] 的区别只有审批这一段：
    ///
    /// - 工具在 [`StandingTable`] 里被放行 → 服务端**自动签发**一张绑定当前设备与当前
    ///   参数的一次性令牌并立即消费，执行路径与人工审批完全相同；
    /// - 未放行 → 退回人工令牌（`approval` 参数），没有令牌就 `ApprovalRequired`。
    ///
    /// # 这个设计放大了什么
    ///
    /// 用户点过「以后都不用问」之后，**同一个工具的任何参数都会被自动放行**，包括
    /// `Destructive`（删除/发送）——这是产品明确要的语义，不是疏漏。兜底靠三件事：
    /// 撤销即时生效（[`StandingTable::revoke`]）、审计日志（返回值里的 `auto_approved`）、
    /// 以及设置页能列出"哪些工具已放行"（[`StandingTable::active_for`]）。
    ///
    /// # 保留的一条底线
    ///
    /// 自动签发的令牌**仍然绑定当前参数摘要**。它不改变"放行判断"，但它保证了
    /// 审计记录里能查到"这一次到底做了什么"，也能防止令牌被挪用到另一组参数上。
    ///
    /// # Errors
    ///
    /// - 工具不存在：[`AgentError::UnknownTool`]；
    /// - 需要审批且没有任何可用凭据：[`AgentError::ApprovalRequired`]；
    /// - 令牌校验失败：[`AgentError::ApprovalExpired`] / [`AgentError::ActionDenied`] 等（沿用 `consume` 的语义）。
    pub fn call_with_standing(
        &self,
        call: &ToolCall,
        ctx: &ToolContext<'_>,
        standing: &StandingTable,
        approval: Option<&mut ApprovalGrant>,
    ) -> Result<ToolOutcome, AgentError> {
        let Some(tool) = self.tools.get(call.name.as_str()) else {
            return Err(AgentError::UnknownTool {
                name: call.name.clone(),
            });
        };
        let spec = tool.spec();
        let mut auto_approved = false;

        if spec.risk.needs_approval() {
            if standing.allows(ctx.account_id, spec.name) {
                // 命中账号级放行：签一张当前设备 + 当前参数的令牌，**立刻消费**。
                // 这样"账号级"只活在策略层，执行层看到的仍然是一次性令牌。
                let mut grant = ApprovalGrant::issue(
                    ctx.account_id,
                    ctx.device_id,
                    spec.name,
                    &call.arguments,
                    ctx.account_id,
                    ctx.now,
                );
                grant.consume(
                    ctx.account_id,
                    ctx.now,
                    ctx.device_id,
                    spec.name,
                    &digest_parameters(&call.arguments),
                )?;
                auto_approved = true;
            } else {
                let Some(grant) = approval else {
                    return Err(AgentError::ApprovalRequired { tool: spec.name });
                };
                grant.consume(
                    ctx.account_id,
                    ctx.now,
                    ctx.device_id,
                    spec.name,
                    &digest_parameters(&call.arguments),
                )?;
            }
        }

        let value = tool.execute(&call.arguments, ctx)?;
        Ok(ToolOutcome {
            value,
            auto_approved,
        })
    }

    /// 给模型看的工具清单（名称 + 说明 + 参数名）。
    ///
    /// 只暴露**已注册**的工具：注册表就是"这台机器现在真能执行什么"的唯一事实，
    /// 给模型一个执行不了的工具，等于诱导它提出必然失败的方案。
    #[must_use]
    pub fn prompts(&self) -> Vec<crate::worker::ToolPrompt> {
        self.tools
            .values()
            .map(|tool| {
                let spec = tool.spec();
                crate::worker::ToolPrompt {
                    name: spec.name.to_owned(),
                    summary: spec.summary.to_owned(),
                    parameters: spec
                        .parameters
                        .iter()
                        .map(|p| (p.name.to_owned(), p.kind.json_type()))
                        .collect(),
                }
            })
            .collect()
    }

    /// 工具的风险等级（线上词汇）。
    ///
    /// 供审批请求与审计使用：界面要按风险决定提示的强度，
    /// 而"删除类"和"写笔记"不该共用一句提示。
    #[must_use]
    pub fn risk_of(&self, name: &str) -> Option<&'static str> {
        self.tools.get(name).map(|tool| match tool.spec().risk {
            ToolRisk::ReadOnly => "read_only",
            ToolRisk::WritesOwnData => "writes_own_data",
            ToolRisk::Destructive => "destructive",
        })
    }
    /// 工具的一句话说明（步骤行的标题用它）。
    #[must_use]
    pub fn summary_of(&self, name: &str) -> Option<String> {
        self.tools
            .get(name)
            .map(|tool| tool.spec().summary.to_owned())
    }

    /// 某个工具是否需要审批（供界面判断"这一轮会不会弹窗"）。
    #[must_use]
    pub fn needs_approval(&self, name: &str) -> Option<bool> {
        self.tools
            .get(name)
            .map(|tool| tool.spec().risk.needs_approval())
    }
}

/* ───────────────────────── 专注工具的端口 ───────────────────────── */

/// 一条专注记录（读侧）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusRecordEntry {
    pub id: String,
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
    pub title: String,
    pub aborted: bool,
}

/// 补记一段专注（写侧）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FocusRecordDraft {
    pub account_id: AccountId,
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
}

/// 专注记录的读写端口。
///
/// 由应用层实现（服务端接 `CommandService`，客户端接本地库）。放在 trait 后面，是为了让
/// 工具本身可以脱离数据库单测——工具的正确性（参数校验、时间窗、标题口径）与存储无关。
/// 一条日程（工具返回给模型的形状）。
///
/// 刻意只给"模型能讲清楚"的字段：标题、起止、是否全天、状态。
/// 把 `AgendaItem` 整个丢给模型只会浪费 token，还会诱导它复述内部字段名。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgendaEntry {
    /// 标题。
    pub title: String,
    /// 开始（Unix 毫秒）。
    pub start_ms: i64,
    /// 结束（Unix 毫秒）。
    pub end_ms: i64,
    /// 是否全天。
    pub all_day: bool,
    /// 状态（`scheduled` / `done` / `cancelled` 之类）。
    pub status: String,
}

/// 日程读取端口。
///
/// 只读：AI 要能回答"我今天有什么安排"，这需要真实数据。
/// 写入走的是另一条路（命令 + 审批），不在这个端口里。
pub trait AgendaPort: Send + Sync {
    /// 取时间区间内的条目，按开始时间升序。
    ///
    /// # Errors
    ///
    /// 读不出来时返回可读错误（**不要**返回空列表：那会让模型告诉用户"你今天没有安排"，
    /// 把一次读取失败伪装成事实）。
    fn list_between(
        &self,
        account_id: AccountId,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<AgendaEntry>, AgentError>;
}

/// 日程写入端口。
///
/// # 为什么写和读分开
///
/// 读是只读工具，随时可用；写需要审批、需要 revision、需要幂等键——两者走完全不同的路径。
/// 硬塞进一个端口只会让"只读工具也要拿到写权限"变成事实。
pub trait AgendaWritePort: Send + Sync {
    /// 新增一个条目，返回条目 ID。
    ///
    /// # Errors
    ///
    /// 写不进去时返回可读错误。**必须**如实返回：告诉用户"加好了"但日历里没有，
    /// 比当场失败严重得多。
    fn add_item(
        &self,
        account_id: AccountId,
        title: &str,
        start_ms: i64,
        end_ms: i64,
    ) -> Result<String, AgentError>;
}

/// 用户画像写入端口。
///
/// 画像与记忆分开：画像是每次聊天都会完整注入的个人资料，`profile.remember`
/// 把模型从用户那里得知的稳定事实追加进去，而不是塞进可被检索裁掉的记忆。
pub trait ProfilePort: Send + Sync {
    /// 追加一条用户事实到画像，返回写入后的条目（或已有的相同条目）。
    fn append(&self, account_id: AccountId, text: &str) -> Result<String, AgentError>;
}

/// 长期记忆按需检索端口：由宿主（服务端 `MemoryStore` 或本机存储）实现。
///
/// 实现方必须只返回当前账号可见的记忆，并使用**宽松 Top-K** 语义检索（不套预注入的 0.45 严死线）。
pub trait MemorySearchPort: Send + Sync {
    /// 检索与 `query` 相关的长期记忆，最多 `limit` 条（已夹在 1..=20）。
    fn search(
        &self,
        account_id: AccountId,
        query: &str,
        limit: usize,
    ) -> Result<Vec<crate::memory_select::MemoryMatch>, AgentError>;
}

/// 新增一个日程。
///
/// 它是第一个**真正修改用户数据的日程工具**，因此走审批：`WritesOwnData`。
/// 参数刻意不含绝对日期：模型算日期经常出错，`day_offset` 由它给相对值、由我们换算。
/// `agenda.add_item` 的参数声明。
///
/// `start_hour` 是 **`Number`**（不是 `Integer`）：用户会说"下午三点半"，
/// 模型需要能给出 15.5。声明成整数会逼它四舍五入或干脆给个错的值。
const ADD_AGENDA_PARAMS: &[ToolParam] = &[
    text_param("title"),
    int_param("day_offset"),
    number_param("start_hour"),
    int_param("duration_minutes"),
];

#[derive(Debug)]
pub struct AddAgendaItemTool;

impl Tool for AddAgendaItemTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "agenda.add_item",
            summary: "给用户加一条日程（用户说帮我加个会、明天三点提醒我时使用）；会修改数据，需要用户同意",
            risk: ToolRisk::WritesOwnData,
            parameters: ADD_AGENDA_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let port = ctx
            .agenda_write
            .ok_or(AgentError::ToolUnavailable("agenda.add_item"))?;
        let title = arguments
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or(AgentError::InvalidQuery("agenda.add_item 需要非空的 title"))?;
        let day_offset = arguments
            .get("day_offset")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let start_hour = arguments
            .get("start_hour")
            .and_then(Value::as_f64)
            .unwrap_or(9.0);
        let duration_minutes = arguments
            .get("duration_minutes")
            .and_then(Value::as_i64)
            .unwrap_or(60);
        if !(0.0..24.0).contains(&start_hour) {
            return Err(AgentError::InvalidQuery("start_hour 必须在 0..24 之间"));
        }
        if !(5..=24 * 60).contains(&duration_minutes) {
            return Err(AgentError::InvalidQuery(
                "duration_minutes 必须在 5..1440 之间",
            ));
        }

        let (day_from_ms, _) = day_bounds(ctx.now.as_millis(), day_offset)?;
        let start_ms = day_from_ms + (start_hour * 3_600_000.0) as i64;
        let end_ms = start_ms + duration_minutes * 60_000;
        let item_id = port.add_item(ctx.account_id, title, start_ms, end_ms)?;
        Ok(serde_json::json!({
            "item_id": item_id,
            "title": title,
            "start_ms": start_ms,
            "end_ms": end_ms,
        }))
    }
}
/// 查询某一天的日程。
/// `agenda.list_day` 的参数声明。
const LIST_DAY_PARAMS: &[ToolParam] = &[int_param("day_offset")];

#[derive(Debug)]
pub struct ListAgendaDayTool;

impl Tool for ListAgendaDayTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "agenda.list_day",
            summary: "查询某一天的日程安排（默认今天）；用户问今天/明天/某天有什么安排时使用",
            risk: ToolRisk::ReadOnly,
            parameters: LIST_DAY_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let port = ctx
            .agenda
            .ok_or(AgentError::ToolUnavailable("agenda.list_day"))?;
        // 相对今天的天偏移：0=今天，1=明天，-1=昨天。用偏移而不是绝对日期，
        // 是因为模型算日期经常出错，而"明天"换算成 +1 天永远是对的。
        let offset = arguments
            .get("day_offset")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let (from_ms, to_ms) = day_bounds(ctx.now.as_millis(), offset)?;
        let entries = port.list_between(ctx.account_id, from_ms, to_ms)?;
        let items: Vec<Value> = entries
            .into_iter()
            .map(|entry| {
                serde_json::json!({
                    "title": entry.title,
                    "start_ms": entry.start_ms,
                    "end_ms": entry.end_ms,
                    "all_day": entry.all_day,
                    "status": entry.status,
                })
            })
            .collect();
        Ok(serde_json::json!({
            "from_ms": from_ms,
            "to_ms": to_ms,
            "count": items.len(),
            "items": items,
        }))
    }
}

/// 一天的时间边界（本地时区，Unix 毫秒）。
///
/// 固定 +8：本产品的主要用户群在这里。真正的多时区需要账号级设置，
/// 而"猜一个时区"比"永远用 +8 并写清楚"更糟。
fn day_bounds(now_ms: i64, offset_days: i64) -> Result<(i64, i64), AgentError> {
    const DAY_MS: i64 = 24 * 60 * 60 * 1000;
    const OFFSET_MS: i64 = 8 * 60 * 60 * 1000;
    if !(-365..=365).contains(&offset_days) {
        return Err(AgentError::InvalidQuery(
            "day_offset 必须在 -365..=365 之间",
        ));
    }
    let local = now_ms + OFFSET_MS + offset_days * DAY_MS;
    let day_start_local = local - local.rem_euclid(DAY_MS);
    let from = day_start_local - OFFSET_MS;
    Ok((from, from + DAY_MS))
}
/// 记事端口：AI 把用户让它记下的东西写到一个持久位置。
///
/// 为什么单独一个端口而不是让工具直接写文件：工具是「纯逻辑 + 端口」，
/// 文件位置、编码、权限都属于运行环境。端口的另一个好处是测试可以不碰磁盘。
pub trait NotesPort: Send + Sync {
    /// 追加一条笔记，返回它的稳定标识（用于告诉用户"记在第几条"）。
    ///
    /// # Errors
    ///
    /// 写不进去时返回可读错误。**不要**吞掉：用户以为记下了、实际丢了，是最糟的结果。
    fn append(
        &self,
        account_id: AccountId,
        text: &str,
        now: Timestamp,
    ) -> Result<String, AgentError>;
}

/// 写一条笔记。
///
/// 它是**第一个需要审批的写工具**，也是"账号级放行"和审批链路的最小验证对象：
/// 参数只有一个 `text`，误操作的影响面清楚。
/// `notes.save` 的参数声明。
const SAVE_NOTE_PARAMS: &[ToolParam] = &[text_param("text")];

#[derive(Debug)]
pub struct SaveNoteTool;

impl Tool for SaveNoteTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "notes.save",
            summary: "把用户让你记下的内容写进笔记（用户说记一下、备忘时使用）",
            risk: ToolRisk::WritesOwnData,
            parameters: SAVE_NOTE_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let text = arguments
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or(AgentError::InvalidQuery("notes.save 需要非空的 text 参数"))?;
        // 没有可写位置时**明确失败**：假装记下来会让用户以为事情办完了。
        let port = ctx.notes.ok_or(AgentError::ToolUnavailable("notes.save"))?;
        let note_id = port.append(ctx.account_id, text, ctx.now)?;
        Ok(serde_json::json!({ "note_id": note_id, "chars": text.chars().count() }))
    }
}
pub trait FocusRecordPort {
    /// 列出时间窗内的专注记录（含端点）。
    fn list(
        &self,
        account_id: AccountId,
        from: Timestamp,
        to: Timestamp,
    ) -> Result<Vec<FocusRecordEntry>, AgentError>;

    /// 写入一段补记，返回新记录的 ID。
    fn save(&self, draft: FocusRecordDraft) -> Result<FocusRecordEntry, AgentError>;
}

/* ───────────────────────── 两个专注工具 ───────────────────────── */

/// `focus.list_records`：只读。
struct ListFocusRecords;

impl Tool for ListFocusRecords {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "focus.list_records",
            summary: "按时间窗列出专注记录（标题、起止、是否中途停下）",
            risk: ToolRisk::ReadOnly,
            parameters: RANGE_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let port = ctx.focus.ok_or(AgentError::ToolPortMissing {
            tool: self.spec().name,
        })?;
        let from = integer_field(arguments, "from_ms", self.spec().name)?;
        let to = integer_field(arguments, "to_ms", self.spec().name)?;
        if to <= from {
            return Err(AgentError::InvalidToolArguments {
                tool: self.spec().name,
                reason: "to_ms 必须大于 from_ms",
            });
        }
        let records = port.list(
            ctx.account_id,
            Timestamp::from_millis(from),
            Timestamp::from_millis(to),
        )?;
        Ok(json!({
            "count": records.len(),
            // 分钟数在工具里算好：让模型自己拿毫秒相减，它一定会算错。
            "records": records
                .into_iter()
                .map(|record| json!({
                    "id": record.id,
                    "started_at_ms": record.started_at.as_millis(),
                    "ended_at_ms": record.ended_at.as_millis(),
                    "minutes": minutes(record.ended_at.as_millis() - record.started_at.as_millis()),
                    "title": record.title,
                    "aborted": record.aborted,
                }))
                .collect::<Vec<_>>(),
        }))
    }
}

/// `focus.save_record`：写自己数据，需一次性审批。
struct SaveFocusRecord;

impl Tool for SaveFocusRecord {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "focus.save_record",
            summary: "补记一段已经发生过的专注（起止用 UTC 毫秒）",
            risk: ToolRisk::WritesOwnData,
            parameters: RECORD_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let port = ctx.focus.ok_or(AgentError::ToolPortMissing {
            tool: self.spec().name,
        })?;
        let started = integer_field(arguments, "started_at_ms", self.spec().name)?;
        let ended = integer_field(arguments, "ended_at_ms", self.spec().name)?;
        let duration = ended.saturating_sub(started);
        if duration < MIN_RECORD_MS {
            return Err(AgentError::InvalidToolArguments {
                tool: self.spec().name,
                reason: "时长至少 1 秒（更短的不是记录）",
            });
        }
        if duration > MAX_RECORD_MS {
            return Err(AgentError::InvalidToolArguments {
                tool: self.spec().name,
                reason: "时长上限 4 小时（更长的请拆成几段）",
            });
        }
        if ended > ctx.now.as_millis() {
            return Err(AgentError::InvalidToolArguments {
                tool: self.spec().name,
                reason: "结束时刻不能在未来（补记的是已经发生的事）",
            });
        }
        let record = port.save(FocusRecordDraft {
            account_id: ctx.account_id,
            started_at: Timestamp::from_millis(started),
            ended_at: Timestamp::from_millis(ended),
        })?;
        Ok(json!({
            "id": record.id,
            "minutes": minutes(duration),
            "title": record.title,
        }))
    }
}

/// 把两个专注工具注册进一张表。
///
/// 单独给一个函数而不是让调用方自己 `register` 两次：这样「专注工具是哪几个」只有一处
/// 定义，加第三个工具时不会漏掉某个入口。
/// 只读工具：告诉模型"现在几点"。
///
/// 为什么值得单独做一个工具：语言模型不知道当前时间，而"今天/明天/这周"这类词
/// 在日程场景里到处都是。没有它，模型只会凭空编一个日期。
///
/// 它也是**第一个不依赖任何存储端口**的工具，用来把"模型 → 工具 → 结果回灌 → 回答"
/// 这条链跑通：不需要账号数据、不需要网络、不写任何东西。
#[derive(Debug)]
pub struct TimeNowTool;

impl Tool for TimeNowTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "time.now",
            summary: "获取当前时间（Unix 毫秒时间戳）；回答涉及今天/明天/本周时先调用它",
            risk: ToolRisk::ReadOnly,
            parameters: &[],
        }
    }

    fn execute(&self, _arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        Ok(serde_json::json!({
            "now_ms": ctx.now.as_millis(),
            "note": "Unix 毫秒时间戳；向用户展示前请按用户所在时区换算成日期与时间",
        }))
    }
}

/// 目标循环的收尾工具（EffiBuddy `goal` 工具）。
///
/// 它不写任何用户数据，也不具备外部能力；它只是把“目标完成 / 等人处理”这个
/// 宿主级信号交回去。真正的状态变更由服务端在收到结果后执行——与 EffiBuddy
/// 一样，模型不能自己决定循环生死。
#[derive(Debug)]
pub struct GoalTool;

impl Tool for GoalTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "goal",
            summary: "报告当前目标循环的结果：action=finish 只在目标完成并验证后调用；action=blocked 只在必须由用户操作才能继续时调用",
            risk: ToolRisk::ReadOnly,
            parameters: GOAL_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, _ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let action = arguments
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_ascii_lowercase);
        let action = match action.as_deref() {
            Some("finish" | "done" | "complete" | "completed") => "finish",
            Some("blocked" | "error" | "need_help" | "human") => "blocked",
            _ => {
                return Err(AgentError::InvalidToolArguments {
                    tool: "goal",
                    reason: "action 必须是 finish 或 blocked",
                });
            }
        };
        let field = if action == "finish" {
            "summary"
        } else {
            "reason"
        };
        let text = arguments
            .get(field)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or(AgentError::InvalidToolArguments {
                tool: "goal",
                reason: if action == "finish" {
                    "action=finish 需要非空的 summary"
                } else {
                    "action=blocked 需要非空的 reason"
                },
            })?;
        Ok(json!({
            "goal": {
                "action": action,
                "text": text,
            }
        }))
    }
}

/// 让模型把用户明确说出的长期事实写进画像的工具（可选连接器）。
#[derive(Debug)]
pub struct ProfileRememberTool;

impl Tool for ProfileRememberTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "profile.remember",
            summary: "把用户明确说出的长期事实写入用户画像（需要用户确认）；只写姓名、职业、长期偏好、目标等稳定事实，不要写一次性的对话内容",
            risk: ToolRisk::WritesOwnData,
            parameters: PROFILE_REMEMBER_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let text = arguments
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or(AgentError::InvalidToolArguments {
                tool: "profile.remember",
                reason: "缺少非空字符串字段 text",
            })?;
        if text.chars().count() > 500 {
            return Err(AgentError::InvalidToolArguments {
                tool: "profile.remember",
                reason: "text 超过 500 个字符；画像只放稳定的长期事实",
            });
        }
        let port = ctx.profile.ok_or(AgentError::ToolPortMissing {
            tool: "profile.remember",
        })?;
        let remembered = port.append(ctx.account_id, text)?;
        Ok(json!({ "remembered": remembered }))
    }
}

/// 按需检索长期记忆的工具（只读免审批，论文两阶段记忆架构的第二阶段）。
#[derive(Debug)]
pub struct SearchMemoryTool;

/// `search_memory` 参数。
const SEARCH_MEMORY_PARAMS: &[ToolParam] = &[text_param("query"), int_param("limit")];

impl Tool for SearchMemoryTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: "search_memory",
            summary: "按需检索用户长期记忆库（只读、无需确认）。当用户问题可能涉及过去的偏好、经历、过敏禁忌、人物关系等历史事实，而当前上下文/画像中没有相关信息，或自动召回的内容不足时调用；返回宽松 Top-K 候选记忆，由你判断是否与当前问题真正相关",
            risk: ToolRisk::ReadOnly,
            parameters: SEARCH_MEMORY_PARAMS,
        }
    }

    fn execute(&self, arguments: &Value, ctx: &ToolContext<'_>) -> Result<Value, AgentError> {
        let query = arguments
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .ok_or(AgentError::InvalidToolArguments {
                tool: "search_memory",
                reason: "缺少非空字符串字段 query（要检索的记忆问题或关键词）",
            })?;
        let limit = arguments
            .get("limit")
            .and_then(Value::as_i64)
            .or_else(|| {
                arguments
                    .get("limit")
                    .and_then(Value::as_f64)
                    .map(|value| value as i64)
            })
            .or_else(|| {
                arguments
                    .get("limit")
                    .and_then(Value::as_str)
                    .and_then(|value| value.trim().parse::<i64>().ok())
            })
            .unwrap_or(crate::memory_select::TOOL_DEFAULT_LIMIT as i64)
            .clamp(1, crate::memory_select::TOOL_MAX_LIMIT as i64) as usize;
        let port = ctx.memory_search.ok_or(AgentError::ToolPortMissing {
            tool: "search_memory",
        })?;
        let matches = port.search(ctx.account_id, query, limit)?;
        Ok(crate::memory_select::search_tool_payload(query, &matches))
    }
}

/// 不依赖存储端口的工具集合。
///
/// 与 [`focus_tools`] 并列：`focus_tools` 需要 `FocusRecordPort`，而这个集合
/// 在任何环境下都能执行——服务端启动时就注册它，保证至少有一条可用的工具链。
#[must_use]
pub fn utility_tools() -> ToolRegistry {
    let mut registry = ToolRegistry::new();
    // 两条都是常量 spec，注册不会失败；真失败了说明代码里重名，属于编译期问题。
    let _ = registry.register(Box::new(TimeNowTool));
    let _ = registry.register(Box::new(SaveNoteTool));
    registry
}

pub fn focus_tools() -> ToolRegistry {
    let mut registry = ToolRegistry::new();
    // 两条都是常量 spec，注册不会失败；真失败了说明代码里重名，属于编译期问题。
    let _ = registry.register(Box::new(ListFocusRecords));
    let _ = registry.register(Box::new(SaveFocusRecord));
    registry
}

/// 从参数对象里取一个整数字段。
fn integer_field(arguments: &Value, name: &str, tool: &'static str) -> Result<i64, AgentError> {
    arguments
        .get(name)
        .and_then(Value::as_i64)
        .ok_or(AgentError::InvalidToolArguments {
            tool,
            reason: match name {
                "from_ms" => "缺少整数字段 from_ms",
                "to_ms" => "缺少整数字段 to_ms",
                "started_at_ms" => "缺少整数字段 started_at_ms",
                _ => "缺少整数字段 ended_at_ms",
            },
        })
}

/// 毫秒 → 整分钟（四舍五入，最少 1：存在记录就说明专注过）。
fn minutes(ms: i64) -> i64 {
    ((ms.max(0) + MS_PER_MINUTE / 2) / MS_PER_MINUTE).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AgentError as E;
    use std::cell::RefCell;

    /// 内存端口：只记「写进来的草稿」与预置的读结果。
    struct MemoryPort {
        saved: RefCell<Vec<FocusRecordDraft>>,
        listed: Vec<FocusRecordEntry>,
    }

    impl FocusRecordPort for MemoryPort {
        fn list(
            &self,
            _account_id: AccountId,
            from: Timestamp,
            to: Timestamp,
        ) -> Result<Vec<FocusRecordEntry>, AgentError> {
            Ok(self
                .listed
                .iter()
                .filter(|entry| entry.started_at >= from && entry.started_at <= to)
                .cloned()
                .collect())
        }

        fn save(&self, draft: FocusRecordDraft) -> Result<FocusRecordEntry, AgentError> {
            let minutes = minutes(draft.ended_at.as_millis() - draft.started_at.as_millis());
            self.saved.borrow_mut().push(draft.clone());
            Ok(FocusRecordEntry {
                id: "ent_saved".to_owned(),
                started_at: draft.started_at,
                ended_at: draft.ended_at,
                title: format!("专注 {minutes} 分钟"),
                aborted: false,
            })
        }
    }

    fn ctx<'a>(port: &'a MemoryPort, now_ms: i64) -> ToolContext<'a> {
        ToolContext {
            account_id: AccountId::new(),
            device_id: DeviceId::new(),
            now: Timestamp::from_millis(now_ms),
            focus: Some(port),
            notes: None,
            agenda: None,
            agenda_write: None,
            profile: None,
            memory_search: None,
        }
    }

    /// 造一枚与「这一次请求」绑定的审批令牌（账号、设备、工具名、参数摘要全部对齐）。
    fn grant_for(
        ctx: &ToolContext<'_>,
        name: &'static str,
        arguments: &Value,
        now_ms: i64,
    ) -> ApprovalGrant {
        ApprovalGrant {
            grant_id: "g1".to_owned(),
            account_id: ctx.account_id,
            device_id: ctx.device_id,
            action_hash: name.to_owned(),
            parameters_digest: digest_parameters(arguments),
            approved_by: ctx.account_id,
            expires_at: Timestamp::from_millis(now_ms + 60_000),
            used_at: None,
        }
    }

    #[test]
    fn registry_lists_specs_sorted_and_rejects_duplicates() {
        let registry = focus_tools();
        let names: Vec<&str> = registry.specs().iter().map(|spec| spec.name).collect();
        assert_eq!(names, vec!["focus.list_records", "focus.save_record"]);

        let mut registry = focus_tools();
        assert!(matches!(
            registry.register(Box::new(ListFocusRecords)),
            Err(E::DuplicateTool { .. })
        ));
    }

    #[test]
    fn read_only_tool_runs_without_approval() {
        let port = MemoryPort {
            saved: RefCell::new(Vec::new()),
            listed: vec![FocusRecordEntry {
                id: "ent_1".to_owned(),
                started_at: Timestamp::from_millis(1_000_000),
                ended_at: Timestamp::from_millis(1_000_000 + 25 * 60_000),
                title: "专注 25 分钟".to_owned(),
                aborted: false,
            }],
        };
        let registry = focus_tools();
        let context = ctx(&port, 2_000_000);
        let value = registry
            .call(
                &ToolCall::new(
                    "focus.list_records",
                    json!({ "from_ms": 0, "to_ms": 5_000_000 }),
                ),
                &context,
                None,
            )
            .expect("只读工具不需要审批");
        assert_eq!(value["count"], 1);
        assert_eq!(value["records"][0]["minutes"], 25);
        assert_eq!(value["records"][0]["title"], "专注 25 分钟");
    }

    #[test]
    fn write_tool_requires_approval_then_runs_once() {
        let port = MemoryPort {
            saved: RefCell::new(Vec::new()),
            listed: Vec::new(),
        };
        let registry = focus_tools();
        let now_ms = 10 * 60_000;
        let context = ctx(&port, now_ms);
        let arguments = json!({ "started_at_ms": 0, "ended_at_ms": 5 * 60_000 });
        let call = ToolCall::new("focus.save_record", arguments.clone());

        // 没有令牌：拒绝，且什么都不写。
        assert!(matches!(
            registry.call(&call, &context, None),
            Err(E::ApprovalRequired { .. })
        ));
        assert!(port.saved.borrow().is_empty());

        // 有令牌：写进去，返回值带 id 与分钟数。
        let mut grant = grant_for(&context, "focus.save_record", &arguments, now_ms);
        let value = registry
            .call(&call, &context, Some(&mut grant))
            .expect("带审批的写入应当成功");
        assert_eq!(value["id"], "ent_saved");
        assert_eq!(value["minutes"], 5);
        assert_eq!(port.saved.borrow().len(), 1);

        // 同一个令牌不能重放。
        assert!(matches!(
            registry.call(&call, &context, Some(&mut grant)),
            Err(E::ApprovalAlreadyUsed)
        ));
    }

    #[test]
    fn approval_is_bound_to_parameters() {
        let port = MemoryPort {
            saved: RefCell::new(Vec::new()),
            listed: Vec::new(),
        };
        let registry = focus_tools();
        let now_ms = 10 * 60_000;
        let context = ctx(&port, now_ms);

        // 令牌签的是 5 分钟那段，实际请求 6 分钟：摘要不匹配，拒绝。
        let signed = json!({ "started_at_ms": 0, "ended_at_ms": 5 * 60_000 });
        let mut grant = grant_for(&context, "focus.save_record", &signed, now_ms);
        let tampered = ToolCall::new(
            "focus.save_record",
            json!({ "started_at_ms": 0, "ended_at_ms": 6 * 60_000 }),
        );
        assert!(matches!(
            registry.call(&tampered, &context, Some(&mut grant)),
            Err(E::ApprovalDigestMismatch)
        ));
        assert!(port.saved.borrow().is_empty());
    }

    #[test]
    fn tool_arguments_are_validated() {
        let port = MemoryPort {
            saved: RefCell::new(Vec::new()),
            listed: Vec::new(),
        };
        let registry = focus_tools();
        let now_ms = 10 * 60_000;
        let context = ctx(&port, now_ms);

        // 未知工具：报「不存在」，不报参数问题。
        assert!(matches!(
            registry.call(&ToolCall::new("focus.nope", json!({})), &context, None),
            Err(E::UnknownTool { .. })
        ));

        // 缺字段。
        assert!(matches!(
            registry.call(
                &ToolCall::new("focus.list_records", json!({ "from_ms": 0 })),
                &context,
                None
            ),
            Err(E::InvalidToolArguments { .. })
        ));

        // 时间窗反了。
        assert!(matches!(
            registry.call(
                &ToolCall::new("focus.list_records", json!({ "from_ms": 10, "to_ms": 5 })),
                &context,
                None
            ),
            Err(E::InvalidToolArguments { .. })
        ));

        // 未来的补记：拒绝（补记的是已经发生的事）。
        let future = json!({ "started_at_ms": 0, "ended_at_ms": now_ms + 1 });
        let mut grant = grant_for(&context, "focus.save_record", &future, now_ms);
        assert!(matches!(
            registry.call(
                &ToolCall::new("focus.save_record", future),
                &context,
                Some(&mut grant)
            ),
            Err(E::InvalidToolArguments { .. })
        ));

        // 太短（< 1 秒）：拒绝。
        let too_short = json!({ "started_at_ms": 0, "ended_at_ms": 500 });
        let mut grant = grant_for(&context, "focus.save_record", &too_short, now_ms);
        assert!(matches!(
            registry.call(
                &ToolCall::new("focus.save_record", too_short),
                &context,
                Some(&mut grant)
            ),
            Err(E::InvalidToolArguments { .. })
        ));
        assert!(port.saved.borrow().is_empty());
    }

    #[test]
    fn missing_port_is_reported_by_the_tool_that_needs_it() {
        let registry = focus_tools();
        let context = ToolContext {
            account_id: AccountId::new(),
            device_id: DeviceId::new(),
            now: Timestamp::from_millis(0),
            focus: None,
            notes: None,
            agenda: None,
            agenda_write: None,
            profile: None,
            memory_search: None,
        };
        assert!(matches!(
            registry.call(
                &ToolCall::new(
                    "focus.list_records",
                    json!({ "from_ms": 0, "to_ms": 1_000 })
                ),
                &context,
                None
            ),
            Err(E::ToolPortMissing { .. })
        ));
    }
}
