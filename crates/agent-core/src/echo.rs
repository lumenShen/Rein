//! 确定性的开发期模型：把提示按字符切块原样回显。
//!
//! 存在的理由只有一个：**让 `RunWorker` 能被真实端点驱动**。网关的 dev Run 端点
//! 现在手写「切块 + 发布」，绕过了 Worker 的状态机、delta 序号与终态规则，
//! 于是那些规则只在测试里被验证过，线上路径从不经过它们。
//!
//! 这不是模型，也不该被当成模型：
//! - 它不理解提示，只回显；
//! - 它不产生新文本，因此无法验证「生成质量」这类目标；
//! - 它唯一能证明的是「Worker → delta → 终态」这条链路的形状是对的。
//!
//! 接真实供应商时新增一个实现即可，本模块不影响生产路径。

use crate::agent_loop::{LoopRequest, LoopResponse, LoopRole};
use crate::error::AgentError;
use crate::worker::{FinishReason, ModelClient, ModelRequest, ModelResponse};

/// 最小块大小（字符）。1 表示逐字回显，用于最细粒度的流式测试。
pub const MIN_CHUNK_CHARS: usize = 1;
/// 最大块大小（字符）。上限存在的目的是防止一次调用就返回整段文本，
/// 那会让「流式」在测试里恒为单块，掩盖合帧与背压问题。
pub const MAX_CHUNK_CHARS: usize = 256;
/// 默认块大小。8 字符足够产生多块，又不至于让测试日志淹没。
pub const DEFAULT_CHUNK_CHARS: usize = 8;

/// 回显模型：按字符切块返回提示本身。
#[derive(Debug, Clone)]
pub struct EchoModel {
    chunk_chars: usize,
    finish: FinishReason,
}

impl EchoModel {
    /// 按指定块大小构造。
    ///
    /// # Errors
    ///
    /// `chunk_chars` 不在 `[MIN_CHUNK_CHARS, MAX_CHUNK_CHARS]` 内时返回
    /// [`AgentError::InvalidQuery`]，而不是静默夹到边界——夹取会让调用方
    /// 以为自己的配置生效了。
    pub fn new(chunk_chars: usize) -> Result<Self, AgentError> {
        if !(MIN_CHUNK_CHARS..=MAX_CHUNK_CHARS).contains(&chunk_chars) {
            return Err(AgentError::InvalidQuery(
                "回显块大小必须在 1..=256 个字符之间",
            ));
        }
        Ok(Self {
            chunk_chars,
            finish: FinishReason::Stop,
        })
    }

    /// 覆盖结束原因。
    ///
    /// `FinishReason::Length` 用于构造「本次调用结束但 Run 未结束」的场景：
    /// Worker 必须停留在 `running`，调用方才能再接一次 `step`。
    #[must_use]
    pub const fn with_finish(mut self, finish: FinishReason) -> Self {
        self.finish = finish;
        self
    }

    /// 当前块大小（字符）。
    #[must_use]
    pub const fn chunk_chars(&self) -> usize {
        self.chunk_chars
    }
}

impl Default for EchoModel {
    fn default() -> Self {
        Self {
            chunk_chars: DEFAULT_CHUNK_CHARS,
            finish: FinishReason::Stop,
        }
    }
}

impl ModelClient for EchoModel {
    fn complete(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
        // 必须按 `char` 切：按字节切会把中文和 emoji 切成非法 UTF-8，
        // 而 delta 会被原样写进事件与控制器，损坏会一路传到客户端。
        let chars: Vec<char> = request.prompt.chars().collect();
        let chunks = chars
            .chunks(self.chunk_chars)
            .map(|slice| slice.iter().collect::<String>())
            .collect();
        Ok(ModelResponse {
            chunks,
            finish: self.finish,
        })
    }

    /// 回显最后一条用户消息，不请求任何工具。
    ///
    /// 开发期链路只验证“循环 → 最终文本 → Worker”，不需要假的工具调用。
    fn chat(&mut self, request: &LoopRequest) -> Result<LoopResponse, AgentError> {
        let prompt = request
            .messages
            .iter()
            .rev()
            .find(|message| message.role == LoopRole::User)
            .map(|message| message.content.clone())
            .unwrap_or_default();
        Ok(LoopResponse {
            content: prompt,
            tool_calls: Vec::new(),
            finish: self.finish,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::MemorySnippet;
    use rein_domain::ids::RunId;
    use rein_domain::time::Timestamp;

    fn request(prompt: &str) -> ModelRequest {
        ModelRequest {
            run_id: RunId::new(),
            prompt: prompt.to_owned(),
            context: Vec::<MemorySnippet>::new(),
            system: None,
        }
    }

    fn at(ms: i64) -> Timestamp {
        Timestamp::from_millis(ms)
    }

    #[test]
    fn splits_by_char_and_round_trips() {
        let mut model = EchoModel::new(4).unwrap();
        let response = model.complete(&request("abcdefghij")).unwrap();
        assert_eq!(response.chunks, vec!["abcd", "efgh", "ij"]);
        assert_eq!(response.finish, FinishReason::Stop);
        assert_eq!(response.chunks.concat(), "abcdefghij");
    }

    #[test]
    fn multibyte_text_is_never_split_inside_a_codepoint() {
        let mut model = EchoModel::new(2).unwrap();
        let prompt = "中文测试👍🏽结尾";
        let response = model.complete(&request(prompt)).unwrap();
        // 拼接必须逐字符等价；若按字节切，这里会出现替换字符。
        assert_eq!(response.chunks.concat(), prompt);
        assert!(
            response
                .chunks
                .iter()
                .all(|chunk| chunk.chars().count() <= 2)
        );
    }

    #[test]
    fn empty_prompt_produces_no_chunks() {
        let mut model = EchoModel::new(8).unwrap();
        let response = model.complete(&request("")).unwrap();
        assert!(response.chunks.is_empty());
        assert_eq!(response.finish, FinishReason::Stop);
    }

    #[test]
    fn chunk_size_bounds_are_enforced_not_clamped() {
        assert!(EchoModel::new(0).is_err());
        assert!(EchoModel::new(MAX_CHUNK_CHARS + 1).is_err());
        assert_eq!(EchoModel::new(MIN_CHUNK_CHARS).unwrap().chunk_chars(), 1);
        assert_eq!(
            EchoModel::new(MAX_CHUNK_CHARS).unwrap().chunk_chars(),
            MAX_CHUNK_CHARS
        );
    }

    #[test]
    fn default_is_deterministic_across_calls() {
        let mut model = EchoModel::default();
        let first = model.complete(&request("确定性")).unwrap();
        let second = model.complete(&request("确定性")).unwrap();
        assert_eq!(first.chunks, second.chunks);
        assert_eq!(first.finish, second.finish);
    }

    #[test]
    fn finish_reason_can_be_overridden() {
        let mut model = EchoModel::new(4).unwrap().with_finish(FinishReason::Length);
        let response = model.complete(&request("abcdef")).unwrap();
        assert_eq!(response.chunks, vec!["abcd", "ef"]);
        assert_eq!(response.finish, FinishReason::Length);
    }

    #[test]
    fn drives_worker_to_completed_with_full_text() {
        use crate::run::RunRecord;
        use crate::worker::{RunWorker, WorkerSignal};

        let run_id = RunId::new();
        let conversation = rein_domain::ids::ConversationId::new();
        let record = RunRecord::new(run_id, conversation, at(0));
        let mut worker = RunWorker::start(record, request("abcdefghij"), at(1_000)).expect("启动");
        let mut model = EchoModel::new(4).unwrap();

        let signals = worker.step(&mut model, at(2_000)).expect("step");
        let deltas: Vec<&str> = signals
            .iter()
            .filter_map(|signal| match signal {
                WorkerSignal::Delta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(deltas, vec!["abcd", "efgh", "ij"]);
        // Stop 必须在同一批信号里给出终态，否则调用方会以为还要再 step。
        assert!(
            signals
                .iter()
                .any(|signal| matches!(signal, WorkerSignal::Completed { .. })),
            "正常结束必须产生 Completed，实际信号：{signals:?}"
        );
        assert!(worker.is_terminal());
        assert_eq!(worker.produced(), "abcdefghij");
    }
}
