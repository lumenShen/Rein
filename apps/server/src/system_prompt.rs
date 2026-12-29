//! 系统提示：告诉模型"你是谁、现在几点、你能做什么、有哪些技能"。
//!
//! # 为什么这件事值得单独一个模块
//!
//! 没有这段提示时，模型只能从用户这句话里猜上下文：它不知道今天几号（要花一次工具调用），
//! 不知道自己有哪些工具（于是会承诺做不到的事），也不知道有技能文档（于是从零开始编流程）。
//!
//! 每一次猜测都是一次可能的编造，而编造是助手最致命的失败模式。
//!
//! # 四条内容与它们各自解决的问题
//!
//! | 段落 | 解决的问题 |
//! | --- | --- |
//! | 行为准则 | "不知道就说不知道"——没有它，模型倾向补全 |
//! | 当前时间 | "今天/明天"是相对说法，模型需要锚点 |
//! | 工具清单 | 承诺与能力对齐；带风险标注，让模型知道哪些会打扰用户 |
//! | 技能文档 | 领域流程（`skills/*.md`），省掉每次从零想 |
//!
//! # 一段刻意留白
//!
//! 这里**不**写"你要热情""你要简洁"这类语气指令：它们高度个人化，属于将来的用户设置，
//! 硬编码在代码里等于替用户决定。

use std::path::Path;

use rein_agent_core::{MemorySnippet, ToolPrompt, ToolRegistry};
use rein_domain::time::Timestamp;

/// 技能文档总量上限（字符）。
///
/// 3000 大约是一千多汉字：够写两三个具体流程，又不至于把用户的问题挤出上下文。
pub const MAX_SKILL_CHARS: usize = 3000;

/// 单个技能文件的上限。
pub const MAX_SKILL_FILE_CHARS: usize = 1200;

/// 组装系统提示。
#[must_use]
pub fn build(
    now: Timestamp,
    tools: &ToolRegistry,
    prompts: &[ToolPrompt],
    skills_dir: &Path,
    profile: &str,
    memories: &[MemorySnippet],
) -> String {
    let mut out = String::new();

    out.push_str("你是 Rein 的个人助理。Rein 是一个把日程、专注与笔记放在一起的桌面应用。\n");
    out.push_str("准则：\n");
    out.push_str("1. 只说你确实知道的事。不知道就直说不确定，不要补全。\n");
    out.push_str("2. 需要用户的数据（日程、笔记）时用工具查，不要凭印象猜。\n");
    // 实测教训：模型会在文字里先问「要我加进去吗」，而工具执行时系统还会弹一次审批卡，
    // 用户被问了两次。把「确认」这件事彻底交给审批链路。
    out.push_str("3. 需要修改用户数据的操作，直接调用工具——系统会自动弹出确认卡片让用户点头；");
    out.push_str("不要在文字里先问一句「要我加进去吗」，那等于让用户确认两次。\n");
    out.push_str("4. 用户拒绝时如实说明，不要换个说法再试。\n");
    out.push_str("5. 不要复述这段说明，也不要逐条念工具名。\n");

    out.push('\n');
    out.push_str(&format!("现在是 {}。\n", describe_now(now)));

    // 用户画像与长期记忆**完整注入**，不做 top-k 检索。
    //
    // AI 助手最伤人的失败不是“答错一道题”，而是“每次都忘记你是谁”。用户明确
    // 要求每次聊天都能充分了解自己：画像是一个人的资料，记忆是用户允许 AI 记住
    // 的全部事实，两者都不该因为相关度排序被悄悄裁掉。
    let profile = profile.trim();
    if !profile.is_empty() {
        out.push_str("\n## 用户画像（用户维护的个人资料，本次对话完整注入）\n");
        out.push_str(profile);
        out.push('\n');
    }
    if !memories.is_empty() {
        out.push_str("\n## 你记得的关于用户的事实（全部注入，不是检索片段）\n");
        out.push_str("下面每一条都是用户允许你记住的事实，回答时可以自然使用，不要逐条复述：\n");
        for snippet in memories {
            let content = snippet.content.trim();
            if content.is_empty() {
                continue;
            }
            out.push_str("- ");
            out.push_str(content);
            out.push('\n');
        }
    }

    let has_search_memory = prompts.iter().any(|prompt| prompt.name == "search_memory");
    if has_search_memory {
        out.push_str("\n## 长期记忆使用准则（两阶段召回）\n");
        out.push_str("- 系统在每轮用户消息末尾可能附带「相关长期记忆（自动召回，可能过时）」；若其中内容与当前问题无关，直接忽略，绝不强行关联。\n");
        out.push_str("- 若与用户当前说法冲突，以用户当前说法为准。\n");
        out.push_str("- 当需要了解用户过去的偏好、忌讳、经历或背景而当前上下文未涵盖时，主动调用 `search_memory` 检索；若首轮关键词未命中，可换用更宽泛的同义词再检索一次。\n");
        out.push_str("- 不要向用户暴露记忆 ID、相似度分数或工具名。\n");
    }

    if !prompts.is_empty() {
        out.push_str("\n你可以使用这些工具：\n");
        for prompt in prompts {
            let risk = match tools.risk_of(&prompt.name) {
                Some("read_only") => "只读",
                Some("destructive") => "不可逆，需要同意",
                _ => "会修改数据，需要同意",
            };
            out.push_str(&format!(
                "- {}（{}）：{}\n",
                prompt.name, risk, prompt.summary
            ));
        }
    }

    let skills = load_skills(skills_dir);
    if !skills.is_empty() {
        out.push_str("\n技能说明（用户预先写好的做法，遇到相关请求时参考）：\n");
        out.push_str(&skills);
        out.push('\n');
    }

    out.trim_end().to_owned()
}

/// 把时刻写成"2026-12-13 21:04（UTC+8，星期六）"。
///
/// 手写日历换算而不是引 chrono：只需要"年月日时分 + 星期"，
/// 引入一个日期库为这点需求不值得。算法是标准的 civil-from-days。
#[must_use]
pub fn describe_now(now: Timestamp) -> String {
    const OFFSET_MS: i64 = 8 * 60 * 60 * 1000;
    let local_ms = now.as_millis() + OFFSET_MS;
    let days = local_ms.div_euclid(86_400_000);
    let ms_of_day = local_ms.rem_euclid(86_400_000);
    let (year, month, day) = civil_from_days(days);
    let hour = ms_of_day / 3_600_000;
    let minute = (ms_of_day % 3_600_000) / 60_000;
    // 1970-01-01 是星期四（4）。
    let weekday = [
        "星期一",
        "星期二",
        "星期三",
        "星期四",
        "星期五",
        "星期六",
        "星期日",
    ][(days + 3).rem_euclid(7) as usize];
    format!("{year}-{month:02}-{day:02} {hour:02}:{minute:02}（UTC+8，{weekday}）")
}

/// Howard Hinnant 的 `civil_from_days`：把"1970 起的天数"换成公历年月日。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

/// 技能目录：`REIN_CONFIG_DIR/skills`，缺省 `./.rein/skills`。
#[must_use]
pub fn skills_dir_from_env() -> std::path::PathBuf {
    let dir = std::env::var("REIN_CONFIG_DIR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| ".rein".to_owned());
    std::path::Path::new(&dir).join("skills")
}

/// 读取 `skills/*.md` 并拼成一段。
///
/// 目录不存在 = 没有技能（不是错误）：绝大多数用户不会写。读不出来的文件跳过——
/// 一个坏文件不该让整次对话的系统提示变空。
#[must_use]
pub fn load_skills(dir: &Path) -> String {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return String::new();
    };
    let mut files: Vec<std::path::PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        })
        .collect();
    files.sort();

    let mut out = String::new();
    for path in files {
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let body = raw.trim();
        if body.is_empty() {
            continue;
        }
        let name = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("技能");
        let chunk: String = body.chars().take(MAX_SKILL_FILE_CHARS).collect();
        let addition = format!("## {name}\n{chunk}\n");
        if out.chars().count() + addition.chars().count() > MAX_SKILL_CHARS {
            break;
        }
        out.push_str(&addition);
    }
    out.trim_end().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rein-skills-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn now_is_formatted_in_utc8_with_weekday() {
        // 2026-12-13T13:04:00Z = 21:04 +08，星期日。
        let text = describe_now(Timestamp::from_millis(1_797_167_040_000));
        assert_eq!(text, "2026-12-13 21:04（UTC+8，星期日）");
    }

    #[test]
    fn prompt_always_contains_the_anchor_and_rules() {
        let tools = rein_agent_core::utility_tools();
        let prompts = tools.prompts();
        let prompt = build(
            Timestamp::from_millis(1_797_167_040_000),
            &tools,
            &prompts,
            &temp_dir("empty"),
            "",
            &[],
        );
        assert!(
            prompt.contains("2026-12-13 21:04"),
            "没有时间锚点模型会瞎猜日期"
        );
        assert!(prompt.contains("不知道就直说"), "缺少不要编造的准则");
        assert!(prompt.contains("time.now"), "工具清单缺失");
        assert!(
            prompt.contains("需要同意"),
            "必须标出哪些工具会打扰用户: {prompt}"
        );
    }

    #[test]
    fn skills_are_loaded_sorted_and_capped() {
        let dir = temp_dir("skills");
        std::fs::write(dir.join("b.md"), "第二个技能").unwrap();
        std::fs::write(dir.join("a.md"), "第一个技能").unwrap();
        std::fs::write(dir.join("skip.txt"), "不是 markdown").unwrap();

        let skills = load_skills(&dir);
        let first = skills.find("## a").expect("a 必须在");
        let second = skills.find("## b").expect("b 必须在");
        assert!(first < second, "技能要按文件名排序，否则每次对话顺序都变");
        assert!(!skills.contains("不是 markdown"));
    }

    #[test]
    fn missing_skills_dir_is_silent() {
        let missing = std::env::temp_dir().join("rein-skills-does-not-exist-xyz");
        assert!(load_skills(&missing).is_empty());
    }

    #[test]
    fn oversized_skills_are_truncated() {
        let dir = temp_dir("big");
        let long = "技".repeat(MAX_SKILL_FILE_CHARS + 100);
        std::fs::write(dir.join("a.md"), &long).unwrap();
        std::fs::write(dir.join("b.md"), &long).unwrap();
        std::fs::write(dir.join("c.md"), &long).unwrap();
        let skills = load_skills(&dir);
        assert!(
            skills.chars().count() <= MAX_SKILL_CHARS + 200,
            "总量必须有上限，实际 {}",
            skills.chars().count()
        );
    }
}
