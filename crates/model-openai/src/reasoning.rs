//! 推理（思考）参数方言：移植自 AI-Butler `llm/reasoning.rs`。
//!
//! 只输出各厂商认识的字段：方言为 `none` 或档位为 `off`/`none` 时不写任何推理字段，
//! 防止给非推理模型塞字段导致 400。

use serde_json::{Map, Value, json};

const MIN_THINKING_BUDGET: i64 = 1024;
const MAX_THINKING_BUDGET: i64 = 32_768;
const OFF_LEVELS: [&str; 3] = ["", "off", "none"];

fn is_off(level: &str) -> bool {
    OFF_LEVELS.contains(&level)
}

/// 推理参数方言。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ReasoningDialect {
    /// 不发送任何推理字段。
    #[default]
    None,
    Openai,
    Deepseek,
    Anthropic,
    Gemini,
}

impl ReasoningDialect {
    /// 从配置字符串解析（未知值按 `none` 处理）。
    #[must_use]
    pub fn from_id(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "openai" => Self::Openai,
            "deepseek" => Self::Deepseek,
            "anthropic" => Self::Anthropic,
            "gemini" => Self::Gemini,
            _ => Self::None,
        }
    }

    /// 稳定标识。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Openai => "openai",
            Self::Deepseek => "deepseek",
            Self::Anthropic => "anthropic",
            Self::Gemini => "gemini",
        }
    }
}

/// 一次请求要写入的推理参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReasoningParams {
    pub dialect: ReasoningDialect,
    pub effort: String,
    /// 用户自定义的请求体字段名；`Some` 时跳过内置方言映射，直接把档位写到该字段名下。
    pub custom_param_name: Option<String>,
}

impl ReasoningParams {
    /// 由配置构造；方言为 `none`、或（非开关型方言且）档位为 off 时返回 `None`。
    #[must_use]
    pub fn from_config(dialect: &str, effort: &str) -> Option<Self> {
        let dialect = ReasoningDialect::from_id(dialect);
        let effort = effort.trim().to_ascii_lowercase();
        if dialect == ReasoningDialect::None {
            return None;
        }
        if dialect != ReasoningDialect::Deepseek && is_off(&effort) {
            return None;
        }
        Some(Self {
            dialect,
            effort,
            custom_param_name: None,
        })
    }

    /// 附加自定义请求字段名（空串 / 纯空白视为未配置）。
    #[must_use]
    pub fn with_param_name(mut self, name: Option<&str>) -> Self {
        self.custom_param_name = name
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned);
        self
    }

    /// 档位 id（Responses 协议的 `reasoning.effort` 用）。
    #[must_use]
    pub fn effort_id(&self) -> &str {
        &self.effort
    }

    /// 写入 Chat Completions 请求体。
    pub fn apply_to_chat_body(&self, body: &mut Map<String, Value>) {
        // 自定义字段名与内置方言互斥：填了就直接写该字段，不追加任何内置方言字段。
        if let Some(name) = self.custom_param_name.as_deref() {
            if !is_off(&self.effort) {
                body.insert(name.to_owned(), json!(self.effort));
            }
            return;
        }
        match self.dialect {
            ReasoningDialect::None => {}
            ReasoningDialect::Openai => {
                if !is_off(&self.effort) {
                    body.insert("reasoning_effort".into(), json!(self.effort));
                }
            }
            ReasoningDialect::Deepseek => {
                body.insert("thinking".into(), json!({ "type": "enabled" }));
                if !is_off(&self.effort) {
                    body.insert("reasoning_effort".into(), json!(self.effort));
                }
            }
            ReasoningDialect::Anthropic => {
                let budget = level_budget(&self.effort);
                if let Some(max_tokens) = body.get("max_tokens").and_then(Value::as_i64) {
                    if max_tokens <= MIN_THINKING_BUDGET {
                        return;
                    }
                    body.insert(
                        "thinking".into(),
                        json!({
                            "type": "enabled",
                            "budget_tokens": budget.min(max_tokens - 1),
                        }),
                    );
                } else {
                    body.insert(
                        "thinking".into(),
                        json!({ "type": "enabled", "budget_tokens": budget }),
                    );
                }
            }
            ReasoningDialect::Gemini => {
                body.insert(
                    "thinkingConfig".into(),
                    json!({ "thinkingBudget": level_budget(&self.effort) }),
                );
            }
        }
    }

    /// 写入 Responses 请求体（`reasoning: { "effort": ... }`）。
    pub fn apply_to_responses_body(&self, body: &mut Map<String, Value>) {
        if is_off(&self.effort) && self.dialect != ReasoningDialect::Deepseek {
            return;
        }
        let effort = if is_off(&self.effort) {
            "medium"
        } else {
            self.effort.as_str()
        };
        body.insert("reasoning".into(), json!({ "effort": effort }));
    }
}

fn level_budget(level: &str) -> i64 {
    match level {
        "minimal" => 1024,
        "low" => 2048,
        "medium" => 8192,
        "high" => 16384,
        _ => MAX_THINKING_BUDGET,
    }
    .max(MIN_THINKING_BUDGET)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_and_none_write_nothing() {
        assert!(ReasoningParams::from_config("none", "high").is_none());
        assert!(ReasoningParams::from_config("openai", "off").is_none());
        let params = ReasoningParams::from_config("deepseek", "off").expect("deepseek switch");
        let mut body = json!({ "max_tokens": 4096 });
        let map = body.as_object_mut().unwrap();
        params.apply_to_chat_body(map);
        assert_eq!(map.get("thinking"), Some(&json!({ "type": "enabled" })));
        assert!(map.get("reasoning_effort").is_none());
    }
}
