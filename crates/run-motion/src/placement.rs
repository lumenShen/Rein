//! 佩戴位置自动分类：滑窗特征 + 迟滞防抖 + 低置信 `Unknown`。
//!
//! 特征只用线性加速度与角速度的统计量，不依赖用户输入：
//!
//! - 腰包：角速度很小、有规律的身体上下振动；
//! - 裤袋：大腿摆动带来中等角速度与较强周期性加速度；
//! - 手持：角速度大（摆臂/转屏），加速度相对角速度不占主导。
//!
//! 分类每 0.5 秒在最近 2 秒窗口上评估一次；新类别需要连续两次一致才会切换
//! （迟滞），置信度不足时回落到 [`Placement::Unknown`]。

use std::collections::VecDeque;

use crate::signal::{analyze_axes, band_pass, mean_dt, ramp_down, ramp_up};
use crate::types::{ImuSample, Placement};

/// 分类滑窗长度（毫秒）。
pub const PLACEMENT_WINDOW_MS: i64 = 2000;
/// 分类评估间隔（毫秒）。
pub const PLACEMENT_HOP_MS: i64 = 500;
/// 至少需要的窗口跨度（毫秒）。
const MIN_SPAN_MS: i64 = 1400;
/// 切换类别所需的连续一致次数。
const SWITCH_CONFIRM: u8 = 2;

/// 佩戴位置分类器。
#[derive(Debug, Clone)]
pub struct PlacementClassifier {
    buf: VecDeque<ImuSample>,
    last_eval_ms: Option<i64>,
    candidate: Option<(Placement, u8)>,
    placement: Placement,
    confidence: f32,
}

impl Default for PlacementClassifier {
    fn default() -> Self {
        Self::new()
    }
}

impl PlacementClassifier {
    /// 创建分类器（初始 `Unknown` / 置信度 0）。
    #[must_use]
    pub fn new() -> Self {
        Self {
            buf: VecDeque::new(),
            last_eval_ms: None,
            candidate: None,
            placement: Placement::Unknown,
            confidence: 0.0,
        }
    }

    /// 清空状态。
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 当前分类结果与置信度。
    #[must_use]
    pub fn current(&self) -> (Placement, f32) {
        (self.placement, self.confidence)
    }

    /// 当前佩戴位置分类。
    #[must_use]
    pub fn placement(&self) -> Placement {
        self.placement
    }

    /// 当前佩戴位置分类置信度。
    #[must_use]
    pub fn confidence(&self) -> f32 {
        self.confidence
    }

    /// 推入一条采样；内部按时间间隔触发窗口评估。
    pub fn push(&mut self, sample: ImuSample) {
        self.buf.push_back(sample);
        let cutoff = sample.t_ms - PLACEMENT_WINDOW_MS;
        while self.buf.front().is_some_and(|s| s.t_ms < cutoff) {
            self.buf.pop_front();
        }
        let due = match self.last_eval_ms {
            None => true,
            Some(last) => sample.t_ms - last >= PLACEMENT_HOP_MS,
        };
        if due {
            self.evaluate(sample.t_ms);
        }
    }

    fn evaluate(&mut self, now_ms: i64) {
        let Some(first) = self.buf.front() else {
            return;
        };
        if now_ms - first.t_ms < MIN_SPAN_MS || self.buf.len() < 16 {
            return;
        }
        self.last_eval_ms = Some(now_ms);

        let n = self.buf.len() as f64;
        let mut sum_a2 = 0.0_f64;
        let mut sum_g2 = 0.0_f64;
        let mut xs = Vec::with_capacity(self.buf.len());
        let mut ys = Vec::with_capacity(self.buf.len());
        let mut zs = Vec::with_capacity(self.buf.len());
        for s in &self.buf {
            sum_a2 += s.ax * s.ax + s.ay * s.ay + s.az * s.az;
            sum_g2 += s.gx * s.gx + s.gy * s.gy + s.gz * s.gz;
            xs.push(s.ax);
            ys.push(s.ay);
            zs.push(s.az);
        }
        let a_rms = (sum_a2 / n).sqrt();
        let g_rms = (sum_g2 / n).sqrt();

        let first_ms = first.t_ms;
        let last_ms = self.buf.back().map_or(first_ms, |s| s.t_ms);
        let periodicity = match mean_dt(first_ms, last_ms, self.buf.len()) {
            Some(dt) => analyze_axes(&xs, &ys, &zs, dt, 1.0, 4.0, 0.04)
                .map(|(_, p)| ramp_up(p.ratio, 0.35, 0.85))
                .unwrap_or(0.0),
            None => 0.0,
        };

        let waist = ramp_down(g_rms, 0.8, 2.2) * ramp_up(a_rms, 0.2, 0.8);
        let pocket = band_pass(g_rms, 0.8, 2.5, 4.0)
            * ramp_up(a_rms, 0.5, 1.8)
            * (0.65 + 0.35 * periodicity);
        let accel_vs_gyro = a_rms / (g_rms + 0.1);
        let hand = ramp_up(g_rms, 2.9, 4.4) * (0.55 + 0.45 * ramp_down(accel_vs_gyro, 1.0, 2.5));

        let scores = [
            (Placement::Waist, waist),
            (Placement::Pocket, pocket),
            (Placement::Hand, hand),
        ];
        let mut best = (Placement::Unknown, 0.0_f64);
        let mut second = 0.0_f64;
        for (label, score) in scores {
            if score > best.1 {
                second = best.1;
                best = (label, score);
            } else if score > second {
                second = score;
            }
        }

        let raw_conf = if best.1 <= 1e-9 {
            0.0
        } else {
            (best.1 * (0.6 + 0.4 * (best.1 - second) / best.1)).clamp(0.0, 1.0)
        };
        let (raw_label, raw_conf) = if best.1 < 0.2 || raw_conf < 0.35 {
            (Placement::Unknown, raw_conf.min(0.34))
        } else {
            (best.0, raw_conf)
        };
        let raw_conf = raw_conf as f32;

        if raw_label == self.placement {
            self.candidate = None;
            self.confidence = (0.5 * self.confidence + 0.5 * raw_conf).clamp(0.0, 1.0);
        } else {
            match &mut self.candidate {
                Some((label, count)) if *label == raw_label => *count = count.saturating_add(1),
                _ => self.candidate = Some((raw_label, 1)),
            }
            let confirmed = matches!(self.candidate, Some((_, count)) if count >= SWITCH_CONFIRM);
            if confirmed {
                self.placement = raw_label;
                self.confidence = raw_conf;
                self.candidate = None;
            } else if self.placement == Placement::Unknown {
                self.confidence = raw_conf.min(self.confidence).max(0.0);
            } else {
                self.confidence = (self.confidence * 0.85).max(0.1);
            }
        }
    }
}
