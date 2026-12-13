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
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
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

/// 平台定位线程把 fix 推进这个队列；`poll()` 在 UI 线程消费。
pub type FixQueue = Arc<Mutex<Vec<RawFix>>>;

/// 一场跑步的运行时。
#[class]
pub struct RunTracker {
    engine: Option<RunEngine>,
    fixes: FixQueue,
    track: Vec<TrackPoint>,
    pending: VecDeque<TrackPoint>,
    started_at_ms: i64,
    ended_at_ms: i64,
    manual_paused: bool,
    manual_paused_s: u32,
    gap_credit_m: u32,
    run_id: String,
    data_dir: PathBuf,
    track_id: String,
    last_fix_ms: i64,
    last_acc_m: Option<f64>,
    location_error: Option<String>,
    last_platform_fix: i64,
}

impl Default for RunTracker {
    fn default() -> Self {
        Self {
            engine: None,
            fixes: Arc::new(Mutex::new(Vec::new())),
            track: Vec::new(),
            pending: VecDeque::new(),
            started_at_ms: 0,
            ended_at_ms: 0,
            manual_paused: false,
            manual_paused_s: 0,
            gap_credit_m: 0,
            run_id: String::new(),
            data_dir: PathBuf::new(),
            track_id: String::new(),
            last_fix_ms: 0,
            last_acc_m: None,
            location_error: None,
            last_platform_fix: 0,
        }
    }
}

impl RunTracker {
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
        self.engine = Some(RunEngine::new(
            if auto_pause { 600 } else { 0 },
            if auto_pause { 540 } else { 0 },
            0,
            0.0,
        ));
        self.track.clear();
        self.pending.clear();
        self.fixes.lock().map(|mut queue| queue.clear()).ok();
        self.started_at_ms = now_ms();
        self.ended_at_ms = 0;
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
        self.track_id = track_id;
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
        let outcome = engine.on_fix(fix);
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
        true
    }

    /// 手动暂停/继续。
    pub fn set_paused(&mut self, paused: bool) -> String {
        if self.engine.is_none() {
            return error_json("没有进行中的跑步");
        }
        if paused && !self.manual_paused {
            self.manual_paused = true;
            if let Some(engine) = self.engine.as_mut() {
                engine.set_manual_paused(true);
            }
        } else if !paused && self.manual_paused {
            self.manual_paused = false;
            if let Some(engine) = self.engine.as_mut() {
                engine.set_manual_paused(false);
            }
        }
        self.live_json()
    }

    /// 拉取实时快照；同时消费平台线程推来的 fix 与待发点。
    pub fn poll(&mut self) -> String {
        #[cfg(target_os = "android")]
        {
            let mut last = self.last_platform_fix;
            poll_android_last_known(&self.fixes, &mut last);
            self.last_platform_fix = last;
        }
        self.drain_fixes();
        self.live_json()
    }

    /// 增量点（运动毫秒 > since）。
    pub fn points(&mut self, since_ms: i64) -> String {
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

    /// 结束并结算；失败返回 `{ "error": ... }`。
    pub fn finish(&mut self, weight_kg: f64) -> String {
        let Some(_) = self.engine.as_mut() else {
            return error_json("没有进行中的跑步");
        };
        self.drain_fixes();
        self.ended_at_ms = now_ms();
        let engine = self.engine.take().expect("checked above");
        if self.track.is_empty() {
            return json_string(&manual_summary(
                &self.track_id,
                self.started_at_ms,
                self.ended_at_ms,
                engine.elapsed_ms.max(0) as u64,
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
                let path = self.data_dir.join(format!("{}.jsonl", self.run_id));
                let _ = write_track(&path, &self.track);
                json_string(&summary)
            }
            Err(error) => error_json(&summary_error(&error)),
        }
    }

    /// 放弃本场。
    pub fn cancel(&mut self) -> String {
        self.engine = None;
        self.track.clear();
        self.pending.clear();
        self.fixes.lock().map(|mut queue| queue.clear()).ok();
        json_string(&serde_json::json!({ "ok": true }))
    }

    /// 状态/能力。
    pub fn status(&self) -> String {
        json_string(&serde_json::json!({
            "supported": cfg!(any(target_os = "windows", target_os = "android")),
            "platform": std::env::consts::OS,
            "active": self.engine.is_some(),
            "track_id": self.track_id,
            "run_id": self.run_id,
        }))
    }

    fn drain_fixes(&mut self) {
        let fixes = {
            let mut queue = match self.fixes.lock() {
                Ok(queue) => queue,
                Err(_) => return,
            };
            std::mem::take(&mut *queue)
        };
        for raw in fixes {
            self.inject_fix(
                raw.fix.t,
                raw.fix.lat,
                raw.fix.lon,
                raw.fix.acc,
                raw.alt_m,
                raw.alt_acc_m,
            );
        }
    }

    fn live_json(&self) -> String {
        let Some(engine) = self.engine.as_ref() else {
            return json_string(&serde_json::json!({ "active": false }));
        };
        json_string(&serde_json::json!({
            "active": true,
            "phase": if self.manual_paused { "paused" } else { "running" },
            "elapsed_ms": engine.elapsed_ms.max(0),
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

/// 前台服务把 fix 直接回调到这里；`start_location` 先设置。
#[cfg(target_os = "android")]
static ANDROID_SINK: OnceLock<FixQueue> = OnceLock::new();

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

/// 平台定位：Android 前台服务 + `LocationManager`。
#[cfg(target_os = "android")]
pub fn start_location(queue: FixQueue) -> Result<(), String> {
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

        let class = env.find_class("dev/rein/run/RunLocationService")?;
        let intent = env.new_object(
            "android/content/Intent",
            "(Landroid/content/Context;Ljava/lang/Class;)V",
            &[JValue::Object(&app_context), JValue::Object(&class)],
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

/// 平台定位：Windows 用 WinRT `Geolocator` 轮询；其它平台返回不支持。
#[cfg(all(feature = "windows-location", target_os = "windows"))]
pub fn start_location(queue: FixQueue) -> Result<(), String> {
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
            loop {
                if let Ok(operation) = geolocator.GetGeopositionAsync()
                    && let Ok(position) = wait_op(operation)
                    && let Ok(coordinate) = position.Coordinate()
                    && let Ok(point) = coordinate.Point()
                    && let Ok(basic) = point.Position()
                {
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
                std::thread::sleep(std::time::Duration::from_millis(1_000));
            }
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}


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
pub fn start_location(_queue: FixQueue) -> Result<(), String> {
    Err("平台定位尚未接入；请先用 inject_fix/回放".into())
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

fn write_track(path: &std::path::Path, points: &[TrackPoint]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut file = std::fs::File::create(path)?;
    for point in points {
        writeln!(
            file,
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
        )?;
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
        if result.contains("\"ok\":true") {
            self.location_error = start_location(self.fixes.clone()).err();
        }
        serde_json::json!({
            "ok": result.contains("\"ok\":true"),
            "location_error": self.location_error,
        })
        .to_string()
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
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
