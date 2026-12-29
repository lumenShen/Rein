//! OpenAI Responses 协议（`POST {base}/responses`）请求/响应转换。
//!
//! 移植自 AI-Butler `llm/responses_api.rs` 的非流式部分（Rein 的 `ModelClient` 是阻塞整段返回）：
//! - 消息放扁平 `input` 数组；助手消息文本 part 类型为 `output_text`，其余为 `input_text`；
//! - 助手工具调用是独立 `function_call` item，工具结果是 `function_call_output`；
//! - 工具声明是扁平 `{type:"function", name, description, parameters}`，无 `function` 包装层；
//! - 输出上限字段是 `max_output_tokens`（不是 `max_tokens`）。

use serde_json::{Value, json};

use rein_agent_core::{LoopMessage, LoopRequest, LoopRole, ModelRequest, ToolPrompt};

/// 一次 Responses 调用的解析结果（已归一成与 Chat 无关的形状）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedResponse {
    pub text: String,
    pub reasoning: String,
    /// `(call_id, name, arguments_json_string)`。
    pub tool_calls: Vec<(String, String, String)>,
    pub finish_reason: Option<String>,
}

/// `ModelRequest`（单轮 + 可选记忆片段）→ Responses 请求体。
pub fn build_single_body(
    model: &str,
    max_tokens: u32,
    request: &ModelRequest,
    tools: &[ToolPrompt],
    extra_tools: &[Value],
) -> Value {
    let mut input = Vec::new();
    let mut system = request.system.clone().unwrap_or_default();
    for snippet in &request.context {
        let content = snippet.content.trim();
        if !content.is_empty() {
            if !system.is_empty() {
                system.push('\n');
            }
            system.push_str("- ");
            system.push_str(content);
        }
    }
    if !system.trim().is_empty() {
        input.push(message_item("system", system.trim()));
    }
    input.push(message_item("user", &request.prompt));
    finish_body(model, max_tokens, &input, tools, extra_tools)
}

/// `LoopRequest`（多轮工具历史）→ Responses 请求体。
pub fn build_loop_body(
    model: &str,
    max_tokens: u32,
    request: &LoopRequest,
    extra_tools: &[Value],
) -> Value {
    let mut input = Vec::new();
    if let Some(system) = request.system.as_deref().map(str::trim) {
        if !system.is_empty() {
            input.push(message_item("system", system));
        }
    }
    for message in &request.messages {
        push_loop_message(&mut input, message);
    }
    finish_body(model, max_tokens, &input, &request.tools, extra_tools)
}

fn finish_body(
    model: &str,
    max_tokens: u32,
    input: &[Value],
    tools: &[ToolPrompt],
    extra_tools: &[Value],
) -> Value {
    let mut body = json!({
        "model": model,
        "input": input,
        "max_output_tokens": max_tokens,
        "stream": false,
    });
    let mut all_tools = crate::flat_tool_specs(tools);
    all_tools.extend_from_slice(extra_tools);
    if !all_tools.is_empty() {
        body["tools"] = Value::Array(all_tools);
        body["tool_choice"] = json!("auto");
    }
    body
}

fn message_item(role: &str, text: &str) -> Value {
    let part_type = if role == "assistant" {
        "output_text"
    } else {
        "input_text"
    };
    json!({
        "type": "message",
        "role": role,
        "content": [{ "type": part_type, "text": text }],
    })
}

fn push_loop_message(items: &mut Vec<Value>, message: &LoopMessage) {
    if message.role == LoopRole::Tool {
        items.push(json!({
            "type": "function_call_output",
            "call_id": message.tool_call_id.clone().unwrap_or_default(),
            "output": message.content,
        }));
        return;
    }
    if !message.content.is_empty() || message.tool_calls.is_empty() {
        items.push(message_item(message.role.as_str(), &message.content));
    }
    for call in &message.tool_calls {
        items.push(json!({
            "type": "function_call",
            "call_id": call.id,
            "name": call.name,
            "arguments": serde_json::to_string(&call.arguments).unwrap_or_else(|_| "{}".to_owned()),
        }));
    }
}

/// 解析非流式 Responses 响应 JSON。
pub fn parse_response(value: &Value) -> Result<ParsedResponse, String> {
    let status = value.get("status").and_then(Value::as_str);
    let finish_reason = if status == Some("incomplete") {
        Some("length".to_owned())
    } else {
        status.map(str::to_owned)
    };
    let mut parsed = ParsedResponse {
        finish_reason,
        ..ParsedResponse::default()
    };
    let output = value
        .get("output")
        .and_then(Value::as_array)
        .ok_or_else(|| "Responses 响应缺少 output 数组".to_owned())?;
    for item in output {
        match item.get("type").and_then(Value::as_str).unwrap_or("") {
            "message" => {
                if let Some(parts) = item.get("content").and_then(Value::as_array) {
                    for part in parts {
                        match part.get("type").and_then(Value::as_str).unwrap_or("") {
                            "output_text" | "text" => {
                                if let Some(text) = part.get("text").and_then(Value::as_str) {
                                    parsed.text.push_str(text);
                                }
                            }
                            "reasoning_text" => {
                                if let Some(text) = part.get("text").and_then(Value::as_str) {
                                    parsed.reasoning.push_str(text);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
            "function_call" => {
                let call_id = item
                    .get("call_id")
                    .or_else(|| item.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let name = item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let arguments = item
                    .get("arguments")
                    .and_then(Value::as_str)
                    .unwrap_or("{}")
                    .to_owned();
                if !name.is_empty() {
                    parsed.tool_calls.push((call_id, name, arguments));
                }
            }
            _ => {}
        }
    }
    if parsed.text.is_empty() {
        if let Some(top_text) = value.get("output_text").and_then(Value::as_str) {
            parsed.text.push_str(top_text);
        }
    }
    if parsed.finish_reason.is_none() {
        parsed.finish_reason = Some(if parsed.tool_calls.is_empty() {
            "stop".to_owned()
        } else {
            "tool_calls".to_owned()
        });
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_agent_core::LoopToolCall;

    #[test]
    fn loop_body_maps_tool_calls_and_outputs_as_flat_items() {
        let request = LoopRequest {
            system: Some("sys".to_owned()),
            messages: vec![
                LoopMessage::user("查一下"),
                LoopMessage {
                    role: LoopRole::Assistant,
                    content: String::new(),
                    tool_calls: vec![LoopToolCall {
                        id: "call_1".to_owned(),
                        name: "search_memory".to_owned(),
                        arguments: json!({ "query": "过敏" }),
                    }],
                    tool_call_id: None,
                },
                LoopMessage::tool("call_1", "{\"results\":[]}"),
            ],
            tools: vec![ToolPrompt {
                name: "search_memory".to_owned(),
                summary: "搜记忆".to_owned(),
                parameters: vec![("query".to_owned(), "string")],
            }],
        };
        let body = build_loop_body("gpt-x", 4096, &request, &[]);
        assert_eq!(body["max_output_tokens"], 4096);
        assert!(body.get("max_tokens").is_none());
        assert!(body.get("messages").is_none());
        let input = body["input"].as_array().unwrap();
        assert_eq!(input[0]["role"], "system");
        assert_eq!(input[2]["type"], "function_call");
        assert_eq!(input[3]["type"], "function_call_output");
        assert_eq!(input[3]["call_id"], "call_1");
        assert_eq!(body["tools"][0]["type"], "function");
        assert_eq!(body["tools"][0]["name"], "search_memory");
        assert!(body["tools"][0].get("function").is_none());
    }

    #[test]
    fn parse_collects_text_and_function_calls() {
        let value = json!({
            "status": "completed",
            "output": [
                { "type": "reasoning", "summary": [] },
                {
                    "type": "message",
                    "content": [{ "type": "output_text", "text": "你好" }]
                },
                {
                    "type": "function_call",
                    "call_id": "fc_9",
                    "name": "search_memory",
                    "arguments": "{\"query\":\"杭州\"}"
                }
            ]
        });
        let parsed = parse_response(&value).unwrap();
        assert_eq!(parsed.text, "你好");
        assert_eq!(parsed.tool_calls.len(), 1);
        assert_eq!(parsed.tool_calls[0].0, "fc_9");
        assert_eq!(parsed.finish_reason.as_deref(), Some("completed"));
    }
}
