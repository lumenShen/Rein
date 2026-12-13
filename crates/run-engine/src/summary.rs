//! 把引擎状态 + 入账轨迹变成可落盘的 [`RunSummary`]。
//!
//! 这里是「一次跑步」的唯一结算入口：nshm 在 `finish` 时调用，服务端与
//! 导入工具也复用它，避免出现「手机上 5.20 km、桌面上 5.23 km」。
//!
//! 热量按 v2 口径：有距离用 ACSM（速度+坡度），没有距离才让人手填；
//! 心率热量由上层的心率摘要负责，不在本模块猜。

use rein_domain::ids::RunTrackId;
use rein_domain::run::{
    KcalSource, RunAlgorithm, RunError, RunGoal, RunSource, RunSummary, RunTrackRef, TrackEncoding,
};
use thiserror::Error;

use crate::engine::spec::{Core as RunEngine, Outcome};
use crate::geo::{TrackPoint, ascent_loss, track_length_m, track_splits};

/// 结算错误。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum SummaryError {
    /// 没有入账轨迹点。
    #[error("没有轨迹点，无法结算跑步")]
    NoTrack,
    /// 摘要不自洽。
    #[error(transparent)]
    Invalid(#[from] RunError),
}

/// 结算输入。
#[derive(Debug, Clone, Copy)]
pub struct SummaryInput<'a> {
    /// 入账轨迹。
    pub track: &'a [TrackPoint],
    /// 轨迹 id。
    pub track_id: RunTrackId,
    /// 开始（UTC 毫秒）。
    pub started_at_ms: i64,
    /// 结束（UTC 毫秒）。
    pub ended_at_ms: i64,
    /// 手动暂停秒数。
    pub paused_s: u32,
    /// 自动暂停秒数。
    pub auto_paused_s: u32,
    /// 自动暂停次数。
    pub auto_pause_count: u16,
    /// 断档补记距离（米），由调用方从 `Outcome.gap_credit_m` 累加。
    pub gap_credit_m: u32,
    /// 目标。
    pub goal: RunGoal,
    /// 来源。
    pub source: RunSource,
    /// 体重（公斤），用于 ACSM。
    pub weight_kg: f64,
    /// 手填热量（有值时优先）。
    pub kcal_override: Option<u32>,
}

/// 结算一次跑步。
pub fn summarize(engine: &RunEngine, input: SummaryInput<'_>) -> Result<RunSummary, SummaryError> {
    if input.track.is_empty() {
        return Err(SummaryError::NoTrack);
    }
    let distance_m = u32::try_from(engine.dist_m.round().max(0.0) as u64).unwrap_or(u32::MAX);
    let moving_s = u32::try_from((engine.elapsed_ms.max(0) / 1_000) as u64).unwrap_or(u32::MAX);
    let wall_ms = (input.ended_at_ms - input.started_at_ms).max(0) as u64;
    let duration_s = u32::try_from((wall_ms + 500) / 1_000)
        .unwrap_or(u32::MAX)
        .max(moving_s);
    let paused_s = input.paused_s;
    let auto_paused_s = input.auto_paused_s;

    let splits = track_splits(input.track, distance_m);
    let best = splits
        .iter()
        .filter(|split| !split.suspect)
        .filter_map(|split| split.pace_s_per_km)
        .min();
    let (elevation_gain_m, elevation_loss_m) = match ascent_loss(input.track) {
        Some((gain, loss)) => (Some(gain), Some(loss)),
        None => (None, None),
    };

    let avg_pace = if distance_m >= 50 && moving_s > 0 {
        Some(
            u32::try_from(
                (u64::from(moving_s) * 1_000 + u64::from(distance_m) / 2) / u64::from(distance_m),
            )
            .unwrap_or(u32::MAX),
        )
    } else {
        None
    };

    let (kcal, kcal_source) = match input.kcal_override {
        Some(value) => (Some(value), Some(KcalSource::Manual)),
        None => match estimate_acsm_kcal(distance_m, moving_s, elevation_gain_m, input.weight_kg) {
            Some(value) => (Some(value), Some(KcalSource::Acsm)),
            None => (None, None),
        },
    };

    let goal_achieved = match input.goal {
        RunGoal::Open => None,
        RunGoal::Time { target_s } => Some(moving_s >= target_s),
        RunGoal::Distance { target_m } => Some(distance_m >= target_m),
    };

    let summary = RunSummary {
        distance_m,
        duration_s,
        moving_s,
        paused_s,
        auto_paused_s,
        auto_pause_count: input.auto_pause_count,
        avg_pace_s_per_km: avg_pace,
        best_pace_s_per_km: best,
        elevation_gain_m,
        elevation_loss_m,
        kcal,
        kcal_source,
        splits,
        gaps: rein_domain::run::RunGapSummary {
            count: u16::try_from(
                engine.gap_slow_count + engine.gap_fast_count + engine.gap_drop_count,
            )
            .unwrap_or(u16::MAX),
            seconds: u32::try_from((engine.gap_ms.max(0) / 1_000) as u64).unwrap_or(u32::MAX),
            meters: input.gap_credit_m,
        },
        track: RunTrackRef {
            id: input.track_id,
            points: u32::try_from(input.track.len()).unwrap_or(u32::MAX),
            encoding: TrackEncoding::V1,
            distance_m: u32::try_from(track_length_m(input.track).round().max(0.0) as u64)
                .unwrap_or(u32::MAX),
            synced: false,
            bytes: None,
        },
        goal: input.goal,
        goal_achieved,
        source: input.source,
        algorithm: RunAlgorithm::ReinRunV1,
        started_at_ms: input.started_at_ms,
        ended_at_ms: input.ended_at_ms,
    };
    summary.validate()?;
    Ok(summary)
}

/// ACSM 跑步热量：`VO2 = 0.2v + 0.9v·grade + 3.5`（v 米/分），
/// `kcal = VO2·kg·min/200`。
///
/// 坡度只在距离 ≥1 km 且爬升 ≥10 m 时计入并夹到 0–15%，否则 GPS 高程噪声
/// 会把热量吹大。
#[must_use]
pub fn estimate_acsm_kcal(
    distance_m: u32,
    moving_s: u32,
    gain_m: Option<u32>,
    weight_kg: f64,
) -> Option<u32> {
    if distance_m < 100 || moving_s == 0 || !(30.0..=250.0).contains(&weight_kg) {
        return None;
    }
    let minutes = f64::from(moving_s) / 60.0;
    let speed = f64::from(distance_m) / minutes; // 米/分
    let grade = match gain_m {
        Some(gain) if distance_m >= 1_000 && gain >= 10 => {
            (f64::from(gain) / f64::from(distance_m)).clamp(0.0, 0.15)
        }
        _ => 0.0,
    };
    let vo2 = 0.2 * speed + 0.9 * speed * grade + 3.5;
    let kcal = vo2 * weight_kg * minutes / 200.0;
    (kcal.is_finite() && kcal >= 0.0).then(|| kcal.round() as u32)
}

/// 从一次 `on_fix` 结果里取入账点；不是入账 fix 时返回 `None`。
#[must_use]
pub fn accepted_point(outcome: &Outcome, fix: crate::engine::spec::Fix) -> Option<TrackPoint> {
    if !outcome.accepted {
        return None;
    }
    let point = TrackPoint::new(outcome.elapsed_ms, fix.lat, fix.lon, fix.acc);
    Some(if outcome.brk { point.broken() } else { point })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used, clippy::unwrap_used)]
    use super::*;
    use crate::engine::spec::Fix;

    fn straight_run(seconds: u32, speed_mps: f64) -> (RunEngine, Vec<TrackPoint>) {
        let mut engine = RunEngine::new(600, 540, 0, 0.0);
        let mut track = Vec::new();
        let start = 1_700_000_000_000_i64;
        for second in 0..=seconds {
            let fix = Fix {
                t: start + i64::from(second) * 1_000,
                lat: 0.0,
                lon: (f64::from(second) * speed_mps) / 111_194.9,
                acc: 5.0,
            };
            let outcome = engine.on_fix(fix);
            if outcome.accepted {
                let mut point = TrackPoint::new(outcome.elapsed_ms, fix.lat, fix.lon, fix.acc);
                if outcome.brk {
                    point = point.broken();
                }
                track.push(point);
            }
        }
        (engine, track)
    }

    fn input<'a>(track: &'a [TrackPoint]) -> SummaryInput<'a> {
        SummaryInput {
            track,
            track_id: RunTrackId::new(),
            started_at_ms: 1_700_000_000_000,
            ended_at_ms: 1_700_000_600_000,
            paused_s: 0,
            auto_paused_s: 0,
            auto_pause_count: 0,
            gap_credit_m: 0,
            goal: RunGoal::Open,
            source: RunSource::Gps,
            weight_kg: 70.0,
            kcal_override: None,
        }
    }

    #[test]
    fn summarizes_a_ten_minute_run() {
        let (engine, track) = straight_run(600, 3.0);
        let summary = summarize(&engine, input(&track)).expect("结算");
        assert!((1_750..=1_850).contains(&summary.distance_m), "{summary:?}");
        assert_eq!(summary.track.points as usize, track.len());
        assert!(summary.avg_pace_s_per_km.unwrap_or(0) > 0);
        assert_eq!(summary.splits.len(), 2, "{:?}", summary.splits);
        assert_eq!(summary.splits[0].distance_m, 1_000);
        assert!(summary.elevation_gain_m.is_none(), "没有海拔就是 None");
        assert!(summary.kcal.is_some());
        assert!(summary.validate().is_ok());
    }

    #[test]
    fn goal_achievement_is_derived() {
        let (engine, track) = straight_run(300, 3.0);
        let mut request = input(&track);
        request.goal = RunGoal::Distance { target_m: 800 };
        request.ended_at_ms = 1_700_000_300_000;
        let summary = summarize(&engine, request).expect("结算");
        assert_eq!(summary.goal_achieved, Some(summary.distance_m >= 800));
    }

    #[test]
    fn kcal_uses_acsm_and_respects_manual_override() {
        let (engine, track) = straight_run(600, 3.0);
        let summary = summarize(&engine, input(&track)).expect("结算");
        let kcal = summary.kcal.expect("ACSM 热量");
        assert!((100..=200).contains(&kcal), "{kcal}");

        let mut request = input(&track);
        request.kcal_override = Some(123);
        let summary = summarize(&engine, request).expect("结算");
        assert_eq!(summary.kcal, Some(123));
        assert_eq!(summary.kcal_source, Some(KcalSource::Manual));
    }

    #[test]
    fn no_track_is_an_error() {
        let engine = RunEngine::new(600, 540, 0, 0.0);
        assert_eq!(summarize(&engine, input(&[])), Err(SummaryError::NoTrack));
    }

    #[test]
    fn points_are_only_produced_for_accepted_fixes() {
        let (mut engine, _) = straight_run(10, 3.0);
        let fix = Fix {
            t: 1_700_000_011_000,
            lat: 0.0,
            lon: 0.0,
            acc: 90.0,
        };
        let outcome = engine.on_fix(fix);
        assert!(!outcome.accepted);
        assert!(accepted_point(&outcome, fix).is_none());
    }
}
