//! 事件信封与事件种类（规范 4.2 / 4.7）。
//!
//! 事件是同步的唯一权威载体：`seq` 由服务端按 stream 分配，持久化后经 outbox 扇出。
//! `kind` 使用 `domain.action` 形式的小写点分命名；客户端遇到未知 `kind` 时
//! 可安全忽略则忽略，无法忽略时必须报协议升级，不能当作成功。

use std::fmt;

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::default_v;
use crate::error::ProtocolError;

/// 日程条目被创建或更新（含取消）。
pub const AGENDA_ITEM_UPSERTED: &str = "agenda.item_upserted";
/// 日程条目被删除（硬删除；取消属于 upsert）。
pub const AGENDA_ITEM_DELETED: &str = "agenda.item_deleted";
/// 会话/日志类流新增一条消息。
pub const MESSAGE_CREATED: &str = "message.created";
/// 一条消息的最终事实（含结构化 `parts`）。
///
/// 与 `message.created` 的分工：`created` 只保证"有这条消息"（正文 + seq），
/// `committed` 才携带 `parts`、`state` 与 `run_id`。分两步是为了让消息能进事件
/// 日志（它必须先有 seq），而结构化内容可以在生成结束时一次性补齐。
pub const MESSAGE_COMMITTED: &str = "message.committed";
/// AI Run 开始。
pub const RUN_STARTED: &str = "run.started";
/// AI Run 的流式增量，可按 `run_id` 合并。
/// 一步开始（模型要求调用某个工具）。
///
/// 与 `run.delta` 同属 `run:` 流、同属"生成过程"：可合并、可丢。
/// 与 `step.completed` 成对出现，界面据此显示"正在查日程…"。
pub const STEP_STARTED: &str = "step.started";

/// 一步结束（成功或失败）。
///
/// 失败也在这一步里收尾，不另开事件：界面要的是"这一步有结果了"，
/// 而不是两套生命周期。
pub const STEP_COMPLETED: &str = "step.completed";

pub const RUN_DELTA: &str = "run.delta";
/// AI Run 的阶段性快照，用于替换已合并的 delta。
pub const RUN_SNAPSHOT: &str = "run.snapshot";
/// AI Run 正常完成（终态不可逆）。
pub const RUN_COMPLETED: &str = "run.completed";
/// AI Run 被中断（终态不可逆）。
pub const RUN_INTERRUPTED: &str = "run.interrupted";
/// 番茄钟状态文档变化。
pub const TIMER_CHANGED: &str = "timer.changed";

/// v2 已知事件种类。新增种类需要同时更新 `docs/protocol` 与这里。
const KNOWN_KINDS: [&str; 12] = [
    AGENDA_ITEM_UPSERTED,
    AGENDA_ITEM_DELETED,
    MESSAGE_CREATED,
    MESSAGE_COMMITTED,
    RUN_STARTED,
    STEP_STARTED,
    STEP_COMPLETED,
    RUN_DELTA,
    RUN_SNAPSHOT,
    RUN_COMPLETED,
    RUN_INTERRUPTED,
    TIMER_CHANGED,
];

/// 受校验的事件种类。
///
/// 只约束形状（非空、长度、字符集），不约束语义：新插件可以发布自己的 `kind`，
/// 老客户端通过 [`EventKind::is_known`] 判断是否理解。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(transparent)]
pub struct EventKind(String);

impl EventKind {
    /// 最大长度（字符数）。过长的种类名会破坏日志与索引。
    pub const MAX_LEN: usize = 96;

    /// 校验并构造。允许字符：`a-z`、`0-9`、`.`、`_`、`-`。
    ///
    /// # Errors
    ///
    /// 空串、超过 [`EventKind::MAX_LEN`] 或含非法字符时返回
    /// [`ProtocolError::MalformedPayload`]。
    pub fn parse(raw: &str) -> Result<Self, ProtocolError> {
        let valid = !raw.is_empty()
            && raw.chars().count() <= Self::MAX_LEN
            && raw.chars().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-')
            });
        if valid {
            Ok(Self(raw.to_owned()))
        } else {
            Err(ProtocolError::MalformedPayload(format!(
                "非法事件种类: {raw:?}"
            )))
        }
    }

    /// 原始字符串。
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 是否为 v2 已知种类。未知种类不代表错误，只是本端不理解其 `payload`。
    #[must_use]
    pub fn is_known(&self) -> bool {
        KNOWN_KINDS.contains(&self.0.as_str())
    }
}

impl fmt::Display for EventKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for EventKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        Self::parse(&raw).map_err(serde::de::Error::custom)
    }
}

/// 事件信封。
///
/// 同一 `stream_id` 内 `seq` 严格递增且唯一；`channel` 通常等于 `stream_id`，
/// 保留独立字段是为了让“投递频道”与“序号流”在将来可以分离。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EventEnvelope {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::account")]
    pub account_id: AccountId,
    #[serde(with = "crate::serde_ids::stream")]
    pub channel: StreamId,
    #[serde(with = "crate::serde_ids::stream")]
    pub stream_id: StreamId,
    /// 服务端分配的序号，从 1 开始；客户端不得生成或改写。
    pub seq: u64,
    pub kind: EventKind,
    /// 产生事件的写操作；非写路径（如 Worker 生成）可能为空。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::serde_ids::op_option"
    )]
    pub op_id: Option<OpId>,
    /// 事件来源设备；服务端生成的事件可为空。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::serde_ids::device_option"
    )]
    pub actor_device_id: Option<DeviceId>,
    /// 造成当前事件的命令或上游事件。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub causation_id: Option<String>,
    /// 串联日志、AI Run 或设备任务的关联标识。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    pub server_ts: Timestamp,
    /// 由 `kind` 对应 JSON Schema 校验的事件体。
    pub payload: Value,
}

impl EventEnvelope {
    /// 构造事件，`channel` 默认与 `stream_id` 相同。
    #[must_use]
    pub fn new(
        account_id: AccountId,
        stream_id: StreamId,
        seq: u64,
        kind: EventKind,
        server_ts: Timestamp,
        payload: Value,
    ) -> Self {
        Self {
            v: crate::PROTOCOL_VERSION,
            account_id,
            channel: stream_id.clone(),
            stream_id,
            seq,
            kind,
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            correlation_id: None,
            server_ts,
            payload,
        }
    }

    /// 结构校验。目前要求 `seq > 0`（0 表示“尚未分配”，不得出现在线上事件里）。
    ///
    /// # Errors
    ///
    /// `seq == 0` 时返回 [`ProtocolError::MalformedPayload`]。
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if self.seq == 0 {
            return Err(ProtocolError::MalformedPayload(
                "事件 seq 必须大于 0".to_owned(),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_accepts_documented_kinds() {
        for kind in KNOWN_KINDS {
            let parsed = EventKind::parse(kind).unwrap();
            assert!(parsed.is_known(), "{kind} 应被识别");
            assert_eq!(parsed.as_str(), kind);
            assert_eq!(parsed.to_string(), kind);
        }
    }

    #[test]
    fn parse_rejects_invalid_shape() {
        assert!(EventKind::parse("").is_err());
        assert!(EventKind::parse("Run.Delta").is_err());
        assert!(EventKind::parse("run delta").is_err());
        assert!(EventKind::parse("run/delta").is_err());
        assert!(EventKind::parse(&"a".repeat(EventKind::MAX_LEN + 1)).is_err());
        assert!(EventKind::parse(&"a".repeat(EventKind::MAX_LEN)).is_ok());
    }

    #[test]
    fn unknown_kind_is_not_known() {
        let kind = EventKind::parse("plugin.custom_thing").unwrap();
        assert!(!kind.is_known());
        assert_eq!(
            serde_json::to_string(&kind).unwrap(),
            "\"plugin.custom_thing\""
        );
    }

    #[test]
    fn envelope_new_sets_channel_and_version() {
        let stream = StreamId::conversation(rein_domain::ids::ConversationId::new());
        let envelope = EventEnvelope::new(
            AccountId::new(),
            stream.clone(),
            1,
            EventKind::parse(MESSAGE_CREATED).unwrap(),
            Timestamp::from_millis(1_796_340_000_000),
            serde_json::json!({"text": "hi"}),
        );
        assert_eq!(envelope.v, crate::PROTOCOL_VERSION);
        assert_eq!(envelope.channel, stream);
        assert!(envelope.validate().is_ok());

        let mut zero = envelope;
        zero.seq = 0;
        assert!(matches!(
            zero.validate(),
            Err(ProtocolError::MalformedPayload(_))
        ));
    }
}
