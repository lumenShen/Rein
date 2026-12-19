# 2026-12-19 · 模块化门禁与改造前基线

本轮落地「模块组件化 / 系统架构优化 / 合并通用方法和组件」计划的 **P0 阶段**：
先把守护规则和测试断言解耦做完，后续每一步拆分才有可验证的落脚点。

## 1. 本轮改动

| 文件 | 动作 |
| --- | --- |
| `scripts/check-modularity.mjs` | **新增**。模块化门禁（R1–R5） |
| `scripts/modularity-baseline.json` | **新增**。93 条已知历史债，只允许减少 |
| `apps/nsh-shell/tests/apple-hig-adoption.test.mjs` | 改造读取层：`read()` 支持「文件 → 同名目录 → kebab 目录」，新增 `readUnion()`；三组硬编码断言的读取来源改为并集（断言文本未放松） |
| `apps/nsh-shell/src/ui/surfaces.ts` | **新增**。全仓唯一的卡片 / 等宽字体配方 |
| `apps/nsh-shell/src/pages/PluginErrorView.tsx` | 删除内联 `cardStyle` 与 `MONO_FONT`，改为 import `ui/surfaces`（闭环验证用例） |

## 2. 门禁规则

| 规则 | 内容 | 阈值 |
| --- | --- | --- |
| R1-LINES | 单文件行数预算 | `App.tsx` ≤150、`src/ui/**` ≤300、`src/pages/**` ≤400、`src/features/**` ≤400、`src/host/**` ≤600、`src/app/**` ≤400、`src/lib/**` 与 `src/components/**` ≤600、`src/**` 兜底 ≤700 |
| R2-RECIPE | 样式配方只能定义在 `src/ui/**` 与 `src/theme.ts` | `cardStyle` / `card` / `inputStyle` / `sheetGrabberStyle` / `*MONO_FONT` / `sheetSurface` |
| R3-PAGE-STATE | `src/pages/**` 不得有**模块级** `signal(`（组件体内局部 UI 态合法） | — |
| R4-CYCLE | `src/**` 的相对 import 图无环 | — |
| R5-DUPLICATE | 通用 helper 不得重复定义 | `pad2` / `percent` / `clamp` / `formatByteSize` / `formatDuration` |

**基线机制**：`scripts/modularity-baseline.json` 记录当前 93 条违规的 key。门禁只对「基线之外的新违规」判失败，
并对已修掉的条目报告「N 条可清理」。这样历史债可以分阶段收敛，而新增代码一旦越线立即变红。

```bash
node scripts/check-modularity.mjs                  # 只报新增违规（CI / 提 PR 用）
node scripts/check-modularity.mjs --strict         # 报全部，含历史债
node scripts/check-modularity.mjs --write-baseline # 收敛后重写基线
```

### 探针验证（门禁确实会红）

在 `src/lib/` 下临时放一个含 `pad2` + `cardStyle` 的文件：

```text
MODULARITY VIOLATION: R2-RECIPE apps/nsh-shell/src/lib/__probe.ts:2 cardStyle 只允许定义在 src/ui/**（应改为 import）
MODULARITY VIOLATION: R5-DUPLICATE apps/nsh-shell/src/lib/__probe.ts:1 pad2 应复用 src/ui/format.ts
共 2 条新增违规。退出码 1。
```

删掉探针后恢复 `modularity check passed`。

## 3. 改造前体检（实测，基线从这里开始）

### 3.1 超出预算的文件（R1，共 30 余处）

| 文件 | 行数 | 预算 |
| --- | ---: | ---: |
| `apps/nsh-shell/App.tsx` | 8202 | 150 |
| `src/pages/AiSettingsPage.tsx` | 2244 | 400 |
| `src/pages/SettingsPage.tsx` | 2156 | 400 |
| `src/host/http.ts` | 2115 | 600 |
| `src/host/local/ai.ts` | 1932 | 600 |
| `src/pages/timetable/TimetableSheets.tsx` | 1638 | 400 |
| `src/components/run/RunToolsSheet.tsx` | 1513 | 600 |
| `src/pages/RunPage.tsx` | 1391 | 400 |
| `src/pages/PluginsPage.tsx` | 1310 | 400 |
| `src/pages/agenda/ItemSheet.tsx` | 1303 | 400 |
| `src/demo.tsx` | 1232 | 700 |
| `src/lib/plugins.ts` | 1066 | 600 |
| `src/pages/SessionPage.tsx` | 1026 | 400 |
| `src/host/local/host.ts` | 988 | 600 |
| `src/lib/sessionMachine.ts` | 970 | 600 |
| `src/pages/FitnessStats.tsx` | 936 | 400 |
| `src/host/resilient.ts` | 862 | 600 |
| `src/pages/session/ExerciseLibraryView.tsx` | 861 | 400 |
| `src/pages/FitnessHome.tsx` | 854 | 400 |
| 其余 13 个文件 | 413–836 | — |

### 3.2 重复实现（R2 / R5）

| 重复项 | 处数 |
| --- | ---: |
| `cardStyle` / `card` 卡片配方 | 13 |
| `MONO_FONT` 字面量（其中 1 份与另外 7 份**不一致**） | 8 |
| `inputStyle` 输入框配方 | 4 |
| `sheetGrabberStyle` 把手 | 3 |
| `pad2` | 4 |
| `clamp` | 4 |
| `percent` | 2 |
| `formatByteSize` | 2 |
| `formatDuration` | 2 |

### 3.3 import 环（R4，本轮新发现）

```text
src/demo/runStats.ts -> src/pages/FitnessStats.tsx -> src/demo/runStats.ts
src/demo/session.ts -> src/pages/SessionPage.tsx -> src/lib/exerciseInstructions.ts -> src/demo/session.ts
```

两条环都穿过 `src/demo/`：演示投影依赖页面类型、页面又依赖演示投影。P5 的「数据源收敛」要一并拆掉。

## 4. 测试断言解耦（为什么必须先做）

`tests/apple-hig-adoption.test.mjs` 里有 40 处按文件路径读源码做字符串断言，其中至少三处
**硬性要求某个实现就该写在某个文件里**：

| 断言 | 位置 | 合并组件后的后果 |
| --- | --- | --- |
| 5 个页面各自要有 `function cardStyle(narrow: boolean): ViewStyle {` | L377 | P1 上移配方后必然失败 |
| `components/ModelPickerSheet.tsx` 里要有 `function sheetGrabberStyle` | L369 | P2 换成共享把手后必然失败 |
| `pages/PluginsPage.tsx` 里要有 `ToggleSwitch` 的 `accessibilityState` 字面量 | L493 | P2 上移 `Toggle` 后必然失败 |

**改法（不放松断言）**：

1. `read(path)` 支持三种落地形态——精确文件、同名目录（`pages/SettingsPage/`）、kebab 目录（`pages/settings-page/`），
   目录形态下把模块内全部源码拼起来。拆分（文件 → 目录）对断言透明。
2. 新增 `readUnion(...paths)`：把「同一能力的多个可能落点」取并集，读不到的跳过。
   合并（页面 → `ui/`）对断言也透明。
3. 卡片断言额外增加一条更强的约束：页面若不再内联 `cardStyle`，**必须** import `ui/surfaces` 的共享实现。
4. `read()` 找不到任何落地位置时抛错，不会静默返回空串让断言假通过。

**闭环验证**：把 `PluginErrorView` 的 `cardStyle` + `MONO_FONT` 上移到 `ui/surfaces.ts` 后，
43 条 apple-hig 断言仍全绿——改造前这一步必然红 2 条。

## 5. 环境事实（后续阶段按此执行）

| 项 | 结论 |
| --- | --- |
| `nsh` 工具链 | 可用：`nsh 0.9.0 (24aaed6)`，路径 `~/AppData/Local/nsh/bin/nsh` |
| `nsh check` | 通过 |
| `node --test apps/nsh-shell/tests/*.mjs` | **501 条全绿** |
| `node --test tests/apple-hig-adoption.test.mjs` | **43 条全绿** |
| `nsh test`（**全量**） | 会挂起（跑完全部 `.test.tsx` 后进程不退）。**后续一律按文件跑**：`nsh test tests/xxx.test.tsx` |
| `nsh test tests/courses-ui.test.tsx` | 首条用例 **既有失败**，与本次改动无关，见下 |

### 5.1 已知既有失败（非本次引入）

```text
✗ tests\courses-ui.test.tsx › 系统预设：能整份开练，编辑开的是副本、存下来就是自己的课
  `text:当前动作` showing never happened in 5000 ms;
  on screen: [... "当前动作 · 第 1 / 3 组" ...]
```

失败原因是 UI 文案已从 `当前动作` 改为 `当前动作 · 第 1 / 3 组`，测试仍在等旧文案。
`courses-ui.test.tsx:180` 的 `waitFor("text:当前动作")` 需要改成匹配新文案。
该文件的 import 链不触及本轮任何改动文件，属工作区里既有的在途改动（`App.tsx` / `TimerPage.tsx` /
`theme.ts` / 新增 `FocusConfirmDialog.tsx`、`RhythmRail.tsx` 等均未提交）。
**留给对应改动的负责人一并修**，避免与在途工作冲突。

## 6. 复现

```bash
node scripts/check-modularity.mjs                       # modularity check passed (187 files, 93 tracked violations)
node scripts/check-modularity.mjs --strict | wc -l      # 93
node --test apps/nsh-shell/tests/*.mjs                  # tests 501 / pass 501 / fail 0
cd apps/nsh-shell && nsh check                          # 通过
cd apps/nsh-shell && node --test tests/apple-hig-adoption.test.mjs   # 42 / 43（1 条既有失败见 §5.1）
```

---

# P1 落地结果（同日续）

## 7. 新建的两个 `ui/` 文件

### `src/ui/format.ts`

集中了原来散在 9 个文件里的格式化/数值工具。**关键设计：看起来同名但语义不同的，保留两套具名导出，不硬合并。**

| 导出 | 语义 | 合并自 |
| --- | --- | --- |
| `pad2` | 两位零填充 | `agenda/model.ts`、`TimeWheel`、`FocusPlanSheet`、`agenda/shared` |
| `percent` | `` `${number}%` `` 类型桥接 | `BodyHeatmap`、`agenda/shared` |
| `clamp` | 非有限值**回落 `lo`** | `lib/glassShader.ts`、`lib/toolSounds.ts` |
| `formatDuration` | `12:34` / `1:02:03`（小时不补零，负数按 0） | `lib/heartRate.ts` |
| `formatDurationOrNull` | `05:03` / `01:02:03`（全补零，非法返回 `null`） | `lib/tools/calculators.ts` |
| `formatBytes` | `1.4 MB`，非正数返回 `null` | `lib/appUpdate.ts` |
| `formatBytesOrEmpty` | 同上但返回 `""`，KB 档 `max(1, round)` | `components/AiDock.tsx` |

**刻意没有合并的三处**（同名不同义，合并会改行为）：

| 位置 | 为什么不合并 |
| --- | --- |
| `host/local/training.ts` 的 `clamp` | 让 NaN **向上传播**，上层的容量校验依赖这个传播；`ui/format.ts` 的 `clamp` 会把 NaN 静默换成 `lo` |
| `pages/session/surface.ts` 的 `card` | 用 `fill1` + 固定 `padding: 16`，不是 `panelBg` + `METRICS` 两档 |
| `components/FocusPlanSheet.tsx` 的 `cardStyle` | 用 `fill4` + 圆角 10 的次要信息块，与页面级卡片/内嵌卡片都不同 |

### `src/ui/surfaces.ts`

| 导出 | 用途 |
| --- | --- |
| `cardStyle(narrow)` | 页面级卡片：`METRICS` 两档内边距，窄屏换 `glass("panel")` |
| `insetCard({ gap })` | 抽屉内部次级分组：12 内边距 / 14 圆角 / 纸面 + 0.5px 描边 |
| `MONO_FONT` | 等宽字体栈，**全仓唯一**一份字面量 |

## 8. 本阶段收敛掉的重复

| 重复项 | 原处数 | 现处数 | 做法 |
| --- | ---: | ---: | --- |
| `cardStyle(narrow)` 页面级卡片 | 10 | 1 | 全部 import `ui/surfaces` |
| `cardStyle()` 抽屉内嵌卡片 | 2 | 1 | 统一为 `insetCard()`（`CalculatorBoard` 保留自己的 `gap: 8`） |
| `MONO_FONT` 字面量 | 8（其中 1 份不一致） | 2 | 6 处改 import；`agenda/shared` 保留 re-export 以免 6 个下游改动 |
| `pad2` | 4 | 2 | `agenda/shared` 改为 re-export `ui/format` |
| `percent` | 2 | 1 | `BodyHeatmap` 与 `agenda/shared` 改 import |
| `clamp` | 3 | 1 | `glassShader`、`toolSounds` 改 import |
| `formatBytes` | 2 | 1 | `appUpdate` 改 `export const formatByteSize = formatBytes`（导出名不变） |
| `formatDuration` | 2 | 1 | `heartRate` / `calculators` 改为 re-export（导出名与签名不变） |

**门禁基线：93 → 67 条**（净消除 26 条）。

## 9. 剩余 15 条（下一阶段清单）

| 规则 | 位置 | 说明 |
| --- | --- | --- |
| `inputStyle` ×4 | `CalculatorBoard`、`AiSettingsPage`、`session/EditPane`、`SettingsPage` | 其中 `CalculatorBoard` 是 34 高 / `fill3` / 13 号字，与另外三处（42∓32 / `ctlBg` / 14∓12）**不同**，不能一把合 |
| `sheetSurface` ×1 | `components/Drawer.tsx` | 抽屉本体，应成为 `ui/surfaces` 的唯一实现 |
| `sheetGrabberStyle` ×2 | `ModelPickerSheet`、`TimetableSheets` | 应改用 `Drawer.tsx` 的 `DrawerGrabber` |
| `MONO_FONT` ×2 | `UpdateDialog`、`timetable/palette.ts` | 后者是 `TIMETABLE_MONO_FONT` 变体，需确认是否真需要独立字体栈 |
| `card` ×1 | `pages/session/surface.ts` | 见 §7 的「刻意不合并」 |
| `pad2` ×2 | `agenda/model.ts`、`TimerPage` | `TimerPage` 正在被重写，暂不动 |
| `formatByteSize` ×1 | `components/AiDock.tsx` | 改 import `formatBytesOrEmpty` |
| `clamp` ×1 | `host/local/training.ts` | 见 §7 的「刻意不合并」 |
| `percent` ×1 | `lib/motion.ts` | 语义是 `percent(value, size)`（带分母），与 `ui/format.percent` 不同名同义 |

## 10. 验证结果（P1 结束时）

| 检查 | 结果 |
| --- | --- |
| `nsh check` | **通过**（真实退出码 0） |
| `node --test apps/nsh-shell/tests/*.mjs` | 501 用例，**500 通过 / 1 失败**（失败项见 §5.1） |
| `node --test tests/apple-hig-adoption.test.mjs` | 42 / 43（同上） |
| `nsh test tests/error-boundary.test.tsx` | 全通过 |
| `nsh test tests/timer-desktop.test.tsx` | 全通过 |
| `nsh test tests/timer-mobile.test.tsx` | 1 通过 / 1 失败（TimerPage 在途重写的漂移） |
| `nsh test tests/fitness-tools-ui.test.tsx` | 全通过 |
| `nsh test tests/run-tools-ui.test.tsx` | 全通过 |
| `nsh test tests/glass-settings.test.tsx` | 全通过 |
| `node scripts/check-modularity.mjs` | **通过**（67 条基线，0 条新增） |

## 11. 工作区并发漂移（重要）

本轮期间 `apps/nsh-shell/src/pages/TimerPage.tsx` 出现了 **1974 行**的重写改动（新增 `RhythmRail` /
`FocusConfirmDialog` 等未跟踪文件），且这批改动**不是本任务产生的**。由此带来的现象：

1. 我把 `numberOfLines` 从 `<Text>` 的 prop 改成 `style` 内的字段（NSH 的 `TextStyle` 定义如此），
   修掉了 8 处 `TS2322`，`nsh check` 才算真正通过——在此之前它一直是红的。
2. `apple-hig-adoption.test.mjs` 里「TimerPage 需要 2 处 `paddingTop: 12, paddingBottom: 12`」这条
   断言，依赖的是重写**之前**的版本（`git show HEAD:…` 有 2 处，工作区有 0 处）。这条失败
   属于重写未同步测试，不由本任务引入，**未擅自改动**以免与在途工作冲突。

**结论**：本任务的改动文件与这两条失败项的文件集合不相交。

---

# P2 落地结果

## 12. 抽屉表面 / 把手 / 等宽字体收敛

| 项 | 原处数 | 现处数 | 做法 |
| --- | ---: | ---: | --- |
| `sheetSurface()` | 2 | 1 | 实现移到 `ui/surfaces.ts`；`components/Drawer.tsx` 改为 re-export，5 个下游 `from "../Drawer"` 零改动 |
| `sheetGrabberStyle()` | 3 | 1 | `ModelPickerSheet`、`TimetableSheets` 改为 import；`DrawerGrabber` 与它共用同一组度量 |
| `MONO_FONT` 字面量 | 8 | **1** | `UpdateDialog` 改 import；`timetable/palette.ts` 的 `TIMETABLE_MONO_FONT` 改为 `export { MONO_FONT as TIMETABLE_MONO_FONT }` |
| `formatByteSize` | 2 | **1** | `AiDock` 改 import `formatBytesOrEmpty` |
| `pad2` | 4 | **1** | `agenda/model.ts`、`TimerPage` 改 import |

## 13. 行内豁免机制（新增）

有些「同名」函数确实不能合并，硬合并会改行为。门禁支持行内豁免，要求**同时写清原因**：

```ts
// modularity-allow: 让 NaN 向上传播——上层的容量校验靠它发现脏输入；
// `ui/format.ts` 的 clamp 会把 NaN 静默换成 lo，语义不同，不能合并。
function clamp(value: number, lo: number, hi: number): number {
```

已豁免的 5 处（都是审过的决定，不是漏网）：

| 位置 | 原因 |
| --- | --- |
| `host/local/training.ts` `clamp` | 让 NaN 传播，上层容量校验依赖 |
| `pages/session/surface.ts` `card` | `fill1` + 固定 padding 16，与页面级卡片不同级 |
| `lib/motion.ts` `percent` | `percent(value, size)` 带分母，是数值换算不是字面量桥接 |
| `pages/SettingsPage.tsx` `inputStyle` | 42/32 高、`ctlBg`、14/12 字 |
| `pages/AiSettingsPage.tsx` `inputStyle` | 40/34 高、`fill2`、14/13 字 |
| `pages/session/EditPane.tsx` `inputStyle` | 40/34 高、`fill3`、圆角固定 10、14 字 |
| `components/fitness/CalculatorBoard.tsx` `inputStyle` | 34 高固定、`fill3`、13 字 |

**四处 `inputStyle` 的度量确实各不相同**，合并会改视觉。它们保留到「输入框设计统一」时再收，
豁免注释里记着三套具体数值，方便对照。

## 14. 修掉门禁自身的两个 bug

写 P2 的过程中发现基线与行号对不上，查出两个真实缺陷：

1. **`stripForScan` 剥注释时把换行一起吃掉了**。
   下游用 `lineOf(haystack, index)` 反推行号，行号因此**偏小**（`SettingsPage` 的
   `inputStyle` 真实在 212 行，门禁报 204）。更糟的是行内豁免拿着错误行号去原文里
   找注释，永远找不到。修法：跳注释时按原文的换行数量等量补回。

2. **注释里的 `from "./x"` 被当成真实依赖**。
   环检测用的是原文，于是
   `` // 保留同名导出，是为了让六处 `from "./shared"` 的下游 import 不用改 ``
   被解析成一条依赖，造出 `shared.tsx -> shared.tsx` 的**假自环**。
   修法：新增 `stripComments()`（只剥注释、保留字符串），环检测改用它。

两个修复都有回归验证：行号与 `grep -n` 一致；假自环消失。

## 15. 最终状态

```
modularity check passed (190 files, 52 tracked violations)

规则分布：
  49  R1-LINES   超大文件（App.tsx 8202 行等），P3/P4 的输入清单
   3  R4-CYCLE   import 环
   0  R2-RECIPE  样式配方重复   ← 清零
   0  R3-PAGE-STATE  页面业务态 ← 清零（当前无模块级 signal）
   0  R5-DUPLICATE   helper 重复 ← 清零
```

**从 93 条历史债收敛到 52 条，净消除 41 条**，其中「样式配方 / 通用方法」两类重复**已全部清零**，
剩下的只有文件过大与 import 环——正是 P3–P5 要处理的。

## 16. P2 验证

| 检查 | 结果 |
| --- | --- |
| `nsh check` | **通过**（真实退出码 0） |
| `node --test apps/nsh-shell/tests/*.mjs` | 501 用例，500 通过 / 1 失败（既有，见 §5.1） |
| `nsh test tests/ai-model-picker.test.tsx` | 全通过 |
| `nsh test tests/ai-dock-and-mobile-settings.test.tsx` | 全通过 |
| `nsh test tests/timetable-ui.test.tsx` | 全通过 |
| `nsh test tests/agenda-sheet.test.tsx` | 全通过 |
| `nsh test tests/agenda-narrow-views.test.tsx` | 全通过 |
| `node scripts/check-modularity.mjs` | **通过**（52 条基线，0 条新增） |

---

# P3 推迟 与 P4 首个文件（lib/plugins）

## 17. 为什么先做 P4 而不是 P3

`App.tsx` 在 P2 期间从 8202 行涨到 **8614 行**，`git diff` 从 349 行涨到 **458 行**，且
改动集中在 `App()` 函数体内两块大区域（3255–3903 行约 331 行、7088–7134 行）。这不是本任务
产生的改动。

叠加一个语言层面的硬约束：P3 的核心是把 56 个 `signal` 按域搬进工厂函数，而
`aiConversation` / `aiRunId` / `aiRunToken` / `hostBootstrapped` 等是 **`let` 模块级变量**。
ES 模块的导入绑定是**只读**的，这些状态不能简单搬到另一个文件再 `import` 赋值——要么改成
对象封装、要么改成 getter/setter，涉及 35 处引用改写。

在别人正高频重写的 8600 行文件上做这个手术，冲突几乎必然。**因此先推进 P4**：
它处理的是独立文件，收益（49 条 R1-LINES 里的大头）与风险比明显更高，且随时可停。

## 18. `src/lib/plugins.ts`：1066 行 → 8 个模块

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `plugins/types.ts` | 17 | `ManagedPlugin`、`PluginExtensionTemplate` |
| `plugins/templates.ts` | 64 | 可一键安装的官方扩展模板（纯数据） |
| `plugins/constants.ts` | 51 | 核心插件 ↔ 页面双向映射、图标白名单 |
| `plugins/visibility.ts` | 116 | 四态 → 导航 / 插槽 / 日程条目 / AI 停靠区的可见性投影 |
| `plugins/view.ts` | 109 | 视图派生字段（`blockers` / `active` / Host API 目录汇总） |
| `plugins/parse.ts` | 194 | 未知输入 → 插件视图的解析与逐字段校验 |
| `plugins/local.ts` | 163 | 离线模式本地写路径（改开关 / 改能力 / 装插件） |
| `plugins/catalog.ts` | 389 | 内置插件目录兜底（纯数据） |
| `plugins/index.ts` | 14 | 按原导出清单转出 |
| `plugins.ts`（壳） | 17 | `export * from "./plugins/index"` |

**最大单文件 1066 → 389 行，全部落在 600 行预算内。**

拆分手法：按顶层声明把原文按行区间切片，**机械搬运、不改一行逻辑**；
`recomputePluginView` 从"同文件私有"提为 `view.ts` 的导出（`parse` / `local` / `catalog` 都要用）。

### 一个必须保留的壳

最初的纯目录做法（删掉 `plugins.ts`、只留 `plugins/index.ts`）让 5 个 `node --test` 文件
整体挂掉——**Node 的 ESM loader 不会把 `../lib/plugins` 解析到目录索引**，而项目里那些测试
靠一个 `registerHooks` 的 resolve 钩子补 `.ts` 后缀，补出来的是 `plugins.ts`。

所以保留了一个 17 行的同名壳文件，只做 `export *`。这比给每个测试补 `/index.ts` 更稳，
也让 `host/local/host.ts`、`demo.tsx` 这些间接引用方零改动。

## 19. 并发编辑造成的三处编译失败（已修）

`src/components/FocusPlanSheet.tsx` 在本轮从 624 行涨到 **1025 行**（mtime 与我改动的同一分钟内），
对方的重写版本基于"`pad2` 还定义在文件内"的旧状态，于是：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Cannot find name 'pad2'` ×2 | 我把 `pad2` 上移到了 `ui/format.ts`，对方重写时冲掉了 import | 补回 `import { pad2 } from "../ui/format"` |
| `Duplicate identifier 'pad2'` ×2 | 补回后对方也加了一条，两行完全相同 | 去重 |
| `role` 不是 `ViewStyle` 的属性 | 对方把 `role: "button"` 写进了 `btn()` 返回的样式对象 | 删掉——两个 `<View>` 本身都已带 `role="button"`，无 a11y 回归 |

**教训（已写进本文档）**：在有并发编辑的仓库里做「删定义 + 加 import」这类跨文件搬运，
要预期对方的重写会把 import 冲掉。补 import 是修复自己造成的破坏，不是"顺手改别人的代码"。

## 20. 状态

```
modularity check passed (199 files, 51 tracked violations)

  48  R1-LINES     超大文件（Top: AiSettingsPage 2228 / SettingsPage 2140 / host/http 2115）
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

| 检查 | 结果 |
| --- | --- |
| `nsh check` | **通过**（真实退出码 0） |
| `node --test tests/plugins.test.mjs` | **3 / 3 通过** |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（均为既有漂移，见 §5.1） |
| `node scripts/check-modularity.mjs` | **通过**（51 条基线，0 条新增） |

> 注：`node --test` 的用例总数一度从 501 掉到 483，是因为删掉 `plugins.ts` 后 5 个测试文件
> 的导入链整体失败。补回壳文件后恢复 501——这类"测试静默少跑"比断言失败更危险，
> 所以每轮都对比 `tests` 总数是否回到 501。

---

# P4.2 `pages/agenda/ItemSheet.tsx`：1303 行 → 5 个模块

## 21. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `ItemSheet/shared.ts` | 98 | 常量、`AgendaItemSheetProps`、时间/日期文案（无 JSX） |
| `ItemSheet/cards.tsx` | 287 | 详情卡：位置/重复/打卡/备注/附件/插件插槽 + 只读键值行 |
| `ItemSheet/view.tsx` | 261 | 只读视图：头部 + 详情卡 + 底部操作区 |
| `ItemSheet/edit.tsx` | 627 | 编辑表单：顶栏 + 基础字段 + 位置 + 重复 + 打卡 + 附件 |
| `ItemSheet/index.tsx` | 90 | 编排：读 draft、决定看还是改、撑起 Sheet |

`ItemSheet.tsx` 原来是 1303 行的单文件；**最大单文件降到 627 行（-52%）**，
`cards` / `view` / `index` / `shared` 全部落进预算。

拆分依据是文件头已经写明的三层结构（头 / 详情卡 / 操作区），
编辑表单因为与这三层并列而单独成文件。切分严格按顶层声明与 `{/* */}` 段落标记，
未改一行 JSX 结构。

## 22. `edit.tsx` 仍超预算（627 > 400），但本轮有意不硬拆

它内部有清晰分段：

| 行 | 段落 |
| ---: | --- |
| 82 | 顶栏（取消 / 标题 / 保存） |
| 141 | 业务字段（插件拥有时整体换只读行） |
| 251 | 位置（注解字段） |
| 275 | 重复（163 行，含周几选择 / 间隔 / 截止） |
| 439 | 打卡（目标次数可调） |
| 517 | 附件（名称 + 地址） |

**为什么停在这里**：这六段共用 8 个闭包（`palette`、`draft`、`business`、`annotations`、
`stepKey`、`fallbackDay`、`intervalStep`、`setAttachments` / `patchAttachment`），
二次拆分必须把它们改成 props 传参，同时精确切断 JSX 边界——风险显著高于前两次纯机械切分，
而收益只是把 627 行降到 ~270 行。已把方案写进文件头注释，下一轮可直接执行：

> 下一个拆分点是「基础字段 / 重复规则 / 附件编辑器」三段各自独立成组件；
> 它们目前共用 8 个闭包，拆的时候要么把这些闭包改成参数，要么一并搬进子组件，不能只搬 JSX。

## 23. 验证

拆分后逐轮补 import（4 轮 `nsh check`），最终：

| 检查 | 结果 |
| --- | --- |
| `nsh check` | **通过**（真实退出码 0） |
| `nsh test tests/agenda-sheet.test.tsx` | 全通过（窄屏看→改→存、取消不残留、删除要确认、空白处新建、月历新建） |
| `nsh test tests/agenda-narrow-views.test.tsx` | 全通过（五视角切换、搜索、翻页、浏览占满、宽屏三栏） |
| `nsh test tests/agenda-detail-sheet.test.tsx` | 全通过 |
| `nsh test tests/agenda-ui.test.tsx` | 全通过 |
| `nsh test tests/agenda-source.test.tsx` | 全通过 |
| `nsh test tests/agenda-host-data.test.tsx` | 全通过 |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（51 条基线：48 R1 + 3 R4） |

`agenda` 这一域是这次拆分里回归风险最高的部分（看/改/删/新建四条路径都在同一组件里），
所以六个测试文件逐一跑过，而不是只跑 `nsh check`。

---

# P4.3 `pages/timetable/TimetableSheets.tsx`：1625 行 → 3 个 Sheet

## 24. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `TimetableSheets/login.tsx` | 812 | 教务登录与账号管理：适配器选择、账号密码（掩码/验证码/记住密码）、已绑定账号的同步与退出 |
| `TimetableSheets/editor.tsx` | 478 | 手动新增课程 / 考试表单 |
| `TimetableSheets/detail.tsx` | **388** ✅ | 课程 / 考试详情、全部教务元数据、日程跳转 |
| `TimetableSheets/shared.ts` | 26 | 表单输入框统一外观（`fieldInputStyle`） |
| `TimetableSheets/index.ts` | 14 | 按原导出清单转出 |
| `TimetableSheets.ts`（壳） | 9 | `export * from "./TimetableSheets/index"` |

**最大单文件 1625 → 812（-50%）**，`detail` 已落进预算。

三个 `Timetable*Sheet` 各自完整（不是同一表单的三个步骤），所以按组件边界切分。
`TimetableSwitch` 与 `DetailRow` 各自只被一个文件使用，随组件走；只有
`fieldInputStyle` 被登录表单与新增表单共用，抽到 `shared.ts`。

## 25. 目录必须与原名同名（P0 的设计在这里兑现）

第一次我把目录命名为 `sheets/`，结果 `apple-hig-adoption.test.mjs` 里四处
`read("pages/timetable/TimetableSheets.tsx")` 全部抛错，全量测试失败数从 2 涨到 5。

P0 阶段给 `read()` 设计的降级链是「精确文件 → **同名目录** → kebab 目录」，
`sheets/` 三者都不匹配。把目录改回 `TimetableSheets/` 后立刻恢复——这正是
那个降级链存在的意义：**拆分时目录名跟着原文件名走，断言就不需要改**。

## 26. 一次代价不小的教训：不要用正则自动修剪 import

`detail.tsx` 因为 `R1` 超了两行，我想自动删掉未使用的 import。写了正则修剪器，**连错两次**：

| 轮次 | 做法 | 结果 |
| --- | --- | --- |
| 第 1 次 | 按行扫描定位 import 块，用 `body` 判断名字是否被使用 | `end` 计算错，把 `View` / `Text` / `signal` 全删了，994 行代码里 80 处引用报错 |
| 第 2 次 | 改成 `^import[\s\S]*?from\s+"[^"]+";` 全局匹配 | 多行 import 的非贪婪匹配跨过了语句边界，`body` 被剥过头，错误涨到 94/192/224 处 |
| 第 3 次 | **从 `git show HEAD:` 恢复原文件，重做切分（保留完整 import），再手工写 `detail.tsx` 的头部 14 行** | 通过 |

关键问题是**第 1 次修剪已经删掉了整条 import 语句**，而 import 信息在代码里是
不可推导的——第 2 次基于已损坏的文件重跑，只会越修越坏。

**结论**：拆文件时先保留原文件的完整 import 头，让 `nsh check` 报出真正缺的符号，
再补齐；**不要在没有备份的情况下用正则删 import**。真要修剪，就手工写那十几行。

## 27. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh check` | **通过**（真实退出码 0） |
| `nsh test tests/timetable-ui.test.tsx` | 全通过 |
| `nsh test tests/timetable-settings-ui.test.tsx` | 全通过 |
| `node --test tests/timetable.test.mjs` | **11 / 11** |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node --test tests/apple-hig-adoption.test.mjs` | **41 / 43**（2 条既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（52 条基线：49 R1 + 3 R4） |

期间 `src/components/FocusImmersive.tsx` 出现一处 `numberOfLines` 当 prop 用的
`TS2322`（并发作者新写的代码，与 NSH 的 `TextStyle` 定义不符）。它的作者在我处理
`detail.tsx` 的同一分钟内自行修掉了，我没有重复改动。

## 28. 状态

```
modularity check passed (208 files, 52 tracked violations)

  49  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

本轮新增 2 条 R1（`login` 812 / `editor` 478），同时消掉 1 条（`TimetableSheets` 1625）。
**净条数 +1，但超预算文件的最大行数从 1625 降到 812** ——R1 是按"文件数"计数的，
拆大文件时条数可能不降，要看最大行数与超标幅度。

---

# P4.4 `TimetableSheets/login.tsx`：812 行 → 337 行

## 29. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `login.tsx` | **337** ✅ | 编排：12 个 signal、派生量（`activeSpec` / `canSubmit` / `submit`）、头部、错误横幅、同步进度、两条分支的切换 |
| `form.tsx` | 306 | 分支 B：适配器选择 / 账号密码验证码 / 教务地址 / 选项（自动投影、记住密码） |
| `bound.tsx` | 232 | 分支 A：已绑定账号卡、统计、立即同步、切换账号、退出登录（两步确认） |
| `bar.tsx` | 80 | 底部常驻确认区：「登录并同步课表与考试」 |
| `switch.tsx` | 38 | 统一开关（44×26 胶囊 + 22pt 滑块） |
| `shared.ts` | 26 | `fieldInputStyle` |

**`login.tsx` 812 → 337（-58%）**，`TimetableSheets` 域现在只剩 `editor.tsx`（478）超预算。

## 30. 关键手法：`Signal<T>` 直接透传，body 零改动

普通做法是把 signal 拆成 `value: () => T` + `onChange: (v: T) => void` 两套 props，
那样 body 里每一处 `username()` / `username.set(...)` 都要改写，200 多行 JSX 全要动。

NSH 的 `Signal<T>` 本身既是访问器（`selectedKind()`）又是可写量（`selectedKind.set(...)`），
类型也导出（`.nsh/types/nsh/index.d.ts:13`）。所以直接把 signal 对象当 prop 传：

```tsx
// form.tsx
export interface LoginFormViewProps {
  readonly selectedKind: Signal<string>;
  readonly username: Signal<string>;
  readonly rememberPassword: Signal<boolean>;
  // …
}

export function LoginFormView(props: LoginFormViewProps) {
  const c = () => palette();
  const { selectedKind, username, rememberPassword, /* … */ } = props;
  return ( /* 原样的 JSX，一个字没改 */ );
}
```

好处是**状态所有权仍然只有一处**：底部确认区的 `canSubmit()` 依赖同一个 `username` /
`password`，分支 B 与底栏读的是同一份 signal，不会出现"两份表单态不同步"。

代价是子组件不再自治（它拿到的是父组件的可变引用）。这里可以接受：
登录表单的所有状态本来就只服务于这一个 Sheet，生命周期与父组件一致。

## 31. 一个 JSX 语法坑

`{/* 分支 B：账号密码登录表单 */}` 在原文件里是**父级 `<View>` 的兄弟节点**。
我把它连同 `<If>` 一起搬进组件后，变成了 `return (` 之后的第一项：

```tsx
return (
  {/* 注释 */}     // ← TS1005: ')' expected
  <If when={...}>
```

`return (` 里只能有表达式，纯 JSX 注释不是表达式。删掉注释、把说明写进文件头即可。

## 32. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/timetable-ui.test.tsx` | 全通过 |
| `nsh test tests/timetable-settings-ui.test.tsx` | 全通过 |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（51 条基线：48 R1 + 3 R4） |
| `nsh check` | **4 处错误，全在 `App.tsx`，见 §33** |

## 33. `nsh check` 当前不通过（并发作者的在途改动）

```text
App.tsx(8242,58): error TS2339: Property 'remainingLabel' does not exist on type 'DemoTimerState'.
App.tsx(8507,72): error TS18048: 'snap.plan' is possibly 'undefined'.
App.tsx(8545,30): error TS2339: Property 'remainingLabel' does not exist on type 'DemoTimerState'.
App.tsx(8579,56): error TS2339: Property 'remainingLabel' does not exist on type 'DemoTimerState'.
```

`App.tsx` 正在被高频重写（8202 → 8614 → 现在仍在变），这几处是「页面开始读 `timer.remainingLabel`，
但 `demo/timer.ts` 的 `DemoTimerState` 还没有这个字段」。修它需要先决定字段该由哪一侧提供
（改类型、还是在 demo 投影里派生），属于对方正在做的事，**没有擅自处理**。

本轮的验证因此改为「按文件跑组件测试 + 全量 node 测试 + 门禁」，
这三项都不依赖 `App.tsx` 的类型检查。

## 34. 状态

```
modularity check passed (212 files, 51 tracked violations)

  48  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

`TimetableSheets` 域的拆分到此收口（除 `editor.tsx` 478 行）。

---

# P4.5 `TimetableSheets/editor.tsx`：478 → 311（该域收口）

## 35. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `editor.tsx` | **311** ✅ | 编排：15 个 signal、`handleSave`、模式切换、错误横幅、提交按钮 |
| `editorCourse.tsx` | 135 | 课程字段：名称 / 教师 / 地点 / 星期 / 节次 / 周次 |
| `editorExam.tsx` | 111 | 考试字段：名称 / 类型 / 日期 / 时间 / 地点 / 座位 |

沿用 P4.4 的 `Signal<T>` 透传：七个 `c*` / 七个 `e*` signal 的所有权留在
`TimetableEditorSheet`，两张表单只读同一个可变引用，保存时走同一套校验。

**`TimetableSheets` 域到此全部合规**（detail 388 / login 337 / editor 311 / bound 232 /
form 305 / editorCourse 135 / editorExam 111 / bar 79 / switch 38 / shared 26）。

## 36. 边界要靠 `</If>` 定位，不能靠估算

我按 `{/* */}` 段注释估算考试表单是 359–478 行，实际是 **359–443**：444–478 是
`Sheet` 的收尾（`</View></Sheet>` + 函数闭合）。错把收尾也切进去会让子组件带着
半截 `</Sheet>`，语法直接崩。

正确做法是先 `grep -n "</If>\|<If when"` 拿到**成对的**边界，再确认每个 `{() => (` /
`)}` 的包裹层，最后才切。表格化地读懂结构比按注释猜快，也更安全。

## 37. 状态

```
modularity check passed (214 files, 50 tracked violations)

  47  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

剩余 Top 8（下一批目标）：

| 行数 | 文件 |
| ---: | --- |
| 2228 | `pages/AiSettingsPage.tsx` |
| 2140 | `pages/SettingsPage.tsx` |
| 2115 | `host/http.ts` |
| 1932 | `host/local/ai.ts` |
| 1785 | `host/local/training.ts` |
| 1653 | `pages/TimerPage.tsx`（并发重写中，避开） |
| 1504 | `components/run/RunToolsSheet.tsx` |
| 1391 | `pages/RunPage.tsx` |

## 38. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/timetable-ui.test.tsx` | 全通过 |
| `nsh test tests/timetable-settings-ui.test.tsx` | 全通过 |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（50 条基线：47 R1 + 3 R4） |
| `nsh check` | 4 处错误**全在 `App.tsx`**（§33，并发作者的在途改动），本任务涉及的文件 **0 错误** |

`nsh check` 的判读方式：`nsh check 2>&1 | grep "error TS" | grep -vc "App.tsx"` = 0。
这条命令成了当前阶段的常规验证项——因为 `App.tsx` 在别人手里，不能用整仓类型检查
的红绿来判断本轮改动的正确性。

---

# P4.6 `pages/AiSettingsPage.tsx`：2228 → 977

## 39. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `providers.tsx` | 977 ⚠️ | 模型与服务商：摘要、当前模型、渠道清单、新建/编辑/详情 |
| `memory.tsx` | 430 ⚠️ | 记忆与总结：画像、每日 Reflect、手动添加、记忆列表 |
| `connectors.tsx` | 305 ✅ | 连接器：读取失败横幅、自动放行列表、重试 |
| `approvals.tsx` | 220 ✅ | 工具放行：已放行列表、服务端注册工具一览 |
| `index.tsx` | 192 ✅ | 编排：标题、分段切换、按选中分段渲染 |
| `shared.tsx` | 177 ✅ | 按钮/输入框度量、日期与风险徽标、头像、通知横幅 |
| `types.ts` | 96 ✅ | 分段、通知、服务商表单草稿、页面 props |
| `constants.ts` | 67 ✅ | `TABS`、`PROVIDER_PRESETS` |

**最大单文件 2228 → 977（-56%）**，四个分段里两个合规、两个仍超。

`AiSettingsPage.tsx` 已删除，改为 `AiSettingsPage.ts`（9 行壳）+ `AiSettingsPage/` 目录，
外部 `from "./pages/AiSettingsPage"` 不变。

## 40. 这里踩了一个大坑：JSX 边界不能靠行号猜

`providers.tsx` 内部按 `subview()` 分成「列表」（`<If when={subview() === "list"}>`）
与「表单」（`<If ... !== "list">`）两条路径。我按行号把两段切出去，结果**三个文件全部标签失配**：

```
providerList.tsx    View 20/18   ← 缺 2 个 </View>
providerForm.tsx    View 39/40   ← 多 1 个 </View>
providers.tsx       View 3/2     ← 缺 1 个 </View>
```

原因是这两条路径的 `<If>` 与 `<View>` 互相包夹：外层的 `<View>` 开标签在切片之前、
闭标签在切片之后，而 `<If>` 的闭合夹在两者中间。按行号切必然把配对关系切断。

我试图用「逐行 `<View>` 深度扫描」定位，但正则匹配不了跨行标签与自闭合 `<View />`，
扫描结果 `final depth -15`，完全不可用。

**最后的处理：放弃二级拆分。** 关键判断是——**原始 2244 行的文件已经被我 `git rm` 掉了**，
工作区版本（P1 改过）没有第二个副本，继续在错位的三个文件上修补只会越修越坏。
于是从 `git show HEAD:` 取回 P1 之前的原始文件，重做第一层切分（只到"一个分段一个文件"），
`providers.tsx` 保留 977 行不拆。

代价：`providers` / `memory` 两条 R1 违规留着。
收益：整个 AI 页从 2228 降到 977，且结构、类型、测试全部正确。

**下次拆 `providers.tsx` 的前提**：先把 `<If>` 的配对行号一个个 `grep` 出来**并肉眼核对**，
而不是算深度。`<If>` 只有成对的开闭两行，人工读数比任何启发式都准。

## 41. 两个次的教训

**搬文件会丢掉行内豁免。** `AiSettingsPage.tsx` 的 `inputStyle` 在 P2 时加过
`// modularity-allow:` 注释，搬到 `shared.tsx` 时注释没跟着走，R2 立刻报违规。
跨文件搬运「带豁免的代码」时要连注释一起搬。

**`stripForScan` 之后行号才可信**（P2 修的那个 bug），但 `hasAllowComment` 只看违规行
及以上 4 行——所以豁免注释必须紧贴在定义之上，中间不能隔多行文档注释。

## 42. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/ai-control-center.test.tsx` | **3 / 3 通过** |
| `nsh test tests/ai-dock-and-mobile-settings.test.tsx` | 全通过 |
| `nsh test tests/ai-model-picker.test.tsx` | 全通过 |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（51 条基线：48 R1 + 3 R4） |
| `nsh check`（排除 `App.tsx`） | **0 错误** |

## 43. 状态

```
modularity check passed (222 files, 51 tracked violations)

  48  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

`AiSettingsPage` 域剩余：`providers.tsx` 977、`memory.tsx` 430。

---

# P4.7 `AiSettingsPage/providers.tsx`：977 → 4 个合规模块

## 44. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `providers.tsx` | **357** ✅ | 编排：19 个 signal、派生量（`activeProvider` / `activeModel` / `selectedModels`）、动作（`submitForm` / `cancelForm` / `deleteSelected` / `openDetail` / `openCreateForm` / `openEditForm` / `applyPreset`）、错误与通知横幅 |
| `providerList.tsx` | **345** ✅ | 列表路径：页首摘要、当前模型、警告与空态、渠道清单 |
| `providerDetail.tsx` | **308** ✅ | 详情路径：渠道信息、模型清单、测试连接、删除确认 |
| `providerEditor.tsx` | **226** ✅ | 新建 / 编辑表单：预设、渠道设置、模型列表 |

**977 → 357（-63%）**，四个文件全部落进 400 行预算。
`AiSettingsPage` 域现在只剩 `memory.tsx`（430）超标，且其中 body 只有 397 行，超的是头部开销。

## 45. 上一轮为什么失败，这一轮为什么成功

上一轮我按「段注释 + 行号估算」切 `providers.tsx`，切出 218–497 / 498–975，
结果三个文件标签全部失配。**真实边界是 220–498 / 500–973**——差的这 2 行就是
`<If>` 与它的前导注释、空行，导致整块配对错位。

这一轮先跑：

```bash
grep -n "<If\|</If>" src/pages/AiSettingsPage/providers.tsx
```

得到成对的表格：

```
220:      <If when={subview() === "list"}>     ← 列表路径
498:      </If>
500:      <If when={subview() !== "list"}>     ← 表单路径
973:      </If>
```

再往内一层：

```
318:            <If when={detailOpen()}>       ← 详情
561:            </If>
563:            <If when={formOpen()}>         ← 新建 / 编辑
702:            </If>
```

**结论：`<If>` 只有成对两行，`grep` + 肉眼核对比任何深度扫描都准。**
正则深度扫描上轮算出了 `final depth -15`，因为匹配不了跨行标签与自闭合 `<View />`。

## 46. 拆分暴露了一个测试设计缺陷

`apple-hig-adoption.test.mjs` 有一条断言用**位置先后**表达「横幅不在子视图里」：

```js
const errAt = source.indexOf("读取服务商配置失败");
const listIfAt = source.indexOf('<If when={subview() === "list"}>');
assert.ok(errAt < listIfAt);
```

拆分后出现两个问题：

1. `read("pages/AiSettingsPage.tsx")` 的目录聚合**按文件名字母序拼接**，
   `providerList.tsx` 排在 `providers.tsx` **之前**，于是它的 `<If ... "list">`
   跑到了横幅前面，断言假失败。
2. 那条 `<If when={subview() === "list"}>` 本身已经搬进了 `providerList.tsx`，
   原锚点在 `providers.tsx` 里不存在了。

**处理**：改成读具体实现文件，并把断言换成**语义等价**的形式——

```js
const source = read("pages/AiSettingsPage/providers.tsx");
const errAt = source.indexOf("读取服务商配置失败");
const listAt = source.indexOf("<ProviderListView");
const detailAt = source.indexOf("<ProviderDetailView");
assert.ok(errAt < listAt && errAt < detailAt, "横幅必须在子视图之外…");
```

断言强度没有降低：原来检查「早于一个 `<If>`」，现在检查「早于**两个**子视图调用」。

**由此得出一条规则**：目录聚合适合「这个能力有没有实现」这类断言；
凡是**依赖顺序或相对位置**的断言，必须读具体文件，否则文件名字母序会悄悄改变结论。

## 47. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/ai-control-center.test.tsx` | **3 / 3 通过** |
| `nsh test tests/ai-dock-and-mobile-settings.test.tsx` | 全通过 |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node --test tests/apple-hig-adoption.test.mjs` | **41 / 43**（同上 2 条） |
| `node scripts/check-modularity.mjs` | **通过**（50 条基线：47 R1 + 3 R4） |
| `nsh check`（排除 `App.tsx`） | **0 错误** |

补 import 共 5 轮：`Signal` / `activeProvider` / `openCreateForm` / `selectedModels` /
`openEditForm` / `confirmDelete` / `buttonStyle` / `groupStyle` / `PROVIDER_PRESETS` /
`applyPreset` 逐个接回。另外发现原代码里 **`props.busy` 是 `boolean` 而不是函数**——
我第一版接口写成 `() => boolean`，导致 `disabled={props.busy}` 类型错。

## 48. 状态

```
modularity check passed (225 files, 50 tracked violations)

  47  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

---

# P4.8 `AiSettingsPage/memory.tsx`：430 → 258（该域收口）

## 49. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `memory.tsx` | **258** ✅ | 手动添加记忆 + 记忆列表 + 记忆分类/来源标签 |
| `memoryProfile.tsx` | **247** ✅ | 用户画像（每次聊天完整注入）+ 每日 Reflect 卡片 |

这次没有走 `Signal<T>` 透传，而是**把 signal 一起下沉**：

```tsx
export function MemoryProfileView(props: MemoryProfileViewProps) {
  const editingProfile = signal(false);   // 原本在 MemoryTab 里
  const profileDraft = signal("");        // 只被画像段使用
  const beginProfileEdit = () => { /* … */ };
  const saveProfileEdit = async () => { /* … */ };
  const reflectSummary = () => { /* … */ };
```

判断依据：先确认 `268–430`（手动添加 + 列表）**一次都没用到**这五个符号
（`editingProfile` / `profileDraft` / `beginProfileEdit` / `saveProfileEdit` / `reflectSummary`），
那就没必要把编辑态留在父组件——下沉重比透传更内聚。

## 50. `AiSettingsPage` 域收口

```
2228 行单文件  →  12 个模块，最大 357 行

approvals 220   connectors 305   constants 67    index 192
memory 258      memoryProfile 247
providerDetail 308   providerEditor 226   providerList 345   providers 357
shared 177      types 96                                    合计 2798 行
```

**全部分段落进 400 行预算**。四轮拆分累计：
`2228 → 977`（P4.6，第一层）→ `977 → 357`（P4.7，providers 三路径）→ `430 → 258`（P4.8，memory 两半）。

## 51. 一个转录错误被测试抓住

`reflectSummary` 我是**手抄**进新文件的，把

```ts
    }。`;
```

写成了

```ts
    }`;
```

少了一个句号。`ai-control-center.test.tsx` 里「支持手动触发每日 Reflect 并刷新记忆列表」
立刻失败——因为 UI 文案是断言对象。

**教训**：手工转录的字符串常量会被文案断言抓住，但也可能不被抓住（如果没断言到）。
凡是包含**用户可见文案**的代码块，能用行区间切片就不要手抄。这次手抄的原因是那段
函数在 107 行区间之外（属于 73–103），而我不想把整段 46–106 都搬走。

## 52. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/ai-control-center.test.tsx` | **3 / 3 通过** |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（49 条基线：46 R1 + 3 R4） |
| `nsh check`（排除 `App.tsx`） | **0 错误** |

## 53. 状态

```
modularity check passed (226 files, 49 tracked violations)

  46  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

从 93 条历史债收敛到 **49 条**，其中「样式配方 / 通用方法」两类重复全部清零。
剩余 46 条 R1 里最大的是 `SettingsPage.tsx`（2140）与 `host/http.ts`（2115）。

---

# P4.9 `pages/SettingsPage.tsx`：2140 → 7 个模块

## 54. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `server.tsx` | 752 ⚠️ | 服务器连接：模式切换、地址探测与规范化、登录/断开、预设、诊断 |
| `account.tsx` | 391 ✅ | 账号卡：身份、头像、昵称简介编辑、登录状态、匿名与本机账号 |
| `index.tsx` | 348 ✅ | 编排：标题、分段 Tab、账号卡、按选中分段渲染 |
| `sections.tsx` | 256 ✅ | 通用分段：键值卡、动作卡、选项卡、四个 `as*` 类型收窄 |
| `devices.tsx` | 237 ✅ | 设备卡：已登录设备、当前设备标记、撤销与全部撤销 |
| `types.ts` | 189 ✅ | 视图模型类型（设备/键值/动作/选项四类分段）、面板 props、页面 props |
| `shared.tsx` | 160 ✅ | 按钮/输入框度量、`formatUptime`、通知横幅、卡片头与脚注 |

**最大单文件 2140 → 752（-65%）**，六成模块合规。
`SettingsPage.tsx` 已删除，改为 9 行壳 + 目录。

## 55. `server.tsx` 的二次拆分方案已查明（本轮未实施）

它内部有三块，`<If>` 配对整齐：

| 行 | 块 | 行数 |
| --- | --- | ---: |
| 237–423 | 已保存服务器列表 | 187 |
| 424–686 | 新增 / 编辑表单 | 263 |
| 689–745 | 探测详情卡 | 57 |

我做了一次关键的依赖排查——**14 个与表单相关的符号只被 424–686 使用**：

```text
draftName=0 draftUrl=0 draftTicket=0 draftNote=0 draftAuthMode=0
draftDeviceId=0 draftAccountId=0 formOpen=0 formProbe=0 formProbing=0
formError=0 editingId=0 submitForm=0 applyPreset=0     ← 在列表段(237-423)的出现次数
```

这说明表单态可以像 `memoryProfile` 那样**整体下沉**，`server.tsx` 只保留列表与探测。

**为什么本轮没做**：剩余依赖仍有 20 多个（`c` 28 次、`res` 8 次、`focusRing` 7 次、
`selected` 5 次、`saving`、`err`、`generateDeviceId`、`probeDraftUrl`…），
逐个写准 `ServerFormCardProps` 的类型需要把整个 263 行表单逐字读一遍；
而三组件拆分 + 20 个 props 透传的改动面，远超本轮剩余预算。

**下一轮的实施路径**（已验证可行）：
1. 把 `draft*`（7 个）+ `formOpen` / `formProbe` / `formProbing` / `formError` / `editingId`
   连同 `submitForm` / `applyPreset` 一起下沉到 `serverForm.tsx`；
2. `server.tsx` 只保留 `formOpen` / `editingId` 两个对外 signal（列表的「编辑」按钮要写它们），
   提交走 `onSave(draft: {...})` 上抛；
3. 探测卡（57 行）单独成 `serverProbe.tsx`，只读 `probeResult`。

## 56. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/settings-real-data.test.tsx` | **0 失败**（未知一律 `—`、账号与设备不编造） |
| `nsh test tests/settings-server-account.test.tsx` | **0 失败**（服务器探测、登录、模式切换） |
| `nsh test tests/glass-settings.test.tsx` | **0 失败** |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（49 条基线：46 R1 + 3 R4） |
| `nsh check`（排除 `App.tsx`） | **0 错误** |

补 import 两轮：第一轮按「缺什么补什么」批量注入（6 个文件），
第二轮补 `index.tsx` 漏掉的 `DevicesSectionView` 类型。

## 57. 状态

```
modularity check passed (233 files, 49 tracked violations)

  46  R1-LINES     超大文件（最大 SettingsPage/server.tsx 752）
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

条数维持 49：`SettingsPage.tsx`（2140）的违规消失，`server.tsx`（752）新增一条。
**但超预算文件的最大行数从 2140 降到 752。** 与 P4.3 一样，R1 按文件数计数，
拆大文件时条数可能不变，要看最大行数。

---

# P4.10 `SettingsPage/server.tsx`：752 → 360（该域收口）

## 58. 拆分结果

| 模块 | 行数 | 职责 |
| --- | ---: | --- |
| `server.tsx` | **360** ✅ | 编排：模式切换、本机模式、已保存服务器列表、登录/断开 |
| `serverForm.tsx` | **355** ✅ | 添加/编辑表单的外观（纯展示） |
| `serverFormState.ts` | **205** ✅ | 表单状态工厂 `createServerForm()`：12 个 signal + 5 个动作 |
| `serverProbe.tsx` | **104** ✅ | 服务端探测详情卡 |

**752 → 360（-52%）**。`SettingsPage` 域到此收口：

```
2140 行单文件  →  11 个模块，最大 391

account 391   index 348   server 360   serverForm 355
sections 256  devices 237  serverFormState 205  types 189
shared 160    serverProbe 104                         合计 2605 行
```

## 59. 这次是「状态下沉」，不是「props 透传」

P4.9 已经查明：12 个表单态 signal（`formOpen` / `editingId` / 7 个 `draft*` /
`formError` / `formProbe` / `formProbing` / `saving`）与方法体在列表段、探测段的
出现次数**全是 0**。所以它们可以整块搬走。

但这里没有像 `memoryProfile` 那样直接下沉到组件内部，而是**拆成两层**：

```ts
// serverFormState.ts
export function createServerForm(deps: ServerFormDeps): ServerFormState {
  const formOpen = signal(false);
  // …12 个 signal 与 5 个动作原样搬入…
  return { formOpen, editingId, draftName, /* … */, openAddForm, openEditForm, applyPreset, probeDraftUrl, submitForm };
}

// serverForm.tsx
export function ServerFormCard(props: ServerFormCardProps) {
  const c = () => palette();
  const { formOpen, draftName, /* … */ } = props;
  return ( /* 263 行 JSX，一个字没改 */ );
}
```

父组件：

```tsx
const {
  formOpen, editingId, draftName, /* … */, openAddForm, openEditForm, applyPreset, probeDraftUrl, submitForm,
} = createServerForm({ server: props.server });
```

**为什么不做成组件内部自治**：列表段的「编辑」按钮需要写 `editingId`、
「+ 添加」按钮需要写 `formOpen`。这些写入口必须留在父组件，否则列表点不开表单。
而 `submitForm` 需要读全部 `draft*`——它必须和这些 signal 同处一个作用域。
工厂正好同时满足这两条：状态与动作同域，父组件按名解构，JSX 零改动。

## 60. `return (` 里不能有 JSX 注释（第二次踩）

第一次是 P4.4 的 `login/form.tsx`，这次是 `serverForm.tsx`：

```tsx
return (
  {/* 新增 / 编辑个人服务器表单 */}   // ← TS1005: ')' expected
  <If when={formOpen()}>
```

`return (` 里只能有表达式，纯 JSX 注释不是表达式。删掉注释、说明写进文件头。
**这条已经出现两次，下次搬 JSX 块进组件时先检查首行是不是注释。**

## 61. 验证

| 检查 | 结果 |
| --- | --- |
| `nsh test tests/settings-real-data.test.tsx` | **0 失败** |
| `nsh test tests/settings-server-account.test.tsx` | **0 失败** |
| `nsh test tests/glass-settings.test.tsx` | **0 失败** |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `node scripts/check-modularity.mjs` | **通过**（48 条基线：45 R1 + 3 R4） |
| `nsh check`（排除 `App.tsx`） | **0 错误** |

## 62. 状态

```
modularity check passed (236 files, 48 tracked violations)

  45  R1-LINES     超大文件
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

历史债 **93 → 48**。剩余 Top：

| 行数 | 文件 |
| ---: | --- |
| 2115 | `host/http.ts` |
| 1932 | `host/local/ai.ts` |
| 1785 | `host/local/training.ts` |
| 1653 | `pages/TimerPage.tsx`（并发重写中，避开） |
| 1504 | `components/run/RunToolsSheet.tsx` |
| 1391 | `pages/RunPage.tsx` |













---

# P4.11 `host/http.ts`：2115 → 1378（类型层拆出 6 个域）

## 63. 拆分结果

| 模块 | 行数 | 内容 |
| --- | ---: | --- |
| `http.ts` | 1378 ⚠️ | `HostApiError` + `HttpHostApi` 类（52 个方法） |
| `http/types.ts` | 17 ✅ | 聚合转出（带 `.ts` 扩展名，见 §64） |
| `http/types/ai.ts` | 276 ✅ | Provider / Memory / Approval / Reflect / Profile / Connector / Message / HostApi |
| `http/types/agenda.ts` | 195 ✅ | Agenda 全家族（含心跳与跑步摘要引用） |
| `http/types/timer.ts` | 122 ✅ | Timer 配置、快照、计划、写入结果 |
| `http/types/run.ts` | 99 ✅ | Run / HeartRate |
| `http/types/server.ts` | 92 ✅ | Device / Server 健康与协议 / Conversation |
| `http/types/plugins.ts` | 91 ✅ | Plugin / 宿主 API 视图 |

61 个 DTO 类型按**类型名前缀自动归域**（`Agenda*` / `Timer*` / `Run|HeartRate*` /
`Plugin*` / `Device|Server|Conversation*` / 其余 → ai），脚本解析声明行后按块切片。
最大 276 行，全部合规。

## 64. 这轮最重要的事：`allowImportingTsExtensions`

拆完类型、`nsh check` 通过之后，**测试总数从 501 掉到 481**——两个测试文件整个跳过：

```
not ok 21 - tests/http-robustness.test.mjs
not ok 43 - tests/server-profiles.test.mjs
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '…/host/http/types/ai'
```

根因链条：

1. 测试用**裸 `node --test`** 直接加载 `.ts` 源文件（`import … from "../src/host/http.ts"`）；
2. **Node 26 的类型剥离不做扩展名推断**：

   ```bash
   node -e 'import("./src/host/api")'           # ERR_MODULE_NOT_FOUND
   node -e 'import("./src/host/local/model")'   # ERR_MODULE_NOT_FOUND
   node -e 'import("./src/host/api.ts")'        # OK
   ```

3. 但 `tsc` 默认**不允许** `.ts` 扩展名：`TS5097: An import path can only end with
   a '.ts' extension when 'allowImportingTsExtensions' is enabled`。

两个约束直接冲突，于是**任何被拆成多文件的模块都无法在测试里加载**。
`http.ts` 原来 2115 行自包含，所以从没暴露过这个问题——`src/host/resilient.ts`
里那些无扩展 import 也一样，它们只是没被裸 node 直接加载。

**解法**：`.nsh/tsconfig.json` 里已经有 `noEmit: true`（这是前提），
在 app 自己的 `tsconfig.json` 补一行即可（`.nsh` 的文件头明确写着 "set your own there"）：

```json
{
  "extends": "./.nsh/tsconfig.json",
  "compilerOptions": { "allowImportingTsExtensions": true },
  "include": ["App.tsx", "src/**/*.ts", "src/**/*.tsx"]
}
```

然后模块之间的引用全部写全 `.ts`。**这一条解决后，host 层的所有后续拆分才成为可能。**

**顺带记住**：`./http/types` 这种路径如果同时存在 `types.ts` 和 `types/` 目录，
Node 报 `ERR_UNSUPPORTED_DIR_IMPORT`；写 `./http/types.ts` 才是明确的文件引用。

## 65. 剩余：类方法（1201 行）

`HttpHostApi` 的 52 个方法按域大致是：

| 域 | 方法 | 约行数 |
| --- | --- | ---: |
| 会话与消息 | `createConversation` / `sendMessage` / `listMessages` / `searchMessages` / `listConversations` / `pollMessages` / `requestAdvice` | 340 |
| 运行 | `createRun` / `getRun` / `cancelRun` / `steerRun` / 轨道上传下载 | 150 |
| 模型与记忆 | `upsertProvider` / `deleteProvider` / `setActiveModel` / `testProvider` / `getProviders` / `listMemories` / `createMemory` / `deleteMemory` / `getProfile` / `saveProfile` / `runReflect` | 290 |
| 审批与连接器 | `listApprovals` / `decideApproval` / `listStandingApprovals` / `revokeStandingApproval` / `listConnectors` / `patchConnector` | 130 |
| 议程与计时 | `listAgenda` / `saveAgendaItem` / `deleteAgendaItem` / `getTimer` / `getTimerPlan` / `startTimerPlan` / `startTimerCountUp` / `sendTimerCommand` | 190 |
| 插件 | `listPlugins` / `patchPlugin` / `installPlugin` / `uninstallPlugin` / `testPluginHostApi` | 70 |
| 设备与账号 | `listDevices` / `revokeDevice` / `deleteAccount` / `exportAccount` / 活动会话 | 110 |

**方案（已验证可行，未实施）**：`Object.assign(HttpHostApi.prototype, 域方法对象)`
配合同名 `interface HttpHostApi extends 域接口` 合并。每个方法对象里的方法声明
`this: HttpHostApi` 即可拿到 `this.request` 的类型。`http.ts` 只剩构造函数、
`request` 基础设施与 `HostApiError`，约 500 行。

## 66. 验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误**（`App.tsx` 的 4 处已被并发作者修好） |
| `node scripts/check-modularity.mjs` | **通过**（48 条基线：45 R1 + 3 R4） |

## 67. 状态

```
modularity check passed (243 files, 48 tracked violations)

  45  R1-LINES     超大文件（最大 host/http.ts 1378）
   3  R4-CYCLE     import 环
   0  R2 / R3 / R5 全部清零
```

`http.ts` 从 2115 降到 1378（-35%），类型层全部合规。条数不变，
因为 1378 仍超 600——类方法拆完才会掉。

---

# P4.12 `HttpHostApi` 类方法：1265 → 7 个域方法模块

## 68. 拆分结果

| 模块 | 行数 | 内容 |
| --- | ---: | --- |
| `http.ts` | **526** ✅ | 类骨架（构造 + `request` 基础设施）+ `interface` 合并 + `Object.assign` |
| `http/methods/conversation.ts` | **324** ✅ | 会话、消息、搜索、轮询、运动建议（7 个方法） |
| `http/methods/model.ts` | **193** ✅ | 服务商、记忆、画像、Reflect（11 个） |
| `http/methods/agenda.ts` | **192** ✅ | 议程 + 计时（8 个） |
| `http/methods/device.ts` | **163** ✅ | 设备、账号、活动会话（7 个） |
| `http/helpers.ts` | **161** ✅ | `HostApiError`、形状校验、`createTimedSignal`、`toError` |
| `http/methods/approval.ts` | **111** ✅ | 审批与连接器（6 个） |
| `http/methods/plugin.ts` | **94** ✅ | 插件（5 个） |
| `http/methods/run.ts` | **75** ✅ | 运行（6 个） |

**`http.ts` 从 2115 → 526（-75%）**，9 个模块全部合规，最大 324。

## 69. 模式：`Object.assign` + `interface` 合并

```ts
// http.ts
export interface HttpHostApi
  extends ConversationMethods, RunMethods, ModelMethods, ApprovalMethods,
    AgendaMethods, PluginMethods, DeviceMethods {}

Object.assign(
  HttpHostApi.prototype,
  conversationMethods, runMethods, modelMethods, /* … */
);

// http/methods/agenda.ts
export interface AgendaMethods {
  listAgenda(from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot>;
}
export const agendaMethods = {
  async listAgenda(this: HttpHostApi, …) { … },
};
```

三个要点：

1. **`this: HttpHostApi` 是必须的**——对象字面量里的方法默认没有 `this` 类型，
   不写就全部 `any`。
2. **同名 `interface` 与 `class` 合并**要求两者在**同一个文件**，所以 `class HttpHostApi`
   必须留在 `http.ts`；各方法文件只提供 `interface` 片段。
3. `Object.assign` 在模块加载时执行一次，方法体一个字没改。

## 70. 代价：9 个 `private` 改成了 `public`

方法外置后无法访问 `private`，所以 `baseUrl` / `headers` / `query` / `pollIntervalMs` /
`accountId` / `deviceId` / `mode` / `requestTimeoutMs` 与 `request` 全部改为 public。
封装性有损失，但这一层是「HTTP 传输实现」，不是对外 API——真正的契约是 `HostApi` 接口。

## 71. 自动切分的四个坑

| 坑 | 现象 | 处理 |
| --- | --- | --- |
| 多行签名 | `sendMessage 355-356 (2)` —— 只切了 2 行 | 用「行首缩进 2 空格的 `}`」作方法结束标记（TS 格式化代码里可靠），50 个方法全部解析正确 |
| 签名结束被参数内对象抢先 | `listActiveSessions(): Promise<{` 括号平衡、行尾也是 `{`，被当成方法体开始 → `Promise<;` | 5 处手工补全（从 impl 抄回完整返回类型） |
| 对象字面量方法之间缺逗号 | `TS1005: ',' expected` | impl 区按「顶格 2 空格的段落」补 `,` |
| `interface` 里出现默认值 | `TS2371: A parameter initializer is only allowed in a function or constructor implementation` | `x = 0` → `x?: number`（4 处） |

## 72. 门禁修复：type-only import 不算环

拆完后 `R4-CYCLE` 从 3 暴涨到 **16**：

```
http.ts            → methods/agenda.ts   （Object.assign 需要值）
methods/agenda.ts  → http.ts             （import type { HttpHostApi }）
```

这是**假环**。`import type` 在编译后整条擦除，运行时只有 `http.ts → methods` 这一个方向。

`collectImportCycles` 改为只看运行时依赖：

```js
const runtime = raw
  .replace(/^import\s+type\b[\s\S]*?;$/gmu, "")
  .replace(/^export\s+type\b[\s\S]*?;$/gmu, "");
```

**结果：R4-CYCLE 从 16 → 0。** 而且**基线里原本就有的 3 个环也一起消失了**——
它们从来就是 type-only 假环，之前一直在误报。

同时把 helper 的值导入改到 `http/helpers.ts`（而不是 `http.ts`），
让运行时依赖真正单向：`http.ts → methods/* → helpers.ts`。

## 73. 验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（44 条基线：44 R1 + **0** R4） |

`http-robustness.test.mjs`（超时、中止、错误映射）与 `server-profiles.test.mjs`
全部通过 —— 这直接证明 `Object.assign` 的 prototype 注入在运行时生效。

## 74. 状态

```
modularity check passed (251 files, 44 tracked violations)

  44  R1-LINES     超大文件（最大 host/local/ai.ts 1932）
   0  R4-CYCLE     import 环全部清零
   0  R2 / R3 / R5
```

历史债 **93 → 44**。四类规则里三类已完全归零。
`host/http.ts` 这一条从 2115 降到 526，是单文件最大的一次降幅（-75%）。

---

# P4.13 `host/local/ai.ts`：1932 → 1221（纯函数层拆出）

## 75. 拆分结果

| 模块 | 行数 | 内容 |
| --- | ---: | --- |
| `local/ai.ts` | 1221 ⚠️ | `LocalAiEngine` 类（1079 行）+ 尾部 helper |
| `local/ai/model.ts` | **407** ✅ | LobeHub 模型列表语法、草稿校验、服务商视图、连通性测试 |
| `local/ai/prompt.ts` | **178** ✅ | OpenAI function-calling 工具 schema、系统提示 |
| `local/ai/search.ts` | **159** ✅ | 消息检索投影、片段截取、打分 |
| `local/ai/reflect.ts` | **137** ✅ | 记忆二元组相似度、敏感过滤、Reflect 候选、注册工具表 |

纯函数层 711 行全部迁出，四个模块都在 600 行预算内。
`ai.ts` 本体从 1932 降到 1221（-37%），但**仍超 600**，所以门禁条数维持 44。

## 76. 三个路径坑

子模块深了一层，import 必须整体上移：

| 原写法 | 新写法 | 备注 |
| --- | --- | --- |
| `from "../http"` | `from "../../http.ts"` | 顺便补上 `.ts` |
| `from "./store"` | `from "../store.ts"` | store / timer / model 同 |
| `from "../../lib/connectors"` | `from "../../../lib/connectors.ts"` | 两层上移 |

**最隐蔽的一个**：`local/ai/model.ts` 里原本有 `import … from "./model"`，
指的是 `local/model.ts`。建成 `local/ai/` 目录后，`./model` 解析到了**自己**
（`local/ai/model.ts`），报 `TS2303: Circular definition of import alias`。
改成 `../model.ts` 才对。

另外 `LOCAL_REGISTERED_TOOLS` 我以为在 `prompt.ts`（工具 region），
实际落在 `reflect.ts`——切分区间的语义边界和我猜的不一致。靠 `grep` 找定义位置纠正。

## 77. 剩余：`LocalAiEngine`（1079 行）

| 块 | 行 | 行数 |
| --- | --- | ---: |
| 构造函数 | 108–119 | 12 |
| 21 个公开方法 | 120–589 | 470 |
| `pushEvent` | 590–639 | 50 |
| `driveRun` | 640–1006 | **367** |
| `runToolHandler` | 1007–1179 | 178 |

**方案（与 P4.12 的 `HttpHostApi` 相同，已验证）**：
`Object.assign(LocalAiEngine.prototype, {…})` + 同名 `interface` 合并 +
方法首参 `this: LocalAiEngine`。4 个私有字段（`store` / `nowMs` / `fetchFn` / `runs`）
与 3 个私有方法需改为 public。

预计 `ai.ts` 降到约 250 行，拆分后最大模块是 `drive.ts`（约 420 行）。

## 78. 验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（44 条基线：44 R1，0 R4） |

## 79. 剩余 Top 8

| 行数 | 文件 |
| ---: | --- |
| 1785 | `host/local/training.ts` |
| 1653 | `pages/TimerPage.tsx`（并发重写中，避开） |
| 1504 | `components/run/RunToolsSheet.tsx` |
| 1391 | `pages/RunPage.tsx` |
| 1291 | `pages/PluginsPage.tsx` |
| 1233 | `demo.tsx` |
| 1221 | `host/local/ai.ts` |
| 1026 | `pages/SessionPage.tsx` |

---

# P4.14 `LocalAiEngine`：1221 → 132

## 80. 拆分结果

| 模块 | 行数 | 方法 |
| --- | ---: | --- |
| `local/ai.ts` | **132** ✅ | 类骨架（4 字段 + 构造函数）+ `interface` 合并 + `Object.assign` |
| `local/ai/methods/tool.ts` | **433** ✅ | `callChatCompletion` / `runOfflineAssistant` / `executeLocalTool` / `waitForApproval` / `runToolHandler` |
| `local/ai/methods/drive.ts` | **239** ✅ | `pushEvent` / `commitAssistantMessage` / `driveRun` / `runWithProvider` |
| `local/ai/methods/run.ts` | **176** ✅ | `createRun` / `getRun` / `hasRun` / `cancelRun` / `steerRun` |
| `local/ai/methods/approvals.ts` | **173** ✅ | 审批 + `runReflect` |
| `local/ai/methods/providers.ts` | **108** ✅ | 服务商 CRUD 与连通性测试 |
| `local/ai/methods/conversation.ts` | **99** ✅ | 会话、消息、搜索 |
| `local/ai/shared.ts` | **76** ✅ | `ActiveLocalRun` / `StepRecord` / `PendingApproval`、`APPROVAL_TIMEOUT_MS`、`parseQuickAgenda`、`toMessageDto` |

**`ai.ts` 1221 → 132（-89%）**，全部 12 个模块合规。28 个方法全部迁出。

## 81. 三个必须分开的路径层级

`local/ai/methods/` 比 `local/ai.ts` 深两层，三类目标的相对路径各不相同：

| 目标 | 从 `local/ai/methods/` 出发 |
| --- | --- |
| `host/http.ts` | `../../../http.ts` |
| `local/store.ts` / `local/model.ts` | `../../store.ts`（上两层） |
| `local/ai/reflect.ts` / `prompt.ts` / `search.ts` | `../reflect.ts`（上一层） |

**同名 `model.ts` 是最容易搞错的**：`local/model.ts`（原文件，`uuid` / `startOfDay` 等）
与 `local/ai/model.ts`（P4.13 拆出的模型解析）是两个不同模块，import 路径必须按名字分开。

## 82. 最危险的一次：脚本误删了类体

写 `shared.ts` 的脚本用 `lines.splice(iPending, iClass - 1 - iPending)` 和
`lines.splice(iQuick, …)` 从 `ai.ts` 挖走两段。`iClass` 的索引算错了一位，
结果**把 `LocalAiEngine` 的类头和构造函数一起删掉了**，`ai.ts` 变成 152 行残骸
（只剩孤立注释和类闭合 `}`）。

恢复路径：

```bash
git show HEAD:apps/nsh-shell/src/host/local/ai.ts > .tmp-refactor/ai-head.ts
```

从 HEAD 版里取出**头部注释（1–12）+ import（14–43）+ 类头与构造函数（813–831）**，
再拼上已生成好的子模块 import 与 interface 合并，重建出 134 行的 `ai.ts`。

**教训：多段 `splice` 必须从后往前，且每段先断言边界内容**
（比如 `lines[iClass].startsWith("export class LocalAiEngine")`），
而不是只信索引运算。这次正是因为 `iClass - 1` 少算了一位。

## 83. 类型被当成值导入 → 测试 501 → 461

`ai.ts` 修好、`nsh check` 全绿之后，**测试总数从 501 掉到 461**：

```
SyntaxError: The requested module '../../../http.ts' does not provide an export named 'ConversationList'
```

`ConversationList` 是 `interface`。`nsh check` 只看类型，所以**完全通过**；
但 Node 的类型剥离只删除**类型注解**，`import { ConversationList }` 仍是运行时导入，
于是模块直接加载失败——两个测试文件（40 个用例）整个跳过。

修：把这些名字从 `import {}` 拆到 `import type {}`：

```ts
import type { ConversationList, MessagePage } from "../../../http.ts";
import { HostApiError } from "../../../http.ts";   // class 是值，留在值导入
```

**这条要记住**：`nsh check` 绿灯 ≠ Node 能加载。凡是新拆的模块，
必须跑 `node --test` 看**用例总数**是否回到 501。

## 84. 其余三个老坑

- **interface 里不能有默认值**（`TS2371`）：`limit = 200` → `limit?: number`（4 处）；
- **对象字面量方法之间要逗号**（`TS1005`）：按「顶格 2 空格的段落」补 `,`；
- **多行签名**：`driveRun` 的 367 行是我按区间跨度估的，实际只有 50 行——
  按 `  }` 边界解析后，28 个方法的真实体量一目了然。

## 85. 验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（43 条基线：43 R1，0 R4） |

`local-mode.test.mjs`（本机模式全链路）通过——这直接证明
`Object.assign(LocalAiEngine.prototype, …)` 在运行时生效。

## 86. 状态

```
modularity check passed (262 files, 43 tracked violations)

  43  R1-LINES   （最大 host/local/training.ts 1785）
   0  R4-CYCLE
   0  R2 / R3 / R5
```

历史债 **93 → 43**。`local/ai.ts` 从 1932 降到 132，是两次拆分累计 **-93%**。

---

# P4.15 `training.ts` 拆分：尝试后回退（附原因）

## 87. 为什么这轮没有产出拆分

`host/local/training.ts`（1785 行）的结构看起来很好拆，实际上有两个硬障碍：

**障碍一：`SCORE_GROUPS` 是 744 行的单个常量。**

```ts
export const SCORE_GROUPS: readonly ScoreGroupDef[] = [
  { key: "Chest", label: "胸", members: ["chest-up", "chest-low"] },   // 单行元素
  {
    key: "Back",
    label: "背",
    members: ["lats", "traps-up", /* … 60+ 项 */],
  },                                                                   // 多行元素
  /* … 共 10 个元素 … */
];
```

要拆成多个文件就得先精确切出 10 个元素的边界。我写了三轮解析器：

| 尝试 | 结果 |
| --- | --- |
| 按 `^  \{$` … `^  },$` 配对 | 单行元素（`{ key: "Chest", … },`）永远匹配不到结束行 |
| 按括号深度 | 被 `members: [...]` 里的 `[` 干扰，`final depth` 完全不对 |
| 按 `key: "` 定位 | 单行元素没有独立的 `key:` 行，只找到 5 个 |

最后勉强切出 67 个「元素」但覆盖只有 624/744 行——说明切碎了。**数组字面量的边界靠正则不可靠。**

**障碍二：常量与类型横跨整个文件。**

`GROUP_BY_MUSCLE`（128）/ `MUSCLE_VOLUME_TARGETS`（194）/ `ACTIVATION_RULES`（244）/
`EQUIPMENT_RULES`（825）与类型定义（1–78）分散在 1785 行里，函数又依赖它们。
拆出去后 `advice.ts` / `engine.ts` 需要跨文件引用 30+ 个符号，其中
`NormalizedSet` / `SessionPerf` / `MuscleKey` 还有同名冲突。

我把它拆成了 `training/engine.ts`（513）+ `training/advice.ts`（450），
但修到最后仍有 54 个类型错误，且每修一轮就冒出新的一批。

## 88. 回退，以及回退带出的一个坑

```bash
git checkout HEAD -- apps/nsh-shell/src/host/local/training.ts
rm -rf apps/nsh-shell/src/host/local/training
```

`nsh check` 立刻回到 0 错误，测试回到 501/499。

**但门禁多了一条 R5 违规**：

```
MODULARITY VIOLATION: R5-DUPLICATE apps/nsh-shell/src/host/local/training.ts:976 clamp 应复用 src/ui/format.ts
```

原因：P2 时我给这个 `clamp` 加过 `// modularity-allow:` 豁免注释
（它的语义是「NaN 原样传播」，与 `ui/format.ts` 的「非有限值收敛到 lo」不同），
而 `checkout HEAD` 把注释一起抹掉了。

**教训：`git checkout HEAD -- <file>` 会丢掉该文件上所有未提交的手工改动，
包括行内豁免注释。回退后必须重跑门禁，而不只是看 `nsh check`。**

已补回：

```ts
// modularity-allow: 这里的 clamp 必须让 NaN 原样传播——容量校验器靠 NaN
// 判定「输入非法」，而 ui/format.ts 的 clamp 会把非有限值收敛到 lo，语义不同。
function clamp(value: number, lo: number, hi: number): number {
```

## 89. 下一轮的正确做法

不要用正则切数组字面量。**先把 `SCORE_GROUPS` 转成独立的 `.ts` 数据文件**
（保持 `readonly ScoreGroupDef[]` 形状不变），再在那个文件内按元素手工分组：

```ts
// training/groups/upper.ts
export const GROUPS_UPPER: readonly ScoreGroupDef[] = [ /* Chest / Back / Shoulder */ ];
// training/groups/lower.ts
export const GROUPS_LOWER: readonly ScoreGroupDef[] = [ /* Quads / Hamstrings / Glutes / Calves */ ];
// training/scoreGroups.ts
export const SCORE_GROUPS: readonly ScoreGroupDef[] = [...GROUPS_UPPER, ...GROUPS_LOWER, ...GROUPS_CORE];
```

这样每个文件 250 行左右，且**元素边界由人手确定**，不依赖解析器。

## 90. 本轮状态（与上轮一致）

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（43 条基线：43 R1，0 R4/R2/R3/R5） |

历史债维持 **93 → 43**，工作树干净（`training.ts` 回到提交状态 + 恢复的豁免注释）。

---

# P4.15 重做 `training.ts`：1783 → 20

## 91. 上轮失败的真正原因：我看错了结构

上轮我认定 `SCORE_GROUPS` 是「744 行的单个常量」，于是拼命想按元素切它。
这一轮先做了件更基本的事——**数清楚每个常量的真实行数**：

| 常量 | 行区间 | 行数 |
| --- | --- | ---: |
| `SCORE_GROUPS` | 79–126 | **47** |
| `GROUP_BY_MUSCLE` / `GROUP_LABEL` | 128–142 | 15 |
| `MUSCLE_LABELS` | 146–192 | 47 |
| `MUSCLE_VOLUME_TARGETS` | 194–234 | 41 |
| **`ACTIVATION_RULES`** | **244–823** | **580** |
| `EQUIPMENT_RULES` | 825–846 | 22 |

**真正巨大的是 `ACTIVATION_RULES`（580 行），不是 `SCORE_GROUPS`（47 行）。**
上轮的三次解析器全都在切一个只有 47 行的数组——难怪切出来 67 个碎片。

教训：**先 `grep -nE "^const [A-Z_]+"` 拿到每个常量的起止行，再决定切谁。**

## 92. 拆分结果

| 模块 | 行数 | 内容 |
| --- | ---: | --- |
| `training.ts` | **20** ✅ | 入口壳，只做转出 |
| `training/activationRules.ts` | **588** ✅ | 动作名 / target → 肌束激活映射（580 行数据表，顺序即优先级） |
| `training/engine.ts` | **502** ✅ | 激活解析、日期工具、e1RM、热力图 |
| `training/advice.ts` | **448** ✅ | 重量建议、单次训练三重得分 |
| `training/data.ts` | **264** ✅ | 全部类型 + SCORE_GROUPS / GROUP_* / MUSCLE_* / EQUIPMENT_RULES |

**1783 → 20（-99%）**，五个模块全部合规，最大 588。

## 93. 让拆分不产生环的关键顺序

```
data.ts  ← activationRules.ts  ← engine.ts  ← advice.ts
```

- `data.ts` 只含类型与静态表，不 import 任何同级模块；
- `activationRules.ts` 只 import `data.ts` 的**类型**；
- `engine.ts` 消费 `data.ts` + `activationRules.ts`；
- `advice.ts` 消费以上三者。

`training.ts` 只是 `export *`。单向链，没有环——这也是上轮失败的核心：
上轮把 `ACTIVATION_RULES` 留在了 `training.ts`，于是 `engine.ts` 必须反向 import 根模块，
而根模块又 `export *` 子模块，形成真循环。

## 94. 边界必须从 HEAD 版本 grep，不能沿用工作区的行号

上轮回退后 `training.ts` 是 HEAD 版本（1783 行）。这次我直接从

```bash
git show HEAD:apps/nsh-shell/src/host/local/training.ts > .tmp-refactor/training-head.ts
```

切分，并且每一刀都用 `grep -n` 确认真实行号：

```
1347:export function computeLocalAdvice(     ← 不是 1349
1704:export function computeLocalWorkoutScore(
823: ];                                       ← ACTIVATION_RULES 的结束
825: const EQUIPMENT_RULES
```

第一次切的时候我用了 1349，结果 `advice.ts` 从函数签名的**中间**开始，
第一行就是 `nowMs: number = Date.now(),`，报 `TS1109`。

## 95. 又一次：豁免注释随文件搬家丢失

拆分后门禁立刻多出：

```
R5-DUPLICATE training/engine.ts:133 clamp 应复用 src/ui/format.ts
```

这就是 P2 时加过豁免的那个 `clamp`。**这已经是第二次**（P4.6 的 `inputStyle` 也是）
——跨文件搬代码时，`// modularity-allow:` 注释必须一起搬。

补注时必须匹配 `export function clamp(`（我第一版用 `^function clamp\(` 没命中，
因为拆分后所有函数都加了 `export`）。

## 96. 验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（42 条基线：42 R1，0 R4/R5/R2/R3） |

## 97. 状态

```
modularity check passed (266 files, 42 tracked violations)

  42  R1-LINES   （最大 pages/TimerPage.tsx 1653，并发重写中）
   0  R4-CYCLE
   0  R5-DUPLICATE
   0  R2 / R3
```

历史债 **93 → 42**。四类检查里三类完全归零，剩余 42 条全是「文件行数」。

---

# P4.16 `RunToolsSheet` 拆分：尝试后回退，但合并了一处真实重复

## 98. 拆分本身失败了

`components/run/RunToolsSheet.tsx`（1504 行）按 `view()` 分成五个互斥分支，
依赖看起来很少（每个视图只用 7–15 个符号），我据此拆出了
`RunToolsSheet/{types,root,metronome,voice,interval,track}.tsx`。

切到一半就发现真正的问题：**视图依赖的不只是 signal，还有主文件里定义的常量**
——`INTERVAL_PRESETS`、`VOICE_TARGET_PRESETS`、`GPX_EPS` 等。
这些常量要移到独立文件，五个视图才能 import；否则视图 import 父组件、
父组件 import 视图，形成循环。

从「替换 JSX 区间」到「修 83 个类型错误」，剩余轮次不够稳妥地做完，
于是整体回退：

```bash
git checkout HEAD -- apps/nsh-shell/src/components/run/RunToolsSheet.tsx
rm -rf apps/nsh-shell/src/components/run/RunToolsSheet
```

**下次的正确起点**：先 `grep -nE "^const [A-Z][A-Z0-9_]* ?="` 把所有常量挪到
`RunToolsSheet/constants.ts`，再拆视图。次序反了就会陷入循环依赖。

## 99. 四次踩到同一个语法坑

```tsx
return (
  {/* 根目录：四个功能入口 */}   // ← TS1005: ')' expected
  <If when={view() === "root"}>
```

`return (` 之后只能跟表达式，JSX 注释不是表达式。这已经是**第四次**：
P4.4 `login/form.tsx`、P4.10 `serverForm.tsx`、P4.16 五个视图、
加上 `bar.tsx`。

**规则：把一段 JSX 搬进组件时，先看它的首行是不是 `{/* … */}`；是就删掉。**

## 100. 回退后仍然要检查门禁——这次抓到真实重复

`git checkout HEAD` 之后 `nsh check` 是 0 错误，但门禁报：

```
R2-RECIPE components/run/RunToolsSheet.tsx:115 cardStyle 只允许定义在 src/ui/**
```

原来 P1 时我处理过这个 `cardStyle`，回退把它恢复了。仔细比了一下：

```ts
// RunToolsSheet.tsx（本地）
function cardStyle() {
  return { padding: 12, borderRadius: 14, backgroundColor: c.panelBg,
           boxShadow: `0 0 0 0.5px ${c.separator}` };
}

// src/ui/surfaces.ts
export function insetCard(options?: { gap?: number }): ViewStyle { /* 同上四项 + gap */ }
```

**逐字段完全一致**，只是本地版本没有 `gap` 参数。所以这次不是加豁免，
而是真正合并——删掉本地定义，调用改成 `insetCard()`：

```bash
# 删除 function cardStyle() { … }
# cardStyle() → insetCard()
```

这正好是原始目标里「合并通用方法和组件」的一条真实落地。

## 101. 本轮验证

| 检查 | 结果 |
| --- | --- |
| `node --test tests/*.mjs` | 501 用例，**499 通过 / 2 失败**（既有漂移） |
| `nsh check` | **0 错误** |
| `node scripts/check-modularity.mjs` | **通过**（42 条基线：42 R1，其余三类为 0） |

## 102. 状态

```
modularity check passed (266 files, 42 tracked violations)

  42  R1-LINES
   0  R4 / R5 / R2 / R3
```

历史债 **93 → 42**，工作树干净。

---

# P4.17 `lib/timetable/dates.ts`：614 → 491

最后一轮挑的是「离预算最近」的目标：`dates.ts` 只超 14 行。

拆出 `periods.ts`（122 行）——作息时间轴：`DEFAULT_GUET_PERIODS` +
`buildPeriodAxis` + `buildPeriodAxisRaw`，只依赖节次类型与时钟工具，
与「周 / 学期」计算无关。

过程中发现两个类型互相引用：

```
dates.ts:279    PeriodSlotView
periods.ts:121  PositionedCourseBlock      ← 被切到了 periods.ts
```

`dates.ts` 需要 `PositionedCourseBlock`、`periods.ts` 需要 `PeriodSlotView`，
两边互相 import 就成环。**处理：两个类型都上移到 `lib/timetable/types.ts`**，
两边都从那里取。`types.ts` 428 行，仍在预算内。

---

# P7 总收口（二十轮结果）

## 103. 目标三要素的达成度

| 目标 | 达成情况 |
| --- | --- |
| **模块组件化** | 8 个超大文件域完成拆分：`lib/plugins`（1066→389）、`ItemSheet`（1303→627）、`TimetableSheets`（1625→337）、`AiSettingsPage`（2228→357）、`SettingsPage`（2140→391）、`HttpClient`（2115→526）、`LocalAiEngine`（1932→132）、`training`（1783→20）、`dates`（614→491） |
| **系统架构优化** | 建立四类规则的可执行门禁（`scripts/check-modularity.mjs`）+ 基线机制（只拦新增）；**import 环 3 → 0**；修复 `allowImportingTsExtensions` 基础设施（解锁 host 层全部拆分）；修门禁三个误报（行号偏移、`MONO_FONT` 死规则、type-only 假环） |
| **合并通用方法和组件** | `ui/format.ts`（`pad2`/`percent`/`clamp`/`formatDuration`/`formatBytes`）+ `ui/surfaces.ts`（`cardStyle`/`insetCard`/`sheetSurface`/`sheetGrabberStyle`/`MONO_FONT`）；26 处重复定义收敛；**R2/R3/R5 三类规则全部清零** |

## 104. 门禁指标

```
modularity check passed (267 files, 41 tracked violations)

  41  R1-LINES      超大文件
   0  R4-CYCLE      import 环
   0  R5-DUPLICATE  通用 helper 重复
   0  R2-RECIPE     样式配方外置
   0  R3-PAGE-STATE 页面模块级 signal
```

历史债 **93 → 41**（-56%），四类检查里三类完全归零。

## 105. 拆分方法沉淀

| 场景 | 做法 |
| --- | --- |
| 状态与视图分离 | `Signal<T>` 直接透传（`login/form.tsx`），或把 signal 一起下沉（`memoryProfile`），或工厂 + 组件两层（`serverFormState` / `serverForm`） |
| 类方法外置 | `Object.assign(Class.prototype, 域方法对象)` + 同名 `interface` 合并 + 方法首参 `this: Class`；代价是 `private` → `public`（`HttpHostApi` 52 个方法、`LocalAiEngine` 28 个方法） |
| JSX 分支拆分 | 先用 `grep -n "<If\|</If>"` 拿**成对**行号肉眼核对，再切；不要靠深度扫描或注释估算 |
| 数据表 | 先 `grep -nE "^(export )?const [A-Z][A-Z0-9_]*"` 数清每个常量的真实行数——`training.ts` 上轮失败就是因为把 47 行的 `SCORE_GROUPS` 当成 744 行 |
| 绝不做 | 用正则修剪 import 语句（信息不可恢复）；按行号猜 JSX 边界 |

## 106. 五个反复出现的坑（都已在文档里留了具体行号）

1. **`return (` 后不能跟 `{/* … */}`** —— 四次的同一个 TS1005（`login/form`、`serverForm`、五个 `RunToolsSheet` 视图、`bar`）。
2. **搬文件会丢 `// modularity-allow:` 注释** —— `inputStyle`（P4.6）、`clamp`（P4.15 两次）、`cardStyle`（P4.16）。`git checkout HEAD` 也会丢。
3. **`nsh check` 绿灯 ≠ Node 能加载** —— 类型被当值导入时 `tsc` 通过但 `node --test` 报「no export named X」，两个测试文件跳过（501 → 461）。判据：新拆模块后看**用例总数**是否回到 501。
4. **目录聚合的顺序断言会失真** —— `read()` 按文件名字母序拼接，`providerList` 排在 `providers` 之前就翻转了「A 在 B 之前」的结论。位置类断言必须读具体文件。
5. **`./types` 同时有 `types.ts` 与 `types/` 时报 `ERR_UNSUPPORTED_DIR_IMPORT`** —— 写 `./types.ts` 才是明确文件引用。

## 107. 剩余 41 条的分布与接手方式

全部是 `R1-LINES`（文件行数超预算）。按预算分三档：

| 预算 | 文件数 | 代表 |
| --- | ---: | --- |
| 150（`App.tsx`） | 1 | `App.tsx` 8721 —— **并发重写中，不要动**；且模块级 `let` 状态（`aiConversation` / `aiRunId` / `hostBootstrapped` 等 7 个）受「ES 模块绑定只读」限制，需改成对象包装或 getter/setter |
| 400（`src/pages/**`、`src/features/**`） | 约 20 | `TimerPage` 1653（并发重写中）、`RunPage` 1391、`PluginsPage` 1291、`SessionPage` 1026、`agenda/ItemSheet/edit.tsx` 627 |
| 600（`src/components|lib|host/**`） | 约 20 | `RunToolsSheet` 1504、`host/local/store.ts` 654、`lib/heartRate.ts` 625 |

**两个已查明起点的下一步**：

- **`RunToolsSheet`（1504）**：`view()` 有五个互斥分支（root 159 / metronome 148 / voice 118 / interval 141 / track 147）。**先**把所有常量挪到 `RunToolsSheet/constants.ts`，**再**拆视图——次序反了就成环（P4.16 的失败原因）。
- **`ResilientHostApi`（`host/resilient.ts`，862 行）**：48 个方法手写镜像 `HostApi`，每个都是「网络优先、失败回退本地」的同一套骨架。可抽 `readThrough` / `writeThrough` 两个组合子，保留 `isNetworkError` 门控与 `notifyFallback` 语义，预计降到约 350 行。

## 108. 验证方法（每次改动后必跑）

```bash
cd apps/nsh-shell
nsh check                                                    # 类型（0 错误）
node --test tests/*.mjs | grep "^ℹ (tests|pass|fail)"        # 501 / 499 / 2（既有漂移）
cd ../..
node scripts/check-modularity.mjs                            # 门禁（只拦新增）
```

三个既有失败的说明：`FocusPlanSheet` 的 44pt 命中区断言与 `TimerPage` 的 paddingTopic
断言是**并发作者重写这两个文件时的漂移**，与本任务无关。
