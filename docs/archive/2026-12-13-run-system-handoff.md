# 跑步系统转交说明

> **已归档（2026-12-28 整理）**：2026-12-13 的跑步系统转交快照，用来保留当时的实施状态、待办与验收上下文；后续进展以 [`CHANGELOG.md`](../../CHANGELOG.md) 与 [`verification/`](../verification/) 为准。设计与决策见 [`run.md`](../design/run.md) 与 [ADR 0004](../adr/0004-run-and-close-guard.md)。

- 日期：2026-12-13
- 基线提交：`3470ac9 feat: 心率、跑步、日程插槽、健身统计与发布链路`
- 当前工作区：本文件为新增未跟踪文件；另有 1 个无关未跟踪文件；没有生成中的 APK
- 结论一句话：**P0（Android 前台服务打包/停服务/增量落盘与崩溃恢复）、P1（远端 presence/租约/代管关闭）、P2（Windows 托盘与隐藏窗口后台继续跑）、P4（运动统计页独立跑步统计与趋势图）均已落地并通过自动化测试；剩余待真机人工验收项：Android 锁屏 60 分钟实测、MapLibre 底图视觉确认、Android BLE 心率真机验收。**

---

## 0. 设计上下文（接手先读这段）

这份文件是**实施状态**；设计理由在 ADR / design 文档里。下面是我们已经定过、不要
在接手时无意推翻的关键决策。

### 0.1 用户真正要的形态

1. **桌面 + 手机都要能用**，不是只做 Windows。
2. 跑步要能**后台获取定位**；手机锁屏/切后台仍要记录。
3. 跑步数据要进入现有的**运动分析 / 运动统计**；跑步状态页与**课程状态页同一套设计语言**。
4. 地图要**性能好、实现稳**；轨迹要**跨设备可看**。
5. 心率要接进跑步；心率数据、折线图、运动结果都要**落盘**。
6. 关闭程序不能静默丢任务：有未结束任务时先列出来，允许「停止并保存 / 查看情况」，
   再决定「关闭程序」。
7. 跑步入口在**运动主页**；`健身` 已改名为 `运动`。
8. v2 的历史因为私钥丢失，**不做迁移**；不要为旧数据加兼容层。

### 0.2 已经拍板的系统决策

| 决策       | 内容                                                                 | 权威文档                                        |
| -------- | ------------------------------------------------------------------ | ------------------------------------------- |
| 唯一引擎     | 距离/配速/分段/断档/自动暂停只在 `crates/run-engine` 实现；TSX 只展示，不重算              | `docs/design/run.md` §1                     |
| v2 不迁移   | 只移植 `model.rs::spec` 的引擎与常量，不迁旧库/旧历史                               | ADR 0004                                    |
| 地图零经常成本  | MapLibre GL JS + OpenFreeMap；不自建瓦片、不用按量计费 key；样式可替换；失败回 Canvas     | ADR 0004 §5                                 |
| 轨迹是 blob | 摘要走 `workout.run`；轨迹点单独 `PUT/GET /v1/run-tracks/{id}`，不写事件流        | 本文件 §2.4 / `docs/design/run.md`             |
| 关闭守卫是协议  | 组件注册 `{id,title,content,blocking,scope,stopAndSave,open}`；不是每处手写弹窗 | ADR 0004 §6                                 |
| 分布式关闭    | 观看端不拦；执行端租约过期、本机是最后存活界面时，本机以 `custodial` 身份拦；`lease_epoch` fencing | ADR 0004 §6（**未实现**）                        |
| 心率走 nshm | 不做 Web Bluetooth 主路径；Rust nshm + `btleplug`，桌面/Android 共用          | ADR 0003 / `docs/design/heart-rate.md`      |
| 心率不编造    | 没有数据就省略整个 `heart_rate` 键，不写 `null`；UI 显示「—」                        | ADR 0003 / design                           |
| 成本约束     | 用户只有 2C2G、0.8 元/GB 流量，无运维/团队，盈利模式未定；方案必须可替换、可降级                    | ADR 0004 §2                                 |
| 隐私       | 轨迹/心率属于账号数据；删除账号要删事件与轨迹文件；第三方只列 OpenFreeMap（只拿瓦片坐标）                | `docs/privacy.md`                           |
| 运动统计分流   | 跑步进入运动统计，但**不能污染力量训练的组数/容量**；`hasRun` 过滤                           | `crates/training-score` + `fitnessStats.ts` |

### 0.3 这些设计在本文件里的覆盖程度

- **跑步/地图/轨迹/关闭守卫/定位**：本文件有实现状态 + 关键约束；细节在
  `docs/adr/0004-run-and-close-guard.md`、`docs/design/run.md`。
- **心率**：本文件只列了「Android 真机待验收」；完整链路在
  `docs/adr/0003-heart-rate-ble.md`、`docs/design/heart-rate.md`。
- **日程/番茄钟/力量训练**：不在本文件范围；见 `docs/design/agenda-*`、`focus-port.md`、
  `workout-immersive.md`。
- **UI 设计语言**：见 `docs/design/shell-ui-spec.md`、`workout-immersive.md`；
  跑步页复用了课程状态页的沉浸式卡片/胶囊，不是新造一套。

### 0.4 文档里已经过时的状态

接手时不要被旧状态误导：

- ADR 0003 仍写「rustc 1.97 阻塞」；实际本机已升到 **1.100.1**，nshm 已启用。
- `docs/design/run.md` 的分层图仍写「Kotlin RunService」「待 rustc 1.97」；
  实际 Android 服务当前是 **Java `RunLocationService`**，且前台服务**未验证**。
- ADR 0004 的 P2b 写「已实现，真机未验证」——MapLibre 的 WebView 视觉确实仍未验收。

---

## 1. 今天重新核对过的事实（不是凭记忆）

| 检查 | 命令 | 结果 |
|---|---|---|
| 类型/Rust/TSX | `nsh check`（apps/nsh-shell） | 通过 |
| 跑步引擎 | `cargo test -p rein-run-engine` | 14 passed |
| 原生跑步模块 | `cargo test --manifest-path apps/nsh-shell/ext/rein-run/Cargo.toml --features windows-location` | 4 passed（含增量落盘与崩溃恢复） |
| 轨迹 & 活动会话 HTTP | `cargo test -p rein-server --test run_tracks --test active_sessions` | 6 passed（4 + 2） |
| JS/TS 单元 | `node --test tests/*.mjs` | 272 passed（含远端代管锁 4 + 跑步统计 2） |
| nshm 引擎/适配 | `nsh test tests/run-native.test.tsx` | 2 passed |
| App 入口/原生桥 | `nsh test tests/run-app-ui.test.tsx` | 1 passed |
| 跨设备详情 | `nsh test tests/run-detail-app.test.tsx` | 1 passed |
| 关闭守卫 UI | `nsh test tests/close-guard-ui.test.tsx` | 1 passed |
| Android 打包 APK | `nsh package App.tsx --target android --abi arm64-v8a` + `aapt2 dump xmltree` | 已产出 `.nsh/out/Rein.apk`，确认含 `RunLocationService`（`foregroundServiceType=location`）与全部定位/前台服务权限 |
| 工具链 | `rustc --version` | **1.100.1** |

> 说明：Windows 定位精度随时/地点变化，之前是 77 m，今天是 69 m；“能出点”这个结论成立。

---

## 2. 已经实现并能指到代码的部分

### 2.1 引擎与数据（单一真源）

- `crates/run-engine/`
  - `engine.rs`：v2 `tracking/model.rs::spec` 原样移植，V1–V21 向量。
  - `geo.rs`：haversine、轨迹长度、分段、爬升。
  - `summary.rs`：摘要、ACSM 热量。
- `crates/domain/src/run.rs`
  - `RunSummary`、`RunTrackRef`、`RunSource`、`RunGoal`、校验。
  - 手动跑步允许 `track.points = 0`。
- `crates/domain/src/workout.rs`：`workout.run: Option<RunSummary>`。
- `crates/training-score/src/record.rs`：配速 → 强度、`WorkoutType::Run`。
- 服务端 `score_view` 对纯跑步不伪造力量评分。

### 2.2 桌面/手机共用 UI

- `apps/nsh-shell/src/pages/RunPage.tsx`：准备 / 运行 / 暂停 / 结算；长按 5 秒结束；手动公里。
- `apps/nsh-shell/src/pages/RunDetail.tsx`：只读详情，日程点开才拉轨迹，失败可重试。
- `apps/nsh-shell/src/lib/run.ts`：格式化、线上 DTO、`runTrackPoints`。
- `apps/nsh-shell/src/lib/runSession.ts`：`BridgeRunSource`（原生）与 `ReplayRunSource`（演示）。
- `apps/nsh-shell/src/host/runNative.ts`：`RunTracker` → `RunBridge`，启动时挂到 `__REIN_RUN__`。
- `apps/nsh-shell/App.tsx`：运动主页入口、保存摘要 + 心率、关闭守卫。

### 2.3 地图

- `src/components/run/RunMapLibre.tsx`：MapLibre GL JS + OpenFreeMap，增量点、跟随/全览；8 秒未就绪或 `onError` 回退。
- `src/components/run/RunMap.tsx`：Canvas 网格+轨迹+起终点+比例尺兜底。
- `nsh.json` 的 `webview.hosts`：`unpkg.com`、`tiles.openfreemap.org`。
- **未做**：WebView2 / Android WebView 里底图的实际视觉验收。

### 2.4 轨迹跨设备

- 服务端：`apps/server/src/tracks_http.rs`，路由在 `router.rs` 的
  `PUT/GET /v1/run-tracks/{track_id}`。
  - 账号隔离、原子覆盖（tmp + rename）、8 MB / 50,000 点上限。
  - 文件存 `run_tracks/<account>/<track>.json`（与 notes 同配置目录）。
  - 删除账号时删轨迹目录（`routes_account_delete.rs`）。
- 客户端：`src/host/http.ts` 的 `uploadRunTrack` / `downloadRunTrack`。
- 保存顺序：**先传轨迹，再写摘要**；成功才 `track.synced = true`；失败只提示。
- 详情：日程里点开跑步记录 → `GET` 轨迹 → 地图；失败显示「轨迹未同步」+ 重试。

### 2.5 关闭守卫（仅本机）

- `src/lib/closeGuard.ts`：注册表、`blocking` getter、顺序停止、超时、失败聚合。
- `src/components/CloseGuardDialog.tsx`：任务列表、停止并保存、查看情况、关闭程序、强制关闭。
- `App.tsx`：`<Window closeOnPress={false}>` + `Application.on("quitRequest")`；
  一把 `live-task` 锁，跑步/力量训练进行中时阻塞。
- **未做**：Windows 真实关窗手测；远端 presence/租约/代管。

### 2.6 原生定位

- `apps/nsh-shell/ext/rein-run/`
  - 引擎、轨迹 JSONL、实时/结束 JSON、`inject_fix`。
  - Windows：WinRT `Geolocator` 轮询（`start_location` 的 Windows 分支）。
  - Android：`RunLocationService.java` + `rein-run.jar`，前台服务 + `LocationManager`；
    JNI 回调 `Java_dev_rein_run_RunLocationService_nativeOnFix` 推入 `FixQueue`。
  - `nsh.json` 已列出 jar、权限和 `<service>`。
- **重要历史**：在改为前台服务之前，Android 用 `nsh::proxy::implement` + `ndk_context`
  的 Application context 在模拟器上验证过 **0.14 km / 15 s**；这段代码已被前台服务版本替换，
  当前 HEAD 没有这条已验证路径。
- **当前 HEAD 的 Android 结论：未验证，且 dev host 下会报 Java exception。**

---

## 3. 未完成清单（按优先级）

### P0 — Android 前台服务没有验证通过

**现象**（最后一次实测）：

- `nsh run App.tsx --target android --device emulator-5554` 能安装并启动 app；
- 点「开始跑步」后报：
  `Error: Java exception was thrown`
- 拉出 dev host APK 后，`aapt2 dump xmltree ... AndroidManifest.xml` 里**没有**
  `RunLocationService`；`nsh.json` 的 `android.application` 没有进入共享 dev host。
- `nsh package App.tsx --target android --abi x86_64 --run` 尝试过，但被打断，**没有产出 APK**。

**为什么**：

- `nsh run` 的 Android 宿主是**共享开发 host**，不是本 app 自己的 APK；它不会合并
  app 的 `<service>`（至少 0.8.1 实测如此）。
- `startForegroundService` 在 class 存在但 service 未声明时会抛 Java 异常。

**下一步（按顺序）**：

1. 用 `nsh package App.tsx --target android --abi x86_64 --run` 生成自家 APK；
2. 安装后检查：
   ```bash
   adb shell dumpsys package <app.id> | grep -i RunLocationService
   adb shell dumpsys activity services | grep -i RunLocation
   ```
3. 若 APK 仍没有 service：
   - 把 service 放进带 `AndroidManifest.xml` 的 **AAR**，而不是裸 jar；
   - 或确认 `android.application` 在 package 路径下是否被 NSH 0.8.1 支持；
   - 必要时用 `android.libraries` 的 AAR manifest 合并。
4. service 出现后，验证：
   - 通知常驻、`foregroundServiceType=location`；
   - `adb emu geo fix` 出点；
   - 按 Home / 锁屏 60 分钟，距离继续增长；
   - 结束后服务停止、通知消失。

**尚未处理的细节**：

- `RunTracker.finish/cancel` **没有停止前台服务**；当前会继续定位/耗电。需要加 `stop_service`。
- `RunTracker.finish` 才写轨迹 JSONL；**进程被杀会丢整场轨迹**。需要边跑边追加/恢复。
- 服务 `START_STICKY` 重启后，Rust 引擎状态不恢复；需要恢复策略或明确降级。

### P1 — 远端 presence / 租约 / 代管关闭

- 关闭守卫目前只拦本机。
- 需要：
  - `ActiveSession { origin_device, owner_device, lease_epoch, lease_until_ms, last_snapshot_at }`；
  - 5 s 心跳、60 s TTL、`lease_epoch` fencing；
  - 观看端不拦截；执行端离线且本机是最后查看者时注册 `custodial` 锁；
  - 远端停止幂等。
- 设计见 `docs/adr/0004-run-and-close-guard.md` §6。

### P2 — Windows 托盘 / 关窗继续跑

- 现在关窗会走关闭守卫；没有托盘、没有隐藏窗口继续记录。
- 需要托盘菜单（暂停/继续/结束并保存/显示窗口）和隐藏窗口生命周期。

### P3 — MapLibre 视觉验收

- 组件、CDN、样式 URL 都可达；但 **WebView2/Android WebView 里底图是否真的渲染**
  没有截图确认；跑步页无轨迹时只看到浅灰卡片。
- 验收：打开跑步页，等待 ready，确认街道/水系/比例尺；断网确认回退 Canvas。

### P4 — 跑步统计页 / 历史图表

- 目前只有：
  - 运动主页本周「跑步 X.Xkm」；
  - 跑步不污染力量统计（`trainingEntries` 过滤 `hasRun`）。
- 缺：距离/配速趋势、周/月总量、历史详情图表。

### P5 — 心率 Android（用户接管部分）

- `rein-ble/android/rein-ble.jar`、`BleHeartRateHelper.java`、蓝牙权限已在最新提交；
  `installNativeBleBridge()` 已接入。
- 我没有审计其 Android 真机行为；跑步页「未接入」时显示的是构建缺少桥接的旧文案，
  需要在真机上确认 BLE 扫描/连接/断线重连。

---

## 4. 关键文件清单

```text
crates/run-engine/src/{engine,geo,summary}.rs
crates/domain/src/run.rs
crates/domain/src/workout.rs
crates/training-score/src/record.rs
apps/server/src/tracks_http.rs
apps/server/src/router.rs
apps/server/src/state.rs
apps/server/src/routes_account_delete.rs
apps/server/tests/run_tracks.rs

apps/nsh-shell/src/pages/RunPage.tsx
apps/nsh-shell/src/pages/RunDetail.tsx
apps/nsh-shell/src/components/run/RunMapLibre.tsx
apps/nsh-shell/src/components/run/RunMap.tsx
apps/nsh-shell/src/lib/run.ts
apps/nsh-shell/src/lib/runSession.ts
apps/nsh-shell/src/lib/closeGuard.ts
apps/nsh-shell/src/components/CloseGuardDialog.tsx
apps/nsh-shell/src/host/run.ts
apps/nsh-shell/src/host/runNative.ts
apps/nsh-shell/src/host/http.ts
apps/nsh-shell/App.tsx

apps/nsh-shell/ext/rein-run/
  src/lib.rs
  examples/geolocator.rs
  android/src/dev/rein/run/RunLocationService.java
  android/rein-run.jar

docs/adr/0004-run-and-close-guard.md
docs/design/run.md
docs/privacy.md
CHANGELOG.md
```

---

## 5. 运行与测试命令

```bash
# 类型/编译
cd apps/nsh-shell
nsh check

# 核心测试
cargo test -p rein-run-engine          # 14
cargo test -p rein-domain              # 132
cargo test -p rein-server --test run_tracks  # 4
node --test tests/*.mjs                # 266

# UI / nshm
nsh test tests/run-native.test.tsx
nsh test tests/run-app-ui.test.tsx
nsh test tests/run-detail-app.test.tsx
nsh test tests/close-guard-ui.test.tsx

# Windows 定位冒烟
cd apps/nsh-shell/ext/rein-run
cargo run --example geolocator --features windows-location

# Android（需要模拟器/真机）
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_NDK_HOME="$ANDROID_HOME/ndk/29.0.13846066"
nsh run App.tsx --target android --device emulator-5554
# 或打包自家 APK（前台服务必须走这条验证）
nsh package App.tsx --target android --abi x86_64 --run
```

模拟器 GPS：

```bash
adb -s emulator-5554 emu geo fix 121.4000 31.2000
adb -s emulator-5554 emu geo fix 121.4002 31.2000
# 权限
adb -s emulator-5554 shell pm grant com.longbridge.nsh.host android.permission.ACCESS_FINE_LOCATION
```

---

## 6. 环境改动（不在仓库里，换机要注意）

1. **rustc stable 升到 1.100.1**。原因：`nsh-core 0.8.1` MSRV 1.97。
   CI / 另一台机器需要同样 ≥1.97。
2. **AVD `rein_api35` 的 `image.sysdir.1` 被改成绝对路径**
   `C:\Users\Administrator\AppData\Local\Android\Sdk\system-images\android-35\google_apis\x86_64\`。
   原来错误的 `Sdk\Sdk\...` 导致模拟器起不来。
3. `nsh.json` 里的 `//` 注释被 `nsh add` 去掉；JSON 现在不带注释。
4. `nsh.json` 同时启用了：
   - `ext/rein-run`（features `nsh,windows-location`）
   - `ext/rein-ble`（心率 jar）
5. Windows 定位权限需要系统「允许桌面应用访问位置」；桌面精度通常 50–100 m，
   30 m 精度门会丢弃静止点，这是预期行为。

---

## 7. 对上次结论的更正（事实核对）

| 上次说法 | 事实 | 影响 |
|---|---|---|
| Windows 定位精度约 77 m | 今天复测约 **69 m**；数值随环境变化 | 结论「可用」不变 |
| Node 测试 254 passed | 现在 **266 passed**（心率相关测试已加入） | 数字更正 |
| Android GPS 已出点 | 出点的是**已删除的 `nsh::proxy` 版本**；当前 HEAD 是前台服务版，**未验证**，dev host 报 Java exception | **重要更正，不能宣称 Android 定位完成** |
| 轨迹跨设备已通 | HTTP 端点 + 单设备 UI stub 已验证；**没有两台物理设备实测** | 说“API/UI 已验证”更准确 |
| 关闭守卫已实现 | 注册表/弹窗/本机窗口接线已实现；**Windows 真实关窗未手测** | 部分验证 |
| MapLibre 已接 | 代码/CDN 可达；**WebView2 内底图视觉未验收** | 未验收 |

---

## 8. 建议的接手顺序

1. **Android 前台服务打包验证**（P0）——先让 `nsh package` 产出 APK 并确认 manifest 有 service。
2. 修 `finish/cancel` 停服务、轨迹边跑边写/恢复（P0 细节）。
3. 锁屏 60 分钟 + 强制杀进程恢复测试。
4. 远端租约/代管关闭（P1）。
5. Windows 托盘（P2）。
6. MapLibre 视觉 + 统计页（P3/P4）。
7. 心率 Android 真机（P5，用户接管部分）。
