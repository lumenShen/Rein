//! OpenAI 兼容的 `ModelClient` 实现。
//!
//! # 为什么是"OpenAI 兼容"而不是某一家
//!
//! `POST {base}/chat/completions` 这个形状已经是事实标准（OpenAI、DeepSeek、各家网关、
//! 本地 vLLM / ollama 都认）。把这层做成通用实现，换供应商只需要换 base URL 与模型名，
//! 不用改 Rein 的任何代码。
//!
//! # 为什么是阻塞的
//!
//! `rein_agent_core::ModelClient::complete` 是**同步**方法：agent-core 刻意不依赖 tokio，
//! 好让状态机在任何执行器里都能用。所以这里用阻塞 HTTP（ureq），由调用方放进阻塞任务。
//! 想要真正的流式（SSE 逐块到达），需要把端口改成异步——那是另一件事，见下方"已知取舍"。
//!
//! # 已知取舍
//!
//! 1. **不是真流式**：一次请求拿到完整回复，再按字符切成若干块交给 Worker。
//!    用户看到的仍是"逐段出现"（服务端每块之间有间隔），但首字延迟等于整段生成时间。
//!    要真流式得让端口支持回调或 channel，属于接口变更，先不做。
//! 2. **推理模型的坑**：`deepseek-v4.1-*` 这类模型会先输出 `reasoning_content`，
//!    它计入 `max_tokens`。给得太小就会 `finish_reason=length` 而 `content` 为空——
//!    表现为"模型什么都没说"。因此默认 `max_tokens` 取 4096，并且**把
//!    `content` 为空 + `length` 当成明确错误**，而不是返回空字符串让上层以为成功。
//! 3. **网关可能有额外要求**：本仓库验证过的网关要求 `x-opencode-session` 头，
//!    它与会话绑定（便于对方做路由与计费）。这里生成一个进程内稳定的会话 ID，
//!    可用配置覆盖。

#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod model_list;
pub mod provider;
pub mod store;

pub use store::{JsonFileStore, SecretStore, StoredConfig, StoredProvider};

pub use provider::{ActiveModel, Provider, ProviderRegistry};

use std::time::Duration;

use rein_agent_core::{
    AgentError, FinishReason, LoopMessage, LoopRequest, LoopResponse, LoopRole, LoopToolCall,
    ModelClient, ModelRequest, ModelResponse, ModelStep, ToolPrompt,
};
use serde::Deserialize;
use serde_json::{Value, json};

/// 默认最大输出 token 数。
///
/// 取 4096 而不是更小：推理模型的 `reasoning_content` 也计入这个额度，
/// 给小了会出现"思考完了但没来得及说话"（`content` 为空）。
pub const DEFAULT_MAX_TOKENS: u32 = 16384;

/// 单次请求的超时时间（秒）。
///
/// 给足 180 秒：1M 上下文 + 长输出的模型，一次调用跑一分多钟是正常的。
pub const DEFAULT_TIMEOUT_SECS: u64 = 180;

/// 每块的字符数。只影响"界面上每次出现多少字"，不影响完整性。
pub const DEFAULT_CHUNK_CHARS: usize = 12;

/// 连接配置。
#[derive(Debug, Clone)]
pub struct OpenAiConfig {
    /// 形如 `https://host/v1`（**不含** `/chat/completions`）。
    pub base_url: String,
    /// `Authorization: Bearer <key>`。
    pub api_key: String,
    /// 模型 ID，例如 `deepseek-v4.1-flash`。
    pub model: String,
    /// 额外的固定请求头（如网关要求的 `x-opencode-session`）。
    pub extra_headers: Vec<(String, String)>,
    /// 最大输出 token。
    pub max_tokens: u32,
    /// 超时。
    pub timeout: Duration,
    /// 切的块大小。
    pub chunk_chars: usize,
}

impl OpenAiConfig {
    /// 从环境变量读取配置。
    ///
    /// 需要的变量：
    /// - `REIN_AI_BASE_URL`（必填，缺了返回 `Ok(None)`）
    /// - `REIN_AI_API_KEY`（必填，缺了返回错误——有地址没钥匙是配置错误，不是"未启用"）
    /// - `REIN_AI_MODEL`（缺省 `deepseek-v4.1-flash`）
    /// - `REIN_AI_SESSION`（缺省用进程 ID 生成本进程稳定的值）
    ///
    /// 返回 `Ok(None)` 表示"没配置模型"，调用方应退回 `EchoModel`。
    ///
    /// # Errors
    ///
    /// 有 base URL 但没有 API key 时返回错误：这是配置写了一半，静默退回回显会让
    /// 用户以为模型在工作。
    pub fn from_env() -> Result<Option<Self>, String> {
        let base_url = std::env::var("REIN_AI_BASE_URL").unwrap_or_default();
        let base_url = base_url.trim();
        if base_url.is_empty() {
            return Ok(None);
        }
        let api_key = std::env::var("REIN_AI_API_KEY").unwrap_or_default();
        let api_key = api_key.trim().to_owned();
        if api_key.is_empty() {
            return Err("REIN_AI_API_KEY 缺失：已配置 REIN_AI_BASE_URL，但没有凭据".to_owned());
        }
        let model = std::env::var("REIN_AI_MODEL")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "deepseek-v4.1-flash".to_owned());
        let session = std::env::var("REIN_AI_SESSION")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("rein-{}", std::process::id()));
        let max_tokens = std::env::var("REIN_AI_MAX_TOKENS")
            .ok()
            .and_then(|value| value.trim().parse::<u32>().ok())
            .filter(|value| *value > 0)
            .unwrap_or(DEFAULT_MAX_TOKENS);

        Ok(Some(Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            api_key,
            model,
            extra_headers: vec![("x-opencode-session".to_owned(), session)],
            max_tokens,
            timeout: Duration::from_secs(DEFAULT_TIMEOUT_SECS),
            chunk_chars: DEFAULT_CHUNK_CHARS,
        }))
    }
}

/// OpenAI 兼容客户端。
#[derive(Debug)]
pub struct OpenAiModel {
    config: OpenAiConfig,
    agent: ureq::Agent,
}

impl OpenAiModel {
    /// 用给定配置构造。
    #[must_use]
    pub fn new(config: OpenAiConfig) -> Self {
        let agent = ureq::AgentBuilder::new()
            // 超时必须设：没有超时的话，一个挂住的上游会让 Run 永远停在 running，
            // 而客户端只能看到"还在生成"。
            .timeout(config.timeout)
            .build();
        Self { config, agent }
    }

    /// 只读配置（日志与 `/v1/protocol` 的能力声明用）。
    #[must_use]
    pub fn config(&self) -> &OpenAiConfig {
        &self.config
    }

    /// 组装请求体。
    ///
    /// `tools` 为空时不写 `tools` 字段：给一个不支持工具的模型塞空数组，有的网关会直接 400。
    fn build_body(&self, request: &ModelRequest, tools: &[ToolPrompt]) -> Value {
        // 系统提示与记忆片段合并成**一条** system 消息：
        // 两条 system 消息在多数兼容实现里能工作，但顺序不保证，而"你先看到时间还是先看到
        // 记忆"会影响模型先做什么。合成一条，顺序由我们定：技能/工具 → 记忆。
        let mut system = String::new();
        if let Some(base) = request.system.as_deref() {
            system.push_str(base.trim());
        }
        for snippet in &request.context {
            let content = snippet.content.trim();
            if content.is_empty() {
                continue;
            }
            if !system.is_empty() {
                system.push('\n');
            }
            system.push_str("- ");
            system.push_str(content);
        }

        let mut messages = Vec::new();
        if !system.is_empty() {
            messages.push(json!({
                "role": "system",
                "content": format!("以下是关于用户的已知事实，回答时可以参考，但不要逐条复述：\n{system}"),
            }));
        }
        messages.push(json!({ "role": "user", "content": request.prompt }));

        let mut body = json!({
            "model": self.config.model,
            "messages": messages,
            "max_tokens": self.config.max_tokens,
            // 显式关掉流式：本实现一次取回完整回复，再自行切块。
            "stream": false,
        });

        if !tools.is_empty() {
            let specs = tool_specs(tools);
            body["tools"] = Value::Array(specs);
            body["tool_choice"] = json!("auto");
        }
        body
    }

    /// 多步工具循环的请求体：完整消息历史 + 工具结果（`role=tool`）。
    fn build_chat_body(&self, request: &LoopRequest) -> Value {
        let mut messages = Vec::new();
        if let Some(system) = request.system.as_deref().map(str::trim) {
            if !system.is_empty() {
                messages.push(json!({ "role": "system", "content": system }));
            }
        }
        for message in &request.messages {
            messages.push(loop_message_to_wire(message));
        }
        let mut body = json!({
            "model": self.config.model,
            "messages": messages,
            "max_tokens": self.config.max_tokens,
            "stream": false,
        });
        if !request.tools.is_empty() {
            body["tools"] = Value::Array(tool_specs(&request.tools));
            body["tool_choice"] = json!("auto");
        }
        body
    }

    /// 发一次请求，返回第一个 choice。
    fn send(&self, body: &Value) -> Result<ChatChoice, AgentError> {
        let url = format!("{}/chat/completions", self.config.base_url);
        let mut call = self
            .agent
            .post(&url)
            .set("authorization", &format!("Bearer {}", self.config.api_key))
            .set("content-type", "application/json")
            .set("accept", "application/json");
        for (name, value) in &self.config.extra_headers {
            call = call.set(name, value);
        }

        let response = call
            .send_json(body)
            .map_err(|error| AgentError::ModelFailed {
                reason: describe_transport_error(error),
            })?;
        let status = response.status();
        let text = response
            .into_string()
            .map_err(|error| AgentError::ModelFailed {
                reason: format!("读取响应体失败：{error}"),
            })?;

        if status >= 400 {
            return Err(AgentError::ModelFailed {
                reason: format!("HTTP {status}: {}", truncate(&text, 300)),
            });
        }

        let parsed: ChatCompletion =
            serde_json::from_str(&text).map_err(|error| AgentError::ModelFailed {
                reason: format!(
                    "响应不是合法的 chat.completion：{error}；正文 {}",
                    truncate(&text, 300)
                ),
            })?;
        parsed
            .choices
            .into_iter()
            .next()
            .ok_or_else(|| AgentError::ModelFailed {
                reason: "响应里没有 choices".to_owned(),
            })
    }
}
impl ModelClient for OpenAiModel {
    fn complete(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
        let choice = self.send(&self.build_body(request, &[]))?;
        let content = choice.message.content.clone().unwrap_or_default();
        let finish = finish_of(choice.finish_reason.as_deref());
        ensure_not_empty(&content, &choice, self.config.max_tokens)?;
        Ok(ModelResponse {
            chunks: split_chunks(&content, self.config.chunk_chars),
            finish,
        })
    }

    /// 带工具的一步。
    ///
    /// 判定顺序很重要：**先看 `tool_calls`，再看正文**。模型请求工具时 `content` 通常是
    /// `null`，先判空内容会把"它想调工具"误报成"它什么都不说"。
    fn next_step(
        &mut self,
        request: &ModelRequest,
        tools: &[ToolPrompt],
    ) -> Result<ModelStep, AgentError> {
        let choice = self.send(&self.build_body(request, tools))?;

        if let Some(call) = choice
            .message
            .tool_calls
            .as_ref()
            .and_then(|list| list.first())
        {
            let name = call.function.name.clone().unwrap_or_default();
            if name.trim().is_empty() {
                return Err(AgentError::ModelFailed {
                    reason: "模型要求调用工具但没有给出工具名".to_owned(),
                });
            }
            let raw = call.function.arguments.clone().unwrap_or_default();
            let arguments = if raw.trim().is_empty() {
                Value::Object(serde_json::Map::new())
            } else {
                serde_json::from_str::<Value>(&raw).map_err(|error| AgentError::ModelFailed {
                    reason: format!(
                        "工具参数不是合法 JSON：{error}；原文 {}",
                        truncate(&raw, 200)
                    ),
                })?
            };
            return Ok(ModelStep::ToolCall(rein_agent_core::ToolCall {
                name,
                arguments,
            }));
        }

        let content = choice.message.content.clone().unwrap_or_default();
        let finish = finish_of(choice.finish_reason.as_deref());
        ensure_not_empty(&content, &choice, self.config.max_tokens)?;
        Ok(ModelStep::Text(ModelResponse {
            chunks: split_chunks(&content, self.config.chunk_chars),
            finish,
        }))
    }

    /// 多步工具循环的一步。
    ///
    /// 与 [`ModelClient::next_step`] 不同，这里把**所有** `tool_calls` 按 origin id
    /// 原样带回；只取第一条会让模型在多工具调用时永远等不到其余结果。
    fn chat(&mut self, request: &LoopRequest) -> Result<LoopResponse, AgentError> {
        let choice = self.send(&self.build_chat_body(request))?;
        let tool_calls = choice
            .message
            .tool_calls
            .as_ref()
            .map(|calls| {
                calls
                    .iter()
                    .map(|call| {
                        let name = call.function.name.clone().unwrap_or_default();
                        let raw = call.function.arguments.clone().unwrap_or_default();
                        let arguments = if raw.trim().is_empty() {
                            Value::Object(serde_json::Map::new())
                        } else {
                            serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| {
                                // 参数不合法时把原文放进对象，让循环把错误回灌给模型，
                                // 而不是让整次 Run 因为一个坏 JSON 终止。
                                json!({ "_raw": raw })
                            })
                        };
                        LoopToolCall {
                            id: call.id.clone().unwrap_or_default(),
                            name,
                            arguments,
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let content = choice.message.content.clone().unwrap_or_default();
        let finish = finish_of(choice.finish_reason.as_deref());
        if tool_calls.is_empty() {
            ensure_not_empty(&content, &choice, self.config.max_tokens)?;
        }
        Ok(LoopResponse {
            content,
            tool_calls,
            finish,
        })
    }
}

/// 工具参数声明：每个参数用名字 + JSON 类型。
fn tool_specs(tools: &[ToolPrompt]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            let mut properties = serde_json::Map::new();
            for (name, kind) in &tool.parameters {
                // 类型必须如实声明：全部写成 string 会让模型把数字发成 `"3"`，
                // 而工具里按数字解析拿不到、静默退回默认值。
                properties.insert(
                    name.clone(),
                    json!({ "type": kind, "description": format!("参数 {name}") }),
                );
            }
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.summary,
                    "parameters": {
                        "type": "object",
                        "properties": properties,
                    },
                },
            })
        })
        .collect()
}

/// 把循环消息转成 OpenAI 协议的 message 对象。
fn loop_message_to_wire(message: &LoopMessage) -> Value {
    let mut object = serde_json::Map::new();
    object.insert("role".to_owned(), json!(message.role.as_str()));
    if message.role == LoopRole::Assistant && !message.tool_calls.is_empty() {
        // 模型请求工具时 content 往往是空串；协议里必须是 null（不能是 ""）。
        object.insert(
            "content".to_owned(),
            if message.content.is_empty() {
                Value::Null
            } else {
                json!(message.content)
            },
        );
        let calls: Vec<Value> = message
            .tool_calls
            .iter()
            .map(|call| {
                json!({
                    "id": call.id,
                    "type": "function",
                    "function": {
                        "name": call.name,
                        "arguments": serde_json::to_string(&call.arguments)
                            .unwrap_or_else(|_| "{}".to_owned()),
                    },
                })
            })
            .collect();
        object.insert("tool_calls".to_owned(), Value::Array(calls));
    } else {
        object.insert("content".to_owned(), json!(message.content));
    }
    if message.role == LoopRole::Tool {
        object.insert(
            "tool_call_id".to_owned(),
            json!(message.tool_call_id.clone().unwrap_or_default()),
        );
    }
    Value::Object(object)
}

/// `finish_reason` → 内部枚举。
///
/// 其它取值（`content_filter` / `tool_calls` / 未知）都按"这次没正常说完"处理：
/// 让 Worker 保持非终态，由上层决定是否重试，而不是把半截内容当成完整回答。
fn finish_of(reason: Option<&str>) -> FinishReason {
    match reason {
        Some("stop") => FinishReason::Stop,
        _ => FinishReason::Length,
    }
}

/// 推理模型会在额度耗尽时"只思考不回答"，这是失败而不是"模型决定沉默"。
fn ensure_not_empty(content: &str, choice: &ChatChoice, max_tokens: u32) -> Result<(), AgentError> {
    if !content.trim().is_empty() {
        return Ok(());
    }
    let reasoning = choice
        .message
        .reasoning_content
        .as_deref()
        .map(str::trim)
        .unwrap_or_default();
    Err(AgentError::ModelFailed {
        reason: if reasoning.is_empty() {
            format!(
                "模型返回了空内容（finish_reason={:?}，max_tokens={max_tokens}）",
                choice.finish_reason
            )
        } else {
            format!(
                "模型只产出了思考内容、没有回答（思考 {} 字，finish_reason={:?}）。通常是 max_tokens 太小：推理与回答共用一个额度。",
                reasoning.chars().count(),
                choice.finish_reason
            )
        },
    })
}

/// 按 `char` 切块：按字节切会把中文与 emoji 切成非法 UTF-8，而 delta 会被原样写进事件。
fn split_chunks(content: &str, chunk_chars: usize) -> Vec<String> {
    let chars: Vec<char> = content.chars().collect();
    let size = chunk_chars.max(1);
    chars
        .chunks(size)
        .map(|slice| slice.iter().collect::<String>())
        .collect()
}
fn truncate(text: &str, limit_chars: usize) -> String {
    let mut out: String = text.chars().take(limit_chars).collect();
    if text.chars().count() > limit_chars {
        out.push('…');
    }
    out
}

/// 把 ureq 的传输错误翻成人话。
///
/// 分开处理"连不上"与"上游回了错误码"：前者通常是配置错（域名/端口），
/// 后者是鉴权/额度/模型名的问题，运维看到这两类该做的事完全不同。
fn describe_transport_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, response) => {
            let body = response.into_string().unwrap_or_default();
            format!("HTTP {code}: {}", truncate(&body, 300))
        }
        ureq::Error::Transport(transport) => format!("传输失败：{transport}"),
    }
}

/// 一次工具调用请求。
#[derive(Debug, Deserialize)]
struct ToolCallDto {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: ToolFunctionDto,
}

#[derive(Debug, Default, Deserialize)]
struct ToolFunctionDto {
    #[serde(default)]
    name: Option<String>,
    /// 参数是**字符串**形式的 JSON（OpenAI 协议如此），不是嵌套对象。
    #[serde(default)]
    arguments: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChatCompletion {
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    #[serde(default)]
    message: ChatMessage,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct ChatMessage {
    #[serde(default)]
    content: Option<String>,
    /// 推理模型特有：思考过程。不展示给用户，只用于诊断"为什么没有回答"。
    #[serde(default)]
    reasoning_content: Option<String>,
    /// 模型要求调用的工具（OpenAI `tool_calls`）。
    #[serde(default)]
    tool_calls: Option<Vec<ToolCallDto>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> OpenAiConfig {
        OpenAiConfig {
            base_url: "http://127.0.0.1:1".to_owned(),
            api_key: "k".to_owned(),
            model: "m".to_owned(),
            extra_headers: vec![],
            max_tokens: 128,
            timeout: Duration::from_millis(50),
            chunk_chars: 4,
        }
    }

    #[test]
    fn request_body_puts_memory_in_system_and_prompt_in_user() {
        let model = OpenAiModel::new(config());
        let request = ModelRequest {
            run_id: rein_domain::ids::RunId::new(),
            prompt: "今天有什么安排".to_owned(),
            system: None,
            context: vec![
                rein_agent_core::MemorySnippet {
                    memory_id: "m1".to_owned(),
                    kind: rein_agent_core::MemoryKind::Semantic,
                    scope: "rein.ai-chat".to_owned(),
                    content: "用户偏好上午专注".to_owned(),
                    confidence: 0.9,
                    sensitivity: rein_agent_core::MemorySensitivity::Normal,
                    status: rein_agent_core::MemoryStatus::Active,
                },
                rein_agent_core::MemorySnippet {
                    memory_id: "m2".to_owned(),
                    kind: rein_agent_core::MemoryKind::Semantic,
                    scope: "rein.ai-chat".to_owned(),
                    content: "   ".to_owned(),
                    confidence: 0.9,
                    sensitivity: rein_agent_core::MemorySensitivity::Normal,
                    status: rein_agent_core::MemoryStatus::Active,
                },
            ],
        };

        let body = model.build_body(&request, &[]);
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2, "一条 system + 一条 user");
        assert_eq!(messages[0]["role"], "system");
        assert!(
            messages[0]["content"]
                .as_str()
                .unwrap()
                .contains("用户偏好上午专注"),
            "记忆必须进 system"
        );
        assert!(
            !messages[0]["content"].as_str().unwrap().contains("   "),
            "空片段必须被跳过"
        );
        assert_eq!(messages[1]["role"], "user");
        assert_eq!(messages[1]["content"], "今天有什么安排");
        assert_eq!(body["stream"], false, "本实现不做 SSE");
    }

    #[test]
    fn unreachable_endpoint_reports_a_model_failure() {
        let mut model = OpenAiModel::new(config());
        let request = ModelRequest {
            run_id: rein_domain::ids::RunId::new(),
            prompt: "hi".to_owned(),
            context: Vec::new(),
            system: None,
        };
        let error = model.complete(&request).expect_err("连不上必须报错");
        assert!(
            matches!(error, AgentError::ModelFailed { .. }),
            "必须是 ModelFailed，实际: {error:?}"
        );
    }
}

// ---------------------------------------------------------------------------
// 连通性测试
// ---------------------------------------------------------------------------

/// 一次连通性测试的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PingOutcome {
    /// 是否成功。
    pub ok: bool,
    /// 上游 HTTP 状态码（连不上时为 0）。
    pub status: u16,
    /// 上游报告的模型数量（解析不出来时为 0）。
    pub model_count: usize,
    /// 给用户看的一句话。失败时包含上游原文，最长 300 字。
    pub message: String,
}

/// 打一次 `{base}/models`，判断"这个服务商 + 这把钥匙到底能不能用"。
///
/// # 为什么放在这个 crate 而不是服务端路由里
///
/// HTTP 客户端（ureq）与"服务商的约定"（鉴权头、`/models` 路径、网关私有头）都属于
/// 模型接入层。让服务端路由直接拿 HTTP 客户端，等于把这份知识复制到第二个地方。
///
/// # 为什么测 `/models` 而不是发对话
///
/// 便宜、无副作用，而且顺带回答"这把钥匙看得到哪些模型"——那正是用户下一步要问的。
#[must_use]
pub fn ping_provider(
    base_url: &str,
    api_key: &str,
    extra_headers: &[(String, String)],
) -> PingOutcome {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .build();
    let mut request = agent
        .get(&url)
        .set("authorization", &format!("Bearer {api_key}"))
        .set("accept", "application/json");
    for (name, value) in extra_headers {
        request = request.set(name, value);
    }

    match request.call() {
        Ok(response) => {
            let status = response.status();
            let text = response.into_string().unwrap_or_default();
            let model_count = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|value| {
                    value
                        .get("data")
                        .and_then(|data| data.as_array())
                        .map(Vec::len)
                })
                .unwrap_or(0);
            PingOutcome {
                ok: true,
                status,
                model_count,
                message: format!("连接成功，这把密钥可以看到 {model_count} 个模型"),
            }
        }
        Err(error) => {
            let (status, message) = match error {
                ureq::Error::Status(code, response) => {
                    let body = response.into_string().unwrap_or_default();
                    let mut trimmed: String = body.chars().take(300).collect();
                    if body.chars().count() > 300 {
                        trimmed.push('…');
                    }
                    (code, format!("服务商返回 HTTP {code}：{trimmed}"))
                }
                ureq::Error::Transport(transport) => (0_u16, format!("连不上：{transport}")),
            };
            PingOutcome {
                ok: false,
                status,
                model_count: 0,
                message,
            }
        }
    }
}
