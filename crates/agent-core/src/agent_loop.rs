//! EffiBuddy 风格的模型循环状态机。
//!
//! 这里的“循环”不是再写一遍 [`crate::worker::RunWorker`]：Worker 只负责把**最终**
//! 文本切成 delta 并形成终态；本模块负责在终态之前反复问模型、把工具结果作为
//! `role=tool` 消息回灌、在步边界接收用户插话（steer），直到模型不再请求工具。
//!
//! 语义来自 EffiBuddy `crates/agent-core/src/harness.rs` 的 `run_loop`，适配成
//! 同步、确定性的状态机（Rein 的 agent-core 刻意不依赖 tokio）：
//!
//! 1. **一步 = 一次模型调用**。模型要求工具时，调用方执行后必须用
//!    [`AgentLoop::tool_result`] 回填；没有全部回填前不能发下一次请求。
//! 2. **工具结果走协议消息**，不是拼进 user prompt。这样“调用 → 结果 → 再调用”
//!    在模型眼里是一次连续的对话，而不是越来越长的用户输入。
//! 3. **长度续写**：模型以 [`FinishReason::Length`] 结束时，追加一条“继续”的 user
//!    消息再问一次；**没有续写次数上限**，绝不把半截回答当完成。
//! 4. **steer 只在步边界注入**：正在模型调用或工具执行时绝不插入；插话在当前模型
//!    已经结束、工具结果已全部落账之后追加为 user 消息，回合因此延长。
//! 5. **没有步数上限、没有轮次上限**：EffiBuddy 的 `run_loop` 本来就靠“模型不再请求
//!    工具”自然结束。停止由用户取消、模型回答完、上游失败或进程退出决定，不由一个
//!    拍脑袋的固定次数决定。调用方负责取消与错误处理，而不是提前截断一次长任务。
//!
//! 本模块**不调用模型、不执行工具、不读时钟、不落库**；调用方是服务端的 Run
//! 后台任务（`apps/server/src/routes_run.rs`）。

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::AgentError;
use crate::worker::{FinishReason, ToolPrompt};

/// 模型达到输出上限时追加的续写提示。
///
/// 它只发给模型，不是用户说的话；按 user 消息发送，因此会进入下一次请求的对话内容。
/// 与 EffiBuddy 一样，续写不是“假装没发生过”，而是明确告诉模型从哪里接着写。
pub const OUTPUT_LIMIT_CONTINUE_PROMPT: &str =
    "上一条回答因为长度上限被截断了。请从断点继续写，不要重复已经写过的内容，也不要道歉。";

/// 对话里的角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoopRole {
    User,
    Assistant,
    Tool,
}

impl LoopRole {
    /// OpenAI 兼容协议使用的 role 字符串。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::Tool => "tool",
        }
    }
}

/// 模型请求的一次工具调用。`id` 用于把结果配回调用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoopToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

impl LoopToolCall {
    /// 构造一次调用。
    #[must_use]
    pub fn new(id: impl Into<String>, name: impl Into<String>, arguments: Value) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            arguments,
        }
    }
}

/// 循环中的一条消息。
///
/// `tool_calls` 只出现在 assistant 消息上，`tool_call_id` 只出现在 tool 消息上；
/// 其它组合在协议上是非法的，调用方应通过构造函数生成。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoopMessage {
    pub role: LoopRole,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<LoopToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
}

impl LoopMessage {
    /// 用户消息。
    #[must_use]
    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: LoopRole::User,
            content: content.into(),
            tool_calls: Vec::new(),
            tool_call_id: None,
        }
    }

    /// assistant 消息（可带工具调用）。
    #[must_use]
    pub fn assistant(content: impl Into<String>, tool_calls: Vec<LoopToolCall>) -> Self {
        Self {
            role: LoopRole::Assistant,
            content: content.into(),
            tool_calls,
            tool_call_id: None,
        }
    }

    /// 工具结果消息。
    #[must_use]
    pub fn tool(call_id: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: LoopRole::Tool,
            content: content.into(),
            tool_calls: Vec::new(),
            tool_call_id: Some(call_id.into()),
        }
    }
}

/// 一次模型请求（系统提示单独放，不混进对话消息）。
#[derive(Debug, Clone, PartialEq)]
pub struct LoopRequest {
    pub system: Option<String>,
    pub messages: Vec<LoopMessage>,
    pub tools: Vec<ToolPrompt>,
}

/// 一次模型响应。
///
/// 与旧的 [`ModelStep`](crate::worker::ModelStep) 不同：这里允许**一条响应里多个
/// 工具调用**（OpenAI 协议本来如此），并且保留 assistant 正文。
#[derive(Debug, Clone, PartialEq)]
pub struct LoopResponse {
    pub content: String,
    pub tool_calls: Vec<LoopToolCall>,
    pub finish: FinishReason,
}

impl LoopResponse {
    /// 纯文本回答。
    #[must_use]
    pub fn text(content: impl Into<String>) -> Self {
        Self {
            content: content.into(),
            tool_calls: Vec::new(),
            finish: FinishReason::Stop,
        }
    }
}

/// 模型响应处理后的下一步。
#[derive(Debug, Clone, PartialEq)]
pub enum LoopProgress {
    /// 模型要求调用这些工具。调用方执行后逐个 [`AgentLoop::tool_result`]，
    /// 再请求下一步。
    CallTools(Vec<LoopToolCall>),
    /// 继续请求模型（长度续写、steer 注入后回合延长）。
    Continue,
    /// 最终回答，循环结束。
    Done { text: String },
}

/// 模型循环状态机。
///
/// 调用顺序固定：
///
/// ```text
/// next_request() → 模型调用 → observe(response)
///     → CallTools(calls) → 执行 → tool_result(id, text) × N → next_request()
///     → Continue → next_request()
///     → Done { text }
/// ```
#[derive(Debug, Clone)]
pub struct AgentLoop {
    system: Option<String>,
    messages: Vec<LoopMessage>,
    tools: Vec<ToolPrompt>,
    steps: u32,
    /// 当前已经发出、还没回填结果的工具调用 id，按响应里的顺序。
    awaiting: Vec<String>,
    /// 等待在下一个步边界注入的用户插话。
    steers: Vec<String>,
    /// 没有工具调用时累积的最终回答（长度续写会跨多次响应）。
    final_text: String,
    finished: bool,
}

impl AgentLoop {
    /// 新建一次循环。`user_prompt` 是用户这一轮的原话。
    #[must_use]
    pub fn new(
        system: Option<String>,
        user_prompt: impl Into<String>,
        tools: Vec<ToolPrompt>,
    ) -> Self {
        Self::with_messages(system, vec![LoopMessage::user(user_prompt)], tools)
    }

    /// 从既有对话历史新建一次循环。
    ///
    /// EffiBuddy 的 harness 把完整 transcript 作为状态；Rein 服务端在每次 Run 前
    /// 从会话流读回历史消息，再交给这里。因此模型每次聊天都看得到之前说过什么，
    /// 而不只是当前这一句。
    #[must_use]
    pub fn with_messages(
        system: Option<String>,
        messages: Vec<LoopMessage>,
        tools: Vec<ToolPrompt>,
    ) -> Self {
        Self {
            system,
            messages,
            tools,
            steps: 0,
            awaiting: Vec::new(),
            steers: Vec::new(),
            final_text: String::new(),
            finished: false,
        }
    }

    /// 已经进行了几次模型调用。
    #[must_use]
    pub const fn steps(&self) -> u32 {
        self.steps
    }

    /// 生成下一次模型请求。
    ///
    /// # Errors
    ///
    /// - 循环已经结束；
    /// - 还有工具结果没回填。
    pub fn next_request(&mut self) -> Result<LoopRequest, AgentError> {
        if self.finished {
            return Err(AgentError::InvalidQuery("模型循环已经结束"));
        }
        if !self.awaiting.is_empty() {
            return Err(AgentError::InvalidQuery("还有工具结果没有回填"));
        }
        self.steps += 1;
        Ok(LoopRequest {
            system: self.system.clone(),
            messages: self.messages.clone(),
            tools: self.tools.clone(),
        })
    }

    /// 处理一次模型响应。
    ///
    /// 调用前必须经过 [`AgentLoop::next_request`]；调用方应先把同一批到达的 steer
    /// 用 [`AgentLoop::steer`] 放进队列，这样“模型给最终文本的同时用户插话”会延长
    /// 回合而不是被丢掉。
    ///
    /// # Errors
    ///
    /// 顺序不对、工具结果未回填、长度续写次数用尽时返回错误。
    pub fn observe(&mut self, response: LoopResponse) -> Result<LoopProgress, AgentError> {
        if self.finished {
            return Err(AgentError::InvalidQuery("模型循环已经结束"));
        }
        if !self.awaiting.is_empty() {
            return Err(AgentError::InvalidQuery("还有工具结果没有回填"));
        }

        let mut calls = response.tool_calls;
        // 没有 id 的调用必须补一个唯一 id，否则结果无法配回。OpenAI 兼容网关
        // 一般会给，但本地假模型/简化实现可能省略。
        for (index, call) in calls.iter_mut().enumerate() {
            if call.id.trim().is_empty() {
                call.id = format!("call_{}_{index}", self.steps);
            }
        }

        self.messages.push(LoopMessage::assistant(
            response.content.clone(),
            calls.clone(),
        ));

        if !calls.is_empty() {
            // 工具轮之后不再处于“续写上一段最终文本”的状态。
            self.final_text.clear();
            self.awaiting = calls.iter().map(|call| call.id.clone()).collect();
            return Ok(LoopProgress::CallTools(calls));
        }

        if response.finish == FinishReason::Error {
            self.finished = true;
            return Err(AgentError::ModelFailed {
                reason: "模型报告错误，未给出可用的最终回答".to_owned(),
            });
        }

        self.push_final_text(&response.content);

        if response.finish == FinishReason::Length {
            // 没有续写次数上限：回答可以一直续到模型自然停止、用户取消或上游失败。
            // EffiBuddy 的 3 次上限在这里被移除——它会把一个长回答截成似完整实不完整。
            self.messages
                .push(LoopMessage::user(OUTPUT_LIMIT_CONTINUE_PROMPT));
            return Ok(LoopProgress::Continue);
        }

        // 用户插话会在“模型已经给出文本”与下一次请求之间延长回合。
        if !self.steers.is_empty() {
            self.drain_steers();
            return Ok(LoopProgress::Continue);
        }

        self.finished = true;
        Ok(LoopProgress::Done {
            text: self.final_text.clone(),
        })
    }

    /// 把一次调用的结果回填进对话。
    ///
    /// `call_id` 必须属于当前未回填的调用；回填顺序不限。全部回填后，
    /// [`AgentLoop::next_request`] 才能继续。
    ///
    /// # Errors
    ///
    /// 未知/重复的调用 id，或当前没有待回填调用。
    pub fn tool_result(
        &mut self,
        call_id: &str,
        content: impl Into<String>,
    ) -> Result<(), AgentError> {
        let Some(position) = self.awaiting.iter().position(|id| id == call_id) else {
            return Err(AgentError::InvalidQuery("工具结果没有对应的待回填调用"));
        };
        self.awaiting.remove(position);
        self.messages
            .push(LoopMessage::tool(call_id, content.into()));
        Ok(())
    }

    /// 把尚未回填的工具调用全部标记为取消，保持对话协议仍然合法。
    ///
    /// 返回被补齐的数量。即使调用方马上结束 Run，这一步也让“如果将来恢复”
    /// 不会出现悬空的 tool_calls。
    pub fn cancel_pending_tools(&mut self, reason: &str) -> usize {
        let pending: Vec<String> = std::mem::take(&mut self.awaiting);
        for id in &pending {
            self.messages.push(LoopMessage::tool(
                id.clone(),
                format!("工具调用已取消：{reason}"),
            ));
        }
        pending.len()
    }

    /// 记一条“运行中插入”的用户消息。它不会立刻生效，直到下一个步边界。
    pub fn steer(&mut self, text: impl Into<String>) {
        let text = text.into();
        if !text.trim().is_empty() {
            self.steers.push(text);
        }
    }

    /// 当前等待步边界注入的插话数。
    #[must_use]
    pub fn pending_steers(&self) -> usize {
        self.steers.len()
    }

    /// 如果当前处于步边界（没有待回填工具），把所有插话追加成 user 消息。
    ///
    /// 返回注入了几条。调用方在每次 [`AgentLoop::next_request`] 前调用它即可；
    /// 此时还没有发请求，插话一定会被下一请求看到。
    pub fn drain_steers_at_boundary(&mut self) -> usize {
        if !self.awaiting.is_empty() {
            return 0;
        }
        self.drain_steers()
    }

    fn drain_steers(&mut self) -> usize {
        let pending = std::mem::take(&mut self.steers);
        let count = pending.len();
        for text in pending {
            self.messages.push(LoopMessage::user(text));
        }
        count
    }

    fn push_final_text(&mut self, content: &str) {
        if content.is_empty() {
            return;
        }
        if !self.final_text.is_empty() {
            self.final_text.push('\n');
        }
        self.final_text.push_str(content);
    }

    /// 当前对话（测试与调试用）。
    #[must_use]
    pub fn messages(&self) -> &[LoopMessage] {
        &self.messages
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools() -> Vec<ToolPrompt> {
        vec![ToolPrompt {
            name: "time.now".to_owned(),
            summary: "当前时间".to_owned(),
            parameters: Vec::new(),
        }]
    }

    fn loop_with() -> AgentLoop {
        AgentLoop::new(Some("system".to_owned()), "你好", tools())
    }

    fn tool_call(id: &str, name: &str) -> LoopToolCall {
        LoopToolCall::new(id, name, serde_json::json!({}))
    }

    #[test]
    fn plain_answer_finishes_in_one_step() {
        let mut agent = loop_with();
        let request = agent.next_request().unwrap();
        assert_eq!(request.system.as_deref(), Some("system"));
        assert_eq!(request.messages.len(), 1);
        assert_eq!(request.tools.len(), 1);

        let progress = agent.observe(LoopResponse::text("答案是 42")).unwrap();
        assert_eq!(
            progress,
            LoopProgress::Done {
                text: "答案是 42".to_owned()
            }
        );
        assert_eq!(agent.steps(), 1);
        assert!(agent.next_request().is_err());
    }

    #[test]
    fn tool_round_trip_uses_tool_role_messages() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        let progress = agent
            .observe(LoopResponse {
                content: "我先看看时间".to_owned(),
                tool_calls: vec![tool_call("call_1", "time.now")],
                finish: FinishReason::Stop,
            })
            .unwrap();
        assert!(matches!(progress, LoopProgress::CallTools(ref calls) if calls.len() == 1));
        // 结果没回填前不能继续问模型。
        assert!(agent.next_request().is_err());

        agent.tool_result("call_1", r#"{"now_ms":1}"#).unwrap();
        let request = agent.next_request().unwrap();
        assert_eq!(request.messages.len(), 3);
        assert_eq!(request.messages[1].role, LoopRole::Assistant);
        assert_eq!(request.messages[1].tool_calls.len(), 1);
        assert_eq!(request.messages[2].role, LoopRole::Tool);
        assert_eq!(request.messages[2].tool_call_id.as_deref(), Some("call_1"));

        let progress = agent.observe(LoopResponse::text("现在是 1970 年")).unwrap();
        assert_eq!(
            progress,
            LoopProgress::Done {
                text: "现在是 1970 年".to_owned()
            }
        );
        // 中间那段 “我先看看时间” 不是最终回答，不能混进用户可见答案。
        assert!(!agent.messages()[1].content.is_empty());
    }

    #[test]
    fn every_tool_call_in_one_response_gets_a_result() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        let progress = agent
            .observe(LoopResponse {
                content: String::new(),
                tool_calls: vec![tool_call("a", "time.now"), tool_call("b", "time.now")],
                finish: FinishReason::Stop,
            })
            .unwrap();
        assert!(matches!(progress, LoopProgress::CallTools(ref calls) if calls.len() == 2));
        agent.tool_result("b", "2").unwrap();
        agent.tool_result("a", "1").unwrap();
        agent.next_request().unwrap();
        assert_eq!(agent.messages().len(), 4);
        // 回填重复/未知 id 都是调用方错误。
        assert!(agent.tool_result("a", "again").is_err());
    }

    #[test]
    fn missing_ids_are_filled_without_colliding() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        let progress = agent
            .observe(LoopResponse {
                content: String::new(),
                tool_calls: vec![tool_call("", "time.now"), tool_call("", "time.now")],
                finish: FinishReason::Stop,
            })
            .unwrap();
        let LoopProgress::CallTools(calls) = progress else {
            panic!("应该要求调用工具");
        };
        assert_eq!(calls[0].id, "call_1_0");
        assert_eq!(calls[1].id, "call_1_1");
        agent.tool_result("call_1_0", "x").unwrap();
        agent.tool_result("call_1_1", "y").unwrap();
    }

    #[test]
    fn length_finish_continues_and_joins_the_text() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        let progress = agent
            .observe(LoopResponse {
                content: "前半段".to_owned(),
                tool_calls: Vec::new(),
                finish: FinishReason::Length,
            })
            .unwrap();
        assert_eq!(progress, LoopProgress::Continue);
        let request = agent.next_request().unwrap();
        assert_eq!(request.messages.len(), 3);
        assert_eq!(request.messages[2].role, LoopRole::User);

        let progress = agent.observe(LoopResponse::text("后半段")).unwrap();
        assert_eq!(
            progress,
            LoopProgress::Done {
                text: "前半段\n后半段".to_owned()
            }
        );
    }

    #[test]
    fn length_continuation_has_no_artificial_cap() {
        let mut agent = loop_with();
        for _ in 0..50 {
            agent.next_request().unwrap();
            let response = LoopResponse {
                content: "x".to_owned(),
                tool_calls: Vec::new(),
                finish: FinishReason::Length,
            };
            assert_eq!(agent.observe(response).unwrap(), LoopProgress::Continue);
        }
        // 续写期间文本持续累积，最后一轮 Stop 才交付完整回答。
        agent.next_request().unwrap();
        let done = agent.observe(LoopResponse::text("完")).unwrap();
        match done {
            LoopProgress::Done { text } => assert!(text.ends_with("完")),
            other => panic!("应完成，实际 {other:?}"),
        }
    }

    #[test]
    fn steer_extends_a_finished_turn_instead_of_dropping_it() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        agent.steer("再补一句");
        let progress = agent.observe(LoopResponse::text("第一段")).unwrap();
        assert_eq!(progress, LoopProgress::Continue);
        let request = agent.next_request().unwrap();
        let last = request.messages.last().unwrap();
        assert_eq!(last.role, LoopRole::User);
        assert_eq!(last.content, "再补一句");
        let progress = agent.observe(LoopResponse::text("第二段")).unwrap();
        assert_eq!(
            progress,
            LoopProgress::Done {
                text: "第一段\n第二段".to_owned()
            }
        );
    }

    #[test]
    fn steer_waits_for_tool_results_before_entering() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        let progress = agent
            .observe(LoopResponse {
                content: String::new(),
                tool_calls: vec![tool_call("a", "time.now")],
                finish: FinishReason::Stop,
            })
            .unwrap();
        assert!(matches!(progress, LoopProgress::CallTools(_)));
        agent.steer("运行中插入");
        // 工具结果没回填时，边界不存在：插话不能注入。
        assert_eq!(agent.drain_steers_at_boundary(), 0);
        assert_eq!(agent.pending_steers(), 1);
        agent.tool_result("a", "1").unwrap();
        assert_eq!(agent.drain_steers_at_boundary(), 1);
        let request = agent.next_request().unwrap();
        assert_eq!(request.messages.last().unwrap().content, "运行中插入");
    }

    #[test]
    fn long_tool_chains_are_not_cut_off() {
        // EffiBuddy 的 run_loop 没有步数上限；Rein 也不应该有。
        let mut agent = loop_with();
        for index in 0..200 {
            agent.next_request().unwrap();
            let id = format!("call-{index}");
            let progress = agent
                .observe(LoopResponse {
                    content: String::new(),
                    tool_calls: vec![tool_call(&id, "time.now")],
                    finish: FinishReason::Stop,
                })
                .unwrap();
            assert!(matches!(progress, LoopProgress::CallTools(_)));
            agent.tool_result(&id, "ok").unwrap();
        }
        agent.next_request().unwrap();
        let progress = agent.observe(LoopResponse::text("终于完成")).unwrap();
        assert_eq!(
            progress,
            LoopProgress::Done {
                text: "终于完成".to_owned()
            }
        );
    }

    #[test]
    fn cancelling_pending_tools_keeps_the_transcript_well_formed() {
        let mut agent = loop_with();
        agent.next_request().unwrap();
        agent
            .observe(LoopResponse {
                content: String::new(),
                tool_calls: vec![tool_call("a", "time.now"), tool_call("b", "time.now")],
                finish: FinishReason::Stop,
            })
            .unwrap();
        agent.tool_result("a", "1").unwrap();
        assert_eq!(agent.cancel_pending_tools("用户取消"), 1);
        assert!(agent.awaiting.is_empty());
        let last = agent.messages().last().unwrap();
        assert_eq!(last.role, LoopRole::Tool);
        assert_eq!(last.tool_call_id.as_deref(), Some("b"));
        assert!(last.content.contains("用户取消"));
    }
}
