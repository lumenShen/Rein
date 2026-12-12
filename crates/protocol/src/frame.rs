//! 统一协议帧（规范 4.2）。
//!
//! 每个帧对应一个独立 struct，[`ClientFrame`] / [`ServerFrame`] 用
//! `#[serde(tag = "type", rename_all = "snake_case")]` 的 newtype 变体承载，
//! 线上形状就是“`type` 字段 + 该 struct 的字段”，不会多一层嵌套。
//!
//! 所有帧的 `v` 都是协议主版本，缺省按 [`crate::PROTOCOL_VERSION`] 处理。

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ack::Ack;
use crate::channel::{ChannelKind, Subscription};
use crate::default_v;
use crate::error::ServerError;
use crate::event::EventEnvelope;

/// 客户端帧。
///
/// 客户端只能发这些帧；服务端收到未知 `type` 必须回 [`ServerError`]（协议错误），
/// 不能静默忽略，否则客户端会把“没生效”当成成功。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientFrame {
    Hello(Hello),
    Subscribe(Subscribe),
    Unsubscribe(Unsubscribe),
    Command(Command),
    Ping(Ping),
    Resume(Resume),
}

/// 连接握手。`requested_account_id` 只是防串号的断言，授权以认证会话为准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::device")]
    pub device_id: DeviceId,
    /// 客户端应用版本，用于灰度与最低版本判断（不是协议版本）。
    pub client_version: String,
    /// 客户端实现的协议主版本。
    pub protocol_version: u16,
    /// 客户端期望的账号；与服务端会话不一致时返回 `ACCOUNT_MISMATCH`。
    #[serde(with = "crate::serde_ids::account")]
    pub requested_account_id: AccountId,
    /// 客户端已知的能力版本，服务端据此决定是否补发 `capabilities_changed`。
    pub known_capability_version: u64,
}

/// 批量订阅。服务端对每个 channel 独立鉴权，一个被拒不影响其它频道。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subscribe {
    #[serde(default = "default_v")]
    pub v: u16,
    /// 用于把 `subscription_ready` / 错误与本次请求关联。
    pub request_id: String,
    pub subscriptions: Vec<Subscription>,
}

/// 退订。幂等：退订未订阅的频道不是错误。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unsubscribe {
    #[serde(default = "default_v")]
    pub v: u16,
    pub request_id: String,
    #[serde(with = "crate::serde_ids::stream_vec")]
    pub channels: Vec<StreamId>,
}

/// 写命令。服务端按 `actor_device_id + op_id` 去重，`expected_revision` 用于检测旧状态写入。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Command {
    #[serde(default = "default_v")]
    pub v: u16,
    /// 客户端为写操作生成的幂等标识；重试必须复用同一个值。
    #[serde(with = "crate::serde_ids::op")]
    pub op_id: OpId,
    #[serde(with = "crate::serde_ids::stream")]
    pub stream_id: StreamId,
    /// 命令种类，例如 `timer.start`、`agenda.item.upsert`。
    pub kind: String,
    /// 客户端操作时看到的文档 revision；不匹配时返回 `REVISION_CONFLICT`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_revision: Option<u64>,
    /// 串联日志、AI Run 或设备任务的关联标识。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    /// 由 `kind` 对应 JSON Schema 校验的命令体。
    pub payload: Value,
}

/// 心跳。`client_send_ts` 用于估算时钟偏移，不是权威时间。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ping {
    #[serde(default = "default_v")]
    pub v: u16,
    pub client_send_ts: Timestamp,
}

/// 重连后恢复订阅。服务端只补发 cursor 之后的事件，增量已淘汰则要求重新快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resume {
    #[serde(default = "default_v")]
    pub v: u16,
    pub cursors: Vec<StreamCursor>,
}

/// 单个流的恢复位置：`cursor` 是客户端已应用的最后一个 `seq`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StreamCursor {
    #[serde(with = "crate::serde_ids::stream")]
    pub stream_id: StreamId,
    pub cursor: u64,
}

/// 服务端帧。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerFrame {
    Welcome(Welcome),
    Ack(Ack),
    Event(EventEnvelope),
    Snapshot(Snapshot),
    SubscriptionReady(SubscriptionReady),
    ResyncRequired(ResyncRequired),
    CapabilitiesChanged(CapabilitiesChanged),
    Error(ServerError),
    Pong(Pong),
}

/// 握手成功。`heartbeat_interval_ms` 是服务端要求的心跳周期。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Welcome {
    #[serde(default = "default_v")]
    pub v: u16,
    pub session_id: String,
    #[serde(with = "crate::serde_ids::account")]
    pub account_id: AccountId,
    #[serde(with = "crate::serde_ids::device")]
    pub device_id: DeviceId,
    pub server_ts: Timestamp,
    pub capability_version: u64,
    pub protocol_version: u16,
    pub heartbeat_interval_ms: u64,
}

/// 频道快照。`revision` 只对文档类频道有意义；`cursor` 是快照覆盖到的高水位。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::stream")]
    pub channel: StreamId,
    pub kind: ChannelKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    /// 快照覆盖到的最后一个 `seq`；之后的事件按 `cursor + 1` 补发。
    pub cursor: u64,
    pub payload: Value,
}

/// 单个频道的订阅结果。`state` 为 [`ReadyState::ResyncRequired`] 时客户端丢弃本地状态。
///
/// **契约**：`state == Ready` 时，客户端才可以把本地 cursor 置为 `cursor`；
/// `state == ResyncRequired` 时，`cursor` 只是服务端当前高水位，**不得采纳**——
/// 客户端必须先取快照或从流头重新订阅，否则会在没有数据的情况下把位置推到高水位，
/// 之后的实时事件会应用到一个空投影上且再也检测不到缺口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubscriptionReady {
    #[serde(default = "default_v")]
    pub v: u16,
    pub request_id: String,
    #[serde(with = "crate::serde_ids::stream")]
    pub channel: StreamId,
    pub state: ReadyState,
    /// 该频道当前可用的位置；客户端应以它为准重置本地 cursor。
    pub cursor: u64,
}

/// 订阅就绪状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadyState {
    /// cursor 已最新，或快照/增量已补发完成，可以进入实时模式。
    Ready,
    /// 本地状态不可信（游标淘汰、快照过期、版本不符），客户端必须重新同步。
    ResyncRequired,
}

/// 服务端主动要求客户端重建某个频道的状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResyncRequired {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::stream")]
    pub channel: StreamId,
    pub reason: ResyncReason,
    pub server_ts: Timestamp,
}

/// 需要重新同步的原因。客户端据此决定“先拉快照”还是“先升级再拉快照”。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResyncReason {
    /// 增量已被保留窗口淘汰（规范 4.5）。
    CursorExpired,
    /// 本地状态不可继续使用（例如本地数据库损坏或快照过期）。
    LocalStateUnusable,
    /// 客户端协议/能力版本与服务端不兼容。
    VersionMismatch,
}

/// 能力与授权变更。撤销必须尽快生效，客户端不得继续使用已撤销的能力。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilitiesChanged {
    #[serde(default = "default_v")]
    pub v: u16,
    #[serde(with = "crate::serde_ids::account")]
    pub account_id: AccountId,
    #[serde(with = "crate::serde_ids::device")]
    pub device_id: DeviceId,
    pub capability_version: u64,
    pub entitlements: Vec<String>,
    pub revoked_capabilities: Vec<String>,
    pub server_ts: Timestamp,
}

/// 心跳回应。客户端用 `server_ts - (client_send_ts + receive_ts) / 2` 估算偏移。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pong {
    #[serde(default = "default_v")]
    pub v: u16,
    pub client_send_ts: Timestamp,
    pub server_ts: Timestamp,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ping_frame() -> ClientFrame {
        ClientFrame::Ping(Ping {
            v: 1,
            client_send_ts: Timestamp::from_millis(1_796_340_000_000),
        })
    }

    #[test]
    fn client_frame_tag_is_flat() {
        let json = serde_json::to_value(ping_frame()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "ping", "v": 1, "client_send_ts": 1_796_340_000_000_i64})
        );
        assert_eq!(
            serde_json::from_value::<ClientFrame>(json).unwrap(),
            ping_frame()
        );
    }

    #[test]
    fn version_defaults_to_current_when_omitted() {
        let frame: ClientFrame =
            serde_json::from_value(serde_json::json!({"type": "ping", "client_send_ts": 7}))
                .unwrap();
        let ClientFrame::Ping(ping) = &frame else {
            unreachable!()
        };
        assert_eq!(ping.v, crate::PROTOCOL_VERSION);
    }

    #[test]
    fn server_frame_tags_are_snake_case() {
        let server_ts = Timestamp::from_millis(1_796_340_000_000);
        let frames = [
            (
                ServerFrame::Pong(Pong {
                    v: 1,
                    client_send_ts: server_ts,
                    server_ts,
                }),
                "pong",
            ),
            (
                ServerFrame::ResyncRequired(ResyncRequired {
                    v: 1,
                    channel: StreamId::timer(),
                    reason: ResyncReason::CursorExpired,
                    server_ts,
                }),
                "resync_required",
            ),
            (
                ServerFrame::SubscriptionReady(SubscriptionReady {
                    v: 1,
                    request_id: "sub_1".to_owned(),
                    channel: StreamId::timer(),
                    state: ReadyState::Ready,
                    cursor: 9,
                }),
                "subscription_ready",
            ),
        ];
        for (frame, tag) in frames {
            let json = serde_json::to_value(&frame).unwrap();
            assert_eq!(json["type"], tag);
            assert_eq!(serde_json::from_value::<ServerFrame>(json).unwrap(), frame);
        }
    }

    #[test]
    fn resync_reasons_and_states_are_snake_case() {
        assert_eq!(
            serde_json::to_string(&ResyncReason::VersionMismatch).unwrap(),
            "\"version_mismatch\""
        );
        assert_eq!(
            serde_json::to_string(&ReadyState::ResyncRequired).unwrap(),
            "\"resync_required\""
        );
    }
}
