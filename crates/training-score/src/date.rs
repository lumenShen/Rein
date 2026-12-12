//! 日期工具：与 v2 的 `utils/date.addDays` / `trainingAdvice.daysBetween` 等价。
//!
//! 只处理 `YYYY-MM-DD`（v2 的工作簿日期列）。全部按 **UTC 日历天** 计算，
//! 因此不受本地时区与夏令时影响（v2 的 `Date.UTC(...)` 也是同一口径）。
//! 非法输入不 panic：`add_days` 原样返回输入，`days_between` 返回 0 —— 与 v2
//! `if (!ay || !by) return 0` 的兜底一致。

/// 把 `YYYY-MM-DD` 往后推 `delta` 天（负数 = 往前）。
///
/// 例：`add_days("2024-02-29", 1) == "2024-03-01"`。
#[must_use]
pub fn add_days(date: &str, delta: i64) -> String {
    let Some((y, m, d)) = parse_date(date) else {
        return date.to_string();
    };
    let days = days_from_civil(y, m, d) + delta;
    let (ny, nm, nd) = civil_from_days(days);
    format!("{ny:04}-{nm:02}-{nd:02}")
}

/// 两个 `YYYY-MM-DD` 之间的日历天数：`b - a`。
///
/// 例：`days_between("2026-12-04", "2026-12-11") == 7`。
#[must_use]
pub fn days_between(a: &str, b: &str) -> i64 {
    match (parse_date(a), parse_date(b)) {
        (Some((ay, am, ad)), Some((by, bm, bd))) => {
            days_from_civil(by, bm, bd) - days_from_civil(ay, am, ad)
        }
        _ => 0,
    }
}

fn parse_date(date: &str) -> Option<(i64, u32, u32)> {
    let mut parts = date.split('-');
    let y = parts.next()?.parse::<i64>().ok()?;
    let m = parts.next()?.parse::<u32>().ok()?;
    let d = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    if y == 0 || m == 0 || m > 12 || d == 0 || d > 31 {
        return None;
    }
    Some((y, m, d))
}

/// Howard Hinnant 的 `days_from_civil`：公历日期 → 1970-01-01 起的天数。
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400; // [0, 399]
    let mp = if m > 2 { m - 3 } else { m + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146_097 + doe - 719_468
}

/// `days_from_civil` 的逆运算。
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    (if m <= 2 { y + 1 } else { y }, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::{add_days, days_between};

    #[test]
    fn crosses_leap_day() {
        assert_eq!(add_days("2024-02-28", 1), "2024-02-29");
        assert_eq!(add_days("2024-02-29", 1), "2024-03-01");
        assert_eq!(add_days("2023-02-28", 1), "2023-03-01");
    }

    #[test]
    fn crosses_month_and_year() {
        assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
        assert_eq!(add_days("2026-01-05", -6), "2025-12-30");
        assert_eq!(add_days("2026-12-11", -27), "2026-11-14");
    }

    #[test]
    fn days_between_counts_calendar_days() {
        assert_eq!(days_between("2026-12-04", "2026-12-11"), 7);
        assert_eq!(days_between("2026-12-11", "2026-12-04"), -7);
        assert_eq!(days_between("2024-02-28", "2024-03-01"), 2);
        assert_eq!(days_between("bad", "2026-12-11"), 0);
    }

    #[test]
    fn invalid_input_is_passthrough() {
        assert_eq!(add_days("not-a-date", 3), "not-a-date");
        assert_eq!(add_days("2026-13-01", 1), "2026-13-01");
    }
}
