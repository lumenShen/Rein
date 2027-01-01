# NSH 壳 UI 设计规范

状态：**原型基线**。数值来自 `apps/nsh-shell/prototype/shell.html` 的实际实现，度量与色值实读自 `docs/design/Apple macOS 27 UI Kit.sketch` 与 `Apple iOS 27 UI Kit.sketch`（两个 .sketch 体积数百 MB 且属第三方资产，只在本地保留，未入库）。真实三端仍以 M0 验证为准，本文件不构成最终设计规范。

## 0. 适用范围

| 项 | 说明 |
|---|---|
| 参考实现 | `apps/nsh-shell/prototype/shell.html`（独立单文件，不依赖仓库其它文件） |
| 数据 | 全部为演示数据，未接 Host API、未接 Rust 领域层 |
| 验收方式 | 无头 Edge + CDP 真实指针事件（脚本与截图为本机临时产物，未入库） |
| 落地目标 | `apps/nsh-shell`（NSH 0.8.0 TSX，已可构建与运行；落地时以本规范为准） |

## 1. 设计语言

- **桌面**：macOS 27 邮箱式三栏（左一栏导航 / 左二栏列表 / 主内容区）+ 每视图独立工具栏。
- **手机**：iOS 27 悬浮式——导航键、Tab Bar、输入框都浮在内容之上，玻璃材质；没有通栏标题栏和分隔线。
- **色彩**：Label 四级 + Fill 五级 + 系统色 + 来源四色；悬浮式只改布局与材质，不改色彩体系。

### 1.1 语义色（浅 / 深）

| Token | 浅 | 深 |
|---|---|---|
| `--label-1` | `rgba(0,0,0,.85)` | `rgba(255,255,255,.96)` |
| `--label-2` | `rgba(0,0,0,.50)` | `rgba(255,255,255,.55)` |
| `--label-3` | `rgba(0,0,0,.25)` | `rgba(255,255,255,.25)` |
| `--label-4` | `rgba(0,0,0,.10)` | `rgba(255,255,255,.10)` |
| `--fill-1..5` | 黑 `.02/.03/.05/.07/.15` | 白 `.02/.03/.05/.08/.14` |
| `--fill-sel` | `rgba(0,0,0,.11)` | `rgba(255,255,255,.11)` |
| `--separator` | `rgba(0,0,0,.10)` | `rgba(255,255,255,.10)` |
| `--accent` | `#0078f0` | `#0a99ff` |
| `--danger / warning / success` | `#f52f32 / #ff8d28 / #26bf4d` | `#ff4245 / #ff9230 / #30d158` |
| `--win-bg` | `#ffffff` | `#1e1e1e` |
| `--sidebar-bg` | `rgba(250,250,250,.80)` | `rgba(12,12,12,.85)` |
| `--list-bg` | `rgba(246,246,246,.86)` | `rgba(22,22,22,.86)` |

### 1.2 iOS 27 悬浮材质

| Token | 浅 | 深 | 来源 |
|---|---|---|---|
| `--ios-accent` | `#0088ff` | `#0091ff` | Kit 强调色 |
| `--ios-sel` | `rgba(120,120,128,.16)` | `rgba(153,153,153,.24)` | 选中底 `#787880 a=.16` |
| `--glass-bg` | `rgba(248,248,248,.72)` | `rgba(44,44,46,.72)` | `#f8f8f8` + backdrop 模糊 |
| `--glass-solid` | `#f4f5f7` | `#2b2b2f` | 低档位的**不透明**等效色（没有模糊时不能留半透明） |
| `--glass-hairline` | `rgba(0,0,0,.10)` | `rgba(255,255,255,.12)` | 玻璃描边 `#000 a=.25` 的实际取值 |
| `--glass-shadow` | `0 0 0 .5px rgba(0,0,0,.10), 0 8px 15px rgba(0,0,0,.06)` | `0 0 0 .5px rgba(0,0,0,.5), 0 8px 15px rgba(0,0,0,.32)` | 悬浮阴影 |
| `--glass-key-shadow` | `0 0 0 .5px rgba(0,0,0,.10), 0 8px 18px rgba(0,0,0,.10)` | `0 0 0 .5px rgba(0,0,0,.5), 0 8px 18px rgba(0,0,0,.40)` | 独立圆键 |
| `--ios-bg` | `linear-gradient(180deg,#eaf3ff 0%,#f4f6fb 38%,#fbf5ef 100%)` | `linear-gradient(180deg,#16233b 0%,#1a1d27 40%,#231f1c 100%)` | 手机窗口底 |

### 1.2.1 玻璃材质的三个档位

「玻璃」在壳里不是一种材质，而是**一档性能预算**。设置 → 外观 → 画面档位可选三档，
所有玻璃面（悬浮键、Tab Bar、浮条、输入条、抽屉）共用同一套实现
（`src/lib/glass.ts` 纯函数 + `src/lib/glassRuntime.ts` 的运行时）：

| 档位 | 底色 | 背景滤镜 | 额外图层 |
|---|---|---|---|
| 低 | `--glass-solid`（**不透明**） | 无 | 无 |
| 中 | `--glass-bg` | `saturate(180%) blur(r)` | 无 |
| 高 | `--glass-bg` 压到 ~0.32（深）/ 0.42（浅） | 无（由着色器单 pass 完成；无着色器时退回中档模糊） | 空的 `<ShaderEffect>` 背景折射层（高斯加权螺旋核模糊 + SDF 外法线边缘位移 + 顶部镜面 + 菲涅尔内高光 + 上下内描边；**不画色散**） |

- **低档必须不透明**：没有模糊时 72% 半透明底压在高对比内容上是一层脏灰，
  所以低档换成 `--glass-solid`（按 `--glass-bg` 叠在窗口渐变上的等效实色取的）。
- **高档的「液态玻璃」通过 `GlassSurface` 挂折射层**（`src/components/GlassSurface.tsx` + `src/lib/glassShader.ts`）：
  外层始终是普通 `<View>`，子节点常驻不随档位或窄/宽屏切换卸载；折射开启时在首个子位置铺一层**空的、绝对定位的 `<ShaderEffect>`**，
  仅调用 `sample_backdrop(uv)` 而不调用 `sample_content(uv)`，避免子节点离屏回读并保留原生文字清晰度、`<Input>` 焦点与命中测试。
  阴影挂在 `<ShaderEffect>` 自身上（位于 `take_backdrop` 之后、着色器位图之前），且不设 `clipPath` 以免裁掉外投影。
- **只有悬浮控制面画折射**：`key / bar / sheet` 默认折射强度分别为 `7 / 9 / 12` 点；内容卡片 `panel` 设为 `0`
  （贴齐布局线不位移），`Rail` / `Panels` 保留 `glassBackdrop()` 的 CSS `backdropFilter`；两者都不在无着色器/无背景滤镜平台上画半透明脏灰。
- **光泽跟着主体色调走**（`glossTone()`）：饱和主体把色相掺 28–34% 进镜面；
  近白主体（L ≥ 0.66）压暗镜面并把倒角换成主体色的加深版；近黑主体（L ≤ 0.06）
  提亮上缘。所有透明度夹在 `[0.06, 0.82]`，由 `tests/glass-material.test.mjs` 守。
- **投影分「两条外影 + 三条内描边」**（`liquidShadow()` / `liquidFrameShadow()`）：「接触影」`0 1px 2px`
  让边缘咬住背景，「环境影」`0 10px 26px`（圆键 / 抽屉）或 `0 8px 20px`（条 / 面板）说明它浮在内容之上；
  内描边是顶缘 1px 强高光、整圈 1px 厚度、下缘 1px 倒角。只有一条中等模糊的投影时玻璃像贴纸，
  只有内描边时又像画在背景上——两者同时存在才有「一块有厚度的玻璃浮着」的观感。
  走折射层（高档）时外框投影改用同一个 `liquidFrameShadow()`，避免「有着色器的设备一种质感、
  降级到 CSS 的设备另一种」。
- **分辨率除数**（`1 / 2 / 4`）同时作用在 CSS 模糊核（`半径 / 除数`）与折射层单 pass 采样数（`12 / 8 / 5` 次；
  单 pass 有效模糊半径按 `0.42×` 收敛并夹在 `[2, 10]` 点，配合高斯径向权重与交错梯度噪声消除高对比文字重影）。
  折射层**不画色散**：没有 R/B 偏移采样，边缘读取就是模糊核本身那 12 / 8 / 5 次。
- **分层：液态玻璃只属于功能层**（Apple HIG《Materials》）：`key / bar / sheet` 是悬浮在内容之上的
  控制面（圆键、工具栏胶囊、Tab Bar、抽屉、输入条），吃上表的液态玻璃图层；内容层的 `panel`
  （卡片、列表行、页面容器）在三个档位一律是**标准材质**——`--glass-bg` 半透明底 + 常规 `glassShadow`，
  不画镜面渐变、不画上下内描边，也不挂逐卡 `backdropFilter`。「Don't use Liquid Glass in the content layer」。
  低档仍是 `--glass-solid` 不透明实底。`ListPane` 行首的来源色不再掺进镜面，来源色只由色点承担。
- **降级链**：高档无着色器时退到「背景模糊」；画不出 `backdropFilter`（如 Linux / GPUI、Android API < 31、未识别运行时或滤镜串被拒）时，
  CSS 面退到**不透明底**，设置页写明当前实际材质与降级原因。

#### 折射层内部的效果层（自底向上）

高档（`liquid`）的每个玻璃面在 DOM 里只有一个空的 `<Shader>` 节点，但片元里是从**底**往**顶**叠的 9 步，
全部写在 `glassShader.ts` 的 `shade()`：

| # | 效果层 | 实现 | 参数来源 | 作用 |
|---|---|---|---|---|
| 1 | 背景模糊 | `sample_glass()` | `blur`、`taps`（12 / 8 / 5）、`uv_min/uv_max` | Vogel 盘 + 多项式高斯权重 + IGN 相位抖动，取背后画面 |
| 2 | 凸透镜折射 | `-sdf_round_box_normal * refract * edge` | `refract`（key 7 / bar 9 / sheet 12 / panel 0） | 沿边缘法线向内位移，玻璃才「有厚度」 |
| 3 | 饱和度提振 | `boost_saturation()` | 固定 1.45，深色 1.25 | 被模糊过的背景补回通透感 |
| 4 | 底色 + 实色兜底 | `mix(solid, vibrant, behind.a)` → `mix(·, tint, tint.a)` | `solid`、`tint` | 取不到背景时压回不透明，绝不画成透明的洞 |
| 5 | 顶部镜面 | 按 `uv.y` 衰减的 `sheen` | `sheen`（`glossTone()`） | 环境光从左上打过来的高光 |
| 6 | 菲涅尔内高光 | `fresnel = (1 - smoothstep(0, 4.5, -d)) * edge` | `sheen`、`dark` | 边缘弧面的「玻璃边」，比发丝描边宽 |
| 7 | 三条内描边 | `rim * 0.25` / `rim * top_side` / `rim * bottom_side` | `rimTop`、`rimBottom` | 整圈厚度 + 顶缘强高光 + 下缘倒角 |
| 8 | 深色收底 | `dark * 0.05 * smoothstep(0.4, 1, uv.y)` | `dark` | 深色主题底部不发灰 |
| 9 | 按压 / 选中态 | `mix(surface, press, press.a * pressAmount)` | `press`、`pressAmount` | 交互反馈 |
| 10 | 外框投影（WGSL 之外） | `liquidFrameShadow()` | 接触影 `0 1px 2px` + 环境影 + 发丝边 | 挂 `<Shader>` 自身，在 `take_backdrop` 之后画，不会被打进折射 |

所以「玻璃层」= **1 个着色器节点 = 9 层片元叠色 + 1 组 CSS 外框投影**。
色散原本是插在第 1 / 2 层之间的第 3 次采样（边缘额外 2 次 R/B 偏移），现已整条删除。

合成走 NSH 0.9.0 的 GPU 路径（`nsh-gpu` / wgpu）。`backdropFilter` 仅在 iOS / macOS / Android 12+ / Windows / Web 启用；
着色器折射在所有支持 `shadersAvailable()` 的非终端平台启用。

### 1.2.2 Apple HIG / Liquid Glass 审查落地

逐条审查见 [`apple-hig-liquid-glass-review.md`](./apple-hig-liquid-glass-review.md)。本规范内的落地项：

- **材质分层**：液态玻璃只给悬浮控制面；内容层 `panel` 用标准材质（见 §1.2.1）。
  变体只用 `regular`——本应用所有悬浮控件都带文字或压在需读清的内容上；`clear` 变体
  （仅用于照片 / 视频等富媒体之上的控件，亮底加 35% 暗色 dimming 层）暂不启用。
- **滚动边缘效果**：窄屏顶栏是悬浮键，主内容列与窄屏列表屏都在悬浮顶栏下沿挂一层
  `NarrowTopEdge`（`src/app.tsx`）：高 `METRICS.narrowHeadH`、`zIndex 4`（工具栏是 5）、
  颜色取 `appBgStart` → 透明渐隐，静止时正好落在内容起点之上；底部渐隐沿用 `appBgEnd`。
- **浮层进出场**：唤出菜单 / 面板统一走 `src/lib/motion.ts` + `motionRuntime.createPresence()`
  （五类层、可打断、遵守减弱动态效果）；控件按压、开关滑块、折叠箭头、Toast 与页面内
  渐进入场统一走 `src/ui/motionTokens.ts` + `src/lib/componentMotionRuntime.ts`，见
  [`motion.md`](./motion.md)。
- **减弱动态效果**：六处自动动画都读 NSH 的 `reduceMotion()`——任务悬浮窗入场、
  抽屉滑出 / 回弹（`Drawer.createDrawerDrag`）、跑步多档位抽屉吸附、周期翻页
  （`Pager`）、运动页放大 / 收起与分页滚动（`SessionPage`）、浏览列表跳转
  （`BrowseView`）。开启后直接落位；手指拖动仍是直接操作，保留跟手。
- **图标与读屏**：`Icon` 与状态栏装饰图标的 Canvas 设 `accessibilityElementsHidden` /
  `importantForAccessibility="no-hide-descendants"`，语义由外层控件的
  `accessibilityLabel` 承担（每个可交互图标键都已带标签）。
- **语义色：填充 / 图标与文字分开**：`accent / danger / warning / success` 保持 vivid 原色，
  只用于填充 / 图标 / 描边；`<Text>` 的 color 与 `fg` 映射一律走 `accentText / dangerText /
  warningText / successText`（浅 `#0059b8 / #b31317 / #8f4a00 / #0d6e2d`，深 `#5cb8ff /
  #ff8588 / #ffa24a / #40d866`），在 `winBg / glassSolid / sheetBg / ctlBg` 与自身 `*Soft`
  上均 ≥ 4.5:1。压在语义实底上的文字走 `accentContrast / dangerContrast / warningContrast /
  successContrast`（深墨 `#05080d`，四种实底两套明暗均 ≥ 4.72:1）；`onAccentMuted` 改墨字 96%。
  来源色等任意填充用 `contrast.ts` 的 `readableOn()`（亮底深墨 / 暗底白二选一）。
- **卡片 / Sheet 度量令牌**：窄屏内容卡片圆角统一 `METRICS.cardRadiusNarrow`（16），桌面 Sheet
  宽度统一 `METRICS.sheetWidth`（420）；Agenda 与 WeekView 两份周条都用 `paddingTop 5 /
  paddingBottom 6`，同一切换不再跳 2px。
- **正文卡片统一规格**：设置、AI（正文 / 记忆 / 审批）、插件、番茄钟、运动等页面的主文本卡片
  共用同一套几何——内边距窄 / 桌统一 `METRICS.cardPadNarrow / cardPad`（16），圆角
  `cardRadiusNarrow`（16）/ `radiusCard`（10），描边与轻投影统一 `cardOutline()` 或窄屏
  `hairlineShadow`；桌面纸面统一 `panelBg`（不再用 `fill1` 充当卡片底），窄屏走标准材质
  `glass("panel")`。页面主列相邻卡片间距统一 `METRICS.cardGapNarrow / cardGap`（12 / 14），
  主内容左右对齐线沿用 16 / 20。AI 消息里助手与用户卡片同几何（用户卡片靠右并用强调色），
  不再用 6px 窄气泡内边距和逐条变形的尾巴圆角；插件页卡片内的列表只用发丝分隔线，不再给
  每一行写 `fill2 / fill3` 灰底；番茄钟主内容宽度不再被左二栏内容撑出窗口。
- **地图配色跟随调色板**：`RunMapLibre` 的瓦片底色 / 轨迹 / 起点终点 / 定位光晕 / 箭头全部读
  WebView 注入的 `RUN_THEME`（`palette.mapBg / accent / winBg`）；按 `colorScheme()` 在
  OpenFreeMap `liberty`（浅）与 `dark`（深）之间切换，不再写死浅色十六进制与单一亮色样式。
- **长按类操作要有无障碍等价路径**：`HoldToEnd`（结束跑步）补 `onTouchCancel`、卸载时清理
  `setInterval`、`disabled` 时立即停；读屏用 `accessibilityActions`「直接结束跑步」+
  `onAccessibilityAction`，不必完成 5 秒长按。进度遮罩用 `onAccentBadge` 令牌。
- **小字号下限**：`WeekGrid` / `MonthView` / `TimetableListPane` 的 8–10.5px 次级文字
  抬到 10 / 10.5 / 11（窄屏考试徽标 9.5）；其余页面图表 / 徽标继续按同一规则收口。
- **课程编辑底部滚动边缘**：悬浮「＋ 添加动作」下方 96pt `winBg` 渐隐，`pointerEvents: none`、
  `zIndex 5`（低于按钮 6）。
- **跑步抽屉 / 地图浮键 / 计划 Sheet**：`RunToolsSheet` 与动作详情 / 心率抽屉同一套规范
  （`DrawerGrabber` + `createDrawerDrag`，窄屏左 / 右 / 底 8、桌面右 / 底 16，四角 26）；
  `RunPage` 关闭键独立 40pt 玻璃圆键，标题胶囊只放文字 / 徽标，「跟随」激活只改 `accentText` +
  `accessibilityState.selected` 不覆盖玻璃底；`FocusPlanSheet` 内容包 `Scroll`，窄 / 桌
  `maxHeight: "84%"`，选中排法与主按钮文字 `accentContrast`；`TimeWheel` 选中态同。
- **禁用 / 忙碌态**：忙碌或禁用时不止清 `onPress` / 降 `opacity`，同时传 `disabled` 与
  `accessibilityState`（开关带 `checked`）；审批胶囊忙碌时显示「正在提交…」并拦截重复点击。
  页面错误横幅用 `dangerSoft` 底 + `dangerText` 文案 +「重试」按钮（`AiSettingsPage` 服务商 / 自动放行 /
  连接器一致），且放在子视图判断之外，不因切换子视图消失。
- **纯文本按钮**：`role="button"` 的 `Text`（计时器「安排 / 专注模式」、专注计划关闭 / 排法 /
  快捷时长、沉浸层暂停 / 结束 / 退出 / 强制模式、课程编辑 / 删除 / 关闭 / 取消）补
  `paddingTop/Bottom 12`，步进键直接 44×44；视觉字号不变、命中区 ≈44pt。
- **触控目标**：窄屏小键按 `(44 − 最短边) / 2` 补 `hitSlop`，视觉尺寸不动、命中区 ≈44pt；
  全 `src` 已覆盖 131 处（工具栏 / 面板关闭、AI 输入条与附件移除、任务浮窗、模型选择、
  跑步地图键、月视图、周期 / 课表底栏、各 Sheet 关闭、步进 / 勾选、课程 / 插件 / 设置 / 计时器页小键）。
- **渐变与彩条上的文字**：`brandGrad`（Rail 品牌块）/ `avatarGrad`（Rail 与设置头像）两套模式
  每端色标都深到白字 ≥ 4.81:1，渐变上文字统一 `c().onBrand`；`HeartRateZoneBar` 区间名用深墨
  `c().accentContrast`（五种 vivid 填充上 ≥ 4.7:1），不再靠 textShadow 撑白字。
- **材质上的对比度**：深色 `label3` 从 0.47 提到 0.50——0.47 只在 `winBg` 上过 AA，
  压在 `glassSolid / sheetBg / ctlBg / glassBg` 上只有 4.32–4.44:1；现在全部深色材质表面
  ≥ 4.72:1。`palette-contrast.test.mjs` 已把材质表面与 `glassBg` 半透明合成纳入 AA 断言。
- **键盘焦点可见**：`theme.focusRing()` 给出 2pt 强调色 `outline` + 2pt 间距（不占用
  `boxShadow`，不盖玻璃投影）。**全 `src` 所有 `role="button"` 的 `View` / `GlassSurface`**
  （47 个文件、317 处，含各页面、设置、AI、插件、日程 / 课表 Sheet、模型选择与任务浮窗）
  都用 `focusVisibleStyle={focusRing()}`；`GlassSurface` 透传 `focusVisibleStyle`。
  `tests/apple-hig-adoption.test.mjs` 逐个开标签校验无遗漏。只在键盘把焦点移上来时出现，指针点击不留环。
- **卡片内边距**：`SettingsPage` / `AiSettingsPage` / `PluginsPage` / `PluginSurfacePage` /
  `PluginErrorView` 的 `cardStyle` 统一走 `narrow ? METRICS.cardPadNarrow : METRICS.cardPad`（16），
  不在页面里写死 14 / 12。
- **媒体与 Sheet 小修**：`AiPage` 小字不再拿 `label4` 填充色当文字色；AI「删除记忆」补
  `accessibilityLabel` + `hitSlop 12`；`ModelPickerSheet` 窄屏补 `grabberStyle`、底边距
  `homeBarSlot()`、关闭键 `hitSlop 8`。
- **Sheet 材质与遮罩**：`Sheet` 面板底统一走 `sheetBg`（与被 `sheetSurface()` 的抽屉同料，
  不再拿内容纸色 `panelBg` 顶替）；遮罩收进 `sheetScrim` 令牌（浅 `0.28` / 深 `0.46`），
  不在页面里硬编码 `rgba(0,0,0,0.28)`。`RunToolsSheet` 改用 `sheetSurface()` + `METRICS.sheetRadius`。
- **媒体上的文字**：训练媒体上的处方标签 / 加载提示垫 `glassSolid` 实底胶囊 + `label1`，
  不把 `label3` 小字直接压在照片 / 动画帧上。
- **地图相机动画**：`RunMapLibre` 的跟随 / 全览 / 缩放经 WebView `motion` 消息接收
  `reduceMotion()`，开启时 `duration` 归零直接落位（与六处原生动画同一策略）。
- **未接入的辅助功能开关**：NSH 0.9.0 只暴露 `reduceMotion` / `fontScale` /
  `screenReaderEnabled`，没有「降低透明度 / 增强对比度」的响应式 accessor；本应用的
  「画面档位 = 低」就是不透明实底的降透明度出口。`fontScale` 暂未接入（字号是显式数值）。

### 1.3 来源四色（日程块）

`--src-timetable #0078f0`、`--src-agenda #6155f5`、`--src-fitness #26bf4d`、`--src-nutrition #ff8d28`（深色对应 `#0a99ff / #7163ff / #30d158 / #ff9230`）。

## 2. 桌面端

### 2.1 网格与度量

| 项 | 值 |
|---|---|
| 网格 | `rail 216px / list 300px / content 1fr`；行 `status / rail+list+toolbar / rail+list+content` |
| 标题区与工具栏高度 | 统一 `52px` |
| 列表行高 / 选中底 / 圆角 | `32px` / `--fill-sel` / `8px` |
| 工具栏按钮 | 高 `30px`、最小宽 `30px`、圆角 `6px`、图标 `15px`、字号 `12px` |
| 搜索框 / 分段控件 | 搜索框高 `30px`、圆角 `8px`；分段控件内边距 `2px`、圆角 `8px`、按钮高 `24px`、圆角 `6px` |
| 窗口圆角 | `12px` |
| 时间轴 | 小时高 `56px`、时间列 `64px` |
| 侧栏折叠 | `--rail-w: 64px`（⌘/Ctrl+B） |

### 2.2 每视图工具栏

| 视图 | 左侧（lead） | 右侧（tools） |
|---|---|---|
| 日程 | 前一天 / 今天 / 后一天 | 时间尺度分段（日；周、月未实现）+ 搜索日程 + 新建日程 |
| AI | **设置** | **历史记录搜索** |
| 番茄钟 | — | 同步胶囊 + 提示音 + 专注模式/收起 + 跳过 + 重置（主 CTA 仍在页面主卡） |
| 插件 | 筛选分段（全部 / 活跃 / 未激活） | 搜索插件 + 安装插件 |
| 设置 | — | 搜索设置 |

### 2.3 窗口控件（按平台）

| 平台 | 位置 | 规格 |
|---|---|---|
| macOS | 左一栏标题区 | 14px 圆点，间距 9px；悬停显示符号 |
| Windows | 右上角 | 46×32 文字按钮，关闭键悬停红底 |
| Linux（GNOME） | 右上角 | 26px 圆形按钮，间距 6px |
| 手机 | 不显示 | 只有状态栏 + Home 指示条 |

### 2.4 AI 页特例

`--list-w: 0px` 且 `.list` 隐藏：AI 只有一个会话面，会话占满左二栏 + 主内容两列。

### 2.5 左二栏由页面登记

左二栏不是壳按页面名硬编码的（`App` 里那条「其它一律日程浏览」的兜底曾让插件、设置、
运动、营养的左二栏全部显示日程日历）。每一页在 `apps/nsh-shell/src/leftPanes.ts` 登记自己那一列：

| 取值 | 页面 | 那一列是什么 |
|---|---|---|
| `browse` | 日程 | 浏览列：日期轴 + 当天条目 |
| `list` | 插件 / 设置 / 运动（含全部记录、历史统计）/ 营养 / 插件明细页 | 这一页自己的列表（`demoList` 投影：标题、计数、行、选中态、搜索） |
| `plan` | 番茄钟 | 「安排专注」面板（`FocusPlanSheet variant="column"`） |
| `timetable` | 课表 | 学期 / 周 / 课程 / 考试列 |
| `none` | AI / AI 控制中心 | 不占左二栏，整列让给主内容区 |

未登记的页面落到 `list`：拿自己的列表，缺投影时列表头如实写「缺投影」，**不会**退化成日程日历。
新增根级页面要一并登记，`tests/left-pane.test.mjs` 会点名漏登记的那一页。

### 2.6 页面壳（PageShell）

每一页都由同一套壳渲染，页面只交内容。四个统一控件各有唯一实现，数据来自
`src/shell/registry.ts` 的一条登记：

| 控件 | 实现 | 由谁决定 |
|---|---|---|
| 标题栏 | `src/shell/TitleBar.tsx`（排版委托 `components/Toolbar.tsx`） | `chrome.titleBar`（当前所有页面统一走标准标题栏） |
| 标题按钮区 | `src/shell/toolbars/*.ts` + `src/toolbar.ts`（管线） | 每页一条 builder，登记在 `registry.ts` |
| 主内容区 | `src/shell/PageShell.tsx`（`scroll` / `fill` / `composer`） | `chrome.fill` / `chrome.bottomInset` / `chrome.narrowPaddingTop` |
| 底部导航页签 | `components/TabBar.tsx` | `activeId = activeTabFor(page)`（二级页高亮父页） |
| 页内抬头 | `src/shell/PageHeader.tsx` | 页面自己（内容区第一块，如「我的与设置」） |

**层级与逐级返回**：`mainPage → settingPage → modelSettingPage` 这样表达——

| 页面 | `kind` | `parent` | 返回键 `chrome.back` |
|---|---|---|---|
| 主页 / 日程 / 运动 / AI / 番茄钟 / 课表 | `root` | — | `none` |
| 插件 / 设置 / 营养 / 演示页 | `root` | — | `pane`（回自己的清单屏） |
| 全部记录 / 历史统计 | `sub` | `fitness` | `hierarchy` / 统计页 `pane` |
| AI 控制中心 | `sub` | `ai` | `hierarchy` |
| 课表设置 | `sub` | `timetable` | `hierarchy` |
| 插件明细 `plugin:<id>` | `sub` | `plugins` | `hierarchy` |
| 服务商详情 `ai-provider` | `sub` | `ai-settings` | `hierarchy`（第三层） |

返回键只有一个入口：标题栏里那颗 `backToList` → `backToList()` → `planShellBack()`
（`src/shell/pageStack.ts`）。判定顺序：注册表语义 → 层级栈里的上一页 → 声明的父页 →
回本页根路由。**层级栈与浏览历史分开记**：历史里混着同一页的列表屏 / 详情屏与详情浮层
（`/agenda/items/:id`），拿它当层级用会退回一个用户看不见的状态。

**宽屏也有返回键**：二级页（`back: hierarchy`）在宽屏标题栏左侧直接给一颗「返回父页」，
不再由页面在内容区自绘（AI 控制中心以前自己画一颗「返回对话」，与窄屏胶囊长得不一样）。

**设置页的标题栏写「设置」**：当前分区由内容区的分区胶囊与左二栏选中态表示。以前标题栏
写的是选中分区的名字，窄屏进了详情屏反而看不出自己在哪一页。


**宿主里不再有「按页面名分叉」**（§2.6 的四个控件对应四个注册表字段）：

| 以前写在宿主里的判断 | 现在读 | 取值 |
|---|---|---|
| `applyRoute` 里七页的「窄屏先落哪一屏」 | `chrome.pane` | `list`（缺省）/ `content`（任何宽度）/ `narrow-content`（仅窄屏） |
| `toggleMobileSearch` 的 `agenda \| fitness-stats` 特判 | `chrome.searchDrivesPane` | 搜索键是否与清单屏联动 |
| `src/app.tsx` 同步胶囊的 `agenda \| timetable` 特判 | `chrome.hideSyncWhenCramped` | 标题栏本来就挤满的页面 |
| `children()` 的十七项白名单 | `chrome.render` | `route`（走 `routes.tsx`）/ `custom`（宿主特例） |

三级页面（`ai-provider`）的路径是 `/ai/settings/providers/:id`，由 `detailPath("ai-settings", id)`
生成。**只带参数的详情页没有根路径**：`planShellBack` 的父页来自注册表，不需要 `rootPath`
兜底；`tests/page-shell.test.mjs` 与 `tests/left-pane.test.mjs` 用示例 id 走 `detailPath` 做往返校验。

**新增一页**（三步）：

1. `src/routeTable.ts` 加路径与 page id；
2. `src/shell/registry.ts` 加一条登记（`kind` / `parent` / `title` / `tabBar` / `chrome` / `toolbar`）；
3. `src/leftPanes.ts` 登记它的左二栏。

第 2、3 步漏了会被 `tests/page-shell.test.mjs` 与 `tests/left-pane.test.mjs` 点名；返回键行为由
`tests/page-stack.test.mjs`（纯逻辑）与 `tests/shell-back.test.tsx`（点下去真回得去）守。

## 3. 手机端

断点：`@container shell (max-width: 820px)`。窄容器下左一栏与左二栏合并为「列表屏 → 详情屏」的推送式导航（`data-pane="list|content"`）；桌面端始终两栏并列，忽略 `pane`。

| 项 | 值 |
|---|---|
| 状态栏 | 高 `44px` |
| Home 指示条 | `134×5px`，距底 4px |
| 悬浮导航键 | 圆键 `48×48`、圆角 24；返回胶囊 `‹ 标签`；列表屏只有居中标题 |
| Tab Bar | 主胶囊高 `62px`、圆角 `31px`、内边距 `4px 6px`；单个 tab 高 `54px`、圆角 `27px`、图标 `24px`、字号 `10px`；**常驻**主页圆键 `62×62`；胶囊与圆键间隙 `8px`；左右边距 `16px`（= 对齐线 `METRICS.gutterNarrow`） |
| 列表行 | 最小高 `52px`、圆角 `16px`、玻璃材质 |
| 详情 Sheet | 圆角 `26px`、grabber `36×5px`、最大高 72% |
| 搜索 | **日程页顶栏左侧**的圆键（`搜索日程`），按下展开成整行胶囊搜索条；二级清单页（全部记录 / 历史统计）同样在顶栏左侧。底栏不再有搜索键 |
| 对齐线 | 页面内容、悬浮工具栏、Tab Bar、常驻输入区、底部悬浮行共用 `16px`（桌面 `20px`）。卡片左边缘 == 底栏左边缘 == 顶栏第一颗键左边缘 |

## 4. Tab Bar 容量与收纳

**容量规则**：主胶囊固定 **5 个槽位**（390px 宽下每槽 53px；图标 24px + 10px 文字）。标签数 ≤5 时全部直出，不出现「更多」。

**溢出规则**：标签数 >5 时，前 4 个直出，其余按导航顺序收进主胶囊末尾的「更多」键，「更多」占第 5 槽。

| 项 | 规格 |
|---|---|
| 「更多」键 | 与 tab 同高 `54px`、圆角 `27px`；未收纳当前页时显示 `⋯`（描边加粗到 3）+ 文案「更多」；当前页在收纳内时显示该项图标 + 短名 + 选中底 |
| 收纳面板 | 宽 `min(240px, 100% - 24px)`、圆角 `26px`、内边距 `6px`、`max-height: calc(100% - 200px)` 且可滚动；行高 `52px`、圆角 `20px`、图标 `22px`、字号 `15px`；当前项选中底 `--ios-sel` |
| 面板定位 | 右边缘对齐「更多」键右边缘（主页圆键常驻，因此这个位置固定，不再每次重绘重算）；底边落在 **Tab Bar 之上 `8px`**，紧贴「更多」键的上沿——菜单要从这颗键长出来，跟着输入框走会把菜单推到离手指 70pt 的地方（见 `motion.md` §4）。打开期间面板覆盖输入区，属于浮层的正常遮挡 |
| 收起方式 | 点面板外、Esc、选某一项、切换视图 |
| AI 页 | 底栏与其它页完全一致（主页圆键常驻，几何不随页面变化）；会话页自带历史搜索，自己管搜索 |
| 桌面端 | 不受容量限制，侧栏列出全部视图 |

演示入口：原型工具条「标签 5 / 6 / 7」追加演示标签（课表、营养，占位页），用于验证容量与收纳。

## 5. AI 会话

| 规则 | 说明 |
|---|---|
| 单一超长会话流 | 不做会话列表、不做会话切换与重命名；`messages` 即全部历史，微信/Telegram 式 |
| 消息分组 | 同侧连续消息收平内侧圆角；换人或换天才出现尾巴；日期分隔 chip |
| 气泡 | 桌面 `max-width: min(72%, 580px)`、圆角 18；手机 `max-width: 84%`、圆角 20；用户消息用强调色 |
| 常驻输入框 | 任何视图都在窗口底部；AI 页时就是会话输入框，其余视图点一下跳进会话 |
| 输入框跳转 | 聚焦即切到 AI 会话并保持焦点（输入框节点不重建，页面重绘不丢焦点） |
| 顶部入口 | 左「设置」（长记忆 / 跨端续接 / 完成通知）、右「历史记录搜索」 |
| 历史记录搜索 | 覆盖会话区、输入即时过滤、关键词高亮、点结果跳回原文并高亮 1.4s |
| 输入条 | 窄屏两行：上行输入，下行左「模型芯片」、右发送/停止圆键；桌面单行。模型芯片显示当前模型与上下文大小，点开模型选择 Sheet |
| 模型选择 | 服务商分页签 → 模型清单（显示名 + 模型 ID、上下文与能力）；底部「管理服务商」跳 AI 控制中心；未配置时显示空态与去添加入口 |
| 流式 | 光标 + 输入条右侧停止键；生成中仍可输入，键盘提交即插话（取消当前 Run 并保留已生成部分，标「已停止」） |
| 启用条件 | 由 AI 插件四态决定：停用时常驻输入框隐藏，AI 页显示未激活说明 |

### 5.1 模型配置页

AI 控制中心「模型与服务商」不再把每个服务商的全部字段摊在首页：首页只显示当前生效模型与
渠道摘要（首字头像、名称、模型数、密钥尾码/未填写、可用状态点），点一行进入详情子页
（Base URL / API Key / 测试连接 / 模型清单与切换 / 删除），「编辑服务商」再进入表单子页；
列表末尾是「添加服务商」。详情/编辑/添加是 AI 控制中心内的页内子视图（窄屏沿用列表→详情），
不叠 Sheet；模型选择仍用 Sheet。准则 A/B/C 不变：打码密钥、规范化 base URL、警告与
`requested_missing` 始终可见。

输入条只显示来自 `/v1/providers` 的上下文容量，不显示没有服务端数据支撑的「已用百分比」；
Rein 当前没有思考深度/渠道登录/余额接口，不画这些 DSH Go 有而 Rein 没有的控件。

## 6. 插件四态对 UI 的影响

`installed / enabled / entitled / supported` 四态全部满足才算活跃。活跃 → 常驻输入框与 AI 页可用；任一不满足 → 输入框隐藏、AI 页给出未激活说明。Host API 每次调用重新鉴权（原型用演示按钮呈现 `PERMISSION_DENIED`）。

## 7. 交互与快捷键

- ⌘/Ctrl + B：折叠 / 展开侧栏。
- ⌘/Ctrl + 1..N：切换视图（N 为当前视图总数，含演示标签）。
- Esc 依次关闭：收纳面板 → 历史记录搜索 → 详情 Sheet。
- 点当前标签：回到列表屏；AI 页回到最新消息并聚焦输入框。

## 8. 已知缺口（未验证 / 未实现）

- 悬浮导航键、Tab Bar、收纳面板的进出场已统一走 `src/lib/motion.ts`（见 `motion.md`）；控件级反馈与页面内卡片渐进入场统一走 `motionTokens.ts` + `componentMotionRuntime.ts`（`IosEmptyState` 等已接入），列表级联通过 `createRevealMotion({ preset: "listItem", index })` 按需启用。
- 手机端用固定 370px 宽的手机框演示，未验证真机安全区、动态岛、输入法顶起与旋转。
- 全部为演示数据，未接 Host API、插件宿主与 Rust 领域层。
- 原型的真实指针验收只在无头 Edge 上做过；NSH 侧目前只验证到键盘与渲染，指针交互未验收。
- 桌面窗口控件在 NSH 侧由平台绘制（Windows 右上角原生三键），不再由壳自绘；macOS / Linux 的控件位置未验证。

## 9. 与真实实现的边界

`apps/nsh-shell` 已用 NSH 0.8.0 的 TSX 重写并可运行（`nsh build` / `nsh check` 通过，Windows 原生窗口逐屏验收）。本规范仍是 UI 基线，但 NSH 与 Web 的能力差异导致以下偏离：

| 规范/原型写法 | NSH 侧实现 |
|---|---|
| CSS 文件 + CSS 变量 | `src/theme.ts` 的调色板与度量，按 `colorScheme()` 切换浅/深 |
| `@container shell (max-width:820px)` | `windowSize().width <= 820`（NSH 不支持容器查询） |
| 三栏 CSS Grid（grid-template-areas） | flex 行 + 列（NSH 的 grid 不支持 areas） |
| `color-mix(in srgb, …)` | `withAlpha(hex, alpha)` 预先算好 |
| `::before` / `::after` 伪元素 | 显式子视图 |
| 时间轴 `repeating-linear-gradient` 网格线 | 每小时一条 1px 视图 |
| 列表里的周条（桌面端） | 周条只渲染在日程页（`weekDays`），列表栏不再重复 |
| 图标 SVG | `Canvas` + `Path2D`（NSH 没有 SVG 组件） |
| 窗口控件 CSS 模拟 | 平台原生控件，工具栏按 `titleBar().right` 让位 |
| 页面 `width:100%` 自适应 | Scroll 的内容宽度不受视口约束，必须用 `windowSize().width - 左栏宽` 显式给出，否则页面会溢出到窗口右缘 |
| 默认 `box-sizing: content-box` | `width:"100%"` 与 padding 同时出现时必须显式 `boxSizing:"border-box"` |
| 默认 `flex-shrink: 1` | NSH 默认不收缩，工具栏各段需显式 `flexShrink` / `minWidth` / `overflow:"hidden"` 才不会被平台控件挤出 |
| 组件体内读调色板 | 组件体内的读取不参与响应式追踪，必须写成 `const c = () => palette()` 并在 JSX/style 里以 `c()` 调用，深浅色才会切换 |

NSH 版本、工具链哈希与三端构建依赖仍待 M0 锁定后再写入构建清单。
