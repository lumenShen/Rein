//! v2 的时间字符串 ↔ v3 的 UTC 毫秒。
//!
//! ## v2 到底存了什么
//!
//! 代码里能查到的三种写法：
//!
//! 1. `Utc::now().to_rfc3339()`（`src-tauri/src/modules/{todo,ai,pomodoro}`）：带偏移的
//!    绝对时间，例如 `2026-03-01T09:00:00.123456789+00:00`；
//! 2. `datetime('now')` 的默认值（部分表的 `created_at`）：`2026-03-01 09:00:00`，
//!    **UTC** 但字符串里没有偏移；
//! 3. `date` 列：`Local::now().date_naive()` 出来的本地日期 `2026-03-01`。
//!
//! 第 2 种最麻烦：没有偏移就无法区分“UTC 墙钟”和“本地墙钟”。[`ImportOptions`] 只给了
//! 一个 `utc_offset_minutes`，语义是“**解释本地日期时的偏移**”（见文档 §2.1：
//! `date` + `start_min` 是本地墙钟）。本模块对无偏移的字符串一律按同一约定处理（当作
//! 本地墙钟，减去偏移得到 UTC），并在报告里不做隐式猜测：v2 自己写的时间都是第 1 种，
//! 第 2 种只可能出现在历史行里，差一小时远好过丢掉整行。
//!
//! [`ImportOptions`]: crate::ImportOptions

use rein_domain::time::Timestamp;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

pub(crate) const MILLIS_PER_MINUTE: i64 = 60_000;
pub(crate) const MILLIS_PER_DAY: i64 = 86_400_000;

/// 1970-01-01 的儒略日数；`Date::to_julian_day()` 减去它就是“自纪元起的天数”。
const UNIX_EPOCH_JULIAN_DAY: i64 = 2_440_588;

/// 解析**带偏移**的绝对时间（RFC3339）。
///
/// 失败返回 `None` 而不是错误：调用方通常还有一个兜底来源（例如 `created_at`），
/// 是否值得报错由调用方决定。
pub(crate) fn parse_instant(raw: &str) -> Option<Timestamp> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    // chrono 的 `to_rfc3339()` 写 `+00:00`；手工拼的 SQL 测试数据常写 `Z`。
    // RFC3339 允许小写 `z`，`time` 的解析器只认大写，这里统一一次。
    let normalized = match text.strip_suffix('z') {
        Some(head) => format!("{head}Z"),
        None => text.to_owned(),
    };
    let parsed = OffsetDateTime::parse(&normalized, &Rfc3339).ok()?;
    let millis = parsed.unix_timestamp_nanos().div_euclid(1_000_000);
    i64::try_from(millis).ok().map(Timestamp::from_millis)
}

/// 解析 v2 的时间列：先按带偏移的 RFC3339，再按本地墙钟。
///
/// v2 自己写的是前者（`Utc::now().to_rfc3339()`）；后者只出现在 `datetime('now')` 之类的
/// 历史行里。两种都解不出来才返回 `None`，由调用方决定跳过还是报错。
pub(crate) fn parse_any(raw: &str, utc_offset_minutes: i32) -> Option<Timestamp> {
    parse_instant(raw).or_else(|| parse_local_wall_clock(raw, utc_offset_minutes))
}

/// 解析**本地墙钟**字符串并换算成 UTC。
///
/// 接受 `2026-03-01 09:00:00` / `2026-03-01T09:00:00` / `2026-03-01 09:00` /
/// `2026-03-01`（无时间部分视为当天零点）。带偏移的字符串应当走 [`parse_instant`]，
/// 这里遇到偏移会解析失败而不是悄悄忽略——猜错时区比报错更糟。
pub(crate) fn parse_local_wall_clock(raw: &str, utc_offset_minutes: i32) -> Option<Timestamp> {
    let text = raw.trim();
    let (date_part, time_part) = split_date_and_time(text)?;
    let date = parse_date(date_part)?;
    let millis_of_day = match time_part {
        Some(rest) => parse_time_of_day(rest)?,
        None => 0,
    };
    let day = i64::from(date.to_julian_day()).checked_sub(UNIX_EPOCH_JULIAN_DAY)?;
    let local_millis = day
        .checked_mul(MILLIS_PER_DAY)?
        .checked_add(millis_of_day)?;
    local_millis
        .checked_sub(offset_millis(utc_offset_minutes)?)
        .map(Timestamp::from_millis)
}

/// 解析日期部分（`2026-03-01`，也接受日期时间串取前缀）。
pub(crate) fn parse_date(raw: &str) -> Option<time::Date> {
    let text = raw.trim();
    let date_part = split_date_and_time(text)?.0;
    let mut parts = date_part.split('-');
    let year: i32 = parts.next()?.trim().parse().ok()?;
    let month: u8 = parts.next()?.trim().parse().ok()?;
    let day: u8 = parts.next()?.trim().parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let month = time::Month::try_from(month).ok()?;
    time::Date::from_calendar_date(year, month, day).ok()
}

/// 把绝对时刻换算成“该时区下的本地日期”。
///
/// `date` 为空时用 `created_at` 的日期补；v2 的 `created_at` 是 UTC，直接截字符串取日期
/// 会在晚间（UTC 与本地跨日）把条目放到前一天，因此这里先转本地再取日期。
pub(crate) fn local_date_of(instant: Timestamp, utc_offset_minutes: i32) -> Option<time::Date> {
    let offset = offset_millis(utc_offset_minutes)?;
    let local_millis = instant.as_millis().checked_add(offset)?;
    let day = local_millis.div_euclid(MILLIS_PER_DAY);
    let julian = day.checked_add(UNIX_EPOCH_JULIAN_DAY)?;
    time::Date::from_julian_day(i32::try_from(julian).ok()?).ok()
}

/// 本地日期零点对应的 UTC 时刻。
///
/// 映射规则的算术核心：`start = 本地零点 - 偏移 + start_min 分钟`。
pub(crate) fn local_midnight_utc(date: time::Date, utc_offset_minutes: i32) -> Option<Timestamp> {
    let day = i64::from(date.to_julian_day()).checked_sub(UNIX_EPOCH_JULIAN_DAY)?;
    let local_midnight = day.checked_mul(MILLIS_PER_DAY)?;
    local_midnight
        .checked_sub(offset_millis(utc_offset_minutes)?)
        .map(Timestamp::from_millis)
}

/// `utc_offset_minutes` → 毫秒。偏移本身被限制在 ±24 小时，否则参数写错就会把整库时间
/// 推到不可能的位置；这里直接判非法，让调用方去修参数。
pub(crate) fn offset_millis(utc_offset_minutes: i32) -> Option<i64> {
    let minutes = i64::from(utc_offset_minutes);
    if !(-24 * 60..=24 * 60).contains(&minutes) {
        return None;
    }
    minutes.checked_mul(MILLIS_PER_MINUTE)
}

/// 把 `YYYY-MM-DDTHH:MM:SS` / `YYYY-MM-DD HH:MM:SS` 拆成日期与时间两段。
fn split_date_and_time(text: &str) -> Option<(&str, Option<&str>)> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    match text.find(['T', ' ']) {
        Some(index) => {
            let (date, rest) = text.split_at(index);
            // 跳过单个分隔符；`T` 后面紧跟时间，容错多个空格（SQLite 不会，手写 SQL 会）。
            let rest = rest.trim_start_matches(['T', ' ']).trim();
            Some((date.trim(), if rest.is_empty() { None } else { Some(rest) }))
        }
        None => Some((text, None)),
    }
}

/// 解析 `HH:MM[:SS[.fff]]` 为当日毫秒数。
fn parse_time_of_day(text: &str) -> Option<i64> {
    let text = text.trim();
    // 带偏移的字符串不该走到这里（见 parse_local_wall_clock 的说明）。
    if text.contains(['+', 'Z', 'z']) {
        return None;
    }
    let mut parts = text.split(':');
    let hour: i64 = parts.next()?.trim().parse().ok()?;
    let minute: i64 = parts.next()?.trim().parse().ok()?;
    let seconds_text = parts.next().unwrap_or("0").trim();
    if parts.next().is_some() {
        return None;
    }
    let (whole_seconds, fraction) = seconds_text.split_once('.').unwrap_or((seconds_text, ""));
    let second: i64 = whole_seconds.trim().parse().ok()?;
    if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) || !(0..=59).contains(&second) {
        return None;
    }
    let mut millis_fraction = 0_i64;
    let mut scale = 100_i64;
    for digit in fraction.chars().take(3) {
        let value = digit.to_digit(10)?;
        millis_fraction += i64::from(value) * scale;
        scale /= 10;
    }
    Some(((hour * 60 + minute) * 60 + second) * 1000 + millis_fraction)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHANGHAI: i32 = 8 * 60;

    #[test]
    fn rfc3339_instants_are_absolute() {
        let ts = parse_instant("2026-03-01T09:00:00+00:00").unwrap();
        assert_eq!(ts.as_millis(), 1_772_355_600_000);
        // 同一时刻换一种写法（Z 与 +08:00）必须落到同一毫秒。
        assert_eq!(parse_instant("2026-03-01T09:00:00Z"), Some(ts));
        assert_eq!(parse_instant("2026-03-01T17:00:00+08:00"), Some(ts));
        assert_eq!(
            parse_instant("2026-03-01T09:00:00.123Z")
                .unwrap()
                .as_millis(),
            1_772_355_600_123
        );
    }

    #[test]
    fn local_wall_clock_is_shifted_by_the_offset() {
        let shanghai = parse_local_wall_clock("2026-03-01 09:00:00", SHANGHAI).unwrap();
        let utc = parse_local_wall_clock("2026-03-01 09:00:00", 0).unwrap();
        assert_eq!(
            utc.as_millis() - shanghai.as_millis(),
            i64::from(SHANGHAI) * 60_000
        );
        assert_eq!(shanghai, parse_instant("2026-03-01T01:00:00Z").unwrap());
        // 只有日期 → 当天本地零点。
        assert_eq!(
            parse_local_wall_clock("2026-03-01", SHANGHAI).unwrap(),
            parse_instant("2026-02-28T16:00:00Z").unwrap()
        );
        // 带偏移的字符串不能被当成墙钟静默解析。
        assert_eq!(
            parse_local_wall_clock("2026-03-01T09:00:00+08:00", SHANGHAI),
            None
        );
    }

    #[test]
    fn local_date_conversion_crosses_midnight() {
        // 2026-02-28T23:30Z 在东八区已经是 3 月 1 日 07:30。
        let instant = parse_instant("2026-02-28T23:30:00Z").unwrap();
        let date = local_date_of(instant, SHANGHAI).unwrap();
        assert_eq!(date.to_string(), "2026-03-01");
        let utc_date = local_date_of(instant, 0).unwrap();
        assert_eq!(utc_date.to_string(), "2026-02-28");
    }

    #[test]
    fn midnight_of_a_local_day_maps_back_to_the_expected_utc_instant() {
        let date = parse_date("2026-03-01").unwrap();
        assert_eq!(
            local_midnight_utc(date, SHANGHAI).unwrap(),
            parse_instant("2026-02-28T16:00:00Z").unwrap()
        );
    }

    #[test]
    fn malformed_dates_are_rejected() {
        for bad in [
            "",
            "2026-13-01",
            "2026-02-30",
            "26-3-1x",
            "2026-03",
            "2026-03-01-02",
        ] {
            assert!(parse_date(bad).is_none(), "{bad:?} 不应被接受");
        }
        assert!(parse_date("2026-02-28").is_some());
    }

    #[test]
    fn offsets_outside_a_day_are_rejected() {
        assert!(offset_millis(24 * 60 + 1).is_none());
        assert!(offset_millis(-24 * 60 - 1).is_none());
        assert_eq!(offset_millis(8 * 60), Some(28_800_000));
    }
}
