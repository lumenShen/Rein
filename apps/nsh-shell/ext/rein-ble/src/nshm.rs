// 历史副本：导出面已经搬进 `lib.rs`（`#[native_module]` + `#[class]`），
// 这个文件**不参与编译**，只留作对照。下面「无法编译 / 默认 feature 不含 nsh」的
// 说明是当时 rustc 1.96 的情形，现在已经不成立（nsh.json 里就是 features nsh + ble）。
//
// 暴露给 TSX 的 nshm 导出面（只在 `--features nsh` 时编译）。
//
// ⚠️ 这份文件**当前无法在本仓库编译**：nsh 0.8.1 的 `nsh-core` / `nsh-base`
// 要求 rustc 1.97，而仓库的 `rust-toolchain.toml` 固定 1.96。因此：
//
// - 默认 feature 不含 `nsh`，`cargo test` / `cargo check` 不会碰它；
// - 升级 Rust 并把 `rein-ble` 加进 `apps/nsh-shell/nsh.json` 的 `dependencies`
//   之后，它才会被 `nsh` 构建；
// - 届时先跑一次 `cargo check --features nsh` 校正与 nsh 0.8.1 的 API 差异，
//   再跑 `nsh check`。这是刻意留出的「启用步骤」，不是未完成的随意代码。
//
// 方法全部返回 JSON 字符串：TSX 侧用一个很薄的适配器（README §3）把它包成
// `BleHeartRateBridge`。为什么不让 Rust 直接返回结构体：nshm 的类型映射会随
// nsh 版本变化，而字符串是稳定契约，解析失败也只坏一个方法，不会让整个模块
// 加载失败。

use std::fmt::Write as _;

use nsh_core::prelude::*;

use crate::ble::{BleTransport, Device, Transport};
use crate::core::stats::Recording;
use crate::core::store::Store;

/// TSX 的入口类：`new HeartRateNative()`。
#[class]
pub struct HeartRateNative {
    transport: Option<BleTransport>,
    recording: Recording,
    store: Option<Store>,
    session_id: Option<String>,
}

#[native_module("rein-ble")]
fn native(registry: &mut Registry) {
    registry.class::<HeartRateNative>();
}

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
    ///
    /// 没有可用目录时返回 `{"ok":false}`，采集仍然能进行，只是不落盘。
    pub fn open(&mut self, dir: String) -> String {
        match Store::open(dir) {
            Ok(store) => {
                self.store = Some(store);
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
        self.session_id = Some(session_id);
        "{\"ok\":true}".to_owned()
    }

    /// 取走上次调用之后的新样本：`[{"at_ms":…,"bpm":…,"contact":…,"rr_ms":…}]`。
    ///
    /// 同时把样本追加到本地文件——TSX 不需要自己保存原始样本。
    pub fn drain(&mut self) -> String {
        let rows = self
            .transport
            .as_mut()
            .map(Transport::drain)
            .unwrap_or_default();
        let mut out = String::from("[");
        for (index, sample) in rows.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            if self.recording.push(*sample) {
                if let (Some(store), Some(id)) = (self.store.as_ref(), self.session_id.as_deref()) {
                    // 落盘失败不阻断读数：内存里还有，下一次会继续试。
                    let _ = store.append(id, sample);
                }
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

fn error_json(message: &str) -> String {
    let mut escaped = String::with_capacity(message.len() + 16);
    escape_into(&mut escaped, message);
    format!("{{\"error\":\"{escaped}\"}}")
}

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
