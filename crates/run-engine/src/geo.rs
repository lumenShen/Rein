//! 轨迹几何：Haversine、累计里程、每公里分段、过滤后的爬升/下降。
//!
//! 从 v2 `src/utils/geo.ts` 移植，规则与阈值逐条保留。这里的点来自
//! [`crate::RunEngine`] 的**入账点**（通过精度/跳变/断档闸门之后），
//! 所以不需要再次过滤；`brk` 只表示「这里断过」，分段仍按入账总距离缩放。

use rein_domain::run::{MAX_RUN_SPLITS, RunSplit};

/// 地球半径（米），与 v2 一致。
pub const EARTH_RADIUS_M: f64 = 6_371_000.0;

/// 末段长度下限（米）：不足它并入上一段。
pub const LAST_SPLIT_MIN_M: f64 = 200.0;

/// 高程精度门（米）。
pub const ALT_ACC_MAX_M: f64 = 20.0;

/// 爬升重采样间隔（米）。
pub const ASCENT_SAMPLE_M: f64 = 50.0;

/// 中值窗半径（采样点）。
pub const ASCENT_MEDIAN_RADIUS: usize = 2;

/// 爬升迟滞（米）。
pub const ASCENT_HYSTERESIS_M: f64 = 5.0;

/// 单段弦长上限（米）。
pub const ASCENT_MAX_CHORD_M: f64 = 200.0;

/// 有效高程点下限。
pub const ASCENT_MIN_VALID_PTS: usize = 20;

/// 一个入账轨迹点。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TrackPoint {
    /// 运动毫秒（不含暂停/未补记断档），从开跑起算。
    pub t_ms: i64,
    /// 纬度。
    pub lat: f64,
    /// 经度。
    pub lon: f64,
    /// 水平精度（米）。
    pub acc_m: f64,
    /// 海拔（米）；设备不报为 `None`。
    pub alt_m: Option<f64>,
    /// 海拔精度（米）。
    pub alt_acc_m: Option<f64>,
    /// 这个点之前有一次断档/暂停恢复，画线时断开。
    pub brk: bool,
}

impl TrackPoint {
    /// 构造一个点（不做校验，调用方保证来自入账 fix）。
    #[must_use]
    pub fn new(t_ms: i64, lat: f64, lon: f64, acc_m: f64) -> Self {
        Self {
            t_ms,
            lat,
            lon,
            acc_m,
            alt_m: None,
            alt_acc_m: None,
            brk: false,
        }
    }

    /// 带海拔的点。
    #[must_use]
    pub fn with_alt(mut self, alt_m: Option<f64>, alt_acc_m: Option<f64>) -> Self {
        self.alt_m = alt_m;
        self.alt_acc_m = alt_acc_m;
        self
    }

    /// 标记断档。
    #[must_use]
    pub fn broken(mut self) -> Self {
        self.brk = true;
        self
    }
}

/// 两点间大圆距离（米）。
#[must_use]
pub fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let phi1 = lat1.to_radians();
    let phi2 = lat2.to_radians();
    let dphi = (lat2 - lat1).to_radians();
    let dlambda = (lon2 - lon1).to_radians();
    let a = (dphi / 2.0).sin().powi(2) + phi1.cos() * phi2.cos() * (dlambda / 2.0).sin().powi(2);
    2.0 * a.sqrt().asin() * EARTH_RADIUS_M
}

/// 沿轨迹的累计里程（米），仅作展示参考；入账距离以引擎为准。
#[must_use]
pub fn track_length_m(points: &[TrackPoint]) -> f64 {
    points
        .windows(2)
        .map(|pair| haversine_m(pair[0].lat, pair[0].lon, pair[1].lat, pair[1].lon))
        .sum()
}

struct Timed {
    cum: Vec<f64>,
    ts: Vec<i64>,
}

fn timed(points: &[TrackPoint]) -> Option<Timed> {
    if points.len() < 2 {
        return None;
    }
    let mut cum = Vec::with_capacity(points.len());
    let mut ts = Vec::with_capacity(points.len());
    cum.push(0.0);
    for point in points {
        ts.push(point.t_ms.max(0));
    }
    for index in 1..points.len() {
        let previous = &points[index - 1];
        let current = &points[index];
        let step = haversine_m(previous.lat, previous.lon, current.lat, current.lon);
        cum.push(cum[index - 1] + step);
    }
    // 时间必须单调不减（暂停恢复/时钟回跳都收敛到前一个值）。
    for index in 1..ts.len() {
        if ts[index] < ts[index - 1] {
            ts[index] = ts[index - 1];
        }
    }
    let total = *cum.last()?;
    let last_t = *ts.last()?;
    if total <= 0.0 || last_t <= 0 {
        return None;
    }
    Some(Timed { cum, ts })
}

/// 按公里切分，返回每段距离/时长/配速/爬升。
///
/// `total_distance_m` 是引擎入账距离；轨迹沿线里程按比例缩放到它，
/// 保证各段之和与记录一致。传 0 时直接用轨迹里程。
#[must_use]
pub fn track_splits(points: &[TrackPoint], total_distance_m: u32) -> Vec<RunSplit> {
    let Some(base) = timed(points) else {
        return Vec::new();
    };
    let track_total = *base.cum.last().unwrap_or(&0.0);
    let goal = if total_distance_m > 0 {
        f64::from(total_distance_m)
    } else {
        track_total
    };
    if goal <= 0.0 {
        return Vec::new();
    }
    let scale = goal / track_total;
    let total_time = *base.ts.last().unwrap_or(&0);

    let at = |meters: f64| -> (usize, i64) {
        let target = meters / scale;
        let mut lo = 0;
        let mut hi = base.cum.len() - 1;
        while lo < hi {
            let mid = (lo + hi) / 2;
            if base.cum[mid] < target {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let index = lo.max(1);
        let seg_d = base.cum[index] - base.cum[index - 1];
        let seg_t = base.ts[index] - base.ts[index - 1];
        let fraction = if seg_d > 0.0 {
            ((target - base.cum[index - 1]) / seg_d).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (
            index,
            base.ts[index - 1] + (seg_t as f64 * fraction).round() as i64,
        )
    };

    let mut splits = Vec::new();
    let full_km = (goal / 1_000.0).floor() as usize;
    let mut previous_t = 0_i64;
    let mut previous_index = 0_usize;
    for k in 1..=full_km {
        let last_full = k == full_km && full_km as f64 * 1_000.0 >= goal * 0.999;
        let (end_index, end_t) = if last_full {
            (points.len() - 1, total_time)
        } else {
            at(k as f64 * 1_000.0)
        };
        let segment = &points[previous_index..=end_index.max(previous_index)];
        let distance_m = 1_000_u32;
        let duration_ms = (end_t - previous_t).max(0) as u64;
        let duration_s = u32::try_from((duration_ms + 500) / 1_000).unwrap_or(u32::MAX);
        splits.push(RunSplit {
            index: u16::try_from(k).unwrap_or(u16::MAX),
            distance_m,
            duration_s,
            pace_s_per_km: pace(duration_s, distance_m),
            ascent_m: ascent_loss(segment).map(|(gain, _)| gain),
            suspect: segment_suspect(segment),
        });
        previous_t = end_t;
        previous_index = end_index;
    }

    let rest_m = goal - full_km as f64 * 1_000.0;
    if rest_m >= LAST_SPLIT_MIN_M {
        let segment = &points[previous_index..];
        let distance_m = u32::try_from(rest_m.round() as u64).unwrap_or(0);
        let duration_ms = (total_time - previous_t).max(0) as u64;
        let duration_s = u32::try_from((duration_ms + 500) / 1_000).unwrap_or(u32::MAX);
        splits.push(RunSplit {
            index: u16::try_from(full_km + 1).unwrap_or(u16::MAX),
            distance_m,
            duration_s,
            pace_s_per_km: pace(duration_s, distance_m),
            ascent_m: ascent_loss(segment).map(|(gain, _)| gain),
            suspect: segment_suspect(segment),
        });
    }

    splits.truncate(MAX_RUN_SPLITS);
    splits
}

fn pace(duration_s: u32, distance_m: u32) -> Option<u32> {
    if duration_s == 0 || distance_m == 0 {
        return None;
    }
    let pace = (u64::from(duration_s) * 1_000 + u64::from(distance_m) / 2) / u64::from(distance_m);
    u32::try_from(pace)
        .ok()
        .filter(|value| (120..=3_600).contains(value))
}

fn segment_suspect(points: &[TrackPoint]) -> bool {
    for pair in points.windows(2) {
        let dt_s = (pair[1].t_ms - pair[0].t_ms) as f64 / 1_000.0;
        let distance = haversine_m(pair[0].lat, pair[0].lon, pair[1].lat, pair[1].lon);
        if dt_s >= 30.0 {
            return true;
        }
        if dt_s > 0.0 && distance / dt_s < 0.4 {
            return true;
        }
    }
    false
}

/// 过滤后的累计爬升/下降（米）；不可用时 `None`。
///
/// 四层：丢 `altAcc > 20m` 的点 → 每 50m 重采样 → 中值窗 5 → 5m 迟滞。
/// `None` 表示「没测到」，不是「平路」。
#[must_use]
pub fn ascent_loss(points: &[TrackPoint]) -> Option<(u32, u32)> {
    let valid: Vec<&TrackPoint> = points
        .iter()
        .filter(|point| {
            point.alt_m.is_some() && point.alt_acc_m.is_none_or(|acc| acc <= ALT_ACC_MAX_M)
        })
        .collect();
    if valid.is_empty() {
        return None;
    }
    let mut max_chord = 0.0_f64;
    for pair in valid.windows(2) {
        let d = haversine_m(pair[0].lat, pair[0].lon, pair[1].lat, pair[1].lon);
        max_chord = max_chord.max(d);
    }
    if valid.len() < ASCENT_MIN_VALID_PTS || max_chord > ASCENT_MAX_CHORD_M {
        return None;
    }

    let mut samples = vec![valid[0].alt_m.unwrap_or(0.0)];
    let mut accumulated = 0.0;
    for (index, point) in valid.iter().enumerate().skip(1) {
        let previous = valid[index - 1];
        accumulated += haversine_m(previous.lat, previous.lon, point.lat, point.lon);
        if accumulated >= ASCENT_SAMPLE_M && index < valid.len() - 1 {
            samples.push(point.alt_m.unwrap_or(0.0));
            accumulated = 0.0;
        }
    }
    if valid.len() > 1 {
        samples.push(valid[valid.len() - 1].alt_m.unwrap_or(0.0));
    }

    let smooth = median_window(&samples);
    let mut reference = smooth[0];
    let mut gain = 0.0;
    let mut loss = 0.0;
    for value in smooth.iter().skip(1) {
        let rise = value - reference;
        if rise >= ASCENT_HYSTERESIS_M {
            let steps = ASCENT_HYSTERESIS_M * (rise / ASCENT_HYSTERESIS_M).floor();
            gain += steps;
            reference += steps;
        } else if rise <= -ASCENT_HYSTERESIS_M {
            let steps = ASCENT_HYSTERESIS_M * ((-rise) / ASCENT_HYSTERESIS_M).floor();
            loss += steps;
            reference -= steps;
        } else if *value < reference {
            reference = *value;
        }
    }
    Some((
        u32::try_from(gain.round() as u64).unwrap_or(u32::MAX),
        u32::try_from(loss.round() as u64).unwrap_or(u32::MAX),
    ))
}

fn median_window(values: &[f64]) -> Vec<f64> {
    values
        .iter()
        .enumerate()
        .map(|(index, _)| {
            let lo = index.saturating_sub(ASCENT_MEDIAN_RADIUS);
            let hi = (index + ASCENT_MEDIAN_RADIUS).min(values.len() - 1);
            let mut window = values[lo..=hi].to_vec();
            window.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mid = window.len() / 2;
            if window.len() % 2 == 1 {
                window[mid]
            } else {
                (window[mid - 1] + window[mid]) / 2.0
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used, clippy::unwrap_used)]
    use super::*;

    fn lat_lon_series(seconds: u32, speed_mps: f64) -> Vec<TrackPoint> {
        // 沿经度方向走：1 度经度在赤道约 111.19 km。
        let mut points = Vec::new();
        for second in 0..=seconds {
            let meters = f64::from(second) * speed_mps;
            let lon = meters / 111_194.9;
            points.push(TrackPoint::new(i64::from(second) * 1_000, 0.0, lon, 5.0));
        }
        points
    }

    #[test]
    fn haversine_is_about_111_km_per_degree() {
        let d = haversine_m(0.0, 0.0, 0.0, 1.0);
        assert!((d - 111_194.9).abs() < 5.0, "{d}");
        assert!(haversine_m(0.0, 0.0, 0.0, 0.0).abs() < f64::EPSILON);
    }

    #[test]
    fn splits_cover_the_distance_and_compute_pace() {
        // 3 m/s = 5'33"/km，2500 m → 1km + 1km + 0.5km。
        let points = lat_lon_series(834, 3.0);
        let splits = track_splits(&points, 2_500);
        assert_eq!(splits.len(), 3, "{splits:?}");
        assert_eq!(splits[0].distance_m, 1_000);
        assert_eq!(splits[1].distance_m, 1_000);
        assert_eq!(splits[2].distance_m, 500);
        for split in &splits {
            let pace = split.pace_s_per_km.expect("配速");
            assert!((320..=345).contains(&pace), "{split:?}");
        }
    }

    #[test]
    fn short_last_segment_is_dropped() {
        let points = lat_lon_series(700, 3.0);
        let splits = track_splits(&points, 2_100);
        assert_eq!(splits.len(), 2, "200m 以下尾段不单列：{splits:?}");
    }

    #[test]
    fn splits_are_empty_without_time_or_distance() {
        assert!(track_splits(&[], 1_000).is_empty());
        let no_time: Vec<TrackPoint> = vec![
            TrackPoint::new(0, 0.0, 0.0, 5.0),
            TrackPoint::new(0, 0.0, 0.001, 5.0),
        ];
        assert!(track_splits(&no_time, 1_000).is_empty());
    }

    #[test]
    fn ascent_ignores_noise_and_counts_a_real_climb() {
        // 60 个点、每点约 50m，全程稳定上升 1m/点：29m 爬升按 5m 档记账。
        let mut climb = Vec::new();
        for index in 0..60 {
            let lon = (index as f64 * 60.0) / 111_194.9;
            climb.push(
                TrackPoint::new(index as i64 * 60_000, 0.0, lon, 5.0)
                    .with_alt(Some(100.0 + index as f64), Some(4.0)),
            );
        }
        let (gain, loss) = ascent_loss(&climb).expect("可用");
        assert!((50..=59).contains(&gain), "gain={gain}");
        assert!(loss <= 2, "loss={loss}");

        // 平路上的单点尖峰：中值窗把它吃掉，不能记成爬升。
        let mut flat = Vec::new();
        for index in 0..60 {
            let lon = (index as f64 * 60.0) / 111_194.9;
            let alt = if index == 30 { 130.0 } else { 100.0 };
            flat.push(
                TrackPoint::new(index as i64 * 60_000, 0.0, lon, 5.0)
                    .with_alt(Some(alt), Some(4.0)),
            );
        }
        let (flat_gain, _) = ascent_loss(&flat).expect("可用");
        assert!(flat_gain <= 5, "flat_gain={flat_gain}");
    }

    #[test]
    fn ascent_is_none_when_data_is_missing_or_too_sparse() {
        assert_eq!(ascent_loss(&[]), None);
        let few = vec![
            TrackPoint::new(0, 0.0, 0.0, 5.0).with_alt(Some(10.0), Some(3.0)),
            TrackPoint::new(1_000, 0.0, 0.0001, 5.0).with_alt(Some(11.0), Some(3.0)),
        ];
        assert_eq!(ascent_loss(&few), None);

        let mut points = Vec::new();
        for index in 0..40 {
            let lon = (index as f64 * 500.0) / 111_194.9;
            points.push(
                TrackPoint::new(index as i64 * 1_000, 0.0, lon, 5.0)
                    .with_alt(Some(100.0 + index as f64), Some(3.0)),
            );
        }
        assert_eq!(ascent_loss(&points), None, "500m 弦长说明没有高程数据");
    }

    #[test]
    fn ascent_drops_points_with_bad_altitude_accuracy() {
        let mut points = Vec::new();
        for index in 0..40 {
            let lon = (index as f64 * 60.0) / 111_194.9;
            points.push(
                TrackPoint::new(index as i64 * 1_000, 0.0, lon, 5.0)
                    .with_alt(Some(100.0), Some(80.0)),
            );
        }
        assert_eq!(ascent_loss(&points), None);
    }

    #[test]
    fn track_length_is_the_geometric_length() {
        let points = lat_lon_series(100, 3.0);
        let length = track_length_m(&points);
        assert!((295.0..=305.0).contains(&length), "{length}");
    }
}
