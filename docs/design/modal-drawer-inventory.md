# 模态窗口与抽屉清点 / 统一记录

日期：2027-01-01。范围：`apps/nsh-shell` 全程序（`src/` + `App.tsx`）。
目标：把同一交互语言的多套实现收敛到唯一原语，并按 **Apple iOS 27 UI Kit**（窄屏）
与 **Apple macOS 27 UI Kit**（桌面）两份规范打磨；最后清理废弃产物。

## 1. 统一后的原语（唯一入口）

| 交互语言 | 唯一原语 | 宿主 / 入口 | 规格 |
| --- | --- | --- | --- |
| 工作表 / 抽屉 | `IosSheet`（`src/ui/ios27/Sheet.tsx`，标题栏/抓手在 `SheetChrome.tsx`） | 根级用 `FloatingSheet`（自动包 `<Overlay>`）；沉浸页内直接挂 `IosSheet` | 窄屏：`medium`/`inspector` 内缩 8pt r=34 液态玻璃，`large` 贴底全宽 r=38 实底；桌面：居中卡片（macOS 27：r=26、15/11pt 排版、24pt 控件）。统一 60×4 抓手、下拉关闭、返回/主操作/关闭键、footer 插槽、叠层缩放栈 |
| 确认 / 警告弹窗 | `IosAlert`（`src/ui/ios27/Alert.tsx`） | 根级用 `AlertDialog`（包 `<Overlay>`，压在 Sheet 之上）；业务包装 `FocusConfirmDialog` / `CloseGuardDialog` / `UpdateDialog` | 窄屏 iOS 27（300pt / r=34 / 48pt 键）；桌面 macOS 27（260pt / r=26 / 28pt 键 / 13pt 排版） |
| 动作表 | `IosActionSheet` | `AttachmentSheet` 等 | 窄屏底部玻璃浮卡；桌面居中对话框形态（macOS 27 度量） |
| 菜单 | `IosMenu` | Tab Bar 更多、SessionPage 更多、EditPane 菜单、消息右键/长按菜单 | 手机 250pt / r=32 / 42pt 行；桌面 macOS 27 244pt / r=12 / 24pt 行 / 悬停 `#0069f9` |
| 气泡 | `IosPopover` | `Panels.Inspector` 桌面、`DateField` 日历 | iOS 13pt / macOS 20pt 圆角，可带箭头 / `density="macos"` |
| 全屏媒体预览 | `RootModal` | `AttachmentFullscreenPreview` | 仅此一处（全屏深色遮罩，不是 Sheet） |
| 地图多档位常驻抽屉 | `RunDrawer` | 跑步页 | 专用三档物理（peek/medium/expanded）保留；外观度量已对齐 IosSheet（r=34、60×4 抓手） |
| 常驻左二栏 | `FocusPlanSheet variant="column"` | 番茄钟桌面 | 跟随布局的常驻面板，不是浮层 |

## 2. 清点与迁移

### 2.1 从 `nsh/base Sheet` 迁到 `FloatingSheet` / `IosSheet`

| 组件 | 原实现 | 现实现 |
| --- | --- | --- |
| `pages/agenda/ItemSheet/index.tsx` | `nsh/base Sheet`（`side=bottom/right`、自定义 header/close） | `FloatingSheet`；查看 `medium`、编辑/新建 `large` + `fill`；footer 仍由 `ViewActions` 提供；桌面居中卡片宽 420 |
| `pages/timetable/TimetableSheets/login.tsx` | `nsh/base Sheet` + 自绘 header/close | `FloatingSheet`（标题/副题由 IosSheet 画，footer 为 `LoginSubmitBar`，窄屏 `fill`） |
| `pages/timetable/TimetableSheets/detail.tsx` | 同上 | `FloatingSheet`（标题「课程详情 / 考试详情」，footer 为底部动作条，窄屏 `fill`） |
| `pages/timetable/TimetableSheets/editor.tsx` | 同上 | `FloatingSheet`（标题「添加课程 / 添加考试」，footer 为保存按钮，窄屏 `fill`） |

### 2.2 手绘底部抽屉 / 浮层迁到 `IosSheet` / `IosPopover`

| 组件 | 原实现 | 现实现 |
| --- | --- | --- |
| `pages/session/HeartRateView.tsx` `HeartRateSheet` | `Drawer` 手绘：`sheetSurface` + `createDrawerDrag` + 自绘 header/close + `presence` | `IosSheet placement="bottom"`、`backdrop={false}`、`insetRight`、`respectSafeArea={false}`；状态/转圈走 header 副题与 `headerTrailing`；保留 `sheet-heart-close` |
| `pages/session/ExerciseDetailView.tsx` `ExerciseDetailSheet` | 同上 | `IosSheet placement="bottom"`；标题/英文名走 header；保留 `sheet-detail-close` |
| `pages/session/ExerciseLibraryView.tsx` 已选动作抽屉 | 手绘遮罩 + `sheetSurface` + 自绘 header | `IosSheet placement="bottom"`；保留 `library-preview-close` |
| `components/FocusPlanSheet.tsx`（`variant="sheet"`） | `GlassSurface` 手绘面板 + 手写抓手/关闭 + `presence` | `IosSheet placement="bottom"`、`footer` 为底栏；`variant="column"` 保留常驻栏 |
| `components/run/RunToolsSheet.tsx` | 手绘遮罩 + `sheetSurface` + `DrawerGrabber` + 自绘 header/back/close | `IosSheet placement="bottom"`、`leadingAction` 返回键、`footer` 无；保留 `run-tools-back/close/grabber` |
| `components/Panels.tsx` `Inspector` | 手绘窄屏抽屉 + 桌面卡片 | 窄屏 `IosSheet`；桌面 `IosPopover density="macos"`（右 16 / 下 16，宽 340） |

### 2.3 对话框 / 菜单 / 动作表

| 位置 | 原实现 | 现实现 |
| --- | --- | --- |
| `App.tsx` 删除/忽略日程确认 | `nsh/base AlertDialog.show`（系统弹窗 / 原生 actionSheet） | 应用内 `AlertDialog`（IosAlert + 根级 Overlay）；状态 `agendaDeleteConfirm`；标题/按钮/危险角色与记忆/服务商删除一致 |
| `components/chat/MessageActions.tsx` 删除确认 | 自定义 `FloatingSheet` + 手写按钮 | `AlertDialog`（IosAlert，危险操作）；`message-delete-dialog` |
| `components/chat/MessageActions.tsx` 消息菜单 | `nsh/base Menu` | `IosMenu fixed` + `resolveMenuAnchor` 测量触发气泡（手机 phone / 桌面 compact macOS 27） |
| `pages/SessionPage.tsx` 更多操作 | 自绘 `floating()` 菜单 + `presence` | `IosMenu`（与 TabBar 更多面板同一份） |
| `components/chat/AttachmentSheet.tsx` | `FloatingSheet` 列表 | `IosActionSheet`（带图标/描述/取消键；桌面居中对话框形态） |
| `components/AlertDialog.tsx` | 页面内绝对定位 `IosAlert`（会被 Sheet/滚动容器遮挡） | 根级 `<Overlay>` 宿主，保证从消息气泡/Sheet 里打开也压在最上层，并保留退场动画 |
| `components/chat/MessageActions.tsx` 编辑消息 | `FloatingSheet` + 自绘 footer 按钮 | 保留 `FloatingSheet`（表单 Sheet），按钮已走 `IosButton` |

### 2.4 明确保留的专用形态

| 组件 | 原因 |
| --- | --- |
| `components/run/RunDrawer.tsx` | 跑步页地图上的三档常驻抽屉（peek/medium/expanded 弹簧吸附 + 底部常驻操控栏），不是模态；保留专用物理，只把圆角与抓手对齐 IosSheet 度量 |
| `components/FocusPlanSheet.tsx` `variant="column"` | 桌面左二栏常驻面板，跟随布局，不参与浮层栈 |
| `components/RootModal.tsx` | 全屏媒体预览（非 Sheet / 非对话框） |
| `pages/session/SessionCueOverlay.tsx` | 非阻塞全屏提示层（`pointerEvents: none`），不是模态 |
| `components/FocusImmersive.tsx` | 专注沉浸整屏（非模态窗口） |
| `components/Toast.tsx` / `Tooltip.tsx` | 非阻塞提示，不是模态 |

## 3. 清理的废旧产物

- 删除 `src/components/SettingsOverlay.tsx`（未被引用的第二套桌面设置浮层）。
- 删除 `DrawerGrabber`（`components/Drawer.tsx`）与 `sheetGrabberStyle`（`ui/surfaces.ts`）：原生 `nsh/base Sheet` 与手绘抽屉收口后已无调用方。
- `components/Drawer.tsx` 只保留 `createDrawerDrag()`（IosSheet + RunDrawer 共用）与 `sheetSurface()` 导出（RunDrawer 专用）。
- 移除 `src/` 与 `App.tsx` 中所有 `nsh/base` 的 `Sheet` / `AlertDialog` / `Menu` 导入（`Input` / `RichEditor` / `TextView` / `TimeField` 等非浮层控件保留）。
- `ItemSheet` / 课表三个 Sheet 的重复自绘 header、关闭键、遮罩、面板底样式全部删除。

## 4. 两份 Apple 设计规范落地要点

- **iOS 27**：Sheet 的 `medium`/`inspector`/`large`、60×4 抓手、44pt 关闭键命中区（34pt 视觉 + hitSlop）、
  Alert 300/r=34/48 键、Action Sheet r=34/48 胶囊键、Menu 250/r=32/42 行、Popover r=13。
- **macOS 27**：Alert 260/r=26/28 键/13pt 排版；Sheet 桌面居中卡片 r=26、`MACOS27_TYPE.title3Emphasized` 标题 +
  `subheadline` 副题、24pt 圆角矩形按钮（`MACOS27_CONTROL_SIZES.regular`）；Menu 244/r=12/24 行/`#0069f9` 悬停；
  Popover r=20 / `popoverBg` 材质；Action Sheet 桌面走居中对话框形态。
- 所有 Sheet / Dialog 的遮罩、玻璃面、层级、进出场继续走统一的 `GlassSurface` / `createPresence` /
  `createDrawerDrag`，并在 `reduceMotion()` 下直接落位。

## 5. 逐屏视觉验收与交互修复

用真实 Windows 宿主（`nsh test --target windows`）与无头引擎逐一打开后台页，发现并修复：

1. **桌面居中卡片正文消失**（`AgendaItemSheet` 查看/编辑、`TimetableLoginSheet`、`TimetableEditorSheet`、
   `TimetableDetailSheet`）：内容根 / Scroll 用了 `flex: 1`（`flex-basis: 0`）或 `class="flex-1"`，
   在 auto 高度面板里高度算成 0，只剩标题栏与底部按钮。统一改为 `flexGrow: 1, flexShrink: 1, minHeight: 0`
   并去掉 `class="flex-1"` 的 basis 覆盖；已在桌面/窄屏视觉截图与布局断言中确认正文可见、不被裁切。
2. **安全区双重让位**：`IosSheet` 窄屏 `large` 已在面板底部加 `homeBarSlot()`，`ModelPickerSheet`、
   `ModelEditSheet`、`AgendaItemSheet` footer、`TimetableLogin` footer 又补了一遍 → 去掉调用方重复补齐，
   只保留 `IosSheet` 一处。
3. **`RunToolsSheet` 固定 82%/86% 高度导致内容很短时大面积空白** → 改为 `maxHeight` 上限、按内容自适应，
   内容超出时才在内部滚动。
4. **HIG 模态化 / 可关闭性**：直接挂载的 `IosSheet`（FocusPlan、RunTools、HeartRate、ExerciseDetail、
   动作库已选、Inspector 窄屏）、`IosAlert`、`IosMenu`、`IosPopover` 没有根级 `Overlay`，桌面 Escape /
   Android 返回键无法关闭。新增 `ui/ios27/modalDismiss.ts`（`keymap.bind("escape")` + `BackHandler.on("press")`），
   并在 `IosActionSheet` 外包根级 `<Overlay onCancel>`；`IosMenu` / `IosPopover` 共享同一取消通道。
   确认 `app.back()` / `keyboard.press("escape")` 能逐层关闭最上层浮层，且不误触底层页面。
   按 HIG 警告框需明确选择：`AlertDialog` 默认 `closeOnBackdrop={false}`，点背景不再误关破坏性确认。
5. **Sheet 底栏自定义背景 / 手绘按钮溢出圆角**：课表详情/编辑/登录、日程操作区、专注计划等底栏曾各自铺
   `backgroundColor: panelBg` 全宽实底并写死按钮高度/圆角，桌面圆角卡片下底栏会以直角戳出面板。新增
   `SheetFooter`（透明底 + 顶部发丝线 + 统一内边距），`IosSheet` 面板内部再套一层与面板同圆角的
   `overflow: hidden` 裁剪容器（不影响外层玻璃投影）；底栏按钮统一为标准 `AppleButton` / `IosButton`
   （不覆盖高度/圆角），课表详情底栏改用自适应 `AppleButton`。截图复核圆角/底栏不再溢出。
6. **视觉复核确认保留**：`HeartRateSheet` / `ExerciseDetailSheet` 保持非模态（`backdrop={false}`，分栏里右栏
   继续可操作），其余任务型 Sheet 走模态遮罩；Alert 只用于破坏性确认与关键提示；AttachmentSheet 走动作表。
   按 HIG「避免无必要模态化」，没有把常驻信息面板改成模态；`RunDrawer` 等常驻特殊抽屉保持非模态。

## 6. 守门

- `tests/modal-drawer-consistency.test.mjs`：禁止回退到 `nsh/base` 的 `Sheet`/`AlertDialog`/`Menu`、
  禁止重新引入 `SettingsOverlay`/`DrawerGrabber`/`sheetGrabberStyle`，并校验每个浮层都委托到统一原语。
- `tests/ios27-ui-kit.test.mjs`、`tests/apple-hig-adoption.test.mjs`、`tests/macos27-ui-kit.test.mjs`：
  UI Kit 导出、委托链、触控目标、材质与 macOS 27 覆盖率。
- UI 验收测试：`agenda-sheet`、`timetable-ui`、`session-ui`、`heart-rate-ui`、`timer-plan-sheet`、
  `run-tools-ui`、`run-ui`、`run-app-ui`、`menu-surfaces-ui`、`modal-sheets-ui`、`ai-model-picker`、
  `ai-dock-and-mobile-settings`、`ai-control-center`、`ai-stage-flow`、`app-update-ui`、`close-guard-ui`。
  其中 `agenda-sheet`、`timetable-ui`、`modal-sheets-ui` 额外断言正文 / footer 不被裁切，
  `modal-sheets-ui` / `menu-surfaces-ui` 断言 Android 返回键与桌面 Escape 关闭最上层浮层。
