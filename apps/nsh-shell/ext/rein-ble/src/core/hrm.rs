//! GATT 心率测量（Heart Rate Measurement，`0x2A37`）的字节解析。
//!
//! 这是整条链路上唯一必须逐位对齐规范的地方：设备不会因为客户端解析错了而
//! 报错，只会给出一条看起来正常但数值错误的曲线。因此这里对每一种 flag
//! 组合与每一种截断都有自己的测试。
//!
//! 规范要点（Bluetooth GATT Specification Supplement，Heart Rate Measurement）：
//!
//! ```text
//! byte 0   flags
//!          bit0 心率是 uint16（否则 uint8）
//!          bit1 支持接触检测
//!          bit2 检测到接触（仅在 bit1 为 1 时有意义）
//!          bit3 带能量消耗（uint16，千焦）
//!          bit4 带 RR 间期（uint16，1/1024 秒，可多个）
//! byte 1+ 心率（1 或 2 字节，小端）
//! 之后    能量消耗（可选，2 字节）
//! 之后    RR 间期（可选，2 字节 × N）
//! ```
//!
//! 本模块只解码，不做「心率是否可信」的判断：`bpm = 0`、接触丢失都是真实
//! 设备会发的值，过滤属于统计层的职责（[`crate::core::stats`]）。

/// Heart Rate Service（`0x180D`）。
pub const HEART_RATE_SERVICE_UUID: u128 = 0x0000_180d_0000_1000_8000_0080_5f9b_34fb;

/// Heart Rate Measurement（`0x2A37`）。
pub const HEART_RATE_MEASUREMENT_UUID: u128 = 0x0000_2a37_0000_1000_8000_0080_5f9b_34fb;

/// Body Sensor Location（`0x2A38`）。
pub const BODY_SENSOR_LOCATION_UUID: u128 = 0x0000_2a38_0000_1000_8000_0080_5f9b_34fb;

/// Battery Level（`0x2A19`）。
pub const BATTERY_LEVEL_UUID: u128 = 0x0000_2a19_0000_1000_8000_0080_5f9b_34fb;

/// 一次心率测量。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Measurement {
    /// 次/分。设备可能发 0（没接触皮肤），由统计层过滤。
    pub bpm: u16,
    /// 接触状态；设备不支持这一项时为 `None`。
    pub contact: Option<bool>,
    /// 能量消耗（千焦），设备不报时为 `None`。
    pub energy_expended: Option<u16>,
    /// 最近一个 RR 间期（毫秒），设备不报时为 `None`。
    pub rr_ms: Option<u16>,
}

/// 解析错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseError {
    /// 数据不足。
    TooShort {
        /// 实际长度。
        len: usize,
        /// 至少需要的长度。
        need: usize,
    },
    /// RR 段长度不是 2 的倍数。
    OddRrPayload {
        /// RR 段的字节数。
        len: usize,
    },
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooShort { len, need } => {
                write!(f, "心率测量帧只有 {len} 字节，至少需要 {need}")
            }
            Self::OddRrPayload { len } => {
                write!(f, "RR 间期段 {len} 字节，不是 2 的倍数")
            }
        }
    }
}

impl std::error::Error for ParseError {}

/// 解析一帧 Heart Rate Measurement。
///
/// # Errors
///
/// 帧比 flags 声明的短、或 RR 段不是整数字时返回 [`ParseError`]；越界读数
/// **不**在这里拒绝（设备真的会发 0）。
pub fn parse_measurement(data: &[u8]) -> Result<Measurement, ParseError> {
    let len = data.len();
    if len < 2 {
        return Err(ParseError::TooShort { len, need: 2 });
    }
    let flags = data[0];
    let mut offset = 1;
    let bpm = if flags & 0x01 != 0 {
        if len < offset + 2 {
            return Err(ParseError::TooShort {
                len,
                need: offset + 2,
            });
        }
        let value = u16::from_le_bytes([data[offset], data[offset + 1]]);
        offset += 2;
        value
    } else {
        let value = u16::from(data[offset]);
        offset += 1;
        value
    };
    let contact = if flags & 0x02 != 0 {
        Some(flags & 0x04 != 0)
    } else {
        None
    };
    let energy_expended = if flags & 0x08 != 0 {
        if len < offset + 2 {
            return Err(ParseError::TooShort {
                len,
                need: offset + 2,
            });
        }
        let value = u16::from_le_bytes([data[offset], data[offset + 1]]);
        offset += 2;
        Some(value)
    } else {
        None
    };
    let rr_ms = if flags & 0x10 != 0 {
        let rest = len - offset;
        if rest == 0 {
            return Err(ParseError::TooShort {
                len,
                need: offset + 2,
            });
        }
        if !rest.is_multiple_of(2) {
            return Err(ParseError::OddRrPayload { len: rest });
        }
        // 协议允许一次带多个 RR 值；界面只显示瞬时心率，保留最后一个即可。
        let last = offset + rest - 2;
        let raw = u16::from_le_bytes([data[last], data[last + 1]]);
        Some(rr_to_ms(raw))
    } else {
        None
    };
    Ok(Measurement {
        bpm,
        contact,
        energy_expended,
        rr_ms,
    })
}

/// RR 间期是 1/1024 秒，四舍五入到毫秒。
#[must_use]
pub fn rr_to_ms(raw: u16) -> u16 {
    let ms = (u32::from(raw) * 1_000 + 512) / 1_024;
    u16::try_from(ms).unwrap_or(u16::MAX)
}

/// Body Sensor Location 的枚举值 → 中文含义（`None` 表示未定义取值）。
#[must_use]
pub fn sensor_location_label(value: u8) -> Option<&'static str> {
    match value {
        0 => Some("其它"),
        1 => Some("胸部"),
        2 => Some("手腕"),
        3 => Some("手指"),
        4 => Some("手部"),
        5 => Some("耳部"),
        6 => Some("足部"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_eight_bit_rate() {
        let m = parse_measurement(&[0x00, 72]).expect("合法帧");
        assert_eq!(m.bpm, 72);
        assert_eq!(m.contact, None);
        assert_eq!(m.energy_expended, None);
        assert_eq!(m.rr_ms, None);
    }

    #[test]
    fn parses_sixteen_bit_rate() {
        let m = parse_measurement(&[0x01, 0x2c, 0x01]).expect("合法帧");
        assert_eq!(m.bpm, 300);
    }

    #[test]
    fn contact_is_only_reported_when_supported() {
        // bit1 + bit2：支持且检测到。
        assert_eq!(
            parse_measurement(&[0x06, 72]).expect("合法帧").contact,
            Some(true)
        );
        // bit1 只有：支持但没检测到。
        assert_eq!(
            parse_measurement(&[0x02, 72]).expect("合法帧").contact,
            Some(false)
        );
        // 只有 bit2：没有「支持」标记时这一位没有意义。
        assert_eq!(
            parse_measurement(&[0x04, 72]).expect("合法帧").contact,
            None
        );
    }

    #[test]
    fn parses_energy_expended() {
        let m = parse_measurement(&[0x08, 72, 0x10, 0x00]).expect("合法帧");
        assert_eq!(m.bpm, 72);
        assert_eq!(m.energy_expended, Some(16));
    }

    #[test]
    fn parses_rr_interval_and_takes_the_last() {
        // 1024 → 1000ms；2048 → 2000ms。
        let single = parse_measurement(&[0x10, 72, 0x00, 0x04]).expect("合法帧");
        assert_eq!(single.rr_ms, Some(1_000));
        let double = parse_measurement(&[0x10, 72, 0x00, 0x04, 0x00, 0x08]).expect("合法帧");
        assert_eq!(double.rr_ms, Some(2_000));
        assert_eq!(rr_to_ms(1_536), 1_500);
    }

    #[test]
    fn parses_everything_together() {
        let frame = [0x1f, 0x40, 0x00, 0x20, 0x00, 0x00, 0x04];
        let m = parse_measurement(&frame).expect("合法帧");
        assert_eq!(m.bpm, 64);
        assert_eq!(m.contact, Some(true));
        assert_eq!(m.energy_expended, Some(32));
        assert_eq!(m.rr_ms, Some(1_000));
    }

    #[test]
    fn rejects_truncated_frames() {
        assert_eq!(
            parse_measurement(&[]),
            Err(ParseError::TooShort { len: 0, need: 2 })
        );
        assert_eq!(
            parse_measurement(&[0x00]),
            Err(ParseError::TooShort { len: 1, need: 2 })
        );
        assert_eq!(
            parse_measurement(&[0x01, 0x40]),
            Err(ParseError::TooShort { len: 2, need: 3 })
        );
        assert_eq!(
            parse_measurement(&[0x08, 72]),
            Err(ParseError::TooShort { len: 2, need: 4 })
        );
        assert_eq!(
            parse_measurement(&[0x10, 72]),
            Err(ParseError::TooShort { len: 2, need: 4 })
        );
        assert_eq!(
            parse_measurement(&[0x10, 72, 0x00]),
            Err(ParseError::OddRrPayload { len: 1 })
        );
    }

    #[test]
    fn uuids_match_the_standard() {
        assert_eq!((HEART_RATE_SERVICE_UUID >> 96) & 0xffff, 0x180d);
        assert_eq!((HEART_RATE_MEASUREMENT_UUID >> 96) & 0xffff, 0x2a37);
        assert_eq!(sensor_location_label(1), Some("胸部"));
        assert_eq!(sensor_location_label(9), None);
    }
}
