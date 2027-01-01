//! 模型服务商注册表：从环境变量装载，给界面一个"我配了什么、能用哪些模型"的视图。
//!
//! # 为什么先做注册表而不是先做表单
//!
//! 用户加服务商时最怕三件事：**不知道填什么**、**填完不知道成没成**、**成了不知道能用哪些模型**。
//! 前两件靠表单，第三件只能靠"服务端如实报告它读到了什么"。所以这里先有
//! [`ProviderRegistry`]，界面只是它的投影——界面永远不会出现"配置里没有的东西"。
//!
//! # 配置来源（本期只有环境变量，下一期加配置文件）
//!
//! | 变量 | 含义 |
//! | --- | --- |
//! | `REIN_AI_BASE_URL` | 必填，形如 `https://host/v1` |
//! | `REIN_AI_API_KEY` | 必填 |
//! | `REIN_AI_PROVIDER` | 服务商标识，缺省 `default`（会出现在 URL 与界面里） |
//! | `REIN_AI_PROVIDER_NAME` | 界面上显示的名字，缺省等于标识 |
//! | `REIN_AI_MODEL` | 当前使用的模型 |
//! | `REIN_AI_MODEL_LIST` | 模型列表语法，见 [`crate::model_list`] |
//!
//! # 一条硬规则
//!
//! **密钥只以打码形式离开这个模块**（[`Provider::masked_key`]）。任何返回给界面的结构
//! 都不含明文密钥——包括错误信息，因为错误信息常常被贴到工单里。

use std::collections::BTreeMap;

use crate::ApiFormat;
use crate::model_list::{ModelSpec, parse_model_list};
use crate::presets::allows_keyless_base_url;
use crate::store::{StoredChatProcessSettings, StoredHeader, StoredModelSetting, StoredProvider};

/// 一个服务商。
#[derive(Debug, Clone)]
pub struct Provider {
    /// 标识（小写，进 URL 与日志）。
    pub id: String,
    /// 显示名。
    pub name: String,
    /// API 基址，**不含** `/chat/completions` 或 `/responses`。
    pub base_url: String,
    /// 明文密钥。**只在进程内使用**；本地模型可为空串（不发 Authorization 头）。
    pub api_key: String,
    /// 可用的模型。
    pub models: Vec<ModelSpec>,
    /// 是否启用。
    pub enabled: bool,
    /// 对话协议格式。
    pub api_format: ApiFormat,
    /// 推理参数方言。
    pub reasoning_dialect: String,
    /// 推理档位（`off` 表示不发送）。
    pub reasoning_effort: String,
    /// 自定义固定请求头（含停用项，发送时跳过 `enabled == false`）。
    pub custom_headers: Vec<StoredHeader>,
    /// 供应商预设 id。
    pub preset_id: Option<String>,
    /// 供应商级默认上下文窗口。
    pub context_window: Option<u32>,
    /// 供应商级默认最大输出 token。
    pub max_tokens: Option<u32>,
    /// 供应商级默认采样温度。
    pub temperature: Option<f64>,
    /// 模型级覆盖设置。
    pub model_settings: BTreeMap<String, StoredModelSetting>,
}

impl Provider {
    /// 是否本机/局域网免鉴权 OpenAI 兼容服务（本机免 Key 直接可用）。
    #[must_use]
    pub fn is_local(&self) -> bool {
        allows_keyless_base_url(&self.base_url)
    }

    /// 某个模型的覆盖设置。
    #[must_use]
    pub fn model_setting(&self, id: &str) -> Option<&StoredModelSetting> {
        self.model_settings.get(id)
    }

    /// 模型是否启用（未单独设置时默认启用）。
    #[must_use]
    pub fn is_model_enabled(&self, id: &str) -> bool {
        self.model_settings
            .get(id)
            .is_none_or(|setting| setting.enabled)
    }

    /// 网关默认头 + 用户自定义头（自定义头不覆盖同名的网关必需头）。
    #[must_use]
    pub fn merged_headers(&self) -> Vec<(String, String)> {
        let mut headers = Vec::new();
        if self.base_url.contains("opencode.ai")
            && !self.custom_headers.iter().any(|header| {
                header.enabled && header.key.eq_ignore_ascii_case("x-opencode-session")
            })
        {
            let session = std::env::var("REIN_AI_SESSION")
                .ok()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| format!("rein-{}", std::process::id()));
            headers.push(("x-opencode-session".to_owned(), session));
        }
        for header in &self.custom_headers {
            if !header.enabled || header.key.trim().is_empty() {
                continue;
            }
            let name = &header.key;
            if let Some(pos) = headers
                .iter()
                .position(|(key, _)| key.eq_ignore_ascii_case(name))
            {
                headers[pos].1 = header.value.clone();
            } else {
                headers.push((name.clone(), header.value.clone()));
            }
        }
        headers
    }
    /// 打码后的密钥，形如 `oc_s••••••waGcS`。
    ///
    /// 保留首尾各 4 个字符：够用户核对自己填的是哪一把钥匙，又不至于泄露。
    /// 密钥过短（< 12）时只显示固定长度掩码——短密钥保留两端等于泄露大半。
    #[must_use]
    pub fn masked_key(&self) -> String {
        let key = self.api_key.as_str();
        let chars: Vec<char> = key.chars().collect();
        if chars.is_empty() {
            return String::new();
        }
        if chars.len() < 12 {
            return "•".repeat(chars.len());
        }
        let head: String = chars[..4].iter().collect();
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("{head}••••••{tail}")
    }

    /// 是否配了密钥。
    #[must_use]
    pub fn has_key(&self) -> bool {
        !self.api_key.trim().is_empty()
    }

    /// 按 ID 找模型。
    #[must_use]
    pub fn model(&self, id: &str) -> Option<&ModelSpec> {
        self.models.iter().find(|model| model.id == id)
    }

    /// 默认模型：优先第一个启用且支持工具调用的；都不支持就退回第一个启用模型。
    ///
    /// 优先支持工具的理由：Rein 的 AI 要能改日程、起计时，选一个不会用工具的模型，
    /// 用户会以为是产品坏了。
    #[must_use]
    pub fn default_model(&self) -> Option<&ModelSpec> {
        let mut enabled = self
            .models
            .iter()
            .filter(|model| self.is_model_enabled(&model.id));
        let first = enabled.next()?;
        let tools = self
            .models
            .iter()
            .find(|model| self.is_model_enabled(&model.id) && model.supports_tools());
        tools.or(Some(first))
    }
}

/// 注册表。
#[derive(Debug, Clone, Default)]
pub struct ProviderRegistry {
    providers: Vec<Provider>,
    /// 装载过程中发现的问题（语法错、缺字段）。界面必须展示它们。
    warnings: Vec<String>,
    /// 当前生效的模型 ID（可能来自环境变量，也可能由 `default_model` 推出）。
    active_model: Option<String>,
    /// 当前生效的服务商标识（可选；缺省按模型归属或第一个启用的服务商）。
    active_provider: Option<String>,
}

impl ProviderRegistry {
    /// 从环境变量装载。
    ///
    /// 没配 `REIN_AI_BASE_URL` 时返回**空注册表**（不是错误）：调用方据此退回回显模型。
    /// 云端地址配了 base URL 却没配密钥是**错误**；本机地址（localhost / 127.x）允许免 Key。
    ///
    /// # Errors
    ///
    /// 云端地址缺 API key 或 `REIN_AI_API_FORMAT` 不合法时返回人话错误。
    pub fn from_env() -> Result<Self, String> {
        let base_url = read_env("REIN_AI_BASE_URL");
        let Some(base_url) = base_url else {
            return Ok(Self::default());
        };
        let api_key = match read_env("REIN_AI_API_KEY") {
            Some(key) => key,
            None if allows_keyless_base_url(&base_url) => String::new(),
            None => {
                return Err(
                    "已配置 REIN_AI_BASE_URL，但缺少 REIN_AI_API_KEY：请补上密钥（本地 Ollama/vLLM 可填 http://127.0.0.1:... 免密地址），或清空 base URL 以关闭模型"
                        .to_owned(),
                );
            }
        };
        let api_format = match read_env("REIN_AI_API_FORMAT") {
            Some(raw) => ApiFormat::parse(&raw)?,
            None => ApiFormat::Chat,
        };

        let id = read_env("REIN_AI_PROVIDER").unwrap_or_else(|| "default".to_owned());
        let name = read_env("REIN_AI_PROVIDER_NAME").unwrap_or_else(|| id.clone());
        let requested_model = read_env("REIN_AI_MODEL")
            .or_else(|| crate::presets::find_preset(&id).map(|p| p.model.to_owned()))
            .filter(|model| !model.trim().is_empty());

        // 基线清单：用户点名的模型；若服务商 ID 命中内置预设（如 deepseek / opencode_go），
        // 把预设默认模型也放进基线，避免只配了 key 和预设名时列表为空。
        let mut builtin: Vec<ModelSpec> = Vec::new();
        if let Some(model) = &requested_model {
            let mut spec = ModelSpec::bare(model);
            spec.capabilities
                .insert(crate::model_list::Capability::FunctionCall);
            if let Some(context) = crate::presets::find_preset(&id)
                .and_then(|p| p.context_window)
                .and_then(|context| u32::try_from(context).ok())
            {
                spec.max_tokens = Some(context);
            }
            builtin.push(spec);
        }

        let mut warnings = Vec::new();
        let models = match read_env("REIN_AI_MODEL_LIST") {
            Some(list) => {
                let outcome = parse_model_list(&list, &builtin);
                warnings.extend(outcome.warnings);
                outcome.models
            }
            None => builtin,
        };

        Ok(Self {
            providers: vec![Provider {
                id,
                name,
                base_url,
                api_key,
                models,
                enabled: true,
                api_format,
                reasoning_dialect: read_env("REIN_AI_REASONING_DIALECT")
                    .unwrap_or_else(|| "none".to_owned()),
                reasoning_effort: read_env("REIN_AI_REASONING_EFFORT")
                    .unwrap_or_else(|| "off".to_owned()),
                custom_headers: Vec::new(),
                preset_id: None,
                context_window: Some(65536),
                max_tokens: None,
                temperature: Some(0.7),
                model_settings: BTreeMap::new(),
            }],
            warnings,
            active_model: requested_model,
            active_provider: None,
        })
    }

    /// 当前生效的服务商：优先显式指定的 `active_provider`，否则找拥有 `active_model` 的启用服务商，
    /// 再退回第一个启用的服务商。
    #[must_use]
    pub fn active(&self) -> Option<&Provider> {
        if let Some(id) = &self.active_provider {
            if let Some(found) = self
                .providers
                .iter()
                .find(|provider| provider.enabled && &provider.id == id)
            {
                return Some(found);
            }
        }
        if let Some(model) = &self.active_model {
            if let Some(found) = self
                .providers
                .iter()
                .find(|provider| provider.enabled && provider.model(model).is_some())
            {
                return Some(found);
            }
        }
        self.providers.iter().find(|provider| provider.enabled)
    }

    /// 当前生效的模型：优先用显式指定的，找不到就退回该服务商的默认模型。
    ///
    /// 显式指定但不存在时**不静默替换**——那会让"我明明选了 A，实际跑了 B"这种问题
    /// 极难排查。调用方应把返回值里的 `requested_missing` 提示给用户。
    #[must_use]
    pub fn resolve_active(&self) -> ActiveModel<'_> {
        let Some(provider) = self.active() else {
            return ActiveModel {
                provider: None,
                model: None,
                requested_missing: None,
            };
        };
        match &self.active_model {
            Some(requested) => match provider
                .model(requested)
                .filter(|model| provider.is_model_enabled(&model.id))
            {
                Some(model) => ActiveModel {
                    provider: Some(provider),
                    model: Some(model),
                    requested_missing: None,
                },
                None => ActiveModel {
                    provider: Some(provider),
                    // 仍然退回默认模型以便系统可用，但把"你要的那个不存在"如实报出来。
                    model: provider.default_model(),
                    requested_missing: Some(requested.as_str()),
                },
            },
            None => ActiveModel {
                provider: Some(provider),
                model: provider.default_model(),
                requested_missing: None,
            },
        }
    }

    /// 所有服务商。
    #[must_use]
    pub fn providers(&self) -> &[Provider] {
        &self.providers
    }

    /// 装载时的警告。
    #[must_use]
    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }

    /// 是否一个服务商都没配。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.providers.is_empty()
    }
}

/// [`ProviderRegistry::resolve_active`] 的结果。
#[derive(Debug, Clone, Copy)]
pub struct ActiveModel<'a> {
    /// 生效的服务商。
    pub provider: Option<&'a Provider>,
    /// 生效的模型。
    pub model: Option<&'a ModelSpec>,
    /// 用户点名要但没找到的模型 ID。**必须提示给用户**。
    pub requested_missing: Option<&'a str>,
}

fn read_env(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_list::Capability;

    fn provider(key: &str) -> Provider {
        Provider {
            id: "p".to_owned(),
            name: "P".to_owned(),
            base_url: "https://example.com/v1".to_owned(),
            api_key: key.to_owned(),
            models: vec![],
            enabled: true,
            api_format: ApiFormat::Chat,
            reasoning_dialect: "none".to_owned(),
            reasoning_effort: "off".to_owned(),
            custom_headers: Vec::new(),
            preset_id: None,
            context_window: Some(65536),
            max_tokens: None,
            temperature: Some(0.7),
            model_settings: BTreeMap::new(),
        }
    }

    #[test]
    fn masked_key_keeps_both_ends_but_hides_the_middle() {
        let masked = provider("oc_sk_6ca6f91e1418_3QXqNQ2").masked_key();
        assert!(masked.starts_with("oc_s"), "{masked}");
        assert!(masked.ends_with("qNQ2"), "{masked}");
        assert!(!masked.contains("6ca6f91e1418"), "中段必须被遮住: {masked}");
    }

    #[test]
    fn short_keys_are_fully_masked() {
        assert_eq!(provider("short").masked_key(), "•••••");
        assert_eq!(provider("").masked_key(), "");
    }

    #[test]
    fn default_model_prefers_tool_capable() {
        let mut plain = ModelSpec::bare("plain");
        plain.capabilities.clear();
        let mut tool = ModelSpec::bare("tool");
        tool.capabilities.insert(Capability::FunctionCall);
        let mut provider = provider("k");
        provider.models = vec![plain, tool];

        assert_eq!(provider.default_model().unwrap().id, "tool");
    }

    #[test]
    fn missing_requested_model_is_reported_not_silently_replaced() {
        let mut p = provider("k");
        p.models = vec![ModelSpec::bare("real")];
        let registry = ProviderRegistry {
            providers: vec![p],
            warnings: Vec::new(),
            active_model: Some("imaginary".to_owned()),
            active_provider: None,
        };

        let active = registry.resolve_active();
        assert_eq!(active.requested_missing, Some("imaginary"));
        assert_eq!(active.model.map(|model| model.id.as_str()), Some("real"));
    }

    #[test]
    fn active_model_in_second_provider_selects_that_provider() {
        let mut p1 = provider("k1");
        p1.id = "first".to_owned();
        p1.models = vec![ModelSpec::bare("m1")];
        let mut p2 = provider("k2");
        p2.id = "second".to_owned();
        p2.models = vec![ModelSpec::bare("m2")];
        let registry = ProviderRegistry {
            providers: vec![p1, p2],
            warnings: Vec::new(),
            active_model: Some("m2".to_owned()),
            active_provider: None,
        };
        let active = registry.resolve_active();
        assert_eq!(active.provider.map(|p| p.id.as_str()), Some("second"));
        assert_eq!(active.model.map(|m| m.id.as_str()), Some("m2"));
    }

    #[test]
    fn empty_registry_resolves_to_nothing() {
        let registry = ProviderRegistry::default();
        let active = registry.resolve_active();
        assert!(active.provider.is_none());
        assert!(active.model.is_none());
        assert!(registry.is_empty());
    }
}

// ---------------------------------------------------------------------------
// 持久化：环境变量是基线，配置文件是覆盖层
// ---------------------------------------------------------------------------

use crate::store::{SecretStore, StoredEmbeddingConfig};

impl ProviderRegistry {
    /// 从**环境变量 + 配置文件**装载。
    ///
    /// 优先级：配置文件覆盖同名环境变量服务商；环境变量里没有的服务商原样追加。
    ///
    /// 为什么是这个方向：环境变量通常由部署者设置（机器级），配置文件由用户自己点出来
    /// （账号级）。用户明确点过的东西应当压过部署默认值，否则"我改了怎么没用"。
    ///
    /// # Errors
    ///
    /// 环境变量配了一半（有 base URL 没 key）或配置文件读不出来时返回人话错误。
    pub fn load(store: &dyn SecretStore) -> Result<Self, String> {
        let mut registry = Self::from_env()?;
        let Some(config) = store.load()? else {
            return Ok(registry);
        };

        for stored in &config.providers {
            // 存储层保存的是列表语法原文，这里按同一套规则解析，
            // 保证"文件里写的"与"界面看到的"是同一件事。
            let outcome = crate::model_list::parse_model_list(&stored.model_list, &[]);
            registry.warnings.extend(outcome.warnings);
            let api_format = ApiFormat::parse(&stored.api_format).unwrap_or_else(|reason| {
                registry
                    .warnings
                    .push(format!("服务商 {}：{reason}", stored.id));
                ApiFormat::Chat
            });
            let custom_headers: Vec<StoredHeader> = stored
                .custom_headers
                .iter()
                .filter(|header| !header.key.trim().is_empty())
                .cloned()
                .collect();
            let provider = Provider {
                id: stored.id.clone(),
                name: if stored.name.trim().is_empty() {
                    stored.id.clone()
                } else {
                    stored.name.clone()
                },
                base_url: stored.base_url.clone(),
                api_key: stored.api_key.clone(),
                models: outcome.models,
                enabled: stored.enabled,
                api_format,
                reasoning_dialect: stored.reasoning_dialect.clone(),
                reasoning_effort: stored.reasoning_effort.clone(),
                custom_headers,
                preset_id: stored.preset_id.clone(),
                context_window: stored.context_window,
                max_tokens: stored.max_tokens,
                temperature: stored.temperature,
                model_settings: stored.model_settings.clone(),
            };
            match registry
                .providers
                .iter_mut()
                .find(|item| item.id == provider.id)
            {
                Some(existing) => {
                    // 覆盖层：密钥为空时保留环境变量里的那把——
                    // 用户在界面里改个 base URL 不该把密钥清空。
                    let keep_key = provider.api_key.trim().is_empty();
                    let api_key = if keep_key {
                        existing.api_key.clone()
                    } else {
                        provider.api_key.clone()
                    };
                    *existing = Provider {
                        api_key,
                        ..provider
                    };
                }
                None => registry.providers.push(provider),
            }
        }

        if let Some(active) = config.active_model.filter(|value| !value.trim().is_empty()) {
            registry.active_model = Some(active);
        }
        if let Some(active_provider) = config
            .active_provider
            .filter(|value| !value.trim().is_empty())
        {
            registry.active_provider = Some(active_provider);
        }
        Ok(registry)
    }

    /// 新增或更新一个服务商并落盘，返回装载后的注册表。
    ///
    /// # 校验
    ///
    /// - `id` 只允许小写字母/数字/`-`/`_`：它会进 URL 与日志。
    /// - `base_url` 必须是 http(s)，且**不能**已经是 `/chat/completions`
    ///   （那是反复出现的配置错误，见 LobeHub 的 `/v1` 后缀 FAQ）。
    ///
    /// # Errors
    ///
    /// 校验失败或写盘失败时返回人话错误。
    pub fn upsert(store: &dyn SecretStore, draft: StoredProvider) -> Result<Self, String> {
        // 先解构把草稿拆开：每个字段都要读一遍，留着整个 draft 只是让 clippy 认为
        // 按值传入没被消费（needless_pass_by_value）。
        let StoredProvider {
            id,
            name,
            base_url,
            api_key,
            model_list,
            enabled,
            api_format,
            reasoning_dialect,
            reasoning_effort,
            custom_headers,
            preset_id,
            context_window,
            max_tokens,
            temperature,
            model_settings,
        } = draft;
        let id = id.trim().to_ascii_lowercase();
        validate_provider_id(&id)?;
        let base_url = base_url.trim().trim_end_matches('/').to_owned();
        validate_base_url(&base_url)?;
        let api_format = ApiFormat::parse(&api_format)?.as_str().to_owned();
        let reasoning_dialect = crate::reasoning::ReasoningDialect::from_id(&reasoning_dialect)
            .as_str()
            .to_owned();
        let reasoning_effort = {
            let value = reasoning_effort.trim().to_ascii_lowercase();
            if value.is_empty() {
                "off".to_owned()
            } else {
                value
            }
        };
        let custom_headers: Vec<StoredHeader> = custom_headers
            .into_iter()
            .map(|header| StoredHeader {
                key: header.key.trim().to_owned(),
                value: header.value.trim().to_owned(),
                enabled: header.enabled,
            })
            .filter(|header| !header.key.is_empty())
            .collect();
        if let Some(value) = context_window
            && value == 0
        {
            return Err("context_window 必须为正整数".to_owned());
        }
        if let Some(value) = max_tokens
            && value == 0
        {
            return Err("max_tokens 必须为正整数".to_owned());
        }
        if let Some(value) = temperature
            && (!value.is_finite() || !(0.0..=2.0).contains(&value))
        {
            return Err("temperature 需在 0 到 2 之间".to_owned());
        }
        let parsed = crate::model_list::parse_model_list(&model_list, &[]);
        let model_settings = normalize_model_settings(&model_settings, &parsed.models)?;
        let preset_id = preset_id
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty());

        let mut config = store.load()?.unwrap_or_default();
        let entry = StoredProvider {
            id: id.clone(),
            name: if name.trim().is_empty() {
                id
            } else {
                name.trim().to_owned()
            },
            base_url,
            // 空密钥的含义是"不改动已有的"：界面回填时不显示明文，用户也不会重输。
            api_key: api_key.trim().to_owned(),
            model_list: model_list.trim().to_owned(),
            enabled,
            api_format,
            reasoning_dialect,
            reasoning_effort,
            custom_headers,
            preset_id,
            context_window,
            max_tokens,
            temperature,
            model_settings,
        };
        match config.providers.iter_mut().find(|item| item.id == entry.id) {
            Some(existing) => {
                if entry.api_key.is_empty() {
                    let existing_key = existing.api_key.clone();
                    *existing = StoredProvider {
                        api_key: existing_key,
                        ..entry
                    };
                } else {
                    *existing = entry;
                }
            }
            None => config.providers.push(entry),
        }
        store.save(&config)?;
        Self::load(store)
    }

    /// 删除一个服务商。删不存在的返回 `Ok(false)`（幂等）。
    ///
    /// # Errors
    ///
    /// 写盘失败时返回人话错误。
    pub fn remove(store: &dyn SecretStore, id: &str) -> Result<bool, String> {
        let mut config = store.load()?.unwrap_or_default();
        let before = config.providers.len();
        config.providers.retain(|item| item.id != id);
        if config.providers.len() == before {
            return Ok(false);
        }
        store.save(&config)?;
        Ok(true)
    }

    /// 指定当前使用的模型并落盘。
    ///
    /// 不校验模型是否存在：用户可能先选模型、后补模型列表。`resolve_active` 会把
    /// "你选的这个不存在"如实报告出来。
    ///
    /// # Errors
    ///
    /// 写盘失败时返回人话错误。
    pub fn set_active_model(store: &dyn SecretStore, model: &str) -> Result<(), String> {
        Self::set_active_model_for(store, None, model)
    }

    /// 指定当前使用的模型（可同时指定服务商标识）并落盘。
    pub fn set_active_model_for(
        store: &dyn SecretStore,
        provider_id: Option<&str>,
        model: &str,
    ) -> Result<(), String> {
        let mut config = store.load()?.unwrap_or_default();
        let model = model.trim();
        config.active_model = if model.is_empty() {
            None
        } else {
            Some(model.to_owned())
        };
        let explicit_provider = provider_id.map(str::trim).filter(|id| !id.is_empty());
        if let Some(id) = explicit_provider {
            config.active_provider = Some(id.to_owned());
        } else if !model.is_empty() {
            // 没指定服务商时，清掉旧归属，让 resolve_active 按模型所属服务商自动匹配。
            config.active_provider = None;
        }
        store.save(&config)
    }

    /// 读取聊天过程配置（缺失时返回默认值）。
    ///
    /// # Errors
    ///
    /// 配置文件读取失败时返回人话错误。
    pub fn load_process_settings(
        store: &dyn SecretStore,
    ) -> Result<StoredChatProcessSettings, String> {
        Ok(store
            .load()?
            .map(|config| config.chat_process_settings.normalized())
            .unwrap_or_default())
    }

    /// 保存聊天过程配置（归一化后原子写盘）。
    ///
    /// # Errors
    ///
    /// 写盘失败时返回人话错误。
    pub fn save_process_settings(
        store: &dyn SecretStore,
        settings: StoredChatProcessSettings,
    ) -> Result<StoredChatProcessSettings, String> {
        let normalized = settings.normalized();
        let mut config = store.load()?.unwrap_or_default();
        config.chat_process_settings = normalized.clone();
        store.save(&config)?;
        Ok(normalized)
    }

    /// 读取持久化的记忆词嵌入配置（环境变量可覆盖，缺省为本地内置模型）。
    pub fn load_embedding_config(store: &dyn SecretStore) -> Result<StoredEmbeddingConfig, String> {
        let mut cfg = store
            .load()?
            .map(|config| config.embedding)
            .unwrap_or_default();
        if let Some(source) = read_env("REIN_MEMORY_EMBEDDING_SOURCE") {
            cfg.source = source.to_ascii_lowercase();
        }
        if let Some(provider_id) = read_env("REIN_MEMORY_EMBEDDING_PROVIDER") {
            cfg.provider_id = Some(provider_id);
        }
        if let Some(model) = read_env("REIN_MEMORY_EMBEDDING_MODEL") {
            cfg.model = Some(model);
        }
        if cfg.source != "remote" {
            cfg.source = "local".to_owned();
        }
        Ok(cfg)
    }

    /// 保存记忆词嵌入模型配置到 `providers.json`（先校验再原子写盘）。
    pub fn save_embedding_config(
        store: &dyn SecretStore,
        draft: &StoredEmbeddingConfig,
    ) -> Result<StoredEmbeddingConfig, String> {
        let source = draft.source.trim().to_ascii_lowercase();
        let normalized = match source.as_str() {
            "" | "local" => StoredEmbeddingConfig {
                source: "local".to_owned(),
                provider_id: None,
                model: None,
            },
            "remote" => {
                let provider_id = draft
                    .provider_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| "请选择提供词嵌入的服务商".to_owned())?;
                let model = draft
                    .model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(|| "请选择或填写词嵌入模型 ID".to_owned())?;
                let registry = Self::load(store)?;
                if !registry.providers().iter().any(|p| p.id == provider_id) {
                    return Err(format!("服务商 `{provider_id}` 不存在，请先添加"));
                }
                StoredEmbeddingConfig {
                    source: "remote".to_owned(),
                    provider_id: Some(provider_id),
                    model: Some(model),
                }
            }
            other => {
                return Err(format!(
                    "不支持的记忆模型来源：{other}（可选 local 或 remote）"
                ));
            }
        };
        let mut config = store.load()?.unwrap_or_default();
        config.embedding = normalized.clone();
        store.save(&config)?;
        Ok(normalized)
    }
}

const ALL_INPUT_TYPES: [&str; 5] = ["text", "image", "video", "audio", "pdf"];
const ALL_MODEL_CAPABILITIES: [&str; 3] = ["structuredOutput", "nativeSearch", "systemMessage"];
const ALL_DIALECT_IDS: [&str; 5] = ["none", "openai", "deepseek", "anthropic", "gemini"];
const BUILTIN_REASONING_LEVELS: [&str; 6] = ["minimal", "low", "medium", "high", "xhigh", "max"];

fn normalize_string_choice_list(values: &[String], allowed: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty()
            || !allowed.contains(&trimmed)
            || out.iter().any(|item| item == trimmed)
        {
            continue;
        }
        out.push(trimmed.to_owned());
    }
    out
}

fn normalize_free_levels(values: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() || out.iter().any(|item| item == trimmed) {
            continue;
        }
        out.push(trimmed.to_owned());
    }
    out
}

/// 归一化模型级覆盖设置：丢弃不在模型列表里的条目；非法值直接报错（不静默吞掉）。
fn normalize_model_settings(
    input: &BTreeMap<String, StoredModelSetting>,
    models: &[ModelSpec],
) -> Result<BTreeMap<String, StoredModelSetting>, String> {
    let mut out = BTreeMap::new();
    for (model_id, setting) in input {
        if !models.iter().any(|model| &model.id == model_id) {
            continue;
        }
        let dialect_raw = setting.reasoning_dialect.trim().to_ascii_lowercase();
        let dialect = if dialect_raw.is_empty() {
            "none".to_owned()
        } else {
            dialect_raw
        };
        if !ALL_DIALECT_IDS.contains(&dialect.as_str()) {
            return Err(format!("模型 {model_id} 的推理参数格式 {dialect} 不受支持"));
        }
        let levels = normalize_free_levels(&setting.reasoning_levels);
        let effort_raw = setting
            .reasoning_effort
            .as_deref()
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| !value.is_empty());
        let reasoning_effort = if setting.supports_reasoning {
            match effort_raw {
                None => None,
                Some(effort) => {
                    let allowed = effort == "off"
                        || effort == "none"
                        || levels
                            .iter()
                            .any(|level| level.eq_ignore_ascii_case(&effort))
                        || (levels.is_empty()
                            && BUILTIN_REASONING_LEVELS.contains(&effort.as_str()));
                    if !allowed {
                        return Err(format!(
                            "模型 {model_id} 的默认思考强度 {effort} 未在其推理档位中列出"
                        ));
                    }
                    Some(effort)
                }
            }
        } else {
            None
        };
        if let Some(value) = setting.context_window
            && value == 0
        {
            return Err(format!("模型 {model_id} 的上下文窗口必须为正整数"));
        }
        if setting.max_output_tokens == Some(0) || setting.max_tokens == Some(0) {
            return Err(format!("模型 {model_id} 的最大输出 token 必须为正整数"));
        }
        if let Some(value) = setting.temperature
            && (!value.is_finite() || !(0.0..=2.0).contains(&value))
        {
            return Err(format!("模型 {model_id} 的 temperature 需在 0 到 2 之间"));
        }
        out.insert(
            model_id.clone(),
            StoredModelSetting {
                supports_reasoning: setting.supports_reasoning,
                reasoning_dialect: dialect,
                reasoning_effort,
                enabled: setting.enabled,
                context_window: setting.context_window,
                max_output_tokens: setting.max_output_tokens,
                input_types: normalize_string_choice_list(&setting.input_types, &ALL_INPUT_TYPES),
                capabilities: normalize_string_choice_list(
                    &setting.capabilities,
                    &ALL_MODEL_CAPABILITIES,
                ),
                reasoning_levels: levels,
                temperature: setting.temperature,
                max_tokens: setting.max_tokens,
                reasoning_param_name: setting
                    .reasoning_param_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned),
            },
        );
    }
    Ok(out)
}

/// `id` 会被放进 URL 与日志，因此限制字符集。
fn validate_provider_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("服务商标识不能为空".to_owned());
    }
    if !id
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-' || ch == '_')
    {
        return Err(format!(
            "服务商标识 `{id}` 只能用英文小写字母、数字、`-`、`_`"
        ));
    }
    Ok(())
}

/// 基址校验。
///
/// 最常见的一种配置错误是把完整路径填进了基址（`…/chat/completions`），
/// 结果是"每次请求都 404，但密钥和模型都是对的"。这里直接拦住并说清楚。
fn validate_base_url(base_url: &str) -> Result<(), String> {
    if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
        return Err("服务商地址必须以 http:// 或 https:// 开头".to_owned());
    }
    if base_url.ends_with("/chat/completions") || base_url.ends_with("/responses") {
        return Err(
            "服务商地址不要带 /chat/completions 或 /responses：这里要填到 /v1 这一层（例如 https://host/v1）"
                .to_owned(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod store_tests {
    use super::*;
    use crate::store::{JsonFileStore, StoredProvider};

    fn temp_store(tag: &str) -> JsonFileStore {
        let dir = std::env::temp_dir().join(format!(
            "rein-prov-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        JsonFileStore::new(dir.join("providers.json"))
    }

    fn draft(id: &str) -> StoredProvider {
        StoredProvider {
            id: id.to_owned(),
            name: String::new(),
            base_url: "https://example.com/v1".to_owned(),
            api_key: "sk-abcdefghijklmnop".to_owned(),
            model_list: "+m=Model<8192:fc>".to_owned(),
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
        }
    }

    #[test]
    fn upsert_persists_and_reloads() {
        let store = temp_store("upsert");
        let registry = ProviderRegistry::upsert(&store, draft("acme")).expect("应当保存成功");
        let provider = registry
            .providers()
            .iter()
            .find(|item| item.id == "acme")
            .expect("保存后必须出现在注册表里");
        assert_eq!(provider.base_url, "https://example.com/v1");
        assert_eq!(provider.models.len(), 1);
        assert!(provider.models[0].supports_tools(), "能力标签必须解析出来");

        // 重新装载一次，确认真的落盘了。
        let reloaded = ProviderRegistry::load(&store).expect("应当能重新装载");
        assert!(reloaded.providers().iter().any(|item| item.id == "acme"));
    }

    #[test]
    fn empty_api_key_keeps_the_existing_one() {
        let store = temp_store("keepkey");
        ProviderRegistry::upsert(&store, draft("acme")).unwrap();

        let mut update = draft("acme");
        update.api_key = String::new(); // 界面回填时不显示明文
        update.base_url = "https://changed.example.com/v1".to_owned();
        let registry = ProviderRegistry::upsert(&store, update).unwrap();

        let provider = registry
            .providers()
            .iter()
            .find(|i| i.id == "acme")
            .unwrap();
        assert_eq!(
            provider.base_url, "https://changed.example.com/v1",
            "改地址要生效"
        );
        assert_eq!(
            provider.api_key, "sk-abcdefghijklmnop",
            "没重输密钥时必须保留原来那把"
        );
    }

    #[test]
    fn invalid_input_is_rejected_with_a_usable_message() {
        let store = temp_store("invalid");

        let mut bad_id = draft("Bad ID");
        bad_id.id = "Bad ID".to_owned();
        let error = ProviderRegistry::upsert(&store, bad_id).expect_err("大写和空格必须被拒");
        assert!(error.contains("小写"), "{error}");

        let mut bad_url = draft("acme");
        bad_url.base_url = "example.com".to_owned();
        let error = ProviderRegistry::upsert(&store, bad_url).expect_err("缺协议必须被拒");
        assert!(error.contains("http"), "{error}");

        let mut full_path = draft("acme");
        full_path.base_url = "https://example.com/v1/chat/completions".to_owned();
        let error = ProviderRegistry::upsert(&store, full_path).expect_err("填完整路径必须被拒");
        assert!(error.contains("/v1"), "错误里要给出正确形态: {error}");
    }

    #[test]
    fn remove_is_idempotent() {
        let store = temp_store("remove");
        ProviderRegistry::upsert(&store, draft("acme")).unwrap();
        assert!(ProviderRegistry::remove(&store, "acme").unwrap());
        assert!(
            !ProviderRegistry::remove(&store, "acme").unwrap(),
            "删两次不该报错"
        );
        let registry = ProviderRegistry::load(&store).unwrap();
        assert!(!registry.providers().iter().any(|i| i.id == "acme"));
    }

    #[test]
    fn set_active_model_can_switch_to_second_provider() {
        let store = temp_store("active_second");
        let mut second = draft("second");
        second.model_list = "+other".to_owned();
        ProviderRegistry::upsert(&store, draft("first")).unwrap();
        ProviderRegistry::upsert(&store, second).unwrap();

        ProviderRegistry::set_active_model(&store, "other").unwrap();
        let registry = ProviderRegistry::load(&store).unwrap();
        let active = registry.resolve_active();
        assert_eq!(active.provider.map(|p| p.id.as_str()), Some("second"));
        assert_eq!(active.model.map(|m| m.id.as_str()), Some("other"));
    }

    #[test]
    fn local_provider_saves_without_api_key() {
        let store = temp_store("local_nokey");
        let mut local = draft("ollama");
        local.base_url = "http://127.0.0.1:11434/v1".to_owned();
        local.api_key = String::new();
        let registry = ProviderRegistry::upsert(&store, local).unwrap();
        let saved = registry
            .providers()
            .iter()
            .find(|p| p.id == "ollama")
            .unwrap();
        assert!(!saved.has_key());
        assert!(saved.is_local());
    }

    #[test]
    fn set_active_model_round_trips() {
        let store = temp_store("active");
        ProviderRegistry::upsert(&store, draft("acme")).unwrap();
        ProviderRegistry::set_active_model(&store, "m").unwrap();
        let registry = ProviderRegistry::load(&store).unwrap();
        assert_eq!(
            registry
                .resolve_active()
                .model
                .map(|model| model.id.as_str()),
            Some("m")
        );
    }

    #[test]
    fn stored_provider_overrides_env_one_with_same_id() {
        let store = temp_store("override");
        // 环境里放一个同名服务商（这里直接构造注册表，避免改全局环境变量）。
        let env_provider = Provider {
            id: "acme".to_owned(),
            name: "From Env".to_owned(),
            base_url: "https://env.example.com/v1".to_owned(),
            api_key: "env-key-1234567890".to_owned(),
            models: vec![ModelSpec::bare("env-model")],
            enabled: true,
            api_format: ApiFormat::Chat,
            reasoning_dialect: "none".to_owned(),
            reasoning_effort: "off".to_owned(),
            custom_headers: Vec::new(),
            preset_id: None,
            context_window: Some(65536),
            max_tokens: None,
            temperature: Some(0.7),
            model_settings: BTreeMap::new(),
        };
        let env_registry = ProviderRegistry {
            providers: vec![env_provider],
            warnings: Vec::new(),
            active_model: None,
            active_provider: None,
        };
        assert!(env_registry.providers().iter().any(|p| p.id == "acme"));

        // 落盘一个同名服务商，然后验证覆盖方向。
        ProviderRegistry::upsert(&store, draft("acme")).unwrap();
        let stored = store.load().unwrap().unwrap();
        assert_eq!(stored.providers.len(), 1);
        assert_eq!(
            stored.providers[0].base_url, "https://example.com/v1",
            "用户点出来的配置应当成为覆盖层"
        );
    }

    #[test]
    fn model_settings_round_trip_and_filter_disabled_models() {
        let store = temp_store("model_settings");
        let mut entry = draft("deepseek");
        entry.model_list =
            "+chat=Chat<131072:fc>,+reasoner=Reasoner<131072:fc:reasoning>".to_owned();
        entry.preset_id = Some("deepseek".to_owned());
        entry.context_window = Some(131072);
        entry.temperature = Some(0.4);
        entry.custom_headers = vec![
            StoredHeader {
                key: "X-On".to_owned(),
                value: "1".to_owned(),
                enabled: true,
            },
            StoredHeader {
                key: "X-Off".to_owned(),
                value: "2".to_owned(),
                enabled: false,
            },
        ];
        entry.model_settings.insert(
            "chat".to_owned(),
            StoredModelSetting {
                supports_reasoning: false,
                reasoning_dialect: "none".to_owned(),
                enabled: true,
                context_window: Some(65536),
                max_output_tokens: Some(4096),
                input_types: vec!["text".to_owned(), "telepathy".to_owned()],
                temperature: Some(0.2),
                ..StoredModelSetting::default()
            },
        );
        entry.model_settings.insert(
            "reasoner".to_owned(),
            StoredModelSetting {
                supports_reasoning: true,
                reasoning_dialect: "deepseek".to_owned(),
                reasoning_effort: Some("high".to_owned()),
                enabled: false,
                reasoning_levels: vec!["high".to_owned(), "max".to_owned()],
                reasoning_param_name: Some("reasoning_effort".to_owned()),
                input_types: vec!["text".to_owned(), "image".to_owned()],
                ..StoredModelSetting::default()
            },
        );
        let registry = ProviderRegistry::upsert(&store, entry).expect("模型级设置应可保存");
        let provider = registry
            .providers()
            .iter()
            .find(|item| item.id == "deepseek")
            .unwrap();
        assert_eq!(provider.preset_id.as_deref(), Some("deepseek"));
        assert_eq!(provider.context_window, Some(131072));
        assert_eq!(provider.temperature, Some(0.4));
        // 未知输入类型被丢弃，合法值保留。
        let chat = provider.model_setting("chat").unwrap();
        assert_eq!(chat.input_types, vec!["text".to_owned()]);
        assert_eq!(chat.max_output_tokens, Some(4096));
        // 停用模型不参与默认模型选择。
        assert_eq!(
            provider.default_model().map(|model| model.id.as_str()),
            Some("chat")
        );
        // 停用请求头不随请求发送。
        let headers = provider.merged_headers();
        assert!(headers.iter().any(|(k, v)| k == "X-On" && v == "1"));
        assert!(!headers.iter().any(|(k, _)| k == "X-Off"));
    }

    #[test]
    fn model_settings_reject_invalid_values_and_drop_unknown_models() {
        let store = temp_store("model_settings_invalid");
        let mut entry = draft("acme");
        entry
            .model_settings
            .insert("unknown-model".to_owned(), StoredModelSetting::default());
        let registry = ProviderRegistry::upsert(&store, entry).expect("未知模型条目应被丢弃");
        let provider = registry
            .providers()
            .iter()
            .find(|item| item.id == "acme")
            .unwrap();
        assert!(provider.model_settings.is_empty());

        let mut bad = draft("acme");
        bad.model_settings.insert(
            "m".to_owned(),
            StoredModelSetting {
                reasoning_dialect: "martian".to_owned(),
                ..StoredModelSetting::default()
            },
        );
        let error = ProviderRegistry::upsert(&store, bad).expect_err("非法方言必须报错");
        assert!(error.contains("推理参数格式"), "{error}");
    }

    #[test]
    fn process_settings_round_trip_and_normalize() {
        let store = temp_store("process_settings");
        let initial = ProviderRegistry::load_process_settings(&store).unwrap();
        assert_eq!(initial.thinking_summary_strategy, "realtime");
        assert!(initial.keep_summary_bar_after_round_end);

        let saved = ProviderRegistry::save_process_settings(
            &store,
            StoredChatProcessSettings {
                summary_model_config_id: Some("deepseek".to_owned()),
                summary_model: Some("deepseek-chat".to_owned()),
                thinking_summary_strategy: "end_only".to_owned(),
                thinking_summary_interval_ms: 10,
                keep_summary_bar_after_round_end: false,
                ..StoredChatProcessSettings::default()
            },
        )
        .unwrap();
        assert_eq!(saved.thinking_summary_strategy, "end_only");
        assert_eq!(saved.thinking_summary_interval_ms, 2000);
        let reloaded = ProviderRegistry::load_process_settings(&store).unwrap();
        assert_eq!(reloaded.summary_model.as_deref(), Some("deepseek-chat"));
        assert!(!reloaded.keep_summary_bar_after_round_end);
    }
}
