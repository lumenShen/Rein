//! # run-motion：手机 IMU 跑步算法
//!
//! 纯算法 crate：不访问文件、不联网、不依赖 `nsh` 或其它 rein crate，
//! 只依赖 `serde` 用于状态/快照序列化。所有派生结构都可以用 serde 导出/导入。
//!
//! ## 输入
//!
//! [`ImuSample`]：一条线性加速度（m/s²，已去重力）+ 陀螺（rad/s）采样，带毫秒时间戳。
//! 典型采样率 50 Hz，但窗口逻辑按时间戳工作。
//!
//! ## 模块与公开 API
//!
//! - [`types`]：`ImuSample`、`Placement`、`FusionSource`、`MotionSnapshot`。
//! - [`placement`]：[`PlacementClassifier`] —— 2 秒滑窗自动分类
//!   `Hand` / `Pocket` / `Waist`，连续两次一致才切换（迟滞），低置信回落 `Unknown`，
//!   输出 `placement_confidence`。
//! - [`cadence`]：[`CadenceDetector`] —— 4 秒滑窗频谱主峰检测步频，
//!   覆盖 120–220 spm（实际支持 45–252 spm），静止/无步态输出 `None`
//!   与 0 置信度；输出 `cadence_spm`、`cadence_confidence`、`cadence_stability`。
//! - [`stride`]：[`StrideCalibrator`] —— GPS 有效且步频可信时校准步长，
//!   按 `Placement` 分别保存，0.4–2.5 m、中值 + 慢更新、至少 3 次观测才生效；
//!   未校准时 `stride_for` 为 `None`，不伪造速度/距离。
//! - [`autopause`]：[`AutoPauseController`] —— `on_user_start` 后才 armed；
//!   持续静止 5 s 自动 `Pause`，连续运动 3 s 自动 `Resume`；
//!   `on_user_pause` 后绝不被传感器自动恢复；GPS 仍移动时不会误停。
//! - [`fusion`]：[`MotionFusion`] —— GPS 新鲜时用 GPS；断档/弱信号时用
//!   步频 × 步长桥接（来源 `ImuEstimate`）；宽限期按质量加权（`Fused`）；
//!   GPS 恢复后回到 `Gps`；输出 `fused_speed_mps`、`source`、`gps_stale_ms`。
//! - [`form`]：[`FormEstimator`] —— 跑姿/疲劳代理：
//!   `vertical_osc_m`、`impact_g`、`rhythm_regularity`、`cadence_stability`、
//!   `fatigue_score`（后程步频下降 / 垂直振幅上升 / 节奏波动增大）；
//!   手持、未知或低置信时 `vertical_osc_m` 与 `impact_g` 为 `None`。非医疗结论。
//! - [`processor`]：[`MotionProcessor`] —— 统一入口：
//!
//! ```ignore
//! let mut p = MotionProcessor::new();
//! for sample in imu_stream {
//!     if let Some(snapshot) = p.push_sample(sample) {
//!         // 约每秒一条 MotionSnapshot
//!     }
//! }
//! p.set_gps_speed(3.0, 5.0, now_ms); // GPS 有效时校准 + 融合
//! let last = p.snapshot();
//! p.reset();
//! ```
//!
//! ## 序列化
//!
//! `ImuSample`、`Placement`、`FusionSource`、`MotionSnapshot`、`StrideCalibrator`
//! 均实现 `serde::Serialize` / `serde::Deserialize`；`Placement` 与快照字段使用
//! `snake_case`（例如 `"pocket"`、`"imu_estimate"`）。

#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod autopause;
pub mod cadence;
pub mod form;
pub mod fusion;
pub mod placement;
pub mod processor;
mod signal;
pub mod stride;
pub mod types;

pub use autopause::{
    AUTO_PAUSE_STILL_MS, AUTO_RESUME_MOVING_MS, AutoPauseAction, AutoPauseController,
};
pub use cadence::{CADENCE_MAX_SPM, CADENCE_MIN_SPM, CadenceDetector};
pub use form::{FormEstimator, FormReading};
pub use fusion::{
    FusionReading, GPS_FRESH_MS, GPS_GRACE_MS, GPS_MAX_ACCURACY_M, MotionFusion,
};
pub use placement::PlacementClassifier;
pub use processor::MotionProcessor;
pub use stride::{STRIDE_MAX_M, STRIDE_MIN_M, StrideCalibrator};
pub use types::{FusionSource, ImuSample, MotionSnapshot, Placement};
