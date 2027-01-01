# 菜单与浮层选择面统一清单（iOS 27 × macOS 27）

> 目的：全仓「点一下 → 冒出来一层选项」只保留一套实现、一套交互语言。
> 规范来源：`docs/design/Apple iOS 27 UI Kit.sketch`、`docs/design/Apple macOS 27 UI Kit.sketch`。

## 一、统一后的原语（`src/ui/ios27/`）

| 原语 | 适用交互 | iOS 27（窄屏） | macOS 27（桌面） |
|---|---|---|---|
| `IosMenu` | 动作菜单 / 更多菜单 / 三点菜单 / 右键·长按上下文菜单 | `phone` 250pt 宽、r=32、42/60pt 行、10pt 内边距；`compact` 238pt、38/54pt 行 | `desktop` 244pt 宽、r=12、24pt 行、11pt 分隔线、13pt Medium、`menuBg` + `menuHoverBg` |
| `IosActionSheet` | 底部动作表 / 来源选择 | 玻璃浮卡 r=34、48pt 胶囊键、gap=10 | 居中卡片沿用 macOS 27 Alert 规格（r=26、28pt 键、gap=6、13pt 字） |
| `IosPopover` | 浮层卡片 / 日历弹层 / Inspector | r=13、Cartouche 箭头 56×13、液态玻璃 | `density="macos"`：r=20、箭头 46×10.5、`popoverBg` 材质 |
| `IosSheet` / `FloatingSheet` | 模态 Sheet / 抽屉（隐藏唯一入口） | 内缩 8pt、r=34；大表贴底 r=38 | 居中卡片 r=32（`placement="bottom"` 时保持底部抽屉） |
| `IosInlineCalendar` / `DateField` | 点击日期字段弹出月历 | `IosPopover` + 38pt 圆格 | 同左，固定定位到触发字段旁 |

## 二、清点与合并结果

| 旧实现（位置） | 原 UI 风格 | 现统一为 |
|---|---|---|
| Tab Bar「更多」收纳面板 `components/TabBar.tsx` | `IosMenu`（原本已合规） | 保持 `IosMenu density="phone"` |
| 沉浸训练「更多操作」`pages/SessionPage.tsx` 的 `moreSheet` | 自绘全宽玻璃面板、44pt 行、自定义圆角 | `IosMenu fixed`，按触发键矩形锚定（上方 +6pt gap），窄屏 `phone` / 宽屏 `desktop` |
| 编辑页每组三点菜单 `pages/session/EditPane.tsx` | 流内 `<GlassSurface>` 面板（会撑高卡片/文档流） | `IosMenu fixed` + `resolveMenuAnchor`（右对齐触发键，+6pt gap），彻底脱离文档流 |
| 消息右键/长按菜单 `components/chat/MessageActions.tsx` | `nsh/base Menu/MenuItem` + 独立 popupStyle（14pt 圆角/13pt 字） | `IosMenu fixed` + 共享行样式与分区（图标 / 破坏性 / 底部锁定说明） |
| AI 输入条「＋」来源选择 `components/chat/AttachmentSheet.tsx` | `FloatingSheet` 自绘选项列表 | `IosActionSheet`（富选项 `icon/description`，取消键保留「关闭添加附件」读屏名） |
| 日期字段 `components/picker/DateField.tsx` | `nsh/base DatePicker` 第二套弹层皮肤 | `IosPopover fixed` + `IosInlineCalendar`（贴近触发键，+6pt gap） |
| 日程 / 课表 / AI / 跑步 / 动作库各处 Sheet | `nsh/base Sheet` 与 `FloatingSheet` 两套皮肤并存 | 统一 `IosSheet`（经 `FloatingSheet` 或直接挂载），支持 footer / leading / placement / 安全区 |
| 桌面 Inspector `components/Panels.tsx` | iOS 13pt 圆角 Popover | `IosPopover density="macos"`（r=20、`popoverBg`） |

## 三、定位纪律

1. **不占文档流**：触发式菜单/浮层统一 `position: fixed`（或绝对定位的整屏锚点），
   打开的同一帧不改变任何兄弟节点的高度 / 滚动范围；不再把菜单节点插进卡片列里。
2. **贴近触发键 + 规范 gap**：由 `src/lib/menuAnchor.ts` 的 `resolveMenuAnchor()` 统一换算：
   - 与触发键间距固定 `MENU_TRIGGER_GAP = 6`（Tab Bar 收纳面板按既有布局保留 8pt）；
   - 横向按 `start / end` 对齐并夹在视口安全边距（8pt）内；
   - 下方空间不足时自动翻到触发键上方；最大高度 ≤ 视口 70%。
3. **不重复实现**：菜单行 / 分组标题 / 分隔线 / 选中勾 / 破坏性项只在 `IosMenu` 内实现；
   触发键只负责测量矩形并打开菜单。`src/ui/ios27/` 之外禁止 `role="menu"` 与
   `nsh/base` 的 `Menu / MenuItem / MenuSeparator`。

## 四、已清理的废旧产物

- `SessionPage` 自绘 `moreSheet` 面板与 `createPresence` 菜单分支；
- `EditPane` 流内 `<GlassSurface>` 三点菜单；
- `MessageActions` 的 `nsh/base Menu` 包装与 `itemRow` 样式；
- `ItemSheet/view.tsx` 遗留的 `nsh/base Sheet` import；
- `components/Drawer.tsx` 的 `DrawerGrabber` 与 `ui/surfaces.ts` 的 `sheetGrabberStyle`
  （Sheet 把手统一由 `IosSheet` 内置）；
- `components/picker/DateField.tsx` 对 `nsh/base DatePicker` 的依赖。
