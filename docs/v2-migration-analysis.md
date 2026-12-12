# v2 → v3 迁移分析

> 目的：把 `C:\Users\Administrator\Documents\Rein`（Vue 3 + Tauri，下文称 **v2**）的用户端体验，
> 以可验证的方式升级到 `Rein_v3`（NSH + Rust 事件溯源，下文称 **v3**）。
>
> 这份文档只写**代码里能查到的事实**与**明确的取舍**，不写愿景。

## 0. 结论先行

| 层面 | 能否直接迁移 | 落地方式 |
|---|---|---|
| 数据（日程 / AI 对话 / 专注记录） | 能，需转换 | 离线迁移工具 `tools/v2-migrate`，读 v2 的 SQLite、写 v3 的事件流 |
| 通用办法（两步确认、内容交换动效、媒体查询…） | 能，需重写 | 提取成 v3 的 TS 模块，附单元测试 |
| 设计令牌（404 个 CSS 变量） | **不采纳** | v3 的 `Palette`/`METRICS` 是唯一样式来源（用户明确指示：v2 UI 与 v3 不符） |
| UI 组件（Vue SFC） | **不能** | v3 是 NSH/TSX，组件模型不同；只迁**交互与信息结构**，不迁代码 |
| 营养 / 运动 | **部分迁移** | 餐次与训练会话迁成 agenda 条目；营养库（kcal/蛋白/维生素）与训练计划定义不迁 |
| 健康 / 知识库 / 账本 / 校园 | **不做** | v3 没有对应域；强行并入日程会制造「假日程」 |

## 1. v2 的规模（事实）

```
src/pages/            30+ 个页面（AI / Campus / Course / Diet / Exercise / Focus / Health /
                      Ledger / Nutrition / Plan / Program / FileLibrary / Knowledge / Models …）
src/composables/      18 个通用办法
src/styles/tokens.css 404 个 CSS 变量（对齐 HarmonyOS 设计规范）
src-tauri/src/db.rs   62 张表，10 轮迁移
```

v3 目前只有：日程、AI 对话、番茄钟、插件、设置、账号导出/删除。

**v2 的功能面是 v3 的若干倍**。所以「迁移全部体验」不是一次交付能完成的事；
本文档只承诺**核心链路**（日程 + AI + 专注），其余作为后续批次。

## 2. 数据映射

### 2.1 `todos` → v3 `agenda`

v2：

```sql
CREATE TABLE todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, notes TEXT, date TEXT, start_min INTEGER, duration_min INTEGER,
  category TEXT NOT NULL DEFAULT 'general', priority INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo', completed_at TEXT, created_at TEXT NOT NULL
);
```

映射：

| v2 字段 | v3 字段 | 规则 |
|---|---|---|
| `id` | `source_entity_id` | `"v2:todo:<id>"`（去重键，重复导入不会产生两条） |
| `title` | `title` | 原样；空标题补 `"未命名"` |
| `date` + `start_min` | `start_at_utc` | 本地日期 + 当天分钟 → UTC 毫秒；`date` 为空时用 `created_at` 的日期；`start_min` 为空时视为全天 |
| `duration_min` | `end_at_utc` | `start + duration`；为空时默认 60 分钟 |
| `priority` 0..3 | `Priority` | 0→Low、1→Normal、2→High、3→Urgent；越界夹到 Urgent |
| `status='todo'` | `Confirmed` | 正常条目 |
| `status='doing'` | `Confirmed` | **语义损失**：v3 没有「进行中」（见 §2.4-4） |
| `status='done'` | `Cancelled` | **语义损失**（见 §2.4-2） |
| `category` | `action_route` | 存成 `"v2://category/<category>"`，不丢信息 |
| `notes` | — | **丢弃**（v3 的 `AgendaItem` 没有正文；见 §2.4） |
| `source_plugin` | 固定 `rein.v2` | 便于事后一次性筛出「从 v2 迁来的条目」 |

### 2.2 `ai_chats` + `ai_chat_messages` → v3 `conversations` + `messages`

v2：

```sql
CREATE TABLE ai_chats (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'AI 对话',
                       created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY, chat_id TEXT REFERENCES ai_chats(id),
                               seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL,
                               text TEXT, image_base64 TEXT, mime TEXT, payload TEXT,
                               created_at TEXT NOT NULL, UNIQUE(chat_id, seq));
```

映射：

| v2 | v3 |
|---|---|
| `ai_chats.id` | `conversation_id`（用确定性 UUIDv7：由 `v2:chat:<id>` 派生，重复导入落到同一会话） |
| `ai_chats.title` | 会话标题 |
| `ai_chat_messages`（按 `seq` 升序） | `message.created` 事件，`role` 原样，`text` 原样 |
| `image_base64` / `mime` / `payload` | **丢弃**（见 §2.4） |

**顺序**：先建会话，再按 `seq` 逐条写消息——v3 的消息流是事件流，
顺序错了会话看起来会像乱序。

### 2.3 `pomodoro_sessions` → v3 的专注记录

v2：

```sql
CREATE TABLE pomodoro_sessions (id INTEGER PRIMARY KEY, todo_id INTEGER REFERENCES todos(id),
                                started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
                                focus_min REAL NOT NULL, break_min REAL NOT NULL,
                                completed INTEGER NOT NULL DEFAULT 1);
```

v3 的 `timer` 只有**当前状态**（`TimerDoc`），没有历史。所以：

- **不做**成 `timer` 事件（会把当前番茄钟的历史压平）；
- **改**成 `agenda` 条目：`title = "专注 <N> 分钟"`，`source_entity_id = "v2:focus:<id>"`，
  `status = Confirmed`（`completed = 0` 时用 `Cancelled`）。

这样在日程页能看见过去的专注块，且不污染番茄钟的实时状态。

### 2.4 语义损失清单（五条，2026-12-11 复核）

> **标题原来写「三处」但列了五条**——文档自己的错误，已改。

| # | 损失 | 现状 |
|---|---|---|
| 1 | `todos.notes` 丢弃 | **仍成立**。v3 的 `AgendaItem` 没有正文字段；塞进 `title` 会让它在时间轴上被截断得不可读。计数：`dropped_notes` |
| 2 | `status='done'` → `Cancelled` | **已解决（2026-12-11）**。`AgendaStatus::Completed` 已加入，「完成」与「取消」分开。计数改名 `done_as_completed` |
| 3 | `status='doing'` → `Confirmed` | **已解决（2026-12-11）**。`AgendaStatus::InProgress` 已加入。计数 `doing_as_in_progress` |
| 4 | 消息的 `image_base64` / `payload` 丢弃 | **部分解决（2026-12-11）**。图片用 `--attachments-dir` 解码成文件；`payload` 仍丢弃。计数：`dropped_attachments`（语义已改为「丢了结构化载荷的消息」） |
| 5 | `pomodoro_sessions.todo_id` 关联丢失 | **仍成立**。`AgendaItem` 没有「专注属于哪个任务」的关系模型 |

#### 第 2、3 条为什么必须修

它们不只是「少了个状态」，而是**让用户看到错的信息**：

- `done` → `Cancelled`：做完的事显示为「已取消」。语义相反。
- `doing` → `Confirmed`：正在做的事与还没开始的事**完全无法区分**。这一条更难发现——
  `done` 至少还看得出「不对劲」，而 `doing` 抹平后界面上没有任何异常，
  只有用户自己知道「我明明标了进行中」。
  原文把它称作「这一批里最容易被忽视的损失」，这是准确的。

#### 第 5 条的反向标注问题

`doing` 这一条在修复时需要一次**反向标注**：已经用旧版本迁过的库里，
`doing` 的条目都成了 `Confirmed`，**从数据上无法找回哪些原本是 `doing`**。

这对 `done` 同样成立（旧库里 `done` 成了 `Cancelled`）。

**所以：如果某个 v3 库在 2026-12-11 之前跑过迁移，需要重新迁移才能拿到正确的状态。**
在全新库上重跑即可；已有条目会被判重跳过，状态不会自动修正。
这条必须写进迁移工具的运维说明，不能留给用户自己发现。

#### 第 4 条：为什么图片是「导出成文件」而不是「写进 v3 的库」

v2 的 `ai_chat_messages.image_base64` 是**内嵌在消息行里的 base64**。要在 v3 里内联显示，需要：

1. **附件表**——base64 解码后落盘，还要有内容寻址或引用计数；
2. **引用与级联**——消息删了图片要回收；多条消息引用同一张图时不能重复删；
3. **传输**——`GET` 消息时怎么取图（内联 base64 会撑爆 JSON，独立端点又要鉴权）；
4. **渲染**——NSH 目前没有 `Image` 组件。

那是**另起一套基础设施**，不是「加一个字段」。

现在的做法：`--attachments-dir <dir>` 把图片解码成 `<dir>/<message_id>.<ext>`。

- 内容不丢（用户能打开文件夹看到原图）；
- 不动 v3 的表、投影、API；
- 迁移工具仍然是可卸载的叶子。

**代价**：图片不在消息里显示，用户要自己去那个目录找。这是明确的、写在 `--help` 里的限制，不是隐瞒。

**如果将来 v3 有了附件模型**，这批文件可以直接作为导入源——它们已经是解密后的标准格式，文件名带消息 ID。

#### 仍然真实的损失

第 1、4、5 条是真损失，不会因为修了状态而消失：

- `todos.notes`、消息图片、专注与任务的关联**在 v3 里没有承载它们的地方**；
- 要让它们不丢，得先扩领域模型（正文 / 附件 / 关联），那是独立批次的工作。

**不能在文档里把它们标成「已解决」来让数字好看。**

## 3. 通用办法：v2 的 composables → v3 的 TS 模块

v2 有 18 个 composable，其中 5 个是**跨页面复用**的真正通用办法：

| v2 composable | 作用 | v3 落地 |
|---|---|---|
| `useTwoStepConfirm` | 危险操作两步确认（第一次点变文案） | 已有等价实现（设置页的删除账号），**提取成 `lib/twoStepConfirm.ts`** 供日程删除复用 |
| `useContentSwap` | 内容切换的过渡动效 | v3 的 NSH 没有过渡帧 API，**降级为**「切换时重置滚动位置」 |
| `useMediaQuery` | 视口断点 | v3 已有 `isNarrow`，**补一个 `lib/breakpoints.ts`** 统一阈值 |
| `useScrolled` | 顶栏在滚动后的阴影 | v3 未实现，**列入待办**（需要 NSH 的滚动事件） |
| `useGrowOnOpen` | 卡片展开时的尺寸动画 | v3 不做动画，**只保留展开/收起状态** |

**不迁的**：`useDragDock`（拖拽停靠）、`useFloatingWindow`（浮动窗口）——
v3 的窗口模型是单个 NSH 窗口，浮动层需要平台 API。

## 4. UI 设计：v3 是唯一可信

**规则（用户明确指示）**：v2 的 UI 设计与 v3 不符，**不采纳**。
v3 的设计系统是唯一可信来源：`apps/nsh-shell/src/theme.ts` 的 `Palette` 与 `METRICS`，
规格见 `docs/design/shell-ui-spec.md`。

具体到迁移：

| v2 的做法 | v3 的处理 |
|---|---|
| `src/styles/tokens.css`（404 个 CSS 变量，HarmonyOS 命名） | **不引入**。v3 没有 CSS 文件，样式只能通过 `class` / `style` 表达，颜色走 `Palette`，尺寸走 `METRICS` |
| 页面级自定义布局（`useBentoLayout`、`useFloatDock`、`useLiquidGlass`） | **不采纳**。v3 的窗口是单个 NSH 窗口 + 侧栏/列表/详情的三段式 |
| 过渡动效（`useContentSwap`、`useGrowOnOpen`、`usePressGlow`） | **不采纳视觉层**。只保留「状态切换」这一语义，不追求帧动画 |
| 视觉密度与节奏 | 以 `METRICS` 为准（`rowH=32`、`headH=52`、`radiusRow=8`…） |

**能迁移的只有**：信息结构（有哪些字段、以什么顺序呈现）、交互的**语义**
（两步确认、危险操作的确认时机）、以及数据本身。

一句话：**迁行为，不迁外观。**

半迁移是最糟的结果——把 v2 的间距套在 v3 的 token 上，会得到一套既不像 v2 也不像 v3 的界面。
所以遇到「v2 这样做更好看」的判断时，一律以 v3 的规格为准；如果确实认为 v3 的规格有缺陷，
那是**修改 `shell-ui-spec.md`** 的事，不是把 v2 的东西搬进来。

## 5. 架构稳定性（任务 1）

v3 当前的痛点（代码事实）：

```
apps/nsh-shell/src/demo.tsx   1578 行，40+ 导出：
  类型、种子数据、时间工具、四个页面的 props builder、列表与检查器投影 全在一个文件
```

**拆分**（进行中）：`src/demo/{types,fixtures,state,time,agenda,ai,timer,settings,shell,theme}.ts`，
`index.ts` 重导出，外部 `import * as demo` 零改动。

**为什么这算「稳定性」而不是「整理」**：

1. 现在改日程页要打开一个 1578 行的文件，其中 3/4 与日程无关；
2. `DEMO_ITEMS` 曾被 4 个消费点引用，改一处漏三处（历史事故：`projected` / `sections` /
   `selectedAgendaItem` / `inspector` 各错过一次）；
3. 拆开后「同一份数据被几个地方消费」在文件边界上可见。

## 6. 分批次

| 批次 | 内容 | 状态 |
|---|---|---|
| B1 | `demo.tsx` 拆分 | 进行中 |
| B2 | 迁移工具 `tools/v2-migrate`（`todos` + `ai_*`）+ 报告 | 待开始 |
| B3 | 通用办法提取（`twoStepConfirm` / `breakpoints`） | 待开始 |
| B4 | 专注记录迁移（`pomodoro_sessions` → agenda） | 待开始 |
| B5 | 营养 / 运动域的评估（是否引入新域，需产品决策） | 未开始 |

## 7. 验证策略

迁移工具的测试**不依赖真实的 v2 数据库**（338 MB，不可能进 CI）：

1. 用 `rusqlite` 建一个**最小 v2 schema**的 fixture 库，插入已知行；
2. 跑迁移，断言产出的事件数与字段值；
3. **幂等性**：同一库跑两次，第二次不产生任何新事件（靠 `source_entity_id` 去重）；
4. **边界**：空库、只有一条、`date` 为空、`start_min` 为空、`priority` 越界、`duration` 为 0；
5. **语义损失计数**：`notes` 丢弃与 `done → Cancelled` 必须在报告里出现且数字正确。

## 8. 可卸载性（架构硬约束）

**要求（用户明确指示）**：这套旧数据迁移方式后期必须能从 v3 代码中卸载。

所以迁移代码必须是**叶子**：

```
          ┌─────────────┐
          │ v2-import   │  ← 只被别人"调用"，不依赖任何 v3 运行时
          └──────┬──────┘
                 │ 依赖（单向）
                 ▼
   rein-domain / rusqlite
```

**没有任何 crate 依赖 `v2-import`。** 它不是服务端的一部分，不是插件系统的一部分，
也不在 `apps/server` 的依赖图里。

### 三条具体的约束

1. **核心不认识 v2**：`crates/**`、`apps/server/**` 里不得出现 `v2:`、`rein.v2` 之类的
   字面量或常量。已核对：当前为零。

2. **`source_plugin = "rein.v2"` 是数据，不是代码依赖**。
   它是写在事件 payload 里的**标记**，用来事后筛出「哪些条目是从旧版迁来的」。
   卸载迁移工具**不会**影响这些记录的可读性——它们就是普通的日程条目，
   只是来源字段写着 `rein.v2`。如果将来想彻底清掉这个标记，那是一次数据清理，
   与代码卸载无关。

3. **优先级 / 分类是通用能力，不是迁移专用**。
   `src/lib/agendaPriority.ts` 之所以放在壳的 `lib/` 里而不是 `v2-import` 里，
   是因为即使没有任何旧数据，日程也该有优先级与分类。
   把它们写进迁移工具，卸载迁移时就会连带砍掉功能——那是错误的分层。

### 卸载步骤（三步，全部可逆）

1. 删 `crates/v2-import/` 整个目录；
2. 根 `Cargo.toml` 的 `members` 删一行 `"crates/v2-import",`；
3. `scripts/check-layering.mjs` 删一条 `rein-v2-import` 的条目。

然后跑 `cargo test --workspace` 与 `node scripts/check-layering.mjs`——
**预期全部通过，不需要改任何其它文件**。如果某处编译失败，说明依赖方向被写坏了，
必须当场修掉而不是把那个依赖也删掉。

### 为什么要现在就写这条

迁移代码有一个常见的腐烂方式：为了图方便，让 `server-store` 提供一个
「只给迁移用」的方法，或让 `rein-domain` 认识 `"rein.v2"` 这个字符串。
一旦发生，迁移工具就长进了主干，卸载时会牵动核心。

**宁可迁移工具里多写几十行转换代码，也不让核心多一个为迁移服务的分支。**

### 接入方式：写库，但不改库

迁移工具要往 v3 里写数据，路径有两种，我选了一个：

| 方式 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| 走 HTTP `POST /v1/agenda`、`POST /v1/conversations` | 零侵入，复用全部校验 | 几千条会打满限流、慢、且需要跑着服务端 | ✗ |
| 直接调 `ServerStore` 写事件 | 快、可离线、事务内可控 | 需要依赖 `server-store` | ✓ |

**选第二种**，但加三条约束让它仍然是叶子：

1. `v2-import` **依赖** `server-store`，但**没有任何东西依赖 `v2-import`**——
   依赖方向是单向的、终止于它，所以删它不影响任何东西；
2. 不允许因为「迁移需要」去改 `server-store` 的公开 API。当前用到的
   `append_event` / `create_conversation` 都是服务端本来就在用的方法；
   如果发现缺方法，先问「正常业务是不是也需要它」，是才加，不是就在迁移工具里绕；
3. 迁移工具**自己负责**把 v2 的行转成 v3 的事件——不把转换逻辑塞进 `rein-domain`
   的类型或构造函数里。`AgendaItem` 不知道 v2 存在。

这样卸载时，`v2-import` 连同它依赖 `server-store` 的那部分一起消失，
`server-store` 毫发无损。

## 9. 体验升级的落地记录（实测）

### 补上的四处「数据在库里但用户看不见」

| 缺口 | 修法 | 证据 |
|---|---|---|
| `AgendaItemDto` 没有 `priority` 字段（服务端从第一版就在返回） | 声明字段 + `normalizePriority` 只认四档 | 服务端返回 `priority=high` |
| `DemoItem` / `AgendaBaseItem` 没有 `priority` / `category` | 两处类型都加，`projectDayItems` 用 `...item` 展开自动透传 | 时间轴标签出现「优先 高」 |
| 左栏列表不显示优先级 | `badges` 加「高」/「紧急」（**全天组与时间组都要加**） | `[25] "…· rein.v2 高"` |
| 详情不显示分类 | `categoryLabel()` 把 `v2://category/work` 拆回 `work` | `[85] "分类"` / `[86] "work"` |
| 搜索只匹配标题与来源 | `hit()` 也匹配 `category` | 输入 `study` → `3 项` 变 `1 项` |

### 一个我自己的错误

第一版只给**全天组**加了 badges，时间组没加。全天条目恰恰是最少的，所以绝大多数条目依然看不到优先级。我是靠「左栏没出现『高』」发现的，排查时先怀疑数据没传（加临时日志确认 `priority=high/urgent/normal` 都在），才回头看到同一个文件里两个结构相同的 `.map` 只改了一个。

**这与之前 `projected` / `sections` / `selectedAgendaItem` / `inspector` 四次漏改是同一类事故**：一处数据被多处消费，改一处漏三处。

### 排序的分工

- **左栏列表**：组内按优先级降序、同优先级按时间（`compareAgendaItems`）；
- **时间轴**：保持按时间——条形位置由 `start` 决定，排序无关。

两处消费同一个数组但需要不同顺序，所以只在左栏排序。这个分工写进了 `agendaSections` 的注释。

### 仍然没有的

| 项 | 原因 |
|---|---|
| 按分类筛选（下拉/标签栏） | 现在只能靠搜索命中分类；真正的筛选 UI 需要左栏顶部加控件 |
| 完成/取消操作 | `status` 只能看，不能改；v2 的 `doing` 态已在迁移时抹平 |
| 专注块与任务的关联 | v2 的 `pomodoro_sessions.todo_id` 在迁移时丢失（`AgendaItem` 无关联模型） |
| `demo.tsx` 拆分 | 1578 行未拆；上一轮的代理没落盘就消失了 |

## 10. 营养 / 运动 / 课程：三套「旧系统」怎么进 v3

用户明确要求推进这三个系统的同步。v3 没有这三个域，但 v3 的架构本来就是
「插件投影到日程」——所以它们不是三个新子系统，而是**三种新的来源插件**。

### 10.1 营养：`meal_logs` + `foods`

```
source_plugin  = "rein.nutrition"
source_entity_id = "v2:meal:<id>"
title          = "早餐 · 燕麦粥 80g"
start_at_utc   = date 的本地零点 + 餐次默认时间（早 07:30 / 午 12:00 / 晚 18:30 / 加餐 15:00）
duration       = 30 分钟
action_route   = "v2://meal/<meal_type>"
```

**为什么用「默认时间」而不是让用户填**：v2 的 `meal_logs` 只有 `date` 没有时刻。
编一个时刻是有代价的——时间轴上会有一条「12:00 午餐」，而用户可能 13:20 才吃。
但三个替代方案更差：

- 做成全天条目 → 全天区被三餐塞满，真正的全天事项被淹没；
- 完全不进时间轴 → 用户看不到饮食与日程的关系，而这正是同步的意义；
- 让每个用户手动补时刻 → 几百条记录要补几百次。

选默认时间并在 `action_route` 里保留 `meal_type`，用户能看出这是「按餐次归位」而不是精确时刻。
**这个取舍要写进报告，不能让用户以为那是真实记录时间。**

### 10.2 运动：`workout_sessions`

```
source_plugin  = "rein.fitness"
source_entity_id = "v2:workout:<id>"
title          = "胸推训练 42 分钟"
start_at_utc   = started_at
end_at_utc     = start + elapsed_sec
status         = finished → Confirmed，aborted → Cancelled
```

**`active` 的会话跳过**：一条「进行中」的训练迁过来会变成一条**未来的**日程条目
（`end = start + elapsed`，而 `elapsed` 还在增长）。这不是历史数据，是活着的状态，
迁移工具不该去猜它什么时候结束。

> **2026-12-11 修正**：这一节的结论被 `docs/trainnote-analysis.md` §4 推翻了一半。
>
> 把运动压成一条扁平的日程条目会**丢掉组数 × 重量 × 次数**——而那正是训练记录的全部价值
> （「训练容量 = 组数 × 重量 × 次数」）。`AgendaItem` 装不下这个结构。
>
> 正确的做法是给运动单独一条 `workout:<account>` 流（`workout.logged` 事件携带结构化载荷），
> 日程上只留一条「训练了 45 分钟」的投影用于显示。这样既能看到「那天练了」，
> 又不丢每一组的数据。
>
> **在 `workout:` 流落地之前，本节的「压成 agenda 条目」仍是临时方案**——
> 它至少让用户能看到过去的训练记录，比完全没有好。但它**不是终点**，
> 后续 P4 会把它迁到独立流。已实现的 `v2-import` 运动部分保持现状，不改。

#### 10.3 已实现（2026-12-11）

上面这段设计已经落地，实现是 `crates/v2-import/src/campus.rs`。与设计稿的差异：

| 设计稿 | 实际实现 | 原因 |
|---|---|---|
| `source_plugin: "rein.timetable"` | **`v2.campus`** | 课表是别的来源投影的（手工录入等），校园课程表来自教务系统。混用会让插件页把两个来源合并，用户看不出哪些课是同步来的 |
| `source_entity_id: "v2:course_session:<id>:<week>"` | `v2:campus:<session_id>:<week>` | 与 `v2:todo:` / `v2:meal:` 的前缀风格统一 |
| `title: "{course_name} {room}"` | `"{course_name} · {room}"` | 空格分隔在中文字符串里读起来像两个词；`·` 与健身条目的 `胸推日 · 4 个动作…` 一致 |
| 只用 `start_unit/end_unit` | 用 `start_time/end_time` | 真实库里两个都有，`start_time` 是直接的 `HH:MM`，不必再查 `campus_period_slots` |
| 不处理多学期 | **只迁最新学期**，跳过的数量写进报告 | 全展开会让同一天的课重复（老学期的课早结束了）。这是取舍，不是遗漏 |

实测（真实库，91.7 MB）：31 条上课安排展开出 **180 条**日程条目，学期 2026-09-14 起 19 周。

### 10.3 课程：`campus_sessions`（最复杂的一个）

v2 的课程模型是三张表：

```
campus_semesters  (start_date, end_date, week_start_on_sunday, total_weeks)
campus_courses    (course_name, teachers, color)
campus_sessions   (weekday, start_unit, end_unit, start_time, end_time, weeks, room, building)
```

`weeks` 是「第几周上课」，形如 `1-16` 或 `1-8,10-16`。

**v3 的 `RecurrenceRule` 只有三个字段**：`interval_weeks`、`weekdays`、`until`。
它**无法表达「跳过第 9 周」**——而 `1-8,10-16` 恰恰是最常见的形式（期中周不上课）。

所以课程**展开成单次条目**：

```
for week in expand(weeks):
    date = semester.start_date + (week - 1) * 7 天 + (weekday - start_weekday) 天
    AgendaItem {
        source_plugin: "rein.timetable",
        source_entity_id: format!("v2:course_session:{session_id}:{week}"),
        title: format!("{course_name} {room}"),
        start_at_utc: date + start_time,
        end_at_utc:   date + end_time,
        action_route: "v2://course/{course_id}",
    }
```

**代价与理由**：

| 方案 | 问题 |
|---|---|
| 用 `RecurrenceRule` | 表达不了跳周；强行用会**多排**期中与假期的课 |
| 展开成单次 | 一门课 16 周 = 16 条，10 门课 160 条；改上课时间要改 16 条 |

**选展开**。理由是「多排了不存在的课」比「条目多」严重得多——
前者用户会按错误的课表去上课。而且 v3 的日程本来就允许一条一条编辑。

**周次解析**必须严格：`1-16`、`1-8,10-16`、`3`、`1-3,5,7-9` 都要支持；
无法解析的 `weeks` 字符串**跳过该 session 并计数**，不猜。

### 10.4 三个来源的标识

`src/theme.ts` 的 `SOURCE_LABEL` 需要补：

```ts
"rein.nutrition": "营养",   // 已有
"rein.fitness":   "健身",   // 已有
"rein.timetable": "课表",   // 已有
"rein.focus":     "专注",   // 番茄钟新增
"rein.manual":    "手动",   // 手动创建（已加）
```

日程页的来源色 `sourceColor` 也要给 `rein.focus` 一个 case，否则它会退到强调色，
与「手动」同色——用户会分不清哪些是自己专注出来的。

### 10.5 缺表降级

真实的 v2 库可能是从很老的版本升级来的，`meal_logs` / `campus_courses` 这样的新表
**可能根本不存在**。现有代码把缺表当致命的 `Schema` 错误——这对三张核心表（`todos` 等）
是对的（没有 `todos` 就说明选错了库），但对这三个新域是**错的**：

> 缺表 = 这个库没启用过该功能，跳过该域并注明，而不是拒绝整个迁移。

这条区分必须实现，否则一个 2024 年的老库会因为没吃过饭而迁不动日程。

## 11. 营养与运动的实现记录（已落地）

### 11.1 营养：`meal_logs` + `foods` → agenda

```
source_plugin  rein.nutrition
source_entity_id  v2:meal:<id>
title          "早餐 · 米饭 150g"
start_at_utc   date 本地零点 + {breakfast 07:30, lunch 12:00, dinner 18:30, snack 15:00, 未知 12:00}
end_at_utc     start + 30 分钟
action_route   "v2://meal/<meal_type>"
```

**默认时刻是推断，不是事实。** v2 的 `meal_logs` 只有 `date`，没有起止时刻。
报告里必须让用户知道这一点，否则「12:00 午餐」会被当成真实记录时间。

四处细节（都写进了代码注释）：

1. `grams` 为 NULL 或非有限时**省略克重**（`早餐 · 米饭`），不写 `0g`——`0g` 会被读成「没吃」；
2. `meal_logs.date` 为空或坏 → 退回 `created_at` 的本地日期（与 `todos` 同一规则），不整条丢弃；
3. `LEFT JOIN foods`：`food_id` 悬空时不丢行，标题用「未命名食物」；
4. 空 `meal_type` → 标签「餐次」；只读需要的列，维生素/矿物质/`quantity_mode` 一律不碰。

### 11.2 运动：`workout_sessions` → agenda

```
source_plugin  rein.fitness
source_entity_id  v2:workout:<id>
title          "<plan_name> <分钟> 分钟"
status         finished → Confirmed，aborted → Cancelled，active → 跳过
action_route   "v2://workout/<plan_id>"
```

**`active` 必须跳过**：它是「当前状态快照」，迁过来会变成一条「几小时前开始、仍在进行」的假日程。
`skipped_rows` 会计入，用户能看到「有 1 条没迁」。

`elapsed_sec <= 0` 时区间用 30 分钟，**标题也写 30 分钟**而不是 1 分钟——
块长 30 分钟却写 1 分钟会让人以为数据错了。正数区间（20 秒 → 1 分钟）仍按「不足 1 分钟算 1 分钟」。

### 11.3 缺表降级：可选域

```
schema::verify            四张核心表缺失 → 致命 Schema 错误（说明选错了库）
schema::verify_optional   营养/运动两域缺失 → Availability::Unavailable(reason)，永不返回 Err
```

`plan_import` 里不可用就跳过该域，把原因写进报告：

```
营养 nutrition：跳过——该库没有营养数据（缺少表 `meal_logs`）。
老版本的 Rein v2 还没有这个功能，缺表是正常的：已跳过营养域，不算错误。
```

**为什么必须有这一条**：营养与运动是 v2 后期的功能，2024 年的老库根本没有这两组表。
不降级的话，一次正常的迁移会被误报成「选错了库」。

### 11.4 §2.4 语义损失清单的补充

原来的三条之外，营养/运动又带来四条：

| 损失 | 计数字段 |
|---|---|
| `meal_logs.note` 丢弃 | `dropped_meal_notes`（与 `todos.notes` 分开计） |
| `foods` 的营养事实（kcal/蛋白/维生素）**不迁** | — |
| `workout_sessions` 的 `ex_index`/`set_index`/`state_json`/计划定义**不迁** | — |
| `meal_logs.quantity_mode`/`units`/`unit_name`/`source` 丢弃 | — |

第二条最要紧：v3 没有营养库，所以**热量与宏量营养素在 v3 无法复算**。
餐次标题只保留「食物名 + 克重」。这一点必须说清，不能让用户以为迁完之后还能出营养报表。

### 11.5 实际产出（`minimal_v2_db` 的真实输出）

```
日程条目 agenda_items：8（其中专注块 focus_blocks：1 / 餐次 meal_items：3 / 运动 workout_items：2）
...
ent_…  早餐 · 米饭 150g        [timed]  source=v2:meal:1     route=v2://meal/breakfast
ent_…  上肢训练 A 45 分钟       [timed]  source=v2:workout:1  route=v2://workout/plan-upper-a
ent_…  晚餐 · 米饭 180g        [timed]  source=v2:meal:3     route=v2://meal/dinner
ent_…  拉伸放松 7 分钟          [timed]  source=v2:workout:2  route=v2://workout/plan-stretch
跳过的行 skipped_rows：1     ← 那条「进行中」的训练
```

端到端写库验证：`agenda_projection` 里读到 `rein.nutrition v2:meal:1 → 午餐 · 米饭 200g`、
`rein.fitness v2:workout:1 → 上肢训练 45 分钟`；**第二次运行「写入 0 / 跳过（已存在）3」**——
判重与幂等在两个新来源前缀上成立。

## 12. 健身迁移的最终形态（§10.2 / §11.2 作废重写）

### 12.1 我写错了一处，被代码纠正

我在规格里写「`workout_sets.workout_id` 指向 `workout_sessions.id`」。**这是错的。**

v2 的 `db.rs:471`：

```sql
workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE
```

它指向 **`workouts`**，而 `workouts` 与 `workout_sessions` 的自增 id **互不相关**。
按我原来的规格去取组，会把**别的训练**的容量算进当前这条——静默串号，而且结果看起来完全合理。

代理从 v2 源码核实后才实现，并写了专门的测试
（`volume_belongs_to_the_linked_workout_row_not_to_the_session_id`）证明不会串号。

**教训**：跨系统迁移时，「表名暗示的外键关系」必须去源码里确认，不能按命名推断。
`workout_sets.workout_id` 这个名字会让人以为是「会话 id」，但它指父行的 id。

### 12.2 两套健身表与合并规则

v2 的健身数据是**两层历史**叠出来的：

```
第一版     workouts        (name, type, date, start_min, duration_min, kcal, ...)
           ↓ 0007 迁移加列
           workouts.session_id  ← 精确指回会话（手动补录的行为 NULL）

第二版     workout_sessions  (plan_id, plan_name, status, started_at, elapsed_sec, ...)
           workout_sets      (workout_id → workouts.id, exercise_key, set_no, weight_kg, reps, warmup)
```

`session_finish` 在**同一事务**里写三层：`workouts` 汇总行 → `workout_sets` 逐组 → `workout_sessions` 状态。

**关联规则（精确优先、推断兜底）**：

1. `workouts.session_id` 命中存在的会话 → 直接关联；
2. 否则按「**本地日期相同 + 名称相同**（trim、忽略大小写）」推断；同日同名多条会话取 id 最小（确定性）；
3. `session_id` 悬空（会话被删）→ 退回推断。

**只有关联到的会话真的产出了条目，简单版才算重复**。
`active` 或时间不可解析的会话没有详细版可保留，这时简单版**必须留下**——
否则一次「进行中」的训练会连带吞掉它自己在旧表里的记录。

### 12.3 最终映射

| 数据 | source_entity_id | title | action_route |
|---|---|---|---|
| `workouts` | `v2:workout:<id>` | `<name>` | `v2://workout/<type>` |
| `workout_sessions`（有容量） | `v2:workout_session:<id>` | `<plan_name> · 4 个动作 16 组 6720kg` | `v2://workout_plan/<plan_id>` |
| `workout_sessions`（无重量） | 同上 | `<plan_name>` | 同上 |
| `workout_plans` | — | **不迁**，只计数 | — |

**title 一律不带时长**：左栏每行渲染 `时间 + title + 时长 + 来源`，
实测出现过 `胸推日 45 分钟 45 分钟` 这种读起来像 bug 的字符串。

两条路由**不能撞**：简单版的 `type` 占 `v2://workout/`，会话用 `v2://workout_plan/`。

### 12.4 容量计算

```
volume_kg = Σ(weight_kg × reps)
条件：kind='strength' AND warmup=0 AND reps>0
动作数：按 exercise_key（空则 exercise_name）去重
```

- 热身组不计入（热身不是训练容量）；
- 自重（`weight_kg = 0`）**不打印 `0kg`** —— 那会被读成「练了 0 公斤」；
- 有氧（只有 `sec`）→ 只写 `plan_name`。

### 12.5 实际输出

```
日程条目 agenda_items：9（专注块 1 / 餐次 3 / 运动 3）
丢弃的训练备注   dropped_workout_notes：1
合并的重复训练   workout_duplicates_merged：2
跳过的计划模板   workout_plans_skipped：2
折叠成标题摘要的组数 workout_sets_summarized：17
跳过的行         skipped_rows：1        ← 那条 status='active' 的「腿部训练」

上肢训练 A · 4 个动作 16 组 6720kg   source=v2:workout_session:1
拉伸放松                            source=v2:workout_session:2
晚饭后散步                          source=v2:workout:3   ← 只有旧表记录的那次
```

左栏渲染：`09:00 上肢训练 A · 4 个动作 16 组 6720kg 45 分钟 · 健身`。

### 12.6 §11.4 损失表补三行

| 损失 | 计数字段 |
|---|---|
| `workouts.note` 丢弃 | `dropped_workout_notes`（与 `dropped_notes` / `dropped_meal_notes` 分开） |
| `workouts.kcal` / `intensity` / `effort` / `hr_json` **不迁** | 无（v3 没有热量与心率模型） |
| `workout_sets` 明细只剩标题摘要 | `workout_sets_summarized`（P4 迁到 `workout:` 流后恢复） |

第三条要特别说明：**「4 个动作 16 组 6720kg」是摘要，不是明细**。
用户点开详情看不到每一组做了什么——那是 `workout:` 流落地后的事。
只报总量而不说清这一点，用户会以为每一组都迁过来了。

### 12.7 一个运维注意

如果某个 v3 库之前用**旧实现**跑过迁移（会话条目用 `v2:workout:<session_id>` 且标题带分钟数），
现在重跑会**新增**一条 `v2:workout_session:<id>` 的条目，而旧条目不会被覆盖——它会留在库里，
标题是过期的。

**重跑前先清掉该库里所有 `source_plugin = 'rein.fitness'` 的 agenda 条目**，
或者在全新的 v3 库上重跑。这条写进迁移工具的运维说明，不要留给用户自己发现。
