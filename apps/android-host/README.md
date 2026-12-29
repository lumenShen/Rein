# Android 原生宿主（骨架）

状态：**骨架、未验证**。当前只有本说明，没有 Gradle 工程、Kotlin 源码或可安装 APK；NSH 的 Android 嵌入方式与精确版本尚未锁定，刻意不生成“看起来可构建”的空工程。所有能力均待真机验证，模拟器结果不能作为发布依据。

## 现在能装到手机上的包从哪来

**不是**这个目录。可安装的 APK 由 NSH 工具链直接产出，入口只有一个脚本：

```bash
node scripts/build-android-apk.mjs --abi arm64-v8a   # 真机
node scripts/build-android-apk.mjs --abi x86_64      # 模拟器
```

- 包名固定 `com.gozaoo.rein.v3`，写在脚本里，不在命令行临时拼；换包名等于换应用身份，升级安装与数据继承全部作废。
- 签名材料在 `secrets/android/`（`rein-v3-release.jks` + `keystore.properties`），`secrets/` 已进 `.gitignore`，**不入库**。新建密钥库与完整构建步骤见 [`docs/android-build.md`](../../docs/android-build.md)；模拟器与真机验收见验证记录 `docs/verification/2026-12-12-android-apk-and-system-bars.md`。
- 产物默认在 `dist/android/Rein.apk`，脚本会打印路径、体积与 SHA-256。
- 构建告警「the app's own library did not build，使用预编译运行时」是 TSX-only 应用的预期路径：`libnsh.so` 用 NSH 自带的官方运行时；要自建原生库需另配 cargo + NDK 的 android target。

## 系统栏与安全区契约（壳层，已实测）

Android 15 起窗口强制 edge-to-edge，系统栏透明，壳必须自己让位。规则集中在 `apps/nsh-shell/src/lib/systemBars.ts`，**不要在页面里另算一遍**：

| 用途 | 用哪个 | 说明 |
|---|---|---|
| 顶部让位（页面区） | `statusBarSlot()` | 手机上 = `safeArea().top`（真实状态栏/挖孔）；桌面/网页 = 壳自绘的 44pt 假状态栏 |
| 是否自绘假状态栏 | `showsMockStatusBar()` | iOS/Android 为 false（系统在画，壳再画就是两个时钟） |
| 底部让位（浮层） | `homeBarSlot()` | 手势条/三键导航安全区；桌面与网页为 0 |
| 是否自绘假 home 条 | `showsMockHomeBar()` | 同上，手机上有真横条就别再画 |
| 全屏沉浸页顶部 | `realTopInset()` | 只算真实系统状态栏，桌面为 0 |
| 横屏左右 | `sideInsets()` | 挖孔/圆角 |
| 键盘 | `keyboardLift()` | `keyboardFrame().height`；edge-to-edge 下 `adjustResize` 不会缩窗口，输入区必须自己按它上移 |

布局上的三条铁律（都是踩过的坑）：

1. **状态栏只让一次**。根节点已经留了状态栏那一条，工具栏 / 内容区的偏移要相对页面区算；再加一次就是状态栏下面空出一整条。
2. **`position: absolute` 的子元素不吃父节点的 padding**，它们按父节点的 border box 定位。全屏浮层（动作库、抽屉、浮窗）必须放在一个「已经让出安全区」的盒子里做定位参照，否则会压到状态栏和手势条上。
3. **键盘是窗口级的**，不是某一页的属性：会话区按 `keyboardLift()` 缩让位，常驻输入区按它上移，`maintainVisibleContentPosition` 保证列表仍贴底。

## 定位

薄原生宿主：只负责系统能力、窗口生命周期和 Rust/NSH 桥接，不复制领域规则，不直接实现业务逻辑。

```text
Android Application
├── MainActivity
│   └── NshView：完整 NSH 应用
├── OverlayService
│   └── WindowManager
│       ├── CollapsedBubble：轻量原生 View
│       └── ExpandedPanel：方案 A 尝试嵌入 NshView
├── Rust client-core bridge
├── PermissionController
└── Notification / Boot / Lifecycle adapters
```

## 职责

### MainActivity + NshView

- 承载完整应用的 Activity，装载 NSH `NshView`，处理返回栈、配置变更和权限结果回调。
- Activity 销毁/重建后从 Rust `client-core` 恢复状态，不假设 TSX 页面仍存活。
- 不把业务规则写进 Activity；路由、主题和页面由 NSH 壳提供。

### OverlayService + WindowManager

- 悬浮球 `CollapsedBubble` 使用轻量原生 View，保证长期驻留的低内存、低耗电和拖动跟手。
- 展开层 `ExpandedPanel` 优先验证在同一 `WindowManager` 容器中嵌入 `NshView`；容器类型、Service Context 和生命周期均未验证。
- 收起状态不获取焦点、不拦截无关触摸；需要输入时再调整焦点窗口标志并验证输入法。
- 处理屏幕旋转、分屏、折叠屏、导航栏、状态栏和安全区。
- 悬浮窗状态来自 Rust 持久化状态；TSX 崩溃后可重建，不依赖页面内存。

### Rust client-core bridge

- 通过 FFI/JNI 连接共享 Rust 核心；所有调用有超时、取消和错误映射，禁止跨边界传播 panic。
- 只做类型转换、线程调度和生命周期桥接，不复制同步、权限或领域算法。
- 桥接失败返回结构化错误，由 UI 显示可重试状态。

### PermissionController

- 引导用户进入系统“显示在其他应用上层”设置，并检查授权结果。
- 无权限时提供应用内替代入口，不循环弹窗骚扰。
- 通知权限、精确闹钟、开机自启、前台服务等按 Android 版本分别申请与降级。
- Android 15 及以后，不把“拥有悬浮窗权限”等同于“可任意从后台启动服务”；后台启动与前台服务必须单独适配并真机验证。

### 通知 / 开机 / 生命周期适配

- 通知只负责唤醒和提示，不承担完整数据同步；推送不等于数据一致性。
- 开机和进程重启后从 Rust 持久化状态恢复，不依赖 Activity 或 Service 常驻。
- 没有可见悬浮窗或活动任务时，不为了“看起来同步”常驻高优先级前台服务。
- WebSocket 重连结合系统网络状态和后台限制；记录悬浮窗运行时长、内存、帧耗时和耗电测试数据。

## 方案 A 与方案 B

### 方案 A（优先验证）：原生悬浮球 + 同容器展开 NshView

- 收起为原生悬浮球；点击后在同一 `WindowManager` 容器中加载 `NshView`。
- 必须真机验证：Service Context、`NshView` 生命周期、输入法、焦点、旋转、分屏、内存占用与进程回收。
- 任一阻断项失败时，不判定 NSH 整体失败，自动采用方案 B。

### 方案 B（稳定兜底）：原生悬浮球 + 原生轻量面板

- 收起为原生悬浮球；快捷操作使用原生轻量面板，复杂页面进入 `MainActivity`。
- 面板只做少量系统级操作和状态展示，不复制领域规则；复杂交互回到完整应用。
- 作为方案 A 验证失败后的明确回退路径，需单独验证可访问性和状态一致性。

## 悬浮窗交互规范

1. 单击：展开快捷面板；双击不绑定高频危险操作。
2. 拖动：跟手移动，松手后边缘吸附；动画建议 180～240ms，可被新手势打断。
3. 拖动到关闭区：显示明确反馈，松手才关闭。
4. 展开面板：支持返回收起、点击外部按场景收起，系统返回键优先处理面板。
5. 番茄钟：悬浮球只显示阶段与粗略剩余时间，详细秒数在展开层；本地计算，不依赖网络 tick。
6. AI：支持语音/文本入口时，必须明确显示当前设备、运行状态和审批请求。
7. 无障碍：触摸目标、内容描述、对比度和减少动画设置必须可用。
8. 进程恢复：悬浮窗状态来自 Rust 持久化状态，TSX 崩溃后可重建。

## 真机验证清单

- [ ] 记录设备型号、Android 版本、ROM、NSH 版本和构建哈希；模拟器结果单独标注。
- [ ] MainActivity 冷启动、热启动、旋转、分屏、折叠屏和低内存回收。
- [ ] 悬浮窗权限授权/拒绝/撤销流程；无权限时的应用内替代入口。
- [ ] 方案 A：Service Context 中 `NshView` 初始化、首帧、输入法、焦点、旋转和内存。
- [ ] 方案 B：原生面板的快捷操作、状态一致性和进入 MainActivity 的转场。
- [ ] 悬浮球拖动跟手、边缘吸附、关闭区反馈和展开/收起动画可中断。
- [ ] 系统返回键优先级、点击外部收起、锁屏/解锁后的窗口状态。
- [ ] 通知、开机自启、前台服务、Android 15 后台启动限制与电量表现。
- [ ] 进程被杀后从 Rust 状态重建；TSX 崩溃不影响悬浮球与主 Activity。
- [ ] 多语言、字体缩放、暗色模式、无障碍服务与减少动画。
- [ ] 悬浮窗运行时长、内存、帧耗时和耗电测量记录，不用主观流畅代替测量。

## 禁止事项

- 不复制领域规则、同步逻辑或权限判定到 Kotlin。
- 不让 Android 原生类型进入共享协议。
- 不以模拟器通过代替真机验证。
- 不在没有可见任务时挂常驻高优先级前台服务。
- 不把“有悬浮窗权限”当作可任意后台启动服务的依据。
- 不提交未经真机验证的悬浮窗能力声明。
