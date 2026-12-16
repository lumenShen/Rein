//! 跑步原生模块（nshm）。
//!
//! 这一层把 [rein-run-engine] 的引擎、轨迹点与实时快照包成 TSX 可调用的
//! 类；定位由平台层注入（Android `LocationManager` / Windows `Geolocator`）。
//! 当前先落 **引擎 + 轨迹 + 快照 + 注入 fix**，让桌面回放/真机 GPS 共用同一条
//! 结算路径；平台定位在本文件末尾的 `location` 模块里按 target 实现。
//!
//! 时间基准：`Fix.t` 是 epoch 毫秒（平台给的原值），引擎内部的 `elapsed_ms`
//! 是运动毫秒；轨迹点只存运动毫秒。改系统时间不会让配速跳变。

#![allow(clippy::missing_errors_doc)]

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(target_os = "android")]
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use rein_run_engine::{
    RunEngine, SummaryError, SummaryInput, TrackPoint, accepted_point, summarize,
};
use rein_domain::run::{
    RunAlgorithm, RunGapSummary, RunGoal, RunSource, RunSummary, RunTrackRef, TrackEncoding,
};

use nsh_core::prelude::*;

/// 平台定位线程产出的原始 fix（含海拔）。
#[derive(Debug, Clone, Copy)]
pub struct RawFix {
    pub fix: rein_run_engine::Fix,
    pub alt_m: Option<f64>,
    pub alt_acc_m: Option<f64>,
}

/// 平台定位线程把 fix 推进这个队列；后台 worker（`poll()` 兜底）消费。
pub type FixQueue = Arc<Mutex<Vec<RawFix>>>;

/// 一条原始 IMU 样本（线性加速度/加速度计 + 陀螺仪）。
///
/// 只在 native 内存队列与环形缓冲里流转：不落盘，也不逐样本传给 JS。
#[derive(Debug, Clone, Copy)]
pub struct RawImuSample {
    pub t_ms: i64,
    pub ax: f64,
    pub ay: f64,
    pub az: f64,
    pub gx: f64,
    pub gy: f64,
    pub gz: f64,
}

/// 平台传感器线程把样本推进这个队列；后台 worker 每轮取空写入内存环形缓冲。
pub type ImuQueue = Arc<Mutex<Vec<RawImuSample>>>;

use run_motion::{
    AutoPauseAction, AutoPauseController, FusionSource, ImuSample, MotionProcessor,
    MotionSnapshot, StrideCalibrator,
};

/// 把 `run-motion` 快照映射成对 TS 友好的 JSON：
/// - 未校准时步幅/估算速度/距离为 null（不伪造）；
/// - `source` → `speed_source`，枚举值 `gps/imu_estimate/fused`；
/// - 记录类指标在不可用时为 null。
fn motion_snapshot_json(snapshot: &MotionSnapshot) -> serde_json::Value {
    let calibrated = snapshot.stride_calibrated && snapshot.stride_m.is_some();
    let source = match snapshot.source {
        FusionSource::Gps => "gps",
        FusionSource::ImuEstimate => "imu_estimate",
        FusionSource::Fused => "fused",
    };
    let has_cadence = snapshot.cadence_spm.is_some();
    serde_json::json!({
        "t_ms": snapshot.t_ms,
        "placement": snapshot.placement,
        "placement_confidence": snapshot.placement_confidence,
        "cadence_spm": snapshot.cadence_spm,
        "cadence_confidence": snapshot.cadence_confidence,
        "stride_m": if calibrated { snapshot.stride_m } else { None },
        "estimated_speed_mps": if calibrated { Some(snapshot.estimated_speed_mps) } else { None },
        "estimated_distance_m": if calibrated { Some(snapshot.estimated_distance_m) } else { None },
        "fused_speed_mps": snapshot.fused_speed_mps,
        "stride_calibrated": calibrated,
        "speed_source": source,
        "gps_stale_ms": snapshot.gps_stale_ms.map(|v| v as i64),
        "vertical_osc_m": snapshot.vertical_osc_m,
        "impact_g": snapshot.impact_g,
        "rhythm_regularity": if has_cadence { Some(snapshot.rhythm_regularity) } else { None },
        "cadence_stability": if has_cadence { Some(snapshot.cadence_stability) } else { None },
        "fatigue_score": if has_cadence && snapshot.fatigue_score > 0.0 {
            Some(snapshot.fatigue_score)
        } else {
            None
        },
        "moving": snapshot.moving,
        "motion_confidence": snapshot.motion_confidence,
    })
}

fn load_motion_calibrator(path: &std::path::Path) -> Option<StrideCalibrator> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<StrideCalibrator>(&raw).ok()
}

fn save_motion_calibrator(path: &std::path::Path, calibrator: &StrideCalibrator) {
    if let Ok(bytes) = serde_json::to_vec(calibrator) {
        let _ = std::fs::write(path, bytes);
    }
}

/// `Inner` 里保留的最近 IMU 样本数（仅内存）。
const IMU_RING_CAPACITY: usize = 4000;
/// Android JNI 队列的待消费上限，worker 尚未启动时避免无限增长。
#[cfg(target_os = "android")]
const IMU_QUEUE_MAX_PENDING: usize = 8192;
/// 后台 worker 的轮询间隔。
const WORKER_TICK: std::time::Duration = std::time::Duration::from_millis(200);

/// 开跑前的单次定位结果缓存（用于地图「跟随」与打开跑步页时自动居中当前位置）。
#[derive(Debug, Clone, Default)]
struct PreviewLocationState {
    lat: Option<f64>,
    lon: Option<f64>,
    acc_m: Option<f64>,
    t_ms: i64,
    pending: bool,
    error: Option<String>,
}

type PreviewLocationSlot = Arc<Mutex<PreviewLocationState>>;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct ActiveRunMeta {
    run_id: String,
    track_id: String,
    started_at_ms: i64,
    auto_pause: bool,
}

#[derive(Debug, serde::Deserialize)]
struct StoredTrackLine {
    t: i64,
    lat: f64,
    lon: f64,
    acc: f64,
    #[serde(default)]
    alt: Option<f64>,
    #[serde(default, rename = "altAcc")]
    alt_acc: Option<f64>,
    #[serde(default)]
    brk: bool,
}

/// 平台定位可接受的水平精度门（米）。
///
/// Windows 桌面的 WinRT `Geolocator` 没有 GNSS，实测精度常在 50–100 m；沿用
/// 手机 GPS 的 30 m 精度门会把每一个 fix 都丢掉，导致跑步记录与专业数据全空。
/// 因此 Windows 桌面把精度门放宽到 150 m（跳变/防抖/断档等其余闸门不变），
/// 其它平台仍保持 v2 的 30 m。
#[cfg(all(feature = "windows-location", target_os = "windows"))]
const PLATFORM_ACCURACY_GATE_M: f64 = 150.0;
#[cfg(not(all(feature = "windows-location", target_os = "windows")))]
const PLATFORM_ACCURACY_GATE_M: f64 = rein_run_engine::engine::spec::ACC_GATE_M;

fn configure_platform_engine(engine: &mut RunEngine) {
    engine.set_accuracy_gate_m(PLATFORM_ACCURACY_GATE_M);
}

/// 一场跑步的全部可变运行时状态。由 `RunTracker`（JS 线程）与后台 worker
/// 线程共享同一把锁；任何方法在持锁期间都不得再次锁同一把锁。
struct Inner {
    engine: Option<RunEngine>,
    track: Vec<TrackPoint>,
    pending: VecDeque<TrackPoint>,
    started_at_ms: i64,
    ended_at_ms: i64,
    active_wall_ms: i64,
    active_since_ms: Option<i64>,
    manual_pause_started_ms: Option<i64>,
    auto_pause: bool,
    manual_paused: bool,
    manual_paused_s: u32,
    gap_credit_m: u32,
    run_id: String,
    data_dir: PathBuf,
    track_id: String,
    track_file: Option<File>,
    last_fix_ms: i64,
    last_acc_m: Option<f64>,
    location_error: Option<String>,
    last_platform_fix: i64,
    worker_active: bool,
    /// 最近 IMU 原始样本（定长环形缓冲；仅内存，不落盘）。
    /// 运动算法扩展点：后续 `MotionProcessor` 在这里读取/消费。
    imu_ring: VecDeque<RawImuSample>,
    /// 本场累计接收的 IMU 样本数（临时观测字段）。
    imu_received: u64,
    /// IMU 运动算法（步频/放置/步幅/跑姿/融合）。
    motion: MotionProcessor,
    /// IMU 自动暂停/恢复控制器（只有用户点击开始后才 armed）。
    motion_auto_pause: AutoPauseController,
    /// 最近一条 IMU 样本时间（用于判断传感器是否仍在出数）。
    last_imu_t_ms: Option<i64>,
    /// 上一个 fix 的位置，用于计算实时 GPS 速度喂给融合/校准。
    last_motion_gps: Option<(i64, f64, f64)>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            engine: None,
            track: Vec::new(),
            pending: VecDeque::new(),
            started_at_ms: 0,
            ended_at_ms: 0,
            active_wall_ms: 0,
            active_since_ms: None,
            manual_pause_started_ms: None,
            auto_pause: true,
            manual_paused: false,
            manual_paused_s: 0,
            gap_credit_m: 0,
            run_id: String::new(),
            data_dir: PathBuf::new(),
            track_id: String::new(),
            track_file: None,
            last_fix_ms: 0,
            last_acc_m: None,
            location_error: None,
            last_platform_fix: 0,
            worker_active: false,
            imu_ring: VecDeque::new(),
            imu_received: 0,
            motion: MotionProcessor::new(),
            motion_auto_pause: AutoPauseController::new(),
            last_imu_t_ms: None,
            last_motion_gps: None,
        }
    }
}

/// 后台 worker 的控制句柄。
struct WorkerHandle {
    stop: Arc<AtomicBool>,
    join: Option<std::thread::JoinHandle<()>>,
}

fn lock_inner(inner: &Arc<Mutex<Inner>>) -> std::sync::MutexGuard<'_, Inner> {
    inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 以 20ms 小步睡眠，保证 stop 后 worker 能迅速退出，join 不至于卡一个完整 tick。
fn sleep_interruptible(stop: &AtomicBool, total: std::time::Duration) {
    use std::time::Duration;
    let step = Duration::from_millis(20);
    let mut left = total;
    while left > Duration::ZERO {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let chunk = left.min(step);
        std::thread::sleep(chunk);
        left -= chunk;
    }
}

fn worker_loop(
    inner: Arc<Mutex<Inner>>,
    fixes: FixQueue,
    imu_queue: ImuQueue,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(Ordering::Relaxed) {
        sleep_interruptible(&stop, WORKER_TICK);
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let mut guard = lock_inner(&inner);
        guard.worker_tick(&fixes, &imu_queue);
    }
    lock_inner(&inner).worker_active = false;
}

/// 一场跑步的运行时（轻量句柄：状态在 `Inner`，消费由后台 worker 驱动）。
#[class]
pub struct RunTracker {
    inner: Arc<Mutex<Inner>>,
    fixes: FixQueue,
    imu_queue: ImuQueue,
    worker: Option<WorkerHandle>,
    location_stop: Option<Arc<AtomicBool>>,
    preview_location: PreviewLocationSlot,
}

impl Default for RunTracker {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::default())),
            fixes: Arc::new(Mutex::new(Vec::new())),
            imu_queue: Arc::new(Mutex::new(Vec::new())),
            worker: None,
            location_stop: None,
            preview_location: Arc::new(Mutex::new(PreviewLocationState::default())),
        }
    }
}

impl Drop for RunTracker {
    fn drop(&mut self) {
        self.stop_worker();
        self.stop_platform_location();
    }
}

impl RunTracker {
    fn stop_worker(&mut self) {
        if let Some(mut worker) = self.worker.take() {
            worker.stop.store(true, Ordering::Relaxed);
            if let Some(join) = worker.join.take()
                && join.thread().id() != std::thread::current().id()
            {
                let _ = join.join();
            }
        }
        lock_inner(&self.inner).worker_active = false;
    }

    fn ensure_worker(&mut self) {
        if self.worker.is_some() {
            return;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let thread_stop = stop.clone();
        let inner = self.inner.clone();
        let fixes = self.fixes.clone();
        let imu_queue = self.imu_queue.clone();
        {
            let mut guard = lock_inner(&self.inner);
            guard.worker_active = true;
        }
        match std::thread::Builder::new()
            .name("rein-run-worker".into())
            .spawn(move || worker_loop(inner, fixes, imu_queue, thread_stop))
        {
            Ok(join) => self.worker = Some(WorkerHandle { stop, join: Some(join) }),
            Err(_) => {
                lock_inner(&self.inner).worker_active = false;
            }
        }
    }

    /// 开始一场跑步；`auto_pause` 用 v2 默认 600/540。
    pub fn start(
        &mut self,
        data_dir: String,
        run_id: String,
        track_id: String,
        auto_pause: bool,
    ) -> String {
        if !valid_id(&run_id) {
            return error_json("run_id 只允许字母数字、-、_");
        }
        self.stop_platform_location();
        self.stop_worker();
        self.fixes.lock().map(|mut queue| queue.clear()).ok();
        self.imu_queue.lock().map(|mut queue| queue.clear()).ok();
        {
            let mut inner = lock_inner(&self.inner);
            inner.reset_for_start(data_dir, run_id, track_id, auto_pause);
        }
        self.ensure_worker();
        json_string(&serde_json::json!({ "ok": true }))
    }

    /// 注入一个 fix（测试、回放与平台定位共用）。返回是否被引擎入账。
    pub fn inject_fix(
        &mut self,
        t_ms: i64,
        lat: f64,
        lon: f64,
        acc: f64,
        alt_m: Option<f64>,
        alt_acc_m: Option<f64>,
    ) -> bool {
        let mut inner = lock_inner(&self.inner);
        inner.inject_fix(t_ms, lat, lon, acc, alt_m, alt_acc_m)
    }

    /// 手动暂停/继续。
    pub fn set_paused(&mut self, paused: bool) -> String {
        let mut inner = lock_inner(&self.inner);
        inner.set_paused(paused)
    }

    /// 拉取实时快照；同时消费平台线程推来的 fix 与待发点，
    /// 并排空 IMU 内存队列（后台 worker 也在做同样的事，二者不会重复消费）。
    pub fn poll(&mut self) -> String {
        let mut inner = lock_inner(&self.inner);
        inner.drain_platform(&self.fixes);
        inner.drain_imu_from(&self.imu_queue);
        inner.update_motion_auto_pause(now_ms());
        inner.live_json()
    }

    /// 增量点（运动毫秒 > since）。
    pub fn points(&mut self, since_ms: i64) -> String {
        let inner = lock_inner(&self.inner);
        inner.points_json(since_ms)
    }

    /// 结束并结算；失败返回 `{ "error": ... }`。
    pub fn finish(&mut self, weight_kg: f64) -> String {
        if lock_inner(&self.inner).engine.is_none() {
            return error_json("没有进行中的跑步");
        }
        self.stop_platform_location();
        self.stop_worker();
        let mut inner = lock_inner(&self.inner);
        inner.finish(&self.fixes, weight_kg)
    }

    /// 放弃本场。
    pub fn cancel(&mut self) -> String {
        self.stop_platform_location();
        self.stop_worker();
        let mut inner = lock_inner(&self.inner);
        inner.cancel(&self.fixes)
    }

    /// 进程异常重启后从 `active_run.json` 与增量 JSONL 恢复未完成的跑步。
    pub fn recover(&mut self, data_dir: String) -> String {
        let dir = if data_dir.is_empty() {
            default_data_dir()
        } else {
            PathBuf::from(data_dir)
        };
        let meta_path = dir.join("active_run.json");
        let Ok(raw_meta) = std::fs::read_to_string(&meta_path) else {
            return json_string(&serde_json::json!({ "recovered": false }));
        };
        let Ok(meta) = serde_json::from_str::<ActiveRunMeta>(&raw_meta) else {
            return json_string(&serde_json::json!({ "recovered": false }));
        };
        if !valid_id(&meta.run_id) {
            return json_string(&serde_json::json!({ "recovered": false }));
        }
        self.stop_platform_location();
        self.stop_worker();
        self.fixes.lock().map(|mut queue| queue.clear()).ok();
        self.imu_queue.lock().map(|mut queue| queue.clear()).ok();
        let (result, recovered) = {
            let mut inner = lock_inner(&self.inner);
            let result = inner.recover_with_meta(dir, meta);
            let ok = result.contains("\"recovered\":true");
            if ok {
                inner.worker_active = true;
            }
            (result, ok)
        };
        if recovered {
            self.ensure_worker();
        }
        result
    }

    fn stop_platform_location(&mut self) {
        if let Some(flag) = self.location_stop.take() {
            flag.store(true, Ordering::Relaxed);
        }
        stop_location();
    }

    /// 状态/能力。
    pub fn status(&self) -> String {
        let inner = lock_inner(&self.inner);
        json_string(&serde_json::json!({
            "supported": cfg!(any(target_os = "windows", target_os = "android")),
            "platform": std::env::consts::OS,
            "active": inner.engine.is_some(),
            "track_id": inner.track_id,
            "run_id": inner.run_id,
            "worker_active": inner.worker_active,
        }))
    }

    /// 直接把一条原始 IMU 样本写入内存环形缓冲（后续运动算法 / 测试入口）。
    pub fn ingest_imu_sample(&mut self, sample: RawImuSample) {
        lock_inner(&self.inner).ingest_imu_sample(sample);
    }

    /// 把 `imu_queue` 取空并写入内存环形缓冲；返回本次接收的样本数。
    pub fn drain_imu(&mut self) -> usize {
        let mut inner = lock_inner(&self.inner);
        inner.drain_imu_from(&self.imu_queue)
    }
}

impl Inner {
    fn reset_for_start(
        &mut self,
        data_dir: String,
        run_id: String,
        track_id: String,
        auto_pause: bool,
    ) {
        self.track_file = None;
        let mut engine = RunEngine::new(
            if auto_pause { 600 } else { 0 },
            if auto_pause { 540 } else { 0 },
            0,
            0.0,
        );
        configure_platform_engine(&mut engine);
        self.engine = Some(engine);
        self.track.clear();
        self.pending.clear();
        self.started_at_ms = now_ms();
        self.ended_at_ms = 0;
        self.active_wall_ms = 0;
        self.active_since_ms = Some(self.started_at_ms);
        self.manual_pause_started_ms = None;
        self.auto_pause = auto_pause;
        self.last_fix_ms = 0;
        self.last_acc_m = None;
        self.location_error = None;
        self.last_platform_fix = 0;
        self.manual_paused = false;
        self.manual_paused_s = 0;
        self.gap_credit_m = 0;
        self.run_id = run_id;
        self.data_dir = if data_dir.is_empty() {
            default_data_dir()
        } else {
            PathBuf::from(data_dir)
        };
        self.motion = match load_motion_calibrator(&self.data_dir.join("motion_calibration.json")) {
            Some(calibrator) => MotionProcessor::with_calibrator(calibrator),
            None => MotionProcessor::new(),
        };
        self.motion_auto_pause = AutoPauseController::new();
        self.motion_auto_pause.on_user_start();
        self.last_imu_t_ms = None;
        self.last_motion_gps = None;
        self.track_id = track_id;
        self.worker_active = false;
        self.imu_ring.clear();
        self.imu_received = 0;
        self.open_track_file(false);
        self.write_active_meta();
    }

    fn inject_fix(
        &mut self,
        t_ms: i64,
        lat: f64,
        lon: f64,
        acc: f64,
        alt_m: Option<f64>,
        alt_acc_m: Option<f64>,
    ) -> bool {
        if !lat.is_finite() || !lon.is_finite() || !acc.is_finite() || t_ms <= 0 {
            return false;
        }
        let Some(engine) = self.engine.as_mut() else {
            return false;
        };
        let fix = rein_run_engine::Fix {
            t: t_ms,
            lat,
            lon,
            acc,
        };
        self.last_fix_ms = t_ms;
        self.last_acc_m = Some(acc);
        let was_auto_paused = engine.auto_paused;
        let outcome = engine.on_fix(fix);
        let is_auto_paused = engine.auto_paused;
        let engine_speed_mps = engine
            .pace_sec_per_km
            .filter(|pace| pace.is_finite() && *pace > 0.0)
            .map(|pace| 1_000.0 / pace);
        let raw_gps_speed_mps = self
            .last_motion_gps
            .and_then(|(prev_t, prev_lat, prev_lon)| {
                let dt_s = (t_ms - prev_t) as f64 / 1_000.0;
                if (0.05..=15.0).contains(&dt_s) {
                    Some(rein_run_engine::haversine_m(prev_lat, prev_lon, lat, lon) / dt_s)
                } else {
                    None
                }
            });
        self.last_motion_gps = Some((t_ms, lat, lon));
        if let Some(speed_mps) = engine_speed_mps.or(raw_gps_speed_mps) {
            self.motion
                .set_gps_speed(speed_mps as f32, acc as f32, t_ms);
        }
        if !was_auto_paused && is_auto_paused {
            self.flush_active_wall();
        } else if was_auto_paused && !is_auto_paused && !self.manual_paused {
            self.active_since_ms = Some(now_ms());
        }
        if matches!(outcome.gap, Some(rein_run_engine::GapKind::Fast)) {
            self.gap_credit_m = self
                .gap_credit_m
                .saturating_add(outcome.gap_credit_m.round().max(0.0) as u32);
        }
        let Some(mut point) = accepted_point(&outcome, fix) else {
            return false;
        };
        point = point.with_alt(alt_m, alt_acc_m);
        self.track.push(point);
        self.pending.push_back(point);
        self.append_track_point(&point);
        true
    }

    fn set_paused(&mut self, paused: bool) -> String {
        if self.engine.is_none() {
            return error_json("没有进行中的跑步");
        }
        if paused && !self.manual_paused {
            self.flush_active_wall();
            self.manual_paused = true;
            self.manual_pause_started_ms = Some(now_ms());
            self.motion_auto_pause.on_user_pause();
            if let Some(engine) = self.engine.as_mut() {
                engine.set_manual_paused(true);
            }
        } else if !paused && self.manual_paused {
            if let Some(pause_start) = self.manual_pause_started_ms.take() {
                let paused_delta = (now_ms().saturating_sub(pause_start).max(0) / 1_000) as u32;
                self.manual_paused_s = self.manual_paused_s.saturating_add(paused_delta);
            }
            self.manual_paused = false;
            self.motion_auto_pause.on_user_resume();
            let auto_paused = self
                .engine
                .as_ref()
                .map(|engine| engine.auto_paused)
                .unwrap_or(false);
            if !auto_paused {
                self.active_since_ms = Some(now_ms());
            }
            if let Some(engine) = self.engine.as_mut() {
                engine.set_manual_paused(false);
            }
        }
        self.live_json()
    }

    fn points_json(&self, since_ms: i64) -> String {
        let fresh: Vec<_> = self
            .pending
            .iter()
            .filter(|point| point.t_ms > since_ms)
            .copied()
            .collect();
        let rows: Vec<_> = fresh
            .iter()
            .map(|point| {
                serde_json::json!({
                    "t_ms": point.t_ms,
                    "lat": point.lat,
                    "lon": point.lon,
                    "acc_m": point.acc_m,
                    "alt_m": point.alt_m,
                    "alt_acc_m": point.alt_acc_m,
                    "brk": point.brk,
                })
            })
            .collect();
        json_string(&serde_json::json!(rows))
    }

    fn finish(&mut self, fixes: &FixQueue, weight_kg: f64) -> String {
        let Some(_) = self.engine.as_mut() else {
            return error_json("没有进行中的跑步");
        };
        self.drain_fixes_from(fixes);
        self.flush_active_wall();
        if let Some(pause_start) = self.manual_pause_started_ms.take() {
            let paused_delta = (now_ms().saturating_sub(pause_start).max(0) / 1_000) as u32;
            self.manual_paused_s = self.manual_paused_s.saturating_add(paused_delta);
        }
        self.ended_at_ms = now_ms();
        let motion_snapshot = self.motion.snapshot();
        if !self.run_id.is_empty() && !self.data_dir.as_os_str().is_empty() {
            save_motion_calibrator(
                &self.data_dir.join("motion_calibration.json"),
                self.motion.calibrator(),
            );
            if self.imu_received > 0 {
                let motion_json = motion_snapshot_json(&motion_snapshot);
                if let Ok(bytes) = serde_json::to_vec(&motion_json) {
                    let _ = std::fs::write(
                        self.data_dir.join(format!("{}.motion.json", self.run_id)),
                        bytes,
                    );
                }
            }
        }
        self.motion_auto_pause = AutoPauseController::new();
        self.last_imu_t_ms = None;
        let engine = self.engine.take().expect("checked above");
        self.track_file = None;
        self.remove_active_meta();
        self.imu_ring.clear();
        self.worker_active = false;
        self.last_motion_gps = None;
        if self.track.is_empty() {
            let elapsed = engine.elapsed_ms.max(self.active_wall_ms).max(0) as u64;
            return json_string(&manual_summary(
                &self.track_id,
                self.started_at_ms,
                self.ended_at_ms,
                elapsed,
                self.manual_paused_s,
            ));
        }
        let input = SummaryInput {
            track: &self.track,
            track_id: rein_domain::ids::RunTrackId::parse(&self.track_id)
                .unwrap_or_else(|_| rein_domain::ids::RunTrackId::new()),
            started_at_ms: self.started_at_ms,
            ended_at_ms: self.ended_at_ms,
            paused_s: self.manual_paused_s,
            auto_paused_s: (engine.auto_pause_ms.max(0) / 1_000) as u32,
            auto_pause_count: engine.auto_pause_count.min(u16::MAX as u32) as u16,
            gap_credit_m: self.gap_credit_m,
            goal: RunGoal::Open,
            source: RunSource::Gps,
            weight_kg,
            kcal_override: None,
        };
        match summarize(&engine, input) {
            Ok(summary) => {
                let path = self.track_path();
                if !path.exists() {
                    let _ = write_track(&path, &self.track);
                }
                json_string(&summary)
            }
            Err(error) => error_json(&summary_error(&error)),
        }
    }

    fn cancel(&mut self, fixes: &FixQueue) -> String {
        self.engine = None;
        self.track.clear();
        self.pending.clear();
        fixes.lock().map(|mut queue| queue.clear()).ok();
        self.track_file = None;
        self.remove_active_meta();
        if !self.run_id.is_empty() && !self.data_dir.as_os_str().is_empty() {
            save_motion_calibrator(
                &self.data_dir.join("motion_calibration.json"),
                self.motion.calibrator(),
            );
        }
        self.motion_auto_pause = AutoPauseController::new();
        self.motion.reset();
        self.last_imu_t_ms = None;
        self.last_motion_gps = None;
        self.imu_ring.clear();
        self.imu_received = 0;
        self.worker_active = false;
        if !self.run_id.is_empty() {
            let _ = std::fs::remove_file(self.track_path());
        }
        json_string(&serde_json::json!({ "ok": true }))
    }

    fn recover_with_meta(&mut self, dir: PathBuf, meta: ActiveRunMeta) -> String {
        self.track_file = None;
        self.data_dir = dir;
        self.motion = match load_motion_calibrator(&self.data_dir.join("motion_calibration.json")) {
            Some(calibrator) => MotionProcessor::with_calibrator(calibrator),
            None => MotionProcessor::new(),
        };
        self.motion_auto_pause = AutoPauseController::new();
        self.motion_auto_pause.on_user_start();
        self.last_imu_t_ms = None;
        self.last_motion_gps = None;
        self.run_id = meta.run_id.clone();
        self.track_id = meta.track_id.clone();
        self.started_at_ms = meta.started_at_ms;
        self.ended_at_ms = 0;
        self.auto_pause = meta.auto_pause;
        self.manual_paused = false;
        self.manual_paused_s = 0;
        self.gap_credit_m = 0;
        self.last_fix_ms = 0;
        self.last_acc_m = None;
        self.location_error = None;
        self.last_platform_fix = 0;
        self.track.clear();
        self.pending.clear();
        self.imu_ring.clear();
        self.imu_received = 0;
        self.worker_active = false;

        let mut engine = RunEngine::new(
            if meta.auto_pause { 600 } else { 0 },
            if meta.auto_pause { 540 } else { 0 },
            0,
            0.0,
        );
        configure_platform_engine(&mut engine);
        let track_path = self.track_path();
        if let Ok(file) = File::open(&track_path) {
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(stored) = serde_json::from_str::<StoredTrackLine>(trimmed) else {
                    continue;
                };
                let t_ms = meta.started_at_ms.saturating_add(stored.t);
                let fix = rein_run_engine::Fix {
                    t: t_ms,
                    lat: stored.lat,
                    lon: stored.lon,
                    acc: stored.acc,
                };
                let outcome = engine.on_fix(fix);
                if matches!(outcome.gap, Some(rein_run_engine::GapKind::Fast)) {
                    self.gap_credit_m = self
                        .gap_credit_m
                        .saturating_add(outcome.gap_credit_m.round().max(0.0) as u32);
                }
                let point = TrackPoint {
                    t_ms: stored.t,
                    lat: stored.lat,
                    lon: stored.lon,
                    acc_m: stored.acc,
                    alt_m: stored.alt,
                    alt_acc_m: stored.alt_acc,
                    brk: stored.brk,
                };
                self.last_fix_ms = t_ms;
                self.last_acc_m = Some(stored.acc);
                self.track.push(point);
                self.pending.push_back(point);
            }
        }
        if self.track.is_empty() {
            self.remove_active_meta();
            return json_string(&serde_json::json!({ "recovered": false }));
        }
        let dist_m = engine.dist_m.max(0.0);
        let elapsed_ms = engine.elapsed_ms.max(0);
        self.active_wall_ms = elapsed_ms;
        self.active_since_ms = Some(now_ms());
        self.manual_pause_started_ms = None;
        self.engine = Some(engine);
        self.open_track_file(true);
        json_string(&serde_json::json!({
            "recovered": true,
            "run_id": self.run_id,
            "track_id": self.track_id,
            "points": self.track.len(),
            "distance_m": dist_m,
            "elapsed_ms": elapsed_ms,
        }))
    }

    fn track_path(&self) -> PathBuf {
        self.data_dir.join(format!("{}.jsonl", self.run_id))
    }

    fn active_meta_path(&self) -> PathBuf {
        self.data_dir.join("active_run.json")
    }

    fn open_track_file(&mut self, append: bool) {
        if self.run_id.is_empty() {
            return;
        }
        let path = self.track_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut opts = OpenOptions::new();
        opts.create(true).write(true);
        if append {
            opts.append(true);
        } else {
            opts.truncate(true);
        }
        self.track_file = opts.open(path).ok();
    }

    fn append_track_point(&mut self, point: &TrackPoint) {
        let Some(file) = self.track_file.as_mut() else {
            return;
        };
        if write_track_line(file, point).is_ok() {
            let _ = file.flush();
        }
    }

    fn write_active_meta(&self) {
        if self.run_id.is_empty() {
            return;
        }
        let path = self.active_meta_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let meta = ActiveRunMeta {
            run_id: self.run_id.clone(),
            track_id: self.track_id.clone(),
            started_at_ms: self.started_at_ms,
            auto_pause: self.auto_pause,
        };
        if let Ok(bytes) = serde_json::to_vec(&meta) {
            let _ = std::fs::write(path, bytes);
        }
    }

    fn remove_active_meta(&self) {
        if self.data_dir.as_os_str().is_empty() {
            return;
        }
        let _ = std::fs::remove_file(self.active_meta_path());
    }

    fn drain_fixes_from(&mut self, fixes: &FixQueue) -> usize {
        let incoming = match fixes.lock() {
            Ok(mut queue) => std::mem::take(&mut *queue),
            Err(_) => return 0,
        };
        let count = incoming.len();
        for raw in incoming {
            self.inject_fix(
                raw.fix.t,
                raw.fix.lat,
                raw.fix.lon,
                raw.fix.acc,
                raw.alt_m,
                raw.alt_acc_m,
            );
        }
        count
    }

    fn drain_platform(&mut self, fixes: &FixQueue) {
        #[cfg(target_os = "android")]
        {
            let mut last = self.last_platform_fix;
            poll_android_last_known(fixes, &mut last);
            self.last_platform_fix = last;
        }
        self.drain_fixes_from(fixes);
    }

    fn ingest_imu_sample(&mut self, sample: RawImuSample) {
        self.imu_received = self.imu_received.saturating_add(1);
        if self.imu_ring.len() >= IMU_RING_CAPACITY {
            self.imu_ring.pop_front();
        }
        self.imu_ring.push_back(sample);
    }

    fn drain_imu_from(&mut self, imu_queue: &ImuQueue) -> usize {
        let samples = match imu_queue.lock() {
            Ok(mut queue) => std::mem::take(&mut *queue),
            Err(_) => return 0,
        };
        let count = samples.len();
        let active = self.engine.is_some();
        for sample in samples {
            self.last_imu_t_ms = Some(sample.t_ms);
            self.ingest_imu_sample(sample);
            if active {
                let _ = self.motion.push_sample(ImuSample {
                    t_ms: sample.t_ms,
                    ax: sample.ax,
                    ay: sample.ay,
                    az: sample.az,
                    gx: sample.gx,
                    gy: sample.gy,
                    gz: sample.gz,
                });
            }
        }
        count
    }

    /// 把 IMU 运动状态喂给自动暂停/恢复状态机，并同步到唯一真源引擎。
    fn update_motion_auto_pause(&mut self, now_ms: i64) {
        if self.engine.is_none() || self.manual_paused {
            return;
        }
        let Some(engine) = self.engine.as_ref() else {
            return;
        };
        if !engine.enabled() {
            return;
        }
        let sensor_fresh = self
            .last_imu_t_ms
            .map(|t| (now_ms - t).clamp(0, 60_000) <= 2_500)
            .unwrap_or(false);
        if !sensor_fresh {
            return;
        }
        let snapshot = self.motion.snapshot();
        let gps_speed = engine
            .pace_sec_per_km
            .filter(|pace| pace.is_finite() && *pace > 0.0)
            .map(|pace| (1_000.0 / pace) as f32)
            .unwrap_or(0.0);
        let action = self.motion_auto_pause.update(
            snapshot.moving,
            snapshot.motion_confidence,
            gps_speed,
            now_ms,
        );
        match action {
            AutoPauseAction::Pause => {
                if let Some(engine) = self.engine.as_mut() {
                    if engine.motion_auto_pause(now_ms) {
                        self.flush_active_wall();
                    }
                }
            }
            AutoPauseAction::Resume => {
                if let Some(engine) = self.engine.as_mut() {
                    let _ = engine.motion_auto_resume(now_ms);
                    if !engine.auto_paused {
                        self.active_since_ms = Some(now_ms);
                    }
                }
            }
            AutoPauseAction::None => {}
        }
    }

    /// 后台 worker 每轮持锁执行：排空 fix/IMU 队列并更新内存状态/落盘。
    fn worker_tick(&mut self, fixes: &FixQueue, imu_queue: &ImuQueue) {
        if self.engine.is_none() {
            return;
        }
        self.drain_platform(fixes);
        self.drain_imu_from(imu_queue);
        self.update_motion_auto_pause(now_ms());
    }

    fn flush_active_wall(&mut self) {
        if let Some(since) = self.active_since_ms.take() {
            self.active_wall_ms = self
                .active_wall_ms
                .saturating_add(now_ms().saturating_sub(since).max(0));
        }
    }

    fn live_elapsed_ms(&self, engine: &RunEngine) -> i64 {
        let wall = match self.active_since_ms {
            Some(since) if !self.manual_paused && !engine.auto_paused => self
                .active_wall_ms
                .saturating_add(now_ms().saturating_sub(since).max(0)),
            _ => self.active_wall_ms,
        };
        engine.elapsed_ms.max(wall).max(0)
    }

    fn live_json(&self) -> String {
        let Some(engine) = self.engine.as_ref() else {
            return json_string(&serde_json::json!({
                "active": false,
                "worker_active": self.worker_active,
                "imu_samples": self.imu_received,
                "motion": null,
            }));
        };
        let motion_value = if self.imu_received > 0 {
            motion_snapshot_json(&self.motion.snapshot())
        } else {
            serde_json::Value::Null
        };
        json_string(&serde_json::json!({
            "active": true,
            "phase": if self.manual_paused { "paused" } else { "running" },
            "elapsed_ms": self.live_elapsed_ms(engine),
            "distance_m": engine.dist_m.max(0.0),
            "disp_m": engine.disp_m.max(0.0),
            "pace_s_per_km": engine.pace_sec_per_km,
            "auto_paused": engine.auto_paused,
            "last_fix_ms": self.last_fix_ms,
            "accuracy_m": self.last_acc_m,
            "location_error": self.location_error,
            "gps_level": match self.last_acc_m {
                Some(acc) if acc <= 10.0 => 3,
                Some(acc) if acc <= 25.0 => 2,
                Some(acc) if acc <= 50.0 => 1,
                Some(_) => 0,
                None => 0,
            },
            "gap_count": engine.gap_slow_count + engine.gap_fast_count + engine.gap_drop_count,
            "gap_seconds": engine.gap_ms.max(0) / 1_000,
            "points": self.track.len(),
            "worker_active": self.worker_active,
            "imu_samples": self.imu_received,
            "motion": motion_value,
        }))
    }
}

/// 直接读 `getLastKnownLocation`：监听器在某些模拟器/OEM 上不回调，
/// 但 `geo fix` 会更新 last known；1 Hz 读取作为兜底。
#[cfg(target_os = "android")]
fn poll_android_last_known(queue: &FixQueue, last: &mut i64) {
    let result = nsh::with_env(|env| {
        let android = ndk_context::android_context();
        // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
        let app_context = unsafe {
            nsh::jni::objects::JObject::from_raw(android.context().cast())
        };
        let service = env.new_string("location")?;
        let manager = env
            .call_method(
                &app_context,
                "getSystemService",
                "(Ljava/lang/String;)Ljava/lang/Object;",
                &[nsh::jni::objects::JValue::Object(&service)],
            )?
            .l()?;
        for name in ["gps", "network"] {
            let provider = env.new_string(name)?;
            let location = env
                .call_method(
                    &manager,
                    "getLastKnownLocation",
                    "(Ljava/lang/String;)Landroid/location/Location;",
                    &[nsh::jni::objects::JValue::Object(&provider)],
                )?
                .l()?;
            if location.is_null() {
                continue;
            }
            let time = env.call_method(&location, "getTime", "()J", &[])?.j()?;
            if time <= *last {
                continue;
            }
            *last = time;
            let lat = env.call_method(&location, "getLatitude", "()D", &[])?.d()?;
            let lon = env.call_method(&location, "getLongitude", "()D", &[])?.d()?;
            let acc = env.call_method(&location, "getAccuracy", "()F", &[])?.f()?;
            if let Ok(mut fixes) = queue.lock() {
                fixes.push(RawFix {
                    fix: rein_run_engine::Fix {
                        t: time,
                        lat,
                        lon,
                        acc: f64::from(acc),
                    },
                    alt_m: None,
                    alt_acc_m: None,
                });
            }
            return Ok(());
        }
        Ok(())
    });
    if let Err(error) = result {
        eprintln!("android last known location failed: {error}");
    }
}

/// 后台提示音/节拍器/TTS 桥：调用 Java `dev.rein.run.RunAudio`。
#[cfg(target_os = "android")]
fn android_start_metronome(bpm: i64, beats_per_bar: i64) -> bool {
    let result: Result<bool, nsh::jni::errors::Error> = nsh::with_env(|env| {
        let class = env.find_class("dev/rein/run/RunAudio")?;
        let value = env.call_static_method(
            &class,
            "startMetronome",
            "(II)Z",
            &[
                nsh::jni::objects::JValue::Int(bpm as i32),
                nsh::jni::objects::JValue::Int(beats_per_bar as i32),
            ],
        )?;
        Ok(value.z()?)
    });
    matches!(result, Ok(true))
}

#[cfg(target_os = "android")]
fn android_stop_metronome() {
    let _: Result<(), nsh::jni::errors::Error> = nsh::with_env(|env| {
        let class = env.find_class("dev/rein/run/RunAudio")?;
        env.call_static_method(&class, "stopMetronome", "()V", &[])?;
        Ok(())
    });
}

#[cfg(target_os = "android")]
fn android_play_cue(kind: &str, volume: f64) -> bool {
    let result: Result<bool, nsh::jni::errors::Error> = nsh::with_env(|env| {
        let class = env.find_class("dev/rein/run/RunAudio")?;
        let kind_java = env.new_string(kind)?;
        let value = env.call_static_method(
            &class,
            "playCue",
            "(Ljava/lang/String;F)Z",
            &[
                nsh::jni::objects::JValue::Object(&kind_java),
                nsh::jni::objects::JValue::Float(volume as f32),
            ],
        )?;
        Ok(value.z()?)
    });
    matches!(result, Ok(true))
}

#[cfg(target_os = "android")]
fn android_schedule_cue(at_ms: i64, kind: &str, text: &str) -> bool {
    let result: Result<bool, nsh::jni::errors::Error> = nsh::with_env(|env| {
        let android = ndk_context::android_context();
        // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
        let app_context = unsafe {
            nsh::jni::objects::JObject::from_raw(android.context().cast())
        };
        let class = env.find_class("dev/rein/run/RunAudio")?;
        let kind_java = env.new_string(kind)?;
        let text_java = env.new_string(text)?;
        let value = env.call_static_method(
            &class,
            "scheduleCue",
            "(JLjava/lang/String;Ljava/lang/String;Landroid/content/Context;)Z",
            &[
                nsh::jni::objects::JValue::Long(at_ms),
                nsh::jni::objects::JValue::Object(&kind_java),
                nsh::jni::objects::JValue::Object(&text_java),
                nsh::jni::objects::JValue::Object(&app_context),
            ],
        )?;
        Ok(value.z()?)
    });
    matches!(result, Ok(true))
}

#[cfg(target_os = "android")]
fn android_cancel_interval() {
    let _: Result<(), nsh::jni::errors::Error> = nsh::with_env(|env| {
        let class = env.find_class("dev/rein/run/RunAudio")?;
        env.call_static_method(&class, "cancelInterval", "()V", &[])?;
        Ok(())
    });
}

#[cfg(target_os = "android")]
fn android_speak(text: &str) -> bool {
    let result: Result<bool, nsh::jni::errors::Error> = nsh::with_env(|env| {
        let android = ndk_context::android_context();
        // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
        let app_context = unsafe {
            nsh::jni::objects::JObject::from_raw(android.context().cast())
        };
        let class = env.find_class("dev/rein/run/RunAudio")?;
        let text_java = env.new_string(text)?;
        let value = env.call_static_method(
            &class,
            "speak",
            "(Landroid/content/Context;Ljava/lang/String;)Z",
            &[
                nsh::jni::objects::JValue::Object(&app_context),
                nsh::jni::objects::JValue::Object(&text_java),
            ],
        )?;
        Ok(value.z()?)
    });
    matches!(result, Ok(true))
}

/// 前台服务把 fix 直接回调到这里；`start_location` 先设置。
#[cfg(target_os = "android")]
static ANDROID_SINK: OnceLock<FixQueue> = OnceLock::new();

/// 前台服务把 IMU 原始样本直接回调到这里；`start_location_with_imu` 先设置。
#[cfg(target_os = "android")]
static ANDROID_IMU_SINK: OnceLock<ImuQueue> = OnceLock::new();

/// `dev.rein.run.RunLocationService.nativeOnFix` 的 JNI 实现。
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_rein_run_RunLocationService_nativeOnFix(
    _env: nsh::jni::JNIEnv<'_>,
    _class: nsh::jni::objects::JClass<'_>,
    time_ms: nsh::jni::sys::jlong,
    lat: nsh::jni::sys::jdouble,
    lon: nsh::jni::sys::jdouble,
    accuracy: nsh::jni::sys::jfloat,
    altitude: nsh::jni::sys::jdouble,
    altitude_accuracy: nsh::jni::sys::jfloat,
) {
    let Some(queue) = ANDROID_SINK.get() else {
        return;
    };
    let alt = if altitude.is_nan() {
        None
    } else {
        Some(altitude)
    };
    let alt_acc = if altitude_accuracy.is_nan() {
        None
    } else {
        Some(f64::from(altitude_accuracy))
    };
    if let Ok(mut fixes) = queue.lock() {
        fixes.push(RawFix {
            fix: rein_run_engine::Fix {
                t: time_ms,
                lat,
                lon,
                acc: f64::from(accuracy),
            },
            alt_m: alt,
            alt_acc_m: alt_acc,
        });
    }
}

/// `dev.rein.run.RunLocationService.nativeOnImu` 的 JNI 实现。
///
/// 样本只推进内存队列；全部轴非有限（或时间非法）时忽略。
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_rein_run_RunLocationService_nativeOnImu(
    _env: nsh::jni::JNIEnv<'_>,
    _class: nsh::jni::objects::JClass<'_>,
    t_ms: nsh::jni::sys::jlong,
    ax: nsh::jni::sys::jfloat,
    ay: nsh::jni::sys::jfloat,
    az: nsh::jni::sys::jfloat,
    gx: nsh::jni::sys::jfloat,
    gy: nsh::jni::sys::jfloat,
    gz: nsh::jni::sys::jfloat,
) {
    let Some(queue) = ANDROID_IMU_SINK.get() else {
        return;
    };
    let ax = f64::from(ax);
    let ay = f64::from(ay);
    let az = f64::from(az);
    let gx = f64::from(gx);
    let gy = f64::from(gy);
    let gz = f64::from(gz);
    let any_finite = ax.is_finite()
        || ay.is_finite()
        || az.is_finite()
        || gx.is_finite()
        || gy.is_finite()
        || gz.is_finite();
    if t_ms <= 0 || !any_finite {
        return;
    }
    if let Ok(mut samples) = queue.lock()
        && samples.len() < IMU_QUEUE_MAX_PENDING
    {
        samples.push(RawImuSample {
            t_ms,
            ax,
            ay,
            az,
            gx,
            gy,
            gz,
        });
    }
}

/// 通过应用的 `ClassLoader` 加载 Java 类：后台线程上直接 `env.find_class`
/// 只会查系统 bootstrap classloader，找不到打包进 APK 的 `dev.rein.run.*`。
#[cfg(target_os = "android")]
fn load_app_class<'a>(
    env: &mut nsh::jni::JNIEnv<'a>,
    app_context: &nsh::jni::objects::JObject<'a>,
    dot_name: &str,
) -> nsh::jni::errors::Result<nsh::jni::objects::JObject<'a>> {
    use nsh::jni::objects::JValue;
    let loader = env
        .call_method(app_context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let class_name = env.new_string(dot_name)?;
    env.call_method(
        &loader,
        "loadClass",
        "(Ljava/lang/String;)Ljava/lang/Class;",
        &[JValue::Object(&class_name)],
    )?
    .l()
}

/// 平台定位 + 传感器：Android 前台服务；同时设置 fix 与 IMU 的 JNI sink。
#[cfg(target_os = "android")]
pub fn start_location_with_imu(
    queue: FixQueue,
    imu_queue: ImuQueue,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    let _ = ANDROID_SINK.set(queue.clone());
    let _ = ANDROID_IMU_SINK.set(imu_queue);
    start_location(queue, stop)
}

#[cfg(not(target_os = "android"))]
pub fn start_location_with_imu(
    queue: FixQueue,
    _imu_queue: ImuQueue,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    start_location(queue, stop)
}

/// 平台定位：Android 前台服务 + `LocationManager`。
#[cfg(target_os = "android")]
pub fn start_location(queue: FixQueue, _stop: Arc<AtomicBool>) -> Result<(), String> {
    let _ = ANDROID_SINK.set(queue);
    let result = nsh::with_env(|env| {
        use nsh::jni::objects::{JObject, JValue};

        let android = ndk_context::android_context();
        // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
        let app_context = unsafe { JObject::from_raw(android.context().cast()) };
        let fine = env.new_string("android.permission.ACCESS_FINE_LOCATION")?;
        let coarse = env.new_string("android.permission.ACCESS_COARSE_LOCATION")?;
        let allowed = |env: &mut nsh::jni::JNIEnv<'_>, permission: &JObject<'_>| {
            env.call_method(
                &app_context,
                "checkSelfPermission",
                "(Ljava/lang/String;)I",
                &[JValue::Object(permission)],
            )
            .and_then(|value| value.i())
            .map(|granted| granted == 0)
            .unwrap_or(false)
        };
        if !allowed(env, &fine) && !allowed(env, &coarse) {
            return Ok(Some("permission"));
        }

        let class = load_app_class(env, &app_context, "dev.rein.run.RunLocationService")?;
        let intent = env.new_object(
            "android/content/Intent",
            "(Landroid/content/Context;Ljava/lang/Class;)V",
            &[JValue::Object(&app_context), JValue::Object(&class)],
        )?;
        let action = env.new_string("dev.rein.run.START")?;
        env.call_method(
            &intent,
            "setAction",
            "(Ljava/lang/String;)Landroid/content/Intent;",
            &[JValue::Object(&action)],
        )?;
        env.call_method(
            &app_context,
            "startForegroundService",
            "(Landroid/content/Intent;)Landroid/content/ComponentName;",
            &[JValue::Object(&intent)],
        )?;
        Ok(None)
    });

    match result {
        Ok(None) => Ok(()),
        Ok(Some(reason)) => Err(match reason {
            "permission" => "需要定位权限；授权后重新开始".into(),
            _ => "定位启动失败".into(),
        }),
        Err(error) => Err(error.to_string()),
    }
}

/// 停止 Android 前台服务（finish / cancel / Drop 时调用，避免后台继续耗电）。
#[cfg(target_os = "android")]
pub fn stop_location() {
    let result = nsh::with_env(|env| {
        use nsh::jni::objects::{JObject, JValue};

        let android = ndk_context::android_context();
        let app_context = unsafe { JObject::from_raw(android.context().cast()) };
        let class = load_app_class(env, &app_context, "dev.rein.run.RunLocationService")?;
        let intent = env.new_object(
            "android/content/Intent",
            "(Landroid/content/Context;Ljava/lang/Class;)V",
            &[JValue::Object(&app_context), JValue::Object(&class)],
        )?;
        let _ = env.call_method(
            &app_context,
            "stopService",
            "(Landroid/content/Intent;)Z",
            &[JValue::Object(&intent)],
        )?;
        Ok(())
    });
    if let Err(error) = result {
        eprintln!("android stop RunLocationService failed: {error}");
    }
}

/// 平台定位：Windows 用 WinRT `Geolocator` 轮询；其它平台返回不支持。
#[cfg(all(feature = "windows-location", target_os = "windows"))]
pub fn start_location(queue: FixQueue, stop: Arc<AtomicBool>) -> Result<(), String> {
    use windows::Devices::Geolocation::{
        GeolocationAccessStatus, Geolocator, PositionAccuracy,
    };
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};

    std::thread::Builder::new()
        .name("rein-run-location".into())
        .spawn(move || {
            // WinRT 激活需要公寓；MTA 足够，且不要求消息泵。
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let access = match Geolocator::RequestAccessAsync().and_then(wait_op) {
                Ok(status) => status,
                Err(_) => return,
            };
            if access != GeolocationAccessStatus::Allowed {
                return;
            }
            let Ok(geolocator) = Geolocator::new() else {
                return;
            };
            let _ = geolocator.SetDesiredAccuracy(PositionAccuracy::High);
            let _ = geolocator.SetReportInterval(1_000);
            while !stop.load(Ordering::Relaxed) {
                if let Ok(operation) = geolocator.GetGeopositionAsync()
                    && let Ok(position) = wait_op(operation)
                    && let Ok(coordinate) = position.Coordinate()
                    && let Ok(point) = coordinate.Point()
                    && let Ok(basic) = point.Position()
                {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let accuracy = coordinate.Accuracy().unwrap_or(999.0);
                    let altitude = coordinate
                        .Altitude()
                        .ok()
                        .and_then(|value| value.Value().ok());
                    let altitude_accuracy = coordinate
                        .AltitudeAccuracy()
                        .ok()
                        .and_then(|value| value.Value().ok());
                    if let Ok(mut fixes) = queue.lock() {
                        fixes.push(RawFix {
                            fix: rein_run_engine::Fix {
                                t: now_ms(),
                                lat: basic.Latitude,
                                lon: basic.Longitude,
                                acc: accuracy,
                            },
                            alt_m: altitude,
                            alt_acc_m: altitude_accuracy,
                        });
                    }
                }
                for _ in 0..10 {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "android"))]
pub fn stop_location() {}


/// WinRT 的异步操作没有阻塞 `get`，用状态轮询等它完成。
#[cfg(all(feature = "windows-location", target_os = "windows"))]
fn wait_op<T>(operation: windows_future::IAsyncOperation<T>) -> windows::core::Result<T>
where
    T: windows::core::RuntimeType + 'static,
{
    loop {
        match operation.Status()? {
            windows_future::AsyncStatus::Started => std::thread::sleep(std::time::Duration::from_millis(20)),
            windows_future::AsyncStatus::Completed => return operation.GetResults(),
            _ => return Err(windows::core::Error::from(windows::core::HRESULT(-2147467259))),
        }
    }
}

#[cfg(not(any(all(feature = "windows-location", target_os = "windows"), target_os = "android")))]
pub fn start_location(_queue: FixQueue, _stop: Arc<AtomicBool>) -> Result<(), String> {
    Err("平台定位尚未接入；请先用 inject_fix/回放".into())
}

/// 开跑前单次定位（Windows WinRT Geolocator）：后台线程异步读取一次位置，不阻塞 UI。
#[cfg(all(feature = "windows-location", target_os = "windows"))]
fn trigger_preview_location(slot: PreviewLocationSlot) {
    use windows::Devices::Geolocation::{
        GeolocationAccessStatus, Geolocator, PositionAccuracy,
    };
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};

    if let Ok(mut guard) = slot.lock() {
        if guard.pending {
            return;
        }
        guard.pending = true;
        guard.error = None;
    }
    let _ = std::thread::Builder::new()
        .name("rein-run-locate".into())
        .spawn(move || {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let finish_err = |msg: &str| {
                if let Ok(mut guard) = slot.lock() {
                    guard.pending = false;
                    guard.error = Some(msg.to_string());
                }
            };
            let access = match Geolocator::RequestAccessAsync().and_then(wait_op) {
                Ok(status) => status,
                Err(_) => {
                    finish_err("无法请求 Windows 定位权限");
                    return;
                }
            };
            if access != GeolocationAccessStatus::Allowed {
                finish_err("系统定位未开启或未授权，请在 Windows 设置 → 隐私和安全性 → 位置 中开启");
                return;
            }
            let Ok(geolocator) = Geolocator::new() else {
                finish_err("无法初始化系统定位器");
                return;
            };
            let _ = geolocator.SetDesiredAccuracy(PositionAccuracy::Default);
            match geolocator.GetGeopositionAsync().and_then(wait_op) {
                Ok(position) => {
                    if let Ok(coordinate) = position.Coordinate()
                        && let Ok(point) = coordinate.Point()
                        && let Ok(basic) = point.Position()
                    {
                        let acc = coordinate.Accuracy().ok();
                        if let Ok(mut guard) = slot.lock() {
                            guard.lat = Some(basic.Latitude);
                            guard.lon = Some(basic.Longitude);
                            guard.acc_m = acc;
                            guard.t_ms = now_ms();
                            guard.pending = false;
                            guard.error = None;
                        }
                        return;
                    }
                    finish_err("定位结果无效");
                }
                Err(_) => finish_err("暂未获取到当前位置，请确认设备定位已开启"),
            }
        });
}

/// 开跑前单次定位（Android `LocationManager.getLastKnownLocation`）。
#[cfg(target_os = "android")]
fn trigger_preview_location(slot: PreviewLocationSlot) {
    let result = nsh::with_env(|env| -> nsh::jni::errors::Result<Option<(f64, f64, f64, i64)>> {
        let android = ndk_context::android_context();
        let app_context = unsafe {
            nsh::jni::objects::JObject::from_raw(android.context().cast())
        };
        let service = env.new_string("location")?;
        let manager = env
            .call_method(
                &app_context,
                "getSystemService",
                "(Ljava/lang/String;)Ljava/lang/Object;",
                &[nsh::jni::objects::JValue::Object(&service)],
            )?
            .l()?;
        let mut best: Option<(f64, f64, f64, i64)> = None;
        for name in ["gps", "fused", "network", "passive"] {
            let provider = env.new_string(name)?;
            let Ok(val) = env.call_method(
                &manager,
                "getLastKnownLocation",
                "(Ljava/lang/String;)Landroid/location/Location;",
                &[nsh::jni::objects::JValue::Object(&provider)],
            ) else {
                continue;
            };
            let Ok(location) = val.l() else {
                continue;
            };
            if location.is_null() {
                continue;
            }
            let time = env.call_method(&location, "getTime", "()J", &[])?.j()?;
            let lat = env.call_method(&location, "getLatitude", "()D", &[])?.d()?;
            let lon = env.call_method(&location, "getLongitude", "()D", &[])?.d()?;
            let acc = env.call_method(&location, "getAccuracy", "()F", &[])?.f()?;
            if best.is_none_or(|b| time > b.3) {
                best = Some((lat, lon, f64::from(acc), time));
            }
        }
        Ok(best)
    });
    if let Ok(mut guard) = slot.lock() {
        guard.pending = false;
        match result {
            Ok(Some((lat, lon, acc, t))) => {
                guard.lat = Some(lat);
                guard.lon = Some(lon);
                guard.acc_m = Some(acc);
                guard.t_ms = t;
                guard.error = None;
            }
            Ok(None) => {
                guard.error = Some("暂未获取到定位，请检查定位权限或移至室外".into());
            }
            Err(_) => {
                guard.error = Some("需要定位权限；授权后即可定位当前位置".into());
            }
        }
    }
}

#[cfg(not(any(all(feature = "windows-location", target_os = "windows"), target_os = "android")))]
fn trigger_preview_location(slot: PreviewLocationSlot) {
    if let Ok(mut guard) = slot.lock() {
        guard.pending = false;
        guard.error = Some("当前平台暂不支持系统定位".into());
    }
}

/// 没有任何入账点时的「手动距离」结算骨架：距离/配速留 0/None，
/// 由壳在结算页让用户填公里后再保存。`source=manual`，轨迹点 0 是合法的。
fn manual_summary(
    track_id: &str,
    started_at_ms: i64,
    ended_at_ms: i64,
    elapsed_ms: u64,
    paused_s: u32,
) -> RunSummary {
    let moving_s = (elapsed_ms / 1_000).saturating_sub(u64::from(paused_s)) as u32;
    RunSummary {
        distance_m: 0,
        duration_s: ((ended_at_ms - started_at_ms).max(0) / 1_000) as u32,
        moving_s,
        paused_s,
        auto_paused_s: 0,
        auto_pause_count: 0,
        avg_pace_s_per_km: None,
        best_pace_s_per_km: None,
        elevation_gain_m: None,
        elevation_loss_m: None,
        kcal: None,
        kcal_source: None,
        splits: Vec::new(),
        gaps: RunGapSummary::default(),
        track: RunTrackRef {
            id: rein_domain::ids::RunTrackId::parse(track_id)
                .unwrap_or_else(|_| rein_domain::ids::RunTrackId::new()),
            points: 0,
            encoding: TrackEncoding::V1,
            distance_m: 0,
            synced: false,
            bytes: Some(0),
        },
        goal: RunGoal::Open,
        goal_achieved: None,
        source: RunSource::Manual,
        algorithm: RunAlgorithm::ReinRunV1,
        started_at_ms,
        ended_at_ms,
    }
}

/// 没有 `dataDir` 时的平台默认轨迹目录（dev host 的 `process.dataDir` 是 null）。
fn default_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(root) = std::env::var_os("LOCALAPPDATA") {
            return PathBuf::from(root).join("ReinV3").join("runs");
        }
    }
    std::env::temp_dir().join("rein-runs")
}

fn write_track_line(writer: &mut impl Write, point: &TrackPoint) -> std::io::Result<()> {
    writeln!(
        writer,
        "{{\"t\":{},\"lat\":{},\"lon\":{},\"acc\":{},\"alt\":{},\"altAcc\":{},\"brk\":{}}}",
        point.t_ms,
        point.lat,
        point.lon,
        point.acc_m,
        point.alt_m.map_or("null".to_string(), |value| value.to_string()),
        point
            .alt_acc_m
            .map_or("null".to_string(), |value| value.to_string()),
        point.brk
    )
}

fn write_track(path: &Path, points: &[TrackPoint]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = File::create(path)?;
    for point in points {
        write_track_line(&mut file, point)?;
    }
    Ok(())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as i64)
}

fn json_string(value: &impl serde::Serialize) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "{\"error\":\"serialize\"}".to_string())
}

fn error_json(message: &str) -> String {
    serde_json::json!({ "error": message }).to_string()
}

fn summary_error(error: &SummaryError) -> String {
    error.to_string()
}

/// TSX 导出面。`#[native_module]` 必须是 crate root，注册类。
#[native_module("rein-run")]
fn native(registry: &mut Registry) {
    registry.class::<RunTracker>();
}

#[class]
impl RunTracker {
    /// 构造。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 开始。
    pub fn start_run(
        &mut self,
        data_dir: String,
        run_id: String,
        track_id: String,
        auto_pause: bool,
    ) -> String {
        let result = self.start(data_dir, run_id, track_id, auto_pause);
        let ok = result.contains("\"ok\":true");
        if ok {
            let stop = Arc::new(AtomicBool::new(false));
            self.location_stop = Some(stop.clone());
            let error = start_location_with_imu(
                self.fixes.clone(),
                self.imu_queue.clone(),
                stop,
            )
            .err();
            lock_inner(&self.inner).location_error = error;
        }
        let location_error = lock_inner(&self.inner).location_error.clone();
        serde_json::json!({
            "ok": ok,
            "location_error": location_error,
        })
        .to_string()
    }

    /// 进程重启后恢复未结束的跑步，并重新启动平台定位。
    pub fn recover_run(&mut self, data_dir: String) -> String {
        let result = self.recover(data_dir);
        if result.contains("\"recovered\":true") {
            let stop = Arc::new(AtomicBool::new(false));
            self.location_stop = Some(stop.clone());
            let error = start_location_with_imu(
                self.fixes.clone(),
                self.imu_queue.clone(),
                stop,
            )
            .err();
            lock_inner(&self.inner).location_error = error;
        }
        result
    }

    /// 实时快照。
    pub fn poll_live(&mut self) -> String {
        self.poll()
    }

    /// 增量点。
    pub fn poll_points(&mut self, since_ms: i64) -> String {
        self.points(since_ms)
    }

    /// 暂停/继续。
    pub fn set_paused_state(&mut self, paused: bool) -> String {
        self.set_paused(paused)
    }

    /// 结束。
    pub fn finish_run(&mut self, weight_kg: f64) -> String {
        self.finish(weight_kg)
    }

    /// 放弃。
    pub fn cancel_run(&mut self) -> String {
        self.cancel()
    }

    /// 状态。
    pub fn state(&self) -> String {
        self.status()
    }

    /// 触发一次开跑前当前位置获取（非阻塞；通过 `poll_location()` 读取结果）。
    pub fn request_location(&mut self) -> String {
        trigger_preview_location(self.preview_location.clone());
        self.poll_location()
    }

    /// 读取最近一次开跑前定位状态与坐标。
    pub fn poll_location(&self) -> String {
        let state = self
            .preview_location
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default();
        json_string(&serde_json::json!({
            "pending": state.pending,
            "lat": state.lat,
            "lon": state.lon,
            "acc_m": state.acc_m,
            "t_ms": state.t_ms,
            "error": state.error,
        }))
    }

    /// 注入 fix（桌面回放/测试）。
    pub fn inject(
        &mut self,
        t_ms: i64,
        lat: f64,
        lon: f64,
        acc: f64,
        alt_m: Option<f64>,
        alt_acc_m: Option<f64>,
    ) -> bool {
        self.inject_fix(t_ms, lat, lon, acc, alt_m, alt_acc_m)
    }

    /// 线程安全的 GPX 导出：把当前轨迹写成 `data_dir/<run_id>.gpx`。
    pub fn export_gpx(&mut self) -> String {
        let inner = lock_inner(&self.inner);
        if inner.run_id.is_empty() || inner.data_dir.as_os_str().is_empty() {
            return json_string(&serde_json::json!({
                "ok": false,
                "path": null,
                "error": "当前没有可导出的跑步",
            }));
        }
        if inner.track.is_empty() {
            return json_string(&serde_json::json!({
                "ok": false,
                "path": null,
                "error": "还没有有效轨迹点",
            }));
        }
        let mut xml = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"Rein\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<trk><name>Rein Run</name><trkseg>\n",
        );
        for point in &inner.track {
            xml.push_str(&format!(
                "<trkpt lat=\"{:.7}\" lon=\"{:.7}\">",
                point.lat, point.lon
            ));
            if let Some(alt) = point.alt_m {
                if alt.is_finite() {
                    xml.push_str(&format!("<ele>{alt:.2}</ele>"));
                }
            }
            xml.push_str("</trkpt>\n");
        }
        xml.push_str("</trkseg></trk></gpx>\n");
        let path = inner.data_dir.join(format!("{}.gpx", inner.run_id));
        if let Err(error) = std::fs::write(&path, xml) {
            return json_string(&serde_json::json!({
                "ok": false,
                "path": null,
                "error": format!("写入 GPX 失败：{error}"),
            }));
        }
        json_string(&serde_json::json!({
            "ok": true,
            "path": path.to_string_lossy(),
            "points": inner.track.len(),
            "error": null,
        }))
    }

    /// 回放/测试/开发用：向传感器队列灌一条 IMU 样本，由后台 worker 消费。
    pub fn inject_imu(
        &mut self,
        t_ms: i64,
        ax: f64,
        ay: f64,
        az: f64,
        gx: f64,
        gy: f64,
        gz: f64,
    ) -> String {
        let ok = match self.imu_queue.lock() {
            Ok(mut queue) => {
                queue.push(RawImuSample {
                    t_ms,
                    ax,
                    ay,
                    az,
                    gx,
                    gy,
                    gz,
                });
                true
            }
            Err(_) => false,
        };
        json_string(&serde_json::json!({ "ok": ok }))
    }

    /// Android 后台节拍器：在独立 HandlerThread 上精确调度（不依赖 JS 定时器）。
    pub fn start_metronome(&mut self, bpm: i64, beats_per_bar: i64) -> String {
        #[cfg(target_os = "android")]
        let ok = android_start_metronome(bpm, beats_per_bar);
        #[cfg(not(target_os = "android"))]
        let ok = {
            let _ = (bpm, beats_per_bar);
            false
        };
        json_string(&serde_json::json!({ "ok": ok, "supported": ok }))
    }

    /// 停止 Android 后台节拍器。
    pub fn stop_metronome(&mut self) -> String {
        #[cfg(target_os = "android")]
        android_stop_metronome();
        json_string(&serde_json::json!({ "ok": true }))
    }

    /// 播放短提示音（节拍/间歇/提醒）；Android 走 ToneGenerator。
    pub fn play_cue(&mut self, kind: String, volume: f64) -> String {
        #[cfg(target_os = "android")]
        let ok = android_play_cue(&kind, volume);
        #[cfg(not(target_os = "android"))]
        let ok = {
            let _ = (&kind, volume);
            false
        };
        json_string(&serde_json::json!({ "ok": ok, "supported": ok }))
    }

    /// 语音提醒（系统 TTS）；Android 走 TextToSpeech，失败返回 ok=false。
    pub fn speak(&mut self, text: String) -> String {
        #[cfg(target_os = "android")]
        let ok = android_speak(&text);
        #[cfg(not(target_os = "android"))]
        let ok = {
            let _ = &text;
            false
        };
        json_string(&serde_json::json!({ "ok": ok, "supported": ok }))
    }

    /// 后台循环/热身训练排程：`cues_json` 是 `[{at_ms, kind, text?}]`。
    /// Android 在独立 HandlerThread 上按 epoch 毫秒绝对时间播放提示音/TTS。
    pub fn schedule_interval(&mut self, cues_json: String) -> String {
        #[cfg(target_os = "android")]
        {
            android_cancel_interval();
            let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(&cues_json) else {
                return json_string(&serde_json::json!({ "ok": false, "scheduled": 0, "supported": true }));
            };
            let mut scheduled = 0u32;
            for item in items.iter().take(512) {
                let Some(at_ms) = item.get("at_ms").and_then(|v| v.as_i64()) else {
                    continue;
                };
                let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("alert");
                let text = item.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if android_schedule_cue(at_ms, kind, text) {
                    scheduled += 1;
                }
            }
            json_string(&serde_json::json!({
                "ok": scheduled > 0,
                "scheduled": scheduled,
                "supported": true,
            }))
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = cues_json;
            json_string(&serde_json::json!({ "ok": false, "scheduled": 0, "supported": false }))
        }
    }

    /// 取消尚未触发的后台循环/热身提示。
    pub fn cancel_interval(&mut self) -> String {
        #[cfg(target_os = "android")]
        android_cancel_interval();
        json_string(&serde_json::json!({ "ok": true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue_fix(
        tracker: &RunTracker,
        t_ms: i64,
        lat: f64,
        lon: f64,
        acc: f64,
        alt_m: Option<f64>,
    ) {
        tracker
            .fixes
            .lock()
            .expect("fixes lock")
            .push(RawFix {
                fix: rein_run_engine::Fix {
                    t: t_ms,
                    lat,
                    lon,
                    acc,
                },
                alt_m,
                alt_acc_m: None,
            });
    }

    fn wait_until(timeout_ms: u64, mut cond: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
        loop {
            if cond() {
                return true;
            }
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }

    #[test]
    fn background_worker_drains_queue_without_poll_and_stops_on_finish() {
        let dir = std::env::temp_dir().join(format!("rein-run-worker-{}", now_ms()));
        let dir_str = dir.to_string_lossy().to_string();
        let track_path = dir.join("run_worker.jsonl");
        let mut tracker = RunTracker::default();
        let started: serde_json::Value = serde_json::from_str(&tracker.start(
            dir_str,
            "run_worker".into(),
            "trk_worker".into(),
            true,
        ))
        .expect("start json");
        assert_eq!(started["ok"], true);

        let start = 1_700_000_000_000_i64;
        for second in 0..=60 {
            queue_fix(
                &tracker,
                start + second * 1_000,
                0.0,
                (second as f64 * 3.0) / 111_194.9,
                5.0,
                Some(10.0),
            );
        }

        // 刻意不调用 poll()：后台 worker 应在约 200ms 周期内自行消费并入账/落盘。
        assert!(
            wait_until(5_000, || {
                std::fs::read_to_string(&track_path)
                    .map(|contents| contents.lines().count() >= 50)
                    .unwrap_or(false)
            }),
            "worker did not drain fixes into jsonl"
        );
        assert!(tracker.fixes.lock().expect("fixes").is_empty());

        // 此时再读 live：poll 只做兜底，不应重复入账。
        let live: serde_json::Value =
            serde_json::from_str(&tracker.poll()).expect("live json");
        assert_eq!(live["active"], true);
        assert_eq!(live["worker_active"], true);
        assert!(live["points"].as_u64().unwrap_or(0) >= 50);
        assert!(
            live["distance_m"].as_f64().unwrap_or(0.0) > 50.0,
            "distance should grow without JS poll: {live}"
        );

        let lines_before_finish = std::fs::read_to_string(&track_path)
            .expect("jsonl before finish")
            .lines()
            .count();
        let summary: serde_json::Value =
            serde_json::from_str(&tracker.finish(70.0)).expect("summary json");
        assert!(summary["distance_m"].as_u64().unwrap_or(0) > 50);
        let state: serde_json::Value = serde_json::from_str(&tracker.state()).expect("state");
        assert_eq!(state["active"], false);
        assert_eq!(state["worker_active"], false);
        assert!(!dir.join("active_run.json").exists());

        // finish 之后 worker 已停止：新 push 的 fix 不应再被消费/落盘。
        queue_fix(&tracker, start + 90_000, 0.0, 0.5, 5.0, None);
        std::thread::sleep(std::time::Duration::from_millis(600));
        let lines_after_finish = std::fs::read_to_string(&track_path)
            .expect("jsonl after finish")
            .lines()
            .count();
        assert_eq!(lines_after_finish, lines_before_finish);
        assert_eq!(tracker.fixes.lock().expect("fixes").len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn background_worker_ingests_imu_and_stops_on_cancel() {
        let dir = std::env::temp_dir().join(format!("rein-run-worker-cancel-{}", now_ms()));
        let dir_str = dir.to_string_lossy().to_string();
        let track_path = dir.join("run_cancel.jsonl");
        let mut tracker = RunTracker::default();
        tracker.start(
            dir_str,
            "run_cancel".into(),
            "trk_cancel".into(),
            true,
        );

        let start = 1_700_000_000_000_i64;
        for i in 0..20_i64 {
            tracker
                .imu_queue
                .lock()
                .expect("imu queue")
                .push(RawImuSample {
                    t_ms: start + i * 20,
                    ax: 0.1,
                    ay: 0.2,
                    az: 9.8,
                    gx: 0.01,
                    gy: 0.02,
                    gz: 0.03,
                });
            queue_fix(
                &tracker,
                start + i * 1_000,
                0.0,
                (i as f64 * 3.0) / 111_194.9,
                5.0,
                None,
            );
        }

        assert!(
            wait_until(5_000, || {
                let inner = lock_inner(&tracker.inner);
                inner.imu_received >= 20 && !inner.track.is_empty()
            }),
            "worker did not ingest IMU/fixes"
        );
        let live: serde_json::Value =
            serde_json::from_str(&tracker.poll()).expect("live json");
        assert_eq!(live["worker_active"], true);
        assert_eq!(live["imu_samples"], 20);
        assert!(live["points"].as_u64().unwrap_or(0) > 0);
        assert!(track_path.exists());

        let cancelled: serde_json::Value =
            serde_json::from_str(&tracker.cancel()).expect("cancel json");
        assert_eq!(cancelled["ok"], true);
        assert!(!track_path.exists());
        assert!(!dir.join("active_run.json").exists());
        {
            let inner = lock_inner(&tracker.inner);
            assert!(inner.imu_ring.is_empty());
            assert_eq!(inner.imu_received, 0);
            assert!(!inner.worker_active);
        }
        let state: serde_json::Value = serde_json::from_str(&tracker.state()).expect("state");
        assert_eq!(state["active"], false);
        assert_eq!(state["worker_active"], false);

        queue_fix(&tracker, start + 90_000, 0.0, 0.5, 5.0, None);
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(!track_path.exists(), "worker should not write after cancel");
        assert_eq!(tracker.fixes.lock().expect("fixes").len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn imu_ring_keeps_latest_samples_only_in_memory() {
        let mut tracker = RunTracker::default();
        for i in 0..3_i64 {
            tracker
                .imu_queue
                .lock()
                .expect("imu queue")
                .push(RawImuSample {
                    t_ms: 1_700_000_000_000 + i,
                    ax: i as f64,
                    ay: 0.0,
                    az: 0.0,
                    gx: 0.0,
                    gy: 0.0,
                    gz: 0.0,
                });
        }
        assert_eq!(tracker.drain_imu(), 3);

        let total = IMU_RING_CAPACITY as i64 + 50;
        for i in 0..total {
            tracker.ingest_imu_sample(RawImuSample {
                t_ms: 1_000 + i,
                ax: i as f64,
                ay: 0.0,
                az: 0.0,
                gx: 0.0,
                gy: 0.0,
                gz: 0.0,
            });
        }
        let inner = lock_inner(&tracker.inner);
        assert_eq!(inner.imu_ring.len(), IMU_RING_CAPACITY);
        assert_eq!(inner.imu_received, 3 + total as u64);
        assert_eq!(inner.imu_ring.front().expect("front").t_ms, 1_000 + 50);
        assert_eq!(
            inner.imu_ring.back().expect("back").t_ms,
            1_000 + IMU_RING_CAPACITY as i64 + 49
        );
    }

    #[test]
    fn engine_accepts_injected_fixes_and_finishes() {
        let mut tracker = RunTracker::default();
        tracker.start(
            "target/test-run".into(),
            "run_test".into(),
            "trk_test".into(),
            true,
        );
        let start = 1_700_000_000_000_i64;
        for second in 0..=300 {
            tracker.inject_fix(
                start + second * 1_000,
                0.0,
                (second as f64 * 3.0) / 111_194.9,
                5.0,
                Some(10.0),
                Some(3.0),
            );
        }
        let live: serde_json::Value =
            serde_json::from_str(&tracker.poll()).expect("live json");
        assert!(live["distance_m"].as_f64().unwrap_or(0.0) > 800.0);

        let summary: serde_json::Value =
            serde_json::from_str(&tracker.finish(70.0)).expect("summary json");
        assert!(summary["distance_m"].as_u64().unwrap_or(0) > 800);
        assert_eq!(summary["algorithm"], "rein_run_v1");
    }

    #[test]
    fn manual_run_without_fixes_still_finishes() {
        let mut tracker = RunTracker::default();
        tracker.start(
            "target/test-run-manual".into(),
            "run_manual".into(),
            "trk_manual".into(),
            true,
        );
        let summary: serde_json::Value =
            serde_json::from_str(&tracker.finish(70.0)).expect("json");
        assert_eq!(summary["source"], "manual");
        assert_eq!(summary["distance_m"], 0);
        assert_eq!(summary["track"]["points"], 0);
    }

    #[test]
    fn rejects_bad_run_id() {
        let mut tracker = RunTracker::default();
        let result: serde_json::Value =
            serde_json::from_str(&tracker.start("x".into(), "../bad".into(), "t".into(), true))
                .expect("json");
        assert!(result["error"].is_string());
    }

    #[test]
    fn incremental_persistence_and_crash_recovery() {
        let dir = std::env::temp_dir().join(format!("rein-run-recover-{}", now_ms()));
        let dir_str = dir.to_string_lossy().to_string();
        let meta_path = dir.join("active_run.json");
        let track_path = dir.join("run_crash.jsonl");

        {
            let mut tracker = RunTracker::default();
            tracker.start(dir_str.clone(), "run_crash".into(), "trk_crash".into(), true);
            assert!(meta_path.exists());
            let start = 1_700_000_000_000_i64;
            for second in 0..=120 {
                tracker.inject_fix(
                    start + second * 1_000,
                    0.0,
                    (second as f64 * 3.0) / 111_194.9,
                    5.0,
                    Some(12.0),
                    Some(2.0),
                );
            }
            // 未调用 finish，但轨迹文件应已经增量落盘。
            let contents = std::fs::read_to_string(&track_path).expect("incremental jsonl");
            assert!(contents.lines().count() > 50);
        }

        // 模拟进程重启后的新实例恢复。
        let mut recovered = RunTracker::default();
        let info: serde_json::Value =
            serde_json::from_str(&recovered.recover(dir_str.clone())).expect("recover json");
        assert_eq!(info["recovered"], true);
        assert_eq!(info["run_id"], "run_crash");
        assert!(info["points"].as_u64().unwrap_or(0) > 50);
        assert!(info["distance_m"].as_f64().unwrap_or(0.0) > 300.0);

        let summary: serde_json::Value =
            serde_json::from_str(&recovered.finish(70.0)).expect("summary json");
        assert!(summary["distance_m"].as_u64().unwrap_or(0) > 300);
        assert!(!meta_path.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    use run_motion::Placement;

    fn synth_motion_batch(
        placement: Placement,
        spm: f64,
        start_ms: i64,
        duration_ms: i64,
    ) -> Vec<RawImuSample> {
        let freq = spm / 60.0;
        let count = (duration_ms / 20) as i64;
        let mut out = Vec::with_capacity(count as usize);
        for i in 0..count {
            let t = start_ms + i * 20;
            let phase = 2.0 * std::f64::consts::PI * freq * (i as f64 * 0.02);
            let slow = 2.0 * std::f64::consts::PI * 0.3 * (i as f64 * 0.02);
            let (ax, ay, az, gx, gy, gz) = match placement {
                Placement::Pocket => (
                    5.5 * phase.sin(),
                    8.0 * (phase + 0.4).sin(),
                    10.0 * (phase + 0.2).sin(),
                    3.4 * (0.5 * phase).sin(),
                    0.9 * (0.5 * phase + 0.5).sin(),
                    0.5 * (0.5 * phase + 1.0).sin(),
                ),
                Placement::Waist => (
                    0.7 * (0.5 * phase).sin(),
                    0.7 * (0.5 * phase).cos(),
                    14.0 * phase.sin(),
                    0.25 * (0.5 * phase).sin(),
                    0.15 * (0.5 * phase).cos(),
                    0.1 * phase.sin(),
                ),
                Placement::Hand => (
                    6.0 * phase.sin(),
                    4.0 * (phase + 0.7).sin(),
                    2.0 * (phase + 1.3).sin(),
                    7.0 * phase.sin(),
                    2.5 * (phase + 0.4).sin(),
                    1.0 * (phase + 0.9).sin(),
                ),
                Placement::Unknown => (
                    0.02 * slow.sin(),
                    0.02 * (slow * 1.3).cos(),
                    0.02 * (slow * 0.7).sin(),
                    0.01 * slow.sin(),
                    0.01 * slow.cos(),
                    0.01 * slow.sin(),
                ),
            };
            out.push(RawImuSample {
                t_ms: t,
                ax,
                ay,
                az,
                gx,
                gy,
                gz,
            });
        }
        out
    }

    #[test]
    fn motion_snapshot_flow_through_worker_and_live_json() {
        let dir = std::env::temp_dir().join(format!("rein-run-motion-{}", now_ms()));
        let dir_str = dir.to_string_lossy().to_string();
        let mut tracker = RunTracker::default();
        let base = now_ms() - 14_000;
        tracker.start(
            dir_str.clone(),
            "run_motion".into(),
            "trk_motion".into(),
            true,
        );
        let start = 1_700_000_000_000_i64;
        for second in 0..=8 {
            queue_fix(
                &tracker,
                start + second * 1_000,
                0.0,
                (second as f64 * 3.0) / 111_194.9,
                5.0,
                Some(10.0),
            );
        }
        // 用当前时间基准喂 IMU，确保后台 worker 的 wall clock 判定能命中。
        let samples = synth_motion_batch(Placement::Pocket, 180.0, base, 6_000);
        tracker
            .imu_queue
            .lock()
            .expect("imu lock")
            .extend(samples);

        assert!(
            wait_until(5_000, || {
                let live: serde_json::Value =
                    serde_json::from_str(&lock_inner(&tracker.inner).live_json()).expect("live");
                live["motion"]["placement"] == "pocket" && live["motion"]["cadence_spm"].is_number()
            }),
            "worker did not produce motion snapshot"
        );
        let live: serde_json::Value =
            serde_json::from_str(&lock_inner(&tracker.inner).live_json()).expect("live");
        let motion = &live["motion"];
        let cadence = motion["cadence_spm"].as_f64().unwrap_or(0.0);
        assert!((cadence - 180.0).abs() <= 2.0, "cadence={cadence} live={live}");
        assert_eq!(motion["placement"], "pocket");
        assert!(motion["placement_confidence"].as_f64().unwrap_or(0.0) >= 0.5);
        assert!(motion["vertical_osc_m"].is_number());
        assert!(motion["impact_g"].is_number());
        assert_eq!(live["imu_samples"].as_u64().unwrap_or(0), 300);

        let summary: serde_json::Value =
            serde_json::from_str(&tracker.finish(70.0)).expect("summary");
        assert!(summary["distance_m"].as_u64().unwrap_or(0) > 0);
        // 只落派生摘要，不落原始 IMU 文件。
        let motion_path = dir.join("run_motion.motion.json");
        assert!(motion_path.exists());
        let motion_text = std::fs::read_to_string(&motion_path).expect("motion summary");
        assert!(motion_text.contains("cadence_spm"));
        let files: Vec<String> = std::fs::read_dir(&dir)
            .map(|iter| {
                iter.filter_map(Result::ok)
                    .map(|entry| entry.file_name().to_string_lossy().to_string())
                    .collect()
            })
            .unwrap_or_default();
        assert!(files.iter().all(|name| !name.contains("imu")), "files={files:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn imu_auto_pause_and_resume_after_explicit_start() {
        let dir = std::env::temp_dir().join(format!("rein-run-ap-{}", now_ms()));
        let dir_str = dir.to_string_lossy().to_string();
        let mut tracker = RunTracker::default();
        tracker.start(dir_str, "run_ap".into(), "trk_ap".into(), true);
        let t0 = 1_700_000_000_000_i64;

        // 用户开始后先运动 2 秒：保持运行。
        tracker
            .imu_queue
            .lock()
            .expect("imu")
            .extend(synth_motion_batch(Placement::Pocket, 180.0, t0, 2_000));
        {
            let mut inner = lock_inner(&tracker.inner);
            inner.drain_imu_from(&tracker.imu_queue);
            inner.update_motion_auto_pause(t0 + 2_000);
            assert!(!inner.engine.as_ref().expect("engine").auto_paused);
        }
        assert!(!lock_inner(&tracker.inner).manual_paused);

        // 静止 ~6 秒：自动暂停。
        tracker
            .imu_queue
            .lock()
            .expect("imu")
            .extend(synth_motion_batch(Placement::Unknown, 60.0, t0 + 2_020, 6_000));
        {
            let mut inner = lock_inner(&tracker.inner);
            inner.drain_imu_from(&tracker.imu_queue);
            for t in [3_000_i64, 4_000, 5_000, 6_000, 7_000, 8_000] {
                inner.update_motion_auto_pause(t0 + t);
            }
            assert!(
                inner.engine.as_ref().expect("engine").auto_paused,
                "should auto pause after 5s still"
            );
            assert!(!inner.manual_paused);
        }

        // 重新跑动 3 秒：自动恢复。
        tracker
            .imu_queue
            .lock()
            .expect("imu")
            .extend(synth_motion_batch(Placement::Pocket, 180.0, t0 + 8_020, 4_000));
        {
            let mut inner = lock_inner(&tracker.inner);
            inner.drain_imu_from(&tracker.imu_queue);
            for t in [9_000_i64, 10_000, 11_000, 12_000] {
                inner.update_motion_auto_pause(t0 + t);
            }
            assert!(
                !inner.engine.as_ref().expect("engine").auto_paused,
                "should auto resume after moving"
            );
        }

        // 手动暂停后，传感器不能自动恢复。
        {
            let mut inner = lock_inner(&tracker.inner);
            inner.set_paused(true);
            tracker
                .imu_queue
                .lock()
                .expect("imu")
                .extend(synth_motion_batch(Placement::Pocket, 180.0, t0 + 12_020, 5_000));
            inner.drain_imu_from(&tracker.imu_queue);
            for t in [13_000_i64, 14_000, 15_000, 16_000, 17_000] {
                inner.update_motion_auto_pause(t0 + t);
            }
            assert!(inner.manual_paused);
            assert!(!inner.engine.as_ref().expect("engine").auto_paused);
        }

        let cancelled = tracker.cancel();
        assert!(cancelled.contains("\"ok\":true"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
