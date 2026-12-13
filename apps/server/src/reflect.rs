//! 每日 reflect：把当天发生的事，变成"以后还用得上"的记忆。
//!
//! # 为什么要单独一轮模型调用，而不是让对话顺带记
//!
//! 对话进行时，模型只看得见**这一轮**；它判断不了"这句话三个月后还重要吗"。
//! 一天结束后再回看，才有足够上下文回答一个问题：**今天有什么值得我一直记得？**
//!
//! # 三条不变量
//!
//! 1. **幂等**：同一天只跑一次。日期写进配置文件，重启也不会重跑（否则每次启动都多一批重复记忆）。
//! 2. **不记敏感串**：密钥、密码这类内容即使出现在对话里也不落成记忆。
//! 3. **可解释**：写入的记忆来源是 `model_candidate`，置信度低于用户明说的；
//!    界面上能看出"这条是 AI 自己总结的"。
//!
//! # 素材从哪来
//!
//! 当天 `message.created` 的正文 + 用户手写的笔记。**不读**工具返回值与事件细节——
//! reflect 要的是"发生了什么"，不是"系统内部怎么跑的"。

use std::sync::Arc;

use rein_agent_core::{MemorySource, ModelClient, ModelRequest};
use rein_domain::ids::{AccountId, RunId, StreamId};
use rein_domain::time::Timestamp;
use serde_json::{Value, json};

use crate::AppState;
use crate::ReplayResult;

/// 一天最多提炼几条。
///
/// 5 条：再多，记忆会变成"把对话抄一遍"，检索时噪声大于信号。
pub const MAX_REFLECT_ITEMS: usize = 5;

/// 单条记忆的字符上限。
pub const MAX_ITEM_CHARS: usize = 200;

/// 素材最多取多少条消息。
///
/// 一天的对话量通常在几十条；取满 200 条足够的上下文，又不会被一次超长对话拖垮。
pub const MAX_MATERIAL_MESSAGES: usize = 200;

/// 提炼结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReflectOutcome {
    /// 新写入的记忆 ID。
    pub memory_ids: Vec<String>,
    /// 被跳过的条目数（敏感串、空串、超长）。
    pub skipped: usize,
    /// 素材条数（0 表示今天没什么可提炼的）。
    pub material_count: usize,
}

/// 跑一次 reflect。
///
/// # Errors
///
/// 模型调用失败、或模型返回的内容不是合法的 JSON 数组时返回人话错误。
/// 注意：**没有素材不是错误**，返回一个空结果并解释原因。
pub async fn run_reflect(
    state: &Arc<AppState>,
    account: AccountId,
    now: Timestamp,
) -> Result<ReflectOutcome, String> {
    let day_start = start_of_local_day_ms(now);
    let material = collect_material(state, account, day_start);
    if material.is_empty() {
        return Ok(ReflectOutcome {
            memory_ids: Vec::new(),
            skipped: 0,
            material_count: 0,
        });
    }

    let mut model = crate::routes_run::build_model()?;
    let prompt = build_prompt(&material);
    let request = ModelRequest {
        run_id: RunId::new(),
        prompt,
        context: Vec::new(),
        system: None,
    };

    // 模型客户端是阻塞的；放进阻塞段，别卡住运行时的其它任务。
    let response = crate::routes_run::run_blocking(|| model.complete(&request))
        .map_err(|error| format!("reflect 模型调用失败：{error}"))?;
    let raw: String = response.chunks.concat();

    let candidates = parse_candidates(&raw)?;
    let mut memory_ids = Vec::with_capacity(candidates.len());
    let mut skipped = 0;
    for content in candidates {
        if memory_ids.len() >= MAX_REFLECT_ITEMS {
            break;
        }
        if is_sensitive(&content) || content.trim().is_empty() {
            skipped += 1;
            continue;
        }
        match state.memory_remember(account, &content, MemorySource::ModelCandidate) {
            Ok(memory_id) => memory_ids.push(memory_id),
            Err(error) => {
                tracing::warn!(error = %error, "reflect 写入记忆失败");
                skipped += 1;
            }
        }
    }

    tracing::info!(
        account = %account,
        material = material.len(),
        written = memory_ids.len(),
        skipped,
        "每日 reflect 完成"
    );
    Ok(ReflectOutcome {
        memory_ids,
        skipped,
        material_count: material.len(),
    })
}

/// 收集当天素材：会话正文 + 笔记。
fn collect_material(state: &Arc<AppState>, account: AccountId, day_start_ms: i64) -> Vec<String> {
    let conversations = state
        .with_ports(|backend| backend.list_conversations(account, 50))
        .unwrap_or_default();

    let mut material = Vec::new();
    'outer: for conversation in conversations {
        let stream = StreamId::conversation(conversation.conversation_id);
        let mut after_seq = 0_u64;
        loop {
            let outcome = state.with_ports(|ports| ports.replay_page(account, &stream, after_seq, 200));
            let Ok(ReplayResult::Events(page)) = outcome else {
                break;
            };
            if page.events.is_empty() {
                break;
            }
            if let Some(last) = page.events.last() {
                after_seq = last.seq;
            }
            let has_more = page.has_more;

            for event in &page.events {
                if event.kind.as_str() != rein_protocol::event::MESSAGE_CREATED {
                    continue;
                }
                let created_at = event
                    .payload
                    .get("created_at")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if created_at < day_start_ms {
                    continue;
                }
                let Some(text) = event.payload.get("text").and_then(Value::as_str) else {
                    continue;
                };
                let text = text.trim();
                if text.is_empty() {
                    continue;
                }
                let role = event
                    .payload
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("user");
                material.push(format!("{role}: {text}"));
                if material.len() >= MAX_MATERIAL_MESSAGES {
                    break 'outer;
                }
            }
            if !has_more {
                break;
            }
        }
    }

    // 用户手写的笔记也算"今天发生的事"。
    for line in read_notes(state) {
        if material.len() >= MAX_MATERIAL_MESSAGES {
            break;
        }
        material.push(format!("note: {line}"));
    }
    material
}

/// 读笔记文件里的纯文本（每条一行 JSON，取 `text`）。
fn read_notes(state: &Arc<AppState>) -> Vec<String> {
    let Ok(raw) = std::fs::read_to_string(state.notes_path()) else {
        return Vec::new();
    };
    raw.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|value| {
            value
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .collect()
}

fn build_prompt(material: &[String]) -> String {
    format!(
        "下面是你和用户今天的对话摘录与笔记。\n\
         \n\
         请提炼出**值得长期记住**的事实，最多 {MAX_REFLECT_ITEMS} 条：\n\
         - 用户的偏好、习惯、忌讳\n\
         - 用户的身份信息（称呼、职业、所在城市这类）\n\
         - 重要的长期安排\n\
         \n\
         要求：\n\
         1. 每条一句话，中文，不超过 {MAX_ITEM_CHARS} 字；\n\
         2. 只写**关于用户的事实**，不要写「今天聊了什么」；\n\
         3. 不确定的不要写；没有值得记的就返回空数组 [];\n\
         4. 只输出 JSON 数组，不要任何解释、不要代码块标记：\n\
         [{{\"content\": \"...\"}}]\n\
         \n\
         --- 素材开始 ---\n\
         {}\n\
         --- 素材结束 ---",
        material.join("\n")
    )
}

/// 解析模型输出里的候选条目。
///
/// 容忍代码块与前后废话：模型经常在 JSON 外面包一层 ```json。**不容忍**的是
/// "不是数组"——那说明它没按约定回答，宁可报错让人看见，也不要静默当成"今天没有可记的"。
///
/// # Errors
///
/// 找不到 JSON 数组或结构不对时返回人话错误。
pub fn parse_candidates(raw: &str) -> Result<Vec<String>, String> {
    let start = raw
        .find('[')
        .ok_or_else(|| format!("模型没有返回 JSON 数组：{}", truncate(raw, 200)))?;
    let end = raw
        .rfind(']')
        .ok_or_else(|| format!("模型返回的数组没有闭合：{}", truncate(raw, 200)))?;
    if end <= start {
        return Err("模型返回的数组区间非法".to_owned());
    }
    let slice = &raw[start..=end];
    let parsed: Value =
        serde_json::from_str(slice).map_err(|error| format!("JSON 解析失败：{error}"))?;
    let items = parsed
        .as_array()
        .ok_or_else(|| "模型返回的不是数组".to_owned())?;

    let mut out = Vec::new();
    for item in items {
        // 兼容两种写法：字符串数组与 `{"content": ...}` 对象数组。
        let content = item
            .as_str()
            .map(str::to_owned)
            .or_else(|| {
                item.get("content")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        let Some(content) = content else {
            continue;
        };
        let trimmed: String = content.trim().chars().take(MAX_ITEM_CHARS).collect();
        if !trimmed.is_empty() {
            out.push(trimmed);
        }
    }
    Ok(out)
}

/// 看起来像凭据的内容一律不落成记忆。
///
/// 这是**廉价但有效**的一道闸：模型可能把调试过程里的 key 抄进"总结"。
/// 记错了不如不记——多问一次用户没有代价，泄露一把钥匙有。
#[must_use]
pub fn is_sensitive(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const NEEDLES: [&str; 8] = [
        "sk-",
        "oc_sk_",
        "api_key",
        "apikey",
        "password",
        "passwd",
        "token",
        "secret",
    ];
    NEEDLES.iter().any(|needle| lower.contains(needle))
}

/// 本地时区当天 00:00 的 Unix 毫秒。
///
/// 用**本地日**而不是 UTC 日：用户说"今天"指的是他自己的一天。
/// 这里用固定 +8 时区近似（本产品的主要用户群），并在文档里写明——
/// 真正的多时区支持需要账号级时区设置，那是另一件事。
#[must_use]
pub fn start_of_local_day_ms(now: Timestamp) -> i64 {
    const DAY_MS: i64 = 24 * 60 * 60 * 1000;
    const OFFSET_MS: i64 = 8 * 60 * 60 * 1000;
    let ms = now.as_millis();
    let local = ms + OFFSET_MS;
    let day_start_local = local - local.rem_euclid(DAY_MS);
    day_start_local - OFFSET_MS
}

fn truncate(text: &str, limit: usize) -> String {
    let mut out: String = text.chars().take(limit).collect();
    if text.chars().count() > limit {
        out.push('…');
    }
    out
}

/// reflect 结果的线上形状。
#[must_use]
pub fn outcome_json(outcome: &ReflectOutcome) -> Value {
    json!({
        "memory_ids": outcome.memory_ids,
        "skipped": outcome.skipped,
        "material_count": outcome.material_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_json_array() {
        let items = parse_candidates(r#"[{"content":"用户叫李雷"}]"#).unwrap();
        assert_eq!(items, vec!["用户叫李雷"]);
    }

    #[test]
    fn parses_json_inside_code_fence_with_chatter() {
        let raw = "好的，总结如下：\n```json\n[{\"content\":\"用户偏好上午专注\"}]\n```\n希望有用。";
        let items = parse_candidates(raw).unwrap();
        assert_eq!(items, vec!["用户偏好上午专注"]);
    }

    #[test]
    fn accepts_bare_string_arrays() {
        let items = parse_candidates(r#"["用户叫李雷","用户住杭州"]"#).unwrap();
        assert_eq!(items.len(), 2);
    }

    #[test]
    fn empty_array_is_valid() {
        assert!(parse_candidates("[]").unwrap().is_empty());
    }

    #[test]
    fn missing_array_is_an_error_not_silence() {
        // 静默当成"今天没有可记的"会让一个坏掉的 reflect 长期不被发现。
        assert!(parse_candidates("今天没什么可记的").is_err());
    }

    #[test]
    fn overlong_content_is_truncated() {
        let long = "字".repeat(MAX_ITEM_CHARS + 50);
        let raw = format!(r#"[{{"content":"{long}"}}]"#);
        let items = parse_candidates(&raw).unwrap();
        assert_eq!(items[0].chars().count(), MAX_ITEM_CHARS);
    }

    #[test]
    fn secrets_are_never_stored() {
        assert!(is_sensitive("用户的 key 是 oc_sk_abc123"));
        assert!(is_sensitive("API_KEY=xxx"));
        assert!(is_sensitive("password 是 123456"));
        assert!(!is_sensitive("用户叫李雷"));
    }

    #[test]
    fn local_day_start_is_midnight_in_utc8() {
        // 2026-12-13T02:00:00Z = 2026-12-13 10:00 +08；
        // 当天 00:00 +08 = 2026-12-12T16:00:00Z = 1_797_091_200_000。
        let now = Timestamp::from_millis(1_797_127_200_000);
        let start = start_of_local_day_ms(now);
        assert_eq!(start, 1_797_091_200_000, "必须是本地零点");
        // 本地零点换算回 UTC 之后当然不是"整天数"——
        // 正确的判据是「加回 8 小时之后」正好落在整日边界上。
        assert_eq!((start + 8 * 3_600_000) % 86_400_000, 0, "本地零点必须对齐整日");
    }
}
