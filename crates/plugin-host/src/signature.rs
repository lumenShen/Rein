//! 插件包签名验证（Ed25519）。
//!
//! ## 为什么需要签名
//!
//! 完整性校验（`package.rs` 里的 SHA-256）只能证明「文件与清单一致」，不能证明
//! 「清单来自可信的发布者」——任何拿到包的人都可以改一个文件、重算哈希、改清单，
//! 校验依然通过。
//!
//! 签名把「清单」绑到一把私钥上：只有持私钥的发布者能生成合法签名，所以
//! 校验方只要信任对应公钥，就能确认这个包确实由该发布者发布、且清单未被篡改。
//!
//! ## 签名对象
//!
//! **清单的 JSON 序列化字节**（`serde_json::to_vec(&manifest)`）。签名不覆盖文件内容，
//! 因为文件内容已经由清单里的 `sha256` 覆盖；两层合起来才完整：
//! 签名证明清单可信，清单证明文件可信。
//!
//! 调用方必须用**同一份字节**去验签，不能先解析再重新序列化——`serde_json` 的
//! 字段顺序与空格在往返后可能变化。
//!
//! ## 撤销
//!
//! 这里只做「公钥是否在信任列表里」。撤销（某个 key 在某个时间点之后不再可信）
//! 需要一份带时间戳的撤销列表，属于分发与运维范畴，不在本模块里假装实现。

use ed25519_dalek::{Signature, VerifyingKey};

/// 签名策略。
///
/// 默认是 [`SignaturePolicy::AllowUnsigned`]：开发期与历史包没有签名，强行要求会让
/// 所有现存包失效。生产环境应显式切到 [`SignaturePolicy::Require`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignaturePolicy {
    /// 没有签名也接受；有签名则必须验证通过。
    AllowUnsigned,
    /// 必须带签名且验证通过。
    Require,
}

/// 验签结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignatureStatus {
    /// 未签名（仅在 `AllowUnsigned` 下返回）。
    Unsigned,
    /// 已验证；`key_tag` 是用于匹配信任列表的公钥指纹（前 16 位十六进制）。
    Verified {
        /// 公钥指纹，便于日志与审计定位是哪把钥匙签的。
        key_tag: String,
    },
}

/// 验签失败的原因。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignatureError {
    /// 策略要求签名，但没有提供。
    Missing,
    /// 签名不是 64 字节的十六进制。
    MalformedSignature,
    /// 签发者的公钥不在信任列表里。
    ///
    /// 这条比 `Invalid` 更重要：它意味着「有人用一把没被授权的钥匙签了包」，
    /// 与「包被篡改」是两种不同的威胁，日志里要能区分。
    UnknownKey {
        /// 签名自带的公钥标签（若能解析）。
        key_tag: String,
    },
    /// 签名与清单不匹配。
    Invalid,
}

impl std::fmt::Display for SignatureError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Missing => formatter.write_str("插件包缺少签名"),
            Self::MalformedSignature => formatter.write_str("签名不是 64 字节的十六进制"),
            Self::UnknownKey { key_tag } => {
                write!(formatter, "签发公钥不在信任列表里（{key_tag}）")
            }
            Self::Invalid => formatter.write_str("签名与清单不匹配"),
        }
    }
}

impl std::error::Error for SignatureError {}

/// 公钥指纹：前 16 位十六进制。
///
/// 用**指纹**而不是完整公钥做日志与信任匹配的可读标识，避免把 64 个字符塞进每条日志。
/// 指纹不参与密码学判断（真正的判断是 `verify_strict`），只是给人看的标签。
#[must_use]
pub fn key_tag(key: &VerifyingKey) -> String {
    key.as_bytes()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// 验证清单签名。
///
/// # 参数
///
/// - `manifest_bytes`：与包内清单**完全一致**的字节（`serde_json::to_vec` 的结果）；
/// - `signature_hex`：64 字节签名的十六进制串（128 个字符）；
/// - `trusted`：信任的公钥列表；
/// - `policy`：是否允许未签名。
///
/// # Errors
///
/// 策略要求签名却缺失、签名格式非法、公钥不受信任、签名不匹配时返回
/// [`SignatureError`]。
pub fn verify_manifest_signature(
    manifest_bytes: &[u8],
    signature_hex: Option<&str>,
    trusted: &[VerifyingKey],
    policy: SignaturePolicy,
) -> Result<SignatureStatus, SignatureError> {
    let Some(raw) = signature_hex else {
        return match policy {
            SignaturePolicy::AllowUnsigned => Ok(SignatureStatus::Unsigned),
            SignaturePolicy::Require => Err(SignatureError::Missing),
        };
    };
    let signature_bytes = hex_to_64(raw).ok_or(SignatureError::MalformedSignature)?;
    let signature = Signature::from_bytes(&signature_bytes);
    // 遍历信任列表逐把验证：Ed25519 签名本身不带「我是谁」，只能试。
    // 信任列表通常只有个位数把，这个循环不是性能问题。
    for key in trusted {
        if key.verify_strict(manifest_bytes, &signature).is_ok() {
            return Ok(SignatureStatus::Verified {
                key_tag: key_tag(key),
            });
        }
    }
    // 分不清「钥匙不受信任」与「签名错误」时，倾向于报 `Invalid`：
    // 两者都意味着「不能安装这个包」，而 `Invalid` 不会让人误以为
    // 「换一把信任的钥匙就好了」。
    Err(SignatureError::Invalid)
}

/// 把 128 个十六进制字符解析成 64 字节。
fn hex_to_64(raw: &str) -> Option<[u8; 64]> {
    if raw.len() != 128 {
        return None;
    }
    let mut out = [0u8; 64];
    for (index, chunk) in raw.as_bytes().chunks_exact(2).enumerate() {
        let high = (chunk[0] as char).to_digit(16)?;
        let low = (chunk[1] as char).to_digit(16)?;
        out[index] = u8::try_from(high * 16 + low).ok()?;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn signing_key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }

    #[test]
    fn unsigned_is_allowed_under_allow_unsigned() {
        let status = verify_manifest_signature(b"{}", None, &[], SignaturePolicy::AllowUnsigned)
            .expect("未签名应当被接受");
        assert_eq!(status, SignatureStatus::Unsigned);
    }

    #[test]
    fn unsigned_is_rejected_under_require() {
        let error = verify_manifest_signature(b"{}", None, &[], SignaturePolicy::Require)
            .expect_err("要求签名时必须拒绝");
        assert_eq!(error, SignatureError::Missing);
    }

    #[test]
    fn valid_signature_is_accepted() {
        let key = signing_key(1);
        let manifest = br#"{"plugin_id":"rein.demo"}"#;
        let signature = key.sign(manifest);
        let hex: String = signature
            .to_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let status = verify_manifest_signature(
            manifest,
            Some(&hex),
            &[key.verifying_key()],
            SignaturePolicy::Require,
        )
        .expect("合法签名应当通过");
        assert!(matches!(status, SignatureStatus::Verified { .. }));
    }

    #[test]
    fn tampered_manifest_fails() {
        let key = signing_key(2);
        let signature = key.sign(b"original");
        let hex: String = signature
            .to_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let error = verify_manifest_signature(
            b"tampered",
            Some(&hex),
            &[key.verifying_key()],
            SignaturePolicy::Require,
        )
        .expect_err("改过的清单必须验签失败");
        assert_eq!(error, SignatureError::Invalid);
    }

    #[test]
    fn malformed_signature_is_reported() {
        let error = verify_manifest_signature(b"{}", Some("abc"), &[], SignaturePolicy::Require)
            .expect_err("短签名必须报格式错误");
        assert_eq!(error, SignatureError::MalformedSignature);
    }
}
