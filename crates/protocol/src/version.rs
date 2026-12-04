//! 协议版本兼容规则（规范 4.2）。
//!
//! 主版本不兼容即拒绝连接，由客户端提示升级；服务端不得“尽力解析”一个未知主版本，
//! 否则会把新帧语义误当成老语义执行。

use crate::error::ProtocolError;
use crate::{MIN_SUPPORTED_VERSION, PROTOCOL_VERSION};

/// 校验帧头声明的协议主版本是否落在支持区间 `[MIN_SUPPORTED_VERSION, PROTOCOL_VERSION]`。
///
/// # Errors
///
/// 版本过低或高于当前实现时返回 [`ProtocolError::UnsupportedVersion`]；
/// 经 [`crate::ServerError::from`] 转换为 `PROTOCOL_UPGRADE_REQUIRED`。
pub fn ensure_supported(v: u16) -> Result<(), ProtocolError> {
    if (MIN_SUPPORTED_VERSION..=PROTOCOL_VERSION).contains(&v) {
        Ok(())
    } else {
        Err(ProtocolError::UnsupportedVersion {
            got: v,
            supported: PROTOCOL_VERSION,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_supported_range() {
        assert!(ensure_supported(MIN_SUPPORTED_VERSION).is_ok());
        assert!(ensure_supported(PROTOCOL_VERSION).is_ok());
    }

    #[test]
    fn rejects_unknown_versions() {
        assert_eq!(
            ensure_supported(0),
            Err(ProtocolError::UnsupportedVersion {
                got: 0,
                supported: PROTOCOL_VERSION,
            })
        );
        assert!(ensure_supported(99).is_err());
    }
}
