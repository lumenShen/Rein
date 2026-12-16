//! 公共数据类型：IMU 采样、佩戴位置、融合来源与统一快照。

use serde::{Deserialize, Serialize};

/// 一条手机 IMU 采样。
///
/// - 加速度为**线性加速度**（已去重力），单位 m/s²；
/// - 角速度为原始陀螺读数，单位 rad/s；
/// - `t_ms` 为毫秒时间戳（任意单调时钟，例如开机毫秒）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ImuSample {
    pub t_ms: i64,
    pub ax: f64,
    pub ay: f64,
    pub az: f64,
    pub gx: f64,
    pub gy: f64,
    pub gz: f64,
}

impl ImuSample {
    /// 线性加速度模长（m/s²）。
    #[must_use]
    pub fn accel_mag(self) -> f64 {
        (self.ax * self.ax + self.ay * self.ay + self.az * self.az).sqrt()
    }

    /// 角速度模长（rad/s）。
    #[must_use]
    pub fn gyro_mag(self) -> f64 {
        (self.gx * self.gx + self.gy * self.gy + self.gz * self.gz).sqrt()
    }
}

/// 手机佩戴位置。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// 手持（摆臂或看屏）。
    Hand,
    /// 裤袋。
    Pocket,
    /// 腰包 / 腰带。
    Waist,
    /// 无法判断或低置信。
    #[default]
    Unknown,
}

/// 速度来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FusionSource {
    /// GPS 新鲜且可信。
    #[default]
    Gps,
    /// GPS 断档或弱信号，由步频 × 步长桥接。
    ImuEstimate,
    /// GPS 与 IMU 按质量加权融合。
    Fused,
}

/// 统一输出快照，约每秒一条。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MotionSnapshot {
    /// 快照对应的采样时间戳（毫秒）。
    pub t_ms: i64,
    /// 当前是否处于运动状态。
    pub moving: bool,
    /// 运动置信度 0..=1。
    pub motion_confidence: f32,
    /// 自动分类的佩戴位置。
    pub placement: Placement,
    /// 佩戴位置分类置信度 0..=1。
    pub placement_confidence: f32,
    /// 步频（步/分钟）；静止或无步态时为 `None`。
    pub cadence_spm: Option<f32>,
    /// 步频置信度 0..=1。
    pub cadence_confidence: f32,
    /// 当前佩戴位置下的步长（米）；未校准时为 `None`。
    pub stride_m: Option<f32>,
    /// IMU 估算速度（米/秒）；未校准时为 0。
    pub estimated_speed_mps: f32,
    /// IMU 估算累计距离（米）；未校准时不累计。
    pub estimated_distance_m: f64,
    /// 当前佩戴位置是否已完成 GPS 步长校准。
    pub stride_calibrated: bool,
    /// GPS + IMU 融合后的瞬时速度（米/秒）。
    pub fused_speed_mps: f32,
    /// 融合速度来源。
    pub source: FusionSource,
    /// GPS 已断档多久（毫秒）；从未收到 GPS 时为 `None`。
    pub gps_stale_ms: Option<u64>,
    /// 垂直振幅（米，峰峰值）；手持/未知或低置信时为 `None`。
    pub vertical_osc_m: Option<f32>,
    /// 冲击峰值（g）；手持/未知或低置信时为 `None`。
    pub impact_g: Option<f32>,
    /// 节奏规律性 0..=1。
    pub rhythm_regularity: f32,
    /// 步频稳定性 0..=1。
    pub cadence_stability: f32,
    /// 疲劳代理分数 0..=1（非医疗结论）。
    pub fatigue_score: f32,
}

impl Default for MotionSnapshot {
    fn default() -> Self {
        Self {
            t_ms: 0,
            moving: false,
            motion_confidence: 0.0,
            placement: Placement::Unknown,
            placement_confidence: 0.0,
            cadence_spm: None,
            cadence_confidence: 0.0,
            stride_m: None,
            estimated_speed_mps: 0.0,
            estimated_distance_m: 0.0,
            stride_calibrated: false,
            fused_speed_mps: 0.0,
            source: FusionSource::Gps,
            gps_stale_ms: None,
            vertical_osc_m: None,
            impact_g: None,
            rhythm_regularity: 0.0,
            cadence_stability: 0.0,
            fatigue_score: 0.0,
        }
    }
}
