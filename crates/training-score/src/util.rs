//! 与 JavaScript 数字口径对齐的小工具。
//!
//! v2 里满屏 `Math.round(v * 10) / 10`；这些值都是非负数，因此 Rust 的
//! `f64::round`（.5 远离 0）与 JS 的 `Math.round`（.5 朝 +∞）结果一致。
//! 保留这个包装是为了让「这是 JS 口径」在调用处一眼可见。

/// `Math.round(v)`：.5 朝 +∞（`floor(v + 0.5)`），对负值也与 JS 一致。
pub(crate) fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

/// `Math.round(v * 10) / 10`。
pub(crate) fn round1(v: f64) -> f64 {
    js_round(v * 10.0) / 10.0
}

/// JS `String(v)` / `${v}` 对被截到一位小数的数字的写法：整数不带 `.0`。
pub(crate) fn fmt_num(v: f64) -> String {
    if v == 0.0 {
        "0".to_string()
    } else if v.fract() == 0.0 {
        format!("{v:.0}")
    } else {
        format!("{v}")
    }
}

/// v2 `fmt()`：整数原样，其余保留一位小数（`toFixed(1)`）。
pub(crate) fn fmt_advice(v: f64) -> String {
    if v.fract() == 0.0 {
        fmt_num(v)
    } else {
        fmt_fixed(v, 1)
    }
}

/// `Number.prototype.toFixed(digits)`（digits = 1 / 2，非负值）。
///
/// Rust 的 `{:.1}` 在 .5 上是「银行家舍入」，JS 的 `toFixed` 是「取最接近的十进制数，
/// 平局取更大的那个」。权重 / 状态因子会落在这种边界上（67.25 → JS "67.3"），
/// 所以这里显式做十进制缩放。
pub(crate) fn fmt_fixed(v: f64, digits: u32) -> String {
    if !v.is_finite() {
        return format!("{v}");
    }
    let scale = 10_i64.pow(digits);
    let scaled = v * scale as f64;
    let rounded = (scaled + 0.5).floor();
    let n = rounded as i64;
    let sign = if n < 0 { "-" } else { "" };
    let magnitude = n.abs();
    let integer = magnitude / scale;
    let fraction = magnitude % scale;
    match digits {
        1 => format!("{sign}{integer}.{fraction:01}"),
        2 => format!("{sign}{integer}.{fraction:02}"),
        _ => format!("{sign}{integer}.{fraction}"),
    }
}

/// `Math.round(v)` 后转 `u32`（分值 0..100；非有限 / 负数兜底 0）。
pub(crate) fn to_u32_round(v: f64) -> u32 {
    if !v.is_finite() || v <= 0.0 {
        return 0;
    }
    let rounded = js_round(v);
    if rounded >= f64::from(u32::MAX) {
        return u32::MAX;
    }
    rounded as u32
}

#[cfg(test)]
mod tests {
    use super::{fmt_advice, fmt_fixed, fmt_num, round1};

    #[test]
    fn round1_matches_js() {
        assert_eq!(round1(86.666_666_666_666_67), 86.7);
        assert_eq!(round1(72.5), 72.5);
        assert_eq!(round1(2.25), 2.3);
        // JS Math.round(-6.25) = -6（朝 +∞），不是 Rust f64::round 的 -6.3。
        assert_eq!(round1(-6.25), -6.2);
    }

    #[test]
    fn number_formatting_matches_js() {
        assert_eq!(fmt_num(60.0), "60");
        assert_eq!(fmt_num(67.5), "67.5");
        assert_eq!(fmt_num(0.0), "0");
        assert_eq!(fmt_advice(65.0), "65");
        assert_eq!(fmt_advice(67.25), "67.3");
        assert_eq!(fmt_fixed(0.989_4, 2), "0.99");
        assert_eq!(fmt_fixed(1.060_8, 2), "1.06");
    }
}
