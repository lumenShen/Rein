//! Android 原生 BLE 传输：通过 JNI 调用 `dev.rein.ble.BleHeartRateHelper`，
//! 并将 `0x2A37` 通知字节直接送入 `crate::core::hrm::parse_measurement`。
//!
//! 运行时权限在**这里**申请：清单里声明不等于已授权（Android 12 起「附近设备」
//! 是运行时权限）。首次扫描时把系统弹窗拉起来，并把「点了允许会自动重试」告诉界面。
//!
//! 暴露与 `ble.rs` 完全相同的 `Device`、`Transport`、`BleTransport` 接口，
//! 因此 `nshm.rs` 在 Windows 与 Android 上完全共用同一份导出面。

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

use crate::core::hrm::parse_measurement;
use crate::core::stats::Sample;
use crate::core::store::Store;

/// 扫描到 / 已连接的心率设备。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    pub id: String,
    pub name: Option<String>,
    pub sensor_location: Option<u8>,
    pub rssi: Option<i16>,
}

/// 传输层接口（与 `ble.rs` 保持一致）。
pub trait Transport {
    fn scan(&self, timeout: Duration) -> Result<Vec<Device>, String>;
    fn connect(&mut self, device_id: &str) -> Result<Device, String>;
    fn disconnect(&mut self);
    fn drain(&mut self) -> Vec<Sample>;
    fn connected(&self) -> Option<&Device>;
    fn battery(&self) -> Option<u8>;
}

static ANDROID_HR_QUEUE: OnceLock<Mutex<Vec<Sample>>> = OnceLock::new();

fn sample_queue() -> &'static Mutex<Vec<Sample>> {
    ANDROID_HR_QUEUE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Java `BleHeartRateHelper.nativeOnMeasurement(long atMs, byte[] payload)` 的 JNI 回调。
///
/// 除了推入队列供 JS 读取外，如果当前有原生记录会话（`HeartRateNative.begin`），
/// 还会**立即**追加到 native JSONL 文件——这样 App 在后台/锁屏、JS 定时器被暂停时
/// 心率样本仍然持续落盘，不依赖 JS 轮询。
#[unsafe(no_mangle)]
pub extern "system" fn Java_dev_rein_ble_BleHeartRateHelper_nativeOnMeasurement<'local>(
    env: nsh::jni::JNIEnv<'local>,
    _class: nsh::jni::objects::JClass<'local>,
    at_ms: nsh::jni::sys::jlong,
    payload: nsh::jni::objects::JByteArray<'local>,
) {
    let Ok(bytes) = env.convert_byte_array(payload) else {
        return;
    };
    let Ok(measurement) = parse_measurement(&bytes) else {
        return;
    };
    let timestamp = if at_ms > 0 { at_ms } else { now_ms() };
    let sample = Sample::new(
        timestamp,
        measurement.bpm,
        measurement.contact,
        measurement.rr_ms,
    );
    if let Ok(mut queue) = sample_queue().lock() {
        queue.push(sample);
    }
    background_record_sample(sample);
}

struct BackgroundHrSession {
    session_id: String,
    recording: crate::core::stats::Recording,
}

static ANDROID_HR_STORE: OnceLock<Mutex<Option<Store>>> = OnceLock::new();
static ANDROID_HR_SESSION: OnceLock<Mutex<Option<BackgroundHrSession>>> = OnceLock::new();

/// 设置后台心率落盘目录（`HeartRateNative.open` 调用）。
pub(crate) fn configure_store(dir: &str) {
    let Ok(store) = Store::open(dir) else {
        return;
    };
    if let Ok(mut slot) = ANDROID_HR_STORE.get_or_init(|| Mutex::new(None)).lock() {
        *slot = Some(store);
    }
}

/// 开始一场原生后台心率记录（`HeartRateNative.begin` 调用）。
pub(crate) fn begin_background_session(session_id: &str) {
    if let Ok(mut slot) = ANDROID_HR_SESSION.get_or_init(|| Mutex::new(None)).lock() {
        *slot = Some(BackgroundHrSession {
            session_id: session_id.to_owned(),
            recording: crate::core::stats::Recording::new(),
        });
    }
}

/// 结束原生后台心率记录（disconnect 时调用）。
pub(crate) fn end_background_session() {
    if let Ok(mut slot) = ANDROID_HR_SESSION.get_or_init(|| Mutex::new(None)).lock() {
        *slot = None;
    }
}

/// 当前是否由 JNI 回调直接写 Store（避免 `drain` 重复追加同一行）。
pub(crate) fn background_session_active() -> bool {
    ANDROID_HR_SESSION
        .get()
        .and_then(|slot| slot.lock().ok().map(|guard| guard.is_some()))
        .unwrap_or(false)
}

fn background_record_sample(sample: Sample) {
    let Ok(mut session_guard) = ANDROID_HR_SESSION
        .get_or_init(|| Mutex::new(None))
        .lock()
    else {
        return;
    };
    let Some(session) = session_guard.as_mut() else {
        return;
    };
    if !session.recording.push(sample) {
        return;
    }
    let Ok(store_guard) = ANDROID_HR_STORE
        .get_or_init(|| Mutex::new(None))
        .lock()
    else {
        return;
    };
    if let Some(store) = store_guard.as_ref() {
        let _ = store.append(&session.session_id, &sample);
    }
}

#[derive(Deserialize)]
struct RawDevice {
    id: String,
    name: Option<String>,
    sensor_location: Option<u8>,
    rssi: Option<i16>,
}

#[derive(Deserialize)]
struct RawError {
    error: String,
}

/// 通过应用 `ClassLoader` 加载 `dev.rein.ble.BleHeartRateHelper`：
/// 后台 JNI 线程直接按字符串调 `call_static_method` 会走系统 bootstrap classloader，
/// 找不到打包进 APK 的类并抛 `ClassNotFoundException`。
fn load_ble_helper_class<'a>(
    env: &mut nsh::jni::JNIEnv<'a>,
    app_context: &nsh::jni::objects::JObject<'a>,
) -> nsh::jni::errors::Result<nsh::jni::objects::JClass<'a>> {
    use nsh::jni::objects::{JClass, JValue};
    let loader = env
        .call_method(app_context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
        .l()?;
    let name = env.new_string("dev.rein.ble.BleHeartRateHelper")?;
    let cls = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&name)],
        )?
        .l()?;
    Ok(JClass::from(cls))
}

/// 这台设备上扫描/连接需要的运行时权限名。
///
/// Android 12（API 31）起是 `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT`；更早的版本只能
/// 用定位权限（系统就是这么规定的）。
fn ble_permissions(sdk_int: i32) -> &'static [&'static str] {
    if sdk_int >= 31 {
        &[
            "android.permission.BLUETOOTH_SCAN",
            "android.permission.BLUETOOTH_CONNECT",
        ]
    } else {
        &["android.permission.ACCESS_FINE_LOCATION"]
    }
}

/// 正在等用户在系统弹窗里点选：同一时间只挂一个请求。
static PERMISSION_REQUEST_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
/// 上一次授权的答案：0 没问过 / 1 允许 / 2 拒绝。
static LAST_PERMISSION_ANSWER: AtomicU8 = AtomicU8::new(0);

/// 最小 `block_on`：只为在后台线程里等 `permissions::request` 的 Future。
///
/// 不能在引擎线程里等：`scan` / `connect` 是同步方法，必须立刻给出结果，而系统
/// 弹窗要等用户点。等下去界面就卡死在「连接中」。
fn block_on<F: std::future::Future>(future: F) -> F::Output {
    struct ThreadWaker(std::thread::Thread);
    impl std::task::Wake for ThreadWaker {
        fn wake(self: std::sync::Arc<Self>) {
            self.0.unpark();
        }
        fn wake_by_ref(self: &std::sync::Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = std::task::Waker::from(std::sync::Arc::new(ThreadWaker(
        std::thread::current(),
    )));
    let mut context = std::task::Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        match future.as_mut().poll(&mut context) {
            std::task::Poll::Ready(value) => return value,
            std::task::Poll::Pending => std::thread::park(),
        }
    }
}

/// 没授权时把系统授权弹窗拉起来，并返回一句给界面看的话。
fn request_ble_permissions(required: &'static [&'static str]) -> String {
    use nsh::permissions::Permission;

    if LAST_PERMISSION_ANSWER.load(Ordering::SeqCst) == 2 {
        return "需要蓝牙权限：系统里已经拒绝了「附近设备」，请到 设置 → 应用 → 权限 里打开后再试"
            .to_owned();
    }
    if !PERMISSION_REQUEST_IN_FLIGHT.swap(true, Ordering::SeqCst) {
        let names: Vec<&'static str> = required.to_vec();
        std::thread::spawn(move || {
            let granted = match block_on(nsh::permissions::request(&names)) {
                Ok(answers) => answers.iter().all(|answer| *answer == Permission::Granted),
                Err(_) => false,
            };
            LAST_PERMISSION_ANSWER.store(if granted { 1 } else { 2 }, Ordering::SeqCst);
            PERMISSION_REQUEST_IN_FLIGHT.store(false, Ordering::SeqCst);
        });
    }
    "需要蓝牙权限：已在系统弹窗里请求「附近设备」，允许后会自动重试".to_owned()
}

fn check_ble_permissions(
    env: &mut nsh::jni::JNIEnv<'_>,
    app_context: &nsh::jni::objects::JObject<'_>,
) -> Result<(), String> {
    use nsh::jni::objects::JValue;

    let sdk_int = env
        .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")
        .and_then(|value| value.i())
        .unwrap_or(31);

    let required = ble_permissions(sdk_int);
    for permission in required {
        let jperm = env
            .new_string(*permission)
            .map_err(|error| format!("权限字符串创建失败：{error}"))?;
        let granted = env
            .call_method(
                app_context,
                "checkSelfPermission",
                "(Ljava/lang/String;)I",
                &[JValue::Object(&jperm)],
            )
            .and_then(|value| value.i())
            .map(|code| code == 0)
            .unwrap_or(false);
        if !granted {
            // 没有权限：把弹窗拉起来再报错，界面据此显示「需要蓝牙权限」，
            // 上层拿到权限后会自动重试一次。
            return Err(request_ble_permissions(required));
        }
    }
    Ok(())
}

/// Android BLE 传输实现。
pub struct BleTransport {
    device: Option<Device>,
}

impl BleTransport {
    pub fn new() -> Result<Self, String> {
        Ok(Self { device: None })
    }
}

impl Transport for BleTransport {
    fn scan(&self, timeout: Duration) -> Result<Vec<Device>, String> {
        let timeout_ms = i32::try_from(timeout.as_millis().min(15_000)).unwrap_or(5_000);
        let raw = nsh::with_env(|env| {
            use nsh::jni::objects::{JObject, JString, JValue};

            let android = ndk_context::android_context();
            // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
            let app_context = unsafe { JObject::from_raw(android.context().cast()) };
            if let Err(msg) = check_ble_permissions(env, &app_context) {
                return Ok(Err(msg));
            }

            let helper = load_ble_helper_class(env, &app_context)?;
            let ret = env
                .call_static_method(
                    &helper,
                    "scan",
                    "(Landroid/content/Context;I)Ljava/lang/String;",
                    &[JValue::Object(&app_context), JValue::Int(timeout_ms)],
                )?
                .l()?;
            let jstr = JString::from(ret);
            let rust_str: String = env.get_string(&jstr)?.into();
            Ok(Ok(rust_str))
        })
        .map_err(|error| format!("调用 Android 蓝牙扫描失败：{error}"))??;

        if let Ok(err) = serde_json::from_str::<RawError>(&raw) {
            return Err(err.error);
        }
        let rows: Vec<RawDevice> =
            serde_json::from_str(&raw).map_err(|e| format!("解析扫描结果失败：{e}"))?;
        Ok(rows
            .into_iter()
            .map(|row| Device {
                id: row.id,
                name: row.name,
                sensor_location: row.sensor_location,
                rssi: row.rssi,
            })
            .collect())
    }

    fn connect(&mut self, device_id: &str) -> Result<Device, String> {
        self.disconnect();
        let raw = nsh::with_env(|env| {
            use nsh::jni::objects::{JObject, JString, JValue};

            let android = ndk_context::android_context();
            // SAFETY: ndk_context 由 NSH 在进程启动时初始化，生命周期覆盖进程。
            let app_context = unsafe { JObject::from_raw(android.context().cast()) };
            if let Err(msg) = check_ble_permissions(env, &app_context) {
                return Ok(Err(msg));
            }

            let helper = load_ble_helper_class(env, &app_context)?;
            let jid = env.new_string(device_id)?;
            let ret = env
                .call_static_method(
                    &helper,
                    "connect",
                    "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(&app_context), JValue::Object(&jid)],
                )?
                .l()?;
            let jstr = JString::from(ret);
            let rust_str: String = env.get_string(&jstr)?.into();
            Ok(Ok(rust_str))
        })
        .map_err(|error| format!("调用 Android 蓝牙连接失败：{error}"))??;

        if let Ok(err) = serde_json::from_str::<RawError>(&raw) {
            return Err(err.error);
        }
        let parsed: RawDevice =
            serde_json::from_str(&raw).map_err(|e| format!("解析连接结果失败：{e}"))?;
        let device = Device {
            id: parsed.id,
            name: parsed.name,
            sensor_location: parsed.sensor_location,
            rssi: parsed.rssi,
        };
        self.device = Some(device.clone());
        Ok(device)
    }

    fn disconnect(&mut self) {
        let _ = nsh::with_env(|env| {
            use nsh::jni::objects::JObject;
            let android = ndk_context::android_context();
            let app_context = unsafe { JObject::from_raw(android.context().cast()) };
            let helper = load_ble_helper_class(env, &app_context)?;
            let _ = env.call_static_method(&helper, "disconnect", "()V", &[]);
            Ok(())
        });
        self.device = None;
    }

    fn drain(&mut self) -> Vec<Sample> {
        match sample_queue().lock() {
            Ok(mut samples) => std::mem::take(&mut *samples),
            Err(poisoned) => {
                let mut samples = poisoned.into_inner();
                std::mem::take(&mut *samples)
            }
        }
    }

    fn connected(&self) -> Option<&Device> {
        let still_connected = nsh::with_env(|env| {
            use nsh::jni::objects::JObject;
            let android = ndk_context::android_context();
            let app_context = unsafe { JObject::from_raw(android.context().cast()) };
            let helper = load_ble_helper_class(env, &app_context)?;
            let val = env
                .call_static_method(&helper, "isConnected", "()Z", &[])?
                .z()?;
            Ok(val)
        })
        .unwrap_or(false);
        if still_connected {
            self.device.as_ref()
        } else {
            None
        }
    }

    fn battery(&self) -> Option<u8> {
        let level = nsh::with_env(|env| {
            use nsh::jni::objects::JObject;
            let android = ndk_context::android_context();
            let app_context = unsafe { JObject::from_raw(android.context().cast()) };
            let helper = load_ble_helper_class(env, &app_context)?;
            let val = env
                .call_static_method(&helper, "battery", "()I", &[])?
                .i()?;
            Ok(val)
        })
        .unwrap_or(-1);
        if (0..=100).contains(&level) {
            Some(level as u8)
        } else {
            None
        }
    }
}

impl Drop for BleTransport {
    fn drop(&mut self) {
        self.disconnect();
    }
}

/// 当前 UTC 毫秒。
#[must_use]
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}
