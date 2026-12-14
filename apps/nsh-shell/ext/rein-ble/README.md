# rein-ble：应用自带的心率 nshm

这个 crate 是 Rein 的**原生蓝牙心率桥接**：解析 GATT `0x2A37`、累计统计、把样本落到本机文件，并把一个类导出给 TSX。它是「桌面 + 手机都能连心率带」这条路径的实现部分（决策见 [`docs/adr/0003-heart-rate-ble.md`](../../../../docs/adr/0003-heart-rate-ble.md)）。

## 1. 现状：核心可测，导出面已接入（`nsh.json` 里 features = ["nsh", "ble"]）

| 部分 | 状态 | 说明 |
|---|---|---|
| `src/core/hrm.rs` | ✅ 已测 | 每一种 flag 组合、截断帧 |
| `src/core/stats.rs` | ✅ 已测 | 区间、时间加权、断档、线格式 |
| `src/core/store.rs` | ✅ 已测 | 追加、重读、列表、删除、路径穿越 |
| `src/ble.rs` | ✅ 编译通过（Windows） | btleplug 扫描/连接/订阅；Android 需 Java 侧 |
| `src/nshm.rs` | ✅ 编译/测试通过（stable 1.100.1） | `nsh-core 0.8.1` 要 rustc 1.97；stable 已满足 |

默认 feature 是空的，所以：

```bash
cargo test  --manifest-path apps/nsh-shell/ext/rein-ble/Cargo.toml          # 19 passed
cargo check --manifest-path apps/nsh-shell/ext/rein-ble/Cargo.toml --features ble
# 导出面（stable 1.100.1 即可）：
cargo check --features nsh,ble
cargo test  --features nsh,ble          # 21 passed
```

启用 nshm 时：

```bash
nsh add --path ext/rein-ble --features nsh,ble
```

stable 1.100.1 已满足 1.97；CI 需同步最低版本。

## 2. Android 额外两步

btleplug 的 Android 后端是 Rust + Java 的混合构建，缺一不可：

1. **Java 侧**：用 crate 源码里的 `src/droidplug/java`（Gradle 工程）编出 **jar**（比 aar 稳：NSH 打包器不保证处理 aar 的资源/R.txt），放进 `apps/nsh-shell/android/libs/`，并在 `nsh.json` 里声明：

   ```json
   {
     "android": {
       "libraries": ["android/libs/btleplug.jar"]
     }
   }
   ```

   R8/ProGuard 需保留 `com.nonpolynomial.**` 与 `io.github.geddygedgy.**`。
   权限不必写在这里：`Cargo.toml` 的 `[package.metadata.nsh.android] permissions` 已经声明了 `BLUETOOTH_SCAN` / `BLUETOOTH_CONNECT`（见本文件 §2 开头）。API ≤ 30 另需 `BLUETOOTH`、`BLUETOOTH_ADMIN`、`ACCESS_FINE_LOCATION`。

2. **运行时权限**：声明不等于授权。nshm 里用 NSH 的 Android 权限 API 请求（不需要另写 Java）：

   ```rust
   // Cargo.toml:
   // [target.'cfg(target_os = "android")'.dependencies]
   // nsh-platform-android = "0.8"     # 库名是 `nsh`
   use nsh::permissions::{self, Permission};

   pub async fn request_bluetooth() -> Result<bool, String> {
       let answers = permissions::request(&[
           "android.permission.BLUETOOTH_SCAN",
           "android.permission.BLUETOOTH_CONNECT",
       ]).await.map_err(|e| e.to_string())?;
       Ok(answers.iter().all(|a| *a == Permission::Granted))
   }
   ```

   `permissions::state(..)` / `states(..)` 只查询不弹窗；返回 `Undeclared` 说明 manifest 里没声明。
   注意 **btleplug 的 Java 侧不检查权限**（`@SuppressLint("MissingPermission")`），没授权时会以 Java `SecurityException` 冒出来，所以必须先请求。

3. **初始化**：`btleplug::platform::init(&mut env)` 必须能找到应用的类。NSH 的 Rust 新线程用 `FindClass` 只能看到系统类，所以要在**主线程 / Java 进入的线程**上调用（例如经 `nsh::run_on_main_thread`），或先设置 `Thread.currentThread().setContextClassLoader(...)`。

Windows / macOS 没有这一步；macOS 另需 `NSBluetoothAlwaysUsageDescription`。

## 3. 启用步骤（工具链就绪后）

```bash
cd apps/nsh-shell
nsh add --path ext/rein-ble --features nsh,ble
nsh check
cargo check --features nsh,ble --manifest-path ext/rein-ble/Cargo.toml  # 校正 nsh API
```

然后在 TSX 里把类包成 `BleHeartRateBridge`：

```tsx
import { HeartRateNative } from "rein-ble";
import { process } from "nsh";

const native = new HeartRateNative();
native.open(`${process.dataDir}/hr`);

globalThis.__REIN_HR__ = {
  scan: async (ms) => JSON.parse(native.scan(ms)),
  connect: async (id) => {
    const result = JSON.parse(native.connect(id));
    if (result.error) throw new Error(result.error);
  },
  disconnect: async () => { native.disconnect(); },
  status: () => JSON.parse(native.status()),
  drain: async () => JSON.parse(native.drain()),
  battery: async () => {
    const value = native.battery();
    return value < 0 ? null : value;
  },
};
```

## 4. 导出面

`HeartRateNative`（JSON 字符串进出，避免依赖 nshm 的结构体映射）：

| 方法 | 返回 |
|---|---|
| `new()` | 实例 |
| `open(dir: String)` | `{"ok":true}` / `{"error":…}` |
| `scan(timeout_ms: u32)` | `[{id,name,sensor_location,rssi}]` |
| `connect(device_id: String)` | 设备 JSON / `{"error":…}` |
| `disconnect()` | 状态 JSON |
| `status()` | `{"state":"idle|connected","device":…,"battery":…}` |
| `begin(session_id: String)` | `{"ok":true}`（清缓冲，后续样本写入该 id 的文件） |
| `drain()` | `[{at_ms,bpm,contact,rr_ms}]`（同时追加落盘） |
| `summary(max_hr_bpm: u16)` | 摘要 JSON（字段同 `workout.heart_rate`）/ `null` |
| `wire()` | 线格式字符串 / `null` |
| `battery()` | 0–100，未知 `-1` |

样本真正落盘在 `open(dir)` 指定的目录：每场一个 `<session_id>.csv`，首行 `#rein-hr-v1`，之后每行 `at_ms,bpm,contact,rr_ms`，每次追加 `sync_data`。

## 5. 边界

- **只做**标准 GATT 心率服务（`0x180D` / `0x2A37`）与可选的 `0x2A38`（佩戴位置）、`0x2A19`（电量）。
- **不做**厂商私有协议（Polar Measurement Data、Garmin 私有特征）、不做医疗判断。
- 扫描只筛 `0x180D`，不会把「普通蓝牙耳机」列进来。
- `drain()` 是「取走」语义：TSX 每秒调用一次，重复调用不会重放。
