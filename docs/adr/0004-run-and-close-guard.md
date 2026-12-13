# ADR 0004：跑步系统与关闭守卫

- 状态：已接受（2026-12-13）
- 相关：`docs/design/run.md`、`docs/design/heart-rate.md`、ADR 0003

## 背景

v2（`C:\Users\Administrator\Documents\Rein`）的跑步是 Tauri 2 + Vue 3 +
Kotlin 前台服务：Android 上 `RunTrackingService` 是运行时真源，Rust
`tracking/model.rs::spec` 是校验镜像，TS `runGate.ts` 是第三份镜像；桌面只有
纯计时。v3 是 NSH（TSX）+ Rust 工作区，没有定位/后台 API，需要把跑步迁过来，
并保证：后台定位、数据结构与运动分析/统计、与课程状态页同一设计语言、地图
性能、心率接入。

## 约束（已核实）

1. **NSH 0.8.1 在 Android/Windows 没有定位**：`nsh-extra/location` 只有
   Apple/web，且无后台。定位必须由应用自带 nshm 实现（Android `LocationManager`
   JNI，Windows WinRT `Geolocator`）。
2. **NSH 没有后台执行**：Android 要锁屏继续记录，必须自带 Kotlin 前台服务；
   `android.application` 可注入 `<service>`，`android.libraries` 可带 jar；
   `startForeground` 的通知只能由 Kotlin 建。
3. **rustc 1.97**：`nsh-core 0.8.1` 要求 1.97；本机 `stable` 已升级到 **1.100.1**，
   `nsh add` / `nsh run` / `nsh check` 直接用 stable 即可。
4. **成本**：用户只有 2C2G 阿里云 + 0.8 元/GB 流量，没有运维/团队，盈利模式未定。
   **不自建瓦片、不做瓦片代理、不做实时 GPS 直播**。
5. **轨迹要跨设备可看**：摘要随日程同步；轨迹压缩分块上传，另一台设备按需拉。
6. **关闭守卫**：Windows 关闭/退出时，若有进行中的任务，列出并允许
   「停止并保存 / 查看情况」；远端任务的锁只在本机是执行者或代管者时生效。

## 决策

### 1. 一个引擎，原生真源

- 新增 `crates/run-engine`（纯 Rust）：从 v2 `model.rs::spec` 整段移植，保留
  V1–V21 向量；分段/爬升从 `geo.ts` 移植。**不再保留 TS/Kotlin 引擎**。
- 轨迹只用**入账点**（通过精度/跳变/断档闸门）；时间基准是运动毫秒，墙钟只在
  `started_at_ms/ended_at_ms`。
- 完成结算统一走 `run_engine::summarize`，服务端/导入/壳看到的是同一份摘要。

### 2. 数据模型

- `WorkoutDetail.run: Option<RunSummary>`（字段见 `crates/domain/src/run.rs`）。
- 摘要只有聚合值 + 分段 + `track` 引用；**轨迹点不进日程**。
- 轨迹在 nshm 的 `runs/<id>.jsonl` + `<id>.meta.json`；完成后压缩分块上传。
- 口径版本 `RunAlgorithm::ReinRunV1`；改闸门/分段必须升版本。

### 3. 后台定位

- Android：Kotlin `RunService` 负责前台服务/通知/WakeLock；Rust nshm 用
  `nsh::proxy::implement` 实现 `LocationListener` 并持有 `LocationManager`，
  引擎在 Rust。Kotlin 用 `START_STICKY`，重启后读 `meta` 重新挂到同一场。
  **不使用 `Java_*` 导出符号**。
- Windows：Rust `Geolocator`；关闭窗口默认退出，托盘 + 隐藏窗口可常驻。若
  WinRT 定位在打包应用不可用，退回「计时 + 手动距离」（与 v2 桌面一致）。
- 权限：`ACCESS_FINE/COARSE/BACKGROUND_LOCATION`、`FOREGROUND_SERVICE(_LOCATION)`、
  `POST_NOTIFICATIONS`、`WAKE_LOCK`；按「前台 → 后台 → 通知」分步申请。

### 4. 地图

- 渲染：**MapLibre GL JS 跑在 NSH WebView 里**，样式来自 **OpenFreeMap**
  （免费、无 key、允许商用、无 SLA），瓦片流量不走用户服务器。
- 兜底：Canvas「网格 + 轨迹 + 比例尺」；底图失败只降级显示，不影响记录。
- 历史详情不联网，用静态轨迹缩略图。
- 不自建栅格、不代理瓦片、不做 MBTiles 离线（P5 后可评估）。

### 5. 统计与分析

- 跑步与力量训练**先按 kind 分流**：跑步不进入力量场次/正式组/容量。
- `FitnessStats`/`FitnessHome` 增加跑步次数、距离、时长、平均/最快配速、爬升。
- `training-score::aerobic` 已支持 `WorkoutType::Run`；用
  `WorkoutRecord::from_run` 映射配速→强度，接入建议/负荷。
- 服务端 `score_view` 对「只有 `run`、没有组」的条目返回 `null`，不伪造 0 分。

### 6. 关闭守卫

- 注册表：组件 push 一个 `CloseLock { id, title(), content(), blocking, scope,
  stopAndSave(), open() }`；`content()` 就是 slot。
- 拦截：`current_window().set({closeOnPress:false})` + `on("closePress")`；
  `Application.on("quitRequest")`；`setQuitRequestOptions({system:true})`；
  `setQuitMode("explicit")` + 托盘。**保存必须在 `quitRequest` 阶段完成**，
  不能在 `quit` 里 await（最多 200ms）。
- 远端所有权：`owner_device + lease_epoch + lease_until`；viewer 不拦，
  owner 拦截；owner 租约过期且本机正打开该会话时，本机作为 custodian 拦截。
- 「关闭程序」= 依次 `stopAndSave` 全部锁，成功才退出；失败留在弹窗并给出
  「强制关闭」（危险色、二次确认）。远端网络不可用时明说，不假装已停止。

## 后果

- 跑步摘要与心率摘要原子写入同一条日程；轨迹跨设备需要上传。
- 服务器增量：每场 60–120 KB 轨迹 + KB 级 presence/租约；无瓦片流量。
- MapLibre/WebView 增加客户端内存（Windows 约 390MB）与 1–2 周工期；Canvas
  兜底保证地图失败不影响跑步。
- 关闭守卫让 Windows 关闭从「直接退出」变成「可拦截的协议」，需要所有长任务
  注册停止/保存函数。

## 阶段

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | ADR + 字段冻结 | 完成 |
| P1 | `run-engine` + 领域 `run` + 统计/分析映射 + 服务端 score | 完成 |
| P2a | RunPage（回放源）+ Canvas 兜底 + 心率 + 入口 | 完成 |
| P2b | MapLibre/OpenFreeMap WebView 地图 | 已实现，真机未验证 |
| P3 | 轨迹上传 + presence/租约 + 关闭守卫 | 轨迹 PUT/GET 与详情页已实现；远端租约待做；关闭守卫本地部分已实现 |
| P4 | Windows 定位/托盘 | Windows `Geolocator` 已接（真机 fix 验证）；托盘待做 |
| P5 | Android FGS + nshm + 真机长测 | 模拟器 `geo fix` 已出点（0.14 km/15 s）；前台服务/锁屏长测待做 |
| P6 | 跑步统计视图 + 打磨 | 待做 |

## 风险

1. nshm 需要 rustc 1.97：stable 已升到 1.100.1，`ext/rein-run` 与 `ext/rein-ble` 都已在 stable 下编译/测试；CI 需同步这个最低版本。
2. Android FGS/JNI 整链未真机验证；`proxy::implement` 在 OEM ROM 的行为未知。
3. OpenFreeMap 无 SLA；已做样式可切换 + Canvas 降级。
4. WebView 内 MapLibre 的本地资源/离线方案未验证（P2b）。
5. 轨迹上传与隐私：坐标离开设备，需在设置与隐私文档中明说。
