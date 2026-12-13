//! 命令白名单与最小形状校验（写路径的第一道闸门）。
//!
//! ## 为什么必须在分配 `seq` 之前拒绝
//!
//! 事件一旦进入日志就**不可撤回**：客户端的 `apply_event` 只认识本端已实现投影的
//! 事件种类（见 `crates/storage-sqlite` 的 kind 白名单），遇到不认识的事件会显式返回
//! `Unsupported` 并**保持 cursor 不动**（规范 4.2）。后果是灾难性的：
//!
//! - 该流的高水位已经推进到这条事件之后；
//! - 客户端的 cursor 永远停在它前面，之后每条事件都被判成 `seq` 空洞（Gap）；
//! - 该账号该流在**所有设备**上永久卡死，只能靠换流或人工清理数据恢复。
//!
//! 因此“未知种类必须拒绝”不是保守，而是唯一安全的选择：静默接受等于把一条永远
//! 无法消费的记录写进持久日志。拒绝发生在 `next_seq` 之前，命令既不留痕也不占号，
//! 客户端可以修正后重试。
//!
//! ## 当前校验强度（不要夸大）
//!
//! [`CommandPolicy::check`] 只做**最小形状校验**：流前缀与事件种类的允许关系，以及
//! “载荷必须是非空 JSON object”。**按 kind 的完整 JSON Schema 校验尚未实现**，
//! 载荷字段的类型、必填项与取值范围仍由各业务层在投影时兜底。任何文档或接口说明都
//! 不得宣称这里已经做了完整 schema 校验。
//!
//! 白名单是**部署能力边界**而不是授权：账号 / 设备 / 插件授权检查（规范 4.3）仍应在
//! 会话层完成，两者不可互相替代。
//!
//! ## 插件自有流（重要）
//!
//! [`CommandPolicy::strict_local`] 只认 `agenda:`、`timer:` 与 `conv:` 三种前缀。**插件自有流
//! （如 `fitness` 这类无冒号前缀的简单名）当前一律被拒**：本端没有它们的投影实现，
//! 放进来就是制造无法消费的日志。接入插件写路径时必须**显式**扩展策略（新增允许表条目）
//! 或由装配方注入自定义 [`CommandPolicy`]；**不得临时放开默认值**——默认值一旦变宽，
//! 所有部署同时失去保护。
//!
//! `conv:` + `message.created` 已放开（客户端已有该种类的 `apply_event` 投影），但放开
//! 只解决“写得进去、读得掉”。**归属校验不在本模块**：策略只认流前缀与种类的配对，
//! 不知道会话属于谁；`conv:` 的写权限由 [`crate::ports::ConversationPort`] 在
//! `submit` 里查表判定，未登记或不属于当前账号一律返回 `AccountMismatch`。

use rein_domain::ids::StreamId;
use rein_protocol::EventKind;
use rein_protocol::event;
use serde_json::Value;
use thiserror::Error;

/// 策略拒绝原因。
///
/// 全部映射到**已存在**的协议错误码（`PLUGIN_INCOMPATIBLE` / `PROTOCOL_INVALID_FRAME`），
/// 不新增错误码：老客户端只认识规范 6.2 登记过的码，新造一个只会被当成内部错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum PolicyViolation {
    /// 本端没有该事件种类的投影实现。写入日志会让客户端 cursor 永久卡死。
    #[error("事件种类不在本端可投影白名单内")]
    UnsupportedKind,
    /// 种类用在了语义不匹配的流上（例如 `agenda:` 流提交 `timer.changed`，
    /// 或单语义频道 `conv:` 上出现 `message.created` 之外的任何种类）。
    #[error("事件种类与流频道不匹配")]
    StreamKindMismatch,
    /// 载荷不是非空 JSON object：空对象既不是有效命令也不是有效事件。
    #[error("命令载荷必须是非空 JSON object")]
    InvalidPayload,
}

/// 流前缀 → 允许的事件种类表。
type Rules = &'static [(&'static str, &'static [&'static str])];

/// 本端可投影范围的允许表（`stream.channel_kind()` → 允许的事件种类）。
///
/// 与 `crates/storage-sqlite` 的客户端 `apply_event` kind 白名单保持一致：这里放行的
/// 种类必须是客户端真的能投影的种类，否则日志里就会出现“客户永远读不掉”的事件。
const STRICT_LOCAL_RULES: Rules = &[
    (
        "agenda",
        &[event::AGENDA_ITEM_UPSERTED, event::AGENDA_ITEM_DELETED],
    ),
    ("timer", &[event::TIMER_CHANGED]),
    // 会话消息：客户端的 `apply_event` 已有 `message.created` 投影，放开后不会制造
    // “读不掉的记录”。写权限另由 `ConversationPort` 的归属校验把关（见模块文档）。
    ("conv", &[event::MESSAGE_CREATED, event::MESSAGE_COMMITTED]),
];

/// 每种事件种类"属于"哪个频道。
///
/// 作用：把"用错了流"（[`PolicyViolation::StreamKindMismatch`]）与"本端没有这个投影"
/// （[`PolicyViolation::UnsupportedKind`]）区分开。前者是调用方的 bug，后者是能力缺口，
/// 日志里必须一眼能看出来。
///
/// 为什么不用"单语义频道"那种启发式：`run:*` 根本不在允许表里（Run 事件由服务端自己
/// 发布，不走命令策略），所以 `run.delta` 用在 `conv:` 上时，"这个种类属于别的频道"
/// 只能靠这张归属表判断。
const KIND_HOME_CHANNEL: &[(&str, &str)] = &[
    (event::MESSAGE_CREATED, "conv"),
    (event::MESSAGE_COMMITTED, "conv"),
    (event::AGENDA_ITEM_UPSERTED, "agenda"),
    (event::AGENDA_ITEM_DELETED, "agenda"),
    (event::TIMER_CHANGED, "timer"),
    (event::STEP_STARTED, "run"),
    (event::STEP_COMPLETED, "run"),
    (event::RUN_STARTED, "run"),
    (event::RUN_DELTA, "run"),
    (event::RUN_SNAPSHOT, "run"),
    (event::RUN_COMPLETED, "run"),
    (event::RUN_INTERRUPTED, "run"),
];

/// 命令策略：决定哪些 `(stream, kind, payload)` 组合允许进入事件日志。
///
/// 目前只有 [`CommandPolicy::strict_local`] 一种预设；需要放开更多投影时应该**逐个**
/// 把 (频道, 种类) 加进允许表，而不是提供“全部放行”的开关——那等于关掉本模块的全部价值。
#[derive(Debug, Clone, Copy)]
pub struct CommandPolicy {
    rules: Rules,
}

impl CommandPolicy {
    /// 只允许本端已实现投影的事件种类（默认策略）。
    ///
    /// - `agenda:` 前缀的流只允许 `agenda.item_upserted` / `agenda.item_deleted`；
    /// - `timer:` 前缀的流只允许 `timer.changed`（且流名必须是 `timer:main`）；
    /// - `conv:` 前缀的流只允许 `message.created`，且后缀必须是合法会话 ID；
    /// - 其它前缀或无前缀的流一律拒绝：本端没有它们的投影实现。
    ///
    /// `conv:` 的**归属**不在这里判定：策略不知道会话属于谁，`submit` 会另查
    /// [`crate::ports::ConversationPort`]。
    #[must_use]
    pub const fn strict_local() -> Self {
        Self {
            rules: STRICT_LOCAL_RULES,
        }
    }

    /// 校验一条命令的 `(流, 种类, 载荷)` 形状。
    ///
    /// 只做最小形状校验（见模块文档），不校验业务字段。
    ///
    /// # Errors
    ///
    /// - 流前缀不在允许表内，或种类本端没有投影 → [`PolicyViolation::UnsupportedKind`]；
    /// - 种类用在了语义不匹配的流上 → [`PolicyViolation::StreamKindMismatch`]；
    /// - 载荷不是非空 JSON object → [`PolicyViolation::InvalidPayload`]。
    pub fn check(
        &self,
        stream: &StreamId,
        kind: &EventKind,
        payload: &Value,
    ) -> Result<(), PolicyViolation> {
        let channel = stream.channel_kind();
        let Some(allowed) = self
            .rules
            .iter()
            .find(|(prefix, _)| *prefix == channel)
            .map(|(_, kinds)| *kinds)
        else {
            // 未知前缀：本端没有该频道的投影，任何种类都不能落库。
            return Err(PolicyViolation::UnsupportedKind);
        };
        let raw = kind.as_str();
        if !allowed.contains(&raw) {
            // 区分两种“不允许”：种类在别的频道合法（用错流）vs 本端根本没有这个投影。
            // 两者对客户端都是“不要重试这条命令”，但日志里能立刻看出是调用错误还是能力缺口。
            let known_elsewhere = KIND_HOME_CHANNEL
                .iter()
                .any(|(known, home)| *known == raw && *home != channel);
            return Err(if known_elsewhere {
                PolicyViolation::StreamKindMismatch
            } else {
                PolicyViolation::UnsupportedKind
            });
        }
        // 流级收紧：前缀匹配太宽。客户端只投影固定的 `timer:main` 与自己账号的
        // `agenda:` 流；放行 `timer:shadow` 之类“无人订阅、无人投影”的暗流，等于让
        // policy 声称消灭的那类日志从另一个入口回来（占号且永远没人读）。
        match channel {
            "timer" => {
                if stream.as_str() != "timer:main" {
                    return Err(PolicyViolation::StreamKindMismatch);
                }
            }
            "agenda" => {
                let Some(suffix) = stream.as_str().strip_prefix("agenda:") else {
                    return Err(PolicyViolation::StreamKindMismatch);
                };
                if rein_domain::ids::AccountId::parse(suffix).is_err() {
                    // 后缀不是合法账号：可能是伪造的流名，也可能是拼错的账号。
                    return Err(PolicyViolation::StreamKindMismatch);
                }
            }
            "conv" => {
                // 后缀必须是合法会话 ID：`conv:` 流的最后一个冒号之后就是整个 ID，
                // 用 `split_once` 的余下部分整体解析，避免 `conv:conv_x:extra` 这类
                // “前缀像会话、实际不是”的流名混进会话命名空间。
                let Some(suffix) = stream.as_str().strip_prefix("conv:") else {
                    return Err(PolicyViolation::StreamKindMismatch);
                };
                if rein_domain::ids::ConversationId::parse(suffix).is_err() {
                    // 非法会话 ID：伪造流名（想借会话命名空间蒙混）或拼错了 ID。
                    return Err(PolicyViolation::StreamKindMismatch);
                }
            }
            _ => {}
        }
        match payload.as_object() {
            Some(object) if !object.is_empty() => Ok(()),
            _ => Err(PolicyViolation::InvalidPayload),
        }
    }
}

impl Default for CommandPolicy {
    /// 默认即 [`CommandPolicy::strict_local`]：安全的默认值不能靠调用方记得显式设置。
    fn default() -> Self {
        Self::strict_local()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(raw: &str) -> EventKind {
        EventKind::parse(raw).expect("测试用种类必须合法")
    }

    #[test]
    fn agenda_stream_allows_only_agenda_kinds() {
        let policy = CommandPolicy::strict_local();
        let stream = StreamId::agenda(rein_domain::ids::AccountId::new());
        let payload = serde_json::json!({"title": "写周报"});

        assert_eq!(
            policy.check(&stream, &kind(event::AGENDA_ITEM_UPSERTED), &payload),
            Ok(())
        );
        assert_eq!(
            policy.check(&stream, &kind(event::AGENDA_ITEM_DELETED), &payload),
            Ok(())
        );
        assert_eq!(
            policy.check(&stream, &kind(event::TIMER_CHANGED), &payload),
            Err(PolicyViolation::StreamKindMismatch),
            "已知种类用错流属于 StreamKindMismatch"
        );
        assert_eq!(
            policy.check(&stream, &kind(event::MESSAGE_CREATED), &payload),
            Err(PolicyViolation::StreamKindMismatch),
            "message.created 只在 conv: 流上合法：用错流属于 StreamKindMismatch"
        );
    }

    #[test]
    fn conv_stream_allows_message_created_and_committed_only() {
        let policy = CommandPolicy::strict_local();
        let stream = StreamId::conversation(rein_domain::ids::ConversationId::new());
        let payload = serde_json::json!({"text": "你好"});

        // `conv:` 承载两种事件：一条消息先创建（带 seq），再提交结构化内容。
        for allowed in [event::MESSAGE_CREATED, event::MESSAGE_COMMITTED] {
            assert_eq!(
                policy.check(&stream, &kind(allowed), &payload),
                Ok(()),
                "conv: 流必须允许 {allowed}"
            );
        }

        // 属于别的频道的种类：按"发错流"归类，而不是"本端没实现"。
        for raw in [
            event::RUN_DELTA,
            event::RUN_COMPLETED,
            event::AGENDA_ITEM_UPSERTED,
            event::TIMER_CHANGED,
        ] {
            assert_eq!(
                policy.check(&stream, &kind(raw), &payload),
                Err(PolicyViolation::StreamKindMismatch),
                "conv: 流上属于别处的种类必须报 StreamKindMismatch: {raw}"
            );
        }

        // 完全未知的种类：本端没有这个投影，与"发错流"区分开。
        assert_eq!(
            policy.check(&stream, &kind("plugin.unknown"), &payload),
            Err(PolicyViolation::UnsupportedKind)
        );
    }

    #[test]
    fn conv_stream_requires_a_parseable_conversation_id() {
        let policy = CommandPolicy::strict_local();
        let payload = serde_json::json!({"text": "hi"});
        let kind = kind(event::MESSAGE_CREATED);

        for raw in [
            "conv:",
            "conv:conv_1",
            "conv:acc_00000000-0000-0000-0000-000000000000",
        ] {
            let stream = StreamId::parse(raw).expect("流名本身合法");
            assert_eq!(
                policy.check(&stream, &kind, &payload),
                Err(PolicyViolation::StreamKindMismatch),
                "非法会话后缀必须拒绝: {raw}"
            );
        }
        // 合法会话 ID（含嵌套冒号也会被解析为非法，`ConversationId::parse` 要求整段是 UUID）。
        let valid = StreamId::conversation(rein_domain::ids::ConversationId::new());
        assert_eq!(policy.check(&valid, &kind, &payload), Ok(()));
        let nested = StreamId::parse(format!("{valid}:extra")).expect("流名本身合法");
        assert_eq!(
            policy.check(&nested, &kind, &payload),
            Err(PolicyViolation::StreamKindMismatch),
            "会话后缀必须是整段 ID，不能带尾巴"
        );
    }

    #[test]
    fn timer_and_unknown_channels_are_policed() {
        let policy = CommandPolicy::strict_local();
        let timer = StreamId::timer();
        assert_eq!(
            policy.check(
                &timer,
                &kind(event::TIMER_CHANGED),
                &serde_json::json!({"state": "focus"})
            ),
            Ok(())
        );
        assert_eq!(
            policy.check(
                &timer,
                &kind(event::AGENDA_ITEM_UPSERTED),
                &serde_json::json!({"title": "x"})
            ),
            Err(PolicyViolation::StreamKindMismatch)
        );

        // 未知前缀与无前缀（插件自有流）都没有投影实现。
        for stream in [
            StreamId::parse("run:run_1").expect("合法流名"),
            StreamId::parse("fitness").expect("合法流名"),
        ] {
            assert_eq!(
                policy.check(
                    &stream,
                    &kind(event::TIMER_CHANGED),
                    &serde_json::json!({"n": 1})
                ),
                Err(PolicyViolation::UnsupportedKind),
                "流前缀不在允许表内必须拒绝"
            );
        }
        // `conv:` 已在允许表内，但 `timer.changed` 不是它能承载的种类。
        let conv = StreamId::parse("conv:conv_1").expect("合法流名");
        assert_eq!(
            policy.check(
                &conv,
                &kind(event::TIMER_CHANGED),
                &serde_json::json!({"n": 1})
            ),
            Err(PolicyViolation::StreamKindMismatch)
        );
    }

    #[test]
    fn payload_must_be_non_empty_object() {
        let policy = CommandPolicy::strict_local();
        let timer = StreamId::timer();
        let timer_kind = kind(event::TIMER_CHANGED);
        for payload in [
            serde_json::json!({}),
            serde_json::json!(null),
            serde_json::json!([]),
            serde_json::json!("focus"),
            serde_json::json!(3),
        ] {
            assert_eq!(
                policy.check(&timer, &timer_kind, &payload),
                Err(PolicyViolation::InvalidPayload),
                "非空 object 之外的载荷都必须拒绝"
            );
        }
        assert_eq!(
            policy.check(&timer, &timer_kind, &serde_json::json!({"state": "focus"})),
            Ok(())
        );
    }

    #[test]
    fn default_policy_is_strict_local() {
        let timer = StreamId::timer();
        assert_eq!(
            CommandPolicy::default().check(
                &timer,
                &kind(event::AGENDA_ITEM_UPSERTED),
                &serde_json::json!({"title": "x"})
            ),
            Err(PolicyViolation::StreamKindMismatch),
            "默认策略不能比 strict_local 更宽松"
        );
    }
}
