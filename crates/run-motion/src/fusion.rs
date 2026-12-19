//! GPS + IMU 速度融合。
//!
//! 规则：
//!
//! - GPS 新鲜（距上次定位 ≤ [`GPS_FRESH_MS`] 且精度可接受）→ 来源 `Gps`，
//!   用质量加权的 EMA 平滑瞬时速度；
//! - GPS 断档进入宽限期（≤ [`GPS_GRACE_MS`]）且 IMU 有估计 → 来源 `Fused`，
//!   按 GPS 年龄/精度衰减 GPS 权重并与 IMU 步频 × 步长加权；
//! - GPS 超过宽限期或精度太差（> [`GPS_MAX_ACCURACY_M`]）→ 来源 `ImuEstimate`，
//!   用 IMU 步频 × 步长桥接；
//! - GPS 恢复且新鲜后立刻回到 `Gps` 来源并跟随新速度。

use serde::{Deserialize, Serialize};

use crate::signal::ramp_down;
use crate::types::FusionSource;

/// GPS 新鲜窗口（毫秒）。
pub const GPS_FRESH_MS: i64 = 2000;
/// GPS 断档后仍可参与融合的宽限期（毫秒）。
pub const GPS_GRACE_MS: i64 = 5000;
/// 精度差于此值（米）的 GPS 视为弱信号，不直接使用。
pub const GPS_MAX_ACCURACY_M: f32 = 20.0;
/// IMU 估计置信度低于此值时忽略。
pub const IMU_MIN_CONFIDENCE: f32 = 0.2;

#[derive(Debug, Clone, Copy, PartialEq)]
struct GpsFix {
    speed_mps: f32,
    accuracy_m: f32,
    t_ms: i64,
}

/// 一次融合输出。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct FusionReading {
    /// 融合后的瞬时速度（米/秒）。
    pub fused_speed_mps: f32,
    /// 速度来源。
    pub source: FusionSource,
    /// GPS 距上次更新的时间（毫秒）；从未收到 GPS 时为 `None`。
    pub gps_stale_ms: Option<u64>,
}

/// GPS + IMU 速度融合器。
#[derive(Debug, Clone, Default)]
pub struct MotionFusion {
    last_fix: Option<GpsFix>,
    fused_speed_mps: f32,
    initialized: bool,
    last_source: Option<FusionSource>,
}

impl MotionFusion {
    /// 创建融合器。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 清空状态。
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 输入一次 GPS 定位。
    ///
    /// 非有限值或负值会被忽略并返回 `false`。精度会被限制在 ≥0.5 m。
    pub fn set_gps_speed(&mut self, speed_mps: f32, accuracy_m: f32, t_ms: i64) -> bool {
        if !speed_mps.is_finite() || !accuracy_m.is_finite() || speed_mps < 0.0 || accuracy_m < 0.0
        {
            return false;
        }
        self.last_fix = Some(GpsFix {
            speed_mps: speed_mps.min(15.0),
            accuracy_m: accuracy_m.max(0.5),
            t_ms,
        });
        true
    }

    /// 当前平滑速度（不更新状态）。
    #[must_use]
    pub fn fused_speed_mps(&self) -> f32 {
        self.fused_speed_mps
    }

    /// 用当前时间与 IMU 估计更新融合结果。
    ///
    /// `imu_speed_mps = None` 表示 IMU 暂无可信估算（例如未校准步长或静止）。
    pub fn update(
        &mut self,
        now_ms: i64,
        imu_speed_mps: Option<f32>,
        imu_confidence: f32,
    ) -> FusionReading {
        let gps_stale_ms = self.last_fix.map(|f| (now_ms - f.t_ms).max(0) as u64);

        let imu_ok = imu_speed_mps.is_some_and(|s| s.is_finite() && s >= 0.0)
            && imu_confidence.is_finite()
            && imu_confidence >= IMU_MIN_CONFIDENCE;
        let imu_speed = imu_speed_mps
            .filter(|s| s.is_finite() && *s >= 0.0)
            .unwrap_or(0.0);

        let mut source = FusionSource::ImuEstimate;
        let mut target = 0.0_f32;
        let mut alpha = 0.45_f32;
        let mut has_target = false;

        if let Some(fix) = self.last_fix {
            let age_ms = (now_ms - fix.t_ms).max(0);
            let acc_ok = fix.accuracy_m <= GPS_MAX_ACCURACY_M;
            let fresh = acc_ok && age_ms <= GPS_FRESH_MS;
            let usable = acc_ok && age_ms <= GPS_GRACE_MS;
            let acc_quality = ramp_down(
                f64::from(fix.accuracy_m),
                3.0,
                f64::from(GPS_MAX_ACCURACY_M),
            ) as f32;
            let acc_quality = acc_quality.clamp(0.1, 1.0);

            if fresh {
                source = FusionSource::Gps;
                target = fix.speed_mps;
                alpha = (0.25 + 0.55 * acc_quality).clamp(0.2, 0.9);
                has_target = true;
            } else if usable && imu_ok {
                source = FusionSource::Fused;
                let span = (GPS_GRACE_MS - GPS_FRESH_MS).max(1) as f32;
                let age_factor = (1.0 - (age_ms - GPS_FRESH_MS) as f32 / span).clamp(0.0, 1.0);
                let w_gps = (0.7 * acc_quality * age_factor).clamp(0.0, 0.7);
                let imu_factor = (0.5 + 0.5 * imu_confidence.clamp(0.0, 1.0)).clamp(0.0, 1.0);
                let w_imu = (1.0 - w_gps) * imu_factor;
                let w_total = (w_gps + w_imu).max(1e-6);
                target = (w_gps * fix.speed_mps + w_imu * imu_speed) / w_total;
                alpha = 0.45;
                has_target = true;
            } else if usable {
                source = FusionSource::Gps;
                target = fix.speed_mps;
                alpha = 0.4;
                has_target = true;
            } else if imu_ok {
                source = FusionSource::ImuEstimate;
                target = imu_speed;
                alpha = 0.45;
                has_target = true;
            }
        } else if imu_ok {
            source = FusionSource::ImuEstimate;
            target = imu_speed;
            alpha = 0.45;
            has_target = true;
        }

        if has_target {
            if !self.initialized || self.last_source != Some(source) {
                // 首次输出或来源切换（例如 GPS 恢复）：直接对齐目标，避免沿用旧来源速度。
                self.fused_speed_mps = target;
                self.initialized = true;
            } else {
                self.fused_speed_mps = (self.fused_speed_mps
                    + alpha * (target - self.fused_speed_mps))
                    .clamp(0.0, 15.0);
            }
            self.last_source = Some(source);
        } else {
            // 没有任何可用来源：缓慢衰减到 0，不保留虚假速度。
            self.fused_speed_mps *= 0.8;
            if self.fused_speed_mps < 0.02 {
                self.fused_speed_mps = 0.0;
            }
            source = FusionSource::ImuEstimate;
            self.last_source = Some(source);
        }

        FusionReading {
            fused_speed_mps: self.fused_speed_mps.max(0.0),
            source,
            gps_stale_ms,
        }
    }
}
