//! 真实 BLE 传输（btleplug）：扫描、连接、订阅 `0x2A37`、把通知变成样本。
//!
//! 只在启用 `ble` 特性时编译；不启用时整个 crate 仍然可以测试解析、统计与落盘。
//!
//! # 平台差异
//!
//! - **Windows**：WinRT，无需额外初始化；首次连接可能弹系统配对提示。
//! - **macOS**：需要在 `Info.plist` 里声明 `NSBluetoothAlwaysUsageDescription`。
//! - **Android**：额外两步，缺一不可（见 README §2）：
//!   1. 用 btleplug 自带的 Gradle 工程编出 Java 侧 jar，写进 `nsh.json`
//!      的 `android.libraries`；
//!   2. 在**从 Java 进入 native 的线程**上调用 `btleplug::platform::init(&mut env)`，
//!      并在此之前拿到 `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT` 运行时权限。
//!      `nsh.json android.permissions` 只声明，不会替你弹权限框。
//!
//! # 线程模型
//!
//! `btleplug` 是 async 的，而 nshm 的类方法在 UI 线程上同步调用。这里的做法是：
//! 所有 async 调用用 `futures::executor::block_on` 就地跑完；通知流放到一个
//! 后台线程里读，样本进 `Arc<Mutex<Vec<Sample>>>`，TSX 每秒 `drain()` 一次。
//! 这样 UI 线程只在 `scan/connect` 时被占用，读数阶段完全无阻塞。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use btleplug::api::{Central, Manager as _, Peripheral as _, ScanFilter};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::executor::block_on;
use futures::stream::StreamExt;
use uuid::Uuid;

use crate::core::hrm::{
    BATTERY_LEVEL_UUID, BODY_SENSOR_LOCATION_UUID, HEART_RATE_MEASUREMENT_UUID,
    HEART_RATE_SERVICE_UUID, parse_measurement,
};
use crate::core::stats::Sample;

/// 扫描到 / 已连接的心率设备。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Device {
    /// 平台设备标识（`PeripheralId` 的字符串形式）。
    pub id: String,
    /// 广播名。
    pub name: Option<String>,
    /// GATT Body Sensor Location（0 其它 / 1 胸 / …），没读到时为 `None`。
    pub sensor_location: Option<u8>,
    /// 信号强度。
    pub rssi: Option<i16>,
}

/// 传输层接口；测试用替身，真机用 [`BleTransport`]。
pub trait Transport {
    /// 扫描带心率服务的设备。
    ///
    /// # Errors
    ///
    /// 适配器不可用、扫描失败。
    fn scan(&self, timeout: Duration) -> Result<Vec<Device>, String>;

    /// 连接并开始接收通知。
    ///
    /// # Errors
    ///
    /// 设备不在列表、连接失败、没有 `0x2A37` 特征、订阅失败。
    fn connect(&mut self, device_id: &str) -> Result<Device, String>;

    /// 断开并停止通知线程。
    fn disconnect(&mut self);

    /// 取走上次调用之后的新样本。
    fn drain(&mut self) -> Vec<Sample>;

    /// 已连接的设备。
    fn connected(&self) -> Option<&Device>;

    /// 电量（0–100）；设备不报时 `None`。
    fn battery(&self) -> Option<u8>;
}

/// btleplug 实现。
pub struct BleTransport {
    adapter: Adapter,
    peripheral: Option<Peripheral>,
    device: Option<Device>,
    queue: Arc<Mutex<Vec<Sample>>>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    battery: Option<u8>,
}

impl BleTransport {
    /// 取第一个蓝牙适配器。
    ///
    /// # Errors
    ///
    /// 没有适配器（蓝牙关闭 / 无硬件 / 没权限）。
    pub fn new() -> Result<Self, String> {
        let manager =
            block_on(Manager::new()).map_err(|error| format!("蓝牙管理器不可用：{error}"))?;
        let adapters =
            block_on(manager.adapters()).map_err(|error| format!("枚举适配器失败：{error}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "没有可用的蓝牙适配器（蓝牙是否打开？）".to_owned())?;
        Ok(Self {
            adapter,
            peripheral: None,
            device: None,
            queue: Arc::new(Mutex::new(Vec::new())),
            stop: Arc::new(AtomicBool::new(false)),
            worker: None,
            battery: None,
        })
    }

    fn find(&self, device_id: &str) -> Result<Peripheral, String> {
        let peripherals = block_on(self.adapter.peripherals())
            .map_err(|error| format!("枚举设备失败：{error}"))?;
        peripherals
            .into_iter()
            .find(|peripheral| peripheral.id().to_string() == device_id)
            .ok_or_else(|| format!("设备 {device_id} 不在附近，请重新扫描"))
    }

    fn read_u8(&self, peripheral: &Peripheral, uuid_short: u128) -> Option<u8> {
        let uuid = Uuid::from_u128(uuid_short);
        let characteristic = peripheral
            .characteristics()
            .into_iter()
            .find(|characteristic| characteristic.uuid == uuid)?;
        let value = block_on(peripheral.read(&characteristic)).ok()?;
        value.first().copied()
    }
}

impl Transport for BleTransport {
    fn scan(&self, timeout: Duration) -> Result<Vec<Device>, String> {
        let service = Uuid::from_u128(HEART_RATE_SERVICE_UUID);
        block_on(self.adapter.start_scan(ScanFilter {
            services: vec![service],
        }))
        .map_err(|error| format!("开始扫描失败：{error}"))?;
        std::thread::sleep(timeout.min(Duration::from_secs(30)));
        let stop_result = block_on(self.adapter.stop_scan());
        let peripherals = block_on(self.adapter.peripherals())
            .map_err(|error| format!("枚举设备失败：{error}"))?;
        stop_result.map_err(|error| format!("停止扫描失败：{error}"))?;
        let mut found = Vec::new();
        for peripheral in peripherals {
            let Ok(Some(properties)) = block_on(peripheral.properties()) else {
                continue;
            };
            if !properties.services.contains(&service) {
                continue;
            }
            found.push(Device {
                id: peripheral.id().to_string(),
                name: properties.local_name.or(properties.advertisement_name),
                sensor_location: None,
                rssi: properties.rssi,
            });
        }
        // 信号强的排前面：心率带通常就在身上，远处同名设备的 RSSI 明显更低。
        found.sort_by_key(|device| std::cmp::Reverse(device.rssi.unwrap_or(i16::MIN)));
        Ok(found)
    }

    fn connect(&mut self, device_id: &str) -> Result<Device, String> {
        self.disconnect();
        let peripheral = self.find(device_id)?;
        block_on(async {
            if !peripheral
                .is_connected()
                .await
                .map_err(|error| format!("读取连接状态失败：{error}"))?
            {
                peripheral
                    .connect()
                    .await
                    .map_err(|error| format!("连接失败：{error}"))?;
            }
            peripheral
                .discover_services()
                .await
                .map_err(|error| format!("发现服务失败：{error}"))?;
            Ok::<(), String>(())
        })?;

        let measurement_uuid = Uuid::from_u128(HEART_RATE_MEASUREMENT_UUID);
        let characteristic = peripheral
            .characteristics()
            .into_iter()
            .find(|characteristic| characteristic.uuid == measurement_uuid)
            .ok_or_else(|| "设备没有心率测量特征（0x2A37），不是标准心率带".to_owned())?;
        block_on(peripheral.subscribe(&characteristic))
            .map_err(|error| format!("订阅心率通知失败：{error}"))?;
        let mut stream = block_on(peripheral.notifications())
            .map_err(|error| format!("打开通知流失败：{error}"))?;

        let queue = Arc::clone(&self.queue);
        let stop = Arc::clone(&self.stop);
        stop.store(false, Ordering::SeqCst);
        let worker_uuid = measurement_uuid;
        self.worker = Some(std::thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                match block_on(stream.next()) {
                    Some(notification) => {
                        if notification.uuid != worker_uuid {
                            continue;
                        }
                        let Ok(measurement) = parse_measurement(&notification.value) else {
                            // 坏帧不记：记进去会污染平均值与区间。
                            continue;
                        };
                        if let Ok(mut samples) = queue.lock() {
                            samples.push(Sample::new(
                                now_ms(),
                                measurement.bpm,
                                measurement.contact,
                                measurement.rr_ms,
                            ));
                        }
                    }
                    None => break,
                }
            }
        }));

        let name = block_on(peripheral.properties())
            .ok()
            .flatten()
            .and_then(|properties| properties.local_name);
        let device = Device {
            id: peripheral.id().to_string(),
            name,
            sensor_location: self.read_u8(&peripheral, BODY_SENSOR_LOCATION_UUID),
            rssi: None,
        };
        self.battery = self.read_u8(&peripheral, BATTERY_LEVEL_UUID);
        self.device = Some(device.clone());
        self.peripheral = Some(peripheral);
        Ok(device)
    }

    fn disconnect(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(peripheral) = self.peripheral.take() {
            let _ = block_on(peripheral.disconnect());
        }
        if let Some(worker) = self.worker.take() {
            // 断开后通知流会结束；这里 join 只是回收线程，不无限等待。
            let _ = worker.join();
        }
        self.device = None;
        self.battery = None;
    }

    fn drain(&mut self) -> Vec<Sample> {
        match self.queue.lock() {
            Ok(mut samples) => std::mem::take(&mut *samples),
            Err(poisoned) => {
                let mut samples = poisoned.into_inner();
                std::mem::take(&mut *samples)
            }
        }
    }

    fn connected(&self) -> Option<&Device> {
        // 只看 `self.device` 是不够的：心率带走出范围、自己关机、换电池，链路断了
        // 这里也不知道，界面会一直显示「实时」却不再有读数。
        let peripheral = self.peripheral.as_ref()?;
        let linked = futures::executor::block_on(peripheral.is_connected()).unwrap_or(false);
        if linked { self.device.as_ref() } else { None }
    }

    fn battery(&self) -> Option<u8> {
        self.battery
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn now_ms_is_after_the_epoch() {
        assert!(now_ms() > 1_700_000_000_000);
    }

    #[test]
    fn device_equality_is_value_based() {
        let device = Device {
            id: "AA:BB".to_owned(),
            name: Some("Polar H10".to_owned()),
            sensor_location: Some(1),
            rssi: Some(-52),
        };
        assert_eq!(device.clone(), device);
    }
}
