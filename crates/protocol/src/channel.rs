//! 频道与订阅请求。
//!
//! 一个 channel 等价于一个 [`StreamId`]：序号独立递增、cursor 独立保存。
//! 频道类别决定客户端应用器（整份文档 / 只追加日志 / 可合并的 Run），
//! 与授权无关——授权始终由服务端按账号、设备、功能与资源重新判断。

use std::fmt;

use rein_domain::ids::StreamId;
use serde::{Deserialize, Serialize};

/// 频道语义类别。
///
/// - [`ChannelKind::Doc`]：整份文档 + revision，可丢弃中间版本，只保留最新。
/// - [`ChannelKind::Log`]：只追加事件 + cursor，单流内严格按 `seq` 应用。
/// - [`ChannelKind::Run`]：AI Run 的临时流，delta 可按 `run_id` 合并，允许用快照替换。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelKind {
    Doc,
    Log,
    Run,
}

impl ChannelKind {
    /// 线上表示。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Doc => "doc",
            Self::Log => "log",
            Self::Run => "run",
        }
    }
}

impl fmt::Display for ChannelKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 订阅请求项。
///
/// `cursor` / `revision` 是客户端“已知位置”的声明，不是授权依据：
/// 服务端仍会判断该账号/设备是否有权读取该频道，并按保留窗口决定增量还是快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subscription {
    #[serde(with = "crate::serde_ids::stream")]
    pub channel: StreamId,
    pub kind: ChannelKind,
    /// 日志类频道的下一个期望序号（已应用到的位置）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<u64>,
    /// 文档类频道已知的 revision。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_kind_uses_snake_case_on_the_wire() {
        assert_eq!(serde_json::to_string(&ChannelKind::Doc).unwrap(), "\"doc\"");
        assert_eq!(serde_json::to_string(&ChannelKind::Log).unwrap(), "\"log\"");
        assert_eq!(serde_json::to_string(&ChannelKind::Run).unwrap(), "\"run\"");
        assert_eq!(ChannelKind::Run.to_string(), "run");
        assert_eq!(
            serde_json::from_str::<ChannelKind>("\"doc\"").unwrap(),
            ChannelKind::Doc
        );
    }

    #[test]
    fn subscription_omits_absent_position() {
        let subscription = Subscription {
            channel: StreamId::parse("timer:main").unwrap(),
            kind: ChannelKind::Doc,
            cursor: None,
            revision: None,
        };
        let json = serde_json::to_value(&subscription).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"channel": "timer:main", "kind": "doc"})
        );
        let parsed: Subscription =
            serde_json::from_value(serde_json::json!({"channel": "timer:main", "kind": "doc"}))
                .unwrap();
        assert_eq!(parsed, subscription);
    }
}
