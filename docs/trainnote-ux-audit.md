# 训记（TrainNote）UX 拆解

> 本文是 `docs/trainnote-analysis.md` 的**下一层**：那份文档回答"它是什么、值不值得学"，
> 本文回答"打开后第一眼是什么、点几下能开始训练、每一个数字长在哪里"。
> 已有结论（三套设计系统拼合、字号 10–12、69 个 Page、`tabular-nums`）不重复，只引用。

**证据来源**：`C:\Users\Administrator\Downloads\com.trainnote.rn.apk`（428,999,976 B）。
解包到 `target/apk-trainnote/`，核心是 `assets/index.android.bundle`（29,296,800 B，**明文 JS**，
以 `var __BUNDLE_START_TIME__` 开头，`__d(` 模块 7,892 个）。中文文案在 bundle 里是 `\uXXXX` 转义，
所有检索在解码后的副本 `target/apk-trainnote/analysis/bundle-decoded.txt` 上做。
分析脚本 `target/apk-trainnote/analysis/bundle.py`（模块切分 + 依赖解析 + 文案提取）。

---

## §0 一句话结论

**它凭什么好用：训记把"一次训练"当成一个跨越页面的长会话，而不是一个页面。**

具体是三个决定：

1. 训练一旦开始就变成**全局浮层**（可拖动的计时胶囊），你可以去翻历史、看统计、查动作，训练不中断；
   App 被杀掉后 `tryRestoreTrainFromCrash()` 在 800 ms 后自动恢复（`4041`）。
2. **开始一次训练的最短路径是 1 次点击**（今日预约卡），空训练 2 次，模板 3 次；入口在中指可达的
   底部标签栏正中间（`classic-tab-bar-add-btn`）。
3. 它用**形状**而不是文字回答"练得怎么样"：日历格子染色、身体前后热力图、柱形趋势、PR/1RM 徽章。

它的色板和字号密度是历史包袱（见 `trainnote-analysis.md` §7.1），**不值得学的那部分我们已经写过**；
本文只补"它做对的交互结构"和"它做错的交互细节"。

---

## §1 信息架构

### 1.1 根结构（两个 Stack 套一层 Tab）

```
NavigationContainer
└─ ql.Navigator  initialRouteName:"Main"        ← 根 Stack（3887）
   ├─ Main      → Xl()                           ← 整个应用真正的内容栈
   ├─ EditPlan  → T.default
   └─ SharePage → h.default

Xl() = Gl.Navigator (TransitionPresets.SlideFromRightIOS, headerShown:false)
├─ Tabs                → Vl()                   ← 底部 5 标签 + 中央 CTA
├─ Train               → 4184   options:{gestureEnabled:!1}    ← 训练中，禁侧滑返回
├─ TrainerTrain        → 6837   options:{gestureEnabled:!1}
├─ FollowTrain         → 7044   options:{gestureEnabled:!1}
└─ … 共 276 个 Screen（下面分组）
```

**关键事实**：`Train` 与 `Tabs` 是**同级**，训练页是 push 在标签栏之上的，所以训练中看不到底部标签栏。
这比"训练中隐藏 tabBar"更彻底：**整棵标签树被压到下一层**，返回手势也被关掉
（`options:{gestureEnabled:!1}`），退出走编辑器的 `goBack: () => o.gobackCheck()`。
截图里"没有底部标签栏"的观感由此而来。

### 1.2 底部 5 标签 + 中央 CTA（`3887` 模块）

| 槽位 | 路由 | 文案（`LocalStrings`） | 图标 |
|---|---|---|---|
| 1 | `Home` | 训练 | 24×24 SVG |
| 2 | `Statistics` | 统计 | 24×24 |
| **3** | **`adding-btn`（不是路由）** | **训练（`BlueBottomTraing`）** | 渐变胶囊，无图标 |
| 4 | `NewMovement` | 动作（可在设置里关掉：`default_render_movement_page`） | 24×24 |
| 5 | `History` | 历史 | 24×24 |
| 6 | `Me` | 我的 | 24×24，带 BBS 未读角标 |

CTA 的插入位置是硬编码的：

```js
for (O = 0; O < l.routes.length; O++) { var k = l.routes[O]; F.push(k); 1 === O && F.push({key:"adding-btn"}); }
```

即"统计"之后、"动作"之前 —— 视觉上正好居中。**它是"新建"而不是"训练"**：点开是一张全屏
快速创建面板（见 §2）。

标签栏参数（`7627`，`getClassicTabBarLayout`）：

| 断点 | CTA 宽×高 | CTA 左右外距 | 行内边距 | 标签字号 |
|---|---|---|---|---|
| ≥600 | 64×40 | 24 | 16 | 11 |
| ≥440 | 64×40 | 14 | 10 | 11 |
| ≥360 | 64×40 | 8 | 6 | 11 |
| <360 | **56**×40 | 6 | 4 | **10** |

容器：`height: 55 + (IsIphoneX ? 32 : 8) + (isZoom ? 16 : 0)`，`paddingTop:8`；
选中 `opacity:1`，未选中 `opacity:0.35`；CTA 圆角 16，渐变 `#7baff8`/`#86e497` → `THEME_COLOR`。

### 1.3 每页职责（276 个路由按职责归并）

| 组 | 代表路由 | 职责 |
|---|---|---|
| **训练主流程** | `Train`(4184) / `SingleTrainPage` / `TrainDataPage` / `TemplatePage` / `TemplateEditPage` / `PlanPage` / `EditPlan` / `NewMovement` | 开始、记录、结束一次训练；模板与计划的编辑 |
| **统计** | `Statistics`（非会员 `6550` / 会员 `6794→6795`）/ `StuHistory`(7117，内嵌新版 `7137`) / `YearStatement2025` / `MonthStatement2025` / `PeriodAnalysis` / `DataPPL` / `BodypartData` / `ComparePage` | 周期报表、部位、动作表现 |
| **历史** | `History` / `StuHistory` / `ViewTrainData` / `EditHistory` / `RecycleBin` / `CopyToHist` | 日历、某天详情、数据修补 |
| **动作库** | `ExeDatabase` / `ExePage` / `AddExePage` / `ReplacementPage` / `Substitution` / `MovementSelection` | 动作检索、替换、自定义 |
| **小工具** | `PlatesPage` / `DumbbellPage` / `OneRmCaculatorPage` / `CardioPage` / `LogPage` / `Fasting` / `TDEEPlannerPage` / `GoalNutritionPlannerPage` / `FoodScanPage` | 杠铃片配重、1RM、TDEE 等纯计算 |
| **穿戴** | `AppleWatchDesc` / `SamsungWatchLogsPage` / `HUAWEIHealthAuthPage` / `OPPOHealthAuthPage` / `WearOSTestPage` / `XiaoMiAuthPage` / `RONGYAOWatchDesc` | 授权、连接、日志、排障 |
| **商业** | `Vip` / `VipTrail` / `PaymentConfigPage` / `PaymentTroubleshootingPage` / `MonthStatement2025`(分享图) | 会员与支付 |
| **合规** | `PersonalInformationList` / `ThirdPartySharingList` / `DeleteUserPage` / `ChineseGovPage` / `Agreement` | 隐私与备案 |
| **教练端** | `TrainerPage` / `TrainerStudentManager` / `TrainerScheduleBoard` / `StudentSending` / `StuHistory` | 私教场景（另一套权限） |
| **UGC/社区** | `BBS` / `Article` / `NoteList` / `Posting` / `ChallengeRanking` | 内容与挑战 |

体量证据（模块字节数，`sorted(len(mod_text))`）：

```
494     2,514,316 B   ← 动作库正文（含部位/要点/替代动作）
7500    1,141,870 B   ← 动作库数据
434       896,837 B   ← 动作中英/繁翻译表
4185      179,424 B   ← 训练编辑器（代码量第一）
5154      135,566 B   ← 自选器械计划
5413      132,602 B   ← 官方计划内容
4041      105,479 B   ← 首页
```

**结论**：这是一个"内容（动作库 4.5 MB）+ 记录器（4185/4041）"的应用，
工具页与穿戴页是长尾。`trainnote-analysis.md` §7.3 说"69 个 Page 一半是一次性工具"，
这里的 276 个路由把同一件事量化了。

---

## §2 训练流程的点击数实测

### 2.1 三条入口，点击数是 1 / 2 / 3

| 场景 | 路径 | 点击数（从冷启动算） | 证据 |
|---|---|---|---|
| **今天有预约** | 打开 → 点"预约"卡片 | **1**（若命中递增规则会先弹规则确认） | `6460`：卡片 `onPress: () => this.startTrain(l)` → `createTrain` → `StartTrain({pastProps})` |
| **今日训练（今天已有排课）** | 打开 → 点"今日训练"卡片 | **1** | `6492` → `routinePress` → `K.default.StartTrain({pastProps:t})` |
| **空训练** | 打开 → 中央 CTA → "新建训练" | **2** | `5068` → `indexPageSelectDispatch("train")` → `4041`：`setTimeout(() => StartTrain({pastProps:{}}), 200)` |
| **用模板开始** | 打开 → 切"个人模版"页签 → 卡片 → "用模版开始训练" | **3**（若上次停在模版页则 **2**） | `6281` 记住 `PlanAndTemplate_default`；`5927` 卡片 `onOpenTemplate`；`5929` 主按钮 `template_start` |
| **继续上次训练** | **没有这个入口** —— 因为训练从未离开 | 0（浮层常驻）/ 0（崩溃后自动恢复） | 见 2.3 |

### 2.2 中央 CTA 展开的是什么（`5068`）

不是"开始训练"按钮，而是一张**全屏快速创建面板**，6 个大图标
（`iconSize = period_hide ? 60 : 50`，屏宽 < 350 时再乘 0.9）：

| 顺序 | 文案 | key | 落点 |
|---|---|---|---|
| 1 | 新建训练 | `train` | `StartTrain({pastProps:{}})`（空训练） |
| 2 | 新建有氧 | `cardio` | `CardioPage` 以 root modal 打开 |
| 3 | 新建 HIIT | `HIIT` | `navigate("NewHiitTrainer")` |
| 4 | 休息日 | `REST` | 事件 `Add_REST_DAY_OPEN`，直接写入当天休息日 |
| 5 | 身体数据 | `Body` | `navigate("Body")` |
| 6 | 经期记录 | `Period` | `navigate("Periods")`（可在设置隐藏） |

交互细节（可迁移）：Android 背景 `rgba(0,0,0,0.8)`、iOS `BlurView blurType:"dark"`；
图标逐个 `Animated.spring` 弹出（`stiffness:70, damping:150, mass:0.2`，间隔 50 ms）；
关闭按钮是底部居中的 40×40 白色圆形；按下有 `vb_light()` 触感；Android 硬件返回键直接关闭。
`PRO` 功能打一个 `#faad14` 圆角胶囊（`borderRadius:40`，字号 10）。

### 2.3 训练会话本身是一个浮层，不是一个页面

`StartTrain`（`4180`）不是"启动器"，而是**训练中的迷你播放器**：

```js
// 4180
borderRadius:28, height:56, borderWidth:1.5, borderColor:THEME_COLOR,
backgroundColor:THEME_BK_LIGHTER            // 悬浮胶囊
Text: train_is_running  fontSize:10          // "训练中"
Text: Fsec(time) fontSize:15, fontVariant:["tabular-nums"]   // 00:13
chevron 14 rotate -90                        // 点击展开
```

- 用 `PanResponder` 拖动，松手 `Animated.spring({friction:7, tension:40})` 吸附到边界；
- `onMinimal()` 收起成更小的节点，`maximal()` 展开成全屏（`translateY` 从 window 高度滑入）；
- 正在训练时 `startProps()` 有值，所有"再开一次"的入口都会走 replace 分支而不是叠加会话；
- **崩溃恢复**：`4041.componentDidMount` 里 `setTimeout(() => tryRestoreTrainFromCrash(), 800)`，
  读到 `readTrainRecoveryCache()` 就直接 `StartTrain({pastProps: 恢复数据})`，连手表 `watchId` 一起恢复。

**这就是为什么它不需要"继续上次训练"按钮** —— 训练从开始到结束都是一层浮在导航之上的 UI。
`trainnote-analysis.md` §3 从截图看到"训练中无标签栏"，真实机制是"训练是根栈上的兄弟页面"，
而"训练中的常驻"是靠这个浮层。

### 2.4 一次训练内部：记录一组要几下

| 动作 | 控件 | 尺寸 / 证据 |
|---|---|---|
| 点重量格 | 输入框 | `input:{width:54, height:26, borderRadius:8, padding:4}`（`4186`） |
| 输入 | **自定义键盘**，不是系统键盘 | `5091` 的按键：加一组 / 一键改 / 向上 / 向下 / 记录左右 / 递减组 / 热身组 |
| 确认该组 | 勾选图标 14×14 | 未勾选整行 `opacity:0.4`（`5964`） |
| 休息计时 | 行内 `开始计时` 按钮 `height:26, minWidth:54, radius:4` | 手动或自动 |

> **拿不到**：静态分析无法确定"输入 60kg×8"究竟是几次触摸（取决于自定义键盘的布局与
> 是否自动跳格），这里不做猜测。

---

## §3 列表与卡片的呈现方式

训记有三套列表形态，分别对应三种对象。**共同点：没有一条是"整行文字"，都是"左边一个信息块 + 右边一个数字/状态"**。

### 3.1 模板卡（首页 pager 第二页）：2 列网格瓦片

常量来自 `6138`：

```js
TEMPLATE_GRID_COLUMNS = 2
TEMPLATE_CARD_HEIGHT = 140
TEMPLATE_CARD_MARGIN_HORIZONTAL = 8
TEMPLATE_CARD_MARGIN_BOTTOM = 16
TEMPLATE_ROW_HEIGHT = 156
TEMPLATE_GRID_OUTER_MARGIN = 8
getTemplateCardWidth = (w) => (w - 48) / 2
```

| 位置 | 字段 | 规格（`5927`） |
|---|---|---|
| 左上 | 模板名 | `fontWeight:"bold"`，`numberOfLines:2`，`maxWidth: w-72` |
| 右上 | "…" 菜单 | 32 高、`borderRadius:8`、图标 14；`delayLongPress:320` 长按拖拽 |
| 中部 | 前 5 个动作名，逗号连成一段 | `numberOfLines:3`，`color:T_COLOR(.7)` |
| 左下 | 星期徽章 `一 二 三…` | `fontSize:9`，`THEME_COLOR`，`fontWeight:"bold"` |
| 左下 | `每 N 天执行一次` | `fontSize:9` |
| 右下 | `Siri` | `fontSize:10`，`T_COLOR(.35)` |
| 容器 | 卡片 | `borderRadius:16`，`backgroundColor:THEME_BK_LIGHTER`，`TouchableHighlight`（按下整卡变 `THEME_BK_LIGHT`） |
| 拖拽态 | 虚线占位 | `borderRadius:16`、`borderWidth:1.5 dashed`、`THEME_COLOR`、文案"放到这里" 12/600 |

菜单 8 项（iOS）/ 6 项（Android）：生成分享二维码、安排到周期、添加到 Siri、编辑、复制、移动、导入日历、删除。

### 3.2 今日训练卡：一行一张，右边一个完成度

`6492`：容器 `width: WIDTH-32`、`borderRadius:8`、相邻间距 8。
右侧完成度是纯文字三态（`V` 组件）：

| 状态 | 显示 | 字号 |
|---|---|---|
| 0% | `GO!` + 24×24 图标 | 13 / bold |
| 进行中 | `37%` | 20 / bold |
| 100% | `1:05`（时:分）+ `全部完成` | 20 / bold + 10 / `.25` |

卡片内容：`标题`（默认 `第 1 练` / `Workout #1`）、两个带图标的小数字（`动作` 数 / `组数`，
`H` 组件：图标 + 文案 + 数值）、右侧完成度、模板色。长按 → 编辑；点击 → 直接开始。

### 3.3 预约卡（首页最上面一块）

`6460`：`backgroundColor:THEME_BK_LIGHTER, padding:16, borderRadius:12, marginBottom:16`；
标题 bold，副标题 `N 个动作`（`fontSize:10`），块标题"预约"16 bold，右侧"预约安排 →"，
下方提示"长按可取消预约"（12 / `.5`）。点击 = 创建今天的训练并进入。

### 3.4 历史 = 日历，不是列表

`History` 页（`6943`）是三个分类的历史：**训练 / 体重&体脂 / 饮食**（`switchHistoryCategory`），
主体是 `react-native-calendars` + **自定义 day 单元**（`5948`）：

```js
renderDay = (props) => <Day ... colorSetting titleSetting monthSetting
                          fontSizeSetting calendarWidth app_color color_scheme
                          hasPeriodDrop={...} dayLayout={...} />
```

也就是说，**每个日历格子里可以放"当天训练的颜色 + 标题 + 字号设置"**，不是一个圆点。
配套设置 4 项：工作日历颜色、标题、月视图、**字体大小**（`HistoryFontSizeSetting`）；
另有"每周开始时间""设置日历标题""回到本月""月报/年报"入口、经期标记 `periodMap`。

某一天的更多操作（`LocalStrings`）：编辑数据 / 复制到今天 / 复制到 / 移动到某天 / 存为模版 /
生成分享图 / 一键打勾 / 标记为没用手表 / 热量消耗。

### 3.5 一次训练的详情页：标题 + 4 个数字 + 动作块 + 组行

`5964`（`ViewTrainData`）：

| 区域 | 内容 | 规格 |
|---|---|---|
| 标题 | 训练名 | `fontSize:20, bold, maxWidth:270`；右侧"设置颜色"按钮 `borderRadius:8, paddingHorizontal:16`，底色 = 训练色，文字色由 `reverseColor()` 自动取黑/白 |
| KPI 条 | 热量消耗 / 训练容量 kg / `16:24~17:09` / `M月D日` | 4 个 `StatCell`：大数字 + 单位 + 下方 hint 文案 |
| 备注 | 备注正文 | `backgroundColor:T_COLOR(.05), borderRadius:16, padding:16`；学员签名图高 72 |
| 动作块 | 48×48 圆形图标（`borderRadius:40, borderWidth:1`）、动作名 16 bold（紧凑 14）、`容量` 11 + 难度色 | 超级组显示"组合"二字，子动作缩进 `marginLeft:64` |
| 组行 | 序号（宽 32，10 号，`.7`）/ 重量 / 次数 / 单位 12 / ✓ 14 / 用时（宽 56，10 号）/ RPE 10 | 未完成整行 `opacity:0.4` |
| 徽章 | `重量.PR`、`1RM` | `borderRadius:40, borderWidth:1, fontSize:9` |
| 递减组 | 左侧 1px 竖线 + 缩进 8 | 子行序号从 2 开始 |

### 3.6 训练中的动作卡

`4186`：`container:{padding:16, marginBottom:12, marginHorizontal:12, borderRadius:16}`。
三档图标尺寸（默认 / `big` 32 / `large` 42）**和**一个 `largeTextMode`（输入框 46×38、行高 52），
这是给"健身房手抖 / 远视"准备的。每行：序号 + 重量输入 + 次数输入 + 勾 + 计时 + 备注 + 递减组。

---

## §4 数据可视化的形式与指标

| # | 形式 | 出现的页面 | 表达什么 | 实现证据 |
|---|---|---|---|---|
| 1 | **身体热力图（前/后两面 SVG）** | 新版统计 `7137`（经 `StuHistory` 7117 进入）；首页"数据统计"卡（`6274`，当前版本**不可达**，见 §7.3） | 本期每个肌群的**完成组数** | `6274`：颜色 `rgba(9,109,217, α)`，`α = 0.45 + 0.55 × (本部位/最大部位)`；空值 `rgba(183,195,211,0.5)`；两个 SVG 各 `(WIDTH-48)/4` 宽 × 126 高，按 `gender` 换男女身形 |
| 2 | **柱形趋势** | 新版统计"训练趋势"（`7137`） | 按周/月/年汇总的**每次容量**或**每次时长** | 柱 `width:"64%", maxWidth:30, borderTopLeftRadius:3, height: max(5, v/max×100)%`；空柱高 2、色 `T_COLOR(.08)`；标签 9 号、按 `ceil(n/10)` 抽稀；点柱显示数值 |
| 3 | **日历热力（GitHub 式）+ 月柱** | `YearStatement2025`（`7598`） | 全年训练足迹、月度时长走势、最长连续天数 | 文案 `训练节律 / 月度时长走势 / 全年日历 / 低 / 高 / 最长连续 N 天`；`heatLevels` 4 级 |
| 4 | **4 级色阶调色板** | 年报/月报主题（`7573`） | 热力强度 | `heatLevels:["#E6E9EF","#F5B8B2","#E66B60","#D92D20"]`（红主题），另有橙/蓝/青/绿/白 5 套；同时含 `chartStroke / radarBg / radarStroke / streakColor / bodyEmpty / bodyLine` → 说明这一代报表还有**雷达图**与**连续天数**色彩语义 |
| 5 | **折线 / 饼 / 可缩放柱（老统计链路）** | `DataDetail`、`BodypartData`、营养页等（`4735` 被 `4718/6550/6571/6589/6619` 引用） | 容量趋势、时间/部位占比 | 内嵌 `react-native-chart-kit`：`LineChart{bezier:true, strokeWidth:1, withDots:data.length<10, width:WIDTH-32, height:244, withInnerLines:false}` + 自定义 `decorator` 气泡；`PieChart{centerR:40, width:WIDTH-32, accessor:"times"}`（`6091`）；另有手写柱图，`barWidth` 可在 4–20 之间**缩放**、点柱激活 |
| 6 | **KPI 数字 + 较上期增量** | 新版统计顶部（`7137`） | 上课次数 / 每周频率 / 训练容量 / 训练时长 / 完成组数 / 平均强度 RPE | 每张卡带 `较上期`、`+12%`、`上期无记录`、`暂无变化` 四种增量态 |
| 7 | **百分比 / 完成度** | 今日训练卡（`6492`）、计划卡（`6845`） | 今天这套练到几成 | `GO! → 37% → 1:05 + 全部完成`；计划按钮文案 `继续训练(63%)` |
| 8 | **颜色编码（无图，只有色）** | 日历格子、模板卡星期徽章、动作难度、PR/1RM、`WorkoutColor` | 训练类型 / 部位 / 难度 / 记录 | 模板色由 `colorMap[templateid]` 注入；日历 `colorSetting` 决定格子底色 |

**最值得注意的一条**：`7137` 的每一块图表下面都有一行**口径说明**（`fontSize: ~10`, `T_COLOR(.45)`），
例如"容量按现有训练容量规则折算为 kg；变化只描述记录差异""热身组不计入完成组数与容量"
"每个动作计入一个主分类；复合动作的辅助肌群不重复计数，组数不等同于肌肉刺激程度"。
它承认"数字只是记录，不是真相"——这是数据型产品最容易漏掉的一层。

**另一个值得注意的事实**：这套最好的统计 UI 目前只在 `StuHistory`(7117) 这条链路里被引用
（`7137` 的 importers 只有 `7117` 与 `7141`）；主 `Statistics` 标签里，非会员拿到的是 `6550`
（文案含 **"PRO版统计"**），会员拿到的是 `6794→6795`。也就是说**最新一代统计先给了教练/学员场景**，
普通用户要等灰度。

---

## §5 视觉参数

### 5.1 主题 token（`1940`，唯一的全局主题）

```js
dark:  T_COLOR: rgba(255,255,255,a)  THEME_BK:#28272c  THEME_COLOR:#59b269
       THEME_COLOR_LIGHT:#495c4d  THEME_BK_LIGHT:#333237  THEME_BK_LIGHTER:#46454b
       Icon_COLOR:rgb(120,120,120)  PAGE_BK:#28272c
light: T_COLOR: rgba(0,0,0,a)        THEME_BK:rgb(235,235,235)  THEME_COLOR:#007AFF
       THEME_COLOR_LIGHT:#d7e5f8  THEME_BK_LIGHT:#F4F4F4  THEME_BK_LIGHTER:white
       Icon_COLOR:rgb(170,170,170)  PAGE_BK:white
```

**注意 `THEME_COLOR` 在明暗两种模式下不是同一个品牌色**：浅色是 iOS 蓝 `#007AFF`，
深色是绿 `#59b269`。同一个"开始训练"按钮，白天是蓝的，晚上是绿的（见 §6.7）。

特例色板（说明"统一 token"并未落实到全部页面）：

| 场景 | 值 |
|---|---|
| HIIT 页（`6931`） | `THEME_BK:#000000`, `THEME_BK_LIGHTER:#1C1C1E`, `THEME_COLOR:#0A84FF` |
| 训练中页（`4184`） | `backgroundColor:"#30344E"`（深蓝灰，固定，不随主题） |
| 标签栏残留 | `backgroundColor:"#F4AF5F"`（橙），被上层 style 覆盖后失效 |
| 新报表语义 token（`7497`） | `textSecondary .58`, `textTertiary .38`, `separator .08/.10`, `warning #D97706/#FFB74D`, `danger #DC2626/#FF8A80`, `sheetOverlay rgba(0,0,0,.4/.62)` |

`7497` 这套语义 token 只服务"AI 生成计划"这一条新链路 —— 说明产品正在**局部**做 token 化，
但旧页面仍直接写 `T_COLOR(.xx)`。

### 5.2 圆角

全 bundle `borderRadius` 频次（前 12）：

| 值 | 次数 | 典型用途 |
|---|---|---|
| 8 | 677 | 输入框、小按钮、内层块 |
| 16 | 436 | **卡片**（模板卡、动作卡、备注块） |
| 12 | 360 | 次级卡片（预约卡） |
| 40 | 347 | 圆形（图标底、胶囊、关闭键） |
| 4 | 223 | 极小元素（勾选块、色点） |
| 10 / 14 / 18 | 181 / 154 / 108 | 中间档 |
| 20 / 24 | 93 / 66 | 弹层、模态（`modalContainer:24`） |
| 999 | 63 | 全胶囊 |

**规律：8 是控件，16 是卡片，24 是弹层，40 是圆。** 四档就够。

### 5.3 字号

| 字号 | 次数 | 角色 |
|---|---|---|
| 12 | 1,244 | 正文/次要 |
| 16 | 877 | **小标题**（"今日训练""预约"） |
| 13 / 14 / 15 | 564 / 504 / 310 | 正文与按钮 |
| 11 | 384 | hint / 单位 |
| 10 | 302 | 极小标注（组号、`N 个动作`） |
| 18 | 284 | 页内大标题（"教练模块"） |
| 20 | 163 | **大数字**（百分比、详情标题） |
| 9 / 8 | 107 / 98 | 徽章（PR、星期）—— 已在可读性下沿 |
| 24 / 22 / 28 | 78 / 56 / 26 | 计时、报表数字 |

字重：`bold` 1,868 次 ≫ `600` 375 ≫ `700` 184 ≫ `500` 108 ≫ `400` 73。
**它几乎不用常规字重**，靠 bold 建立层级，这也是"信息密度高"的观感来源之一。

### 5.4 间距

| 属性 | 分布 |
|---|---|
| `padding` | 16 (675) > 8 (322) > 12 (205) > 20 (54) > 24 (36) |
| `paddingHorizontal` | 16 (596) > 12 (211) > 8 (164) > 14 (132) > 10 (121) > 20 (114) |
| `marginTop` | 8 (459) > 16 (371) > 4 (260) > 12 (183) > 6 (126) |

**是严格的 4 pt 栅格，16 是页面边距。** 这条比它的色板有价值得多。

### 5.5 关键组件尺寸（可直接抄）

| 组件 | 规格 |
|---|---|
| 标签栏 | 高 `55 + 安全区(32/8)`，`paddingTop:8`；CTA 64×40 或 56×40，圆角 16 |
| 模板卡 | 2 列，`(W-48)/2 × 140`，圆角 16，列距 16，行距 16，外边距 8 |
| 预约卡 | `padding:16`，圆角 12，间距 16 |
| 今日训练卡 | 宽 `W-32`，圆角 8，间距 8 |
| 训练动作卡 | `padding:16`，水平外边距 12，圆角 16，卡间距 12 |
| 组输入框 | 54×26，圆角 8，内边距 4 |
| 行内计时按钮 | 高 26，最小宽 54，圆角 4 |
| 训练浮层胶囊 | 高 56，圆角 28，边框 1.5，计时 15/等宽 |
| 头部操作按钮 | 图标 22–24，圆形底 38（圆角 19） |
| 动作缩略图 | 48×48 圆（圆角 40）+ 1px 描边 |
| 弹层 | 圆角 24，`modalOverlay` 内边距 16/24 |

### 5.6 字体系与数字

APK 内字体：`MiSans-Normal.otf`(6.6 MB) / `MiSans-Demibold.ttf` / `Oswald-Medium.ttf` /
`Rajdhani-Regular.ttf` / `BebasNeue-Regular.ttf` / `Alimama-ShuHei.ttf` / `HappyZcool-2016.ttf`。
代码里显式使用的数字/标题字体主要是 Oswald。

**更重要的是排版策略而不是字体**：`fontVariant:["tabular-nums"]` 出现 **136 次**，
`adjustsFontSizeToFit` **110 次**（长标题自动缩字而不是截断），
`numberOfLines` 534 次。这三者加起来，才是"数字不抖、标题不破版"的原因。

### 5.7 可访问性投入（比预期高）

| 指标 | 次数 |
|---|---|
| `accessibilityLabel` | 555 |
| `accessibilityRole` | 583 |
| `testID` | 344 |
| `maxFontSizeMultiplier` | 12（刻意限制系统字号放大上限，防止布局炸） |
| `largeTextMode`（训练页） | 有，输入框与行高整体放大 |

---

## §6 给 Rein v3 的 10 条可执行改进

> 目标文件都是 `apps/nsh-shell/src/`，token 都取自 `theme.ts`（`Palette` / `METRICS`）。
> 每条写清：**改什么 / 为什么 / 不做会怎样**。

### 1. 把"训练会话"做成全局浮层，而不是一个页面

**改什么**：`pages/SessionPage.tsx` 已经是全屏沉浸页（顶栏 `收起 / n/N 组 / 结束`，底部 54px 实底胶囊）。
把它从"写在路由里的全屏页"提升为**壳层常驻的会话**：新增 `WorkoutSessionProvider`，
右下角渲染一个高 44、圆角 22 的胶囊（宽随内容，描边 1.5px `palette().accent`），
显示 `训练中` + `mm:ss`（`fontVariant:["tabular-nums"]`），点击展开 `SessionPage`；收起时不卸载组件。
启动时读一次未结束会话：第一版可以只落一个本地草稿文件（等价于训记的 `readTrainRecoveryCache`），
服务端侧等 P1 的 `workout:` 流就绪后再把草稿投影成会话，有未结束的会话就自动挂回胶囊。
**为什么**：训记的做法（`4180` + `4041.tryRestoreTrainFromCrash`）证明：一次训练通常横跨几十分钟，
期间用户一定会去看历史/统计/消息。会话必须是**导航之上的一层**，才能同时满足"不中断"和"能离开"。
**不做会怎样**：训练只能做成模态页，用户一退出去查上次重量，会话就断；再进来只能重新开始，
而这正是"记录型应用"最不可接受的失败（丢数据）。

### 2. `FitnessPage` 首屏加一个"开始训练"主按钮（拇指区）

**改什么**：`pages/FitnessPage.tsx` 现在只有 `heading + stats + entries`，没有任何"开始"。
在窄窗（`NARROW_BREAK` 以下）固定一个底部居中按钮（高 44，圆角 22，`accent` 底），
宽窗放在 stats 右侧；点击 → 打开"新建训练 / 从模板 / 空训练"三选一（学 `5068` 的快速创建面板，
但只放 3 项，不要 6 项）。
**为什么**：训记最短路径是 **1 次点击**（今日预约卡）。v3 的健身页目前是纯浏览页，
用户看完数据还得去想"从哪儿开始"。
**不做会怎样**：健身页只能"看"，不能"做"；用户会继续用外部 App 记录，
v3 的数据永远是导入进来的死数据。

### 3. 把记录的"一行文字"拆成结构化数字区

**改什么**：`FitnessEntryView` 的 `title`（现在是迁移时拼好的 `"胸推日 · 2 个动作 5 组 2362.5kg"`）
改成结构化字段 `{name, sets, volume, durationMin, exercises}`（取自 `workout:` 流或迁移写入的结构化载荷，
而不是从标题字符串里二次解析），行内布局改成：
左侧 96 宽的日期/时间列（保持不变）→ 中间标题 → **右侧 2×2 数字格**（容量 / 组数 / 动作数 / 时长，
`fontSize: 13`, `tabular-nums`）；容量作为唯一加粗项（`fontSize:15, 600`）。
**为什么**：训记的详情页把同样四个数字摆成一条 KPI 带（`5964`：热量 / 容量 / 时长 / 日期），
用户**扫一眼**就知道这次练了多少；而 v3 现在是让人读一句话。
**不做会怎样**：列表行越长越像日志，用户不会横向对比，容量趋势永远只能进统计页才看得到。

### 4. 用身体热力图回答"最近练了哪块"

**改什么**：在 `FitnessPage` stats 下面加一张 200 高的卡片：正面/背面两个简化人形 SVG
（可以用 8–10 个 path 拼），按部位完成组数映射到 `accent` 的 4 级透明度
（`alpha = 0.18 / 0.36 / 0.60 / 0.90`），空值用 `palette().fill3`。
下方一行图例：`胸 12 组 · 背 9 组 · 腿 0 组`。
**为什么**：训记在 `6274` 里就是这个做法（`rgba(9,109,217, α)`，α = 0.45 + 0.55×占比），
在 `7137` 里升级成按性别换身形。这是"一张图替代一句话"的典型：`胸/背/腿` 的比例，
用文字要读 3 个数，用图只要 0.5 秒。
**不做会怎样**：用户只能看到"总容量"这种一维数字，练偏了（比如一个月没练腿）永远发现不了。

### 5. 统计页必须给"较上期"，并且给口径脚注

**改什么**：统计页每个 KPI 卡下方加一行 `较上期 +12%`（涨用 `success`，跌用 `label3` 不用 `danger` ——
掉量不等于错误），无上期数据时写 `上期无记录`；图表下方 11 号 `label3` 写一句口径，
例如"容量 = 组数 × 重量 × 次数；热身组不计入"。
**为什么**：`7137`（经 `StuHistory` 进入的新版统计）的四个增量态
（`较上期 / 上期无记录 / 暂无变化 / 暂无可比记录`）
把"没有数据"和"数据是 0"区分开了，这是一条很容易漏的产品细节。
**不做会怎样**：用户看到"容量 2362 kg"没有任何参照，数字再准也不产生"我在进步"的判断，
统计页就退化成一张报表。

### 6. 历史首页用日历，格子里放"颜色 + 标题"

**改什么**：`FitnessPage` 增加"列表 / 日历"切换；日历格子（约 44×44）用条目色（新增 `color` 字段，
默认 `sourceColor("rein.fitness")`，有模板色时用模板色）的 12% 透明度作底 + 左上 3px 竖色条，
格内显示训练名首 2 字（9–10 号）；今天加 1px `accent` 描边。
**为什么**：`5948` 的自定义 day cell 支持 `colorSetting / titleSetting / fontSizeSetting` 三套设置，
说明"日历格子里放什么"是它的核心可配置项 —— 因为健身是**按周循环**的行为，
日历能直接暴露"这周练了 3 天，周三空着"。
**不做会怎样**：倒序列表只能回答"我上次练了什么"，回答不了"我这周规律吗"。

### 7. 一个强调色，不随明暗切换

**改什么**：保持 `Palette.accent` 在明暗两套里都是 `#0a99ff`（v3 现在已经是），
并在 `theme.ts` 的注释里写明"强调色不随 scheme 变化"。
**为什么**：训记是反例 —— 浅色 `#007AFF`（蓝）、深色 `#59b269`（绿），同一个"开始训练"按钮
在两种模式下是两个颜色；再加上训练页固定 `#30344E`、标签栏残留 `#F4AF5F`，
一个 App 里出现 4 个互相不协调的主题色。
**不做会怎样**：如果哪天为了"深色更好看"改了 `accent`，截图、图标、插件来源色全部要重配，
而且用户对"这个 App 是什么颜色"的记忆会碎掉。

### 8. 结束训练用底部 sheet，不要把开关塞进 Alert

**改什么**：`SessionPage` 顶栏的「结束」胶囊（`accessibilityLabel="结束训练"`）现在直接调用 `onFinish`。
改成先弹底部 sheet（`borderRadius: METRICS.sheetRadius`），内含：本次摘要（时长 / 容量 / 组数）、
一个"写入日程"开关（默认开）、主按钮"完成"、次按钮"完成并分享"、文字按钮"放弃本次"。
**为什么**：训记把它做成 `Alert("完成训练")`，**在 Alert 里塞了一个 Apple Health 开关**
（`4185` 的 `Ft` 组件），iOS/Android 的 Alert 都不保证能稳定承载自定义控件；
而且"完成并分享"和"完成"并排，误触就多发一条朋友圈。
**不做会怎样**：一旦要加第三个选项（比如"保存为模板"），Alert 就装不下了，只能再叠一层弹窗。

### 9. 字号与圆角只用四档，别再加 9/10

**改什么**：在 `theme.ts` 固化 `TYPE = {caption:11, body:13, title:16, display:20}` 与
`RADIUS = {ctl:8, card:12, sheet:24, pill:999}`（`METRICS` 已有 `radiusCard:10`，改成 12 与卡片规格一致），
新代码只允许引用这两组常量。
**为什么**：训记的字号有 15 档在用（8/9/10/11/12/13/14/15/16/17/18/20/22/24/28），
其中 8–11 号累计 891 次；常用圆角值也有 12 档。它不是没有规范，是**规范被特例吃掉了**。
**不做会怎样**：每加一个页面就多两个字号，半年后又是一个"看起来像同一个 App 但哪里都不齐"的界面。

### 10. 新工具进"插件/工具"，不进主导航

**改什么**：杠铃片配重、1RM、TDEE 这类小工具放 `PluginsPage` 下的"工具"分组（或 `rein.fitness` 插件提供的
路由），主导航只保留按"域"划分的入口（日程 / 健身 / …）。
**为什么**：训记 276 个路由全在同一个根 Stack 里，`WearOSTestPage`、`PaymentTroubleshootingPage`、
`ChineseGovPage` 与"训练"平级；结果是返回栈深、深链难做、`gestureEnabled` 要靠逐个关。
v3 的 `components/TabBar.tsx` 已有 `splitTabs()` 溢出折叠，一旦把工具塞进主导航，
它会被折叠进"更多"，等于**把工具藏得更深**——比放进工具页更糟。
**不做会怎样**：等 v3 有了第 15 个工具页，要么塞进设置页（找不到），要么塞进主导航，
最后一定是被 `splitTabs` 折进"更多"里的一堆平铺入口。

---

## §7 证据附录

### 7.1 解包与定位

```bash
# 明文 JS bundle，非 Hermes 字节码
python -c "print(open('target/apk-trainnote/assets/index.android.bundle','rb').read(48))"
# b'var __BUNDLE_START_TIME__=this.nativePerformanceNow?nativePerfor'

# 模块数 / 页面数（bundle 是单行，必须用 -o 计数，不能用 grep -c）
grep -o "__d(function(" assets/index.android.bundle | wc -l                       # 7892
grep -o '\.Screen,{name:"[A-Za-z0-9_]*"' assets/index.android.bundle | sort -u | wc -l   # 276
```

> 注：`grep -c` 在单行 bundle 上只会返回 1；上面所有计数都是先 `grep -o` 再 `wc -l`，
> 或者走 `target/apk-trainnote/analysis/bundle.py` 的 `MODS`。

中文在 bundle 里是 `\uXXXX`，所以先解码再检索：

```python
# target/apk-trainnote/analysis/bundle.py 里做的是同一件事：切片 → 解 \uXXXX → 正则
dec = re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), txt)
```

### 7.2 关键命中片段

**底部标签栏（`3887`）**

```js
// 中央 CTA 的位置：1===O 时插入
for (O = 0; O < l.routes.length; O++) { F.push(l.routes[O]); 1 === O && F.push({key:"adding-btn"}); }

// 容器与未选中态
{testID:"classic-tab-bar", height:55+(g.IsIphoneX?32:8)+(W?16:0), paddingTop:8}
Text{ color:S, opacity:P?1:.35, fontSize:C.labelFontSize, marginTop:6 }
// CTA
LinearGradient{ colors:[branchs({light:"#7baff8",dark:"#86e497"}), app_color.THEME_COLOR],
                style:{borderRadius:16, backgroundColor:app_color.THEME_COLOR} }
Text{ color:"white", fontSize:C.ctaFontSize, fontWeight:"bold" }   // BlueBottomTraing
```

**首页渲染顺序（`4041` `render()`）**

```js
renderTopButton(t,a,n), createElement(Se.default),
createElement(ScrollView,{contentContainerStyle:{position:"relative",paddingBottom:96}},
  foodWidget...,                                   // ① 饮食记录卡（可折叠）
  createElement(View,{style:{paddingHorizontal:16,paddingBottom:16}},
     xe,                                            // ② 预约
     ze,                                            // ③ 今日训练
     Ae),                                           // ④ 当前计划进度 + 即将到来
  renderViewPager(t,a,n))                           // ⑤ 计划库 / 个人模版 / 个人计划
```

**"新建训练"= 2 次点击（`4041.componentDidMount`）**

```js
e.indexPageSelectListener.push(function(a){
  if (a === IndexPageSelectorConstants.TRAIN) setTimeout(function(){ K.default.StartTrain({pastProps:{}}) }, 200);
  ...
})
```

**训练浮层（`4180`）**

```js
{ borderRadius:28, height:56, borderWidth:1.5, borderColor:n.THEME_COLOR,
  backgroundColor:n.THEME_BK_LIGHTER }
Text{ color:n.THEME_COLOR, fontWeight:"600", fontSize:10 }   // train_is_running
Text{ color:n.THEME_COLOR, fontWeight:"bold", fontSize:15, fontVariant:["tabular-nums"] }
```

**崩溃恢复（`4041`）**

```js
setTimeout(function(){ t.tryRestoreTrainFromCrash() }, 800)
// → readTrainRecoveryCache() → buildNormalizedTrainPropsFromRecoveryCache()
// → K.default.StartTrain({pastProps:n})
```

**模板网格常量（`6138`）**

```js
TEMPLATE_GRID_COLUMNS=2; TEMPLATE_CARD_HEIGHT=140; TEMPLATE_ROW_HEIGHT=156;
TEMPLATE_GRID_OUTER_MARGIN=8; getTemplateCardWidth = t => (t-48)/2
```

**组输入框（`4186`）**

```js
StyleSheet.create({ container:{padding:16,marginBottom:12,marginHorizontal:12,borderRadius:16},
                    input:{borderRadius:8,width:54,height:26,padding:4} })
```

**身体热量图取色（`6274`）**

```js
y = t => t ? BranchTheme({ light:"rgba(9,109,217,"+t+")", dark:"rgba(255,255,255,"+t+")" })
           : "rgba(183,195,211,0.5)"
k = .45; E[t] = y(0===E[t] ? 0 : ratio*(1-k)+k)
```

**统计柱状图（`7137`）**

```js
{ width:"64%", maxWidth:30, borderTopLeftRadius:3, borderTopRightRadius:3,
  height:Math.max(v>0?5:2, v/D*100), backgroundColor:v>0?color.THEME_COLOR:color.T_COLOR(.08) }
```

**主题 token（`1940`）**

```js
light: {THEME_BK:"rgb(235,235,235)", THEME_COLOR:"#007AFF", THEME_BK_LIGHT:"#F4F4F4", PAGE_BK:"white"}
dark:  {THEME_BK:"#28272c", THEME_COLOR:"#59b269", THEME_BK_LIGHT:"#333237", PAGE_BK:"#28272c"}
```

### 7.3 反向证据（它做错的地方，逐条可复现）

| 结论 | 复现方式 |
|---|---|
| 首页 6 个 render 方法是死代码 | 在 `4041` 内统计 `renderTopDate(`/`renderMovementAndSatistic(`/`renderSmallBar(`/`renderTrainer(`/`renderData(`/`renderSinper(` 的调用点：全部为 **0**（定义各 1 处）。`renderTopDate` 是首页唯一的日期渲染函数，因此首屏顶部只有一排图标按钮，没有日期标题；"数据统计/身体热量"入口卡（`6274`）也因此不可达 |
| 同一屏有 4 个"计划"概念 | ① `Ae`（`6461`）= 当前周期计划进度（`6462`：进入计划面板/撤销计划/周期结束/本周期已完成）；② pager 第 0 页 `renderOfficial` → `6154` = **官方计划库**（`增肌/减脂/力量举/抖音热门版`，60 KB）；③ 第 1 页 = 个人模版；④ 第 2 页 → `6542` = 个人计划（启动/编辑/删除计划）。四个对象都叫"计划/模版"，没有视觉层级区分 |
| 强调色随明暗切换 | `1940`：`light.THEME_COLOR:"#007AFF"` vs `dark.THEME_COLOR:"#59b269"` |
| 训练页固定深蓝，不随主题 | `4184.renderEditor` 传 `backgroundColor:"#30344E"` |
| 会员与非会员是两个统计实现 | `3887`：`{name:"Statistics"}` 用渲染函数分流 —— `n.isVIP` 时 `<we.default/>`（`6794→6795`），否则 `r(d[313]).default`（`6550`，内含 "PRO版统计" 升销文案）。最好的那版 `7137` 则只经 `StuHistory`(7117) 进入 |
| 首屏第一块是饮食而不是训练 | `4041` 的 `ScrollView` 第一个子节点是 `foodWidget`（`6285`，`foodCard:{marginHorizontal:16,marginTop:8,borderRadius:18}`） |
| 关键操作藏在长按里 | `6460` "长按可取消预约"；`5927` `delayLongPress:320` 才进入拖拽；`exes_manage_cate_hints:"提示：长按拖拽可以进行排序"` |
| 文案重复变体 | `5413/5416` 里同一句"因为哑铃的重量较为不统一…"出现 3 个略有差异的版本 |
| 首次启动没有强制引导 | 全 bundle 检索 `navigate("Guide")` = 0；`Guide`/`TutorialPage` 路由存在但无跳转点 |

### 7.4 拿不到 / 未验证

- **真机截图级还原**：APK 里只有资源图，没有可渲染的界面；所有布局结论来自 JSX + StyleSheet 常量，
  不是像素测量。因此"第一屏能露出几张卡"这类**按屏幕高度计算**的结论本文一律没写。
- **一次训练内部的确切点击数**：自定义键盘（`5091`）的按键排布无法从字符串推断（见 §2.4）。
- **PRO 功能清单的完整边界**：`isVip` 分支散落在 100+ 模块里，本文只列了统计页与创建面板两处确证。
- **动画曲线之外的交互时序**（如手势冲突、返回键行为）：只有代码里的 `Animated.spring` 参数，
  没有运行时可观测数据。
