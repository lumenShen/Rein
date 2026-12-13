//! 模型列表语法：`+新增`、`-隐藏`、`-all`、`id=显示名`、`<上下文:能力:能力>`。
//!
//! # 为什么要有这套语法
//!
//! 用户添加模型服务商时，最痛的不是"填 API Key"，而是**填完之后不知道自己能用哪些模型**。
//! 一行配置比一个表单更容易复制、更容易排错，也更容易写进文档与截图。
//!
//! 语法与 LobeHub 的 `*_MODEL_LIST` 保持一致（用户从别处迁过来可以直接粘贴），
//! 但**解析结果是我们自己的类型**，不为了兼容而兼容。
//!
//! # 语法
//!
//! ```text
//! +qwen-7b-chat                    新增（内置清单里没有的也能加）
//! -gpt-3.5-turbo                   隐藏
//! -all                             先清空，再按后面的 + 只露出想要的
//! gpt-4-turbo=gpt-4o               改名（模型必须已存在）
//! +llama3:8b=Llama 3 8B<8192:fc>   新增 + 改名 + 上下文 8192 + 支持函数调用
//! gpt-4->my-deploy=GPT-4<128000>   Azure 式部署名映射
//! ```
//!
//! 尖括号里第一个是**上下文长度**，其余是能力标签，顺序无关。
//!
//! # 一条刻意的严格性
//!
//! 语法错误（`<` 没闭合、`+` 后面没名字）**整条丢弃并记录到警告里**，而不是让整行解析失败。
//! 理由：用户会一次粘贴十个模型，其中一个写错不该让另外九个也消失——但也不能静默吞掉，
//! 所以 [`ModelListOutcome::warnings`] 必须回给界面。

use std::collections::BTreeSet;

/// 模型能力标签。
///
/// 与 LobeHub 的标签同义，但我们用枚举而不是字符串：界面要按能力过滤/加角标，
/// 字符串比较错了不会报错，只会静默展示错东西。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Capability {
    /// 函数调用（工具）。
    FunctionCall,
    /// 图像识别。
    Vision,
    /// 图像生成。
    ImageOutput,
    /// 推理模型。
    Reasoning,
    /// 联网搜索。
    Search,
    /// 视频理解。
    Video,
    /// 文件上传。
    File,
}

impl Capability {
    /// 从标签解析。未知标签返回 `None`（调用方记警告）。
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "fc" => Some(Self::FunctionCall),
            "vision" => Some(Self::Vision),
            "imageoutput" => Some(Self::ImageOutput),
            "reasoning" => Some(Self::Reasoning),
            "search" => Some(Self::Search),
            "video" => Some(Self::Video),
            "file" => Some(Self::File),
            _ => None,
        }
    }

    /// 稳定字符串（进 JSON 给界面用）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FunctionCall => "fc",
            Self::Vision => "vision",
            Self::ImageOutput => "image_output",
            Self::Reasoning => "reasoning",
            Self::Search => "search",
            Self::Video => "video",
            Self::File => "file",
        }
    }
}

/// 一个可用的模型。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelSpec {
    /// 供应商 API 里的真实模型 ID。
    pub id: String,
    /// 部署名（Azure 等需要），缺省等于 `id`。
    pub deployment: Option<String>,
    /// 给用户看的名字。
    pub display_name: String,
    /// 上下文长度（token）。`None` 表示未声明。
    pub max_tokens: Option<u32>,
    /// 能力标签。
    pub capabilities: BTreeSet<Capability>,
}

impl ModelSpec {
    /// 用 ID 造一个最小模型（没有任何声明）。
    #[must_use]
    pub fn bare(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            deployment: None,
            display_name: id.to_owned(),
            max_tokens: None,
            capabilities: BTreeSet::new(),
        }
    }

    /// 是否支持函数调用（决定这个模型能不能进"会用工具"的那条路径）。
    #[must_use]
    pub fn supports_tools(&self) -> bool {
        self.capabilities.contains(&Capability::FunctionCall)
    }
}

/// 解析结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModelListOutcome {
    /// 最终模型列表（保持配置文件里的顺序：先内置，后新增）。
    pub models: Vec<ModelSpec>,
    /// 逐条语法问题的人话说明。界面必须把它显示出来——静默吞掉等于让用户配错也不知道。
    pub warnings: Vec<String>,
}

/// 解析模型列表。
///
/// `builtin` 是这条语法生效的**基线**：`-all` 清空它，`-id` 从中移除，`id=名字` 改名它。
/// 传空切片就等价于"从零开始只认 + 出来的模型"。
#[must_use]
pub fn parse_model_list(input: &str, builtin: &[ModelSpec]) -> ModelListOutcome {
    let mut models: Vec<ModelSpec> = builtin.to_vec();
    let mut warnings = Vec::new();

    for raw_entry in input.split(',') {
        let entry = raw_entry.trim();
        if entry.is_empty() {
            continue;
        }
        if let Some(warning) = apply_entry(entry, &mut models) {
            warnings.push(warning);
        }
    }

    ModelListOutcome { models, warnings }
}

/// 应用一条 entry，返回可能的警告。
fn apply_entry(entry: &str, models: &mut Vec<ModelSpec>) -> Option<String> {
    // 动作前缀
    let (action, rest) = if let Some(rest) = entry.strip_prefix('-') {
        ("hide", rest.trim())
    } else if let Some(rest) = entry.strip_prefix('+') {
        ("add", rest.trim())
    } else {
        // 不带 +/-：只用于修改已存在的模型（改名/加能力）。
        ("override", entry)
    };

    if action == "hide" && rest.eq_ignore_ascii_case("all") {
        models.clear();
        return None;
    }
    if rest.is_empty() {
        return Some(format!("「{entry}」缺少模型名，已忽略"));
    }

    // 拆出 <...> 能力段
    let (head, caps_part) = match split_capabilities(rest) {
        Ok(parts) => parts,
        Err(warning) => return Some(warning),
    };

    // 拆出 id->deployment=displayName
    let (id, deployment, display) = parse_head(head);
    if id.is_empty() {
        return Some(format!("「{entry}」缺少模型 ID，已忽略"));
    }

    if action == "hide" {
        models.retain(|model| model.id != id);
        return None;
    }

    let (max_tokens, capabilities, cap_warnings) = parse_capabilities(caps_part);

    let existing = models.iter().position(|model| model.id == id);
    match (action, existing) {
        // 改名/加能力：目标必须已存在，否则多半是用户忘了写 `+`
        ("override", None) => Some(format!(
            "「{entry}」试图修改一个不存在的模型 `{id}`：想新增请在前面加 `+`，已忽略"
        )),
        (_, Some(index)) => {
            let model = &mut models[index];
            if let Some(deployment) = deployment {
                model.deployment = Some(deployment);
            }
            if let Some(display) = display {
                model.display_name = display;
            }
            if max_tokens.is_some() {
                model.max_tokens = max_tokens;
            }
            model.capabilities.extend(capabilities);
            None
        }
        (_, None) => {
            let mut spec = ModelSpec::bare(&id);
            spec.deployment = deployment;
            if let Some(display) = display {
                spec.display_name = display;
            }
            spec.max_tokens = max_tokens;
            spec.capabilities = capabilities;
            models.push(spec);
            None
        }
    }
    .or_else(|| cap_warnings.first().cloned())
}

/// 把 `<...>` 从 entry 里拆出来。返回 (主体, 能力段内容)。
fn split_capabilities(entry: &str) -> Result<(&str, Option<&str>), String> {
    match entry.find('<') {
        None => Ok((entry, None)),
        Some(start) => {
            let Some(end_offset) = entry[start..].find('>') else {
                return Err(format!("「{entry}」的 `<` 没有闭合，已忽略"));
            };
            let end = start + end_offset;
            let head = &entry[..start];
            let caps = &entry[start + 1..end];
            Ok((head.trim(), Some(caps)))
        }
    }
}

/// 拆 `id->deployment=displayName`。
fn parse_head(head: &str) -> (String, Option<String>, Option<String>) {
    let (left, display) = match head.split_once('=') {
        Some((left, display)) => {
            let display = display.trim();
            (
                left.trim(),
                Some(display.to_owned()).filter(|d| !d.is_empty()),
            )
        }
        None => (head.trim(), None),
    };
    let (id, deployment) = match left.split_once("->") {
        Some((id, deployment)) => {
            let deployment = deployment.trim();
            (
                id.trim().to_owned(),
                Some(deployment.to_owned()).filter(|d| !d.is_empty()),
            )
        }
        None => (left.to_owned(), None),
    };
    (id, deployment, display)
}

/// 解析尖括号内容：第一个纯数字是上下文长度，其余是能力标签。
fn parse_capabilities(raw: Option<&str>) -> (Option<u32>, BTreeSet<Capability>, Vec<String>) {
    let mut max_tokens = None;
    let mut capabilities = BTreeSet::new();
    let mut warnings = Vec::new();

    let Some(raw) = raw else {
        return (None, capabilities, warnings);
    };
    for (index, field) in raw
        .split(':')
        .map(str::trim)
        .filter(|f| !f.is_empty())
        .enumerate()
    {
        // 只看第一个字段是不是数字：LobeHub 约定"第一个是 maxToken"，
        // 但用户很容易把它写在后面（`<fc:8192>`），那种情况给一条明确的警告，
        // 而不是悄悄当成一个未知能力标签。
        if index == 0 {
            if let Ok(parsed) = field.parse::<u32>() {
                if parsed > 0 {
                    max_tokens = Some(parsed);
                    continue;
                }
            }
        } else if field.parse::<u32>().is_ok() {
            warnings.push(format!(
                "上下文长度必须写在尖括号的**第一位**（例如 `<8192:fc>`），`{field}` 已按能力标签忽略"
            ));
            continue;
        }

        match Capability::parse(field) {
            Some(capability) => {
                capabilities.insert(capability);
            }
            None => warnings.push(format!("未知的能力标签 `{field}`，已忽略")),
        }
    }
    (max_tokens, capabilities, warnings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn builtin() -> Vec<ModelSpec> {
        vec![
            ModelSpec::bare("gpt-4o"),
            ModelSpec::bare("gpt-3.5-turbo"),
            ModelSpec::bare("claude-sonnet"),
        ]
    }

    #[test]
    fn plus_adds_and_minus_hides() {
        let outcome = parse_model_list("+qwen-7b,-gpt-3.5-turbo", &builtin());
        let ids: Vec<&str> = outcome.models.iter().map(|m| m.id.as_str()).collect();
        assert!(ids.contains(&"qwen-7b"), "新增必须出现: {ids:?}");
        assert!(!ids.contains(&"gpt-3.5-turbo"), "隐藏必须消失: {ids:?}");
        assert!(ids.contains(&"gpt-4o"), "没提到的内置模型必须保留: {ids:?}");
        assert!(outcome.warnings.is_empty());
    }

    #[test]
    fn minus_all_clears_everything_first() {
        let outcome = parse_model_list("-all,+only-me", &builtin());
        let ids: Vec<&str> = outcome.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["only-me"], "只剩显式新增的那个");
    }

    #[test]
    fn rename_and_capabilities() {
        let outcome = parse_model_list(
            "+llama3:8b=Llama 3 8B<8192:fc:vision>,gpt-4o=GPT-4o（推荐）<128000:fc>",
            &builtin(),
        );
        assert!(outcome.warnings.is_empty(), "{:?}", outcome.warnings);

        let llama = outcome.models.iter().find(|m| m.id == "llama3:8b").unwrap();
        assert_eq!(llama.display_name, "Llama 3 8B");
        assert_eq!(llama.max_tokens, Some(8192));
        assert!(llama.supports_tools());
        assert!(llama.capabilities.contains(&Capability::Vision));

        let gpt = outcome.models.iter().find(|m| m.id == "gpt-4o").unwrap();
        assert_eq!(gpt.display_name, "GPT-4o（推荐）", "改名必须生效");
        assert_eq!(gpt.max_tokens, Some(128000));
    }

    #[test]
    fn deployment_mapping() {
        // 不带 `+` 的写法只用于修改已存在的模型；要新增必须写 `+`。
        let outcome = parse_model_list("+gpt-4->my-gpt4=GPT-4<128000:fc>", &builtin());
        let model = outcome
            .models
            .iter()
            .find(|m| m.id == "gpt-4")
            .expect("带 -> 的写法要能新增未存在的模型");
        assert_eq!(model.deployment.as_deref(), Some("my-gpt4"));
        assert_eq!(model.display_name, "GPT-4");
    }

    #[test]
    fn override_without_plus_is_a_warning() {
        let outcome = parse_model_list("brand-new=gpt-5", &builtin());
        assert_eq!(outcome.warnings.len(), 1);
        assert!(
            outcome.warnings[0].contains("不存在"),
            "必须说清楚为什么没生效: {:?}",
            outcome.warnings
        );
        assert!(
            !outcome.models.iter().any(|m| m.id == "brand-new"),
            "不能因为写错就默默新增"
        );
    }

    #[test]
    fn unclosed_angle_bracket_is_reported_not_fatal() {
        let outcome = parse_model_list("+bad<8192,+good=好的", &builtin());
        assert_eq!(outcome.warnings.len(), 1);
        assert!(outcome.warnings[0].contains("没有闭合"));
        assert!(
            outcome.models.iter().any(|m| m.id == "good"),
            "一条坏 entry 不能连累后面的"
        );
        assert!(!outcome.models.iter().any(|m| m.id.starts_with("bad")));
    }

    #[test]
    fn max_tokens_in_wrong_position_is_explained() {
        let outcome = parse_model_list("+m<fc:8192>", &builtin());
        assert_eq!(outcome.warnings.len(), 1);
        assert!(
            outcome.warnings[0].contains("第一位"),
            "{:?}",
            outcome.warnings
        );
        let model = outcome.models.iter().find(|m| m.id == "m").unwrap();
        assert!(model.supports_tools(), "能力仍然要生效");
        assert_eq!(model.max_tokens, None, "位置错的数字不猜");
    }

    #[test]
    fn unknown_capability_is_reported_and_ignored() {
        let outcome = parse_model_list("+m<8192:telepathy>", &builtin());
        assert_eq!(outcome.warnings.len(), 1);
        assert!(outcome.warnings[0].contains("telepathy"));
        let model = outcome.models.iter().find(|m| m.id == "m").unwrap();
        assert_eq!(model.max_tokens, Some(8192), "上下文仍要生效");
    }

    #[test]
    fn empty_and_blank_entries_are_skipped() {
        let outcome = parse_model_list(" , ,+a, ", &builtin());
        assert_eq!(outcome.models.len(), builtin().len() + 1);
        assert!(outcome.warnings.is_empty());
    }

    #[test]
    fn tool_support_comes_only_from_the_fc_tag() {
        let outcome = parse_model_list("+no-tools<8192:vision>", &[]);
        assert!(!outcome.models[0].supports_tools());
        let outcome = parse_model_list("+yes-tools<8192:fc>", &[]);
        assert!(outcome.models[0].supports_tools());
    }
}
