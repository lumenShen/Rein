//! 步频检测：4 秒滑窗频谱主峰 + 置信度门控 + 中值/EMA 平滑。
//!
//! 对线性加速度模长做加 Hann 窗 DFT，在 45–252 步/分钟范围找主峰，
//! 用抛物线插值细化到亚频点精度；能量集中度与信号强度共同决定置信度。
//! 静止或无明显步态（能量不集中 / 幅值太小）时输出 `None`，不靠猜测。

use std::collections::VecDeque;

use crate::signal::{analyze_axes, median, mean_dt, ramp_up};
use crate::types::ImuSample;

/// 步频分析滑窗长度（毫秒）。
pub const CADENCE_WINDOW_MS: i64 = 4000;
/// 步频评估间隔（毫秒）。
pub const CADENCE_HOP_MS: i64 = 500;
/// 至少需要的窗口跨度（毫秒）。
const MIN_SPAN_MS: i64 = 3000;
/// 有效步频范围（步/分钟）：覆盖 120–220，并兼容慢走。
pub const CADENCE_MIN_SPM: f32 = 45.0;
/// 有效步频范围上界。
pub const CADENCE_MAX_SPM: f32 = 252.0;
/// 输出步频所需的最低置信度。
pub const CADENCE_MIN_CONFIDENCE: f32 = 0.35;

/// 步频检测器。
#[derive(Debug, Clone)]
pub struct CadenceDetector {
    buf: VecDeque<ImuSample>,
    last_eval_ms: Option<i64>,
    recent: VecDeque<f32>,
    spm: Option<f32>,
    confidence: f32,
    stability: f32,
    periodicity: f32,
}

impl Default for CadenceDetector {
    fn default() -> Self {
        Self::new()
    }
}

impl CadenceDetector {
    /// 创建步频检测器。
    #[must_use]
    pub fn new() -> Self {
        Self {
            buf: VecDeque::new(),
            last_eval_ms: None,
            recent: VecDeque::new(),
            spm: None,
            confidence: 0.0,
            stability: 0.0,
            periodicity: 0.0,
        }
    }

    /// 清空状态。
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 推入一条采样；内部按滑窗节奏评估。
    pub fn push(&mut self, sample: ImuSample) {
        self.buf.push_back(sample);
        let cutoff = sample.t_ms - CADENCE_WINDOW_MS - 200;
        while self.buf.front().is_some_and(|s| s.t_ms < cutoff) {
            self.buf.pop_front();
        }
        let due = match self.last_eval_ms {
            None => true,
            Some(last) => sample.t_ms - last >= CADENCE_HOP_MS,
        };
        if due {
            self.evaluate(sample.t_ms);
        }
    }

    /// 当前步频（步/分钟）。
    #[must_use]
    pub fn spm(&self) -> Option<f32> {
        self.spm
    }

    /// 当前步频置信度。
    #[must_use]
    pub fn confidence(&self) -> f32 {
        self.confidence
    }

    /// 近期步频估计的稳定性 0..=1。
    #[must_use]
    pub fn stability(&self) -> f32 {
        self.stability
    }

    /// 最近窗口的节奏规律性 0..=1。
    #[must_use]
    pub fn periodicity(&self) -> f32 {
        self.periodicity
    }

    fn evaluate(&mut self, now_ms: i64) {
        let Some(first) = self.buf.front() else {
            return;
        };
        if now_ms - first.t_ms < MIN_SPAN_MS || self.buf.len() < 32 {
            return;
        }
        self.last_eval_ms = Some(now_ms);

        let window_start = now_ms - CADENCE_WINDOW_MS;
        let samples: Vec<&ImuSample> = self
            .buf
            .iter()
            .filter(|s| s.t_ms >= window_start)
            .collect();
        if samples.len() < 32 {
            return;
        }
        let first_ms = samples[0].t_ms;
        let last_ms = samples[samples.len() - 1].t_ms;
        let Some(dt) = mean_dt(first_ms, last_ms, samples.len()) else {
            return;
        };

        let xs: Vec<f64> = samples.iter().map(|s| s.ax).collect();
        let ys: Vec<f64> = samples.iter().map(|s| s.ay).collect();
        let zs: Vec<f64> = samples.iter().map(|s| s.az).collect();
        let Some((_, peak)) = analyze_axes(&xs, &ys, &zs, dt, 0.75, 4.2, 0.02) else {
            self.clear_estimate();
            return;
        };

        let ratio_factor = ramp_up(peak.ratio, 0.40, 0.85);
        let amp_factor = ramp_up(peak.rms, 0.12, 0.7);
        let conf = (ratio_factor * (0.3 + 0.7 * amp_factor)).clamp(0.0, 1.0);
        let spm = peak.freq_hz * 60.0;
        let periodic = ramp_up(peak.ratio, 0.35, 0.85);

        if peak.rms < 0.12
            || peak.ratio < 0.45
            || conf < CADENCE_MIN_CONFIDENCE as f64
            || !(CADENCE_MIN_SPM as f64..=CADENCE_MAX_SPM as f64).contains(&spm)
        {
            self.clear_estimate();
            return;
        }

        let raw_spm = spm as f32;
        while self.recent.len() >= 5 {
            self.recent.pop_front();
        }
        self.recent.push_back(raw_spm);
        let recent_vec: Vec<f32> = self.recent.iter().copied().collect();
        let med = median(&recent_vec).unwrap_or(raw_spm);
        let smoothed = match self.spm {
            Some(prev) => 0.6 * prev + 0.4 * med,
            None => med,
        };
        self.spm = Some(smoothed.clamp(CADENCE_MIN_SPM, CADENCE_MAX_SPM));
        self.confidence = conf as f32;
        self.periodicity = periodic as f32;

        if recent_vec.len() >= 2 {
            let mean = recent_vec.iter().sum::<f32>() / recent_vec.len() as f32;
            let var = recent_vec
                .iter()
                .map(|v| (v - mean) * (v - mean))
                .sum::<f32>()
                / recent_vec.len() as f32;
            let rel_std = if mean > 1.0 {
                var.sqrt() / mean
            } else {
                0.0
            };
            self.stability = (1.0 - (rel_std / 0.08).clamp(0.0, 1.0)).clamp(0.0, 1.0);
        } else {
            self.stability = 0.75;
        }
    }

    fn clear_estimate(&mut self) {
        self.spm = None;
        self.confidence = 0.0;
        self.stability = 0.0;
        self.periodicity = 0.0;
        self.recent.clear();
    }
}
