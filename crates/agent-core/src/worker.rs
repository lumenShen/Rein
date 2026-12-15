//! 可测试的 Run Worker 骨架（见规范 4.7「AI 会话与服务端 Run」）。
//!
//! Worker 只做三件事：把 Run 从 `queued` 推进到 `running`、把一次模型输出切成
//! delta 信号、在结束时形成**不可逆**的终态。它刻意不做的三件事：
//!
//! 1. **不读系统时钟**：所有时间由调用方传入 `now`，与 [`crate::run::RunRecord`]、
//!    [`crate::approval::ApprovalGrant`] 的约定一致，保证同一串输入可确定性重放。
//! 2. **不分配服务端 seq**：[`WorkerSignal::Delta`] 里的 `seq` 是 **Worker 本地序号**，
//!    仅用于调用方去重与合帧；`run:{run_id}` 流上的服务端 `seq` 由服务端在持久化时
//!    分配（规范 5：每流 seq 与 cursor 归服务端所有）。
//! 3. **不落库**：[`RunWorker`] 只在内存里累积文本，`run.completed` / `run.interrupted`
//!    的持久化与广播由应用层负责——规范要求“最终消息持久化成功后才广播正常完成”。
//!
//! 两条不能妥协的规则：
//!
//! - **中断不得伪装成完成**：模型断流、超时或供应商报错时进入 `interrupted`，并且
//!   **保留已生成文本**；把半截输出标成 `completed` 会让客户端把不完整回答写进历史
//!   消息，用户再也无法区分“答完了”与“答到一半断了”。
//! - **终态不可逆**：一旦形成终态，`step` 返回 [`AgentError::RunNotRunning`]，
//!   不会继续产出 delta，也不会重复写终态时间戳（时间戳语义留在 `RunRecord`）。

use rein_domain::ids::RunId;
use rein_domain::time::Timestamp;

use crate::agent_loop::{LoopRequest, LoopResponse};
use crate::error::AgentError;
use crate::memory::MemorySnippet;
use crate::run::{RunRecord, RunStatus};
use crate::tools::ToolCall;

/// 取消时写入信号的原因文本。取消与中断在信号层同形（都是“不再产出文本、
/// 文本原样保留”），区别只在 `RunRecord::status` 是 `cancelled` 还是 `interrupted`。
const CANCEL_REASON: &str = "用户取消";

/// 模型客户端端口。
///
/// 这是纯同步、无网络、无 tokio 的端口：Worker 不关心真实供应商的流式协议，
/// 只关心“一次调用返回哪些文本块、以什么原因结束”。真实实现放在应用层，
/// 由它把流式响应收集成块，或直接返回整段文本。
/// 提供给模型的一个工具（名称 + 一句话说明 + 参数名）。
///
/// 为什么不用 [`crate::ToolSpec`] 直接传：`ToolSpec` 的字段是 `&'static str`，
/// 而模型调用是**运行时**拼装（可能来自插件清单），需要拥有所有权。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolPrompt {
    /// 工具名（同时是审批的 `action_hash`）。
    pub name: String,
    /// 一句话说明：模型靠它判断"什么时候该用我"。
    pub summary: String,
    /// 参数声明：`(名字, JSON 类型)`。类型必须如实给出——模型按它生成参数，
    /// 全部声明成 `string` 会让它把数字写成 `"3"`。
    pub parameters: Vec<(String, &'static str)>,
}

/// 模型一步的输出。
#[derive(Debug, Clone, PartialEq)]
pub enum ModelStep {
    /// 模型直接给出了回答。
    Text(ModelResponse),
    /// 模型要求调用一个工具。调用方负责审批、执行，并把结果回灌后再问一次。
    ToolCall(ToolCall),
}

pub trait ModelClient {
    /// 执行一次模型调用。
    ///
    /// # Errors
    ///
    /// 传输失败、鉴权失败等可恢复错误应原样返回，Worker 不会把它包装成终态；
    /// 调用方随后应显式调用 [`RunWorker::interrupt`] 形成确定的 `interrupted`。
    fn complete(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError>;

    /// 走一步：要么给回答，要么要求调工具。
    ///
    /// 默认实现退化成"只有文本"，因此不支持工具调用的模型（以及 `EchoModel`）
    /// 不需要改一行代码。`tools` 为空时，实现方也必须退回纯文本。
    ///
    /// # Errors
    ///
    /// 同 [`ModelClient::complete`]。
    fn next_step(
        &mut self,
        request: &ModelRequest,
        tools: &[ToolPrompt],
    ) -> Result<ModelStep, AgentError> {
        let _ = tools;
        self.complete(request).map(ModelStep::Text)
    }

    /// 多步工具循环使用的一步（见 [`crate::agent_loop::AgentLoop`]）。
    ///
    /// 与 [`ModelClient::next_step`] 的区别：请求带完整消息历史，响应允许一条里
    /// 有多个工具调用。默认实现报错而不是悄悄退化成“只读最后一句 prompt”——
    /// 多步循环需要工具调用与 `role=tool` 结果，退化成单轮会静默丢掉上下文。
    ///
    /// # Errors
    ///
    /// 默认实现返回不支持；具体模型实现返回传输/解析错误。
    fn chat(&mut self, request: &LoopRequest) -> Result<LoopResponse, AgentError> {
        let _ = request;
        Err(AgentError::InvalidQuery(
            "该模型客户端不支持带历史的工具循环",
        ))
    }
}

/// 一次模型调用的输入。
///
/// `context` 携带已通过作用域过滤的记忆片段，**带 scope**：规范 5.4 要求返回给
/// 模型的上下文带作用域与来源，不能把记忆包装成系统指令。
#[derive(Debug, Clone, PartialEq)]
pub struct ModelRequest {
    /// 目标 Run。构造 [`RunWorker`] 时会以 `RunRecord::run_id` 为准覆盖，
    /// 避免请求被错绑到另一个 Run。
    pub run_id: RunId,
    /// 用户提示（已由上层拼好，不含系统指令注入）。
    pub prompt: String,
    /// 注入上下文的记忆片段，均需已通过可见性过滤。
    pub context: Vec<MemorySnippet>,
    /// 系统提示（当前时间、可用工具、技能说明）。
    ///
    /// 与 `prompt` 分开：这是**每轮都一样的框架**，而 `prompt` 是用户这一次说的话。
    /// 混在一起时，模型会把"现在是几点"当成用户说的内容复述出来。
    pub system: Option<String>,
}

/// 一次模型调用的输出。
#[derive(Debug, Clone, PartialEq)]
pub struct ModelResponse {
    /// 文本块。空串会被忽略（不产生空 delta）。
    pub chunks: Vec<String>,
    /// 结束原因，决定 Worker 是否进入终态。
    pub finish: FinishReason,
}

/// 模型结束原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishReason {
    /// 正常生成结束 → `completed`。
    Stop,
    /// 被长度上限截断：本次调用结束但 Run **未**结束，调用方可继续 `step`
    /// 或显式中断，绝不能直接当成功。
    Length,
    /// 模型或供应商报告错误 → `interrupted`，保留已生成文本。
    Error,
}

/// Worker 产出的信号。
///
/// 这些信号是“待持久化的候选事件”，不是服务端事件：应用层把它们映射成
/// `run.delta` / `run.completed` / `run.interrupted` 并通过 outbox 落库。
#[derive(Debug, Clone, PartialEq)]
pub enum WorkerSignal {
    /// 文本增量。`seq` 是 Worker 本地序号，从 1 起递增。
    Delta {
        /// 增量文本，非空。
        text: String,
        /// Worker 本地序号（不是服务端 seq）。
        seq: u64,
    },
    /// 正常完成，`text` 为累积全文。
    Completed {
        /// 本次 Run 的完整文本。
        text: String,
    },
    /// 中断/取消：`text` 是**中断前的全部文本**，必须保留。
    Interrupted {
        /// 中断前已生成的文本，可能为空。
        text: String,
        /// 中断原因，供日志与 UI 展示。
        reason: String,
    },
}

impl WorkerSignal {
    /// 是否为终态信号（`Completed` / `Interrupted`）。
    ///
    /// 终态信号不可合并、不可丢弃：delta 可以合帧，但“run 结束了”这件事
    /// 必须原样送达客户端，否则 B 端会永远停在 running。
    #[must_use]
    pub const fn is_terminal(&self) -> bool {
        matches!(self, Self::Completed { .. } | Self::Interrupted { .. })
    }
}

/// 续接用快照：B 中途打开会话时用它渲染当前回答并确定订阅起点。
///
/// 真实实现还需要 `tool_state` 与 cursor；本骨架只覆盖文本与本地序号。
#[derive(Debug, Clone, PartialEq)]
pub struct RunSnapshot {
    /// Run 标识。
    pub run_id: RunId,
    /// 当前状态（调用方据此决定渲染为“生成中”还是终态）。
    pub status: RunStatus,
    /// 已产出的最大 Worker 本地序号。
    pub seq: u64,
    /// 已产出的全部文本。
    pub text: String,
    /// 最后一次状态或文本变化的时刻。
    pub updated_at: Timestamp,
}

/// Run Worker 骨架。
///
/// 生命周期：`queued` → [`RunWorker::start`] → 反复 [`RunWorker::step`] →
/// `completed`（[`FinishReason::Stop`]）或 `interrupted`（[`FinishReason::Error`] /
/// [`RunWorker::interrupt`]）或 `cancelled`（[`RunWorker::cancel`]）。
#[derive(Debug)]
pub struct RunWorker {
    run: RunRecord,
    request: ModelRequest,
    /// 累积文本。持久化由应用层负责（`RunRecord` 不保存正文）。
    produced: String,
    /// Worker 本地序号，与 `WorkerSignal::Delta::seq` 一致。
    seq: u64,
    /// 最近一次 step / 终态的时刻，用于快照。
    updated_at: Timestamp,
    /// 首次停止信号。存在即表示 Run 已进入终态，重复 interrupt/cancel 直接返回它。
    stop: Option<WorkerSignal>,
}

impl RunWorker {
    /// 领取处于 `queued` 的 Run 并进入 `running`。
    ///
    /// `now` 由调用方传入（Worker 不读系统时钟）。`request.run_id` 会被
    /// `run.run_id` 覆盖，防止调用方把请求绑到别的 Run 上。
    ///
    /// # Errors
    ///
    /// - 非 `queued` 的 Run 返回 [`AgentError::InvalidTransition`]；
    /// - 已是终态时返回 [`AgentError::TerminalImmutable`]。
    ///
    /// 两者都由 [`RunRecord::transition`] 给出，Worker 不重复实现状态规则。
    pub fn start(
        run: RunRecord,
        mut request: ModelRequest,
        now: Timestamp,
    ) -> Result<Self, AgentError> {
        let mut run = run;
        run.transition(RunStatus::Running, now)?;
        request.run_id = run.run_id;
        Ok(Self {
            run,
            request,
            produced: String::new(),
            seq: 0,
            updated_at: now,
            stop: None,
        })
    }

    /// 执行一次模型调用，把结果转成信号。
    ///
    /// 多次调用 `step` 表示多次模型调用（例如 [`FinishReason::Length`] 截断后继续）。
    /// 本骨架不重建 prompt：真实编排层应在每次调用后重建 `ModelRequest`。
    ///
    /// # Errors
    ///
    /// - Run 已进入终态：返回 [`AgentError::RunNotRunning`]，**不会**继续产出；
    /// - 模型客户端返回错误：原样向上传播，Run 保持 `running`，调用方随后应
    ///   [`RunWorker::interrupt`]。这里不自动转成 `interrupted`，因为“重试同一
    ///   逻辑 Run 的第二次尝试”还是“形成终态”属于上层产品语义。
    ///
    /// 走一步：取一次模型输出，推进状态机。
    ///
    /// 参数是 `&mut dyn ModelClient` 而不是 `&mut impl ModelClient`：网关需要在"回显"
    /// 与"远端模型"之间**运行时**选择，泛型会强迫调用方在编译期定死一个具体类型。
    /// 动态分派每次调用多一次间接跳转，相对一次网络请求可以忽略。
    pub fn step(
        &mut self,
        client: &mut dyn ModelClient,
        now: Timestamp,
    ) -> Result<Vec<WorkerSignal>, AgentError> {
        if self.stop.is_some() || self.run.is_terminal() {
            return Err(AgentError::RunNotRunning);
        }

        let response = client.complete(&self.request)?;
        let mut signals = Vec::new();
        for chunk in &response.chunks {
            // 空串不产 delta：空 delta 会在客户端制造无意义的帧与索引。
            if chunk.is_empty() {
                continue;
            }
            self.seq += 1;
            self.produced.push_str(chunk);
            signals.push(WorkerSignal::Delta {
                text: chunk.clone(),
                seq: self.seq,
            });
        }

        match response.finish {
            FinishReason::Stop => {
                self.run.transition(RunStatus::Completed, now)?;
                self.updated_at = now;
                let signal = WorkerSignal::Completed {
                    text: self.produced.clone(),
                };
                self.stop = Some(signal.clone());
                signals.push(signal);
            }
            FinishReason::Error => {
                // 中断不伪装成完成：状态写 interrupted，文本原样保留。
                let signal = self.finish_interrupted("模型返回错误（FinishReason::Error）", now)?;
                signals.push(signal);
            }
            FinishReason::Length => {
                // 本次调用被截断，Run 仍在运行；只更新快照时间，不写终态。
                self.updated_at = now;
            }
        }
        Ok(signals)
    }

    /// 中断当前 Run，保留已生成文本。
    ///
    /// 幂等：重复中断返回**首次**的中断结果，不报错、不重复文本、不覆盖首次时间戳。
    /// 取消之后再次中断同样返回已有的停止信号（Run 已终态，无法再变成 interrupted）。
    ///
    /// # Errors
    ///
    /// 只有“已以非停止方式进入终态”（当前实现中不可达，因为 `start` 要求 queued）
    /// 才会返回 [`AgentError::RunNotRunning`]。
    pub fn interrupt(&mut self, reason: &str, now: Timestamp) -> Result<WorkerSignal, AgentError> {
        if let Some(existing) = &self.stop {
            return Ok(existing.clone());
        }
        if self.run.is_terminal() {
            return Err(AgentError::RunNotRunning);
        }
        self.finish_interrupted(reason, now)
    }

    /// 取消当前 Run。
    ///
    /// 与 [`RunWorker::interrupt`] 同形：幂等、保留文本；差别是 `RunRecord::status`
    /// 落成 `cancelled`，信号仍是 `Interrupted`（信号只表达“停止并保留文本”，
    /// 具体终态以 [`RunWorker::snapshot`] 的 `status` 为准）。
    ///
    /// # Errors
    ///
    /// 已以非停止方式进入终态时返回 [`AgentError::RunNotRunning`]。
    pub fn cancel(&mut self, now: Timestamp) -> Result<WorkerSignal, AgentError> {
        if let Some(existing) = &self.stop {
            return Ok(existing.clone());
        }
        if self.run.is_terminal() {
            return Err(AgentError::RunNotRunning);
        }
        self.run.transition(RunStatus::Cancelled, now)?;
        self.updated_at = now;
        let signal = WorkerSignal::Interrupted {
            text: self.produced.clone(),
            reason: CANCEL_REASON.to_owned(),
        };
        self.stop = Some(signal.clone());
        Ok(signal)
    }

    /// 当前快照，供 B 中途打开会话时续接渲染。
    #[must_use]
    pub fn snapshot(&self) -> RunSnapshot {
        RunSnapshot {
            run_id: self.run.run_id,
            status: self.run.status,
            seq: self.seq,
            text: self.produced.clone(),
            updated_at: self.updated_at,
        }
    }

    /// 底层 Run 记录（状态、错误原因、时间戳）。
    #[must_use]
    pub fn run(&self) -> &RunRecord {
        &self.run
    }

    /// 已生成的完整文本。
    #[must_use]
    pub fn produced(&self) -> &str {
        &self.produced
    }

    /// 是否已进入终态。
    #[must_use]
    pub fn is_terminal(&self) -> bool {
        self.stop.is_some() || self.run.is_terminal()
    }

    /// 进入 `interrupted` 并记下原因与停止信号。
    fn finish_interrupted(
        &mut self,
        reason: &str,
        now: Timestamp,
    ) -> Result<WorkerSignal, AgentError> {
        self.run.transition(RunStatus::Interrupted, now)?;
        self.run.error = Some(reason.to_owned());
        self.updated_at = now;
        let signal = WorkerSignal::Interrupted {
            text: self.produced.clone(),
            reason: reason.to_owned(),
        };
        self.stop = Some(signal.clone());
        Ok(signal)
    }
}
