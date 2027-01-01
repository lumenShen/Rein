# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号遵循语义化版本。

## [0.25.0] - 2027-01-01

### 新增（AI 控制中心：模型配置、思考过程与记忆嵌入）

- **模型配置三段式**（新增 `src/lib/modelConfig.ts`、`modelPresets.ts`、`processSettings.ts`、`embeddingStatus.ts`，`src/host/local/ai/{providerRegistry,providerModelList,methods/embedding}.ts`，`src/components/model-config/*`、`model-selector/*`、`chat/ModelEditSheet.tsx`、`ModelBrandIcon.tsx`，`pages/AiSettingsPage/{modelSelection,memoryEmbedding}.tsx`）：服务商列表 / 新增来源 / 选用模型分三段；支持供应商预设选择、模型级启用与推理档位、上下文窗口 / 最大输出 / 温度、自定义请求头停用；新增 `/v1/providers/reveal` 查看密钥与 `/v1/ai/process-settings` 聊天过程设置（思考摘要策略、摘要模型、摘要行常驻）。
- **记忆嵌入与两阶段召回**（`apps/server/src/{router,routes_providers,memory_store,state}.rs`、`crates/model-openai/src/*`、`src/lib/memorySelect.ts`、`host/local/ai/methods/drive.ts`）：记忆设置增加本地 ONNX / 在线服务商嵌入模型切换、下载进度、连通性测试与重建索引；对话前由嵌入相似度选择性预注入，对话中仍可调用 `search_memory`；`model-openai` 支持模型级 `temperature` 与持久化模型设置；`server_store == "memory"` 时使用纯内存 `MemoryStore`，不落盘污染工作目录。
- **测试**：新增 `ai-model-settings.test.tsx`、`ai-page-shell.test.tsx`、`model-config.test.mjs`。

### 变更（菜单 / 弹窗 / 抽屉统一为 iOS 27 × macOS 27 原语）

- **唯一入口**（`src/ui/ios27/{MenuRow,SheetChrome,modalDismiss}.tsx`、`src/lib/menuAnchor.ts`、`src/components/{AlertDialog,Drawer,FloatingSheet,Panels}.tsx`、`components/chat/{AttachmentSheet,MessageActions}.tsx`、`pages/SessionPage.tsx`、`pages/session/*`、`pages/agenda/ItemSheet/*`、`pages/timetable/TimetableSheets/*`）：全仓菜单、动作表、气泡、Sheet、确认弹窗分别收口到 `IosMenu` / `IosActionSheet` / `IosPopover` / `IosSheet` / `IosAlert`；触发式浮层统一 `position: fixed` 并按触发键矩形 + 6pt 间距定位，不再挤占文档流；`AlertDialog` 改为根级 `<Overlay>` 宿主，压在所有 Sheet 之上；删除未被引用的 `SettingsOverlay.tsx` 与 `DrawerGrabber` / `sheetGrabberStyle`，移除 `nsh/base` 的 `Sheet` / `AlertDialog` / `Menu` 依赖。清单见新增 `docs/design/menu-surfaces.md` 与 `docs/design/modal-drawer-inventory.md`。
- **测试**：新增 `menu-anchor.test.mjs`、`menu-surfaces-ui.test.tsx`、`modal-drawer-consistency.test.mjs`、`modal-sheets-ui.test.tsx`。

### 新增（整页橡皮筋滚动系统与虚拟化列表）

- **统一运行时**（新增 `src/lib/rubberBandTypes.ts`、`src/lib/rubberBandController.ts`、`src/components/RubberBandList.tsx`，重构 `RubberBandScrollView.tsx` / `ElasticScrollView.tsx`）：同一套控制器服务普通 `Scroll`、虚拟化 `List` 与跨层首页，支持任意位置起拖、`scrollTo` 驱动界内滚动、松手惯性、撞边交给 `SPRING.elastic` 超伸回弹、滚轮/触控板越界、跨层下拉/上拉阈值提交；Android 宿主关闭原生滚动输入改由 JS 全权驱动；各主要页面（AI / 日程 / 课表 / 运动 / 课程 / 动作库）统一接入。为守住模块化行数门禁，类型与常量拆到 `rubberBandTypes.ts`。
- **测试**：新增 `cross-layer-scroll-ui.test.tsx`、`elastic-pull-fixture.tsx`、`rubber-band-list-ui.test.tsx`、`rubber-band-list-fixture.tsx`。

### 新增（训练计时反馈与专注偏好）

- **计时反馈**（新增 `src/lib/sessionCue.ts`、`sessionMood.ts`、`pages/session/SessionCueOverlay.tsx`、`StageTimerChip.tsx`，改动 `SessionPage.tsx`、`sessionMachine.ts`、`App.tsx`）：悬浮计时条按状态切换情绪底色并保持 4.5:1 对比度；按节拍逐次闪烁；`rest → prepare` 时全屏提示「休息结束 / 下一组」约 1.6 秒且不挡操作；触感按状态转换触发（单组完成 / 休息结束 / 跳过休息 / 整场完成）。新增 `focusPrefs.ts` 持久化专注沉浸强制模式（默认关闭）。
- **测试**：新增 `session-cue.test.mjs`、`focus-prefs.test.mjs`。

### 变更（托举容器过渡改用裁切揭幕）

- **容器过渡**（新增 `src/ui/containerClip.ts`，改动 `containerMotionTokens.ts`、`containerMotionRuntime.ts`、`docs/design/motion.md`）：展开/收回改走 `EASE.glide` 400ms / 220ms；B 内容保持不透明并由 `clipPath: inset(... round ...)` 随外框逐帧扩张「揭幕」露出，不再整屏淡入；commit 时重新测量目标内容盒并 `retarget`。
- **测试**：新增 `container-clip-fixture.tsx`、`fitness-morph-perf.test.tsx`，更新 `container-motion*` 用例。

### 变更（Android 性能与液态玻璃：共享采图、异步拍图与同效优化）

- **真机采图链路**（`vendor/nsh-platform-android/java/com/longbridge/nsh/{Pictures,Backdrop,Box,Mounter,NshView,Decor,CanvasBox,TextBox,...}.java`、`vendor/nsh-platform-android/src/{encode,shader,java,host}.rs`、`vendor/nsh-engine/src/*`、`src/app.tsx`、`src/lib/{glass,glassRuntime,glassShader,glassCapture}.ts`、新增 `glassShaderWgsl.ts` 与 `ProgressiveBlur.java`）：`Pictures` 改用 `FrameRenderRequest.setFrameCommitCallback` + `HandlerThread` 异步回读并复用 direct `ByteBuffer` 池，修复 provider 不产图导致 `sharedBackdrop` 玻璃集体失去模糊/折射的问题；`Backdrop` 同几何模糊层共享背景 `RenderNode`、离屏裁剪；`SHADER` 挂载协议加入 `captureScale`，provider 直接按 `renderScale` 在 GPU 缩尺，Rust 侧按缩放坐标切子矩形并去掉 CPU 2×2 下采样；支持 `captureGroup` 隔离整屏浮层共享采图；低/中档不再挂 provider 与开启 capture；液态玻璃折射带/位移固定为 10.6pt / 16.7pt，主体色可替换基底色。WGSL 源码拆到 `glassShaderWgsl.ts` 守住行数预算。
- **构建脚本**（新增 `scripts/android-runtime-dex.mjs`，改动 `scripts/build-android-apk.mjs`）：新增 `--id <packageId>` 与 `--no-runtime-dex`；默认用 javac + d8 重编 vendor Java 为 `classes.dex` 注入 APK 并用正式 keystore 重签名，方便独立测试包验证。
- **测试**：新增 `android-runtime-dex.test.mjs`、`library-shared-backdrop.test.tsx`；`docs/performance.md` 新增 §18–§20 与 `docs/perf-120hz-handoff.md` 记录真机实测与交接。

### 文档

- 更新 `docs/design/{motion,shell-ui-spec,workout-immersive}.md`、`docs/modularization.md`、`docs/performance.md`；新增 `docs/design/{menu-surfaces,modal-drawer-inventory}.md`、`docs/perf-120hz-handoff.md`。`GlassRefractionInput` 新增 `refractAmount` / `captureGroup`，`glassShader.ts` 继续 re-export 拆出的 WGSL 与常量。

### 验证（本轮）

- `node --test apps/nsh-shell/tests/*.mjs`：**657 passed / 0 failed**。
- `cd apps/nsh-shell && nsh check`：通过（`rein-ble` 1 条既有 warning）。
- `cargo test --workspace`、`cargo fmt --all --check`：通过。
- `node scripts/check-modularity.mjs`（449 文件、39 条基线内违规、0 新增）、`node scripts/check-layering.mjs`（19 crates 通过）、`node scripts/release-version.mjs --check` 通过。

## [0.23.0] - 2026-12-20

### 新增（基础选择器：滚轮与日期字段）

- **一套滚轮**（新增 `src/components/picker/{WheelPicker,TimeWheel,DateField,index}.tsx`、`src/lib/wheelModel.ts`；删除 `src/components/TimeWheel.tsx` 311 行）：程序里「选一个数」原本有四种写法（`±` 按钮、数字键盘、手写步进器、纯文本输入框），现在只有一种手感——上下拖、中间那行就是值，点一行同样选中，桌面走鼠标滚轮，读屏按行播报。纯数学单独一层（`wheelModel.ts` 不 import `nsh`）：一行 40pt、视口 5 行、上下各多画 1 行；环形列回绕（`-1` 落回 `count-1`，两层取模避开 JS 负数 `%`），有序列到端夹住；松手按位移取整、原地一甩（≥1200 pt/s）补一格，**刻意不模拟惯性**——离散控件上按速度预测会让手指和结果对不上。
- **接入三处**（`components/FocusPlanSheet.tsx`、`pages/agenda/ItemSheet/edit.tsx`、`pages/timetable/TimetableSheets/editorExam.tsx`、`App.tsx`）：番茄钟「安排专注 · 到点」只留滚轮，`untilEditing` / `untilDraft` / `onUntilDigit` / `onUntilBackspace` / `onUntilCommit` 整条数字键盘草稿态随旧组件一起删掉；日程与考试的「日期」从「左右箭头 ±1 天」换成日历（`DateField` 包 `nsh/base` 的 `DatePicker`，点一下就能跳到下周，清除给出 `null`）；具体时刻仍走 `nsh/base` 的 `TimeField`。越远越淡用主题三级文字色而不是手写 alpha，深浅两套主题各自达标。

### 变更（页面壳 PageShell 二期：注册表、三级页、宿主去分叉）

- **页面壳**（新增 `src/shell/{types,registry,pageStack,PageShell,TitleBar,PageHeader}.tsx` 与 `src/shell/toolbars/*.ts`）：标题栏、标题按钮区、主内容区（`scroll` / `fill` / `composer`）、底部页签四个控件各有唯一实现，数据全部来自 `registry.ts` 一条登记。`src/toolbar.ts` 从 417 行「`page === "..."` if 链（桌面与窄屏各写一遍）」收成 85 行管线（清单屏只留标题、窄屏收掉搜索与分段、按注册表把返回胶囊插在最左）。
- **宿主里不再有「按页面名分叉」**（`App.tsx`、`src/app.tsx`）：`applyRoute` 的七页「窄屏先落哪一屏」、`toggleMobileSearch` / `closeSearch` 的 `agenda | fitness-stats` 特判、`children()` 的十七项白名单、同步胶囊的 `agenda | timetable` 特判，改读注册表新增的 `chrome.pane` / `searchDrivesPane` / `hideSyncWhenCramped` / `render`。
- **三级页 `ai-provider`**（`src/routeTable.ts`、`src/shell/registry.ts`、`src/routes.tsx`、`pages/AiSettingsPage/{providers,types,index}.tsx`）：AI 控制中心的「服务商详情」从页内 `subview` 升级成真页面 `/ai/settings/providers/:id`，父页 `ai-settings`——URL、标题栏、逐级返回都归壳，页内那颗重复的返回键在详情页收起（表单的取消仍留着）。主页也从 `children()` 特例改成路由出口（`case "home"`）；`SUBPAGE_LABEL` 删除，二级页名字只写注册表 `title`。
- **返回键只有一个入口**（`src/shell/pageStack.ts`、`App.tsx`）：标题栏那颗 `backToList` → `planShellBack()`，判定顺序为「注册表语义 → 层级栈上一页 → 声明的父页 → 回本页根路由」。**层级栈与浏览历史分开记**：历史里混着同一页的列表屏 / 详情屏与详情浮层（`/agenda/items/:id`），拿它当层级用会退回一个用户看不见的状态。宽屏二级页在标题栏左侧直接给「返回父页」，不再由页面在内容区自绘；设置页标题栏固定写「设置」，当前分区交给内容区的分区胶囊与左二栏选中态。
- **没有合并两张注册表**（`src/leftPanes.ts` 与 `src/shell/registry.ts`）：它们分别管「左二栏投影」与「页面壳」，一致性由 `tests/page-shell.test.mjs` 交叉校验；插件明细与番茄钟预设仍走左二栏选中态，硬改成路由页会把桌面的两栏拆开。

### 变更（液态玻璃统一为 Kimi 材质）

- **一套参数**（新增 `src/lib/glassKimi.ts`；`src/lib/glass.ts` 305 行改动、`glassRuntime.ts`、`glassShader.ts`）：`key` / `bar` / `sheet` / `pill` 四类浮动面收敛到同一份配置——10% 内阴影（画在染色之前）、恒定染色（深/浅 α 0.68 / 0.52）、1px 方向性高光（35°、`pow(|dot(n,dir)|, 3)`）、深色无外影只留发丝边。内容面板（`panel`）仍按 HIG 走标准材质。此前底部搜索胶囊与圆键 / 条 / 抽屉是两套玻璃，同一个界面里并排出现。
- **三处实现错误**（`glassShader.ts`）：① 折射带高一直是 `refract * 2`，而参考是「带高 10%、位移 20%」，62pt 的胶囊上有 48pt 落在折射区、整块成了放大镜——新增 `refractBand` uniform，浮动面传 `refract * 0.5`；② 内阴影整层画在染色之上，把顶部压暗 5/255，与实机「顶部比中部亮 15/255」正好相反，移到染色之前；③ 删掉边缘 4.5pt 内那道 0.16~0.28 的菲涅尔弧形高光，它在圆弧上糊出塑料倒角。
- **噪点：先压点数，最后切成真高斯**：采样核半径从 10pt 抬到 16pt 后 12 点盘出现可见颗粒（同一块正文区域 σ 7.3），先提到 32 点（σ 2.9），仍与参考差一个量级——根因是构造不同。于是改成两段式：`GlassSurface` 在着色器**下面**先铺一层只做 `backdropFilter: saturate(150%) blur(24px)` 的兄弟节点（渲染器侧真高斯），着色器只做折射位移 + 四层材质，采样从 **32 次降到 1 次**（`blurPass` 分支，`maxSampleOffset = 0` 不变），高频残差 0.35 → **0.10**。Android 窄屏的共用采图档（§17）不吃这条：那份快照是模糊前的像素，仍走 32 点盘。
- **对照工具**（新增 `apps/nsh-shell/tools/glass-compare.html`、`tools/glass-reference.jpg`）：WGSL 逐行直译成 JS，三块画布并排（我们 / 参考 / 实机）+ 像素探针 + `window.__run({blurDp,taps,refractDp,bandDp,fresScale})`，上面三个错误都是靠它定位的。

### 文档

- `docs/design/shell-ui-spec.md` 新增 §2.6「页面壳（PageShell）」：四个控件对应哪四个注册表字段、层级与逐级返回的判定顺序、宽屏返回键、新增一页的三步走。
- `docs/design/apple-hig-liquid-glass-review.md` 新增 §6「玻璃材质统一为 Kimi 风格」：四层配方表、三个实现错误、噪点量化与两条路径的取舍。
- `docs/modularization.md` 补 `src/shell` 模块职责表、二期变更清单与「有意留下」的三项；`docs/performance.md` §3 同步真高斯两段式与 32 点盘读数。
- 新增 `docs/verification/2026-12-20-base-pickers.md`（`UI-PICKER-001`）：滚轮 / 日历的步骤、截图证据、未验证项（真机拖动、鼠标 `onWheel`）。

### 验证（本轮）

- `node --test apps/nsh-shell/tests/*.mjs`：**531 passed / 0 failed**（上一版 501；新增 `page-shell.test.mjs` 13 项、`page-stack.test.mjs` 9 项，材质统一与折射带由 `glass-material` / `glass-refraction` 覆盖）。
- `nsh check`：无类型错误（只有 `rein-ble` 的既有 warning）。
- `nsh test` 新增用例：`base-picker` **4 passed**、`home-page` **1 passed**、`shell-back` **3 passed**；受选择器接入影响的 `timer-plan-sheet` **8 passed**、`timer-plan` **21 passed**、`agenda-sheet` **6 passed**、`timetable-ui` **5 passed**，均 0 failed。
- `node scripts/check-modularity.mjs`（288 文件、41 条基线内违规、0 条新增）、`node scripts/check-layering.mjs`（19 crates 通过）、`node scripts/release-version.mjs --check` 通过。

## [0.22.0] - 2026-12-19

### 新增（番茄钟页面与交互重设计 v1）

- **页面重排与节律轨**（`src/pages/TimerPage.tsx`、新组件 `src/components/RhythmRail.tsx`、`src/demo/timer.ts`、`src/theme.ts`；设计稿与可点原型见 `docs/design/pomodoro-redesign.md`、`apps/nsh-shell/prototype/pomodoro.html`）：主卡只回答「现在」（这一颗是什么、还剩多久、下一步会发生什么），计划条收成与主卡同源的**节律轨**（标出休息长度、末颗缩短与收手时刻），今日统计下沉成复盘。阶段色分开专注 / 休息 / 暂停 / 不可用；空闲态只保留一颗主 CTA，桌面栏不再出现第二颗「开始」；运行 / 暂停时安排面板整体锁成只读摘要，排法页签不可操作。
- **确认与撤销边界**（新组件 `src/components/FocusConfirmDialog.tsx`、`App.tsx` 的 `focusImmersiveOverlay`）：提前结束一颗（还有下一颗）→「结束并休息」、最后一颗 →「结束本次计划」、正计时结束单独确认、只有暂停态才有「放弃本段（不记录）」；休息中「跳过休息」不弹确认。有颗被提前结束时完成条写「本次计划结束」并列出完成颗数与中途停下分钟，不冒充「本次计划完成」；暂停累计 9 分钟自动收尾（与手动结束走同一条回流与清理路径）。
- **提示音与偏好**（`src/lib/toolSounds.ts`、`src/lib/runAudio.ts`）：阶段自然结束与暂停超时响一声，开关落到 `rein.timer.sound.v1`；关掉只影响本机声音，不丢通知。
- **测试**（新增 `tests/timer-redesign.test.tsx`，调整 `tests/timer-immersive.test.tsx` 与按源码断言的 `tests/apple-hig-adoption.test.mjs`）：空闲唯一 CTA、只读锁定、三种结束确认、放弃不写记录、正计时与部分完成文案、暂停看门狗与声音偏好逐条钉住。

### 变更（模块化门禁与文件拆分）

- **门禁**（新增 `scripts/check-modularity.mjs`、`scripts/modularity-baseline.json`；`docs/modularization.md` 新增「门禁」「测试断言与拆分的关系」；体检与实测读数见 `docs/verification/2026-12-19-modularization-baseline.md`）：五条规则——R1 单文件行数预算（`src/ui` 300 / `src/pages` 400 / `src/host` 600 …）、R2 样式配方只能定义在 `src/ui/**` 与 `theme.ts`、R3 页面不得有模块级 `signal`、R4 相对 import 无环、R5 通用 helper 不重复。历史债记进基线，只对**基线之外的新违规**退出非零；`--strict` 看全量、`--write-baseline` 收敛后重写快照；语义确实不同义的重复实现可写 `// modularity-allow:` 行内豁免（必须写原因）。
- **机械拆分**（逐行搬运、不改逻辑）：`lib/plugins.ts` 1066 → `lib/plugins/*` 8 个模块 + 17 行 `export *` 壳；`pages/SettingsPage.tsx` 2156 → `pages/SettingsPage/*`；`pages/AiSettingsPage.tsx` 2244 → `pages/AiSettingsPage/*`；`pages/agenda/ItemSheet.tsx` 1303 → `ItemSheet/*`；`pages/timetable/TimetableSheets.tsx` 1638 → `TimetableSheets/*`；`host/http.ts` → `host/http/**`；`host/local/ai.ts` / `host/local/training.ts` → 同名目录。新增 `src/ui/format.ts`、`src/ui/surfaces.ts` 收敛 `pad2` / `percent` / `clamp` 与卡片、抽屉配方（R2 / R5 清零）。同名 `.ts` 壳一律保留：Node 的 ESM loader 不会把 `../lib/plugins` 解析到目录索引，删壳会让测试**静默少跑**。
- **CI 与文档**（`.github/workflows/ci.yml`、`README.md`）：`node scripts/check-modularity.mjs` 与 layering 并列进门禁；`docs/performance.md`、`docs/design/shell-ui-spec.md` 同步本轮读数与材质结论。
- **layering**（`scripts/check-layering.mjs`）：登记 `run-motion`（纯 IMU 跑步算法，只依赖 serde，测试用 serde_json），修掉 v0.19 起就红的 `run-motion -> (crate)`。

### 修复（课程编辑页输入框丢焦点）

- **点进重量 / 次数框打字就丢焦点**（`App.tsx`、`pages/course/CourseEditorPage.tsx`、`pages/session/EditPane.tsx`、`tests/courses-ui.test.tsx`）：课程草稿是**一个** signal，而 `courseOverlay()` 与编辑页里的 `view().libraryOpen ? … : …` 都在会重跑的 getter 里读它——每敲一个字就重跑一次，重新创建 `<CourseEditorPage>` / `<EditPane>`，输入框被重挂载，键盘焦点留在旧控件上。现在：挂载判定收窄成 `computed`（只在「有 / 无草稿」真的变化时通知）、编辑树与动作库树在组件体里**只创建一次**、条件切换交给 `<If>`；`<Each>` 补 `key`（卡片按动作 id、组行按序号）——视图模型每次都是新对象，`Each` 认对象身份，没有 key 会把整行连同输入框一起重建（`42` 只进去 `4`）。同一处修复也覆盖训练中的编辑页：那里每次 dispatch 都会刷新视图模型。

### 变更（液态玻璃去掉色散）

- **折射层不再画色散**（`src/lib/glassShader.ts`、`src/lib/glassRuntime.ts`、`src/demo/settings.ts`、`tests/glass-refraction.test.mjs`、`tests/glass-shared-backdrop.test.mjs`、`vendor/nsh-platform-windows/src/render/tests/capture.rs`、`docs/design/shell-ui-spec.md` §1.2.1、`docs/performance.md` §13/§15）：高档液态玻璃原来只在最外缘（`edge = t²`）各做 1 次红 / 蓝偏移采样，画出约 1px 的三色彩边。那条边在深色背景上不读作「厚玻璃」，只读作色差故障，所以整条采样路径删除——`struct Uniforms` 去掉 `aberration`，`sample_glass()` 去掉 `dispersion` 参数与双采样分支，`defaultAberration()` 移除，设置页脚注同步删掉「色散」。边缘纹理读取从 14 / 10 / 7 次降到 **12 / 8 / 5** 次（1× / 2× / 4× 档，正好是模糊核本身的采样数），观感更干净且更省。折射层的其余 9 层（模糊、折射位移、饱和度、底色、镜面、菲涅尔、三条内描边、深色收底、按压态）逐字不变。

### 验证（本轮）

- `cd apps/nsh-shell && node --test tests/*.mjs`：**501 passed / 0 failed**（含「折射层无色散」1 项，钉住 WGSL 里不出现 `dispersion` / `aberration` 且 plan 不含该 uniform）。
- `nsh check -v`：无类型错误（顺带修掉 `focusImmersiveOverlay` 里 `snap.plan` 可能为 `undefined` 的 TS18048）。
- `nsh test tests/courses-ui.test.tsx`：**6 passed / 0 failed**（新增「点进重量 / 次数框打字，编辑页不重建」；「系统预设」跟随当前文案与按钮标签修好）；`nsh test tests/session-ui.test.tsx`：**4 passed / 0 failed**。
- `node scripts/check-modularity.mjs`（0 条新增）、`node scripts/check-layering.mjs`（19 crates 通过）、`node scripts/release-version.mjs --check` 通过。

## [0.21.0] - 2026-12-16

### 新增（浮层动效统一封装）

- **动画库**（`src/lib/motion.ts`、`src/lib/motionRuntime.ts`、`tests/motion.test.mjs`、`docs/design/motion.md`）：把「点按钮唤出的一层」收敛成五类层——`menu`（从触发键长出来，起始缩放 0.36、带 6% 过冲）、`popover`、`sheet`（上移 32pt）、`dialog`、`overlay`——时长、cubic-bezier 曲线、不透明度爬升点与遮罩强度只在一处定义。`createPresence()` 用**一个** 0..1 的进度驱动展开与收回（可打断：展开到一半点关闭时从当前位置反向，不跳回起点），收完才卸载，收回期间自动关掉指针事件，`reduceMotion()` 开启时直接落位；`holdLast()` 留住「关闭即丢数据」的最后一帧，`dismiss()` 先播收回再清状态。纯数值部分由 `node --test` 守住节奏关系与端点（收回必须快于展开、菜单前 30% 就把不透明度走满、锚点永远合法）。
- **接入**（`TabBar.MorePanel`、`AiDock` 附件菜单、`SessionPage` 更多操作、`Panels` 历史搜索 / 详情浮层、`FocusPlanSheet`、`RunToolsSheet`、`ExerciseDetailSheet`、`HeartRateSheet`、`FocusImmersive`、`UpdateDialog`）：`<If when={open}>` 改为 `presence.mounted()`，面板从触发键那个角长出来、缩回去；`Inspector` 改为常驻挂载（原来父层在关闭的同一帧就把整棵树丢掉），`demoInspectorContent` 不再按开关返回空。NSH 原生 `<Sheet>`（模型选择 / 日程条目 / 课表）自带滑入与遮罩淡入，不重复实现。

### 修复（「更多」菜单的落点）

- **收纳面板贴回「更多」键**（`src/components/TabBar.tsx`、`src/app.tsx`、`docs/design/shell-ui-spec.md` §4）：面板底边原来跟着常驻输入框走（`dockHeight + 8`），点「更多」后菜单浮在输入框上方、离按键约 70pt，动画把这个错位放大了。现在底边落在 Tab Bar 之上 8pt、右边缘仍对齐「更多」键，缩放的角就是键的角；打开期间「更多」键保持选中底，一眼看得出这层是从哪儿长出来的。`MorePanelProps.dockHeight` 随之移除（输入区高度仍供任务浮窗与悬浮条使用）。

### 变更（液态玻璃的投影质感）

- **分层投影**（`src/lib/glass.ts`、`src/lib/glassRuntime.ts`、`tests/glass-material.test.mjs`、`docs/design/shell-ui-spec.md` §1.2.1）：高档的内描边从「上缘 + 下缘两条 0.5px」改为**三条**——顶缘 1px 强高光、整圈 1px 厚度、下缘 1px 倒角；外影从「一条中等模糊」拆成**接触影** `0 1px 2px` 与**环境影** `0 10px 26px`（圆键 / 抽屉）/ `0 8px 20px`（条 / 面板）。镜面渐变从 180° 改 168°，高光偏左上。折射层（`<ShaderEffect>`）的外框投影改用同一个 `liquidFrameShadow()`，有着色器与降级到 CSS 的设备质感一致。

### 验证（本轮）

- `cd apps/nsh-shell && node --test tests/*.mjs`：**500 passed / 0 failed**（新增 `motion.test.mjs` 19 项）。
- `nsh check -v`：无类型错误。
- `nsh test tests/glass-visual.test.tsx --target windows`：**1 passed**（真窗口 390×844；low / medium / high 与深色高档各一张截图；`app.press("更多")` 改由 `presence.mounted()` 驱动后仍能开，兼作动效回归）。
- 复查：同一场景「有 / 无 presence」两次截图逐像素一致，0.20.0 折射层的重影属于既有行为，不是本轮动画引入。

## [0.20.0] - 2026-12-16

### 变更（Apple HIG / Liquid Glass 规范落地）

- **材质与滚动边缘**（`src/lib/glass.ts`、`src/theme.ts`、`src/app.tsx`、`src/components/GlassSurface.tsx`、`docs/design/shell-ui-spec.md` §1.2）：内容层 `glass("panel")` 在 medium / high 档统一改为标准材质（`glassBg` 底 + 常规阴影，去掉镜面渐变与内描边），液态玻璃只保留给 key / bar / sheet 等悬浮控制面；窄屏悬浮顶栏下新增 `NarrowTopEdge` 顶部渐隐（新增 `appBgStart` 令牌），主内容列与列表屏都有 scroll edge effect。
- **减弱动态效果**（`TaskFloatWindow.tsx`、`Drawer.tsx`、`RunDrawer.tsx`、`Pager.tsx`、`SessionPage.tsx`、`BrowseView.tsx`、`RunMapLibre.tsx`）：任务浮窗入场、抽屉滑出 / 回弹、跑步抽屉档位吸附、周期翻页、运动页缩放、浏览列表跳转、地图相机缓动全部读取 `reduceMotion()`，开启后直接落位；手指拖动跟手保留。
- **语义色与对比度令牌**（`src/theme.ts`、`src/lib/contrast.ts`、`tests/palette-contrast.test.mjs`）：新增文字专用 `accentText / dangerText / warningText / successText`（浅 / 深两套）并迁移 130 处文字色；新增 `accentContrast / dangerContrast / warningContrast / successContrast` 深墨字用于压语义实底；新增 `readableOn()` 供任意实底二选一；新增 `brandGrad / avatarGrad / onBrand` 与 `mapBg`；深色 `label3` 透明度 0.47 → 0.50，材质表面（含 `glassBg` 半透明合成）纳入 AA 对比度测试。
- **键盘焦点可见**（`theme.focusRing()`、47 个文件 317 处 `focusVisibleStyle`）：所有自绘 `role="button"` 控件接入 2pt 强调色焦点环（不覆盖玻璃投影），`GlassSurface` 透传 `focusVisibleStyle`。
- **触控目标与字号**（129 处 `hitSlop`；`TimerPage`、`FocusPlanSheet`、`FocusImmersive`、`CourseListPage`、`CourseEditorPage` 等纯文本按钮补齐 44pt 命中区，步进键 28 → 44；`MonthView` / `WeekGrid` / `TimetableListPane` 8–10.5px 次级文字抬到 10 / 10.5 / 11）：小控件视觉尺寸不变、命中区约 44pt。
- **逐页一致性**（Agenda / WeekView / MonthView / 课表页 / 课表设置 / ItemSheet / 课表 Sheet / FocusPlanSheet / ModelPickerSheet / RunToolsSheet / RunPage / 插件页 / 设置页 / AI 设置等）：窄屏内容卡片圆角统一 `METRICS.cardRadiusNarrow=16`，桌面 Sheet 宽度统一 `METRICS.sheetWidth=420`，两份周条内边距对齐 5 / 6；Sheet 面板底统一 `sheetBg`、遮罩收进 `sheetScrim` 令牌（浅 0.28 / 深 0.46）；`RunToolsSheet` 接入 `createDrawerDrag + DrawerGrabber` 与统一 `sheetRadius`，`FocusPlanSheet` 加 `Scroll` 与 84% 高度上限，`ModelPickerSheet` 补 `sheetGrabberStyle / homeBarSlot` 与命中区；插件页 `ToggleSwitch` 与 AI 审批胶囊补 `disabled` / `accessibilityState` 与忙碌态文案；`AiSettingsPage` 服务商错误 / 通知横幅移出子视图判断，连接器错误改为 `dangerSoft` 横幅 + 「重试」按钮。
- **跑步 / 地图 / 长按结束**（`src/components/run/RunMapLibre.tsx`、`RunPage.tsx`、`TimeWheel.tsx`、`RunToolsSheet.tsx`）：MapLibre 地图按 `palette()` + `colorScheme()` 注入主题（`mapBg` 底色、`liberty` / 暗色 `dark` 样式，轨迹 / 点位 / 箭头读主题色）；顶栏关闭键拆为独立 40pt 玻璃圆键；「跟随」激活只改 `accentText` 与 `accessibilityState`，不覆盖玻璃底；`HoldToEnd` 补 `onTouchCancel` / 卸载清理 / `disabled` 保护 / 读屏 `accessibilityActions` 等价操作；`TimeWheel` 选中态改 `accentContrast`。
- **无障碍与装饰图标**（`src/components/Icon.tsx`、`StatusIcons`、`src/pages/AiPage.tsx`）：`Icon` 与状态栏 Canvas 对无障碍树隐藏，语义交给外层 `accessibilityLabel`；AI 页删除记忆按钮补 `accessibilityLabel` 与 46pt 命中区，9–10px 小字改 `label3`。
- **设计文档与守门测试**：新增 `docs/design/apple-hig-liquid-glass-review.md`（12 轮审查 / 落地清单 / 未接项与平台能力缺口）、`apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（减弱动态效果、顶部渐隐、焦点环、语义色扫描、命中区、地图主题、度量令牌等守门断言）；`docs/design/shell-ui-spec.md` 补内容层标准材质规则与审查落地说明。

### 变更（营养原型与规划）

- **营养原型手机端导航改为底部**（`apps/nsh-shell/prototype/nutrition.html`、`docs/design/nutrition-system-plan.md` §8–§9）：按壳 TabBar 的几何与材质做 62 高玻璃主胶囊（今日 / 计划 / 食谱 / 食物库 / 历史 5 个 54 高 Tab）+ 62×62 圆键（目标与身体），并补充手机可读性与排版修正（水平边距统一 16px、字号与行高、手机专用趋势图 viewBox、食谱筛选纵向排布）；规划文档记录「页面级底部导航槽」落地约定。

### 验证

- `cd apps/nsh-shell && node --test tests/*.mjs`：**479 passed / 0 failed**（含新增 `apple-hig-adoption.test.mjs` 与扩展的 `palette-contrast.test.mjs`、`glass-material.test.mjs`）。
- `node scripts/release-version.mjs --check`、`node scripts/build-exercise-names.mjs --check` 通过。
- 真宿主视觉与 UI 回归记录见 `docs/design/apple-hig-liquid-glass-review.md` §4：`nsh test tests/glass-visual.test.tsx --target windows` 通过并逐张确认 low / medium / high 与 high + dark 三档截图；无头宿主 31 个测试文件与第 7–12 轮定向回归通过；`nsh check -v` 无类型错误（注：既有失败项 `courses-ui`、`run-app-ui`、`task-float-ui` 在未改动 HEAD 上同样复现）。

## [0.19.0] - 2026-12-16

### 新增（跑步专业能力与后台可靠性）

- **Native 后台跑步 worker 与崩溃恢复**（`apps/nsh-shell/ext/rein-run/src/lib.rs`、`RunLocationService.java`、`crates/run-engine/src/engine.rs`）：`RunTracker` 内部改为 `Arc<Mutex<Inner>>` + 独立线程消费定位 / IMU 队列并增量落盘，JS `poll` 只读快照，锁屏或切后台、WebView 定时器被节流时 fix 照常入账；前台服务改为 `START_STICKY`，可自动恢复进行中的跑步，恢复时容忍 JSONL 半行尾行并清理 `active_run.json`。
- **Android 传感器采集与 IMU 跑步算法**（`crates/run-motion/`、`RunLocationService.java`、`ext/rein-run/src/lib.rs`、`src/host/runNative.ts`、`src/pages/RunPage.tsx`）：前台服务以约 50Hz 采集线性加速度 / 陀螺仪；新增纯 Rust crate `run-motion`，实现自动放置识别（手持 / 口袋 / 腰包）、步频检测、步幅校准与室内距离估计、IMU 自动暂停 / 恢复状态机、GPS + IMU 融合与跑姿 / 疲劳代理指标（11 项合成测试）；**只持久化派生指标、置信度与放置类别，不保留原始采样**；引擎新增 `motion_auto_pause` / `motion_auto_resume`，自动暂停仅对用户主动开始后的会话生效，手动暂停不会被传感器自动恢复；跑步页专业数据新增运动传感器卡。
- **Android 后台音频：节拍器 / 语音提醒 / 循环器**（`RunAudio.java`、`ext/rein-run/src/lib.rs`、`nsh.json`、`src/lib/runAudio.ts`、`src/lib/toolSounds.ts`）：前台服务声明 `location|mediaPlayback` 并开启 `audio` 能力；`RunAudio` 在独立 HandlerThread 上按绝对时间精确排程节拍、组间 / 热身步骤与最后 3 秒倒计时（ToneGenerator + TextToSpeech + 提示音），暂停 / 跳过 / 完成同步取消；桌面与无 native 环境回退 NSH `Sound` 播放程序内生成的 WAV 音色与文字提示；native 排程成功时 JS 定时器只更新界面，避免双提示。
- **心率后台记录与恢复**（`ext/rein-ble/src/lib.rs`、`ble_android.rs`、`src/lib/heartRateRecorder.ts`、`src/host/bleNative.ts`）：BLE JNI 回调在记录会话激活时直接追加 native Store，不依赖 JS 轮询；进程被杀后由 `HeartRateNative.readSession` 合并恢复。
- **跑步页专属配置与专业工具**（`src/components/run/RunToolsSheet.tsx`、`src/pages/RunPage.tsx`、`src/lib/tools/{metronome,interval,alerts,calculators}.ts`、`src/lib/gpx.ts`、`src/lib/runPrefs.ts`）：右上角设置入口打开配置面板，可开关 / 配置节拍器、语音音频提醒、组间与热身循环器、轨迹工具；所有后台 / 持续采样开关均明确提示权限、常驻通知与耗电影响；目标配速（±15s）、心率区间、步频区间可设置并持久化；轨迹工具支持 GPX 1.1 预览、距离统计、导出当前轨迹与导入 GPX 文件预览 / 回放（`ReplayRunSource`，标注演示且不写入真实记录）；自动暂停开关持久化（默认开启）。
- **运动主页纯计算小工具看板**（`src/components/fitness/CalculatorBoard.tsx`、`src/lib/tools/calculators.ts`、`src/pages/FitnessHome.tsx`）：配速 / 完赛时间换算、GAP、最大心率与心率区间、周训练负荷速算，全部为离线纯函数。

### 性能（启动管线与液态玻璃）

- **移动端启动加载与渲染性能管线**（`src/lib/bootPerf.ts`、`src/components/BootSplash.tsx`、`App.tsx`、`src/host/local/store.ts`、`src/host/sync.ts`、`src/host/resilient.ts`、`src/agenda/model.ts`、`docs/performance.md` §16）：启动埋点 `[boot]` 与启动占位 `BootSplash`（本地主数据就绪前不构建整棵壳）；启动链移到首帧后的宏任务，日程 / 计时 / 专注 / 计划与 AI 状态并行刷新；探活与同步去重（首屏只读第一页、后续页放大到 500 条、同步后直接由本地合并结果投影）；非首屏任务延后；`LocalStore.mutate` 无变化跳过整库写，同步按阶段合并落盘，推送并发限制为 4，`listAgenda` 默认分页缓存；页面 props 按路由惰性构造，日程按天投影缓存且过滤结果引用稳定；`projectDayItems` 日期解析外提；轨迹拆到 `rein.local.v1.tracks` sidecar 延迟加载，主文档从 3.17M 字符降到 397.5KB，本地模式启动全程不解析轨迹。大数据量（600 条日程 + 4×6000 轨迹点）首屏建壳 478ms → 17–91ms，到达可绘制 1038ms → 131ms。
- **动作库说明按需加载**（`scripts/build-exercise-names.mjs`、`src/data/exercises.ts`、`src/lib/exerciseInstructions.ts`、`src/pages/SessionPage.tsx`）：820KB 单字面量拆成索引（328KB）与说明表（482KB），首次打开动作详情才动态 `import()`；`--check` 同时校验两份生成文件。
- **Backdrop 模糊与液态玻璃折射优化**（`vendor/nsh-platform-windows/`、`vendor/nsh-engine/`、`vendor/nsh-platform-android/`、`src/lib/glassShader.ts`、`src/lib/glassRuntime.ts`、`src/lib/glass.ts`、`src/components/GlassSurface.tsx`、`docs/performance.md` §15）：Windows 中画质引入线程级 `BackdropScratchPool`、Nyquist 2 的幂次 GPU 降采样与 `ID2D1ImageBrush` 直接圆角填充；高画质实现双显卡 LUID 对齐、D3D11 ↔ D3D12 零拷贝共享纹理与单三角形 blit；WGSL 着色器改用预计算 12-tap Vogel 盘、边缘双采样色散、凸透镜内折射与 `<Shader renderScale>`；Android 原生改用 64-bit 跨步哈希与 SWAR 2×2 降采样；移除 `glass("panel")` 卡片冗余 `backdropFilter`。Windows 实测 medium 1.197ms → 0.767ms（1304 fps），high 3.194ms → 1.13–1.31ms（762–884 fps）。

### 变更 / 修复

- **跑步体验**（`src/lib/runSheet.ts`、`src/components/run/RunDrawer.tsx`、`crates/run-engine/src/engine.rs`、`docs/design/run.md`）：修复抽屉松手吸附把小残余速度当成甩动、以及点击 / 拖动档位后因 `lastExternalDetent` 被提前写入而弹回的问题；Windows 桌面粗定位精度门放宽到 150m（仍走跳变 / 防抖 / 断档闸门）。
- **同步与断线回退**（`src/host/sync.ts`、`src/host/resilient.ts`、`src/host/local/host.ts`、`src/host/local/store.ts`）：待同步摘要改读轻量提示字段，不触发轨迹 sidecar 解析；本机默认列表分页缓存、`listAgenda` 60ms 写合并窗口与按阶段落盘。
- **设计文档、原型与种子数据**：新增 `docs/design/run-pro-capabilities-plan.md`（跑步专业能力计划与实施进度）、`docs/design/nutrition-system-plan.md`（营养系统规划）、`apps/nsh-shell/prototype/nutrition.html`（单文件交互原型）与 `plugins/nutrition/data/`（2722 条食物、22 个食谱模板，插件仍为骨架、未接入 UI）。

### 验证

- `cd apps/nsh-shell && node --test tests/*.mjs`：**423 passed / 0 failed**（新增 `startup-perf`、`exercise-lazy`、`run-gpx`、`run-prefs`、`run-tool-sounds`、`run-tools` 等）。
- `cargo test -p run-motion -p rein-run-engine --offline`：`run-motion` 11 passed、`rein-run-engine` 16 passed。
- `node scripts/release-version.mjs --check`、`node scripts/build-exercise-names.mjs --check` 通过。
- API 35 x86_64 模拟器验收（详见 `docs/design/run-pro-capabilities-plan.md` §6）：manifest 前台服务类型 `location|mediaPlayback` 与权限齐全；锁屏 + HOME 后台 30 秒持续注入 geo fix，JSONL 3 → 51 行；自动暂停 / 继续移动恢复有效，手动暂停不被覆盖；结束后写出 `run_*.motion.json` / `motion_calibration.json` 且无原始传感器文件。

## [0.18.0] - 2026-12-15

### 新增

- **AI 输入框折叠 / 展开与附件**（`src/components/AiDock.tsx`、`App.tsx`、`src/app.tsx`、`src/view.ts`、`src/theme.ts`、`src/icons.ts`、`nsh.json`）：默认折叠态与导航栏（窄屏 62pt）/ 顶栏（桌面 52pt）等高，点击或聚焦输入框展开多行编辑，切离 AI 页且无草稿/附件时自动收起；左侧常驻「+」圆键，弹出图片 / 视频 / 文件与附件菜单，支持系统选择器、输入框粘贴与待发送附件移除，发送时随消息一并携带附件摘要；发送 / 停止键在折叠与展开态统一复用。
- **输入框主题配色函数**（`src/theme.ts` `inputThemeColors`）：显式提供正文、占位符、光标与选区色，统一接入 AI 输入框、工具栏搜索、列表与历史搜索、日程编辑、训练编辑、动作库搜索、课表课程/登录表单、插件配置、AI 控制中心与跑步结算手填距离，修复 Android 暗色主题下占位符回落黑字的问题。

### 修复

- **跑步地图实时定位、方向与轨迹**（`src/host/run.ts`、`src/components/run/RunMapLibre.tsx`、`src/components/run/RunMap.tsx`）：`toRunPoint` 同时兼容线上 snake_case 与桥接层已规范化的 camelCase，修复 `BridgeRunSource` 二次转换时把所有轨迹点滤成 `null`、导致下方距离正常但地图不更新、蓝点不跟随且没有轨迹的问题；MapLibre 与 Canvas 兜底地图均按最近有效位移计算并绘制行进方向箭头。
- **移动端整页路由与列表投影判断**（`App.tsx`、`src/leftPanes.ts`、`src/app.tsx`、`src/pages/AiSettingsPage.tsx`）：新增 `hasListPane`，AI / AI 控制中心 / 主页 / 课表设置等无列表投影页面在窄屏始终直出内容页，不再落入「页面还没有列表投影」空白；重复导航时强制对齐 router 路径；壳根浮层插槽移出 `content`，窄屏列表屏下也能打开模型选择 Sheet；AI 控制中心移除嵌套 `Scroll` 并允许页签换行，避免窄屏高度坍缩。
- **服务端与 CI 稳定性**（`apps/server/src/routes_run.rs`、`routes_connectors.rs`、`crates/agent-core/src/agent_loop.rs`）：run 回显分块对齐 `ECHO_CHUNK_CHARS`，修复 2 条 http 协议测试；清理 clippy 告警（`mem::take`、连接器查找出错返回 404、`worker_response` 借用）。
- **回归测试**：新增 `tests/ai-dock-and-mobile-settings.test.tsx`（窄/桌面输入框几何、附件菜单、移动端设置路由）；补充 `tests/run.test.mjs` 与 `tests/run-native.test.tsx` 的轨迹点规范化与原生轨迹点读取用例。

## [0.17.0] - 2026-12-15

### 新增（模型循环、用户画像与 AI 连接器）

- **模型循环从 EffiBuddy 接入 Rein**（`crates/agent-core/src/agent_loop.rs`、`crates/model-openai/src/lib.rs`、`apps/server/src/routes_run.rs`）：每步把工具结果作为 `role=tool` 消息回灌，支持一条响应里的多个工具调用；**没有步数/工具轮数上限**，模型不再请求工具才结束；长度截断会明确要求续写且不设次数上限；运行中插话只在下一次模型请求前的步边界注入（`POST /v1/runs/{id}/steer`）。同时移除了服务端 3 轮工具上限、Worker 64 步上限与本机实现的 3 轮上限。服务端请求现在带完整会话历史，模型不再每轮只看到当前一句。
- **用户画像**（`apps/server/src/profile_store.rs`、`routes_profile.rs`、`apps/nsh-shell/src/host/local/store.ts`）：画像按账号落盘到 `<配置目录>/profile.json`，可在 AI 控制中心「记忆与画像」里编辑；**每次聊天完整注入画像与全部长期记忆**，不再按相关度只取 5 条，也不截断会话历史。可选「用户画像」连接器提供 `profile.remember` 工具，AI 在用户确认后可把长期事实写进画像。本机模式同样支持画像保存与完整注入。
- **AI 连接器**（`apps/server/src/connector_store.rs`、`routes_connectors.rs`、`apps/nsh-shell/src/lib/connectors.ts`、AI 控制中心「连接器」分区）：工具按能力分组为连接器（时间 / 日程 / 笔记 / 用户画像 / 目标循环）；连接器库随程序分发，可「导入」到账号后一键开关，关闭立刻从模型可见工具与执行门禁中移除，不需要改配置或再抄一次清单。连接器状态按账号落盘；本机模式使用同构的连接器库（含专注工具）。服务端新增 `GET /v1/ai/connectors` 与 `PATCH /v1/ai/connectors/{id}`。
- **目标循环服务端能力**（`apps/server/src/goal_store.rs`、`routes_goals.rs`、`GoalTool`）：一个会话最多一个目标，宿主在每轮成功结束后自动进入下一轮，直到模型通过 `goal` 工具提交 `finish` / `blocked`，或用户停止；**没有轮次上限**。目标状态按账号落盘，应用重启后暂停为可恢复状态；运行中失败/取消会暂停循环。提供 `GET/POST /v1/goals`、`/stop`、`/resume`；关闭「目标循环」连接器会真正停止该账号所有运行中的目标。
- **验证**（`docs/verification/2026-12-15-ai-loop-profile-connectors.md`）：用本地 OpenAI 兼容 mock 服务跑通一条响应内两个工具调用 → 两个 `role=tool` 结果 → 最终回答；确认画像/全部记忆/历史消息进入系统提示与请求体；确认关闭连接器后模型看不到该工具且服务端会拒绝调用；确认目标循环自动续到第 2 轮并收尾。

### 变更（AI 输入条与模型配置）

- **输入条重构**（`src/components/AiDock.tsx`、`src/pages/AiPage.tsx`、`src/app.tsx`、`src/theme.ts`、`App.tsx`）：窄屏改成两行——上行输入，下行左侧模型芯片、右侧发送/停止圆键；流式生成时同一颗圆键变停止键，删除输入框上方的独立停止条；生成中仍可输入，键盘提交即插话（取消当前 Run、保留已生成部分并标「已停止」，用 Run 代次丢弃旧回调）；未配置/读取失败时芯片分别写「配置模型」/「模型信息读取失败」，不再假装成正常模型。AI 会话区改为按输入条 + Tab Bar / 键盘高度让位（`aiContentBottomInset`），最后一条消息不再被两行输入条压住；Toast、更多面板与日程跳转器共用 `METRICS.composerDockHNarrow` 的高度口径。
- **模型选择 Sheet**（`src/components/ModelPickerSheet.tsx`，`App.tsx` 挂载）：点输入条模型芯片打开，服务商分页签 + 模型清单（显示名、模型 ID、上下文与能力摘要）+ 警告与 `requested_missing`，底部「管理服务商」跳 AI 控制中心；窄屏底部抽屉、桌面右侧面板，沿用 NSH `Sheet`。
- **AI 控制中心模型页改版**（`src/pages/AiSettingsPage.tsx`）：首页只保留当前生效模型卡与渠道摘要（首字头像、模型数、密钥尾码、状态点、使用中标记），点渠道进入详情子页（Base URL / API Key / 测试连接 / 模型清单切换 / 删除），编辑与添加各用表单子页；列表末尾保留「添加服务商」，警告、配置文件位置、打码密钥与 `requested_missing` 仍然可见（准则 A/B/C）。
- **公共文案纯函数**（`src/lib/aiModel.ts`、`tests/ai-model.test.mjs`）：token 缩写、能力标签、服务商首字、可用口径、模型摘要与当前生效模型解析由输入条/选择 Sheet/控制中心共用；新增 4 条纯函数测试。
- **验收更新**（`tests/ai-model-picker.test.tsx`、`tests/ai-control-center.test.tsx`）：模型徽章验收改为「输入条芯片 → 选择 Sheet → 切换」，控制中心验收改为「渠道列表 → 详情子页 → 测试连接」；结果/警告/未配置文案逐条断言。没有照搬 DSH Go 的思考深度、余额与渠道登录：后端没有这些数据，不画假控件；上下文只显示容量，不显示无来源的已用百分比。

### 新增（任务悬浮窗与动作库）

- **全局任务悬浮窗**（`src/components/TaskFloatWindow.tsx`、`src/lib/taskFloat.ts`、`apps/nsh-shell/App.tsx`、`src/app.tsx`、`src/theme.ts`，移除 `FocusFloatBar`）：力量训练、户外跑步与番茄钟收起或跨页后统一收进底部胶囊悬浮窗——显示标题/进度/读数，就地推进阶段或暂停/继续，多个进行中任务可切换返回。与 Tab Bar / 常驻输入区 / 周期行 / 键盘共用同一套底部避让公式（`METRICS.taskFloatH`），窄屏与桌面都不遮挡内容；力量训练与跑步互斥（进行中互相切入先提示结束当前任务）；关闭守卫与桌面托盘识别未挂载的后台任务，可收起而不丢状态；跑步页收起再展开时重置地图单实例并完整回放轨迹（`RunMapLibre` 未 ready 前不再推进 `sent`）。
- **动作库口语别名**（`src/data/exerciseAliases.ts`、`src/data/exerciseLibrary.ts`、`src/data/coursePresets.ts`）：约 130 条逐条核对的口语别名（面拉 / 中束提拉 / 蝴蝶机夹胸 / 罗马尼亚硬拉…），搜索时**整词命中的别名排最前**，官方名搜不到时卡片副标题提示别名；系统预设课程中留空的「面拉」「中束提拉」回填动作库 id（`0233` / `0246`）；新增 `tests/exercise-aliases.test.mjs` 校验 id 存在与反向断言。
- **动作媒体加载优化**（`src/data/exerciseMedia.ts`、`src/lib/exerciseMedia.ts`、`src/pages/session/ExerciseMedia.tsx`、`README.md`）：远程媒体根切到 **jsDelivr 固定 commit**（`immutable` 长缓存，单张失败逐张回退同 commit raw，自建镜像不加回退）；本地 `asset:` 探针最多等 400 ms，远程改为**乐观放行 + 后台健康检查**，去掉启动时三次网络往返造成的首屏停顿；README 动作库口径统一为 1324 条。

### 变更（界面）

- **状态板心率卡换回 v2 的手表式区间条**（`src/components/HeartRateZoneBar.tsx`、`src/pages/session/HeartRateView.tsx`）：等高五段色块连成一条、只有首尾外端圆角；当前档把区间名写在段上（白字），底沿按进一枚上指三角并挖出等距缺口，随心率在 50%–100% HRmax 上连续滑动；没有读数时整条淡成图例。抽屉里的读数块共用同一条，完整折线仍只留在抽屉。同时移除旧的 34pt 迷你折线（`HeartRateSparkline` 与 `compact` 分支）。
- **接入模糊层与 GPU 玻璃折射层并升级至 NSH 0.9.0**（`src/components/GlassSurface.tsx`、`src/lib/glassShader.ts`、`src/lib/glass.ts`、`src/lib/glassRuntime.ts`、`apps/nsh-shell/vendor/nsh-platform-windows/`）：
  - 全量悬浮控制面（`TabBar` / `MorePanel`、`Toolbar`、`AiDock`、`FocusPlanSheet`、`TimetableBottomBar`、`PeriodSwitch`、`BrowseView`、`SettingsPage` 窄屏分段、`EditPane` 菜单）统一走 `GlassSurface`；采用**空的绝对定位 `<ShaderEffect>` 背景层**（仅读 `sample_backdrop`，不回读子节点 `sample_content`），保留原生文字清晰度、`<Input>` 焦点与命中测试，避免切换档位或窄宽屏时卸载子树。
  - WGSL 折射层改用解析圆角矩形 SDF 外法线、高斯加权螺旋核（`24 / 16 / 10` 次采样，平坦中段免三通道重复读取）、交错梯度噪声与有效模糊上限 `[2, 14]` 点，消除高对比文字重影与宽胶囊边缘拉扯。
  - 修复 `FILTER_SYNTAX` 漏掉 `px` 单位导致中/高档 CSS `backdropFilter` 全部静默降级为不透明底的既有缺陷；修复高档无着色器时未降级到 `blur`、`clipPath` 裁掉外投影，以及 Linux / Android API < 31 能力探测。
  - 通过 `apps/nsh-shell/.cargo/config.toml` + `vendor/nsh-platform-windows`（Apache-2.0）修补 NSH 0.9.0 Windows 后端三处问题：`window_frame` / `popup_frame` / `snapshot` 补调 `shader::reveal()` 并按设备 generation 记住跨 GPU 共享纹理失败；`Readback::read` 按源位图格式建 staging 位图以修复 `D2D1_ALPHA_MODE_IGNORE` 下 `CopyFromBitmap` 的 `E_INVALIDARG`；`take_backdrop` 对不透明目标窗口内像素补齐 alpha `0xFF`。
  - 同步 `.github/workflows/release.yml`（`NSH_VERSION: v0.9.0`）、`apps/nsh-shell/nsh.json`（`>=0.9`），并在 `ext/rein-run/Cargo.toml` 与 `ext/rein-ble/Cargo.toml` 为 Android 依赖显式声明 `nsh = { package = "nsh-platform-android", version = "0.9.0" }`，兼容 NSH 0.9.0 生成的带 `package =` 字段的 app-crate 清单。

## [0.16.0] - 2026-12-14

### 修复（前端健壮性）

- **崩溃隔离**（`src/components/AppErrorBoundary.tsx`、`App.tsx`）：根内容与页面出口接入 NSH `ErrorBoundary`，页面渲染/绑定/事件监听抛错时显示「出了点问题」恢复视图，可「重试」或「回到首页」，不再整窗白屏；`describeError` 对非 Error / 循环引用抛出值也能安全展示。
- **HTTP 超时与响应形状守卫**（`src/host/http.ts`）：默认 15 秒请求超时（`HostApiConfig.requestTimeoutMs` 可配置，模型连通性测试 45 秒、Reflect 60 秒），覆盖连接与响应体读取；服务器探活 8 秒超时；超时按 `NETWORK` 错误上报，写穿透容错层照常退回本机。日程、消息、会话、设备、记忆、服务商、计时、计时计划、插件列表、自动放行、审批与搜索响应做形状校验和条目清洗，畸形响应报 `BAD_RESPONSE` 而不是让调用方在属性访问上崩溃。
- **启动链与刷新隔离**（`App.tsx`、`src/host/agendaSource.ts`）：启动初始化异常不再静默中断，改为顶部横幅说明；日程刷新失败保留上一次已显示的数据并继续加载计时/专注/插件等其他域；日程嵌套数组/对象字段（附件、详情、得分、训练动作组等）全部容错读取。
- **断网后自动重连**（`src/lib/reconnect.ts`、`App.tsx`）：连接中断自动降级本机后按 3/8/15/30/60 秒退避最多重试 5 次，恢复后 Toast 提示并完成同步；达到上限或用户选择「仅本机使用」后停止；初始化刷新期间再次掉线不会误报「连接成功」。
- **插件数据清洗**（`src/lib/plugins.ts`、`src/host/local/host.ts`）：服务端/本机快照中的插件对象逐项补默认值并重算 `active`/`slots`/`host_apis`，丢弃无 id 坏条目；畸形插件数据不再拖垮导航、日程过滤与插件页。
- **异步错误兜底**（`App.tsx`）：心率采样/恢复失败只记录日志不打断训练；课表设置、手工课程/考试增删、学期切换、登出等异步动作失败落 Toast，不再产生未处理的 Promise 拒绝。

## [0.15.0] - 2026-12-14

### 新增

- **课表设置页与底部悬浮条**（`src/pages/TimetableSettingsPage.tsx`、`src/pages/timetable/TimetableBottomBar.tsx`，路由 `/timetable/settings`，课表顶栏齿轮进入）：集中管理教务账号（立即同步 / 重新登录 / 两步确认退出并可选清除本地同步数据）、时间校准（-30 ~ +120 分钟，±5 微调与快捷档，显示未校准/推迟/提前并同步偏移节次轴与投影）、学期切换、启动自动同步与自动写入日程开关，以及「从日程移除的课程/考试」计数与恢复。窄屏课表页移除原顶部教务摘要与周次步进，改为底部悬浮行：周次步进胶囊（‹ 第 x/N 周 ›，点中间回本周）+ 周课表 / 考试（带待考数）/ 全部课程分段，切清单视图时整颗收起；窄屏顶栏动作键收成 38pt 紧凑圆键。
- **考试进周课表网格**（`src/pages/timetable/WeekGrid.tsx`、`src/lib/timetable/dates.ts`）：考试按节次轴落在对应日期格内（类型、倒计时、课程名、考场座位/时间），与课程统一冲突分列；周末有考试自动展开 7 列；顶部考试提醒条改为标题旁「本周 N 场考试」徽标。
- **课表投影生命周期**（`src/lib/timetable/types.ts`、`store.ts`、`projection.ts`）：文档新增 `settings` 与 `hiddenProjections`（老文档容错回默认值）；已结束课程/考试按时间自动标 `completed`，用户已了结的 `completed/cancelled` 不被重投影覆盖；日程中删除课表投影会记入抑制名单不再写回，设置页可恢复；启动先本地重投影再按开关后台静默同步，切换学期立即重投影。
- **跑步页定位与地图交互**（`ext/rein-run/src/lib.rs`、`src/host/run.ts`、`runNative.ts`、`src/pages/RunPage.tsx`、`src/components/run/RunMapLibre.tsx`）：新增原生单次定位接口 `request_location/poll_location`（Windows WinRT `Geolocator`、Android `LocationManager` 最近已知位置，其他平台不支持），打开跑步页自动定位并居中地图，原生失败回退 WebView 浏览器定位；「跟随」优先最后轨迹点 / 当前位置 / 主动触发定位并带高亮态；右上角新增 `＋ / －` 缩放键；地图新增当前位置蓝点与精度光晕、拖动/滚轮/双击/捏合缩放、拖动或缩放自动退出跟随。
- **全局底部胶囊提示（Toast）**（`src/components/Toast.tsx`、`App.tsx`）：课表 / 插件 / 专注 / AI / 设置 / 日程 / 课程等 `notice` 统一改走底部悬浮 Toast（info/success/warning/error 语义色点，按时长自动消失、点击收起，避让 Tab Bar、Home Bar、键盘与底部悬浮行），移除各页主内容区堆叠的内联横幅与关闭 ×。
- **运动主页改版与桌面侧栏摘要**（`src/pages/FitnessHome.tsx`、`BodyHeatmap.tsx`、`App.tsx`）：KPI 从 `weekSummary` 解析（时长/组数/容量/跑步 km）、重做周柱状图与「已练 N 天」徽标、快捷入口改带图标/说明的卡片网格（窄屏 2×2、桌面 4 列）、课程行展示动作数/时长与强调色圆形播放键、桌面 `maxWidth: 1080` 居中；桌面左二栏新增 `FitnessSidebarSummary`（近 7 天摘要、开始训练/去跑步、课程模板管理与新建）；运动页工具栏按宽度提供开始训练/去跑步/新建课程（窄屏：历史统计/快速开始）。

### 修复

- **地图脚本加载被 `</script>` 转义破坏**（`src/components/run/RunMapLibre.tsx`）：去掉 `String.raw` 模板，避免 `</script>` 变成 `<\/script>` 让整段地图脚本失效/一直超时；jsdelivr 失败自动回退 unpkg，仍失败转 Canvas 兜底。
- **课表登录/详情/编辑 Sheet**（`src/pages/timetable/TimetableSheets.tsx`）：适配器芯片支持预选并直接展开账号密码表单；窄屏底部 Sheet 用 `detents=["large"]`、`closeOnSwipe` 与显式 grabber 样式修复高度塌缩；登录提交、详情「在日程中查看/删除」、编辑「保存课程/考试」改为底部常驻 footer。

### 变更（界面）

- **窄屏顶栏统一 38pt 圆键**（`src/theme.ts`、`src/components/Toolbar.tsx`、`src/toolbar.ts`）：`METRICS.narrowKey = 38` / `narrowKeyRadius = 19`，`narrowHeadH 60 → 50`，动作键图标 17、左右内边距 10，返回胶囊高 38 可收起文案只留箭头，分段高 38（内部 30），搜索高 30 / 关闭键 30；标题两侧按按钮多的一边等宽留位实现居中，空间不足自动隐藏返回文案。新增验收 `tests/narrow-toolbar-keys.test.tsx`（320/390 宽按钮 38×38 与返回胶囊）及 `tests/shell-align-lines.test.tsx` 的标题居中/不重叠/搜索开关用例。
- **课程列表卡片**（`src/pages/course/CourseListPage.tsx`）：改用 `panelBg` 与随窄屏变化的圆角，播放键换成强调色圆形 `play` 矢量图标（窄屏 42）。
- **底栏不再抖**：右侧那颗圆键以前是「按页面显隐」的搜索键——切到 AI / 运动 / 课表它就消失，
  主胶囊于是变宽，底栏每切一次页面就往两边抖一下。现在它常驻为**主页**（占位页入口），
  底栏几何与页面无关；主胶囊固定 5 槽。
- **搜索搬到日程页顶栏左侧**（`src/toolbar.ts`）：窄屏日程的搜索键在标题左边，新建在右边；
  二级清单页（全部记录 / 历史统计）同样在顶栏左侧，否则底栏那颗键一换就再也搜不到东西。
- **对齐线收成一个值**（`src/theme.ts` `METRICS.gutterNarrow / gutter`）：Tab Bar 左右边距 `12 → 16`、
  常驻输入区 `12 → 16`，页面内容、悬浮工具栏、底栏、输入区、底部悬浮行现在共用同一条竖线。
  运动主页原来在壳给的 16pt 之外又加了一层 `padding: 16`，卡片比工具栏和底栏各窄 16px，已去掉。
- **清单行首标记改成定宽盒子**（`src/components/ListPane.tsx`）：图标 / 连通点 / 来源色点的宽度
  本来各不相同（20 / 8 / 8），同一份清单里有的标题在 46、有的在 14。现在按清单统一留出
  `METRICS.cardIconBox`，每一行的标题都从同一条竖线起排。日程浏览里「时间」那一行也多缩了 4px，一并归位。

## [0.14.0] - 2026-12-14

### 新增

- 课表支持同步桂林电子科技大学和广西科技大学的教务数据，可查看周课表、课程详情和考试倒计时，并在日程中显示课程与考试。

### 修复（心率）

- **训练页的心率卡与抽屉接上数据与回调**（`src/pages/session/StatusPane.tsx`、`src/pages/SessionPage.tsx`）：
  此前只传了 `narrow/open/onOpen/onClose`，于是不管蓝牙桥接层在不在，状态板都显示「未接入」、
  抽屉底部按钮都写着「这个构建未接入蓝牙心率」。0.2.0 的 GitHub 构建上看起来就是「没接入蓝牙心率」，
  实际是属性在传递时全丢了。现在 `samples / liveBpm / state / deviceName / message / summary /
  maxHrBpm / onConnect / onDisconnect` 逐个传入（属性是 getter，保持响应式）。
- **Android 首次扫描会拉起「附近设备」授权**（`ext/rein-ble/src/ble_android.rs`）：清单里声明不等于
  已授权，以前只会返回「需要蓝牙权限」；现在原生侧用 `permissions::request` 弹系统框（后台线程等，
  不堵界面），壳等 1.5 秒自动重试一次，被永久拒绝时提示到系统设置里打开。
- **Windows 的「已连接」按真实链路判断**（`ext/rein-ble/src/ble.rs`）：`connected()` 之前只看自己
  记着的设备，心率带走出范围后会一直显示「实时」；现在问一次 `is_connected()`。
- 桥接层缺失时把原生侧的失败原因带进状态文案（`App.tsx`），不再只剩一句「未接入」。

### 变更（界面）

- **心率视图不再用占位符与空状态**（`src/pages/session/HeartRateView.tsx`）：读数、曲线、区间时长
  各自用 `If` 包起来，没有数据就整块不出现（旧版没读数也摆「— 次/分」「还没有样本」和全 0 的区间表）。
- **连接状态说清楚**：搜索中 / **没找到**（新增 `not-found` 状态）/ 连接中 / 连接失败 各有各的标题、
  说明与按钮文案；「连接最近的心率设备」按钮在搜索与连接时带原生 `spin` 转圈——扫描是同步原生调用，
  JS 会堵住几秒，所以先把状态交给界面再调用。
- 新增验收：`tests/heart-rate-ui.test.tsx`（两种状态入口，钉住「没连上不摆占位符」与五种文案）、
  `tests/session-heart-rate.test.tsx`（从 App 走到训练页打开心率抽屉，钉住状态一路传到底）。

- **玻璃材质改成三档「画面档位」+ 分辨率除数**（`src/lib/glass.ts`、`src/lib/glassRuntime.ts`、
  设置 → 外观）：低 = **不透明底**（`glassSolid`，没有模糊就不能留半透明）、中 = 背景模糊、
  高 = **液态玻璃**（顶部镜面渐变 + 上缘白描边 + 下缘倒角，底色透明度压到 ~0.4）。
  手机默认「低」（保住 `docs/performance.md` §13 的 8 ms 单帧），桌面默认「高」。
  「分辨率除数」1 / 2 / 4 把模糊半径按 1/N 缩小（NSH 只暴露滤镜串，除数作用在模糊核上）。
  光泽按主体色调整（饱和主体掺色相、近白主体换深倒角、近黑主体提亮上缘），
  所有透明度夹在 `[0.06, 0.82]`，由新增的 `tests/glass-material.test.mjs`（22 条）守住。
  画不出背景滤镜时**自动降级为不透明底**，设置页显示降级原因。
  壳里 21 处硬编码的 `glassBg + glassShadow + backdropFilter`（含 7 处写死 `saturate(180%) blur(24px)`、
  绕过了 Android 判定的页面）全部改走统一材质；`theme.glassBlur()` 删除。
- **动作库卡片区按窗口宽度分栏**（`apps/nsh-shell/src/pages/session/ExerciseLibraryView.tsx`）：卡片加 `max-width: 340`，一行几张 = 按「卡片不超过 340」算最少要几列再夹到 2..5——手机宽度仍是两张，900 宽三张、1200 宽四张、1900 宽五张；再宽也不超过 5 张，整块内容按 `maxWidth` 居中。之前固定两列，桌面窗口拉到 1920 时两张卡各 830 宽、中间大片空白。列数由列表块的 `onLayout` 量出来（不读 `windowSize()`，避免整棵子树每帧重建）；`LibrarySectionView.rows` 因此改成 `items`，切行交给视图。新增 `tests/library-grid-ui.test.tsx` + `tests/library-grid-entry.tsx` 验收 2/3/4/5 张与 340 封顶。

## [0.2.0] - 2026-12-14

### 新增

- **离线优先：全功能本地完整可用，服务端同步变为可选附加能力**
  - **本机训练引擎**（`src/host/local/training.ts`）：本地实现 39 肌群 / 10 大肌群热力图（MEV/MAV/MRV）、Epley/Brzycki e1RM 重量建议、同肌群器械迁移与单次训练三重得分。
  - **本机 AI 助手**（`src/host/local/ai.ts`）：支持本机持久化会话/消息/记忆/自动放行、模型服务商 CRUD 与 LobeHub `model_list` 解析、直连本地 Ollama/vLLM 或 OpenAI 兼容 API、6 项本地工具调用与审批卡、全文搜索与每日 `Reflect`，以及零配置离线助手。
  - **本机插件管理与全量导出**（`src/host/local/host.ts`）：内置与自定义插件的开关、配置、能力授权、安装卸载与 Host API 鉴权全部持久化在 `rein.local.v1`；NDJSON 导出自动脱敏 API Key，零明文泄露。
  - **写穿透容错与「仅本机使用」模式**（`src/host/resilient.ts`、`serverProfiles.ts`、`SettingsPage.tsx`）：在线读写镜像入本机，中途断网自动无缝回退并标脏；设置页提供「断开并仅本机使用」与「连接并同步 / 立即同步」。
- **应用内版本更新监听与弹窗提醒**（`src/lib/appVersion.ts`、`src/lib/appUpdate.ts`、`src/components/UpdateDialog.tsx`）
  - 启动检查 + 30 分钟后台轮询 + 窗口回到前台按冷却自动监听 GitHub Releases 最新正式版，并按平台（Windows 安装包 / Android APK / 发布页）匹配下载链接。
  - 实现「同一新版本最多允许忽略 1 次」持久化策略（`rein.update.state.v1`）：首次弹出提供「忽略本次更新（剩 1 次）」，再次提醒时隐藏忽略/关闭入口并禁止蒙层与 `Esc` 绕过；离线时自动检查保持静默不打扰；设置页新增「版本与更新」卡片支持手动检查。
  - `scripts/release-version.mjs` 纳入 `src/lib/appVersion.ts` 同步校验与一键升版。
- **系统预设训练课程**（`src/data/coursePresets.ts`）：内置推日 / 肩臂日 / 拉日 / 肩日 / 腿日只读预设，可直接整份开练或复制为个人课程。

### 变更（行为）

- **动作演示动画默认启用**：`apps/nsh-shell/src/data/exerciseMedia.ts` 新增「本地已同步资产」这一层
  （`setLocalExerciseMedia` / `localAssetExerciseMediaUrl`，来源 `local`）。同步过
  `assets/exercises/` 之后，`src/lib/exerciseMedia.ts` 的启动探针先用三个部位各一条 **GIF** 实测
  `asset:/assets/exercises/…` 能不能读：读到就走本地（离线、零网络、进动作库/训练状态板直接播动画），
  读不到再退回远程 raw + NSH 图片磁盘缓存；打包后文件不随包发出，探针失败自动回退，行为不变。
- 探测顺序因此变成「包内清单 → 本地同步资产 → 远程」；`exerciseMediaSource` 多一个 `"local"`，
  占位处的「重试」会重跑同一套顺序。`tests/exercise-media.test.mjs` 补三条本地层用例。

### 修复

- 修复本机番茄钟缩短末颗误标「中止」与兜底排程显示「0 分钟排 4 颗」的问题，与 Rust 领域层对齐。
- 修复启动已处于本机模式时后台探测失败触发多余全量重绘、打断移动端底栏手势的问题。

## [0.1.0] - 2026-12-13

首个发布：Rein v3 的框架 / SDK 与三端壳骨架。发布口径以 [`docs/release-readiness.md`](docs/release-readiness.md) 为准（L1 可发预发布，L2 服务端与 L3 三端仍不可发布）。

### 新增

**日程详情插槽与来源绑定（2026-12-13）**
- `rein-domain`：`AgendaItem` 增加 `location`、`attachments[]`、`check_in`、`detail`（插件插槽）、`sync_mode`；新增 `AgendaAttachment` / `AgendaCheckIn` / `AgendaDetail` / `AgendaDetailField` / `AgendaDetailLink` / `AgendaSyncMode` 与 `effective_sync_mode` / `business_fields_writable` / `annotations_writable`。字段带 `serde(default, skip_serializing_if)`，老事件载荷形状不变；域校验覆盖位置长度、附件数量/重名/URI、打卡目标 1..=999、插槽字段数量与长度。
- `apps/server`：`GET /v1/agenda` 的 `item_view` 输出位置、附件、打卡、插件插槽与生效归属；写入口 `POST /v1/agenda` 接受这些字段并纳入 PATCH 合并（新增 `ProvidedFields.location/attachments/check_in/detail/sync_mode/recurrence/series_id/related_item_id`），`diagnose_shape` 为每种坏形状给出可执行原因。
- `v2-import`：课程不再把教室拼进标题，改写 `location` 与 `detail.summary`（学期第 N 周）；导入条目显式声明 `sync_mode = shared`。
- `apps/nsh-shell`：详情面板重做成「头 + 详情卡 + 操作区」：位置 / 重复 / 打卡（进度条 + 一键打卡）/ 备注 / 附件（名称 · 大小 · 打开）/ 插件插槽字段 / 来源与绑定（打开来源、深链、只读说明）。编辑表单新增位置、重复（不重复 / 每天 / 工作日 / 每周 + 星期选择 + 间隔 + 截止）、打卡（开关 + 目标次数）、附件（增删 + 名称 + 地址）；插件投影的业务字段换成只读行并说明原因，注解字段仍可改。
- 新增纯函数模块 `src/lib/agendaRecurrence.ts`（草稿 ↔ 线上规则 ↔ 人话说明）与 `src/lib/agendaBinding.ts`（归属推导、大小格式化、短 ID）；`App.tsx` 增加打卡处理器与「打开来源」处理器，写请求统一由 `agendaWriteBody` 生成，绑定三段（`source_plugin` / `source_entity_id` / `series_id`）原样回写。
- 图标补充 `pin` / `repeat` / `clip` / `note` / `link` / `hand`。
- 文档：[`docs/design/agenda-item-slots.md`](docs/design/agenda-item-slots.md) 说明插槽结构、三种归属、写回流程与插件接入清单。
- 测试：`tests/agenda-detail-sheet.test.tsx`（5 条界面用例）、`tests/agenda-recurrence.test.mjs`、`tests/agenda-binding.test.mjs`、`apps/server/tests/agenda_write.rs` 22–24、`apps/server/tests/agenda_patch.rs` 插槽保留用例。

**跑步**
- `crates/run-engine`：从 v2 `model.rs::spec` 移植的 GPS 闸门/断档/自动暂停/配速引擎（V1–V21 向量保留）+ 分段/爬升/ACSM 结算。
- `rein-domain`：`RunSummary`/`RunSplit`/`RunTrackRef`/`RunGoal`；`WorkoutDetail.run`（轨迹点不进日程）。
- `rein-training-score`：`WorkoutRecord::from_run`，配速→强度→有氧等效组；跑步进入训练负荷。
- 服务端：`workout.run` 原样返回；run-only 条目不再伪造 0 分力量评分。
- 壳：`RunPage`（准备/运行/暂停/结算）、心率接入、MapLibre/OpenFreeMap 地图（失败自动回 Canvas 兜底）、回放源、`运动` 入口；跑步与力量训练统计分流。
- 关闭守卫：`closeGuard` 注册表 + 弹窗；Windows 窗口关闭/退出先列任务，`停止并保存` 成功才退出。
- 轨迹跨设备：`PUT/GET /v1/run-tracks/{id}`（账号隔离、原子覆盖、8MB/50k 点上限）+ 保存时上传 + 日程点开 `RunDetail` 按需拉取。
- 原生：`ext/rein-run` nshm（引擎/轨迹/结算）+ Windows `Geolocator` + Android `LocationManager`；启动时自动挂到 `__REIN_RUN__`；stable 1.100.1 已满足 1.97。
- `ext/rein-run` nshm：Windows `Geolocator` 真机定位、引擎/轨迹/结算、TSX `RunBridge` 适配；应用目录使用 `nightly-2026-05-22`（1.97）工具链。

**存取层**
- `rein-domain`：`Task`/`TaskStatus` 与状态机、任务到日程的幂等投影；`TimeInterval`/`Conflict`/`FreeBusy`/`ReminderPlan`/`AutoScheduleSuggestion`（相邻不算冲突、忽略全天、不改输入且确定性）。
- `rein-storage`：`TaskRepository`、`RunRepository`、`ConversationRepository`、`MessageRepository`；`PendingOp` 增加 `expected_revision`/`correlation_id`；`append_message_with_pending` 提供消息与 outbox 的原子写。
- `rein-storage-sqlite`：迁移 **v4**（outbox 并发元数据）、**v5**（`tasks`）、**v6**（`runs`）、**v7**（`conversations`/`messages`）；`apply_event` 支持 `timer.changed`、`run.*`、`message.created`；改期换键时按 `last_projection_key` 删除旧投影。

**客户端**
- `rein-client-core`：`TimerService`（六种命令 + `timer.changed` outbox + ACK 回滚）；`ConversationService`（消息发送、`seq=0` 未确认、`Rejected` 先于 apply）；`RunTracker`（`run.*` 投影、`resume_text` 续接）。

**服务端**
- `rein-server-core`：`CommandPolicy`（kind + 流级 + payload 最小形状；拒绝发生在分配 `seq` 之前）；`agenda:`/`conv:` 流归属校验；`RunPublisher`。
- `rein-server-sync`：分页补发、保留窗口、`SnapshotRequired`、`BoundedMailbox`（Critical 不丢 / Delta 合并并标记重同步 / Normal 丢弃标记需快照）、`Hub` 扇出（入队与唤醒同锁）、`ConversationPort` 归属表。
- `apps/server`：`ticket` 握手认证（`?ticket=`）、`insecure-dev` 回环绑定保护、订阅严格三分支、`POST /v1/conversations`、`POST /v1/runs`（dev 回显）、`GET /v1/runs/{id}`。

**其他**
- **心率接入（新）**：`rein-domain` 增加心率样本/摘要/五档区间/时间加权统计、断档与接触丢失处理、`v1` 线格式与下采样；`WorkoutDetail.heart_rate` 为可选摘要（不写时不出现键）。`apps/nsh-shell` 增加记录器（`nsh/storage`，15 秒批量落盘、保留 30 场、启动恢复半场）、Canvas 折线图（断档断开、尖峰保留）、训练页心率卡片/抽屉接实时读数与区间时长；训练结束把摘要随 `workout.heart_rate` 提交。新增 `apps/nsh-shell/ext/rein-ble`（nshm）：GATT `0x2A37` 解析、统计、每场 CSV 落盘、btleplug 扫描/连接/订阅，导出面因 rustc 1.96（nsh 0.8.1 需 1.97）暂未启用。方案与限制见 `docs/adr/0003-heart-rate-ble.md`、`docs/design/heart-rate.md`。
- `apps/nsh-shell`：健身历史统计（`/fitness/stats`，健身页的第二个二级入口）。复用日程页的 `PeriodSwitch` / `AgendaPager` / 月历网格与共享卡片，提供**日 / 周 / 月 / 年 / 总**五个视角：每个视角的 KPI 带「较上期 +12% / 上期无记录 / 与上期持平」四种态；年与总视图给单次最大容量、最长一次、最长连续天数与首练；图表标题旁标明柱高归一方式，页面底部写明数据口径。数据走 `demo/fitnessStats.ts` 的纯函数（热身组不计、容量 = 重量 × 次数、单侧 ×2），与健身主页同一口径。
- `apps/nsh-shell` 日程「浏览」改成左二栏的虚拟列表（仅桌面）：打开时列表顶部是今天，往上滑是历史、往下滑是未来；时间跳转器 `< 12月13日~19日 >` 按周前后跳（跨月才把第二个月写全），右侧「今天」一键回到今天；桌面端它在浏览标题行的右边，窄屏仍浮在右下角并放大到 40pt 点击区（26pt 手机上按不准）。列表用原生虚拟化的 `List`：视图模型只给「今天前后各一年」的日期轴与按需投影函数，卡片只为视口附近的行生成（按日期缓存）；隐藏滚动条，状态交给内容与跳转器；打开后有一次有限次数的对齐补跳，避免 `estimatedItemSize` 让真实卡片（一天好几条）落偏。窄屏入口不变（仍是五个视角），同一份列表占满内容区、跳转器抬到底部浮层之上；`list/card` 切换随虚拟列表退场。`tests/agenda-narrow-views.test.tsx` 覆盖今天置顶、按周跳与切视角不回跳。
- `apps/nsh-shell/src/lib/systemBars.ts`：系统栏与安全区的唯一口径（`statusBarSlot`/`homeBarSlot`/`showMockStatusBar`/`realTopInset`/`sideInsets`/`keyboardLift`），页面不再各自算一遍。
- 动作库滚动性能（真机 120 Hz 实测）：卡片区改用原生虚拟化的 `List`（分组标题粘顶、两列一行、单元格复用）；`theme.glassBlur()` 在 Android 上关掉 `backdropFilter`；沉浸浮层盖住时把 `<AppShell>` 设为 `display: none`（`visibility: hidden` 会破坏命中测试，长按拖动会失灵）。滚动单帧 32 ms → 8 ms（p90 9 ms），要帧间隔 8.4 ms。见 `docs/performance.md` §13。
- 组间休息时状态板中间的两张卡（重量 / 次数）换成**休息倒计时**与**下一组建议**（动作、组号、重量 × 次数）；
  数据来自新增的纯函数 `lib/sessionMachine.restPreview()`，跨动作休息时也能算出下一组。
- 状态板右下角的「动作详情」卡改成循环演示：卡里只放 GIF（`objectFit: contain`），文字留在抽屉里；
  状态板显示某动作时用 `Image.prefetch` 预取它的动画，点开详情不用再等下载。占位不再写「轻点下载」。
- 沉浸页动作名不再提前换行：`Text` 的 `width: "100%"` 包进一层满宽 `View` 才生效，并去掉
  `letterSpacing: -0.5`（它让中文断行测量偏窄）。
- 动作库左栏改成「部位 → 肌群」折叠树（`ExerciseLibraryView` + `demo/session.ts`）：部位是文件夹（带条数），点开才列出该部位下的细分肌群；去掉原来的「部位横排」，避免默认落在胸部时看起来只有胸的肌群。`tests/library-tree.test.tsx` 覆盖展开 / 收起 / 选中。
- `apps/nsh-shell/src/data/exerciseMedia.ts`：动作媒体三层来源（包内资产 → 远程按需 + NSH 图片磁盘缓存 → 无），`setExerciseMediaBase` 支持 embedding 换自建镜像；探测改为「来源可用才加载」，失败可重试。
- `scripts/build-exercise-media-bundle.mjs`：生成包内媒体清单（`--all` 2648 个 import / `--images-only` / `--limit` / `--ids` / `--clear`），`nsh package` 只打包被 import 的资产这件事由此变成显式选择。
- `scripts/evaluate-media-recode.mjs`：GIF → 动画 WebP 的体积评估（实测 128.7 MB → 约 43 MB，35%）。
- `scripts/build-android-apk.mjs`：Android 打包入口，固定包名 `com.gozaoo.rein.v3`，从 `secrets/android/keystore.properties` 读签名，打印产物路径与 SHA-256。
- `docs/verification/2026-12-12-android-apk-and-system-bars.md`：模拟器范围内的出包、签名、安装、状态栏/手势条/键盘让位验证记录。
- `rein-identity`（新 crate）：设备记录、注册表、会话票据、能力协商、账号目录约定。
- `rein-agent-core`：`RunWorker` + `ModelClient`、`DeltaCoalescer`、`MemoryIndex` 检索/更正/遗忘。
- `rein-plugin-host`：插件包完整性与路径校验（哈希/路径穿越/Windows 保留名/体积上限）。

### 变更（行为）

- 训练沉浸页加了宽屏版式：横屏 / 平板 / 桌面改成左右分栏（左栏信息区：动作与组进度、参考重量、心率、动作详情、状态板⇄编辑页；右栏操控区：当前组计时、重量、次数、更多·跳过·下一步）。竖屏仍是单栏。横屏窗口只有 ~360–410pt 高，原来底部三层浮窗会把内容压掉一半（见 `docs/design/workout-immersive.md` §2.1）。
- `CommandPolicy` 从「前缀放行」收紧为「流级 + 账号归属」；`timer:` 必须精确 `timer:main`。
- 订阅 `cursor` 语义：只有 `state == ready` 才可采纳 `cursor`；`resync_required` 时必须重新取快照或从流头订阅。
- `SyncSession::on_subscriptions_ready` 新增带 `ReadyState` 的版本；`resync_required` 不再落回 `Ready`。
- `MemoryIndex::insert` 对跨账号重复 id 统一返回 `MemoryNotFound`（防跨账号探测）。
- 动作库卡片：**整张卡都是「看要点」的按钮**（`library-points-<id>`），只有右下角的加号例外；「查看动作要点」改成「查看要点」，去掉左上角「讲解」角标。
- 加号的命中区放大一圈（视觉 30pt → 按压区 44pt；已选块横条 28 → 40），减少「点下去没反应」。
- 动作库卡片在视口里才播 GIF：`List.onViewableItemsChange` + `ExerciseMedia` 的 `poster` / `play`，露出两成且停住 120 ms 才算「看得见」，同时预取进图片缓存。
- GIF 节奏修正（`scripts/gif-timing.mjs` + `scripts/normalize-gif-timing.mjs`）：官方素材每个循环只有 1 s 在动（10 帧 × 100 ms）+ 2 s 定格，一次下放 0.5 s。现在把 `< 500 ms` 的运动帧统一抬到 **200 ms**、定格帧原样保留（中位循环 3.0 s → 4.0 s，一次动作 2 s）。只改延时字节：像素、帧数、文件大小都不变，幂等；`sync-exercise-media.mjs` 每次写入媒体后自动跑。
- 抽屉统一成同一个组件（`src/components/Drawer.tsx`）：纯色淡灰底 + 层级投影（不再用半透明玻璃），顶部拖动条可拖（拖过 28% 高度或甩一把关闭）。覆盖动作详情、心率、详情浮层、安排专注四处。
- 动作库首屏：包内媒体时跳过三张图的网络探测；行拍平改 `computed`；静帧 `fadeDuration: 0`（见 `docs/performance.md` §14）。

### 修复

- Android 状态栏被画两遍：壳自绘 44pt 假状态栏与系统状态栏叠在一起（系统画栏的平台不再自绘，改为让出 `safeArea().top`）。
- 玻璃 Tab 条与底部横条重叠：胶囊底边压进手势区，且壳自绘的假 home 条与系统横条并存（浮层统一按 `safeArea().bottom` 上移，手机不再自绘 home 条）。
- 软键盘盖住 AI 输入框：edge-to-edge 下 `adjustResize` 不缩窗口，改按 `keyboardFrame()` 让位，会话区随键盘收缩并用 `maintainVisibleContentPosition` 保持贴底。
- 深色模式状态栏图标不跟随：`nsh.json` 增加 `statusBar.foreground=auto`，并补 `capabilities.statusBar`（缺这条运行时只 warn 并忽略设置）。
- 顶部空出一整条：状态栏让位被重复计算（根节点一次 + 工具栏/内容偏移一次）。
- 训练沉浸页浮层（动作库、抽屉、底部浮窗）压到状态栏与手势条上：`position:absolute` 子元素按父节点 border box 定位，父节点的 padding 对它们不生效（改为「外层铺满 + 内层安全区盒子做定位参照」）。
- 网关 `subscribe`/`resume` 在 `cursor >= 高水位` 时直接回 `ready`，导致客户端 cursor 永久卡死（改为严格三分支）。
- `CommandService` 无 kind 白名单，任意命令可写入客户端无法投影的事件并使该流永久不可用。
- 会话账号来自客户端自报，订阅可读取任意账号历史事件（新增 `ticket` 握手与归属校验）。
- 番茄钟 `Rejected` 用 `revision` 相等判断，跨设备碰撞会误删权威快照（改为整份文档等价 + `updated_by`）。
- 日程 `Rejected` 先应用内嵌事件再撤销，造成 cursor 已越过而投影被删的永久空洞（拒绝分支提前）。
- `replay` 只校验首条事件，页内中段空洞被当成完整补发。
- delta 合并制造 `seq` 空洞却报告干净扇出（合并同时标记需重同步）。
- `drain_mailbox` 按整会话清队列，跨频道静默丢事件（改为按频道粒度）。
- 下发补不齐缺口的过期快照，造成无限重同步循环。
- `with_backend_mut` 在 `f` panic 后丢失后端，进程继续用空后端服务。

### 已知限制

见 [`docs/release-readiness.md`](docs/release-readiness.md)。要点：无 TLS、无 PostgreSQL、服务端重启即丢、默认仍是 `insecure-dev`、AI Run 端点是 dev 回显、**Android 仅模拟器验证（真机未验证）**、Windows/macOS 端未实测。

### 发布就绪（L2，代码层）

- `REIN_ENV=production` 强制 `ticket` + 64 位十六进制密钥 + 禁自助注册 + 覆盖开关失效，任一不满足拒绝启动（子进程实测 5 组配置）。
- `GET /metrics`：命令结果、策略拒绝、补发页、Run 生命周期、会话队列深度、uptime（Prometheus 文本，无新依赖）。
- 按账号写命令令牌桶：默认 20/s、突发 40，`REIN_WRITE_RATE_LIMIT` 可调，非法值拒绝启动；超限 `RATE_LIMITED` 且**不占 seq**。
- 结构化审计日志（`audit = true`）：限流、策略拒绝、归属失败、票据缺失/无效（WS 与 HTTP 两个入口）。
- `rein-plugin-host`：插件包完整性与路径校验（SHA-256、路径穿越、Windows 保留名、体积上限）。
- `rein-identity`：`DeviceSnapshot` 持久化格式（显式版本、稳定导出、坏记录跳过、跨账号不夺号）。
- `rein-agent-core`：`EchoModel`（确定性 dev 模型，按 `char` 切块，可驱动 `RunWorker`）。
- `POST /v1/runs` 改为「同步落 `run.started` + 异步 `RunWorker` 生成 + 逐条 `fanout`」；`GET /v1/runs/{id}` 支持 `after_seq`/`limit` 与状态推导。

### 仍未实现（后续版本）

TLS、PostgreSQL/`UnitOfWork`、服务端崩溃恢复、设备快照的文件读写与启动加载、追踪导出与告警、设备/插件维度配额、插件公钥签名与沙箱、三端渲染与真机验收。
