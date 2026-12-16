//! 步幅估计与 GPS 校准。
//!
//! GPS 有效且步频可信时，用 `步长 = GPS 速度 × 60 / 步频` 生成观测，
//! 每个 [`Placement`] 独立维护一个最多 15 条的观测缓冲：
//!
//! - 至少 3 条观测后才认为“已校准”（避免单点异常直接生效）；
//! - 目标步长取缓冲中位数（鲁棒），再以 0.3 的系数慢更新当前值；
//! - 步长限制在 0.4–2.5 m。
//!
//! 未校准时 [`StrideCalibrator::stride_for`] 返回 `None`，处理器不会伪造速度或距离。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::signal::median;
use crate::types::Placement;

/// 步长下界（米）。
pub const STRIDE_MIN_M: f32 = 0.4;
/// 步长上界（米）。
pub const STRIDE_MAX_M: f32 = 2.5;
/// 认为已校准所需的最少观测数。
pub const STRIDE_MIN_OBSERVATIONS: usize = 3;
/// 每个放置位置保留的观测条数。
const MAX_OBSERVATIONS: usize = 15;
/// 慢更新系数。
const UPDATE_ALPHA: f32 = 0.3;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StrideState {
    observations: Vec<f32>,
    stride_m: Option<f32>,
}

/// 按佩戴位置分别保存步长校准状态，支持 serde 导出/导入。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StrideCalibrator {
    states: BTreeMap<Placement, StrideState>,
}

impl StrideCalibrator {
    /// 创建空校准器（所有位置均未校准）。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 清空所有位置的校准状态。
    pub fn reset(&mut self) {
        self.states.clear();
    }

    /// 当前佩置位置的步长（米）；未校准返回 `None`。
    #[must_use]
    pub fn stride_for(&self, placement: Placement) -> Option<f32> {
        self.states.get(&placement).and_then(|s| s.stride_m)
    }

    /// 该位置是否已完成校准。
    #[must_use]
    pub fn is_calibrated(&self, placement: Placement) -> bool {
        self.stride_for(placement).is_some()
    }

    /// 输入一次有效 GPS 观测（GPS 速度 m/s，步频 步/分钟）。
    ///
    /// 无效观测（非有限数、速度/步频超出合理范围、`Unknown` 位置）会被忽略并返回 `None`。
    /// 校准收敛后返回当前步长。
    pub fn calibrate(
        &mut self,
        placement: Placement,
        gps_speed_mps: f64,
        cadence_spm: f32,
    ) -> Option<f32> {
        if placement == Placement::Unknown {
            return None;
        }
        if !gps_speed_mps.is_finite() || !cadence_spm.is_finite() {
            return None;
        }
        if !(0.5..=9.0).contains(&gps_speed_mps) || !(60.0..=250.0).contains(&cadence_spm) {
            return None;
        }
        let raw = (gps_speed_mps * 60.0 / cadence_spm as f64) as f32;
        if !raw.is_finite() {
            return None;
        }
        let raw = raw.clamp(STRIDE_MIN_M, STRIDE_MAX_M);

        let state = self.states.entry(placement).or_default();
        state.observations.push(raw);
        if state.observations.len() > MAX_OBSERVATIONS {
            let drop = state.observations.len() - MAX_OBSERVATIONS;
            state.observations.drain(0..drop);
        }
        if state.observations.len() < STRIDE_MIN_OBSERVATIONS {
            return None;
        }
        let med = median(&state.observations)?;
        let next = match state.stride_m {
            Some(prev) => prev + UPDATE_ALPHA * (med - prev),
            None => med,
        };
        let next = next.clamp(STRIDE_MIN_M, STRIDE_MAX_M);
        state.stride_m = Some(next);
        Some(next)
    }
}
