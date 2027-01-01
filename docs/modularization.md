# 模块化与「上帝文件」拆解记录

本文记录把几个超大源文件按职责拆成模块的过程、原则与剩余清单。
拆分**不改行为**：只搬代码、不动逻辑，每一步都用 `cargo check` / `cargo test` / `check-layering` 验证。

## 一、原则

1. **一份职责一个文件**。`lib.rs`（或 `mod.rs`）只保留三样东西：模块文档、`mod` 声明、再导出。
   目标是「打开任何一个文件，30 秒内知道它管什么事」。
2. **导入集中一处**。原本堆在文件头的几十行 `use` 收进 `imports.rs`（`pub(crate) use`），
   子模块统一 `use crate::imports::*;`；同级模块之间直接 glob 引入需要的兄弟模块，
   每个文件开头都是同一套可预测的前缀。
3. **跨文件 impl**。Rust 允许同一类型的多个 inherent impl，所以「一个 1200 行的 `impl X`」
   可以按方法组拆到多个文件，`impl X { ... }` 在每个文件里各写一次即可，不需要动类型定义。
4. **可见性只提到 `pub(crate)`**。跨文件调用原本「同在一个模块所以能看见」的私有项，
   统一提为 `pub(crate)`；真正对外 API（`SqliteStore`、`ServerStore`、`AuthState`…）仍在
   crate 根 `pub use`，**外部 crate 的路径与写法完全不变**（`crate::AppState`、
   `rein_server::auth::AuthState` 照旧）。
5. **测试跟着代码走**。原来内联在文件末尾的 `mod tests` 拆成 `tests.rs`，`mod.rs` 里
   `#[cfg(test)] mod tests;`，测试内容一字不改。
6. **每一步都能编译**。先搬、再编译、再修可见性，绝不一次性重写。

## 二、已完成的拆分

| 原文件 | 原行数 | 拆分后 | 现在最大的单文件 |
| --- | ---: | --- | ---: |
| `crates/storage-sqlite/src/lib.rs` | 3061 | 14 个文件（`lib.rs` 56 行） | `run_repo.rs` 419 行 |
| `apps/server/src/lib.rs` | 2356 | `lib.rs` + 9 个文件 | `socket.rs` ~480 行 |
| `crates/server-store/src/lib.rs` | 1691 | 22 个文件，其中 `impl ServerStore`（1270 行）按方法拆成 8 个 | `projection.rs` 737 行（原有） |
| `apps/server/src/routes_agenda_write.rs` | 1487 | 目录模块 7 个文件 | `parse.rs` ~500 行 |
| `apps/server/src/routes_timer.rs` | 1390 | 目录模块 8 个文件 | `fold.rs` ~380 行 |
| `apps/server/src/auth.rs` | 1364 | 目录模块 10 个文件 | `state.rs` ~350 行 |
| `crates/training-score/src/muscles.rs` | 1202 | 目录模块 6 个文件 | `rules.rs` 620 行（激活表） |
| `crates/storage/src/repo.rs` | 838 | 目录模块 10 个文件 | `message.rs` 172 行 |

### 模块地图

**`rein-storage-sqlite`**

| 模块 | 职责 |
| --- | --- |
| `migrations` | 全部 `CREATE TABLE` 脚本与 `MIGRATIONS` 表 |
| `sql` | 运行期 SQL 常量 |
| `store` | `SqliteStore` 本体（打开 / 内存模式 / 迁移 / 加锁） |
| `convert` | 行值 ↔ 领域对象、错误映射、分页 |
| `projection` | 事件 → 业务投影的公共步骤（任务 / 日程） |
| `task_repo` / `agenda_repo` / `timer_repo` / `run_repo` / `conversation_repo` / `message_repo` | 各自仓储 trait 实现 + 该聚合的投影辅助 |
| `sync_repo` | cursor / outbox / applied_ops / 事件应用事务 |

**`rein-server`（服务端内核）**

| 模块 | 职责 |
| --- | --- |
| `consts` | 服务名、心跳间隔、帧枚举、错误码表 |
| `state` | `AppState` 定义与基础访问 |
| `fanout` | 第二组 `impl AppState`：waker、扇出、邮箱排空、订阅补发 |
| `rate_limit` | 按账号令牌桶写入限流 |
| `session` | `Session`、重同步上下文、drain 结果 |
| `router` | `app()` 路由表 + `/healthz` `/metrics` `/v1/protocol` |
| `handshake` | WS 升级前的票据认证提取器 |
| `socket` | 单连接主循环与帧处理 |
| `frame_error` | 协议错误帧构造与发送 |

**`rein-server-store`**

`store`/`store_core`（打开与迁移）、`store_conversations`、`store_events`（序号、追加、读取）、
`store_replay`、`store_idempotency`、`store_outbox`、`store_projection_reads`、
`store_account_delete`、`ports_write`/`ports_read`（trait 实现）、`consts`/`rows`/`internal`。

**`routes_agenda_write`**：`handler`（两个端点）、`parse`（请求体解析与校验）、`submit`（提交编排）、
`revision`（版本折叠）、`response`（HTTP 响应构造）、`consts`。

**`routes_timer`**：`handler`、`parse`、`fold`（事件折叠）、`submit`、`focus`（专注片段记账）、
`response`、`consts`。

**`auth`**：`consts`、`mode`（认证模式 / 发布环境）、`bind`（绑定策略）、`release`（发布不变式）、
`state`（`AuthState` 与登录流）、`error`、`env`（环境变量读取）、`ticket`（票据解码）、`tests`。

**`training-score/muscles`**：`keys`（`MuscleKey`/`Level`）、`groups`（评估组与折叠）、
`bands`（档位与热力）、`rules`（动作名 → 激活表，620 行纯数据）。

**`rein-storage/repo`**：`types`（待同步操作 / 应用结果）、`task`、`agenda`、`timer`、`run`、
`conversation`、`message`、`sync`（cursor / outbox / event / applied_ops 四个 trait）、`tests`。

**`apps/nsh-shell/src/shell`（前端页面壳）**

| 模块 | 职责 |
| --- | --- |
| `types.ts` | `PageShellDefinition` / `ToolbarInput` / `ToolbarDraft` / `PageToolbar` 的纯类型 |
| `registry.ts` | 页面壳登记表：`kind` / `parent` / `title` / `tabBar` / `chrome` / `toolbar`，以及 `resolveShell` / `activeTabFor` / `shellBackLabel` |
| `toolbars/*.ts` | 每页一条标题按钮区 builder（agenda / fitness / ai / timer / timetable / plugins / settings / home / subPage） |
| `src/toolbar.ts` | 管线：清单屏只留标题、窄屏收掉搜索与分段、按注册表把返回胶囊插在最左 |
| `pageStack.ts` | 显式页面层级栈 + `planShellBack`（返回去哪），纯函数、无 nsh 依赖 |
| `PageShell.tsx` | 标题栏 + 报警条 + 主内容区（`scroll` / `fill` / `composer`）+ 顶部渐隐 |
| `TitleBar.tsx` / `PageHeader.tsx` | 壳的标题栏（委托 `components/Toolbar`）与内容区抬头 |

拆之前：`src/toolbar.ts` 是 417 行的 `page === "..."` if 链（桌面与窄屏各写一遍），
`App.tsx` 里两条硬编码返回（`ai-settings → ai`、`timetable-settings → timetable`）加一段
「用浏览历史猜上一页」，`src/app.tsx` 里按页面名分叉的主内容区、顶部渐隐与标题栏。
拆之后新增一页只改注册表，返回目标由 `parent` 声明。

行为等价性用一次性对比脚本核对过：18 个页面 × 宽/窄 × 清单屏/详情屏 × 搜索条 × 分段 ×
课表连接态，共 576 组输入的工具栏视图与旧实现逐字段一致（残留差异只在不可达状态：
AI 舞台的三层标题/动作已由标准标题栏承载，插件/设置页的搜索行没有入口）。


**页面壳第二期（三级页 + 宿主任收口）**

| 变更 | 位置 |
| --- | --- |
| 注册表补四个布局字段：`pane` / `searchDrivesPane` / `hideSyncWhenCramped` / `render` | `src/shell/registry.ts`、`src/shell/types.ts` |
| 宿主里五处「按页面名分叉」改为读注册表（`applyRoute` 的七页枚举、`toggleMobileSearch`、`closeSearch`、`children()` 十七项白名单、同步胶囊） | `App.tsx`、`src/app.tsx` |
| 三级页 `ai-provider`：`/ai/settings/providers/:id`，父页 `ai-settings` | `routeTable.ts`、`registry.ts`、`routes.tsx` |
| AI 控制中心的「服务商详情」从页内 `subview` 升级为真页面：URL、标题栏、逐级返回都归壳；页内那颗重复的返回键在详情页收起 | `pages/AiSettingsPage/{providers,types,index}.tsx` |
| 主页从 `children()` 特例改成路由出口（`case "home"`），壳与其它页一致 | `routes.tsx`、`App.tsx` |
| `SUBPAGE_LABEL` 删除：二级页名字只写注册表 `title`，`navLabel` 兜底读它 | `src/demo/shell.ts` |

**没有做（有意留下）**：

- **插件明细 / 番茄钟预设仍走「左二栏选中态」**：它们在桌面本来就是 list+detail 两栏，
  不是页面层级；硬改成路由页会把桌面的两栏拆开。所以只保留 `/plugins/:id` 与
  `/timer/presets/:id` 的选中语义。
- **两张注册表没有合并**：`leftPanes.ts`（左二栏投影）与 `shell/registry.ts`（页面壳）
  关心的是两件事，合并会把「左二栏」也塞进页面壳，反而更难改；两者的一致性由
  `tests/page-shell.test.mjs` 交叉校验（漏登记会点名）。
- **`FitnessPage` 的卡片抬头没有换成 `PageHeader`**：那是卡片内的小节标题（18px + 行内
  按钮），不是页级抬头；换过去会连字号一起变，属于视觉改动而不是收口。

## 三、验证

```bash
cargo fmt -p rein-storage-sqlite -p rein-server-store -p rein-server -p rein-storage -p rein-training-score
cargo test --workspace          # 82 个测试二进制、1015 个用例全绿
node scripts/check-layering.mjs # layering check passed (16 crates)
```

拆分过程中对比了 `git diff` 的语义等价性：只搬位置、不提可见性就无法编译，因此每一处
`pub(crate)` 都是编译器要求的，没有顺手扩大暴露面。

## 四、剩余清单（尚未拆）

按「收益 / 风险」排序，后续可以照同一手法继续：

| 文件 | 行数 | 建议 |
| --- | ---: | --- |
| `apps/nsh-shell/App.tsx` | 1714 | NSH 入口：窗口声明 + 演示状态 + 交互绑定。建议拆出 `src/entry/frame.tsx`（窗口与主题）、`src/entry/state.ts`（signal 与 demo 状态）、`src/entry/actions.ts`（`ShellActions` 实现），`App.tsx` 只留装配。JSX 与 Hook 顺序敏感，需要人工小步搬并且每步跑 nsh-shell 的 `tsc` + 组件测试。 |
| `crates/training-score/src/score.rs` | 1320 | 表（`SCORE_WEIGHTS`/`FREQ_SCORES`/`SETS_STEPS`…）与算法（`compute_training_score`、`score_group`）分离：`score/tables.rs` + `score/compute.rs` + `score/advice.rs`。 |
| `crates/training-score/src/advice.rs` | 1309 | `MUSCLE_VOLUME_TARGETS`（317 行纯数据）单独成 `advice/targets.rs`；e1RM 估算与四因子拆 `advice/e1rm.rs`、`advice/factors.rs`。 |
| `apps/server/src/backend.rs` | 1194 | 与 `server-store` 同一手法：把 `impl Backend` 按「会话 / 事件 / outbox / replay / 幂等」拆成多文件，`MemoryBackend` 单独成文件。 |
| `apps/nsh-shell/src/demo.tsx` | 1168 | 演示数据源：按页面（agenda / timer / chat / plugins）拆，与 `src/demo/types.ts` 对齐。 |
| `apps/server/src/routes_run.rs` | 898 | `handler` / `worker`（Run 生成）/ `response`。 |
| `apps/server/src/routes_agenda.rs` | 784 | 读端点 + 折叠逻辑分离。 |
| `apps/server/src/devices.rs` | 712 | 设备注册表：存储层与校验分离。 |
| `apps/server/tests/http.rs` | 2636 | 集成测试的超大文件，建议按端点拆测试文件（`tests/http/health.rs` 等）。 |
| `crates/storage-sqlite/tests/store.rs` | 2816 | 同上，按仓储 trait 拆。 |

## 五、可复用的机械流程

这次用的两个一次性工具（放在 `.tmp-refactor/`，不属于仓库产物）：

1. `split.mjs` —— 按顶层条目（`fn`/`struct`/`impl`/`const`）把文件切片到多个模块，
   自动带上条目上方的文档注释与属性，自动生成模块头部的 `use` 前缀，并给私有项加 `pub(crate)`。
2. `split-methods.mjs` —— 把一个大 `impl` 块按方法名分派到多个文件，每个文件各自
   `impl X { ... }`；这是拆 `server-store` 那 1270 行 `impl` 的关键。

两者都要求「所有条目/方法必须显式分配到某个模块」，漏掉一个就报错退出——
这保证拆分不会静默丢代码。

## 六、门禁

`scripts/check-modularity.mjs` 把上面的原则变成可执行规则（与 `check-layering.mjs` 同风格，零依赖）：

| 规则 | 内容 |
| --- | --- |
| `R1-LINES` | 单文件行数预算：`App.tsx` ≤150、`src/ui/**` ≤300、`src/pages/**` ≤400、`src/features/**` ≤400、`src/app/**` ≤400、`src/host/**` ≤600、`src/lib/**` 与 `src/components/**` ≤600 |
| `R2-RECIPE` | 样式配方（`cardStyle` / `card` / `inputStyle` / `sheetGrabberStyle` / `*MONO_FONT` / `sheetSurface`）只能定义在 `src/ui/**` 与 `src/theme.ts` |
| `R3-PAGE-STATE` | `src/pages/**` 不得有**模块级** `signal(`；组件体内的局部 UI 态合法 |
| `R4-CYCLE` | `src/**` 的相对 import 图无环 |
| `R5-DUPLICATE` | `pad2` / `percent` / `clamp` / `formatByteSize` / `formatDuration` 不得重复定义，应 import `src/ui/format.ts` |

历史债记在 `scripts/modularity-baseline.json`，门禁只对**基线之外的新违规**退出非零，
并对已修掉的条目报告「N 条可清理」：

```bash
node scripts/check-modularity.mjs                  # CI / 提 PR
node scripts/check-modularity.mjs --strict         # 看全部历史债
node scripts/check-modularity.mjs --write-baseline # 收敛后重写快照
```

### 行内豁免

少数「同名但语义确实不同」的实现不该合并（合并会改行为）。这类要写行内豁免，
**并且必须写清原因**，让下一个人知道这是审过的决定：

```ts
// modularity-allow: 让 NaN 向上传播——上层容量校验靠它发现脏输入；
// ui/format.ts 的 clamp 会把 NaN 静默换成 lo，语义不同，不能合并。
function clamp(value: number, lo: number, hi: number): number {
```

规则会在违规行**及以上 3 行**内寻找 `modularity-allow`。用它之前先问一遍：
这是「真的不同义」，还是「我懒得改」？后者请老老实实 import。

基线当前状态与改造前体检数据见
[`docs/verification/2026-12-19-modularization-baseline.md`](verification/2026-12-19-modularization-baseline.md)。

## 七、测试断言与拆分的关系

`apps/nsh-shell/tests/apple-hig-adoption.test.mjs` 是按源码做字符串断言的守门测试。它原先
`read("pages/X.tsx")` 直接读单文件，等于把「实现必须写在这个文件里」写死进了测试——
一旦上移通用组件就会误报。

现在该文件的读取层支持三种落地形态（精确文件 / 同名目录 / kebab 目录），并新增 `readUnion()`
把「同一能力的多个可能落点」取并集。**拆分与合并对断言透明，断言本身没有被放松**：
页面若不再内联 `cardStyle`，反而必须 import `ui/surfaces` 的共享实现。

新增按源码断言的测试时请沿用这两个 helper，不要再直接 `readFileSync(resolve(SRC, path))`。
