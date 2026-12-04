//! 写命令回执（规范 4.4）。
//!
//! ACK 只表示“服务端已决定并提交”，不表示所有订阅者都已收到事件；
//! 事件由 outbox 扇出，订阅者通过 `seq` 补齐。`Duplicate` 说明同一
//! `actor_device_id + op_id` 已被处理过，载荷应与首次处理一致（客户端重发场景）。

use rein_domain::ids::{OpId, StreamId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

use crate::default_v;
use crate::error::ServerError;
use crate::event::EventEnvelope;

/// 命令处理结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AckStatus {
    /// 首次处理并已提交。
    Accepted,
    /// 幂等命中：该 `op_id` 已处理过，未重复写入。
    Duplicate,
    /// 被拒绝；具体原因见 [`Ack::error`]。
    Rejected,
}

impl AckStatus {
    /// 线上表示。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Duplicate => "duplicate",
            Self::Rejected => "rejected",
        }
    }
}

impl std::fmt::Display for AckStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 单条命令的权威回执。
///
/// 服务端可以为一次命令立即回 ACK；`event` 是服务端为该命令生成（或命中）的权威事件，
/// 便于发送者不必等扇出就能落库。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Ack {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::op")]
    pub op_id: OpId,
    pub status: AckStatus,
    pub server_ts: Timestamp,
    /// 命令写入的流；被拒绝时为 `None`。
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "crate::serde_ids::stream_option"
    )]
    pub stream_id: Option<StreamId>,
    /// 该命令产生事件的序号；被拒绝时为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// 写入后的文档 revision；只对文档类流有意义。
    /// `Duplicate` 时返回首次写入后的值，客户端据此判断本地是否已追上。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    /// 权威事件；`Duplicate` 时为首次处理产生的那个事件，客户端可据此恢复本地状态。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<EventEnvelope>,
    /// `Rejected` 时的安全错误描述。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ServerError>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorCode;

    #[test]
    fn ack_status_wire_names() {
        assert_eq!(
            serde_json::to_string(&AckStatus::Accepted).unwrap(),
            "\"accepted\""
        );
        assert_eq!(AckStatus::Duplicate.to_string(), "duplicate");
        assert_eq!(
            serde_json::from_str::<AckStatus>("\"rejected\"").unwrap(),
            AckStatus::Rejected
        );
    }

    #[test]
    fn rejected_ack_omits_success_only_fields() {
        let ack = Ack {
            v: 1,
            op_id: OpId::new(),
            status: AckStatus::Rejected,
            server_ts: Timestamp::from_millis(1_796_340_000_000),
            stream_id: None,
            seq: None,
            revision: None,
            event: None,
            error: Some(ServerError::new(
                ErrorCode::RevisionConflict,
                "revision 已过期",
            )),
        };
        let json = serde_json::to_value(&ack).unwrap();
        assert!(json.get("stream_id").is_none());
        assert_eq!(json["status"], "rejected");
        assert_eq!(json["error"]["code"], "REVISION_CONFLICT");
        assert_eq!(serde_json::from_value::<Ack>(json).unwrap(), ack);
    }
}
