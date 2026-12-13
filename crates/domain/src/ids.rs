//! 可排序唯一标识。
//!
//! 规则（见规范 2.4）：跨端实体 ID 使用 UUIDv7，数据库自增 ID 不得外泄为实体 ID。
//! 每种 ID 有独立前缀，便于日志检索与误用检测：
//!
//! ```text
//! acc_<uuid>   device: dev_<uuid>   entity: ent_<uuid>
//! op_<uuid>    conv_<uuid>          run_<uuid>    msg_<uuid>
//! ```

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::DomainError;

macro_rules! uuid_id {
    ($(#[$meta:meta])* $name:ident, $prefix:literal, $kind:literal) => {
        $(#[$meta])*
        #[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(Uuid);

        impl $name {
            pub const PREFIX: &'static str = $prefix;

            #[must_use]
            pub fn new() -> Self {
                Self(Uuid::now_v7())
            }

            #[must_use]
            pub const fn from_uuid(uuid: Uuid) -> Self {
                Self(uuid)
            }

            #[must_use]
            pub const fn as_uuid(&self) -> Uuid {
                self.0
            }

            pub fn parse(raw: &str) -> Result<Self, DomainError> {
                let rest = raw
                    .strip_prefix($prefix)
                    .ok_or_else(|| DomainError::InvalidId {
                        kind: $kind,
                        value: truncate(raw),
                    })?;
                Uuid::parse_str(rest)
                    .map(Self)
                    .map_err(|_| DomainError::InvalidId {
                        kind: $kind,
                        value: truncate(raw),
                    })
            }
        }

        impl Default for $name {
            fn default() -> Self {
                Self::new()
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}{}", $prefix, self.0)
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}{}", $prefix, self.0)
            }
        }

        impl FromStr for $name {
            type Err = DomainError;

            fn from_str(s: &str) -> Result<Self, Self::Err> {
                Self::parse(s)
            }
        }
    };
}

fn truncate(raw: &str) -> String {
    const LIMIT: usize = 48;
    if raw.chars().count() <= LIMIT {
        raw.to_owned()
    } else {
        let head: String = raw.chars().take(LIMIT).collect();
        format!("{head}…")
    }
}

uuid_id!(
    /// 账号。一个账号一个权威命名空间，本地数据按账号隔离目录。
    AccountId,
    "acc_",
    "account"
);
uuid_id!(
    /// 设备。连接只绑定一个账号 + 一个设备。
    DeviceId,
    "dev_",
    "device"
);
uuid_id!(
    /// 跨端业务实体（日程投影、插件实体映射等）。
    EntityId,
    "ent_",
    "entity"
);
uuid_id!(
    /// 客户端为一次写操作生成的幂等标识。
    OpId,
    "op_",
    "operation"
);
uuid_id!(
    /// AI 会话。
    ConversationId,
    "conv_",
    "conversation"
);
uuid_id!(
    /// AI Run。
    RunId,
    "run_",
    "run"
);
uuid_id!(
    /// 会话消息。
    MessageId,
    "msg_",
    "message"
);
uuid_id!(
    /// 一次跑步的轨迹（只存点，不存摘要）。
    RunTrackId,
    "trk_",
    "run track"
);
uuid_id!(
    /// 一次心率记录（训练期间从心率带读到的样本序列）。
    ///
    /// 与训练用的 `EntityId` 分开：心率记录有自己的生命周期（先本地记录、
    /// 训练结束后才关联到日程条目），共用一个前缀会让「这是什么东西」只能靠查表。
    HeartRateSessionId,
    "hrs_",
    "heart rate session"
);

/// 同步流标识，例如 `agenda:acc_...`、`conv:conv_...`、`run:run_...`、`timer:main`。
///
/// 插件自有流使用简单名（例如 `fitness`），因此冒号不是必需的；带冒号时前缀为频道。
/// 序号按 stream 独立递增，客户端按 stream 保存 cursor。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct StreamId(String);

impl StreamId {
    pub const MAX_LEN: usize = 128;

    pub fn parse(raw: impl Into<String>) -> Result<Self, DomainError> {
        let raw = raw.into();
        let valid = !raw.is_empty()
            && raw.len() <= Self::MAX_LEN
            && raw
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-' | '.'));
        if valid {
            Ok(Self(raw))
        } else {
            Err(DomainError::InvalidId {
                kind: "stream",
                value: truncate(&raw),
            })
        }
    }

    #[must_use]
    pub fn timer() -> Self {
        Self("timer:main".to_owned())
    }

    #[must_use]
    pub fn agenda(account: AccountId) -> Self {
        Self(format!("agenda:{account}"))
    }

    #[must_use]
    pub fn conversation(id: ConversationId) -> Self {
        Self(format!("conv:{id}"))
    }

    #[must_use]
    pub fn run(id: RunId) -> Self {
        Self(format!("run:{id}"))
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// 流所属频道前缀，用于服务端按资源类型鉴权。
    ///
    /// 简单名（插件自有流）没有频道前缀，返回自身。
    #[must_use]
    pub fn channel_kind(&self) -> &str {
        self.0
            .split_once(':')
            .map_or(self.0.as_str(), |(kind, _)| kind)
    }
}

impl fmt::Display for StreamId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for StreamId {
    type Err = DomainError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

/// 插件标识，形如 `rein.fitness`（反向域名）。
///
/// 规则：
/// - 至少两段，用 `.` 分隔；
/// - 每段长度 1..=32 字节，只允许小写字母、数字与 `-`；
/// - 每段首尾必须是字母或数字（不能以 `-` 开头/结尾），因此 `.`、`..`、`a..b`
///   与 `-a.b` 都不合法；
/// - 总长不超过 64 字节。
///
/// 校验在解析时完成，构造成功后即可安全用作键或路径片段。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PluginId(String);

impl PluginId {
    /// 插件 ID 总长度上限（字节）。
    pub const MAX_LEN: usize = 64;
    /// 单个路径段的长度上限（字节）。
    pub const MAX_SEGMENT_LEN: usize = 32;

    pub fn parse(raw: impl Into<String>) -> Result<Self, DomainError> {
        let raw = raw.into();
        if is_valid_plugin_id(&raw) {
            Ok(Self(raw))
        } else {
            Err(DomainError::InvalidId {
                kind: "plugin",
                value: truncate(&raw),
            })
        }
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// 严格校验插件 ID：至少两段、每段非空且首尾为字母/数字。
fn is_valid_plugin_id(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > PluginId::MAX_LEN {
        return false;
    }
    let segments: Vec<&str> = raw.split('.').collect();
    if segments.len() < 2 {
        return false;
    }
    segments.iter().all(|segment| {
        let bytes = segment.as_bytes();
        (1..=PluginId::MAX_SEGMENT_LEN).contains(&bytes.len())
            && bytes
                .iter()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
            && bytes
                .first()
                .is_some_and(|byte| byte.is_ascii_alphanumeric())
            && bytes
                .last()
                .is_some_and(|byte| byte.is_ascii_alphanumeric())
    })
}

impl fmt::Display for PluginId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for PluginId {
    type Err = DomainError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuid_ids_round_trip_with_prefix() {
        let account = AccountId::new();
        let text = account.to_string();
        assert!(text.starts_with("acc_"));
        assert_eq!(AccountId::parse(&text).unwrap(), account);
    }

    #[test]
    fn uuid_ids_reject_wrong_prefix_or_garbage() {
        let account = AccountId::new();
        let text = account.to_string();
        assert!(DeviceId::parse(&text).is_err());
        assert!(AccountId::parse("acc_not-a-uuid").is_err());
        assert!(AccountId::parse("").is_err());
    }

    #[test]
    fn uuid_v7_ids_are_time_sortable() {
        let a = EntityId::new();
        let b = EntityId::new();
        assert!(a.as_uuid().get_version_num() == 7);
        assert!(a < b);
    }

    #[test]
    fn stream_ids_accept_namespaced_or_simple_names() {
        assert!(StreamId::parse("timer:main").is_ok());
        assert_eq!(StreamId::timer().channel_kind(), "timer");

        let fitness = StreamId::parse("fitness").expect("插件简单流名合法");
        assert_eq!(fitness.as_str(), "fitness");
        assert_eq!(fitness.channel_kind(), "fitness");

        assert!(StreamId::parse("bad kind:x").is_err());
        assert!(StreamId::parse("").is_err());
        assert!(StreamId::parse("x".repeat(StreamId::MAX_LEN + 1)).is_err());
        assert_eq!(
            StreamId::conversation(ConversationId::new()).channel_kind(),
            "conv"
        );
    }

    #[test]
    fn plugin_ids_require_reverse_domain_shape() {
        for good in ["rein.fitness", "rein.ai-chat", "a.b", "a1.b2-c3"] {
            assert!(PluginId::parse(good).is_ok(), "{good} 应为合法插件 ID");
        }
        for bad in [
            "Fitness", "noprefix", "", ".", "..", "a..b", "-a.b", "a.-b", "a.b-", "a.b.", ".a.b",
            "a_b.c", "a b.c",
        ] {
            assert!(PluginId::parse(bad).is_err(), "应拒绝非法插件 ID {bad:?}");
        }
        // 段长与总长边界。
        assert!(
            PluginId::parse(format!("a.{}", "b".repeat(PluginId::MAX_SEGMENT_LEN))).is_ok(),
            "单段恰好 32 字节应允许"
        );
        assert!(
            PluginId::parse(format!("a.{}", "b".repeat(PluginId::MAX_SEGMENT_LEN + 1))).is_err(),
            "单段超过 32 字节应拒绝"
        );
        assert!(
            PluginId::parse(format!(
                "{}.{}",
                "a".repeat(PluginId::MAX_SEGMENT_LEN),
                "b".repeat(PluginId::MAX_SEGMENT_LEN)
            ))
            .is_err(),
            "总长超过 64 字节应拒绝"
        );
    }
}
