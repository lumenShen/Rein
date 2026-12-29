//! # Rein 智能体核心
//!
//! 服务端与客户端共享的智能体状态规则：
//! - [`run`]：AI Run 状态机（queued/running/终态）；
//! - [`worker`]：可测试的 Run Worker 骨架（模型端口、delta 信号、中断/取消、快照）；
//! - [`coalesce`]：delta 合帧（终态不合并）；
//! - [`approval`]：高风险操作的一次性审批令牌与参数摘要；
//! - [`memory`]：AI 长记忆的统一元数据、校验与账号/作用域可见性；
//! - [`retrieval`]：长记忆的内存检索占位实现（可见性过滤、打分、忘记与更正）；
//! - [`tools`]：工具注册表与执行门禁（风险分级、参数校验、一次性审批）。
//! - [`agent_loop`]：EffiBuddy 风格的多步模型循环（工具结果走协议消息、长度续写、steer）。
//!
//! 这些规则纯同步、确定性、可单测；模型调用、网络与数据库事务属于应用服务。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod agent_loop;
pub mod approval;
pub mod coalesce;
pub mod echo;
pub mod error;
pub mod memory;
pub mod memory_select;
pub mod retrieval;
pub mod run;
pub mod tools;
pub mod worker;

pub use agent_loop::{
    AgentLoop, LoopMessage, LoopProgress, LoopRequest, LoopResponse, LoopRole, LoopToolCall,
    OUTPUT_LIMIT_CONTINUE_PROMPT,
};
pub use approval::{ApprovalGrant, StandingApproval, StandingTable, digest_parameters};
pub use coalesce::{CoalescedDelta, DeltaCoalescer};
pub use error::AgentError;
pub use memory::{
    MemoryItem, MemoryKind, MemorySensitivity, MemorySnippet, MemorySource, MemoryStatus,
};
pub use memory_select::{
    EmbeddedBatch, LocalHashEmbedder, MemoryEmbedder, MemoryMatch, PREINJECT_BUDGET_CHARS,
    PREINJECT_ITEM_CHARS, PREINJECT_TOP_K, RECALL_HEADER, render_recall_block, search_top_k,
    select_preinject,
};
pub use retrieval::{MemoryIndex, MemoryQuery, ScoredMemory};
pub use run::{RunRecord, RunStatus};
pub use tools::{
    AddAgendaItemTool, AgendaEntry, AgendaPort, AgendaWritePort, FocusRecordDraft,
    FocusRecordEntry, FocusRecordPort, GoalTool, ListAgendaDayTool, MemorySearchPort, NotesPort,
    ParamKind, ProfilePort, ProfileRememberTool, SearchMemoryTool, Tool, ToolCall, ToolContext,
    ToolOutcome, ToolParam, ToolRegistry, ToolRisk, ToolSpec, focus_tools, int_param, number_param,
    text_param, utility_tools,
};
pub use worker::{
    FinishReason, ModelClient, ModelRequest, ModelResponse, ModelStep, RunSnapshot, RunWorker,
    ToolPrompt, WorkerSignal,
};
