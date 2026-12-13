//! 记录与统计：把一串样本变成「这次练得有多累」。
//!
//! 口径与 `crates/domain/src/heart_rate.rs`、`apps/nsh-shell/src/lib/heartRate.ts`
//! 逐条一致（`docs/design/heart-rate.md` §4 是对照表）：
//!
//! - 平均心率是**时间加权**平均，不是样本平均；
//! - 相邻样本超过 [`MAX_GAP_MS`] 算断档，不计入任何区间；
//! - 接触丢失（`contact == Some(false)`）的样本是屏障，前后时间都不计时；
//! - 五档区间按最大心率的百分比，下界闭区间。
//!
//! 为什么原生侧还要算一遍：TSX 侧每秒只拿到增量样本，界面要立刻显示读数与
//! 区间；等服务端算完再回来，训练早就结束了。落盘的是原始样本，摘要是派生值，
//! 任何时候都能按同一套规则重算。

use std::fmt::Write as _;

use crate::core::hrm::Measurement;

/// 可信心率下限。
pub const MIN_BPM: u16 = 25;

/// 可信心率上限。
pub const MAX_BPM: u16 = 250;

/// 断档阈值（毫秒）。
pub const MAX_GAP_MS: i64 = 5_000;

/// 一次记录最多保留的样本数。
pub const MAX_SAMPLES: usize = 432_000;

/// 默认最大心率（220 − 30）。
pub const DEFAULT_MAX_HR_BPM: u16 = 190;

/// 五档区间（最大心率的百分比，下界闭区间）。
pub const ZONE_LOWER_PERCENT: [u8; 5] = [0, 60, 70, 80, 90];

/// 落盘线格式的版本。
pub const WIRE_VERSION: u8 = 1;

/// 一个心率样本。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    /// UTC 毫秒。
    pub at_ms: i64,
    /// 次/分。
    pub bpm: u16,
    /// 接触状态。
    pub contact: Option<bool>,
    /// 最近一个 RR 间期（毫秒）。
    pub rr_ms: Option<u16>,
}

impl Sample {
    /// 构造样本（不做范围校验，统计层会过滤）。
    #[must_use]
    pub fn new(at_ms: i64, bpm: u16, contact: Option<bool>, rr_ms: Option<u16>) -> Self {
        Self {
            at_ms,
            bpm,
            contact,
            rr_ms,
        }
    }

    /// 能不能参与统计。
    #[must_use]
    pub fn measurable(&self) -> bool {
        self.at_ms > 0 && (MIN_BPM..=MAX_BPM).contains(&self.bpm) && self.contact != Some(false)
    }
}

/// 一次训练的心率摘要（与领域层/TSX 同形）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Summary {
    /// 计入统计的样本数。
    pub sample_count: u32,
    /// 第一个可测样本。
    pub started_at_ms: i64,
    /// 最后一个可测样本。
    pub ended_at_ms: i64,
    /// 最小心率。
    pub min_bpm: u16,
    /// 最大心率。
    pub max_bpm: u16,
    /// 时间加权平均。
    pub avg_bpm: u16,
    /// 计算区间用的最大心率。
    pub max_hr_bpm: u16,
    /// 五档秒数。
    pub zone_seconds: [u32; 5],
    /// 断档秒数。
    pub gap_seconds: u32,
    /// 接触丢失的样本数。
    pub contact_lost_samples: u32,
}

impl Summary {
    /// 从样本计算摘要；没有可测样本时返回 `None`。
    #[must_use]
    pub fn from_samples(samples: &[Sample], max_hr_bpm: u16) -> Option<Self> {
        let mut ordered: Vec<Sample> = samples
            .iter()
            .copied()
            .filter(|sample| sample.at_ms > 0 && (MIN_BPM..=MAX_BPM).contains(&sample.bpm))
            .collect();
        if ordered.is_empty() {
            return None;
        }
        ordered.sort_by_key(|sample| sample.at_ms);
        let mut deduped: Vec<Sample> = Vec::with_capacity(ordered.len());
        for sample in ordered {
            match deduped.last_mut() {
                Some(last) if last.at_ms == sample.at_ms => *last = sample,
                _ => deduped.push(sample),
            }
        }
        let measurable: Vec<&Sample> = deduped.iter().filter(|s| s.measurable()).collect();
        if measurable.is_empty() {
            return None;
        }
        let max_hr = max_hr_bpm.clamp(100, 220);
        let mut zone_ms = [0_u64; 5];
        let mut gap_ms = 0_u64;
        let mut tracked_ms = 0_u64;
        let mut weighted = 0_u64;
        for pair in deduped.windows(2) {
            let (previous, next) = (&pair[0], &pair[1]);
            let delta = next.at_ms - previous.at_ms;
            if delta <= 0 {
                continue;
            }
            let dt = delta.unsigned_abs();
            if delta > MAX_GAP_MS || !previous.measurable() || !next.measurable() {
                gap_ms = gap_ms.saturating_add(dt);
                continue;
            }
            tracked_ms = tracked_ms.saturating_add(dt);
            weighted = weighted.saturating_add(u64::from(previous.bpm) * dt);
            let zone = zone_for(previous.bpm, max_hr);
            zone_ms[zone] = zone_ms[zone].saturating_add(dt);
        }
        let bpms: Vec<u16> = measurable.iter().map(|s| s.bpm).collect();
        let min_bpm = *bpms.iter().min()?;
        let max_bpm = *bpms.iter().max()?;
        let avg_bpm = if tracked_ms == 0 {
            let sum: u64 = bpms.iter().map(|bpm| u64::from(*bpm)).sum();
            let count = u64::try_from(bpms.len()).unwrap_or(1).max(1);
            u16::try_from((sum + count / 2) / count)
                .unwrap_or(MAX_BPM)
                .clamp(MIN_BPM, MAX_BPM)
        } else {
            let divisor = tracked_ms.max(1);
            u16::try_from((weighted + divisor / 2) / divisor)
                .unwrap_or(MAX_BPM)
                .clamp(MIN_BPM, MAX_BPM)
        };
        Some(Self {
            sample_count: u32::try_from(measurable.len()).unwrap_or(u32::MAX),
            started_at_ms: measurable.first()?.at_ms,
            ended_at_ms: measurable.last()?.at_ms,
            min_bpm,
            max_bpm,
            avg_bpm,
            max_hr_bpm: max_hr,
            zone_seconds: zone_ms.map(millis_to_seconds),
            gap_seconds: millis_to_seconds(gap_ms),
            contact_lost_samples: u32::try_from(
                deduped.iter().filter(|s| s.contact == Some(false)).count(),
            )
            .unwrap_or(u32::MAX),
        })
    }

    /// 五档之和（秒）。
    #[must_use]
    pub fn tracked_seconds(&self) -> u32 {
        self.zone_seconds.iter().copied().sum()
    }

    /// 线上/落盘用的 JSON（字段名与 Rust 领域层一致）。
    #[must_use]
    pub fn to_json(&self) -> String {
        format!(
            concat!(
                "{{\"sample_count\":{},\"started_at_ms\":{},\"ended_at_ms\":{},",
                "\"min_bpm\":{},\"max_bpm\":{},\"avg_bpm\":{},\"max_hr_bpm\":{},",
                "\"zone_seconds\":[{},{},{},{},{}],\"gap_seconds\":{},",
                "\"contact_lost_samples\":{}}}"
            ),
            self.sample_count,
            self.started_at_ms,
            self.ended_at_ms,
            self.min_bpm,
            self.max_bpm,
            self.avg_bpm,
            self.max_hr_bpm,
            self.zone_seconds[0],
            self.zone_seconds[1],
            self.zone_seconds[2],
            self.zone_seconds[3],
            self.zone_seconds[4],
            self.gap_seconds,
            self.contact_lost_samples
        )
    }
}

fn millis_to_seconds(ms: u64) -> u32 {
    u32::try_from((ms + 500) / 1_000).unwrap_or(u32::MAX)
}

fn zone_for(bpm: u16, max_hr_bpm: u16) -> usize {
    let max = max_hr_bpm.clamp(100, 220);
    let percent = (u32::from(bpm) * 100 / u32::from(max)).min(100);
    for index in (0..ZONE_LOWER_PERCENT.len()).rev() {
        if percent >= u32::from(ZONE_LOWER_PERCENT[index]) {
            return index;
        }
    }
    0
}

/// 一次记录的累加器。
#[derive(Debug, Clone, Default)]
pub struct Recording {
    samples: Vec<Sample>,
}

impl Recording {
    /// 空记录。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 推入一个样本；越界/时间倒流被丢弃，返回是否写入。
    pub fn push(&mut self, sample: Sample) -> bool {
        if sample.at_ms <= 0 || !(MIN_BPM..=MAX_BPM).contains(&sample.bpm) {
            return false;
        }
        if let Some(last) = self.samples.last() {
            if sample.at_ms < last.at_ms {
                return false;
            }
            if sample.at_ms == last.at_ms {
                self.samples.pop();
                self.samples.push(sample);
                return true;
            }
        }
        if self.samples.len() >= MAX_SAMPLES {
            return false;
        }
        self.samples.push(sample);
        true
    }

    /// 从一帧 GATT 通知追加一个样本（`now_ms` 由调用方给，便于测试）。
    pub fn push_measurement(&mut self, measurement: Measurement, now_ms: i64) -> bool {
        self.push(Sample::new(
            now_ms,
            measurement.bpm,
            measurement.contact,
            measurement.rr_ms,
        ))
    }

    /// 当前样本。
    #[must_use]
    pub fn samples(&self) -> &[Sample] {
        &self.samples
    }

    /// 样本数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.samples.len()
    }

    /// 还没有样本。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    /// 摘要。
    #[must_use]
    pub fn summary(&self, max_hr_bpm: u16) -> Option<Summary> {
        Summary::from_samples(&self.samples, max_hr_bpm)
    }

    /// 编码成落盘线格式（与领域层 `encode_samples` 同形）。
    ///
    /// 不做校验：能推进 [`Recording`] 的样本已经满足约束。
    #[must_use]
    pub fn encode_wire(&self) -> Option<String> {
        let first = self.samples.first()?;
        let mut out = String::with_capacity(self.samples.len() * 8 + 32);
        let _ = write!(out, "{{\"v\":{WIRE_VERSION},\"t\":{},\"s\":[", first.at_ms);
        let mut previous = first.at_ms;
        for (index, sample) in self.samples.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            let delta = sample.at_ms - previous;
            let _ = write!(out, "[{delta},{}]", sample.bpm);
            previous = sample.at_ms;
        }
        out.push_str("]}");
        Some(out)
    }

    /// 清空（开始下一场）。
    pub fn clear(&mut self) {
        self.samples.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(second: i64, bpm: u16) -> Sample {
        Sample::new(1_700_000_000_000 + second * 1_000, bpm, None, None)
    }

    #[test]
    fn zones_use_closed_lower_edges() {
        assert_eq!(zone_for(119, 200), 0);
        assert_eq!(zone_for(120, 200), 1);
        assert_eq!(zone_for(140, 200), 2);
        assert_eq!(zone_for(160, 200), 3);
        assert_eq!(zone_for(180, 200), 4);
        // 非法最大心率被夹到 100..=220。
        assert_eq!(zone_for(60, 0), 1);
    }

    #[test]
    fn average_is_time_weighted() {
        let samples: Vec<Sample> = (0..10).map(|second| s(second, 100)).collect();
        let mut samples = samples;
        samples.push(s(14, 200));
        samples.push(s(19, 100));
        samples.push(s(20, 100));
        let summary = Summary::from_samples(&samples, 200).expect("摘要");
        assert_eq!(summary.avg_bpm, 125);
        assert_eq!(summary.sample_count, 13);
        assert_eq!(summary.tracked_seconds(), 20);
    }

    #[test]
    fn gaps_and_contact_lost_are_not_counted() {
        let samples = vec![s(0, 120), s(1, 120), s(61, 120)];
        let summary = Summary::from_samples(&samples, 200).expect("摘要");
        assert_eq!(summary.tracked_seconds(), 1);
        assert_eq!(summary.gap_seconds, 60);

        let contact_lost = vec![
            s(0, 120),
            Sample::new(1_700_000_001_000, 120, Some(false), None),
            s(2, 130),
        ];
        let summary = Summary::from_samples(&contact_lost, 190).expect("摘要");
        assert_eq!(summary.contact_lost_samples, 1);
        assert_eq!(summary.sample_count, 2);
        assert_eq!(summary.tracked_seconds(), 0);
        assert_eq!(summary.gap_seconds, 2);
        assert_eq!(summary.avg_bpm, 125);
    }

    #[test]
    fn recording_dedupes_and_encodes() {
        let mut recording = Recording::new();
        assert!(recording.push(s(0, 120)));
        assert!(recording.push(s(1, 121)));
        assert!(recording.push(s(1, 122)));
        assert!(!recording.push(s(0, 100)));
        assert_eq!(recording.len(), 2);
        let wire = recording.encode_wire().expect("线格式");
        assert!(
            wire.starts_with("{\"v\":1,\"t\":1700000000000,\"s\":[[0,120],[1000,122]]}"),
            "{wire}"
        );
        assert!(recording.summary(190).is_some());
        assert!(Recording::new().encode_wire().is_none());
    }

    #[test]
    fn summary_json_matches_the_domain_shape() {
        let summary = Summary::from_samples(&[s(0, 120), s(1, 130)], 200).expect("摘要");
        let json = summary.to_json();
        for key in [
            "\"sample_count\":2",
            "\"started_at_ms\":1700000000000",
            "\"max_hr_bpm\":200",
            "\"zone_seconds\":[0,1,0,0,0]",
            "\"contact_lost_samples\":0",
        ] {
            assert!(json.contains(key), "{key} 不在 {json}");
        }
    }

    #[test]
    fn measurement_is_filtered_when_unusable() {
        let mut recording = Recording::new();
        assert!(!recording.push(Sample::new(1_000, 0, None, None)));
        assert!(!recording.push(Sample::new(0, 120, None, None)));
        assert!(recording.push_measurement(
            Measurement {
                bpm: 64,
                contact: Some(true),
                energy_expended: None,
                rr_ms: Some(1_000),
            },
            5_000
        ));
        assert_eq!(recording.samples()[0].rr_ms, Some(1_000));
    }

    #[test]
    fn uuids_match_the_standard() {
        // UUID 是 `0000XXXX-0000-1000-8000-00805f9b34fb`：16 位短码在最高 16 位。
        assert_eq!(
            (crate::core::hrm::HEART_RATE_SERVICE_UUID >> 96) & 0xffff,
            0x180d
        );
        assert_eq!(
            (crate::core::hrm::HEART_RATE_MEASUREMENT_UUID >> 96) & 0xffff,
            0x2a37
        );
    }
}
