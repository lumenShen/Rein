# Apple HIG / Liquid Glass 审查与前端落地

审查日期：2026-12-16。审查对象：`apps/nsh-shell`（NSH 0.9.0 壳：`src/` + `App.tsx` + `tests/`）。

## 0. 来源

- <https://developer.apple.com/design/human-interface-guidelines>
- <https://developer.apple.com/design/human-interface-guidelines/materials>
- <https://developer.apple.com/documentation/TechnologyOverviews/adopting-liquid-glass>

（页面正文从 Apple 文档 JSON 接口读取；正文是 JS 渲染的，直接抓 HTML 只有空壳。）

## 1. 结论摘要

| 判定 | 项 |
|---|---|
| **已修正** | 内容层误用液态玻璃（`panel` 画了镜面渐变与倒角内描边）→ 改为标准材质 |
| **已修正** | 窄屏悬浮顶栏下缺少 scroll edge effect → 主内容列与列表屏加 `NarrowTopEdge` 渐隐 |
| **已修正** | 六处自动动画不读 `reduceMotion()` → 全部接入，开启后直接落位 |
| **已修正** | 图标 Canvas 会被读屏当无标签元素 → `Icon` 与状态栏图标对无障碍树隐藏，语义交给外层 `accessibilityLabel` |
| **已修正（第 2 轮）** | 深色 `label3` 只在 `winBg` 上过 AA；压在 `glassSolid` / `sheetBg` / `ctlBg` / `glassBg` 上只有 4.32–4.44:1 → 透明度 0.47→0.50，全部深色材质表面 ≥ 4.72:1，并把材质表面纳入对比度测试 |
| **已修正（第 2 轮）** | 自定义 `role="button"` 控件没有 `focusVisibleStyle`，键盘 Tab / 辅助技术导航时焦点不可见 → `theme.focusRing()`（2pt 强调色 outline + 2pt 间距，不覆盖玻璃投影），核心导航 / 列表 / 输入条控件全部接入；`GlassSurface` 透传 `focusVisibleStyle` |
| **已修正（第 3 轮，逐页）** | Sheet 弹层拿内容纸色 `panelBg` 顶替面板底、遮罩 `rgba(0,0,0,0.28)` 在 5 个文件硬编码、`RunToolsSheet` 自写阴影与 20pt 圆角 → 面板底走 `sheetBg`、遮罩收进 `sheetScrim` 令牌（浅 0.28 / 深 0.46），`RunToolsSheet` 改用 `sheetSurface()` + `METRICS.sheetRadius` |
| **已修正（第 4 轮，壳 / AI / 设置 / 插件逐页）** | 键盘焦点环只接了 7 个壳组件，47 个页面 / 弹层文件里的 `role="button"` 自绘 View 全没有 → 全 `src` 扫描式补齐：**47 个文件、317 处** `focusVisibleStyle={focusRing()}`，并自动补 `focusRing` import；测试逐个开标签校验无遗漏 |
| **已修正（第 4 轮）** | `AiPage` 4 处 9–10px 小字用 `label4`（填充色，对白底约 1.25:1）→ 改 `label3`；「删除记忆」22×22 纯 × 键无标签 → 补 `accessibilityLabel="删除这条记忆"` + `hitSlop={12}`（命中区 46pt） |
| **已修正（第 4 轮）** | `ModelPickerSheet` 窄屏底部 Sheet 有 `grabber` 但没传 `grabberStyle`（NSH 默认无尺寸无颜色，把手不可见）、滚动区底边距不让手势条、关闭键 32pt → 补 `sheetGrabberStyle()` / `homeBarSlot()` / `hitSlop={8}` |
| **已修正（第 4 轮）** | 5 个页面 `cardStyle` 内边距写死 14 / 12，未用 `METRICS.cardPad / cardPadNarrow`（16）→ 统一走令牌；`AiSettingsPage` 两处 group 容器同步 |
| **已修正（第 5 轮，语义色）** | 语义色同时当填充 / 图标与文字：浅色 `accent / danger / warning / success` 当小字在白底 / 自身 `*Soft` 上只有 2.06–4.25:1，深色 `danger` on `dangerSoft` 3.95、`accent` on `accentSoft` 4.15 → 新增**文字专用** `*Text` 令牌（浅 `#0059b8 / #b31317 / #8f4a00 / #0d6e2d`，深 `#5cb8ff / #ff8588 / #ffa24a / #40d866`），全部 130 处文字 `color:`（89 直接 + 41 条件）与 `fg:` 映射迁走；填充 / 图标 / 描边保留 vivid 原色。新增测试守页面表面与 `*Soft` 上均 ≥ 4.5:1 |
| **已修正（第 5 轮，实底文字）** | 白字压在语义实底上：浅色 `accentContrast` 4.25 / `danger` 3.94 / `warning` 2.31 / `success` 2.43，深色白压 accent 2.99；`onAccentMuted` 白 82% 约 3.5 / 2.5 → `accentContrast` 与新增 `dangerContrast / warningContrast / successContrast` 改深墨字 `#05080d`（四种实底、两套明暗均 ≥ 4.72:1），`onAccentMuted` 改墨字 96%（≥ 4.57 / 6.4）；列表选中行 / 日期选中 / 徽标 / 弹层确认键 / 跑步按钮 / 节拍器 / 插件主按钮等 30+ 处白字改走令牌；`contrast.readableOn()` 给来源色等任意实底二选一（亮底深墨 / 暗底白），用于冲突建议角标、继续训练胶囊、考试徽标等 |
| **已修正（第 6 轮，触控目标）** | 手机端大量 `role="button"` 小控件只有 22–38pt，低于 HIG 44pt 触控目标 → 按 `(44 − 最短边) / 2` 给 **129 处**小键补 `hitSlop`（视觉尺寸不变、命中区 ≈44pt；全 `src` 现有 131 处 `hitSlop`），覆盖工具栏 / 面板关闭、AI 输入条与附件移除、任务浮窗、模型选择、跑步地图键、月视图、周期 / 课表底栏、各 Sheet 关闭、编辑页步进 / 勾选、课表 / 课程 / 考试 / 插件 / 设置 / 计时器页小键 |
| **已修正（第 6 轮，渐变与彩条文字）** | `Rail` 品牌 / 头像与 `SettingsPage` 头像硬编码浅天蓝渐变 + 白字（白压 `#4aa3ff` 仅 2.6、`#8fb8ff` 2.0）；`HeartRateZoneBar` 区间名白字压在 accent / success / warning / danger / hrPeak 五段 vivid 上（2.3–4.25）→ 新增 `brandGrad / avatarGrad / onBrand` 令牌（两套渐变每端白字 ≥ 4.81:1）；区间名改深墨 `accentContrast`（五种填充两套明暗均 ≥ 4.7:1），去掉补白字的 textShadow |
| **已修正（第 7 轮，禁用 / 忙碌态）** | 插件页 `ToggleSwitch` / 注册并安装 / 模板安装 / 授予-撤销授权 / 一键撤销，设置页「检查更新」，AI 审批胶囊 busy 时只清 `onPress` 或降 `opacity`，没有 `disabled` / `accessibilityState`，审批胶囊忙碌时仍可重复点且无提示 → 全部补 `disabled` + `accessibilityState={{ disabled / checked }}` + 忙碌态透明度；审批区忙碌时显示「正在提交…」，胶囊补 `accessibilityLabel` 并拦截点击；同时把插件页 9 处 `palette().accent/danger/warning/success` 文字色迁到 `*Text`，全 `src` 扫描扩到 `palette()` |
| **已修正（第 7 轮，错误态）** | `AiSettingsPage` 的服务商读取失败横幅与通知包在 `subview() === "list"` 里，进入新建 / 编辑 / 详情后错误与保存通知消失；连接器 Tab 读取失败只有一行 `danger` 文本、无重试 → 错误 / 通知横幅移到子视图判断之外；连接器错误改为与自动放行列表同一套 `dangerSoft` 横幅 + 「重试」按钮（绑 `props.onRefresh`） |
| **已修正（第 8 轮，跑步抽屉 / 专注计划 Sheet）** | `RunToolsSheet` 全宽贴底、20pt 圆角、无抓手 / 下拉关闭 → 接入 `createDrawerDrag` + `DrawerGrabber`，窄屏左右底内缩 8、桌面右 / 底 16，四角统一 `METRICS.sheetRadius`（26）。`FocusPlanSheet` 无滚动、写死 `maxHeight: 720`、选中排法与主按钮用 `winBg` 白字压 accent（浅 4.25）→ 内容包 `Scroll`、窄 / 桌两档 `maxHeight: "84%"` + `overflow: hidden`、选中文字改 `accentContrast` |
| **已修正（第 8 轮，RunPage 地图浮键 / TimeWheel）** | 跑步顶栏同一玻璃胶囊混放纯图标关闭键与标题 / 徽标；「跟随」激活用自定义 `accentSoft` 盖掉 `floating()` 玻璃底；`TimeWheel` 确认 / 今天明天选中白字压 accent → 关闭键独立 40pt 玻璃圆键（`hitSlop 2`），标题胶囊只留文字类内容；跟随激活只改 `accentText` + `accessibilityState={{ selected }}`，不覆盖玻璃底；`TimeWheel` 两处改 `accentContrast` |
| **已修正（第 9 轮，长按结束）** | `HoldToEnd` 只监听 `onTouchStart/onTouchEnd`：系统手势打断不会触发 `onTouchEnd`，`setInterval` 继续跑并在 5 秒后结束跑步；读屏用户无法完成长按 → 补 `onTouchCancel={stop}`、`effect(() => () => stop())` 卸载清理、定时器内 `props.disabled` 立即停、`accessibilityHint` + `accessibilityActions`（「直接结束跑步」）与 `onAccessibilityAction` 等价路径；进度遮罩 `rgba(255,255,255,0.22)` 改 `onAccentBadge` 令牌 |
| **已修正（第 9 轮，小字号与滚动边缘）** | `MonthView` 8 / 9 / 9.5px、`WeekGrid` 8.5 / 9px、`TimetableListPane` 10.5px 次级文字在手机上难辨 → 抬到 10 / 10.5 / 11（考试徽标窄屏 9.5→9.75 以上，时间 10+）；`CourseEditorPage` 悬浮「＋ 添加动作」压滚动内容无渐隐 → 页内底部 96pt `winBg` 渐隐（`pointerEvents: none`，`zIndex 5` 低于按钮 6） |
| **已修正（第 10 轮，地图配色）** | `RunMapLibre` 的瓦片底色 `#eef1f4`、轨迹 / 点位 / 箭头 `#0078f0` / `#ffffff` 与 `liberty` 样式全部写死浅色，深色模式仍是亮地图 → 新增 `Palette.mapBg`（浅 `#eef1f4` / 深 `#20242b`）；WebView HTML 改为 `mapHtml()` 按 `palette()` 注入 `RUN_THEME`（底色 / accent / 点位描边），按 `colorScheme()` 在 `liberty` 与已验证可用的 OpenFreeMap `dark` 样式间切换；轨迹、起点 / 终点、定位光晕 / 箭头 / 蓝点均读主题 |
| **已验证（第 10 轮，真窗口）** | `nsh test tests/glass-visual.test.tsx --target windows` 通过（23.7s）；`low / medium / high` 三档与 `high + dark` 截图已逐张查看：低档实底、中档半透明、高档可见模糊 / 折射三层有差异；`更多` 玻璃面板内容可读；深色地图 / 面板 / 文字无白闪或低对比；选中日「16」深墨压蓝可读 |
| **已修正（第 11 轮，卡片 / Sheet 度量）** | 窄屏内容卡片圆角 14 / 16 混用、`Sheet` 桌面宽度 400 / 420 并存、Agenda 与 WeekView 两份周条内边距差 1–2px → `METRICS` 新增 `cardRadiusNarrow: 16`、`sheetWidth: 420`；Agenda / WeekView / MonthView / 课表页 / 课表设置卡片统一 16；ItemSheet / 课表 Sheet / FocusPlanSheet / ModelPickerSheet 统一 420；两份周条对齐 `paddingTop 5 / paddingBottom 6` |
| **已修正（第 12 轮，纯文本按钮命中区）** | 一批 `role="button"` 的 `Text` 只有 12–14pt 文字、没有 44pt 命中区：计时器「安排 / 专注模式」、`FocusPlanSheet` 步进键（28×28）/ 关闭 / 排法药丸 / 快捷时长、`FocusImmersive` 暂停 / 结束 / 退出 / 强制模式、课程列表编辑 / 删除 / 关闭、课程编辑取消 → 文字按钮加 `paddingTop/Bottom 12`（步进键直接 44×44），视觉字号不变、命中区 ≈44pt |
| **已修正（第 4 轮）** | 图标按钮对比度/命中区部分：AI 删除记忆补标签 + 46pt 命中区；模型选择关闭 48pt 命中区；其余小触控目标见 §5 |
| **已修正（第 3 轮，逐页）** | 训练媒体上的处方标签 / 加载提示用裸 `label3` 9–11pt 直接压在照片 / 动画帧上 → 垫 `glassSolid` 实底胶囊 + `label1` 文字 |
| **已修正（第 3 轮，逐页）** | `AgendaPage` 窄屏时间轴裸用 `glassBg`（绕过低档不透明兜底）；`ExamsView` 已结束考试整卡 `opacity: 0.72` 把正文压到 AA 以下；`MonthView` 趋势折线 Canvas 未对无障碍树隐藏 → `glass("panel")`；已结束改 `fill2` 底；折线 Canvas 隐藏 |
| **已修正（第 3 轮，逐页）** | `RunDetail` 根级全屏浮层不让状态栏 / 手势条 / 横屏安全区、汇总地图还露出 24pt 裸 `glassBg` 控件；地图相机缓动（550/500/240ms）不读 `reduceMotion()` → 补安全区 + `hideControls`；地图 WebView 收 `motion` 消息后 `duration` 归零 |
| **已符合** | 工具栏 / Tab Bar / 菜单行的图标键都有 `accessibilityLabel`；分段控件有整体标签与可见文字 |
| **已符合** | 无全大写分区标题（中文界面 + 无 `textTransform: uppercase`） |
| **已符合** | 半高 Sheet 已内缩 8pt 并带 26pt 大圆角；抽屉为不透明「纸」+ 层级投影，展开不靠透明堆叠 |
| **已符合** | 圆角同心：Tab Bar 主胶囊 31 / 内槽 27（上下内边距 4）；「更多」面板 26 / 内行 20（内边距 6） |
| **已符合** | 文字层级与对比度：`label1/2/3` 在浅 / 深底上全部过 WCAG AA（`tests/palette-contrast.test.mjs`） |
| **不适用 / 不启用** | `clear` 玻璃变体（仅用于照片 / 视频之上的控件）；`Materials` 的 ultraThin / thin / thick 细分（本壳只保留 regular 一档标准材质 + 不透明实底） |
| **缺口（平台能力）** | NSH 0.9.0 没有「降低透明度 / 增强对比度」accessor；`fontScale`（动态字体）未接入 |
| **刻意保留** | 拖动跟手（抽屉、翻页、档位）是直接操作，`reduceMotion()` 只关自动过渡；无损可读性的 120ms 颜色过渡保留 |

## 2. 准则逐条对照

### 2.1 Materials（HIG）

| Apple 准则 | 审查发现 | 处置 |
|---|---|---|
| Liquid Glass 是功能层，**不要用在内容层**；内容层改用标准材质 | `glassSurface()` 对 `kind: "panel"` 在 `hz=high` 时仍返回 `liquidBase`（α≈0.42/0.46）+ `liquidSheen` 渐变 + 上下 `inset` 内描边。`panel` 正是卡片、列表行、页面容器（`ListPane`、`BrowseView`、`SettingsPage`、`AiSettingsPage`、`FitnessPage`、`TimerPage`、`session/surface.card` 等 15+ 处） | `glass.ts`：`panel` 在 `medium` / `high` 档统一返回标准材质——`glassBg` 底 + 常规 `glassShadow`，无镜面、无内描边、无 `backdropFilter`；`opaque` 档（低）保持 `glassSolid` 实底；`pressed` 换 `iosSel` 仍生效。`ListPane` 行去掉「来源色掺进镜面」的 `tint` |
| 克制使用 Liquid Glass，只给最重要的功能元素 | 只有 `key / bar / sheet` 三类悬浮控制面吃液态玻璃图层（圆键、工具栏胶囊、Tab Bar、更多面板、输入条、抽屉） | 保持；`panel` 移出后覆盖全部内容层 |
| `regular` vs `clear`：`regular` 模糊并调亮度，适合有文字 / 需要可读性的面；`clear` 高透，只用于压在照片、视频等富媒体上的控件，亮底需加 35% 暗色 dimming 层 | 全应用只有 `regular` 一种表现。悬浮控件都带文字（跑步顶栏标题 + GPS 文案、日程跳转器、Tab）或压在内容文字上。没有悬浮在照片 / 视频上的控件；跑步地图上的控件带文字，HIG 明确此时用 `regular` | **不启用 `clear`**；不造无人使用的 API。后续若做「控件压在训练 GIF / 视频之上」，再加 `clear` 变体 + 亮底 35% 暗色 dimming |
| 标准材质按语义选厚薄；薄材质透出上下文，厚材质保细字对比 | 内容层只有两档：常规标准材质（`glassBg` 72%）与低档不透明实底（`glassSolid`） | 记录为简化映射；不引入无使用场景的 4 档材质 |
| 材质上的前景色要用 vibrant / 系统色，别自己猜深浅；材质上的文字要可读 | 文字用 `label1/2/3`，由 `palette()` 按浅 / 深切换；`palette-contrast.test.mjs` 以前只对 `winBg` 守 AA。深色 `label3`（0.47）压在 `glassSolid` 4.37 / `sheetBg` 4.43 / `ctlBg` 4.32 / `glassBg` 叠画布 4.43–4.44，全部低于 AA；语义色当文字时 2.06–4.25:1，白字压语义实底 2.31–4.25（深 accent 2.99） | 深色 `label3` 提到 0.50（全部深色材质表面 ≥ 4.72:1，`winBg` 5.15:1，仍低于 `label2` 5.92:1）；对比度测试扩到材质表面（含 `glassBg` 半透明合成）；第 5 轮拆 `*Text` / `*Contrast` 并迁走全部文字用法 |
| 不要靠材质「看起来的颜色」挑材质，用语义 | 三档由 `glassQuality()` 语义信号驱动，颜色只是结果 | 保持 |

### 2.2 Adopting Liquid Glass

| Apple 准则 | 审查发现 | 处置 |
|---|---|---|
| **用显示与辅助功能设置测试界面**：减弱动态效果、降低透明度、增强对比度等可以移除或修改效果 | `reduceMotion` 是 NSH 暴露的响应式 accessor，但 `src/` 从未引用。六处自动动画仍无条件执行：任务浮窗入场（`TaskFloatWindow`）、抽屉滑出 / 回弹（`Drawer.createDrawerDrag`）、跑步抽屉档位吸附（`RunDrawer.snapTo`）、周期翻页横移 / 回弹（`Pager.settle`）、运动页卡片放大 / 收起（`SessionPage`）、浏览列表跳转滚动（`BrowseView.jumpTo`） | 六处全部接入 `reduceMotion()`：开启后直接到终值 / 直接卸载；手指拖动跟手保留（直接操作）。见 `tests/apple-hig-adoption.test.mjs` |
| 减少控件与导航元素上的自定义背景 | 悬浮键 / 条 / 面板都走 `GlassSurface` 或 `glass()`，没有额外 `backgroundColor` 覆盖玻璃面（桌面端 `enabled=false` 时才用平面底） | 保持 |
| **内容滚到控件下方时要保可读性**（scroll edge effect） | 底部有 `appBgEnd` 渐隐盖住悬浮栈；窄屏顶部是绝对定位的悬浮工具栏，内容从它下面滚过，**没有**任何渐隐 / 模糊，标题与键直接和滚动内容叠在一起 | `theme.ts` 新增 `appBgStart`（= `appBg` 顶端色标，浅 `#eaf3ff` / 深 `#16233b`，测试守住一致）；`app.tsx` 新增 `NarrowTopEdge`：高 `METRICS.narrowHeadH`、`zIndex 4`（低于工具栏的 5）、用 `appBgStart` 渐隐到透明，静止时正好停在内容起点（`paddingTop = narrowHeadH`），不遮内容；挂在主内容列与窄屏列表屏两处 |
| 检查控件拥挤 / 重叠，避免把液态玻璃层叠在液态玻璃上 | 悬浮行分槽：Tab Bar → 常驻输入区 → 底部周期行 / 任务胶囊依次让位；「更多」面板与输入条底边相接不相压 | 保持 |
| 控件圆角与容器同心 | Tab Bar 31 − 4 = 27（内槽）、更多面板 26 − 6 = 20（内行）、半高 Sheet 内缩 8 + 圆角 26 | 保持 |
| 工具栏项按「做类似的事 / 影响同一区域」分组；同一背景上不要混用纯图标与纯文字 | 桌面工具栏 lead / tools 分组，窄屏每键为独立玻璃圆键；每个键都是图标或图标 + 文案，没有同一玻璃面内混排 | 保持 |
| **给每个图标提供无障碍标签** | 可交互图标键均有 `accessibilityLabel`（`ToolbarButton` 回退到 `label`、Tab 键、更多行、关闭键等）。但 `Icon.tsx` 的 `Canvas` 与状态栏装饰图标没有对无障碍树隐藏，读屏会遇到无名字的画布节点 | `Icon` 的 Canvas 与 `StatusIcons` 的 Canvas 加 `accessibilityElementsHidden` + `importantForAccessibility="no-hide-descendants"`，语义只由外层标签播报 |
| **键盘 / 辅助技术导航时焦点必须可见**（HIG 无障碍） | 全壳自定义 `role="button"` 的 `<View>` 都没有 `focusStyle` / `focusVisibleStyle`（只有输入条有 `focusWithinStyle`）；NSH 的 pressable 视图默认是 Tab 焦点站，但聚焦后没有任何可见指示 | `theme.focusRing()`：2pt 强调色 `outline` + 2pt 间距（不用 `boxShadow`，避免覆盖玻璃投影）；`GlassSurface` 透传 `focusVisibleStyle`；第 2 轮先接工具栏 / Tab / 侧栏 / 列表 / 历史 / 输入条，第 4 轮全 `src` 扫描补齐（47 文件 317 处），测试逐个开标签校验无遗漏 |
| 菜单 / 工具栏用图标帮助辨认常见动作；顶部菜单动作与滑动动作一致 | 本壳只有工具栏与「更多 / 附件」菜单，没有滑动删除与右键菜单 | 不适用 |
| 搜索标签语义化并置于尾端；搜索框跟键盘上移 | 搜索是顶栏左侧独立键，展开为整行输入（既有规范 §3），无键盘顶起问题 | 不适用 / 保持现状 |
| 半高 Sheet 内缩、全高转更不透明；Sheet / Popover 不再叠自定义背景 | 窄屏 `Inspector` / `FocusPlanSheet` 内缩 8、底边 8；`Drawer` 是不透明 `sheetBg` + 层级投影，不是半透明叠层 | 保持 |
| 列表 / 表格 / 表单行高与内边距更大，分区标题用 title-style capitalization（不再全大写） | 窄屏列表行 `minHeight 52`、圆角 16；分区标题直接渲染字符（无 `uppercase` / `textToUpperCase`） | 保持 |
| 用标准按钮 / 控件样式，别自己造玻璃按钮 | 壳自绘控件统一走 `GlassSurface` / `glass()`；平台原生控件随系统 | 保持 |
| 性能：组合自定义玻璃效果、按平台实测 | 高档用单个空 `<Shader>` 背景折射层；`panel` 不挂逐卡 `backdropFilter`（本轮进一步把 `panel` 从液态玻璃分支移走，不再产出渐变 / 内描边） | 保持；性能数据见 `docs/performance.md` §13 与 `tests/glass-material.test.mjs` |

### 2.3 HIG 总则

| 准则 | 审查发现 |
|---|---|
| 层次清晰：内容 / 导航 / 控件各归其层 | 本轮修正后成立：`panel` = 内容层标准材质；`key / bar / sheet` = 功能层液态玻璃 |
| 可读性与对比度 | 文字令牌过 AA 测试；窄屏顶部补了 scroll edge 渐隐 |
| 尊重辅助功能设置 | 已接 `reduceMotion`；`reduceTransparency` / `increaseContrast` 在 NSH 0.9.0 无对应 accessor，设置页「画面档位 = 低」即不透明实底的降透明度出口 |
| 动态字体 / 大字号 | `fontScale()` accessor 存在，但全壳字号是逐组件的显式 `fontSize` 数值，未做全局接入；列为后续项而不是本轮伪实现 |

## 3. 改动明细

| 文件 | 改动 |
|---|---|
| `apps/nsh-shell/src/lib/glass.ts` | 更新材质注释；`glassSurface()` 对 `kind === "panel"` 在非不透明档位返回标准材质（`glassBg` 或 `glassPress` + `shadow`），不再走 `liquidBase` / `liquidSheen` / `liquidShadow` / 滤镜 |
| `apps/nsh-shell/src/components/ListPane.tsx` | 窄屏行 `glass("panel")` 去掉 `tint`（内容层不再有镜面掺色） |
| `apps/nsh-shell/src/theme.ts` | `Palette` 新增 `appBgStart`（浅 `#eaf3ff` / 深 `#16233b`，与 `appBg` 顶色一致） |
| `apps/nsh-shell/src/app.tsx` | 新增 `NarrowTopEdge` 顶部滚动边缘渐隐；主内容列（窄屏）与窄屏列表屏各挂一份；`StatusIcons` 的 Canvas 对无障碍树隐藏 |
| `apps/nsh-shell/src/components/Icon.tsx` | Canvas 对无障碍树隐藏 |
| `apps/nsh-shell/src/components/TaskFloatWindow.tsx` | `reduceMotion()` 时跳过入场动画，直接以终值出现 |
| `apps/nsh-shell/src/components/Drawer.tsx` | `settleBack()` 回弹与 `dismiss()` 滑出读 `reduceMotion()`；开启时直接回位 / 直接卸载 |
| `apps/nsh-shell/src/components/run/RunDrawer.tsx` | `snapTo()` 读 `reduceMotion()`；开启时 `offset.set(targetY)` 直接落位 |
| `apps/nsh-shell/src/pages/agenda/Pager.tsx` | `settle()` 读 `reduceMotion()`；开启时直接 `onStep` 并回正，不做横移 |
| `apps/nsh-shell/src/pages/SessionPage.tsx` | 挂载缩放、`minimize()` 与分段 `scrollTo` 读 `reduceMotion()` |
| `apps/nsh-shell/src/pages/agenda/BrowseView.tsx` | `jumpTo()` 的 `scrollToIndex` 用 `animated: !reduceMotion()` |
| `apps/nsh-shell/tests/glass-material.test.mjs` | 内容面板用例改为断言「标准材质，不含镜面 / 内描边 / 滤镜」；新增功能层三类的液态玻璃断言与 `panel` 按下态 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs` | 新增：六处 `reduceMotion` 接入、`appBgStart` 与 `appBg` 顶色一致、`NarrowTopEdge` 两处挂载与层级、`Icon` / `StatusIcons` 无障碍隐藏；第 2 轮补：`focusRing` 导出与核心控件接入、`GlassSurface` 透传 `focusVisibleStyle` |
| `apps/nsh-shell/src/theme.ts`（第 2 轮） | 深色 `label3` 0.47→0.50（深色材质表面 AA）；新增 `focusRing()`（outline 焦点环） |
| `apps/nsh-shell/tests/palette-contrast.test.mjs`（第 2 轮） | 新增「材质表面上的文字」测试：`label2/label3` 在 `glassSolid` / `sheetBg` / `ctlBg` 上达 AA，`label3` 在 `glassBg` 叠画布渐变两端上达 AA |
| `apps/nsh-shell/src/components/GlassSurface.tsx`（第 2 轮） | `GlassSurfaceProps` 增加并透传 `focusVisibleStyle` |
| `apps/nsh-shell/src/components/{Toolbar,TabBar,Rail,ListPane,Panels,AiDock}.tsx`（第 2 轮） | 可交互控件接入 `focusVisibleStyle={focusRing()}`（工具栏键 / 分段 / 关闭搜索、Tab 键 / 主页键 / 更多行、侧栏导航与账号行、列表行、历史搜索行 / 关闭键、输入条按钮 / 模型芯片 / 附件菜单行） |
| `apps/nsh-shell/src/theme.ts`（第 3 轮） | 新增 `sheetScrim` 令牌（浅 0.28 / 深 0.46），Sheet 面板底统一用 `sheetBg` |
| `apps/nsh-shell/src/pages/agenda/ItemSheet.tsx`、`pages/timetable/TimetableSheets.tsx`、`components/ModelPickerSheet.tsx`、`components/run/RunToolsSheet.tsx`、`pages/session/ExerciseLibraryView.tsx`（第 3 轮） | Sheet 弹层底改用 `sheetBg`、遮罩改用 `sheetScrim`（去掉硬编码 `rgba(0,0,0,0.28)`）；`RunToolsSheet` 面板改用 `sheetSurface()` + `METRICS.sheetRadius`，去掉自写 `0 -8px 30px rgba(0,0,0,0.18)` |
| `apps/nsh-shell/src/pages/session/ExerciseLibraryView.tsx`、`pages/session/ExerciseMedia.tsx`（第 3 轮） | 媒体上的处方标签 / 加载提示垫 `glassSolid` 实底胶囊 + `label1` |
| `apps/nsh-shell/src/pages/AgendaPage.tsx`（第 3 轮） | 窄屏时间轴 `c().glassBg` → `glass("panel")` |
| `apps/nsh-shell/src/pages/timetable/ExamsView.tsx`（第 3 轮） | 已结束考试去掉整卡 `opacity: 0.72`，改 `fill2` 底 |
| `apps/nsh-shell/src/pages/agenda/MonthView.tsx`（第 3 轮） | `TrendLine` 的 Canvas 对无障碍树隐藏 |
| `apps/nsh-shell/src/pages/RunDetail.tsx`（第 3 轮） | 根级浮层补 `workoutTopInset / homeBarSlot / sideInsets` 内边距；汇总地图传 `hideControls` |
| `apps/nsh-shell/src/components/run/RunMapLibre.tsx`（第 3 轮） | 相机动画读 `reduceMotion()`：WebView 侧 `reduceMotionFlag`，`easeTo/fitBounds` 的 `duration` 归零；`RunMapApi.setReduceMotion` |
| `apps/nsh-shell/src/**/*.tsx`（第 4 轮，47 个文件） | 所有带 `role="button"` 的 `View` / `GlassSurface` 开标签补 `focusVisibleStyle={focusRing()}`（317 处），并按文件相对路径补 `focusRing` import |
| `apps/nsh-shell/src/pages/AiPage.tsx`（第 4 轮） | `c().label4` 文字色 → `c().label3`（4 处）；删除记忆键补 `accessibilityLabel`、`hitSlop={12}`、× 字号 12→13 |
| `apps/nsh-shell/src/components/ModelPickerSheet.tsx`（第 4 轮） | 新增本地 `sheetGrabberStyle()` 并传 `grabberStyle`；滚动区底边距窄屏 `homeBarSlot() + 18`；关闭键 `hitSlop={8}` |
| `apps/nsh-shell/src/pages/{SettingsPage,AiSettingsPage,PluginsPage,PluginSurfacePage,PluginErrorView}.tsx`（第 4 轮） | `cardStyle` 内边距改 `METRICS.cardPadNarrow` / `METRICS.cardPad`；`AiSettingsPage` 两处 `groupStyle` 容器同样走令牌 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 4 轮） | 补 4 条：全 `src` `role="button"` 焦点环扫描、AiPage 标签/命中区、ModelPickerSheet 把手/手势条、5 页卡片内边距令牌 |
| `apps/nsh-shell/src/theme.ts`（第 5 轮） | 新增 `accentText / dangerText / warningText / successText`、`dangerContrast / warningContrast / successContrast`；`accentContrast` 浅深均由 `#ffffff` 改 `#05080d`；`onAccentMuted` 白 82% → 墨 96% |
| `apps/nsh-shell/src/lib/contrast.ts`（第 5 轮） | 新增 `INK_ON_FILL` 与 `readableOn(background)`：任意不透明实底上在深墨 / 白之间取对比度更高者（解析失败或半透明底回退白） |
| `apps/nsh-shell/src/**/*.tsx`（第 5 轮，24+ 文件） | 130 处文字 `color:` 与 `fg:` 映射迁移到 `*Text`；30+ 处白字改走 `*Contrast` / `onAccentMuted`；`ItemFlag` / 建议角标 / 继续训练胶囊 / 考试徽标改用 `readableOn` |
| `apps/nsh-shell/tests/palette-contrast.test.mjs`（第 5 轮） | 新增每个模式 3 条 + 通用 1 条：`*Text` 在 `winBg / glassSolid / sheetBg / ctlBg` 与自身 `*Soft` 上 ≥ 4.5:1；`*Contrast` 压在对应语义实底 ≥ 4.5:1；`onAccentMuted` on `accent` ≥ 4.5:1；`readableOn` 选择与对比度 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 5 轮） | 新增 3 条：全 `src` 文字 `color:` / `fg:` 不得直用填充语义色；非语义填充文字走 `readableOn` 并 import；theme 暴露并成对定义 `*Text / *Contrast`，`accentContrast` 不再是白 |
| `apps/nsh-shell/src/**/*.tsx`（第 6 轮，约 45 个文件） | 129 处小触控目标（22–38pt）补 `hitSlop` 至 ≈44pt 命中区 |
| `apps/nsh-shell/src/theme.ts`（第 6 轮） | 新增 `brandGrad / avatarGrad / onBrand`（浅 / 深各一档；渐变每端白字 ≥ 4.81:1） |
| `apps/nsh-shell/src/components/Rail.tsx`、`pages/SettingsPage.tsx`（第 6 轮） | 品牌块 / 头像渐变改用 `c().brandGrad / c().avatarGrad`，渐变上文字改 `c().onBrand`，去掉硬编码渐变与 `#ffffff` |
| `apps/nsh-shell/src/components/HeartRateZoneBar.tsx`（第 6 轮） | 区间名文字 `#ffffff` → `c().accentContrast`（深墨），去掉 textShadow |
| `apps/nsh-shell/tests/palette-contrast.test.mjs`（第 6 轮） | 每个模式新增 1 条：`brandGrad / avatarGrad` 每个色标上 `onBrand` ≥ 4.5:1 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 6 轮） | 新增 3 条：渐变令牌与去硬编码、区间条深墨字、小键 `hitSlop` 抽查 + 全 `src` 覆盖 ≥ 120 处 |
| `apps/nsh-shell/src/pages/PluginsPage.tsx`（第 7 轮） | `ToggleSwitch` 补 `disabled` + `accessibilityState={{ checked, disabled }}`；注册并安装 / 模板安装 / 授予-撤销 / 一键撤销补 `disabled` + `accessibilityState` + 忙碌态透明度；9 处 `palette()` 语义文字色迁 `*Text` |
| `apps/nsh-shell/src/pages/AiPage.tsx`（第 7 轮） | 审批胶囊 `pill()` 补 `accessibilityLabel`、`disabled={props.busy}`、`accessibilityState={{ disabled }}`、`onPress` 忙碌时清空；忙碌文案「正在提交…」；胶囊文字 `accentText / dangerText / warningText` |
| `apps/nsh-shell/src/pages/SettingsPage.tsx`、`pages/PluginSurfacePage.tsx`（第 7 轮） | 「检查更新」补 `disabled` + `accessibilityState`；PluginSurfacePage「前往日程」文字色 `accentText` |
| `apps/nsh-shell/src/pages/AiSettingsPage.tsx`（第 7 轮） | 服务商错误 / 通知横幅移出 `subview() === "list"`；连接器读取失败改为 `dangerSoft` 横幅 +「重试」按钮（`props.onRefresh`）；重试按钮补 `hitSlop={8}` |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 7 轮） | 文字语义色扫描扩到 `palette()`；新增 2 条：禁用 / 忙碌态 `disabled` + `accessibilityState`；AiSettings 错误 / 通知位置与连接器重试横幅 |
| `apps/nsh-shell/src/components/run/RunToolsSheet.tsx`（第 8 轮） | 引入 `DrawerGrabber` / `createDrawerDrag`；面板 `onLayout={drag.onLayout}` + `drag.panelStyle()` + 顶部抓手（`testID="run-tools-grabber"`）；窄屏 `left/right/bottom: 8`、桌面 `right/bottom: 16`；`borderRadius: METRICS.sheetRadius` |
| `apps/nsh-shell/src/components/FocusPlanSheet.tsx`（第 8 轮） | 引入 `Scroll` 包住标题行以下全部内容（`flexShrink: 1, minHeight: 0`）；窄 / 桌面板 `maxHeight: "84%" as const` + `overflow: "hidden" as const`；选中排法 / 主按钮文字 `winBg` → `accentContrast` |
| `apps/nsh-shell/src/pages/RunPage.tsx`（第 8 轮） | 关闭键从顶栏玻璃胶囊拆出为独立 40×40 玻璃圆键（+ `hitSlop 2`）；标题胶囊 `paddingLeft: 12`、只留文字 / 徽标；「跟随」去掉 `backgroundColor: accentSoft` 覆盖，改 `accentText` + `accessibilityState={{ selected }}` |
| `apps/nsh-shell/src/components/TimeWheel.tsx`（第 8 轮） | 确认键 / 今天明天选中态 `winBg` → `accentContrast` |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 8 轮） | 新增 4 条：RunToolsSheet 抽屉规范、FocusPlanSheet 滚动与上限、RunPage 关闭键拆分与跟随激活、TimeWheel `accentContrast`；命中区抽查的 RunPage 改为 `hitSlop={2}` |
| `apps/nsh-shell/src/pages/RunPage.tsx`（第 9 轮） | `HoldToEnd` 补 `onTouchCancel` / 卸载清理 / 定时器 disabled 保护 / `accessibilityHint` + `accessibilityActions` / `onAccessibilityAction`；进度遮罩改 `onAccentBadge` |
| `apps/nsh-shell/src/pages/agenda/MonthView.tsx`、`pages/timetable/WeekGrid.tsx`、`pages/timetable/TimetableListPane.tsx`（第 9 轮） | 8–10.5px 次级字号抬到窄屏可读值（10 / 10.5 / 11；考试徽标窄屏 9.5） |
| `apps/nsh-shell/src/pages/course/CourseEditorPage.tsx`（第 9 轮） | 页内底部 96pt `winBg` 渐隐（`pointerEvents: "none"`、`zIndex 5`），位于悬浮「＋ 添加动作」（zIndex 6）之下 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 9 轮） | 新增 3 条：长按结束取消 / 清理 / 无障碍等价操作与遮罩令牌、三文件小字号下限、课程编辑底部渐隐 |
| `apps/nsh-shell/src/theme.ts`（第 10 轮） | 新增 `mapBg`（浅 `#eef1f4` / 深 `#20242b`） |
| `apps/nsh-shell/src/components/run/RunMapLibre.tsx`（第 10 轮） | `MAP_HTML` 的 CSS 底色 / 图层颜色 / 箭头与 `style` 改 `RUN_THEME` 注入；新增 `mapHtml()` 按 `palette()` + `colorScheme()` 生成（`liberty` / `dark`）；`html={mapHtml()}` |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 10 轮） | 新增 1 条：地图不得写死 `#0078f0 / #ffffff / #eef1f4`，主题注入点 / 暗色样式 / `mapBg` / `mapHtml()` 齐全 |
| `apps/nsh-shell/src/theme.ts`（第 11 轮） | METRICS 新增 `cardRadiusNarrow: 16`、`sheetWidth: 420` |
| `apps/nsh-shell/src/pages/AgendaPage.tsx`、`pages/agenda/{WeekView,MonthView}.tsx`、`pages/TimetablePage.tsx`、`pages/TimetableSettingsPage.tsx`（第 11 轮） | 窄屏内容卡片圆角统一 `METRICS.cardRadiusNarrow`；两份周条内边距对齐 5 / 6 |
| `apps/nsh-shell/src/pages/agenda/ItemSheet.tsx`、`pages/timetable/TimetableSheets.tsx`、`components/FocusPlanSheet.tsx`、`components/ModelPickerSheet.tsx`（第 11 轮） | 桌面 Sheet 宽度统一 `METRICS.sheetWidth`（420） |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 11 轮） | 新增 1 条：度量令牌、9 处引用、周条内边距一致 |
| `apps/nsh-shell/src/pages/TimerPage.tsx`、`components/{FocusPlanSheet,FocusImmersive}.tsx`、`pages/course/{CourseListPage,CourseEditorPage}.tsx`（第 12 轮） | 纯文本按钮补 `paddingTop/Bottom 12`（步进键 44×44）；`FocusPlanSheet` 关闭 / 排法药丸 / 快捷时长同步补高 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs`（第 12 轮） | 新增 1 条：五处纯文本按钮 44pt 命中区抽查 |
| `docs/design/shell-ui-spec.md` | §1.2.1 补内容层标准材质规则；新增 §1.2.2 审查落地与未接项 |

## 4. 验证

- `node --test tests/*.mjs`（`apps/nsh-shell`）：479 项全通过（含 `apple-hig-adoption.test.mjs` 第 3–12 轮补的 30 条：Sheet 令牌、glassBg 兜底、ExamsView、TrendLine、媒体实底、RunDetail、地图 reduceMotion、全 src 焦点环扫描、AiPage 标签/命中区、ModelPickerSheet 把手/手势条、卡片内边距令牌、语义色文字专用令牌扫描（含 `palette()`）、readableOn、theme 令牌成对、渐变令牌、区间条深墨字、hitSlop 抽查与覆盖数、禁用 / 忙碌态语义、AiSettings 错误 / 通知位置与连接器重试、RunToolsSheet 抽屉规范、FocusPlanSheet 滚动与上限、RunPage 关闭键拆分与跟随激活、TimeWheel `accentContrast`、长按结束取消 / 无障碍、小字号下限、课程编辑底部渐隐、地图主题注入、卡片 / Sheet 度量令牌、纯文本按钮命中区；以及 `palette-contrast.test.mjs` 第 5–6 轮扩展的 9 条）。
- `nsh test` 第 11–12 轮回归：`agenda-ui` 1/1、`agenda-narrow-views` 5/5、`agenda-sheet` 6/6、`agenda-detail-sheet` 5/5、`timetable-ui` 5/5、`timetable-settings-ui` 3/3、`ai-model-picker` 3/3、`glass-settings` 5/5、`timer-desktop` 3/3、`timer-mobile` 2/2、`timer-plan-sheet` 8/8、`timer-immersive` 4/4、`timer-focus-log` 2/2 全部通过；`courses-ui` 4/5（「系统预设：能整份开练」为未改动 HEAD 上同样复现的既有失败）。
- 真宿主视觉验收：`nsh test tests/glass-visual.test.tsx --target windows` 通过（23.7s），截图写入 `.tmp-verify/glass/`（`win-low/medium/high-narrow.png`、`win-*-more.png`、`win-high-dark-more.png`）；已逐张确认三档材质有差异、深色面板与选中日文字可读、无白闪。
- `nsh test` 第 8–9 轮回归：`run-ui` 1/1、`run-tools-ui` 1/1、`run-detail-ui` 1/1、`run-detail-app` 1/1、`agenda-ui` 1/1、`agenda-narrow-views` 5/5、`agenda-detail-sheet` 5/5、`timetable-ui` 5/5、`timetable-settings-ui` 3/3、`session-ui` 4/4、`timer-plan` 20/20、`timer-plan-sheet` 8/8、`timer-desktop` 3/3、`timer-mobile` 2/2、`timer-immersive` 4/4、`glass-settings` 5/5 全部通过。
- `nsh test` 第 7 轮回归：`ai-control-center` 3/3、`ai-dock-and-mobile-settings` 3/3、`ai-model-picker` 3/3、`settings-real-data` 15/15、`settings-server-account` 1/1、`app-update-ui` 3/3、`glass-settings` 5/5 全部通过。
- `nsh test` 第 6 轮回归（无头宿主，31 个测试文件全部通过）：`agenda-detail-sheet` 5/5、`agenda-host-data` 2/2、`agenda-narrow-views` 5/5、`agenda-sheet` 6/6、`agenda-source` 8/8、`agenda-ui` 1/1、`ai-control-center` 3/3、`ai-dock-and-mobile-settings` 3/3、`ai-model-picker` 3/3、`app-update-ui` 3/3、`close-guard-ui` 1/1、`fitness-home-ui` 2/2、`fitness-stats-ui` 3/3、`fitness-tools-ui` 1/1、`glass-settings` 5/5、`heart-rate-ui` 2/2、`run-detail-app` 1/1、`run-detail-ui` 1/1、`run-tools-ui` 1/1、`run-ui` 1/1、`session-heart-rate` 1/1、`settings-real-data` 15/15、`settings-server-account` 1/1、`timer-desktop` 3/3、`timer-focus-log` 2/2、`timer-immersive` 4/4、`timer-mobile` 2/2、`timer-plan-sheet` 8/8、`timer-plan` 20/20、`timetable-settings-ui` 3/3、`timetable-ui` 5/5。
- `nsh check -v`：`no type errors`。
- `nsh test` 定向回归（无头宿主）：
  - 第 5 轮通过（语义色改动覆盖的页面）：`agenda-detail-sheet` 5/5、`agenda-sheet` 6/6、`agenda-ui` 1/1、`agenda-narrow-views` 5/5、`timetable-ui` 5/5、`timetable-settings-ui` 3/3、`ai-control-center` 3/3、`ai-model-picker` 3/3、`settings-real-data` 15/15、`run-ui` 1/1、`run-tools-ui` 1/1、`run-detail-ui` 1/1、`fitness-home-ui` 2/2、`timer-desktop` 3/3。
  - 第 4 轮通过：`ai-control-center` 3/3、`ai-dock-and-mobile-settings` 3/3、`ai-model-picker` 3/3、`glass-settings` 5/5、`settings-real-data` 15/15、`close-guard-ui` 1/1、`app-update-ui` 3/3、`timetable-settings-ui` 3/3、`timetable-ui` 5/5、`fitness-stats-ui` 3/3。
  - 第 1–3 轮通过：`glass-settings`、`shell-align-lines`、`agenda-detail-sheet`、`agenda-sheet`、`agenda-ui`、`agenda-narrow-views`、`ai-dock-and-mobile-settings`、`timer-mobile`、`timer-immersive`、`fitness-home-ui`、`run-ui`、`run-tools-ui`、`run-detail-app`、`run-detail-ui`、`session-ui`（最终 4/4）及其它早期批次。
  - `session-ui` 的「长按拎起动作卡片后上下拖动可以改顺序」曾两次失败（`expected 43 to be less than 40`）、同一份代码重跑 4/4 通过；用 `git stash` 回到 HEAD 时该用例通过，恢复全部改动后又通过——判为用例自身注明的长按 / 拖拽计时抖动，不是回归。
  - 既有失败（同样在未改动 HEAD 上复现）：`courses-ui` 的「系统预设：能整份开练…」（`text:当前动作` 超时，屏幕已出现进行中界面）、`run-app-ui` 与 `task-float-ui` 的「去跑步 → 设定目标」用例（按下后直接进入进行中状态）。记为环境 / 既有用例问题。
- 未做：真实 Windows 窗口逐屏截图复检（`tests/glass-visual.test.tsx --target windows`）；第 1–3 轮的视觉变化（内容面板标准材质、窄屏顶部渐隐、Sheet 底色 / 遮罩、媒体标签实底等）建议在下一次真宿主验收时连同三档材质一起抓图确认。
- `ext/rein-run/Cargo.lock` 在 `nsh check` / `nsh test` 时会被工具改写，已还原，未纳入本次改动。

## 5. 逐页审查已定位、尚未落地的项（按优先级）

1. **语义色文字对比度**（HIG 颜色 / 文本对比度）——**第 5–6 轮已落地**：`*Text` 文字专用令牌迁走 130 处文字色；`*Contrast` 深墨字压语义实底；`onAccentMuted` 改墨；`readableOn` 覆盖来源色等任意填充；`label4` 当文字色清理；`brandGrad / avatarGrad / onBrand` 收口品牌 / 头像渐变白字；`HeartRateZoneBar` 区间名改深墨。文字对比度项已清零。
2. **窄屏 <44pt 触控目标**——第 6 轮 129 处 `hitSlop`（命中区 ≈44pt，全 `src` 131 处）＋ 第 12 轮纯文本按钮（`TimerPage` / `FocusPlanSheet` / `FocusImmersive` / `CourseListPage` / `CourseEditorPage`）补 `paddingTop/Bottom 12`、步进键 28→44 后，主路径小目标已收口。仍可在后续把图表 / 徽标里的零星文字动作按同一规则补命中区。
3. **8–9.5px 次级字号**——第 9 轮已把 `WeekGrid` / `MonthView` / `TimetableListPane` 的 8–10.5px 次级文字抬到 10 / 10.5 / 11（考试徽标窄屏 9.5）。其余页面图表 / 徽标里的 9–10px 小字可按同一规则逐页处理。
4. **跑步 / 沉浸页遗留**——第 8–9 轮已落地 `RunToolsSheet` 抽屉规范、`RunPage` 关闭键拆分 / 跟随激活不盖玻璃底 / 长按结束可取消 + 读屏等价操作、`FocusPlanSheet` 滚动与高度上限。仍剩 `RunToolsSheet` 内部少量 10.5px 次级文字与地图底图配色。
5. **颜色硬编码**：语义色、白字、品牌 / 头像渐变、区间条、地图底图 / 轨迹 / 点位已收口（第 5–6、10 轮）；地图按 `colorScheme()` 用 `liberty` / `dark` 两套已验证可用的 OpenFreeMap 样式。剩余仅开关旋钮 / 渐变图形类 `#ffffff`（图形非文字，保留）。
6. **一致性漂移**——第 11 轮已落地：`METRICS.cardRadiusNarrow`（16）统一窄屏内容卡片，`sheetWidth`（420）统一桌面 Sheet 宽度，两份周条内边距对齐 5 / 6；卡片内边距已于第 4 轮统一 `METRICS.cardPad*`，`CourseEditorPage` 渐隐第 9 轮补齐。仍剩 `ModelPickerSheet` 窄屏未做 8pt 外缩（等 NSH `Sheet` 支持的布局方式）。
7. **禁用 / 忙碌态语义**——**第 7 轮已落地**：插件页 `ToggleSwitch` / 注册并安装 / 模板安装 / 授予-撤销 / 一键撤销、设置页检查更新、AI 审批胶囊补 `disabled` + `accessibilityState`（`checked` / `disabled`）与忙碌态文案；`palette()` 语义文字色也纳入扫描。
8. **AiSettingsPage 错误态**——**第 7 轮已落地**：服务商错误 / 通知横幅移出 `subview() === "list"`；连接器错误改为横幅 +「重试」（`props.onRefresh`）。
9. `ModelPickerSheet` 窄屏仍未做左右 / 底部 8pt 内缩（已补把手、手势条、命中区）；若 NSH `Sheet` 的 `popupStyle` 支持外缩，再与 `Inspector` 对齐。
10. 若增加压在训练 GIF / 视频之上的悬浮控件，在 `glass.ts` 增加 `clear` 变体（高透 + 亮底 35% 暗色 dimming），并补进 `GlassSurface` 的 props。
11. NSH 暴露「降低透明度 / 增强对比度」后，把 `glassQuality()` 的默认值 / `palette()` 接到系统开关上；目前由设置页「画面档位」承担降透明度出口。
12. 接入 `fontScale()` 前先收口字号令牌（当前字号散在各组件 `style.fontSize` 数值里），避免逐处乘系数漏改。

## 6. 玻璃材质统一为 Kimi 风格（第 13 轮）

起因：底部搜索胶囊与其它浮动面**不是一套材质**（胶囊有恒定染色 + 方向性描边，圆键 / 条 /
抽屉还是旧的「镜面渐变 + 三条内描边」），同一个界面里两种玻璃并排。这一轮把
`key` / `bar` / `sheet` / `pill` 四类浮动面收敛到同一套参数
（`apps/nsh-shell/src/lib/glassKimi.ts`），内容面板（`panel`）仍按 HIG 用标准材质。

### 6.1 四层配方

| 层 | 参数（深色 / 浅色） | 说明 |
|---|---|---|
| ① 背景采样 | — | 沿用 `<Shader sample_backdrop>` 与 `GlassCaptureProvider`（Android 窄屏一次拍图分发） |
| ② 模糊 | 24dp 语义 → 16pt 采样核；挥动 32 / 16 / 8 点 | 24dp 是 Kimi 的量级（≈半个短边），按采样预算折到 16pt |
| ③ 内阴影 | 10% 黑 / 2% 黑，blur 随短边（圆键 20、条 26、抽屉 30、胶囊 24） | **画在染色之前** |
| ④ 染色 | `glassBg` α 0.68 / 0.52；顶部镜面 0.07 / 0.2 | 恒定值，不按主体色定调 |
| ⑤ 高光 | 1px 方向性：35°、`pow(\|dot(n,dir)\|, 3)`；整圈 0.09 / 0.2，受光侧 0.28 / 0.38 | 只有一条边，不是三条内描边 |
| ⑥ 外投影 | 深色无（只留 0.5px 发丝边）/ 浅色接触影 + 环境影 | 实测胶囊外亮度 = 页面底色 |

### 6.2 网页对照工具揪出的三个实现错误

`apps/nsh-shell/tools/glass-compare.html`（同目录 `glass-reference.jpg` 是实机截图）把
WGSL 逐行直译成 JS，三块画布并排（我们 / 参考 / 实机）+ 像素探针 +
`window.__run({blurDp,taps,refractDp,bandDp,fresScale})`。靠它定位到：

1. **折射带宽度错了 4 倍**：着色器里带高一直是 `refract * 2`，而 Kimi 是「带高 10%、
   位移 20%」（带高 = 位移的一半）。62pt 的胶囊上有 48pt 都落在折射区，整块玻璃
   成了放大镜。新增 `refractBand` uniform，浮动面传 `refract * 0.5`。
2. **内阴影画在了染色之上**：10% 黑整层压在染色后的表面上，顶部被压暗 5/255，
   与实机「顶部比中部亮 15/255」正好相反。移到染色之前后，被 68% 不透明的染色
   稀释到 3%，成为「几乎看不见但摸得到」的暗角。
3. **多余的菲涅尔宽亮带**：旧着色器在边缘 4.5pt 内叠了一道 0.16~0.28 的弧形高光，
   在圆弧上糊出一条塑料倒角。Kimi 的边缘只有 1px 方向性描边，已删除。

### 6.3 噪点量化：先压点数，最后切成真高斯

「颗粒感」不是抖动噪声（纯色背景下 12 点盘的 σ 只有 0.31），而是**高频内容上的采样
方差**：同一块正文区域，12 点 σ=7.3、24 点 σ=3.6、32 点 σ≈2.9、48 点 σ=2.4。
先按点数走了一版（12 → 32，胶囊高频残差 0.45 → 0.35），但 32 点仍与 Kimi 差一个量级。

根因是构造不同：Kimi 用 `RenderEffect` 的真高斯，任何有限点盘都只能逼近。于是改成
**两段式真高斯**：

```
Box（玻璃面）
 ├ View   backdropFilter: saturate(150%) blur(24px)   ← 渲染器做真高斯（D2D / RenderEffect）
 └ Shader 只做折射位移 + 四层材质，采样数 = 1
```

可行是因为 `sample_backdrop` 取的是「本节点绘制前窗口上的像素」
（`vendor/nsh-platform-windows/src/shader.rs`），所以先铺一层只做 `backdropFilter`
的兄弟节点，着色器采到的就是已经糊好的背景，只需再做边缘折射。

着色器里对应 `blurPass` 分支：`blurPass = 1` 时走 `sample_backdrop(clamp(uv + shift))`
单次采样；为 0（平台无 `backdropFilter`，或 Android 窄屏走 §17 的共用采图）时退回 32 点盘。

实测高频残差：胶囊 0.45 → 0.35（32 点）→ **0.10**，Kimi 实机 0.16（含 JPEG 噪声）。
采样预算反而从 32 次降到 **1 次**。

### 6.4 两条路径的取舍

| 场景 | 走法 | 采样数 | 备注 |
|---|---|---|---|
| Windows / 桌面（有 `backdropFilter`） | 真高斯 + 折射 | 1 | 无颗粒，边缘最锐 |
| Android 窄屏（共用采图 §17） | 32 点盘 | 32 | 共用快照是**模糊前**的像素，套真高斯等于白做；且再叠一层 Java 侧模糊会吃光 §17 的收益 |
| Android 12 以下 / 无 shader | 纯 `backdropFilter`（`medium`）或实色（`low`） | 0 | 既有降级链不变 |

### 6.5 验证

- `node --test tests/*.mjs`：529 项全通过（新增 12 条：材质统一 `deepEqual`、
  四类浮动面同一套染色 / 无外影、探针 40/55/59 回归、`kimiTaps`、折射带与高光角度）。
- `nsh check -v`：`no type errors`。
- `nsh test tests/glass-visual.test.tsx --target windows`：三档 + 深色截图已重抓，
  逐张确认无颗粒、无宽亮带、胶囊外无投影。
