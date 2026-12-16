//! Rein 的蓝牙心率桥接（应用自带 nshm）。
//!
//! 分三层，边界刻意画在「能不能单测」上：
//!
//! | 层 | 模块 | 依赖 | 能测什么 |
//! |---|---|---|---|
//! | GATT 解析 | [`hrm`] | 无 | 0x2A37 的每一种 flag 组合、截断帧 |
//! | 记录与统计 | [`stats`] | 无 | 区间、时间加权、断档、落盘线格式 |
//! | 本地落盘 | [`store`] | `std::fs` | 追加、重读、列表、删除 |
//! | 真实传输 | `ble`（feature） | Windows: `btleplug`；Android: JNI `BleHeartRateHelper` | 真机 BLE |
//! | TSX 导出 | `nsh`（feature） | `nsh-core` | `HeartRateNative` 类 |

pub mod core;

#[cfg(all(feature = "ble", not(target_os = "android")))]
pub mod ble;

#[cfg(all(feature = "ble", target_os = "android"))]
#[path = "ble_android.rs"]
pub mod ble;

pub use core::{hrm, stats, store};

#[cfg(feature = "nsh")]
use std::fmt::Write as _;

#[cfg(feature = "nsh")]
use nsh_core::prelude::*;

#[cfg(feature = "nsh")]
use crate::ble::{BleTransport, Device, Transport};
#[cfg(feature = "nsh")]
use crate::core::stats::{Recording, Sample};
#[cfg(feature = "nsh")]
use crate::core::store::Store;

/// TSX 的入口类：`new HeartRateNative()`。
#[cfg(feature = "nsh")]
#[class]
pub struct HeartRateNative {
    transport: Option<BleTransport>,
    recording: Recording,
    store: Option<Store>,
    session_id: Option<String>,
}

#[cfg(feature = "nsh")]
fn rows_json(rows: &[Sample]) -> String {
    let mut out = String::from("[");
    for (index, sample) in rows.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        let contact = match sample.contact {
            Some(true) => "true",
            Some(false) => "false",
            None => "null",
        };
        let rr = sample
            .rr_ms
            .map(|value| value.to_string())
            .unwrap_or_else(|| "null".to_owned());
        let _ = write!(
            out,
            "{{\"at_ms\":{},\"bpm\":{},\"contact\":{contact},\"rr_ms\":{rr}}}",
            sample.at_ms, sample.bpm
        );
    }
    out.push(']');
    out
}

#[cfg(feature = "nsh")]
#[native_module("rein-ble")]
fn native(registry: &mut Registry) {
    registry.class::<HeartRateNative>();
}

#[cfg(feature = "nsh")]
#[class]
impl HeartRateNative {
    /// 不连接任何设备；先 `open` 数据目录、再 `scan`。
    pub fn new() -> Self {
        Self {
            transport: None,
            recording: Recording::new(),
            store: None,
            session_id: None,
        }
    }

    /// 设置落盘目录（TSX 传 `process.dataDir` 下的子目录）。
    pub fn open(&mut self, dir: String) -> String {
        match Store::open(dir.clone()) {
            Ok(store) => {
                self.store = Some(store);
                #[cfg(all(feature = "ble", target_os = "android"))]
                crate::ble::configure_store(&dir);
                "{\"ok\":true}".to_owned()
            }
            Err(error) => error_json(&error.to_string()),
        }
    }

    /// 扫描带心率服务的设备（毫秒）。返回设备数组。
    pub fn scan(&mut self, timeout_ms: u32) -> String {
        let transport = match self.ensure_transport() {
            Ok(transport) => transport,
            Err(message) => return error_json(&message),
        };
        match transport.scan(std::time::Duration::from_millis(u64::from(
            timeout_ms.min(30_000),
        ))) {
            Ok(devices) => {
                let mut out = String::from("[");
                for (index, device) in devices.iter().enumerate() {
                    if index > 0 {
                        out.push(',');
                    }
                    write_device(&mut out, device);
                }
                out.push(']');
                out
            }
            Err(error) => error_json(&error.to_string()),
        }
    }

    /// 连接设备并开始接收通知。
    pub fn connect(&mut self, device_id: String) -> String {
        let transport = match self.ensure_transport() {
            Ok(transport) => transport,
            Err(message) => return error_json(&message),
        };
        match transport.connect(&device_id) {
            Ok(device) => {
                let mut out = String::new();
                write_device(&mut out, &device);
                out
            }
            Err(error) => error_json(&error.to_string()),
        }
    }

    /// 断开。
    pub fn disconnect(&mut self) -> String {
        if let Some(transport) = self.transport.as_mut() {
            transport.disconnect();
        }
        #[cfg(all(feature = "ble", target_os = "android"))]
        crate::ble::end_background_session();
        status_json(false, None, None)
    }

    /// 当前状态：`{"state":"idle|connected","device":…,"battery":…}`。
    pub fn status(&self) -> String {
        match self.transport.as_ref().and_then(Transport::connected) {
            Some(device) => {
                let battery = self.transport.as_ref().and_then(Transport::battery);
                status_json(true, Some(device), battery)
            }
            None => status_json(false, None, None),
        }
    }

    /// 开始一场记录（清空缓冲区；样本仍会追加到 `end` 之前的同一个文件）。
    pub fn begin(&mut self, session_id: String) -> String {
        self.recording.clear();
        #[cfg(all(feature = "ble", target_os = "android"))]
        crate::ble::begin_background_session(&session_id);
        self.session_id = Some(session_id);
        "{\"ok\":true}".to_owned()
    }

    /// 读取某个 session 已落盘的全部样本（崩溃恢复/后台补录用）。
    pub fn read_session(&self, session_id: String) -> String {
        let Some(store) = self.store.as_ref() else {
            return "[]".to_owned();
        };
        match store.read(&session_id) {
            Ok(rows) => rows_json(&rows),
            Err(_) => "[]".to_owned(),
        }
    }

    /// 取走上次调用之后的新样本：`[{"at_ms":…,"bpm":…,"contact":…,"rr_ms":…}]`。
    pub fn drain(&mut self) -> String {
        let rows = self
            .transport
            .as_mut()
            .map(Transport::drain)
            .unwrap_or_default();
        let background_owns_store = {
            #[cfg(all(feature = "ble", target_os = "android"))]
            {
                crate::ble::background_session_active()
            }
            #[cfg(not(all(feature = "ble", target_os = "android")))]
            {
                false
            }
        };
        for sample in &rows {
            if self.recording.push(*sample) && !background_owns_store {
                if let (Some(store), Some(id)) = (self.store.as_ref(), self.session_id.as_deref()) {
                    let _ = store.append(id, sample);
                }
            }
        }
        rows_json(&rows)
    }

    /// 当前摘要（JSON，字段与 `workout.heart_rate` 一致）。
    pub fn summary(&self, max_hr_bpm: u16) -> String {
        match self.recording.summary(max_hr_bpm) {
            Some(summary) => summary.to_json(),
            None => "null".to_owned(),
        }
    }

    /// 落盘线格式（可直接交给 TSX 的 `Storage`，或作为导出附件）。
    pub fn wire(&self) -> String {
        self.recording
            .encode_wire()
            .unwrap_or_else(|| "null".to_owned())
    }

    /// 电量（0–100）；未知返回 -1。
    pub fn battery(&self) -> i32 {
        self.transport
            .as_ref()
            .and_then(Transport::battery)
            .map(i32::from)
            .unwrap_or(-1)
    }
}

#[cfg(feature = "nsh")]
impl HeartRateNative {
    fn ensure_transport(&mut self) -> Result<&mut BleTransport, String> {
        if self.transport.is_none() {
            self.transport = Some(BleTransport::new()?);
        }
        self.transport
            .as_mut()
            .ok_or_else(|| "蓝牙不可用".to_owned())
    }
}

#[cfg(feature = "nsh")]
fn error_json(message: &str) -> String {
    let mut escaped = String::with_capacity(message.len() + 16);
    escape_into(&mut escaped, message);
    format!("{{\"error\":\"{escaped}\"}}")
}

#[cfg(feature = "nsh")]
fn write_device(out: &mut String, device: &Device) {
    let mut name = String::new();
    if let Some(value) = device.name.as_deref() {
        escape_into(&mut name, value);
    }
    let name_json = if device.name.is_some() {
        format!("\"{name}\"")
    } else {
        "null".to_owned()
    };
    let sensor = device
        .sensor_location
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    let rssi = device
        .rssi
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    let mut id = String::new();
    escape_into(&mut id, &device.id);
    let _ = write!(
        out,
        "{{\"id\":\"{id}\",\"name\":{name_json},\"sensor_location\":{sensor},\"rssi\":{rssi}}}"
    );
}

#[cfg(feature = "nsh")]
fn status_json(connected: bool, device: Option<&Device>, battery: Option<u8>) -> String {
    let state = if connected { "connected" } else { "idle" };
    let device_json = match device {
        Some(device) => {
            let mut out = String::new();
            write_device(&mut out, device);
            out
        }
        None => "null".to_owned(),
    };
    let battery_json = battery
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_owned());
    format!("{{\"state\":\"{state}\",\"device\":{device_json},\"battery\":{battery_json}}}")
}

#[cfg(feature = "nsh")]
fn escape_into(out: &mut String, value: &str) {
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other if (other as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", other as u32);
            }
            other => out.push(other),
        }
    }
}
