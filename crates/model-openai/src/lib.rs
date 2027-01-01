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
pub mod presets;
pub mod provider;
pub mod reasoning;
pub mod responses;
pub mod store;

pub use store::{
    JsonFileStore, SecretStore, StoredChatProcessSettings, StoredConfig, StoredEmbeddingConfig,
    StoredHeader, StoredModelSetting, StoredProvider,
};

pub use presets::{
    PROVIDER_PRESETS, ProviderPreset, allows_keyless_base_url, find_preset, is_lan_base_url,
    is_local_base_url,
};
pub use provider::{ActiveModel, Provider, ProviderRegistry};
pub use reasoning::{ReasoningDialect, ReasoningParams};

use std::time::Duration;

use rein_agent_core::{
    AgentError, FinishReason, LoopMessage, LoopRequest, LoopResponse, LoopRole, LoopToolCall,
    ModelClient, ModelRequest, ModelResponse, ModelStep, ToolPrompt,
};
use serde::{Deserialize, Serialize};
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

/// 对话 API 协议格式（移植自 AI-Butler `llm/mod.rs` 的 `ALL_API_FORMATS`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ApiFormat {
    /// `POST {base}/chat/completions`（默认，兼容云端与本地 vLLM / Ollama / LM Studio）。
    #[default]
    Chat,
    /// `POST {base}/responses`（OpenAI Responses API，如 AMR Link 的 responses 端点）。
    Responses,
}

impl ApiFormat {
    /// 解析字符串（大小写不敏感；未知值报错）。
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "chat" | "chat_completions" | "chat/completions" => Ok(Self::Chat),
            "responses" | "response" => Ok(Self::Responses),
            other => Err(format!(
                "不支持的 API 格式：{other}（支持 chat 或 responses）"
            )),
        }
    }

    /// 线上标识。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Responses => "responses",
        }
    }
}

/// 连接配置。
#[derive(Debug, Clone)]
pub struct OpenAiConfig {
    /// 形如 `https://host/v1`（**不含** `/chat/completions`）。
    pub base_url: String,
    /// `Authorization: Bearer <key>`；本地服务无 key 时为空串（不发 Authorization 头）。
    pub api_key: String,
    /// 模型 ID，例如 `deepseek-v4.1-flash`。
    pub model: String,
    /// API 协议格式（chat / responses）。
    pub api_format: ApiFormat,
    /// 额外的固定请求头（如网关要求的 `x-opencode-session`）。
    pub extra_headers: Vec<(String, String)>,
    /// 最大输出 token。
    pub max_tokens: u32,
    /// 推理参数（方言 + 档位）；`None` 表示不发送推理字段。
    pub reasoning: Option<ReasoningParams>,
    /// 采样温度；`None` 表示不发送 `temperature`（走服务端默认）。
    pub temperature: Option<f64>,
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
    /// - `REIN_AI_API_KEY`（云端必填；本机地址 `localhost`/`127.*` 可缺省，表示免密）
    /// - `REIN_AI_MODEL`（缺省 `deepseek-v4.1-flash`）
    /// - `REIN_AI_API_FORMAT`（可选，`chat` 或 `responses`，默认 `chat`）
    ///
    /// 返回 `Ok(None)` 表示"没配置模型"，调用方应退回 `EchoModel`。
    ///
    /// # Errors
    ///
    /// 非本机地址有 base URL 但没有 API key 时返回错误。
    pub fn from_env() -> Result<Option<Self>, String> {
        let base_url = std::env::var("REIN_AI_BASE_URL").unwrap_or_default();
        let base_url = base_url.trim();
        if base_url.is_empty() {
            return Ok(None);
        }
        let api_key = std::env::var("REIN_AI_API_KEY").unwrap_or_default();
        let api_key = api_key.trim().to_owned();
        if api_key.is_empty() && !allows_keyless_base_url(base_url) {
            return Err("REIN_AI_API_KEY 缺失：已配置 REIN_AI_BASE_URL，但没有凭据".to_owned());
        }
        let api_format = match std::env::var("REIN_AI_API_FORMAT") {
            Ok(raw) if !raw.trim().is_empty() => ApiFormat::parse(&raw)?,
            _ => ApiFormat::Chat,
        };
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
        let reasoning = ReasoningParams::from_config(
            &std::env::var("REIN_AI_REASONING_DIALECT").unwrap_or_default(),
            &std::env::var("REIN_AI_REASONING_EFFORT").unwrap_or_default(),
        );

        let extra_headers = if base_url.contains("opencode.ai") {
            vec![("x-opencode-session".to_owned(), session)]
        } else {
            Vec::new()
        };
        Ok(Some(Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            api_key,
            model,
            api_format,
            extra_headers,
            max_tokens,
            reasoning,
            temperature: None,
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

    /// 发一次请求，按 `config.api_format` 分发到 `/chat/completions` 或 `/responses`。
    fn send(&self, body: &Value) -> Result<CompletionOutcome, AgentError> {
        let (endpoint, mut body) = match self.config.api_format {
            ApiFormat::Chat => ("chat/completions", body.clone()),
            ApiFormat::Responses => ("responses", body.clone()),
        };
        if let Some(map) = body.as_object_mut() {
            if let (Some(reasoning), ApiFormat::Chat) =
                (&self.config.reasoning, self.config.api_format)
            {
                reasoning.apply_to_chat_body(map);
            } else if let (Some(reasoning), ApiFormat::Responses) =
                (&self.config.reasoning, self.config.api_format)
            {
                reasoning.apply_to_responses_body(map);
            }
            // Chat Completions 的模型级温度覆盖；Responses 部分模型不接受该字段，保持原样。
            if self.config.api_format == ApiFormat::Chat
                && let Some(temperature) = self.config.temperature
            {
                map.insert("temperature".into(), json!(temperature));
            }
        }
        let url = format!("{}/{}", self.config.base_url, endpoint);
        let mut call = self
            .agent
            .post(&url)
            .set("content-type", "application/json")
            .set("accept", "application/json");
        if !self.config.api_key.trim().is_empty() {
            call = call.set("authorization", &format!("Bearer {}", self.config.api_key));
        }
        for (name, value) in &self.config.extra_headers {
            call = call.set(name, value);
        }

        let response = call
            .send_json(&body)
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

        match self.config.api_format {
            ApiFormat::Chat => {
                let parsed: ChatCompletion =
                    serde_json::from_str(&text).map_err(|error| AgentError::ModelFailed {
                        reason: format!(
                            "响应不是合法的 chat.completion：{error}；正文 {}",
                            truncate(&text, 300)
                        ),
                    })?;
                let choice =
                    parsed
                        .choices
                        .into_iter()
                        .next()
                        .ok_or_else(|| AgentError::ModelFailed {
                            reason: "响应里没有 choices".to_owned(),
                        })?;
                Ok(CompletionOutcome {
                    content: choice.message.content.unwrap_or_default(),
                    reasoning: choice.message.reasoning_content.unwrap_or_default(),
                    tool_calls: choice.message.tool_calls.unwrap_or_default(),
                    finish_reason: choice.finish_reason,
                })
            }
            ApiFormat::Responses => {
                let value: Value =
                    serde_json::from_str(&text).map_err(|error| AgentError::ModelFailed {
                        reason: format!(
                            "响应不是合法 JSON：{error}；正文 {}",
                            truncate(&text, 300)
                        ),
                    })?;
                if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
                    return Err(AgentError::ModelFailed {
                        reason: format!(
                            "Responses 上游错误：{}",
                            truncate(&error.to_string(), 300)
                        ),
                    });
                }
                let parsed = responses::parse_response(&value).map_err(|reason| {
                    AgentError::ModelFailed {
                        reason: format!("{reason}；正文 {}", truncate(&text, 300)),
                    }
                })?;
                Ok(CompletionOutcome {
                    content: parsed.text,
                    reasoning: parsed.reasoning,
                    tool_calls: parsed
                        .tool_calls
                        .into_iter()
                        .map(|(id, name, arguments)| ToolCallDto {
                            id: Some(id),
                            function: ToolFunctionDto {
                                name: Some(name),
                                arguments: Some(arguments),
                            },
                        })
                        .collect(),
                    finish_reason: parsed.finish_reason,
                })
            }
        }
    }
}
impl ModelClient for OpenAiModel {
    fn complete(&mut self, request: &ModelRequest) -> Result<ModelResponse, AgentError> {
        let body = match self.config.api_format {
            ApiFormat::Chat => self.build_body(request, &[]),
            ApiFormat::Responses => responses::build_single_body(
                &self.config.model,
                self.config.max_tokens,
                request,
                &[],
                &[],
            ),
        };
        let outcome = self.send(&body)?;
        let finish = finish_of(outcome.finish_reason.as_deref());
        ensure_not_empty(&outcome, self.config.max_tokens)?;
        Ok(ModelResponse {
            chunks: split_chunks(&outcome.content, self.config.chunk_chars),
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
        let body = match self.config.api_format {
            ApiFormat::Chat => self.build_body(request, tools),
            ApiFormat::Responses => responses::build_single_body(
                &self.config.model,
                self.config.max_tokens,
                request,
                tools,
                &[],
            ),
        };
        let outcome = self.send(&body)?;

        if let Some(call) = outcome.tool_calls.first() {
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

        let finish = finish_of(outcome.finish_reason.as_deref());
        ensure_not_empty(&outcome, self.config.max_tokens)?;
        Ok(ModelStep::Text(ModelResponse {
            chunks: split_chunks(&outcome.content, self.config.chunk_chars),
            finish,
        }))
    }

    /// 多步工具循环的一步。
    ///
    /// 与 [`ModelClient::next_step`] 不同，这里把**所有** `tool_calls` 按 origin id
    /// 原样带回；只取第一条会让模型在多工具调用时永远等不到其余结果。
    fn chat(&mut self, request: &LoopRequest) -> Result<LoopResponse, AgentError> {
        let body = match self.config.api_format {
            ApiFormat::Chat => self.build_chat_body(request),
            ApiFormat::Responses => {
                responses::build_loop_body(&self.config.model, self.config.max_tokens, request, &[])
            }
        };
        let outcome = self.send(&body)?;
        let tool_calls = outcome
            .tool_calls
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
            .collect::<Vec<_>>();
        if tool_calls.is_empty() {
            ensure_not_empty(&outcome, self.config.max_tokens)?;
        }
        Ok(LoopResponse {
            content: outcome.content,
            tool_calls,
            finish: finish_of(outcome.finish_reason.as_deref()),
        })
    }
}

/// 工具参数说明：已知参数给出准确的中文描述与 `required`，未知参数退回通用文案。
fn parameter_description(name: &str) -> String {
    match name {
        "query" => {
            "要检索的记忆关键词或完整问题，例如「我对什么食物过敏」「出差去了哪个城市」".to_owned()
        }
        "limit" => "最多返回的记忆条数，默认 5，最大 20".to_owned(),
        "text" => "要写入的文本内容".to_owned(),
        _ => format!("参数 {name}"),
    }
}

/// 判断某参数是否必填（供 JSON Schema 的 `required` 使用）。
fn parameter_required(tool_name: &str, param_name: &str) -> bool {
    match tool_name {
        "search_memory" => param_name == "query",
        "profile.remember" | "notes.save" => param_name == "text",
        _ => false,
    }
}

fn parameters_object(tools_item: &ToolPrompt) -> Value {
    let mut properties = serde_json::Map::new();
    let mut required = Vec::new();
    for (name, kind) in &tools_item.parameters {
        // 类型必须如实声明：全部写成 string 会让模型把数字发成 `"3"`，
        // 而工具里按数字解析拿不到、静默退回默认值。
        properties.insert(
            name.clone(),
            json!({ "type": kind, "description": parameter_description(name) }),
        );
        if parameter_required(&tools_item.name, name) {
            required.push(json!(name));
        }
    }
    let mut schema = json!({
        "type": "object",
        "properties": properties,
    });
    if !required.is_empty() {
        schema["required"] = Value::Array(required);
    }
    schema
}

/// 工具参数声明：Chat Completions 的 `{type:"function", function:{...}}` 包装形状。
fn tool_specs(tools: &[ToolPrompt]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.summary,
                    "parameters": parameters_object(tool),
                },
            })
        })
        .collect()
}

/// 工具参数声明：Responses API 的扁平形状（无 `function` 包装层）。
#[must_use]
pub fn flat_tool_specs(tools: &[ToolPrompt]) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            json!({
                "type": "function",
                "name": tool.name,
                "description": tool.summary,
                "parameters": parameters_object(tool),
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
        Some("stop") | Some("completed") => FinishReason::Stop,
        _ => FinishReason::Length,
    }
}

/// 协议无关的一次模型输出。
#[derive(Debug)]
struct CompletionOutcome {
    content: String,
    reasoning: String,
    tool_calls: Vec<ToolCallDto>,
    finish_reason: Option<String>,
}

/// 推理模型会在额度耗尽时"只思考不回答"，这是失败而不是"模型决定沉默"。
fn ensure_not_empty(outcome: &CompletionOutcome, max_tokens: u32) -> Result<(), AgentError> {
    if !outcome.content.trim().is_empty() {
        return Ok(());
    }
    let reasoning = outcome.reasoning.trim();
    Err(AgentError::ModelFailed {
        reason: if reasoning.is_empty() {
            format!(
                "模型返回了空内容（finish_reason={:?}，max_tokens={max_tokens}）",
                outcome.finish_reason
            )
        } else {
            format!(
                "模型只产出了思考内容、没有回答（思考 {} 字，finish_reason={:?}）。通常是 max_tokens 太小：推理与回答共用一个额度。",
                reasoning.chars().count(),
                outcome.finish_reason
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
    #[serde(default)]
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
            api_format: ApiFormat::Chat,
            extra_headers: vec![],
            max_tokens: 128,
            reasoning: None,
            temperature: None,
            timeout: Duration::from_millis(50),
            chunk_chars: 4,
        }
    }

    #[test]
    fn search_memory_tool_schema_has_required_query_and_descriptions() {
        let specs = tool_specs(&[ToolPrompt {
            name: "search_memory".to_owned(),
            summary: "检索长期记忆".to_owned(),
            parameters: vec![
                ("query".to_owned(), "string"),
                ("limit".to_owned(), "integer"),
            ],
        }]);
        let params = &specs[0]["function"]["parameters"];
        assert_eq!(params["required"], json!(["query"]));
        assert_eq!(params["properties"]["limit"]["type"], "integer");
        assert!(
            params["properties"]["query"]["description"]
                .as_str()
                .unwrap()
                .contains("记忆")
        );
        let flat = flat_tool_specs(&[ToolPrompt {
            name: "search_memory".to_owned(),
            summary: "检索长期记忆".to_owned(),
            parameters: vec![("query".to_owned(), "string")],
        }]);
        assert_eq!(flat[0]["name"], "search_memory");
        assert!(flat[0].get("function").is_none());
    }

    #[test]
    fn responses_format_builds_input_body() {
        let mut cfg = config();
        cfg.api_format = ApiFormat::Responses;
        let model = OpenAiModel::new(cfg);
        assert_eq!(model.config().api_format, ApiFormat::Responses);
        let body = responses::build_loop_body(
            "m",
            128,
            &LoopRequest {
                system: Some("sys".to_owned()),
                messages: vec![LoopMessage::user("hi")],
                tools: vec![],
            },
            &[],
        );
        assert_eq!(body["input"][0]["role"], "system");
        assert_eq!(body["input"][1]["content"][0]["type"], "input_text");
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
    let mut request = agent.get(&url).set("accept", "application/json");
    if !api_key.trim().is_empty() {
        request = request.set("authorization", &format!("Bearer {api_key}"));
    }
    for (name, value) in extra_headers {
        request = request.set(name, value);
    }

    match request.call() {
        Ok(response) => {
            let status = response.status();
            let text = response.into_string().unwrap_or_default();
            let model_count = parse_remote_models(&text).map(|m| m.len()).unwrap_or(0);
            PingOutcome {
                ok: true,
                status,
                model_count,
                message: if api_key.trim().is_empty() {
                    format!("连接成功（免密），共获取到 {model_count} 个模型")
                } else {
                    format!("连接成功，这把密钥可以看到 {model_count} 个模型")
                },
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

// ---------------------------------------------------------------------------
// 远端模型列表拉取（`GET {base}/models`）
// ---------------------------------------------------------------------------

/// 从上游 `/models` 读到的模型元信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteModelInfo {
    pub id: String,
    pub context_window: Option<u32>,
    pub supports_tools: bool,
}

/// 解析 `/models` 响应：兼容 OpenAI `{"data":[{"id":...}]}` 与 Ollama 原生 `{"models":[{"name":...}]}`。
#[must_use]
pub fn parse_remote_models(text: &str) -> Option<Vec<RemoteModelInfo>> {
    let value: Value = serde_json::from_str(text).ok()?;
    let items = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))?;
    let mut out: Vec<RemoteModelInfo> = Vec::new();
    for item in items {
        let id = item
            .get("id")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty());
        let Some(id) = id else { continue };
        if out
            .iter()
            .any(|existing: &RemoteModelInfo| existing.id == id)
        {
            continue;
        }
        let context_window = ["context_length", "context_window", "max_context_length"]
            .iter()
            .find_map(|key| item.get(*key).and_then(Value::as_u64))
            .and_then(|n| u32::try_from(n).ok());
        let supports_tools = item
            .get("supported_parameters")
            .and_then(Value::as_array)
            .is_none_or(|params| {
                params
                    .iter()
                    .any(|p| p.as_str() == Some("tools") || p.as_str() == Some("tool_choice"))
            });
        out.push(RemoteModelInfo {
            id: id.to_owned(),
            context_window,
            supports_tools,
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Some(out)
}

/// 拉取服务商可用模型列表。允许无 Key（本地模型）调用；失败时返回人话错误（不含明文 Key）。
pub fn list_remote_models(
    base_url: &str,
    api_key: &str,
    extra_headers: &[(String, String)],
) -> Result<Vec<RemoteModelInfo>, String> {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .build();
    let mut request = agent.get(&url).set("accept", "application/json");
    if !api_key.trim().is_empty() {
        request = request.set("authorization", &format!("Bearer {api_key}"));
    }
    for (name, value) in extra_headers {
        request = request.set(name, value);
    }
    let response = request.call().map_err(describe_transport_error)?;
    let text = response
        .into_string()
        .map_err(|error| format!("读取模型列表失败：{error}"))?;
    parse_remote_models(&text)
        .ok_or_else(|| "服务商返回的模型列表格式无法识别（期望 data 或 models 数组）".to_owned())
}

// ---------------------------------------------------------------------------
// 向量嵌入（`POST {base}/embeddings`）：供记忆语义检索使用
// ---------------------------------------------------------------------------

/// 调用 OpenAI 兼容 `/embeddings` 批量生成向量（L2 归一化后返回）。
///
/// 支持云端（OpenAI `text-embedding-3-*`、硅基流动 `BAAI/bge-m3`、百炼 `text-embedding-v4`）
/// 与本地（Ollama `http://127.0.0.1:11434/v1` + `nomic-embed-text` 等）。
/// 报错信息绝不包含明文 API Key。
pub fn embed_texts(
    base_url: &str,
    api_key: &str,
    model: &str,
    inputs: &[String],
    extra_headers: &[(String, String)],
) -> Result<Vec<Vec<f32>>, String> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let trimmed = base_url.trim().trim_end_matches('/');
    let url = if trimmed.ends_with("/embeddings") {
        trimmed.to_owned()
    } else {
        format!("{trimmed}/embeddings")
    };
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(60))
        .build();
    let mut out = Vec::with_capacity(inputs.len());
    // 分批调用：单次批太大会撞部分网关的 batch 上限。
    for chunk in inputs.chunks(32) {
        let mut call = agent
            .post(&url)
            .set("content-type", "application/json")
            .set("accept", "application/json");
        if !api_key.trim().is_empty() {
            call = call.set("authorization", &format!("Bearer {api_key}"));
        }
        for (name, value) in extra_headers {
            call = call.set(name, value);
        }
        let body = json!({ "model": model, "input": chunk });
        let response = call.send_json(&body).map_err(|error| match error {
            ureq::Error::Status(code, response) => {
                let text = response.into_string().unwrap_or_default();
                format!("向量服务返回 HTTP {code}：{}", truncate(&text, 240))
            }
            ureq::Error::Transport(transport) => format!("连不上向量服务：{transport}"),
        })?;
        let text = response
            .into_string()
            .map_err(|error| format!("读取向量响应失败：{error}"))?;
        let value: Value = serde_json::from_str(&text)
            .map_err(|error| format!("向量响应不是合法 JSON：{error}"))?;
        let data = value
            .get("data")
            .and_then(Value::as_array)
            .ok_or_else(|| "向量响应缺少 data 数组".to_owned())?;
        if data.len() != chunk.len() {
            return Err(format!(
                "向量数量不匹配：请求 {} 条，返回 {} 条",
                chunk.len(),
                data.len()
            ));
        }
        let mut indexed: Vec<(usize, Vec<f32>)> = Vec::with_capacity(data.len());
        for (position, item) in data.iter().enumerate() {
            let index = item
                .get("index")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(position);
            let raw = item
                .get("embedding")
                .and_then(Value::as_array)
                .ok_or_else(|| "向量条目缺少 embedding 数组".to_owned())?;
            let vector: Vec<f32> = raw
                .iter()
                .filter_map(Value::as_f64)
                .map(|n| n as f32)
                .collect();
            if vector.is_empty() || vector.len() != raw.len() {
                return Err("向量维度为空或含非数值元素".to_owned());
            }
            indexed.push((index, vector));
        }
        indexed.sort_by_key(|(index, _)| *index);
        for (expected, (_, vector)) in indexed.into_iter().enumerate() {
            if expected >= chunk.len() {
                return Err("向量 index 越界".to_owned());
            }
            out.push(normalize_l2(vector));
        }
    }
    if out.iter().any(|v| v.len() != out[0].len()) {
        return Err("返回向量的维度不一致".to_owned());
    }
    Ok(out)
}

fn normalize_l2(mut vector: Vec<f32>) -> Vec<f32> {
    let norm = vector
        .iter()
        .map(|v| f64::from(*v) * f64::from(*v))
        .sum::<f64>()
        .sqrt();
    if norm > f64::EPSILON {
        for slot in &mut vector {
            *slot = (f64::from(*slot) / norm) as f32;
        }
    }
    vector
}
