# ADR 0003：心率指标接入（蓝牙心率带，桌面 + 手机）

- 状态：**提议（已实现壳侧与原生核心，真实设备与 Android 打包未验证）**
- 日期：2026-12-13
- 影响范围：`apps/nsh-shell`（训练沉浸页、心率视图、本地存储）、新增 `apps/nsh-shell/ext/rein-ble`（nshm）、`crates/domain`（心率领域模型）、`plugins/fitness`（数据归属）、`docs/privacy.md`
- 相关文档：[`docs/design/heart-rate.md`](../design/heart-rate.md)、[`docs/v2-migration-analysis.md`](../v2-migration-analysis.md) §12.6、[`plugins/fitness/README.md`](../../plugins/fitness/README.md)

## 1. 问题

v3 目前**没有心率模型**：

- v2 的 `workouts.hr_json` 在迁移时明确不迁（`docs/v2-migration-analysis.md:675`），理由是当时没有消费方；
- `apps/nsh-shell/src/pages/session/HeartRateView.tsx` 只有版式，读数一律「—」，注释里写着「不编一个 BPM 出来」；
- `src/lib/sessionMachine.ts:13` 注明「不记心率、不记热量」。

用户要求：**接蓝牙心率设备，桌面端和手机端都做好，心率数据、折线图和运动结果要落盘。**

这不是「加一个数字」：它同时牵涉原生设备访问、跨端权限、敏感数据存储、图表渲染与训练结果的关联。ADR 要回答的是「用哪条链路」，design 文档回答「怎么接」。

## 2. 约束（全部经过本机实测，不是推测）

| # | 约束 | 证据 |
|---|---|---|
| C1 | NSH 0.8.1 **没有蓝牙模块**，标准模块只有 buffer/crypto/path/url/zlib/os/console/fs/process/net/websocket | 官方 Standard modules 列表；`grep -ri bluetooth ~/.nsh` 只命中浏览器 shim 与 `lib.dom.d.ts` |
| C2 | 打包后的应用**不是浏览器页面**，没有 `navigator.bluetooth`；WebView 也不支持 Web Bluetooth | NSH 原生宿主渲染原生视图；Web Bluetooth 只在 Chrome/Edge 的网页里可用 |
| C3 | NSH 支持**应用自带 Rust nshm**（`ext/`），通过 `#[native_module]` 把类/模块/组件导出给 TSX，类型自动生成 | `nsh init --template mixed` 生成的 `ext/<name>-native`；`nsh add --path` |
| C4 | **当前工具链挡住 nshm**：`nsh-core@0.8.1` / `nsh-base@0.8.1` 要求 rustc **1.97**，仓库 `rust-toolchain.toml` 固定 **1.96** | `cd /tmp/nshprobe && nsh check` 实测：`error: rustc 1.96.0 is not supported ... requires rustc 1.97` |
| C5 | Android 权限：`nsh.json` 或 nshm 的 `[package.metadata.nsh.android]` **声明**；运行时申请用 Rust 侧 `nsh-platform-android`（库名 `nsh`）的 `permissions::request`，TSX 没有权限 API | 官方 Packaging §Permissions；`nsh-platform-android 0.8.1` 的 `permissions::{request,state}` |
| C6 | Android 可以携带 Java 库（jar / AAR / dex），写进 `nsh.json` 的 `android.libraries` | 同上 §Java code |
| C7 | `nsh/storage` 是 **5 MB** 的键值存储，跨启动保留，Android/Windows 都可用 | `nsh` 类型声明 `StorageModule` 注释 |
| C8 | `btleplug 0.13.5` 支持 Windows / macOS / Linux / Android / iOS；Windows 后端在本机 **rustc 1.96 下编译通过** | 本机 `cargo check`（新 crate + btleplug）→ Finished |
| C9 | btleplug 的 Android 后端需要 **Java 侧 jar**（`com.nonpolynomial.btleplug.android.impl.*`）与 `platform::init(env)`，且必须在能看到应用 classloader 的线程上初始化 | btleplug README §Android；`src/droidplug/mod.rs::init` |
| C10 | 训练结果 `workout` 是日程条目里的可选 JSON，服务端**原样存进事件与投影**，增加子字段不需要 SQL 迁移 | `routes_agenda_write/parse.rs` 反序列化 `WorkoutDetail`；`server-store` 存 `payload_json` |
| C11 | 日程列表接口整份返回条目（含 `workout`），所以**样本不能塞进日程 doc** | `App.tsx fetchAllAgendaRows` 读 `GET /v1/agenda`；`item_view` 返回 `workout` |
| C12 | `WorkoutSet` 没有时间戳，无法把心率对齐到「第几组」 | `crates/domain/src/workout.rs` 只有重量/次数/热身/口径/单侧 |

## 3. 备选方案

### A. Web Bluetooth（`navigator.bluetooth`）

- **桌面**：只有 Chrome/Edge 网页可用，且要求 HTTPS/localhost 与用户手势。
- **手机**：Android Chrome 可用；**iOS Safari 不支持**。
- **打包后的 NSH 应用**：没有网页上下文，用不了；WebView 也不实现 Web Bluetooth。
- 结论：只能作为 **`nsh run --target web` 的附加能力**，不能作为产品主路径。

### B. 健康平台（Android Health Connect / Apple HealthKit）

- 优势：不用管 BLE 细节，用户已有数据可直接用。
- 劣势：**不是实时流**；授权与隐私审查重；心率带厂商数据是否写入平台取决于厂商 App；桌面端没有对应物。
- 结论：作为**历史导入**的补充（未来），不能替代实时训练心率。

### C. 本机 sidecar 服务（桌面 Rust 守护进程 + 本地 HTTP）

- 桌面可行：`nsh.json` 已经放行 `127.0.0.1:18091`，壳可以直接 `fetch`。
- Android **不可行**：应用不能像桌面一样拉起一个独立常驻进程；前台服务需要原生工程与 manifest 组件，而当前 `apps/android-host` 只有文档、没有 Gradle 工程。
- 结论：只能覆盖桌面，且要多维护一个进程的生命周期；**不作为主路径**，但可作为桌面调试/降级方案。

### D. 应用自带 Rust nshm + `btleplug`（推荐）

- 同一份 Rust 代码在 Windows / Android 上走各自的原生 BLE 栈（WinRT / Android BluetoothGatt）。
- 解析、统计、落盘都在 Rust 里，TSX 只拿结果，符合「统计不放前端」的既有规则。
- 代价：需要 rustc 1.97、Android 运行时权限、btleplug 的 Java 侧 jar。
- 结论：**唯一同时覆盖桌面与手机的路径**，选它。

### E. 手机中继（手机连表 → 服务端/局域网 → 桌面）

- 需要手机常驻前台并保持网络；单机、离线、桌面独立使用都会失效。
- 结论：作为 D 的兜底，不单独实现。

### 决策表

| 方案 | Windows 打包应用 | Android 打包应用 | 实时 | 额外进程 | 结论 |
|---|---|---|---|---|---|
| A Web Bluetooth | ❌ | ⚠️ 仅 Chrome 网页 | ✅ | 否 | web 目标附加 |
| B Health Connect/HealthKit | ❌ | ⚠️ 历史数据 | ❌ | 否 | 未来导入 |
| C 本地 sidecar | ✅ | ❌ | ✅ | 是 | 桌面降级 |
| **D Rust nshm + btleplug** | ✅ | ✅（需 Java 侧 jar） | ✅ | 否 | **采用** |
| E 手机中继 | ⚠️ | ⚠️ | ✅ | 是 | 兜底 |

## 4. 决策

**采用 D：应用自带 Rust nshm（`apps/nsh-shell/ext/rein-ble`），通过 `btleplug` 连接标准 GATT 心率服务（`0x180D` / `0x2A37`），以 1 Hz 轮询把样本交给 TSX；原始样本留在本机，摘要随训练结果写入 `workout.heart_rate`。**

配套决定：

1. **轮询而不是回调/监听**：nshm 确实支持 `async fn → Promise` 与 `on(callback) → Stop`，但心率只需要 1 Hz 的状态。轮询让「断连、丢帧、桥接层报错」都退化成一次空的 `drain()`，不会把异常抛进 UI，也不用维护监听生命周期；`scan / connect / drain / summary` 四个同步方法足够。
2. **样本与摘要分开存**：`heart_rate` 摘要在 `WorkoutDetail` 里（会随日程列表返回，必须小）；样本在本地序列（`hrs_` 记录）。理由 C11。
3. **不伪造数据**：没有桥接层、没权限、没接触皮肤时，界面显示「未接入 / 未连接 / —」，绝不生成演示 BPM。这条沿用 `HeartRateView` 原有注释的立场。
4. **口径唯一来源是 Rust**：区间、时间加权平均、断档规则在 `crates/domain/src/heart_rate.rs`；壳侧同口径实现只用于「原生桥接层接上之前」的即时显示，接上后摘要改读宿主返回值。三份实现（domain / TSX / nshm）由 `docs/design/heart-rate.md` §4 的对照表约束，各有测试。

## 5. 架构

```text
心率带（Polar H10 / 臂带 / 手表）
   │  GATT 0x2A37 notify，约 1 Hz
   ▼
apps/nsh-shell/ext/rein-ble（Rust nshm，应用内）
   ├─ hrm.rs      字节解析（bit0 位宽 / 接触 / 能量 / RR）
   ├─ stats.rs    记录、区间、时间加权、断档
   ├─ store.rs    追加文件（每场一个 CSV，逐行 fsync）
   └─ ble.rs      btleplug：扫描 / 连接 / 订阅 / 通知线程
   │  drain() 每秒取一次增量（JSON 字符串）
   ▼
TSX 壳（apps/nsh-shell）
   ├─ host/ble.ts        桥接层契约与注入校验（缺省 unsupported）
   ├─ lib/heartRate.ts   摘要、落盘线格式、图表几何（纯函数，可 node:test）
   ├─ lib/heartRateRecorder.ts  每秒轮询、15 秒批量落盘、崩溃恢复、保留 30 场
   ├─ components/HeartRateChart.tsx  Canvas 折线图（断档断开、尖峰保留）
   └─ pages/session/HeartRateView.tsx 卡片 / 抽屉 / 区间 / 设备
   │  结束时：workout.heart_rate = 摘要
   ▼
POST /v1/agenda → events.payload（agenda 流）→ agenda_projection
```

### 5.1 为什么 1 Hz 轮询

- 心率带本身就是 1 Hz 量级；更高频只增加 JSON 与重绘。
- 通知到达在原生线程，TSX 侧不需要跨线程回调。
- 训练页本来就有 1 秒 tick（`App.tsx` 的计时 effect），复用它，不新增定时器。

### 5.2 为什么要「断档不连线」

休息时心率带常常停止上报（或用户把胸带摘了）。把 30 分钟空白用直线连起来，图上会显示成「持续有氧」——它不只是难看，会直接虚构训练量。因此：

- 统计：间隔 > 5 秒不计入任何区间；
- 图表：跨断档切成独立折线；
- 摘要：单独记录 `gap_seconds`，界面写明「另有 X 分钟没有读数」。

### 5.3 为什么摘要进训练结果、样本不进

- 日程列表整份返回条目（C11），5 400 个样本会让每次列表请求多几十 KB × N 条；
- 心率样本属于敏感健康数据，默认留在设备上更符合 `docs/privacy.md` 的「最小收集」；
- 摘要（约 200 字节）足以回答「这次练得有多累」，也是跨设备可见的部分。

## 6. 数据模型

### 6.1 样本

```text
HeartRateSample { at_ms: i64, bpm: u16, contact: Option<bool>, rr_ms: Option<u16> }
```

- `bpm` 可信范围 **25–250**；0 是「没接触」的常见读数，按不可测处理。
- `at_ms` 是**收到通知的本机 UTC 毫秒**，不是设备时间：心率带没有可靠的时钟。
- `rr_ms` 只保留最近一个，不参与统计（为将来的 HRV 留位）。

### 6.2 摘要

```text
sample_count, started_at_ms, ended_at_ms,
min_bpm, max_bpm, avg_bpm,            // avg 是时间加权
max_hr_bpm, max_hr_source,            // manual | age | default
zone_seconds: [u32; 5],               // 热身/燃脂/有氧/无氧/极限
gap_seconds, contact_lost_samples
```

最大心率优先级：用户手填（100–220）> 年龄估算 `220 − age`（10–100 岁）> 默认 190。`max_hr_source` 必须跟着摘要走，否则「按 190 算的极限 10 分钟」会被误读成实测。

### 6.3 落盘线格式（v1）

```json
{"v":1,"t":1700000000000,"s":[[0,72],[1001,73],[1000,74]]}
```

- `t`：首条时间；`s`：`[相对上一条的毫秒差, bpm]`。
- 1 Hz、90 分钟 ≈ 5 400 条 ≈ 40 KB；同一份格式用于 `Storage`、nshm 的 `wire()` 与将来服务端样本流。
- 不存 `contact` / `rr_ms`：前者已折算进摘要，后者当前没有消费方。要加就升 `v`。

### 6.4 本地键布局（TSX 记录器）

```text
rein.hr.v1.index          { v, sessions: [SessionMeta] }   最近 30 场摘要
rein.hr.v1.active         { v, meta }                      正在记录的一场
rein.hr.v1.session.<id>   "<wire JSON>"                    压缩样本
```

30 场 × 40 KB ≈ 1.2 MB，在 5 MB 上限内；超出丢最旧，不丢当前。

`Storage` 在设备上是一整张 `storage.json`，每次写入会序列化整表，所以记录器**按 15 秒批量落盘**而不是逐条写——逐条写等于每分钟重写几十 MB，在手机上是白耗电。

### 6.5 与训练结果的关联

- 训练结束时先算摘要，随 `workout` 一起提交（一次写入，避免两步写的 revision 打架）；
- 拿到 `item_id` 后 `finish(item_id)`，把本地记录标记为属于该日程；
- 服务端不需要新表：`WorkoutDetail.heart_rate` 是可选的 serde 字段，不写时**不出现键**（与 `workout` 的既有约定一致）。

### 6.6 已知缺口

- **无法对齐到组**：`WorkoutSet` 没有开始/结束时间（C12），所以只能给整场摘要。Phase 2 给每一组加 `started_at_ms`，才能回答「第 3 组心率 172」。
- **iOS 未接入**：当前产品目标是 Windows + Android；iOS 需要 `NSBluetoothAlwaysUsageDescription` 与同一 nshm（btleplug 支持 iOS）。
- **HRV 未做**：RR 已保留但未统计。

## 7. 平台权限与打包

### Windows

- WinRT BLE，不需要 manifest 权限；
- 首次连接可能弹系统配对/授权提示；
- 打包后的桌面应用与 `nsh run` 行为一致，但**必须在真机上验证**（C8 只证明能编译）。

### Android（关键路径）

1. **声明权限**：放在 nshm 的 `Cargo.toml`（推荐，跟着代码走）或 app 的 `nsh.json`，两种写法等价：

```toml
[package.metadata.nsh.android]
permissions = [
  "android.permission.BLUETOOTH_SCAN",
  "android.permission.BLUETOOTH_CONNECT",
]
```

```json
{ "android": { "permissions": ["BLUETOOTH_SCAN", "BLUETOOTH_CONNECT"] } }
```

API ≤ 30 还要 `BLUETOOTH`、`BLUETOOTH_ADMIN`、`ACCESS_FINE_LOCATION`（Android 11 及以下扫描 BLE 必须有定位权限）。

2. **运行时申请**：声明不等于授权。nshm 里用 NSH 的 Android 权限 API（不需要自己写 Java ActivityCompat）：

```rust
use nsh::permissions::{self, Permission};

let answers = permissions::request(&[
    "android.permission.BLUETOOTH_SCAN",
    "android.permission.BLUETOOTH_CONNECT",
]).await?;
if answers.iter().all(|answer| *answer == Permission::Granted) { /* 可以 scan */ }
```

`permissions::state(..)` / `states(..)` 只查询不弹窗；`Undeclared` 表示 manifest 没声明。
btleplug 的 Java 侧**不检查权限**，未授权会以 Java `SecurityException` 出现，所以必须先申请。

3. **Java 侧 jar**：btleplug 的 Java 源码在 crate 的 `src/droidplug/java`，用 Gradle 编出 **jar**（比 aar 稳），写进 `android.libraries`（C6/C9）。R8/ProGuard 需保留 `com.nonpolynomial.**` 与 `io.github.geddygedgy.**`。

4. **初始化线程**：`btleplug::platform::init(&mut env)` 必须在 classloader 能看到应用类的线程上调用——从 Java 进入 native 的线程满足；用 NSH 的 `run_on_main_thread` 最稳，或先 `Thread.currentThread().setContextClassLoader(...)`。

### Web（可选）

`nsh run --target web` 时可以用 Web Bluetooth（Chrome/Edge），但需要 HTTPS/localhost 与用户手势，且与原生应用不是同一条路径；本期不实现。

## 8. 失败模式与处理

| 情况 | 表现 | 处理 |
|---|---|---|
| 蓝牙关闭 / 无适配器 | `scan` 返回错误 | 状态 `error` + 可读原因，不显示读数 |
| 权限被拒（Android） | btleplug 抛 `PermissionDeniedException` | 提示去系统设置；不重复弹窗 |
| 设备不在范围 | `connect` 报「不在附近」 | 保留扫描入口，重试 |
| 连接中断 | 通知流结束，样本停止 | 记录不断档：`gap_seconds` 增长；用户可重连，样本继续追进同一场 |
| 无接触（bpm 0） | 设备发 0 或 `contact=false` | 不计数、不进区间；`contact_lost_samples` 记录 |
| 时钟回跳 / 重复帧 | 同一毫秒两条 | 同毫秒替换、更早丢弃（三端同规则） |
| 存储满（5 MB） | `Storage.setItem` 抛配额错误 | 内存样本不丢；摘要仍随训练提交；状态里显示错误 |
| 进程被回收 | 半场记录留在 `active` | 下次启动 `recover()` 并入历史，只保存不续记 |
| 多台同名设备 | 扫描列表重名 | 显示 RSSI 与设备 id 尾段；按 RSSI 排序 |
| 训练一组都没完成 | 空训练 | 丢弃心率，不写历史（空数据只会污染曲线） |

## 9. 隐私

- 心率是**健康数据**：原始样本默认只写本机（`Storage` / nshm 数据目录），不上传；
- 只有摘要随训练结果进入**用户自部署**的 Service；`docs/privacy.md` 已补充这一行；
- 无遥测、无第三方 SDK、无广告标识；
- 本地删除入口：`HeartRateRecorder.remove(id)`（设置页可挂）；账号删除不影响本机样本，需单独清理——这一点必须在隐私文档里写明，不能假装一起删了。

## 10. 验证计划

### 已执行（本机）

| 检查 | 命令 | 结果 |
|---|---|---|
| 领域模型与线格式 | `cargo test -p rein-domain` | 110 passed（心率相关 14 个） |
| 壳侧纯函数与记录器 | `cd apps/nsh-shell && node --test tests/*.mjs` | 194 passed（新增 17 个） |
| 壳侧界面与渲染 | `cd apps/nsh-shell && nsh test` | 87 个用例，86 passed / 1 skipped（新增 2 个） |
| 壳侧类型检查 | `nsh check` | 通过 |
| nshm 核心 | `cargo test --manifest-path apps/nsh-shell/ext/rein-ble/Cargo.toml` | 19 passed |
| BLE 传输编译 | `cargo check --features ble`（同上 manifest） | 通过（Windows） |
| 分层检查 | `node scripts/check-layering.mjs` | 通过（未新增 workspace crate） |

### 待真机验证（未验证，不得宣称已完成）

1. **Windows + Polar H10（或任意 0x180D 设备）**：扫描 → 连接 → 10 分钟曲线 → 断开重连 → 结束训练 → 重启应用后回看。
2. **Android 12+ 真机**：权限弹窗 → 授权 → 扫描 → 连接 → 锁屏 5 分钟（样本是否继续）→ 切后台回来 → 结束训练。
3. **Android 打包**：`nsh package --target android` 带上 `android.libraries` 与 `android.permissions`，确认 APK 安装后蓝牙可用。
4. **rustc 1.97**：升级后 `cargo check --features nsh` + `nsh check`，修正 nsh API 差异。
5. **长时稳定性**：90 分钟连续记录，检查内存、电量、文件行数与摘要一致性（`sample_count` = 文件行数）。
6. **断档**：中途摘掉胸带 2 分钟，确认曲线断开、`gap_seconds ≈ 120`、区间时长不增加。

### 验收标准

- 采样率 ≥ 0.8 Hz（90 分钟 ≥ 4 300 条）；
- 曲线与摘要一致：图上尖峰 ≈ `summary.max_bpm`，断档处不连线；
- 训练保存后能在「最近训练」看到摘要；重启应用后曲线仍可回看；
- 无设备时不出现任何非零 BPM。

## 11. 上线与回滚

- **开关**：`nsh.json` 的 `dependencies` 是否包含 `rein-ble`，以及启动时是否注入 `globalThis.__REIN_HR__`。缺失时壳显示「未接入」，其余功能完全不受影响。
- **灰度**：桥接层可只在开发构建注入，先验证权限与稳定性。
- **回滚**：移除依赖即可；已落盘的样本仍在设备上（`Storage` 键与 nshm 目录独立），不会导致启动失败。
- **数据兼容**：`heart_rate` 是可选字段；旧客户端读到未知字段会忽略（serde 默认），旧服务端存 JSON 原样透传。

## 12. 分阶段计划

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 领域模型、线格式、区间/统计口径、测试 | ✅ 本 ADR 附带 |
| P1 | 壳侧记录器、落盘、折线图、训练结果关联、空态 | ✅ 本 ADR 附带 |
| P2 | nshm 核心（解析/统计/CSV）、btleplug 适配器（可编译） | ✅ 本 ADR 附带 |
| P3 | 升级 rustc 1.97；启用 nshm；Android Java 侧 jar 与权限 | ⛔ 未开始（工具链阻塞） |
| P4 | 真机验证（Windows/Android）、长时稳定性 | ⛔ 未开始 |
| P5 | 每组时间戳 + 组级心率；HRV；Health Connect 导入 | ⛔ 未开始 |

## 13. 决策记录

- 2026-12-13：首版。选择 app 自带 Rust nshm + btleplug，样本本地、摘要随训练结果；明确列出 rustc 1.97 阻塞与 Android Java 侧要求。
