# M0-ANDROID-001 · Android APK 构建签名 + 模拟器运行与系统栏安全区

> 本记录只覆盖**模拟器**上观察到的事实，不能代替真机（尤其挖孔、折叠屏、三键导航 ROM）验证。
> 截图证据在 `.tmp-verify/android/`（已被 `.gitignore` 排除，不入库）。

## 1. 基本信息

| 项目 | 内容 |
|---|---|
| 验证编号 | `M0-ANDROID-001` |
| 主题 | `nsh package --target android` 出包 → 新私钥签名 → 模拟器安装运行 → 状态栏 / 手势条 / 键盘让位 |
| 结论 | `通过`（模拟器范围）；挖孔与三键导航仍为 `未验证` |
| 验证人 | EffiBuddy（自动化执行 `adb` 与截屏判读） |
| 日期 | `2026-12-12` |
| 关联里程碑 | `M0` |
| 关联 ADR / Issue | 无（未改动 NSH 内核，修的是壳层布局） |

## 2. 设备与环境

| 项目 | 内容 |
|---|---|
| 设备型号 | ① 模拟器：AVD `rein_api35`，Profile `Pixel 7`（**非真机**）<br>② 真机：Xiaomi `24069RA21C`（HyperOS，`ro.miui.ui.version.name=V816`） |
| 操作系统 / 版本 | ① `Android 15 (API 35)`，`google_apis;x86_64`<br>② `Android 16 (API 36)` |
| CPU / 内存 | ① x86_64 + WHPX 加速；`-no-window -gpu swiftshader_indirect`<br>② 真机 arm64-v8a |
| 屏幕 / 缩放 | ① `1080×2400`，`420 dpi`（2.625 px/pt）<br>② `1220×2712`，`480 dpi`（**3.0 px/pt**）<br>两者均为手势导航（`navigation_mode=2`） |
| 应用版本 | `com.gozaoo.rein.v3`，versionName `0.1.0`(1)；包体 23.6 MB（x86_64）/ 22.4 MB（arm64-v8a） |
| Rust / NSH / 工具链版本 | `nsh 0.8.1`；JDK 25（`keytool` / `apksigner`）；Android SDK build-tools 35.0.0 |
| 数据库 / 存储 | 全新安装（`adb install -r`），本地示例数据 |
| 网络 | 离线；未连接宿主，AI 回复走演示数据 |

## 3. 前置条件

- [x] 构建命令与产物：`node scripts/build-android-apk.mjs --abi x86_64` → `dist/android/Rein.apk`
- [x] 签名材料：`secrets/android/rein-v3-release.jks` + `secrets/android/keystore.properties`（`secrets/` 已在 `.gitignore`）
- [x] 清理旧数据：每次 `am force-stop` + `install -r`，状态从零重建
- [x] 可复现数据：应用内演示数据（日程 / 会话 / 动作库）

## 4. 步骤、预期与实际

| # | 操作步骤 | 预期结果 | 实际结果 | 是否通过 |
|---|---|---|---|---|
| 1 | `nsh component add android` | 安装 Android 运行组件 | 完成，`nsh component list` 可见 android | 是 |
| 2 | `nsh package --target android --id com.gozaoo.rein.v3 --abi x86_64 --keystore …` | 产出已签名 APK，退出码 0 | 产出 `Rein.apk`；有一条告警「app's own library did not build，使用预编译运行时」，属预期（TSX-only 应用，见第 6 节已知限制） | 是 |
| 3 | `aapt2 dump badging` + `apksigner verify --print-certs -v` | 包名 `com.gozaoo.rein.v3`；`minSdk 26`、`targetSdk 35`；签名者指纹为新私钥 | 全部符合；SHA-256 `E1:A9:57:…:9D:42:9D`，`v1/v2/v3` 均验签通过 | 是 |
| 4 | `adb install -r` + `am start -W` | 安装成功、冷启动不崩 | `Success`；冷启动 `TotalTime` 约 861 ms；`logcat` 无 `FATAL EXCEPTION` | 是 |
| 5 | 竖屏首屏：状态栏区域 | 只有系统状态栏；内容不被时钟压住；补间无重复时钟 | 修复前是「两个时钟叠在一起」（壳自绘 44pt 假状态栏 + 系统状态栏）。修复后仅系统状态栏，内容顶边 = 安全区 51.8pt | 是 |
| 6 | 竖屏底部：手势条区域 | 玻璃 Tab 条整体位于手势条之上；没有第二条假横条 | 修复前 Tab 条压进手势区（胶囊底边 2309→2374px 与横条重叠），且壳自绘假 home 条与系统横条并存。修复后胶囊底边 2309px、系统横条 2365–2376px，中间是应用渐变（沉浸） | 是 |
| 7 | AI 页点输入框弹软键盘 | 输入区贴在键盘上沿；最后一条消息仍可见 | 修复前输入框被键盘完全盖住。修复后输入区贴着键盘顶，列表视口随之收缩，`maintainVisibleContentPosition` 保证仍贴底 | 是 |
| 8 | 深色模式 | 状态栏图标变浅；深色底上看不清即失败 | 修复前时钟为深灰压在深色背景上（对照 `03-dark.png`）。给 `nsh.json` 加 `statusBar.foreground=auto` 后再测，图标随外观变白 | 是 |
| 9 | 横屏（左挖孔 136px、状态栏 74px、导航 63px） | 三栏让开状态栏与挖孔；输入区不压手势条 | 修复前 `04-landscape.png` 时钟压在侧栏内容上、输入框与横条重叠。修复后侧栏起于挖孔之右、输入框位于横条之上 | 是 |
| 10 | 旋转 / 切前后台 / 反复开关键盘 | 不崩、不白屏 | `finishDrawing of orientation change: 72ms`；`logcat` 无崩溃，仅有 `FrameTracker` CUJ 超时（模拟器软渲染慢，非应用错误） | 是 |
| 11 | 训练沉浸页（动作库 / 状态板 / 底部浮窗） | 顶栏在状态栏之下；底部浮窗在手势条之上 | 修复前浮层直接压到状态栏（顶栏文字与时钟重叠）。原因是 `position:absolute` 子元素按父节点 border box 定位，父节点的 padding 对它们不生效。改为「外层铺满 + 内层安全区盒子做定位参照」后恢复正常 | 是 |
| 12 | `nsh test` / `node --test tests/*.test.mjs` | 全绿 | `nsh test`：46 项 45 过 1 跳过；`node --test`：136 项全过 | 是 |

### 4.1 真机（Xiaomi 24069RA21C / Android 16 / 1220×2712 @480dpi）

| # | 操作步骤 | 预期结果 | 实际结果 | 是否通过 |
|---|---|---|---|---|
| R1 | `adb install -r Rein.apk`（arm64-v8a） | 安装成功 | 第一次失败：`INSTALL_FAILED_USER_RESTRICTED: Invalid apk`（HyperOS 未开「USB 安装」）。用户开启后重试 `Success`。本地 `file://` 打开 APK 的 intent 在 Android 16 被 FileProvider 拦下，只能走「USB 安装」或手动点装 | 是（需先开开关） |
| R2 | 冷启动 | 不崩、启动可接受 | `Status: ok`，`TotalTime 327 ms`，`logcat` 无 `FATAL EXCEPTION` | 是 |
| R3 | 竖屏首屏：顶部 | 状态栏下紧接工具栏行，无多余空白 | 实测（3.0 px/pt）：状态栏 124px = 41.3pt；日期行文字 66.7–80.7pt（中心 73.7pt = 41.3 + 8 + 24）；内容顶 101.3pt（= 41.3 + 60）。与规则完全一致 | 是 |
| R4 | 竖屏底部 | 玻璃 Tab 条与 AI 输入区不压手势区 | **`safeArea().bottom` 实测为 0**（该机 `dumpsys window displays` 没有任何 `navigationBars` insets 源；Tab 胶囊底边 = 894pt，屏幕底 904pt，仅剩组件自身 10pt 内边距）。视觉不压内容，但底排控件贴到离屏幕边 10pt 内，手势区实际仍存在 | 部分（见第 6 节待办） |
| R5 | 训练页顶栏安全区 | 顶栏在状态栏之下 | 修复 `SessionPage` 安全区盒子后正常（`收起 / 计时 / 结束` 均在状态栏下方） | 是 |
| R6 | 软键盘 / 深色 / 横屏 | 见第 4 节 7–9 项 | **未验证**：验证过程中真机断开（`device 'f924524f' not found`），未取得截图 | 未验证 |
| R7 | 交互性能 | 滑动不掉帧 | `dumpsys gfxinfo`：训练页竖向滚动 p50 = 31ms；日程页竖向滚动 p50 = 54ms；**训练页「状态板 ↔ 编辑页」横向分页滑动 p50 = 724ms、最慢 2845ms**，耗时集中在「记录绘制」（UI 线程仅 3–8ms，`Number Slow bitmap uploads` 70、`Slow issue draw commands` 64） | 否（横向分页卡顿，见第 6 节） |

### 附：安全区实测值（`dumpsys window displays`）

| 方向 / 设备 | statusBars(top) | navigationBars(bottom) | displayCutout | 换算（pt） |
|---|---|---|---|---|
| 模拟器 竖屏 @420dpi | 136 px | 63 px | 无 | 51.8 / 24.0 |
| 模拟器 横屏 @420dpi | 74 px | 63 px | 左 136 px | 28.2 / 24.0 / 51.8 |
| 真机 竖屏 @480dpi | 124 px | **无该 insets 源** | 124 px（并入状态栏带） | 41.3 / **0** / 41.3 |

真机上 `mandatorySystemGestures` 只报顶部 160 px（下拉通知），没有底部信息，所以「底部要留多少」在这台机器上只能靠 `safeArea().bottom`，而它等于 0。

## 5. 日志与证据

| 类型 | 位置 / 内容 |
|---|---|
| 应用日志 | `adb logcat -d \| grep -E "FATAL EXCEPTION\|AndroidRuntime"` 为空；仅 `FrameTracker: force finish cuj … IME_INSETS_SHOW_ANIMATION` |
| 服务端日志 | 不涉及（离线，未连宿主） |
| 数据库证据 | 不涉及（演示数据） |
| 截图 / 录屏 | `.tmp-verify/android/`：`01-launch`、`03-dark`、`04-landscape`（修复前）；`10-final-portrait`、`11-final-landscape`、`16-ai-top`、`25-library-safe`、`41-final-keyboard`、`43-keyboard-autoscroll`（修复后） |
| 崩溃 / 报错 | 无崩溃；唯一构建告警为运行时库使用预编译版本（见第 6 节） |

## 6. 结论与后续

- **结论**：模拟器 `通过`；真机 `部分通过`（顶部安全区、安装、启动、训练页顶栏已验证；底部让位、键盘、深色、横屏因真机断开未验证；横向分页滑动卡顿待修）。
- **阻塞原因**：无（真机中途断开属环境问题，非代码阻塞）。
- **是否触发 ADR**：否。NSH 的 Android 运行时本身已提供 `safeArea()` / `keyboardFrame()` / `platform.os`（`libnsh.so` 内含 `setDecorFitsSystemWindows` / `WindowInsets` 符号），问题全部在壳层布局，未改内核。
- **后续动作**：
  1. **真机底部让位**：HyperOS 报 `safeArea().bottom = 0`（无 `navigationBars` insets 源），底排玻璃条只剩 10pt 内边距贴边。候选方案：在 `homeBarSlot()` 里对 Android 加一个下限（如 12pt，约 24dp 手势区的一半），但**未实施也未验证**，改动前需要真机复测。
  2. **训练页横向分页卡顿**（真机 `gfxinfo`：p50 = 724ms/帧，最慢 2845ms；竖向滚动只有 31–45ms）。已排除「页面内容本身太重」——编辑页竖向滚动仅 45ms。可疑点：外层 `pagingEnabled` 横向 `Scroll` 里套两个满高竖向 `Scroll`，横向滑动时每帧重录两页绘制命令（`Slow bitmap uploads` 与 `Slow issue draw commands` 都高）。待验证的两个候选：
     - 把 `pagingEnabled` 换成 `snapToInterval={width} + decelerationRate="fast"`（保留两页同时可见）；
     - 只挂当前页，另一页用同宽空 `View` 占位（滑动时是空白页，落位后再挂内容）。
     两者都**未量到数据**（真机断开前只改了代码，随即回滚），不要当成已修复。
  3. 真机复测第 4 节 R6（键盘 / 深色 / 横屏）与第 4 节 5–11 项。
  4. `nsh package` 的「自有库未构建」告警需跟踪：要么补 `cargo` + NDK 的 android target 构建链，要么在文档里明确「TSX-only 应用使用预编译运行时」是受支持路径。
  5. 训练沉浸页 `SessionPage` 的横屏左右分栏由用户接手重构（本次只修了它的安全区盒子）。
- **已知限制**：
  - 模拟器部分来自 `swiftshader` 软渲染，帧率与 ANR 阈值不代表真机；真机性能结论只来自 `dumpsys gfxinfo` 的帧统计。
  - 模拟器的挖孔被建模成「整条边带」，真机（Xiaomi 单孔居中）的挖孔只占状态栏一条带，两者观感不同。
  - 未覆盖：三键导航（`navigation_mode=0`）、字重/字体缩放、分屏、折叠屏、输入法候选条高度差异。
  - 未覆盖包体积、启动内存、耗电。

## 7. 复核

| 项目 | 内容 |
|---|---|
| 复核人 | 待定 |
| 复核日期 | — |
| 复核结论 | 待复核 |
| 备注 | 截图与 dumpsys 数据均在 `.tmp-verify/android/`，可按第 4 节逐步复现 |
