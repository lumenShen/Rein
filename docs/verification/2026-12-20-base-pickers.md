# 基础选择器（滚轮 / 日历）落地记录

## 1. 基本信息

| 项目 | 内容 |
|---|---|
| 验证编号 | `UI-PICKER-001` |
| 主题 | 抽出「滚轮选择器」与「日期字段」两个基础控件，并替换程序内手写的同类实现 |
| 结论 | `通过`（限本机 Windows 头less + 真窗口；iOS / Android 真机未验证） |
| 验证人 | EffiBuddy agent |
| 日期 | `2026-12-20` |
| 关联里程碑 | — |
| 关联 ADR / Issue | 无（沿用 `docs/design/shell-ui-spec.md` 的控件规范） |

## 2. 设备与环境

| 项目 | 内容 |
|---|---|
| 设备型号 | 开发机（Windows） |
| 操作系统 / 版本 | Windows（`nsh test --target windows` 跑通，说明真窗口宿主可用） |
| CPU / 内存 | 未记录 |
| 屏幕 / 缩放 | 未记录；截图取自 390×844 逻辑尺寸 |
| 应用版本 | 未提交（工作区改动）；`package.json` 0.22.0 |
| Rust / NSH / 工具链版本 | `nsh 0.9.0 (24aaed6)`；Node 26.4.0 |
| 数据库 / 存储 | 测试用一次性目录；本机模式无服务端 |
| 网络 | 离线（`nsh test` 宿主没有网络栈，符合预期） |

## 3. 前置条件

- [x] 在 `apps/nsh-shell` 下执行（`nsh test` 默认在当前目录找测试）
- [x] 构建产物路径：`.nsh/out`（由 `nsh` 自己管理，未手工改动）
- [x] 测试数据：`tests/picker-fixture.tsx` 里的固定值（09:40 / 2026-05-01 / 颗数 3）
- [x] 旧本地数据：测试宿主每次用新目录

## 4. 步骤、预期与实际

| # | 操作步骤 | 预期结果 | 实际结果 | 是否通过 |
|---|---|---|---|---|
| 1 | `nsh check` | 无类型错误 | `info nsh::check no type errors` | 是 |
| 2 | `nsh test tests/base-picker.test.tsx` | 4 条用例全过：点一行换值、拖一行换一格、有序列到头停住、日历选日 + 清除 | 4 passed / 0 failed | 是 |
| 3 | `nsh test tests/timer-plan-sheet.test.tsx` | 真应用里「安排专注 → 到点」滚轮能点、能拖，切换今天/明天只动日期 | 8 passed / 0 failed | 是 |
| 4 | `nsh test tests/timer-plan.test.tsx` | 滚轮纯数学：位移取整、循环回绕、有序列夹取、原地一甩、值域与最近值 | 21 passed / 0 failed | 是 |
| 5 | `nsh test tests/agenda-sheet.test.tsx` | 日程新建表单的「日期」是日历字段（`12月21日 周一`），保存链路不变 | 6 passed / 0 failed | 是 |
| 6 | `nsh test tests/timetable-ui.test.tsx` | 考试表单的「考试日期」改为日历字段，手动添加考试仍能保存 | 5 passed / 0 failed | 是 |
| 7 | `node --test tests/apple-hig-adoption.test.mjs` | 选中胶囊仍走 `accent` 实底 + `accentContrast` 文字（HIG 对比度） | 43 passed / 0 failed | 是 |
| 8 | `nsh test --target windows` 临时用例（已删） | 真窗口截图：夹具（`.tmp-verify/picker.png`）与真应用的「安排专注 · 到点」卡（`.tmp-verify/until-sheet.png`）——5 行可见、正中一行放大加深、整组共用一条高亮带 | 两张截图均已人工核对，位于忽略提交的 `.tmp-verify/` | 是 |
| 9 | 鼠标滚轮在滚轮上滚动 | 一格一行 | **未执行**：`onWheel` 只有真鼠标/触控板能触发，自动化里没有对应步骤 | 未验证 |
| 10 | iOS / Android 真机上的拖动与日历弹层 | 手感与布局一致 | **未执行**：本机只有 Windows 宿主 | 未验证 |

## 5. 日志与证据

| 类型 | 位置 / 内容 |
|---|---|
| 测试输出 | `nsh test` 的 `✓ N tests: N passed, 0 failed` 行（上面每行都不含失败项） |
| 截图 | 真窗口渲染的滚轮：5 行、正中 `09 40` 加粗、`07/08` 与 `10/11` 逐级变淡、整组一条浅灰高亮带 |
| 报错 | 无 |

运行全量 `nsh test` 时另有**与本改动无关**的既有失败，记录在此以免误判：

| 失败项 | 原因 | 归属 |
|---|---|---|
| `tests/settings-server-account.test.tsx` | `src/lib/glassShader.ts:299` 模板字符串里有未转义的反引号 → 解析失败 | 工作区里他人的在途改动（`glass.ts` / `glassRuntime.ts` / `glassShader.ts` 均未提交） |
| `tests/glass-refraction.test.mjs`、`tests/glass-shared-backdrop.test.mjs` | 同上，`ERR_INVALID_TYPESCRIPT_SYNTAX` | 同上 |
| `tests/run-app-ui.test.tsx`、`tests/run-auto-pause-ui.test.tsx` | 期待「设定目标」，运动页当前渲染的是计算工具看板 | 同上（`pages/RunPage.tsx` 未在本次改动范围） |
| `tests/zz-ai-shots.test.tsx` | 截图基线 / 网络 | 既有 |
| `vendor/nsh-platform-android/tests/*` | 安卓宿主用例，本机缺少对应环境 | 既有 |

## 6. 结论与后续

- **结论**：`通过`（Windows 头less + 真窗口截图；两个真机平台未验证）
- **阻塞原因**：无
- **是否触发 ADR**：否
- **后续动作**：
  1. 在 iOS / Android 真机上过一遍拖动、点选与日历弹层（尤其触屏上 `DatePicker` 变成底部 sheet 时的间距）；
  2. 桌面用真鼠标验证 `onWheel` 的方向与步长（模型里方向约定：向下滚 = 索引增大）；
  3. 三处手写步进器（`FocusPlanSheet` / `session/StatusPane` / `PluginsPage`）是「选一个数」的第三种写法，下一轮可以合并成一个基础 `Stepper`；
  4. `nsh-platform-*` 的既有失败与 `glassShader.ts` 的解析错误不属于本轮范围，仍待处理。
- **已知限制**：滚轮不模拟惯性滑动（松手按位移取整，只有「原地一甩」按速度补一格），这是刻意的——离散控件上按速度预测会让手指和结果对不上。

## 7. 复核

| 项目 | 内容 |
|---|---|
| 复核人 | 待定 |
| 复核日期 | — |
| 复核结论 | 待定 |
