//! 统一运动处理器：把放置分类、步频、步幅/距离、GPS/IMU 融合与跑姿代理
//! 串成一条流水线，约每秒输出一条 [`MotionSnapshot`]。

use std::collections::VecDeque;

use crate::cadence::{CADENCE_MIN_CONFIDENCE, CadenceDetector};
use crate::form::FormEstimator;
use crate::fusion::MotionFusion;
use crate::placement::PlacementClassifier;
use crate::stride::StrideCalibrator;
use crate::types::{ImuSample, MotionSnapshot};

/// 处理历史保留时长（毫秒）。
const HISTORY_MS: i64 = 5000;
/// 快照输出间隔（毫秒）。
const SNAPSHOT_INTERVAL_MS: i64 = 1000;
/// 运动统计窗口（毫秒）。
const MOTION_WINDOW_MS: i64 = 2000;
/// 跑姿/频谱窗口（毫秒）。
const FORM_WINDOW_MS: i64 = 4000;
/// 用于步长校准的最大 GPS 精度（米）。
const CALIBRATION_MAX_ACCURACY_M: f32 = 10.0;
/// 运动置信度 EMA 系数。
const MOTION_EMA: f32 = 0.4;

/// 统一运动处理器。
///
/// 典型用法：
///
/// 1. `let mut p = MotionProcessor::new();`
/// 2. 每来一条 IMU 采样调用 `p.push_sample(sample)`；约每秒返回 `Some(snapshot)`；
/// 3. 有 GPS 时调用 `p.set_gps_speed(speed_mps, accuracy_m, t_ms)`（用于校准步长与融合）；
/// 4. `p.snapshot()` 可随时读取最近一次快照；`p.reset()` 清空会话状态。
#[derive(Debug, Clone)]
pub struct MotionProcessor {
    placement: PlacementClassifier,
    cadence: CadenceDetector,
    calibrator: StrideCalibrator,
    fusion: MotionFusion,
    form: FormEstimator,
    history: VecDeque<ImuSample>,
    first_t_ms: Option<i64>,
    last_emit_ms: Option<i64>,
    last_sample_ms: Option<i64>,
    distance_m: f64,
    motion_confidence: f32,
    motion_initialized: bool,
    last_snapshot: MotionSnapshot,
}

impl Default for MotionProcessor {
    fn default() -> Self {
        Self::new()
    }
}

impl MotionProcessor {
    /// 创建处理器（未校准步长，空历史）。
    #[must_use]
    pub fn new() -> Self {
        Self {
            placement: PlacementClassifier::new(),
            cadence: CadenceDetector::new(),
            calibrator: StrideCalibrator::new(),
            fusion: MotionFusion::new(),
            form: FormEstimator::new(),
            history: VecDeque::new(),
            first_t_ms: None,
            last_emit_ms: None,
            last_sample_ms: None,
            distance_m: 0.0,
            motion_confidence: 0.0,
            motion_initialized: false,
            last_snapshot: MotionSnapshot::default(),
        }
    }

    /// 用已有的步长校准器创建处理器（例如从 serde 导入后继续使用）。
    #[must_use]
    pub fn with_calibrator(calibrator: StrideCalibrator) -> Self {
        let mut processor = Self::new();
        processor.calibrator = calibrator;
        processor
    }

    /// 只读访问步长校准器（可用于 serde 导出）。
    #[must_use]
    pub fn calibrator(&self) -> &StrideCalibrator {
        &self.calibrator
    }

    /// 可变访问步长校准器。
    pub fn calibrator_mut(&mut self) -> &mut StrideCalibrator {
        &mut self.calibrator
    }

    /// 输入 GPS 速度（米/秒）、精度（米）与时间戳（毫秒）。
    ///
    /// 同时：
    /// - 喂给 GPS/IMU 融合器；
    /// - 当精度 ≤ 10 m、步频可信且位置已知时，按当前佩戴位置校准步长。
    pub fn set_gps_speed(&mut self, speed_mps: f32, gps_accuracy_m: f32, t_ms: i64) {
        self.fusion.set_gps_speed(speed_mps, gps_accuracy_m, t_ms);
        if !gps_accuracy_m.is_finite()
            || !(0.0..=CALIBRATION_MAX_ACCURACY_M).contains(&gps_accuracy_m)
        {
            return;
        }
        let (placement, placement_conf) = self.placement.current();
        if placement == crate::types::Placement::Unknown || placement_conf < 0.35 {
            return;
        }
        let Some(cadence) = self.cadence.spm() else {
            return;
        };
        if self.cadence.confidence() < CADENCE_MIN_CONFIDENCE {
            return;
        }
        self.calibrator
            .calibrate(placement, f64::from(speed_mps), cadence);
    }

    /// 清空全部会话状态（历史、距离、融合状态、校准器与最近快照）。
    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// 最近一次生成的快照；尚未输出时返回默认快照。
    #[must_use]
    pub fn snapshot(&self) -> MotionSnapshot {
        self.last_snapshot.clone()
    }

    /// 推入一条 IMU 采样；按约 1 秒间隔返回 `Some(MotionSnapshot)`。
    pub fn push_sample(&mut self, sample: ImuSample) -> Option<MotionSnapshot> {
        let t = sample.t_ms;
        self.history.push_back(sample);
        let cutoff = t - HISTORY_MS;
        while self.history.front().is_some_and(|s| s.t_ms < cutoff) {
            self.history.pop_front();
        }
        if self.first_t_ms.is_none() {
            self.first_t_ms = Some(t);
        }

        self.placement.push(sample);
        self.cadence.push(sample);

        if let Some(prev_t) = self.last_sample_ms {
            let dt = (t - prev_t) as f64 / 1000.0;
            if dt > 0.0 && dt <= 0.5 {
                self.accumulate_distance(dt);
            }
        }
        self.last_sample_ms = Some(t);

        let emit = match self.last_emit_ms {
            None => self
                .first_t_ms
                .is_some_and(|first| t - first >= SNAPSHOT_INTERVAL_MS),
            Some(last) => t - last >= SNAPSHOT_INTERVAL_MS,
        };
        if !emit {
            return None;
        }
        self.last_emit_ms = Some(t);
        Some(self.build_snapshot(t))
    }

    fn accumulate_distance(&mut self, dt_s: f64) {
        let (placement, placement_conf) = self.placement.current();
        if placement_conf < 0.5 {
            return;
        }
        let Some(stride) = self.calibrator.stride_for(placement) else {
            return;
        };
        let Some(cadence) = self.cadence.spm() else {
            return;
        };
        if self.cadence.confidence() < CADENCE_MIN_CONFIDENCE {
            return;
        }
        let speed = f64::from(stride) * f64::from(cadence) / 60.0;
        if speed.is_finite() && speed >= 0.0 {
            self.distance_m += speed * dt_s;
        }
    }

    fn build_snapshot(&mut self, now_ms: i64) -> MotionSnapshot {
        let cadence = self.cadence.spm();
        let cadence_confidence = self.cadence.confidence();
        let (placement, placement_confidence) = self.placement.current();

        // 运动置信度：最近 2 秒的加速度/角速度强度与步频置信度取最大。
        let motion_start = now_ms - MOTION_WINDOW_MS;
        let mut count = 0usize;
        let mut sum_a2 = 0.0_f64;
        let mut sum_g2 = 0.0_f64;
        for s in self.history.iter().filter(|s| s.t_ms >= motion_start) {
            sum_a2 += s.ax * s.ax + s.ay * s.ay + s.az * s.az;
            sum_g2 += s.gx * s.gx + s.gy * s.gy + s.gz * s.gz;
            count += 1;
        }
        let raw_motion = if count > 0 {
            let a_rms = (sum_a2 / count as f64).sqrt();
            let g_rms = (sum_g2 / count as f64).sqrt();
            let raw = (a_rms / 1.2)
                .max(g_rms / 1.2)
                .max(f64::from(cadence_confidence));
            raw.clamp(0.0, 1.0) as f32
        } else {
            0.0
        };
        if self.motion_initialized {
            self.motion_confidence =
                self.motion_confidence + MOTION_EMA * (raw_motion - self.motion_confidence);
        } else {
            self.motion_confidence = raw_motion;
            self.motion_initialized = true;
        }
        self.motion_confidence = self.motion_confidence.clamp(0.0, 1.0);
        let moving = self.motion_confidence >= 0.4;

        let stride = self.calibrator.stride_for(placement);
        let stride_calibrated = stride.is_some();
        let estimated_speed_mps = match (stride, cadence) {
            (Some(stride_m), Some(cad)) if cadence_confidence >= CADENCE_MIN_CONFIDENCE => {
                (stride_m * cad / 60.0).max(0.0)
            }
            _ => 0.0,
        };
        let imu_speed = if estimated_speed_mps > 0.0 {
            Some(estimated_speed_mps)
        } else {
            None
        };
        let fusion = self.fusion.update(now_ms, imu_speed, cadence_confidence);

        let form_start = now_ms - FORM_WINDOW_MS;
        let window: Vec<ImuSample> = self
            .history
            .iter()
            .filter(|s| s.t_ms >= form_start)
            .copied()
            .collect();
        let form = self.form.update(
            &window,
            cadence,
            cadence_confidence,
            placement,
            placement_confidence,
        );

        let cadence_stability = if cadence.is_some() {
            self.cadence.stability()
        } else {
            0.0
        };

        let snapshot = MotionSnapshot {
            t_ms: now_ms,
            moving,
            motion_confidence: self.motion_confidence,
            placement,
            placement_confidence,
            cadence_spm: cadence,
            cadence_confidence,
            stride_m: stride,
            estimated_speed_mps,
            estimated_distance_m: self.distance_m,
            stride_calibrated,
            fused_speed_mps: fusion.fused_speed_mps,
            source: fusion.source,
            gps_stale_ms: fusion.gps_stale_ms,
            vertical_osc_m: form.vertical_osc_m,
            impact_g: form.impact_g,
            rhythm_regularity: form.rhythm_regularity,
            cadence_stability,
            fatigue_score: form.fatigue_score,
        };
        self.last_snapshot = snapshot.clone();
        snapshot
    }
}
