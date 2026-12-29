//! 内置云端与本地模型服务商预设。
//!
//! 云端预设来自 AI-Butler `src/shared/lib/model_provider_presets.ts`（`MODEL_PROVIDER_PRESETS`），
//! 本地预设补齐 Ollama / LM Studio / vLLM 的 OpenAI 兼容入口——它们与云端共用同一套协议层，
//! 区别只是基址指向本机、默认不需要 API Key。
//!
//! 预设只用于**表单快速填充**与界面展示，不会自动写入 `providers.json`：用户点选或保存后才生效。

use serde::Serialize;

use crate::ApiFormat;

/// 一个服务商预设。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ProviderPreset {
    /// 预设标识（同时是新建服务商时建议的 `id`，用户可改）。
    pub id: &'static str,
    /// 显示名。
    pub label: &'static str,
    /// OpenAI 兼容基址（到 `/v1` 或对应网关前缀，不含 `/chat/completions`）。
    pub base_url: &'static str,
    /// 默认模型 ID（预设只带 1 个默认模型，完整列表由 `/models` 拉取或手填）。
    pub model: &'static str,
    /// 默认模型的上下文窗口（未知为 `None`）。
    pub context_window: Option<u64>,
    /// 默认推理参数方言（`none` 表示默认不发送推理字段，避免非推理模型 400）。
    pub reasoning_dialect: &'static str,
    /// 默认推理档位（`off` 表示不发送）。
    pub reasoning_effort: &'static str,
    /// 推荐协议格式。
    pub api_format: ApiFormat,
    /// 是否为本地/自托管模型（本地模型通常免鉴权）。
    pub local: bool,
}

impl ProviderPreset {
    /// 预设默认模型在 LobeHub 列表语法里的写法。
    #[must_use]
    pub fn default_model_list(&self) -> String {
        if self.model.is_empty() {
            return String::new();
        }
        match self.context_window {
            Some(context) => format!("-all,+{}<{}:fc>", self.model, context),
            None => format!("-all,+{}<65536:fc>", self.model),
        }
    }
}

const fn cloud(
    id: &'static str,
    label: &'static str,
    base_url: &'static str,
    model: &'static str,
    context_window: u64,
    reasoning_dialect: &'static str,
) -> ProviderPreset {
    ProviderPreset {
        id,
        label,
        base_url,
        model,
        context_window: Some(context_window),
        reasoning_dialect,
        reasoning_effort: "off",
        api_format: ApiFormat::Chat,
        local: false,
    }
}

const fn local(id: &'static str, label: &'static str, base_url: &'static str) -> ProviderPreset {
    ProviderPreset {
        id,
        label,
        base_url,
        model: "",
        context_window: None,
        reasoning_dialect: "none",
        reasoning_effort: "off",
        api_format: ApiFormat::Chat,
        local: true,
    }
}

/// 内置预设全表：8 个云端预设 + 自定义 + 4 个本地入口。
pub const PROVIDER_PRESETS: &[ProviderPreset] = &[
    cloud(
        "openai",
        "OpenAI",
        "https://api.openai.com/v1",
        "gpt-4o-mini",
        128_000,
        "openai",
    ),
    cloud(
        "deepseek",
        "DeepSeek",
        "https://api.deepseek.com/v1",
        "deepseek-chat",
        131_072,
        "deepseek",
    ),
    cloud(
        "moonshot",
        "月之暗面 Kimi",
        "https://api.moonshot.cn/v1",
        "moonshot-v1-8k",
        8_192,
        "none",
    ),
    cloud(
        "zhipu",
        "智谱 GLM",
        "https://open.bigmodel.cn/api/paas/v4",
        "glm-4-plus",
        131_072,
        "none",
    ),
    cloud(
        "dashscope",
        "阿里云百炼",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "qwen-plus",
        131_072,
        "none",
    ),
    cloud(
        "siliconflow",
        "硅基流动",
        "https://api.siliconflow.cn/v1",
        "deepseek-ai/DeepSeek-V3",
        65_536,
        "none",
    ),
    cloud(
        "opencode_go",
        "OpenCode Go",
        "https://opencode.ai/zen/go/v1",
        "glm-5.3",
        1_000_000,
        "none",
    ),
    cloud(
        "amr_link",
        "AMR Link",
        "https://amr-link.open-design.ai/v1",
        "kimi-k3.2-flash-eco",
        1_048_000,
        "none",
    ),
    ProviderPreset {
        id: "custom",
        label: "自定义",
        base_url: "",
        model: "",
        context_window: None,
        reasoning_dialect: "none",
        reasoning_effort: "off",
        api_format: ApiFormat::Chat,
        local: false,
    },
    local("ollama", "本地 Ollama", "http://127.0.0.1:11434/v1"),
    local("lmstudio", "本地 LM Studio", "http://localhost:1234/v1"),
    local("vllm", "本地 vLLM", "http://127.0.0.1:8000/v1"),
    local(
        "lan_openai",
        "局域网 OpenAI 服务",
        "http://192.168.1.100:8080/v1",
    ),
];

/// 按标识查预设。
#[must_use]
pub fn find_preset(id: &str) -> Option<&'static ProviderPreset> {
    let id = id.trim().to_ascii_lowercase();
    PROVIDER_PRESETS.iter().find(|preset| preset.id == id)
}

/// 判断一个基址是否指向本机（localhost / 127.* / [::1]）。
///
/// 本机服务（Ollama、LM Studio、llama.cpp 等）默认不校验 API Key，因此：
/// - `from_env` 允许本机地址不配 `REIN_AI_API_KEY`；
/// - 界面可用性判断不把 `has_key=false` 当作不可用。
#[must_use]
pub fn is_local_base_url(base_url: &str) -> bool {
    let trimmed = base_url.trim();
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .unwrap_or(trimmed);
    let authority = without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if authority == "localhost" || authority.starts_with("localhost:") {
        return true;
    }
    if authority.starts_with("[::1]") {
        return true;
    }
    let host = authority.split(':').next().unwrap_or("");
    if let Some(rest) = host.strip_prefix("127.") {
        return !rest.is_empty() && rest.chars().all(|ch| ch.is_ascii_digit() || ch == '.');
    }
    false
}

/// 判断一个基址是否指向私有局域网 IPv4（`192.168.*` / `10.*` / `172.16-31.*`）。
#[must_use]
pub fn is_lan_base_url(base_url: &str) -> bool {
    let trimmed = base_url.trim();
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .unwrap_or(trimmed);
    let authority = without_scheme
        .split('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let host = authority.split(':').next().unwrap_or("");
    let octets: Vec<u8> = host
        .split('.')
        .filter_map(|part| part.parse::<u8>().ok())
        .collect();
    if octets.len() != 4 {
        return false;
    }
    octets[0] == 10
        || (octets[0] == 192 && octets[1] == 168)
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
}

/// 本机回环或私网自托管服务允许免 API Key 连接（Ollama / LM Studio / vLLM / 局域网网关）。
#[must_use]
pub fn allows_keyless_base_url(base_url: &str) -> bool {
    is_local_base_url(base_url) || is_lan_base_url(base_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_presets_match_ai_butler_and_local_presets_need_no_key() {
        assert_eq!(find_preset("openai").map(|p| p.model), Some("gpt-4o-mini"));
        assert_eq!(
            find_preset("amr_link").map(|p| p.model),
            Some("kimi-k3.2-flash-eco")
        );
        let ollama = find_preset("ollama").expect("ollama preset");
        assert!(ollama.local);
        assert_eq!(ollama.base_url, "http://127.0.0.1:11434/v1");
        assert!(find_preset("lmstudio").is_some_and(|p| p.local));
    }

    #[test]
    fn local_base_url_detection() {
        assert!(is_local_base_url("http://127.0.0.1:11434/v1"));
        assert!(is_local_base_url("http://localhost:1234/v1"));
        assert!(is_local_base_url("http://[::1]:8080/v1"));
        assert!(!is_local_base_url("https://api.openai.com/v1"));
        assert!(!is_local_base_url("http://192.168.1.5:8000/v1"));
        assert!(is_lan_base_url("http://192.168.1.5:8000/v1"));
        assert!(is_lan_base_url("http://10.0.0.8:11434/v1"));
        assert!(is_lan_base_url("http://172.16.0.2:8000/v1"));
        assert!(!is_lan_base_url("https://api.openai.com/v1"));
        assert!(allows_keyless_base_url("http://192.168.1.5:8000/v1"));
        assert!(allows_keyless_base_url("http://127.0.0.1:11434/v1"));
        assert!(!allows_keyless_base_url("https://api.deepseek.com/v1"));
    }
}
