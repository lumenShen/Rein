# 训记（TrainNote）分析与引入方案

## 0. 获取过程（用户已提供 APK，本节结论已更新）

初次尝试全部失败：小米商店是 SPA（下载链接由 JS 生成）、`/detail?appId=` 三个 API 端点全 404、
`winget download --source msstore` 报 `0x8a150039`、Microsoft Store 页面被反爬（`innerText` 长度为 0）、
apkcombo 网络不可达。

**用户随后提供了本地文件**：`C:/Users/Administrator/Downloads/com.trainnote.rn.apk`（428,999,976 字节）。

拆包结果（`zipfile`，4661 个条目）：

```
assets/index.android.bundle   27.94 MB   ← React Native 的 JS bundle（源码，非 Hermes 字节码）
assets/fonts/MiSans-Normal.otf  6.28 MB
assets/mlkit_pose/*.tflite      8.97 MB   ← ML Kit 人体姿态检测模型
lib/arm64-v8a/*.so                       ← 含 ffmpeg（libavcodec / libavdevice）
classes{1..7}.dex
res/（3963 个资源文件）
```

**这解释了 409 MB 的包体**：视频编解码（ffmpeg）+ 姿态检测模型 + 7 个 dex + 四套字体。

## 1. 它到底解决什么问题（来自应用描述原文）

> 举铁的训练质量与重量、次数等因素密切相关，而训练中的王者：**训练容量 = 组数 × 重量 × 次数**

> 在训练中记录笔记，**精确到每一组的重量和次数**

> 其他健身 app 很难满足我们这种健身狂人的需求：比如**自定义计划和自定义输入，都不够自由**

定位很清楚：给**已经坚持下来、需要精确记录与分析**的人用的工具，不是给新手看课程的。

这一点对 v3 很重要——**它不是内容型应用，是记录型应用**。
记录型应用的核心是「输入足够快、看到足够准」，而不是「内容丰富」。

## 2. 功能面（来自描述 + 更新日志）

| 模块 | 具体能力 | 来源 |
|---|---|---|
| 训练记录 | 每组记录重量 / 次数；训练中可加动作、改重量 | 描述 |
| 训练计划 | 自定义计划、通用计划、快捷计划 | 描述 + 日志 |
| 训练模板 | 模板跨文件夹拖拽排序、精准插入、模板预览弹窗 | 日志 |
| 动作库 | 按器械 / 部位分类（日志新增了「水平大剪刀划船」） | 日志 |
| Smart Growth | 智能推荐增重（开关固定在底部） | 日志 |
| 有氧训练 | 独立于力量训练的记录形态 | 日志 |
| 食物搜索 | 带输入法词条识别 | 日志 |
| 历史记录 | 日历视图、加载性能优化 | 日志 |
| 计时 | 通知栏倒计时、悬浮窗 | 日志 |
| 系统集成 | 桌面小组件、多语言 | 日志 |

**注意第 3 名与第 4 名的区别**：模板（template）是「一次训练的结构」，计划（plan）是
「一段时间内怎么安排」。日志里两者分开优化，说明它们是两个概念，不是同义词。

## 3. UI 特点（从截图看，标注确定性）

三张截图都是手机竖屏，225×400 缩放后放大，**细节不可辨认**，所以下面只说能确认的：

1. **训练中是单页沉浸式**：顶部一条计时（截图里是 `00:13` + 「结束」），
   中部是当前动作的组记录，底部是添加动作。**没有底部标签栏**——训练中不让你走神。
2. **组记录用「行 × 列」的表格式输入**：每行一组，列是重量与次数。
   这是记录型应用最该有的形态：一次训练 4 个动作 × 4 组 = 16 行，行式布局比卡片式快得多。
3. **主色是蓝紫系**（截图里 `高效训练 实时记录` 的标题是蓝色，按钮是蓝色胶囊），
   底色浅，对比度高。
4. **数字用等宽或近似等宽的字体**（`00:13`、重量、次数都是数字列），
   否则跳动时会造成视觉抖动。

**其余为推断，不作为设计依据**：圆形操作按钮、底部浮起的「+」、卡片圆角大小。

## 4. 我们的数据结构能不能承载

v3 现在有：

```
AgendaItem { id, title, start_at_utc, end_at_utc, all_day, status, priority,
             source_plugin, source_entity_id, series_id, recurrence, time_zone,
             action_route, revision }
```

**装不下训练记录**。组数 × 重量 × 次数是三张表的关系（session → exercise → set），
而 `AgendaItem` 是扁平的。

三条路：

| 方案 | 做法 | 代价 |
|---|---|---|
| A. 塞进 `title` | `"卧推 60kg×8,60×8,57.5×7"` | 字符串解析不可靠；无法查询；标题在时间轴上会被截断 |
| B. 扩 `AgendaItem` 加 `details: Option<Value>` | 一个 JSON 字段装任意结构化数据 | 侵入核心领域类型；每个消费方都要处理未知形状 |
| C. **新流 + 新事件类型** | `workout:<account>` 流，`workout.logged` 事件携带结构化载荷；日程只存一条「训练了 45 分钟」的投影 | 多一条流与一套投影；但完全不碰 `AgendaItem` |

**选 C**。理由：

1. v3 的架构本来就是「事件流 → 投影」，加一条流是**加法**，不是改造；
2. `AgendaItem` 保持扁平，所有现有消费方（日程页、详情、导出、迁移）零改动；
3. 训练记录需要**独立查询**（「上个月卧推总量」），这要求它有自己的形状，而不是藏在某个字段里。

**与 v2 迁移的关系**：v2 的 `workout_sessions` / `workout_sets` 正好对应方案 C 的形状，
所以 v2 的运动数据应该迁到 `workout:` 流（而不是像现在计划的那样变成一条日程条目）。
这一点需要修正 `docs/v2-migration-analysis.md` §10.2 的结论。

## 5. 训记值得学的是什么（不是像素，是结构）

用户说「尤其是训记的优秀 UI 风格」。我认为它的「风格」里可迁移的是**结构**，
而颜色、圆角、图标这些具体值应当服从 v3 的 `Palette` 与 `METRICS`（这是我们已经定下的规则）。

| 训记的做法 | 迁移到 v3 的形态 |
|---|---|
| 训练中单页沉浸、没有标签栏 | 训练记录做成**全屏态**，不是日程页的一个面板 |
| 组记录用行列表格 | 用 v3 的 `List` + 每行三个可编辑列（重量 / 次数 / 完成勾） |
| 数字等宽 | `METRICS` 里加一个等宽数字的字号约定，不要每个页面各写一个 |
| 顶部计时 + 结束 | 复用 v3 现有的「锚点计时」（番茄钟已验证可用），不另造一套 |
| 动作库分类 | 用 v3 的插件来源机制（`rein.fitness` 提供动作目录） |
| Smart Growth 固定底部开关 | 做成设置项而不是训练中的按钮——训练中不该有「可能改数据」的开关 |

**不学的**：它的信息密度与视觉语言。训记给「硬核用户」，v3 的日程是通用工具，
照搬会把日程页变成训练日志页。

## 6. 落地分期

| 阶段 | 内容 | 依赖 |
|---|---|---|
| P1 | 定义 `workout.logged` 事件与 `workout:` 流 + 投影表（迁移 v5） | `crates/domain`、`crates/server-store` |
| P2 | 服务端 `POST /v1/workout`（开始 / 记录一组 / 结束）+ `GET /v1/workout/history` | P1 |
| P3 | 壳侧训练记录全屏页（行列表格输入、顶部计时） | P2 + `METRICS` 等宽数字约定 |
| P4 | v2 的 `workout_sessions` / `workout_sets` 迁到 `workout:` 流（修正 §10.2） | P1 + 现有 `v2-import` |
| P5 | 分析：训练容量趋势（按周/月、按动作） | P3 |

**P1 之前不该写任何 UI**：现在壳里「训记风格」的训练页没有数据可显示，
做出来必然又是演示数据。这轮审计刚刚证明「假数据比空白更糟」。

## 7. 拆包后的补充证据（推翻/确认了前面的推断）

### 7.1 配色：它**不是**一套设计系统

从 29 MB 的 bundle 里统计颜色字面量（1612 个不同值，取高频）：

| 颜色 | 次数 | 出处 |
|---|---|---|
| `#52c41a` | 60 | **Ant Design** 的成功绿 |
| `#6200EE` | 59 | **Material Design** 默认 primary |
| `#007AFF` | 58 | **iOS 系统蓝** |
| `#faad14` | 58 | Ant Design 警告黄 |
| `#BB86FC` | 56 | Material 深色主题 primary |
| `#ff4d4f` | 35 | Ant Design 错误红 |
| `#34C759` | 22 | iOS 系统绿 |
| `#F2F2F7` | 25 | iOS 分组背景 |
| `#28272c` | 28 | 自定义深灰 |

**三套设计系统的默认色同时出现**，说明它的样式是多个 UI 库的拼合，而不是统一设计语言。

**所以「学训记的 UI 风格」这句话要翻译成「学它的结构，不要学它的色板」**——
它的色板本身是历史遗留的产物。这一点与用户先前定下的「v3 UI 是唯一可信」完全一致。

唯一值得单独记下的是 `#28272c`：一个**低饱和的深灰**（不是纯黑），用作深色背景比 `#000000` 舒服。

### 7.2 字体：数字用独立字体，这是真的

```
Oswald-Medium     x19   ← 数字/标题
System / monospace / Courier
HappyZcool-2016   x2    ← 装饰（活动页）
```

加上 APK 里的 `Rajdhani-Regular.ttf`、`BebasNeue-Regular.ttf`、`Oswald-Medium.ttf`，
确认了前面从截图推断的「数字用等宽或近似等宽字体」——**这是它做得对的地方**。

字号分布：`12`（1263 次）> `16`（878）> `13`（570）> `14`（508）> `11`（411）> `10`（316）。
主体在 10–12，**信息密度远高于 v3**。这是「硬核工具」的必然结果，v3 不该照搬。

### 7.3 功能地图：69 个 Page

从 bundle 里提取的 `*Page` 组件（按出现次数），这是它真实的功能边界：

**训练主流程**
`SingleTrainPage`（单次训练）、`TrainDataPage`（训练数据）、`TemplatePage`/`TemplateEditPage`（模板）、
`PlanPage`（计划）、`ExePage`/`AddExePage`（动作）、`ReplacementPage`（动作替换）、
`UniversalIncrementPage`/`IncrementPage`（Smart Growth 增重）、`EquipmentPage`（器械）

**计算工具**
`PlatesPage`（杠铃片配重）、`DumbbellPage`（哑铃换算）、`CardioPage`（有氧）、`LogPage`

**营养**
`NutritionLabelPage`（营养成分表）、`TDEEPlannerPage`（基础代谢）、`GoalNutritionPlannerPage`、
`FoodScanPage`（拍照识别）、`FoodTemplateEditorPage`

**穿戴集成**（差异化最大的一块）
`WearOSTestPage`、`SamsungWatchLogsPage`、`HUAWEIHealthAuthPage`、`OPPOHealthAuthPage`、
`AppleWatchLogsPage`、`HuaweiWatchLaunchLogsPage`、`GoBodyPage`

**AI**
`ApplyLlmApiKeyPage` —— **让用户填自己的模型 API Key**，而不是卖订阅额度。

**合规**（做得很完整）
`PersonalInformationListPage`、`ThirdPartySharingListPage`、`DeleteUserPage`、`ChineseGovPage`

### 7.4 三个值得单独学的点

1. **`PlatesPage` / `DumbbellPage`**：把「今天该挂几片」这种**每次训练都要算一次**的
   小事做成了独立工具。这是典型的「小工具 + 主流程」结构，实现成本低、使用频率高。
2. **`ReplacementPage`**：动作替换。健身房里器械被占是常态，能一键换成等价动作很实用。
3. **`ApplyLlmApiKeyPage`**：用户自带 Key。这避免了「AI 功能依赖厂商补贴」的模式，
   与 v3 现在「`ai_runs` 未接真实模型」的处境正好互补——**用户填 Key 就能用**。

### 7.5 它没有做好的地方（我们要避开的）

- **色板不统一**（见 7.1）；
- **信息密度过高**：主体字号 10–12，在 1440p 桌面上会很难读；
- **功能堆叠**：69 个 Page 里有一半是「一次性工具」（穿戴授权、数据迁移、问卷），
  它们与训练主流程混在同一套导航里。

## 8. 对 v3 的具体建议（已收敛为三条）

| 建议 | 理由 | 成本 |
|---|---|---|
| **数字用独立字体**（`METRICS` 加 `fontNumeric`） | 计时、重量、次数每秒都在变，等宽能消除抖动 | 低（一行 token + 几处应用） |
| **做 `PlatesPage` 等价物**（杠铃片配重） | 每次训练都用、纯计算、不依赖后端、可离线 | 低（一个纯函数 + 一个面板） |
| **深色底用 `#28272c` 这类低饱和深灰** | 纯黑在长时间使用下对比过强 | 低（改 `Palette.dark` 一个值） |

**不建议学的**：它的色板（三套库拼合）、它的字号密度（10–12）、它把工具与主流程塞进同一套导航的方式。

## 9. 我在这轮里犯的一个错

拆包看到 `Rajdhani` / `Oswald` / `BebasNeue` 三套数字字体后，我立刻在 `theme.ts` 里加了
一个 `NUMERIC_FONT` 常量，准备「学训记」。

加完之后去查使用点时发现：**v3 早就做对了这件事**，而且方式更正确——

```
src/pages/agenda/BrowseView.tsx:56    fontVariant: ["tabular-nums"]
src/pages/agenda/MonthView.tsx:137    fontVariant: ["tabular-nums"]
src/pages/TimerPage.tsx:186           fontVariant: ["tabular-nums"]
...
（5 个文件）
```

`tabular-nums` 让比例字体的**数字部分**变成等宽，既消除了跳动，又不用引入新字体文件、
不破坏正文排版。这比换一整个 `fontFamily` 好得多。

**所以那个常量被删掉了**（没有留下任何死代码），只在本文档 §7.2 保留结论。

教训：**「学别人的优点」之前，先确认我们是不是已经有了。**
如果先 `grep` 再动手，这一个来回可以省掉。这与此前几次
「凭印象判定 NSH 没有 WebSocket / 没有 capabilities」是同一类错误——
**先查再断言**。
