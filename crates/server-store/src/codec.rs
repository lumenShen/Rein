//! 行 ↔ 领域类型的编解码。
//!
//! 两条硬规则：
//!
//! 1. **坏行必须失败，不许跳过**。补发路径一旦静默跳过一条解不开的事件，客户端就会在
//!    服务端已宣称的高水位下面永久缺一条：之后每条事件都被判成序号空洞，该流在**所有**
//!    设备上卡死，而且现场已经被删除（服务端说“我这儿没有这条”）。宁可让一次补发失败、
//!    在日志里暴露为可排查的 `Corrupt`，也不能让残缺历史冒充完整历史。
//! 2. **账号、流、`seq` 都要重新校验**。`seq` 从 1 开始（0 表示“尚未分配”，不得出现在
//!    权威事件里），负值或 0 只能是写坏的数据；ID 文本按领域类型重新 `parse`，
//!    不让任何畸形字符串穿过存储层进入业务逻辑。

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::ports::StoredOp;
use serde_json::Value;

use crate::error::StoreError;

/// `(account, stream, seq)` 的稳定文本身份，写进 `events.event_id` 与 `outbox.event_id`。
///
/// 用 `/` 分隔：`StreamId` 允许 `: _ - .` 但**不允许** `/`，账号是 `acc_<uuid>`，
/// 因此拼接无歧义、可复现、可当日志检索键。
pub(crate) fn event_identity(account_id: AccountId, stream_id: &StreamId, seq: u64) -> String {
    format!("{account_id}/{stream_id}/{seq}")
}

/// 服务端序号：必须 > 0。
pub(crate) fn seq_from_i64(raw: i64, field: &str) -> Result<u64, StoreError> {
    if raw <= 0 {
        return Err(StoreError::Corrupt(format!(
            "{field} 必须 > 0（服务端序号从 1 开始），实际 {raw}"
        )));
    }
    u64::try_from(raw)
        .map_err(|_| StoreError::Corrupt(format!("{field} 超出 u64 范围，实际 {raw}")))
}

/// revision：与 `seq` 同构，从 1 开始；0 表示“未建立”，用“没有记录”表达。
pub(crate) fn revision_from_i64(raw: i64) -> Result<u64, StoreError> {
    if raw <= 0 {
        return Err(StoreError::Corrupt(format!(
            "revisions.revision 必须 > 0，实际 {raw}"
        )));
    }
    u64::try_from(raw)
        .map_err(|_| StoreError::Corrupt(format!("revisions.revision 超出 u64 范围，实际 {raw}")))
}

/// 解析账号文本；失败即数据不一致。
pub(crate) fn parse_account(raw: &str, field: &str) -> Result<AccountId, StoreError> {
    AccountId::parse(raw)
        .map_err(|error| StoreError::Corrupt(format!("{field} 无法解析为账号: {error}")))
}

/// 解析流文本；失败即数据不一致。
pub(crate) fn parse_stream(raw: &str, field: &str) -> Result<StreamId, StoreError> {
    StreamId::parse(raw)
        .map_err(|error| StoreError::Corrupt(format!("{field} 无法解析为流: {error}")))
}

/// `events` 表一行（只做类型读取，语义校验在 [`EventRow::decode`]）。
pub(crate) struct EventRow {
    account_id: String,
    stream_id: String,
    seq: i64,
    event_id: String,
    kind: String,
    actor_device: String,
    server_ts: i64,
    correlation_id: Option<String>,
    payload: String,
    v: i64,
    channel: String,
    op_id: Option<String>,
    causation_id: Option<String>,
}

impl EventRow {
    /// 列顺序必须与 [`crate::schema`] 的 `EVENT_COLUMNS` 完全一致。
    pub(crate) fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            stream_id: row.get(1)?,
            seq: row.get(2)?,
            event_id: row.get(3)?,
            kind: row.get(4)?,
            actor_device: row.get(5)?,
            server_ts: row.get(6)?,
            correlation_id: row.get(7)?,
            payload: row.get(8)?,
            v: row.get(9)?,
            channel: row.get(10)?,
            op_id: row.get(11)?,
            causation_id: row.get(12)?,
        })
    }

    pub(crate) fn decode(self) -> Result<EventEnvelope, StoreError> {
        let account_id = parse_account(&self.account_id, "events.account_id")?;
        let stream_id = parse_stream(&self.stream_id, "events.stream_id")?;
        let channel = parse_stream(&self.channel, "events.channel")?;
        let seq = seq_from_i64(self.seq, "events.seq")?;
        // `event_id` 由 (account, stream, seq) 派生（见本模块顶部的 `event_identity`）。
        // 对不上说明这一行被外部改写过、或派生规则变过：读出去会让日志与审计和真实事件
        // 身份错位，因此按坏行处理，而不是“带病返回”。
        let expected_id = event_identity(account_id, &stream_id, seq);
        if self.event_id != expected_id {
            return Err(StoreError::Corrupt(format!(
                "events.event_id 与 (account, stream, seq) 不一致: 期望 {expected_id}，实际 {}",
                self.event_id
            )));
        }
        let kind = EventKind::parse(&self.kind).map_err(|error| {
            StoreError::Corrupt(format!("events.kind 不是合法事件种类: {error}"))
        })?;
        let v = u16::try_from(self.v)
            .map_err(|_| StoreError::Corrupt(format!("events.v 超出 u16 范围，实际 {}", self.v)))?;
        // 空串表示“服务端生成的事件没有来源设备”（内存实现用 `Option<DeviceId>` 表达同一语义）。
        let actor_device_id = if self.actor_device.is_empty() {
            None
        } else {
            Some(DeviceId::parse(&self.actor_device).map_err(|error| {
                StoreError::Corrupt(format!("events.actor_device 无法解析为设备: {error}"))
            })?)
        };
        let op_id = match self.op_id {
            Some(raw) => Some(OpId::parse(&raw).map_err(|error| {
                StoreError::Corrupt(format!("events.op_id 无法解析为操作: {error}"))
            })?),
            None => None,
        };
        let payload: Value = serde_json::from_str(&self.payload).map_err(|error| {
            StoreError::Corrupt(format!("events.payload 不是合法 JSON: {error}"))
        })?;

        Ok(EventEnvelope {
            v,
            account_id,
            channel,
            stream_id,
            seq,
            kind,
            op_id,
            actor_device_id,
            causation_id: self.causation_id,
            correlation_id: self.correlation_id,
            server_ts: Timestamp::from_millis(self.server_ts),
            payload,
        })
    }
}

/// `idempotency` 表一行。
pub(crate) struct StoredOpRow {
    account_id: String,
    device_id: String,
    op_id: String,
    request_hash: String,
    stream_id: String,
    seq: i64,
    server_ts: i64,
    revision: Option<i64>,
    kind: String,
    command_payload: String,
    event_json: String,
}

impl StoredOpRow {
    /// 列顺序必须与 [`crate::schema::SELECT_STORED_OP`] 一致。
    pub(crate) fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            device_id: row.get(1)?,
            op_id: row.get(2)?,
            request_hash: row.get(3)?,
            stream_id: row.get(4)?,
            seq: row.get(5)?,
            server_ts: row.get(6)?,
            revision: row.get(7)?,
            kind: row.get(8)?,
            command_payload: row.get(9)?,
            event_json: row.get(10)?,
        })
    }

    pub(crate) fn decode(self) -> Result<StoredOp, StoreError> {
        let account_id = parse_account(&self.account_id, "idempotency.account_id")?;
        let device_id = DeviceId::parse(&self.device_id).map_err(|error| {
            StoreError::Corrupt(format!("idempotency.device_id 无法解析为设备: {error}"))
        })?;
        let op_id = OpId::parse(&self.op_id).map_err(|error| {
            StoreError::Corrupt(format!("idempotency.op_id 无法解析为操作: {error}"))
        })?;
        let stream_id = parse_stream(&self.stream_id, "idempotency.stream_id")?;
        let seq = seq_from_i64(self.seq, "idempotency.seq")?;
        let revision = match self.revision {
            Some(raw) => Some(revision_from_i64(raw)?),
            None => None,
        };
        // 首次权威事件按 JSON 原样保存：重复提交必须读回**首次**事件，
        // 而不是按当前流状态重新计算（规范 4.4）。解不开就是数据坏了。
        let event: EventEnvelope = serde_json::from_str(&self.event_json).map_err(|error| {
            StoreError::Corrupt(format!(
                "idempotency.event_json 无法解析为事件信封: {error}"
            ))
        })?;
        let payload: Value = serde_json::from_str(&self.command_payload).map_err(|error| {
            StoreError::Corrupt(format!(
                "idempotency.command_payload 不是合法 JSON: {error}"
            ))
        })?;

        Ok(StoredOp {
            account_id,
            device_id,
            op_id,
            request_hash: self.request_hash,
            stream_id,
            seq,
            server_ts: Timestamp::from_millis(self.server_ts),
            event,
            revision,
            kind: self.kind,
            payload,
        })
    }
}
