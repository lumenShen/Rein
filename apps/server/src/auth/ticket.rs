//! 认证的子模块：ticket

#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::*;

/// 解出 `SessionTicket`。
///
/// 这里的解析**不是**可信来源：字段都来自客户端。真正可信与否由
/// [`TicketIssuer::verify`] 的签名校验决定，解析失败只是“连票据形状都不对”。
pub(crate) fn decode_ticket(ticket_json_hex: &str) -> Result<SessionTicket, AuthError> {
    let bytes = decode_hex(ticket_json_hex.trim())
        .map_err(|reason| AuthError::MalformedTicket(reason.to_owned()))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| AuthError::MalformedTicket("票据内容不是合法 UTF-8 文本".to_owned()))?;
    serde_json::from_str::<SessionTicket>(&text).map_err(|error| {
        AuthError::MalformedTicket(format!("不是合法的 SessionTicket JSON: {error}"))
    })
}

/// 十六进制解码，接受大小写。
///
/// 自己实现而不是引入依赖：只需要“偶数长度 + `[0-9a-fA-F]`”，
/// 多一个第三方 crate 不划算（也与仓库“不新增第三方依赖”的约定一致）。
pub(crate) fn decode_hex(raw: &str) -> Result<Vec<u8>, &'static str> {
    let digits = raw.as_bytes();
    if digits.len() % 2 != 0 {
        return Err("十六进制字符串长度必须为偶数");
    }
    let mut out = Vec::with_capacity(digits.len() / 2);
    for pair in digits.chunks_exact(2) {
        let high = hex_digit(pair[0]).ok_or("包含非十六进制字符")?;
        let low = hex_digit(pair[1]).ok_or("包含非十六进制字符")?;
        out.push((high << 4) | low);
    }
    Ok(out)
}

/// 单个十六进制字符的数值。
pub(crate) const fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
