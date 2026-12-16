//! 跑姿/疲劳代理指标（非医疗结论）。
//!
//! - `vertical_osc_m`：由主振动轴在步频处的加速度幅值反推峰峰值位移
//!   `2A / ω²`；仅在裤袋/腰包且位置置信度足够时输出；
//! - `impact_g`：窗口内线性加速度模长的 95 分位数除以 9.81；
//!   同样仅对裤袋/腰包输出，手持/未知/低置信为 `None`；
//! - `rhythm_regularity`：加速度模长在 1–4 Hz 的能量集中度；
//! - `fatigue_score`：与早期基线相比的
//!   `步频下降 (50%) + 垂直振幅上升 (30%) + 节奏规律性下降 (20%)`。
//!
//! 手持看屏或低置信时不会伪造垂直振幅与冲击。

use crate::signal::{analyze_axes, analyze_signal, mean_dt, percentile, ramp_up};
use crate::types::{ImuSample, Placement};

/// 跑姿与疲劳代理输出。
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FormReading {
    /// 垂直振幅（米，峰峰值）。
    pub vertical_osc_m: Option<f32>,
    /// 冲击峰值（g）。
    pub impact_g: Option<f32>,
    /// 节奏规律性 0..=1。
    pub rhythm_regularity: f32,
    /// 疲劳代理分数 0..=1。
    pub fatigue_score: f32,
}

/// 跑姿/疲劳代理估计器。
#[derive(Debug, Clone, Default)]
pub struct FormEstimator {
    warmup_valid: u8,
    warm_cadence: f32,
    warm_cadence_n: u32,
    warm_osc: f32,
    warm_osc_n: u32,
    warm_reg: f32,
    warm_reg_n: u32,
    base_cadence: Option<f32>,
    base_osc: Option<f32>,
    base_reg: Option<f32>,
    recent_cadence: Option<f32>,
    recent_osc: Option<f32>,
    recent_reg: Option<f32>,
    fatigue: f32,
    last_reading: FormReading,
}

const EMA_ALPHA: f32 = 0.3;
const FATIGUE_ALPHA: f32 = 0.4;
const MIN_SPAN_MS: i64 = 1500;

impl FormEstimator {
    /// 创建估计器。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 清空基线、趋势与缓存。
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 最近一次有效输出。
    #[must_use]
    pub fn last(&self) -> FormReading {
        self.last_reading
    }

    /// 用最近窗口样本更新并返回指标。
    ///
    /// `cadence_spm` / `cadence_confidence` 为当前步频结果；
    /// `placement` / `placement_confidence` 为当前佩戴位置分类。
    pub fn update(
        &mut self,
        samples: &[ImuSample],
        cadence_spm: Option<f32>,
        cadence_confidence: f32,
        placement: Placement,
        placement_confidence: f32,
    ) -> FormReading {
        if samples.len() < 16 {
            return self.last_reading;
        }
        let n = samples.len();
        let first_ms = samples[0].t_ms;
        let last_ms = samples[n - 1].t_ms;
        let Some(dt) = mean_dt(first_ms, last_ms, n) else {
            return self.last_reading;
        };
        let span_ms = last_ms - first_ms;

        let mags: Vec<f64> = samples.iter().map(|s| s.accel_mag()).collect();
        let xs: Vec<f64> = samples.iter().map(|s| s.ax).collect();
        let ys: Vec<f64> = samples.iter().map(|s| s.ay).collect();
        let zs: Vec<f64> = samples.iter().map(|s| s.az).collect();
        let regularity = match analyze_axes(&xs, &ys, &zs, dt, 1.0, 4.0, 0.04) {
            Some((_, peak)) if peak.rms >= 0.12 => ramp_up(peak.ratio, 0.35, 0.85) as f32,
            _ => 0.0,
        };

        let cadence = cadence_spm.filter(|c| c.is_finite() && *c > 0.0);
        let cadence_ok = cadence.is_some() && cadence_confidence >= 0.5;
        let body_valid = matches!(placement, Placement::Pocket | Placement::Waist)
            && placement_confidence >= 0.5
            && cadence_ok
            && span_ms >= MIN_SPAN_MS;

        let mut vertical_osc_m: Option<f32> = None;
        let mut impact_g: Option<f32> = None;
        if body_valid {
            // 选择方差最大的轴作为主振动轴。
            let variance = |signal: &[f64]| {
                let mean = signal.iter().sum::<f64>() / n as f64;
                signal.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>()
            };
            let vx = variance(&xs);
            let vy = variance(&ys);
            let vz = variance(&zs);
            let axis_signal: &[f64] = if vx >= vy && vx >= vz {
                &xs
            } else if vy >= vz {
                &ys
            } else {
                &zs
            };
            if let Some(peak) = analyze_signal(axis_signal, dt, 0.5, 4.5, 0.04) {
                let omega = std::f64::consts::TAU * peak.freq_hz.max(0.5);
                let osc = 2.0 * peak.amplitude / (omega * omega);
                if osc.is_finite() {
                    vertical_osc_m = Some(osc.clamp(0.0, 0.35) as f32);
                }
            }

            let mut sorted = mags.clone();
            sorted.sort_by(|a, b| a.total_cmp(b));
            let p95 = percentile(&sorted, 0.95);
            if p95.is_finite() {
                impact_g = Some((p95 / 9.81).clamp(0.0, 12.0) as f32);
            }
        }

        self.update_fatigue(cadence_ok, cadence, vertical_osc_m, regularity);

        let reading = FormReading {
            vertical_osc_m,
            impact_g,
            rhythm_regularity: regularity.clamp(0.0, 1.0),
            fatigue_score: self.fatigue.clamp(0.0, 1.0),
        };
        self.last_reading = reading;
        reading
    }

    fn update_fatigue(
        &mut self,
        cadence_ok: bool,
        cadence: Option<f32>,
        osc: Option<f32>,
        regularity: f32,
    ) {
        if !cadence_ok {
            return;
        }
        let Some(cad) = cadence else {
            return;
        };

        if self.base_cadence.is_none() {
            self.warmup_valid = self.warmup_valid.saturating_add(1);
            self.warm_cadence += cad;
            self.warm_cadence_n += 1;
            if let Some(v) = osc {
                self.warm_osc += v;
                self.warm_osc_n += 1;
            }
            self.warm_reg += regularity;
            self.warm_reg_n += 1;
            if self.warmup_valid >= 2 {
                self.base_cadence = Some(self.warm_cadence / self.warm_cadence_n.max(1) as f32);
                self.base_osc = if self.warm_osc_n > 0 {
                    Some(self.warm_osc / self.warm_osc_n as f32)
                } else {
                    None
                };
                self.base_reg = Some(self.warm_reg / self.warm_reg_n.max(1) as f32);
                self.recent_cadence = Some(cad);
                self.recent_osc = osc;
                self.recent_reg = Some(regularity);
            }
            return;
        }

        let base_cadence = self.base_cadence.unwrap_or(cad);
        let base_reg = self.base_reg.unwrap_or(regularity);

        let new_recent_cad = match self.recent_cadence {
            Some(prev) => prev + EMA_ALPHA * (cad - prev),
            None => cad,
        };
        self.recent_cadence = Some(new_recent_cad);
        let new_recent_reg = match self.recent_reg {
            Some(prev) => prev + EMA_ALPHA * (regularity - prev),
            None => regularity,
        };
        self.recent_reg = Some(new_recent_reg);
        if let Some(v) = osc {
            self.recent_osc = Some(match self.recent_osc {
                Some(prev) => prev + EMA_ALPHA * (v - prev),
                None => v,
            });
        }

        let cadence_drop =
            ((base_cadence - new_recent_cad) / (base_cadence * 0.15).max(1.0)).clamp(0.0, 1.0);
        let osc_rise = match (self.base_osc, self.recent_osc) {
            (Some(b), Some(r)) if b > 1e-3 => ((r - b) / (b * 0.35).max(0.005)).clamp(0.0, 1.0),
            _ => 0.0,
        };
        let regularity_drop = ((base_reg - new_recent_reg) / 0.3).clamp(0.0, 1.0);
        let raw = (0.5 * cadence_drop + 0.3 * osc_rise + 0.2 * regularity_drop).clamp(0.0, 1.0);
        self.fatigue = if self.fatigue <= 1e-6 {
            raw
        } else {
            (self.fatigue + FATIGUE_ALPHA * (raw - self.fatigue)).clamp(0.0, 1.0)
        };
    }
}
