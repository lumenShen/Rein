//! 服务商配置的持久化。
//!
//! # 为什么需要一层 `SecretStore`，而不是直接写文件
//!
//! 密钥落在哪儿是个会反复变的问题：今天写 JSON（够用、可读、可手改），明天想换成
//! 系统凭据库（Windows Credential Manager / macOS Keychain）。如果业务代码直接
//! `fs::write`，换实现时要把调用方全改一遍。
//!
//! 所以这里只有两件事：`load` 与 `save`。当前实现是 [`JsonFileStore`]，它不是"最安全的"，
//! 但它**把安全边界写清楚了**（见下），换实现时上层一行不动。
//!
//! # 安全边界（必须知道）
//!
//! - 文件里是**明文密钥**。Unix 下写入时设为 `0600`（仅属主可读写）；
//!   Windows 下依赖目录 ACL，本模块不做额外加固。
//! - 文件路径可由 `REIN_CONFIG_DIR` 指定，缺省 `./.rein/providers.json`。
//!   **不要**把它放进会被同步/提交的目录（仓库的 `.gitignore` 已排除 `.rein/`）。
//! - 环境变量里的密钥**不写回文件**：环境变量是覆盖层，写回会把"临时覆盖"变成永久配置。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 文件格式版本。改结构时递增，`load` 遇到不认识的版本要拒绝而不是猜。
pub const CONFIG_VERSION: u32 = 1;

/// 单个模型的覆盖设置（与 AI-Bulter `ModelSetting` 字段对齐）。
///
/// 缺省条目表示模型继承服务商级默认并通过模型名/能力标签推断；
/// 只有用户显式编辑过该模型或批量拉取后才会出现条目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredModelSetting {
    /// 是否向该模型发送思考参数。
    #[serde(default)]
    pub supports_reasoning: bool,
    /// 推理参数方言（`none` / `openai` / `deepseek` / `anthropic` / `gemini`）。
    #[serde(default = "default_reasoning_dialect")]
    pub reasoning_dialect: String,
    /// 默认思考档位；`None` / `off` 表示不发送。
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    /// 是否在对话页模型选择器列出该模型。
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// 模型上下文窗口（覆盖 `model_list` 的上下文与供应商默认值）。
    #[serde(default)]
    pub context_window: Option<u32>,
    /// 模型最大输出 token。
    #[serde(default)]
    pub max_output_tokens: Option<u32>,
    /// 输入类型：text / image / video / audio / pdf。
    #[serde(default)]
    pub input_types: Vec<String>,
    /// 模型能力：structuredOutput / nativeSearch / systemMessage。
    #[serde(default)]
    pub capabilities: Vec<String>,
    /// 该模型可选思考档位（从低到高）；空列表表示未配置。
    #[serde(default)]
    pub reasoning_levels: Vec<String>,
    /// 模型级采样温度。
    #[serde(default)]
    pub temperature: Option<f64>,
    /// 与 `max_output_tokens` 同义的旧字段。
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// 思考强度的请求体字段名；`None` 表示走内置方言映射。
    #[serde(default)]
    pub reasoning_param_name: Option<String>,
}

impl Default for StoredModelSetting {
    fn default() -> Self {
        Self {
            supports_reasoning: false,
            reasoning_dialect: default_reasoning_dialect(),
            reasoning_effort: None,
            enabled: true,
            context_window: None,
            max_output_tokens: None,
            input_types: Vec::new(),
            capabilities: Vec::new(),
            reasoning_levels: Vec::new(),
            temperature: None,
            max_tokens: None,
            reasoning_param_name: None,
        }
    }
}

/// 文件里保存的一个服务商。
///
/// 存的是**列表语法原文**而不是解析后的模型数组：文件因此保持人可读、可手改，
/// 且"语法"始终是唯一事实来源——不会出现"文件里的模型和能力跟解析结果不一致"。
/// 模型级覆盖设置另存 `model_settings`，旧调用方不传时原样保留。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredProvider {
    /// 标识（小写）。
    pub id: String,
    /// 显示名。
    pub name: String,
    /// API 基址，不含 `/chat/completions`。
    pub base_url: String,
    /// 明文密钥。见模块文档的安全边界。
    #[serde(default)]
    pub api_key: String,
    /// 模型列表语法，例如 `-all,+gpt-4o=GPT-4o<128000:fc>`。
    #[serde(default)]
    pub model_list: String,
    /// 是否启用。
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// API 协议格式：`chat`（`/chat/completions`）或 `responses`（`/responses`）。
    #[serde(default = "default_api_format")]
    pub api_format: String,
    /// 推理参数方言（`none` / `openai` / `deepseek` / `anthropic` / `gemini`）。
    #[serde(default = "default_reasoning_dialect")]
    pub reasoning_dialect: String,
    /// 推理档位（`off` 表示不发送）。
    #[serde(default = "default_reasoning_effort")]
    pub reasoning_effort: String,
    /// 自定义固定请求头（不含密钥本身也可以在这里放非敏感网关参数）。
    #[serde(default)]
    pub custom_headers: Vec<StoredHeader>,
    /// 供应商预设 id（`openai` / `deepseek` / `custom` …）。
    #[serde(default)]
    pub preset_id: Option<String>,
    /// 供应商级默认上下文窗口。
    #[serde(default)]
    pub context_window: Option<u32>,
    /// 供应商级默认最大输出 token。
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// 供应商级默认采样温度。
    #[serde(default)]
    pub temperature: Option<f64>,
    /// 模型级覆盖设置：key 为模型 ID。
    #[serde(default)]
    pub model_settings: BTreeMap<String, StoredModelSetting>,
}

/// 一个自定义请求头。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredHeader {
    pub key: String,
    pub value: String,
    /// 停用的请求头保留在配置里但不随请求发送；缺省视为启用。
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

fn default_enabled() -> bool {
    true
}

fn default_true() -> bool {
    true
}

fn default_api_format() -> String {
    "chat".to_owned()
}

fn default_reasoning_dialect() -> String {
    "none".to_owned()
}

fn default_reasoning_effort() -> String {
    "off".to_owned()
}

fn default_embedding_source() -> String {
    "local".to_owned()
}

/// 记忆词嵌入模型配置（与 AI-Bulter `MemoryEmbeddingConfig` 同语义）。
///
/// - `source = "local"`：使用本机内置 `multilingual-e5-small`（ONNX CPU，384 维；未下载时退回轻量兜底）；
/// - `source = "remote"`：复用已配置服务商（云端或本机 Ollama/vLLM）的 `/embeddings` 接口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredEmbeddingConfig {
    #[serde(default = "default_embedding_source")]
    pub source: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

impl Default for StoredEmbeddingConfig {
    fn default() -> Self {
        Self {
            source: default_embedding_source(),
            provider_id: None,
            model: None,
        }
    }
}

/// 聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）。
///
/// 与 AI-Bulter `ChatProcessSettings` 字段一一对应；服务端用 snake_case（与 Rein 其它接口一致）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredChatProcessSettings {
    #[serde(default)]
    pub summary_model_config_id: Option<String>,
    #[serde(default)]
    pub summary_model: Option<String>,
    #[serde(default = "default_thinking_summary_strategy")]
    pub thinking_summary_strategy: String,
    #[serde(default = "default_thinking_summary_interval_ms")]
    pub thinking_summary_interval_ms: u64,
    #[serde(default = "default_thinking_summary_window_ms")]
    pub thinking_summary_window_ms: u64,
    #[serde(default = "default_min_summary_show_ms")]
    pub min_summary_show_ms: u64,
    #[serde(default)]
    pub hide_summary_immediately_on_round_end: bool,
    #[serde(default = "default_true")]
    pub keep_summary_bar_after_round_end: bool,
}

fn default_thinking_summary_strategy() -> String {
    "realtime".to_owned()
}

fn default_thinking_summary_interval_ms() -> u64 {
    3000
}

fn default_thinking_summary_window_ms() -> u64 {
    8000
}

fn default_min_summary_show_ms() -> u64 {
    300
}

impl Default for StoredChatProcessSettings {
    fn default() -> Self {
        Self {
            summary_model_config_id: None,
            summary_model: None,
            thinking_summary_strategy: default_thinking_summary_strategy(),
            thinking_summary_interval_ms: default_thinking_summary_interval_ms(),
            thinking_summary_window_ms: default_thinking_summary_window_ms(),
            min_summary_show_ms: default_min_summary_show_ms(),
            hide_summary_immediately_on_round_end: false,
            keep_summary_bar_after_round_end: true,
        }
    }
}

impl StoredChatProcessSettings {
    /// 收敛枚举与数值范围（与前端 `normalizeProcessSettings` 同一口径）。
    #[must_use]
    pub fn normalized(mut self) -> Self {
        self.summary_model_config_id = self
            .summary_model_config_id
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        self.summary_model = self
            .summary_model
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());
        if !matches!(
            self.thinking_summary_strategy.as_str(),
            "none" | "end_only" | "realtime"
        ) {
            self.thinking_summary_strategy = "realtime".to_owned();
        }
        self.thinking_summary_interval_ms = self.thinking_summary_interval_ms.clamp(2_000, 60_000);
        self.thinking_summary_window_ms = self.thinking_summary_window_ms.clamp(1_000, 60_000);
        self.min_summary_show_ms = self.min_summary_show_ms.min(300);
        self
    }
}

/// 整个配置文件。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredConfig {
    /// 格式版本。
    pub version: u32,
    /// 服务商列表。
    #[serde(default)]
    pub providers: Vec<StoredProvider>,
    /// 当前使用的模型 ID。
    #[serde(default)]
    pub active_model: Option<String>,
    /// 当前生效的服务商标识（缺省时自动找拥有 `active_model` 的服务商）。
    #[serde(default)]
    pub active_provider: Option<String>,
    /// 记忆词嵌入模型配置（本地内置或服务商 `/embeddings`）。
    #[serde(default)]
    pub embedding: StoredEmbeddingConfig,
    /// 账号级「以后都不用问」。
    ///
    /// 与模型配置放在同一个文件里，因为它们是同一件事的两半：
    /// "这个 AI 能做什么"（模型 + 工具）与"它做这些事要不要问我"。
    #[serde(default)]
    pub standing: Vec<StoredStanding>,
    /// 聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）。
    #[serde(default)]
    pub chat_process_settings: StoredChatProcessSettings,
}

/// 一条"以后都不用问"。
///
/// `account_id` 存字符串而不是强类型：这个文件是跨版本的，新版本可能认识旧版本不认识的
/// 账号格式，读写时不该因此整份失败。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredStanding {
    /// 所属账号。
    pub account_id: String,
    /// 被放行的工具名。
    pub tool_name: String,
    /// 建立时刻（Unix 毫秒）。
    pub created_at_ms: i64,
    /// 撤销时刻；`None` 表示有效。
    #[serde(default)]
    pub revoked_at_ms: Option<i64>,
}

impl StoredConfig {
    /// 某账号下**有效**的放行工具名。
    #[must_use]
    pub fn active_standing(&self, account_id: &str) -> Vec<&StoredStanding> {
        self.standing
            .iter()
            .filter(|item| item.account_id == account_id && item.revoked_at_ms.is_none())
            .collect()
    }

    /// 建立或刷新一条放行（幂等：同一账号+工具只保留一条）。
    pub fn allow_standing(&mut self, account_id: &str, tool_name: &str, now_ms: i64) {
        match self
            .standing
            .iter_mut()
            .find(|item| item.account_id == account_id && item.tool_name == tool_name)
        {
            Some(existing) => {
                existing.revoked_at_ms = None;
                existing.created_at_ms = now_ms;
            }
            None => self.standing.push(StoredStanding {
                account_id: account_id.to_owned(),
                tool_name: tool_name.to_owned(),
                created_at_ms: now_ms,
                revoked_at_ms: None,
            }),
        }
    }

    /// 撤销一条放行。返回是否命中了有效条目。
    pub fn revoke_standing(&mut self, account_id: &str, tool_name: &str, now_ms: i64) -> bool {
        match self.standing.iter_mut().find(|item| {
            item.account_id == account_id
                && item.tool_name == tool_name
                && item.revoked_at_ms.is_none()
        }) {
            Some(existing) => {
                existing.revoked_at_ms = Some(now_ms);
                true
            }
            None => false,
        }
    }
}

impl Default for StoredConfig {
    fn default() -> Self {
        Self {
            version: CONFIG_VERSION,
            providers: Vec::new(),
            active_model: None,
            active_provider: None,
            embedding: StoredEmbeddingConfig::default(),
            standing: Vec::new(),
            chat_process_settings: StoredChatProcessSettings::default(),
        }
    }
}

/// 配置的读写口子。
///
/// # Errors
///
/// 实现方在"读不出来/写不进去"时返回人话错误。**不要**把 IO 错误直接 Debug 出去：
/// 界面要显示它，用户看不懂 `Os { code: 5, kind: PermissionDenied }`。
pub trait SecretStore {
    /// 读取配置。文件不存在时返回 `Ok(None)`（不是错误）。
    fn load(&self) -> Result<Option<StoredConfig>, String>;
    /// 写入配置（应尽量原子：先写临时文件再替换）。
    fn save(&self, config: &StoredConfig) -> Result<(), String>;
    /// 配置文件路径（给界面显示"配置存在哪"，属于准则 A 的一部分）。
    fn location(&self) -> String;
}

/// 落成 JSON 文件的实现。
#[derive(Debug, Clone)]
pub struct JsonFileStore {
    path: PathBuf,
}

impl JsonFileStore {
    /// 用给定路径构造。
    #[must_use]
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// 按环境变量决定路径。
    ///
    /// - `REIN_CONFIG_DIR`：目录，缺省 `./.rein`
    /// - 文件固定叫 `providers.json`
    #[must_use]
    pub fn from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::new(Path::new(&dir).join("providers.json"))
    }

    /// 文件路径。
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl SecretStore for JsonFileStore {
    fn load(&self) -> Result<Option<StoredConfig>, String> {
        let raw = match std::fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => {
                return Err(format!("读不到配置文件 {}：{error}", self.path.display()));
            }
        };
        let parsed: StoredConfig = serde_json::from_str(&raw).map_err(|error| {
            // 不静默当成空配置：那会让用户"保存过的服务商全没了"，而且看不出原因。
            format!(
                "配置文件 {} 格式不对（{error}）。修好它，或删掉重建。",
                self.path.display()
            )
        })?;
        if parsed.version != CONFIG_VERSION {
            return Err(format!(
                "配置文件版本是 {}，本程序只认识 {}。请升级程序或手动迁移。",
                parsed.version, CONFIG_VERSION
            ));
        }
        Ok(Some(parsed))
    }

    fn save(&self, config: &StoredConfig) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("建不了配置目录 {}：{error}", parent.display()))?;
        }
        let json = serde_json::to_string_pretty(config)
            .map_err(|error| format!("配置序列化失败：{error}"))?;

        // 原子替换：先写临时文件再 rename。直接覆写时进程被杀会留下半个文件，
        // 下次启动就读不出来（而且是"看起来存在、其实坏了"）。
        let temp = self.path.with_extension("json.tmp");
        write_secret_file(&temp, &json)?;
        std::fs::rename(&temp, &self.path)
            .map_err(|error| format!("写不了配置文件 {}：{error}", self.path.display()))?;
        Ok(())
    }

    fn location(&self) -> String {
        self.path.display().to_string()
    }
}

/// 写文件，并在 Unix 下收紧权限。
///
/// Windows 没有 "0600" 这种位语义；它的保护来自目录 ACL。这里不假装加固，
/// 而是把这个事实写在模块文档里。
fn write_secret_file(path: &Path, contents: &str) -> Result<(), String> {
    // 先以保守权限创建（unix），再写入。
    #[cfg(unix)]
    {
        use std::io::Write as _;
        use std::os::unix::fs::OpenOptionsExt as _;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .map_err(|error| format!("写不了 {}：{error}", path.display()))?;
        file.write_all(contents.as_bytes())
            .map_err(|error| format!("写不了 {}：{error}", path.display()))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, contents)
            .map_err(|error| format!("写不了 {}：{error}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rein-providers-{tag}-{}-{}",
            std::process::id(),
            // 文件名里不能有冒号（Windows），用毫秒即可。
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("临时目录");
        dir
    }

    fn sample() -> StoredConfig {
        StoredConfig {
            version: CONFIG_VERSION,
            providers: vec![StoredProvider {
                id: "opencode".to_owned(),
                name: "OpenCode".to_owned(),
                base_url: "https://opencode.ai/inference/go/openai/v1".to_owned(),
                api_key: "oc_sk_test".to_owned(),
                model_list: "-all,+deepseek-v4.1-flash=DeepSeek V4 Flash<1048576:fc>".to_owned(),
                enabled: true,
                api_format: "chat".to_owned(),
                reasoning_dialect: "none".to_owned(),
                reasoning_effort: "off".to_owned(),
                custom_headers: Vec::new(),
                preset_id: None,
                context_window: Some(65536),
                max_tokens: None,
                temperature: Some(0.7),
                model_settings: BTreeMap::new(),
            }],
            active_model: Some("deepseek-v4.1-flash".to_owned()),
            active_provider: None,
            embedding: StoredEmbeddingConfig::default(),
            standing: Vec::new(),
            chat_process_settings: StoredChatProcessSettings::default(),
        }
    }

    #[test]
    fn missing_file_is_not_an_error() {
        let store = JsonFileStore::new(temp_dir("missing").join("providers.json"));
        assert!(matches!(store.load(), Ok(None)));
    }

    #[test]
    fn round_trip_through_disk() {
        let store = JsonFileStore::new(temp_dir("roundtrip").join("providers.json"));
        store.save(&sample()).expect("保存应当成功");
        let loaded = store.load().expect("读回应当成功").expect("文件应存在");
        assert_eq!(loaded, sample());
    }

    #[test]
    fn save_is_atomic_and_leaves_no_temp_file() {
        let dir = temp_dir("atomic");
        let store = JsonFileStore::new(dir.join("providers.json"));
        store.save(&sample()).unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "不许留下临时文件: {leftovers:?}");
    }

    #[test]
    fn corrupt_file_reports_instead_of_silently_resetting() {
        let dir = temp_dir("corrupt");
        let path = dir.join("providers.json");
        std::fs::write(&path, "{ not json").unwrap();
        let store = JsonFileStore::new(&path);
        let error = store.load().expect_err("坏文件必须报错");
        assert!(error.contains("格式不对"), "{error}");
        assert!(
            error.contains(&path.display().to_string()),
            "错误里必须有路径，否则用户找不到它: {error}"
        );
    }

    #[test]
    fn legacy_v1_without_new_fields_still_loads() {
        let dir = temp_dir("legacy");
        let path = dir.join("providers.json");
        std::fs::write(
            &path,
            r#"{"version":1,"providers":[{"id":"local","name":"Ollama","base_url":"http://127.0.0.1:11434/v1","api_key":"","model_list":"+qwen3"}],"active_model":"qwen3"}"#,
        )
        .unwrap();
        let store = JsonFileStore::new(&path);
        let loaded = store.load().unwrap().expect("旧版 v1 配置必须兼容读取");
        assert_eq!(loaded.providers[0].api_format, "chat");
        assert_eq!(loaded.providers[0].reasoning_dialect, "none");
        assert!(loaded.active_provider.is_none());
        assert_eq!(loaded.embedding.source, "local");
        assert!(
            loaded.providers[0].api_key.is_empty(),
            "本地免 Key 原样保留"
        );
    }

    #[test]
    fn unknown_version_is_refused() {
        let dir = temp_dir("version");
        let path = dir.join("providers.json");
        std::fs::write(&path, r#"{"version": 99, "providers": []}"#).unwrap();
        let store = JsonFileStore::new(&path);
        let error = store.load().expect_err("版本不认识必须拒绝");
        assert!(error.contains("99"), "{error}");
    }
}
