# 从 v2 迁到 v3：操作手册

这份文档只写**怎么做**和**会得到什么**。设计与取舍见 [`v2-migration-analysis.md`](./v2-migration-analysis.md)。

> 状态：2026-12-11。迁移工具是 `crates/v2-import`，可以整体删除而不影响 v3 的任何其它 crate
> （`node scripts/check-layering.mjs` 会验证这一点：没有任何 crate 依赖它）。

## 1. 先确认你的 v2 库在哪

v2 是 Tauri 应用，数据库是 SQLite。常见位置：

| 平台 | 路径 |
|---|---|
| Windows | `%APPDATA%\com.rein.app\rein.db` |
| macOS | `~/Library/Application Support/com.rein.app/rein.db` |
| Linux | `~/.local/share/com.rein.app/rein.db` |

**先看一眼再动手**。如果文件大小是 0 或者打不开，先把 v2 应用启动一次让它初始化。

**别选错库**：`--v2` 指向 v3 的库会被拒绝（退出码 2），这是最常见的手滑。

## 2. 先试跑

```bash
cargo run -p rein-v2-import --bin v2-migrate -- \
  --v2 "/path/to/rein.db" \
  --v3 "/path/to/v3.db" \
  --account "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813" \
  --dry-run
```

`--dry-run` **读 v2、算计划，但不写任何东西**：不分配序号、不追加事件、不写索引。

输出里先看两件事：

1. **有没有 `unavailable`**——那表示 v2 里缺某几个表（老版本没有 `meal_logs` 或 `workout_sessions`）。这不是错误，那部分就没有数据可迁。
2. **条数对不对**——用 v2 应用里的数字对一下。

`--account` 从哪来？v3 服务端的 `GET /v1/devices` 或设置页里的「账号」那一行。

## 3. 正式跑

```bash
cargo run -p rein-v2-import --bin v2-migrate -- \
  --v2 "/path/to/rein.db" \
  --v3 "/path/to/v3.db" \
  --account "acc_..." \
  --offset-minutes 480      # 可选，见下
  --attachments-dir "./v2-attachments"   # 可选，导出聊天图片
```

**建议先备份 v3 的库**。迁移只往 v3 追加事件（不删不改已有数据），但备份总是更省心。

### `--offset-minutes` 是什么

v2 存的是**本地时间**（`2026-03-01` + `540` 分钟）。v3 存 UTC 毫秒。

工具默认按 `Asia/Shanghai`（UTC+8，即 `480` 分钟）解释。**如果你不在这个时区**，按自己的偏移填：

| 时区 | 值 |
|---|---|
| UTC+8（北京） | `480` |
| UTC+0（伦敦冬令时） | `0` |
| UTC-5（纽约冬令时） | `-300` |
| UTC+9（东京） | `540` |

**这个值填错，所有日程会整体平移几个小时**——它们看起来都还在，只是时间不对。所以第 2 步的 dry-run 一定要比对一两条具体的时间。

## 4. 输出怎么读

```
日程条目 trips        ： 12
营养 items           ： 48
健身 items           ： 7
工作区消息 messages  ： 213
重复运行不会产生重复数据：已存在的条目与消息会被跳过。
```

| 字段 | 含义 |
|---|---|
| `*_items` | 迁进日程的条目数（待办、餐、训练、专注块都算日程条目） |
| `messages` | 迁进 AI 对话的消息数 |
| `dropped_notes` | **迁出**的备注条数（语义是「带备注的条目数」，不是「丢了多少」） |
| `dropped_attachments` | **丢了结构化载荷**的消息数（图片不再计入） |
| `attachments_written` | 导出成文件的图片数 |
| `attachments_failed` | 解码失败的图片数（这些是真丢了） |
| `done_as_completed` | v2 `status='done'` → v3 `Completed` 的条数 |
| `doing_as_in_progress` | v2 `status='doing'` → v3 `InProgress` 的条数 |
| `campus_items` | 课程表展开出的条目数（一条安排 × 覆盖周数） |
| `campus_semesters_skipped` | 因为没有迁而跳过的学期数 |
| `workout_sets_summarized` | 被汇总成训练容量的组数 |
| `nutrition_unavailable` / `fitness_unavailable` | 那部分 v2 表不存在（老版本），没有数据可迁 |

**`dropped_notes` 这个名字是历史遗留**，它的语义变过一次（第 17 轮起备注不再丢弃）。字段名没改是为了不破坏已有的报告解析——但**读的时候别被名字骗了**。

## 5. 迁了什么

| v2 | v3 | 说明 |
|---|---|---|
| `todos` | 日程条目 | 标题、**备注**、分类、优先级、日期时间、**状态**（`todo`/`doing`/`done` 三态完整保留） |
| `meal_logs` + `foods` | 日程条目 | 「午餐 · 米饭 150g」，按餐次给默认时间 |
| `workout_sessions` + `workout_sets` | 日程条目 | 标题带**训练容量**（`Σ 重量 × 次数`，排除热身与自重），详情里有**配重参考** |
| `workouts`（旧简单层） | 日程条目 | 与上面的详细层按 `session_id` 去重合并 |
| `pomodoro_sessions` | 日程条目 | 专注块，`related_item_id` **指回它服务的待办** |
| `ai_chats` + `ai_chat_messages` | 对话 + 消息 | 正文完整；图片按需导出 |
| `campus_semesters` + `campus_courses` + `campus_sessions` | 日程条目 | 课程表：每条上课安排 × 它覆盖的**每一周**展开成一条。标题是课程名，教室写进 `location`（2026-12-13 起；此前拼在标题里），详情插槽写入「学期第 N 周」 |
| `workout_plans` | — | 只计数：v3 没有「计划」这个概念，训练本身已经迁了 |

### 课程表为什么要展开成几百条

v2 的 `campus_sessions.weeks` 是 `[7,8]`、`[3,4,…,18]` 这样的**任意周次子集**（跳过国庆、单双周等）。

v3 的重复规则是「从某天起每周重复」，**不能跳过指定周**。所以迁移时按周展开：

```
一条「高等数学 · 周三 10:25」覆盖 16 周  →  16 条独立日程
```

真实库 31 条安排展开出 **180 条**。比另外两种做法都更接近事实：

| 做法 | 问题 |
|---|---|
| 只迁第一周 | 剩下的 15 周全丢 |
| 迁成每周重复 | 放假日也会显示「有课」 |
| **按周展开** | 条目多，但每一条都对应「那天真的要去上课」 |

每条的 `source_entity_id` 带周次（`v2:campus:<id>:<week>`），所以重跑迁移不会互相覆盖。

## 6. 没迁什么

**必须说清楚，否则你会以为迁全了**：

| 没迁的 | 为什么 | 影响 |
|---|---|---|
| 消息的 `payload` | v3 没有工具调用的结构化载荷这个概念 | 少数 AI 回复里的「解析卡片」数据看不到了；正文还在 |
| 聊天图片的**内联显示** | v3 的消息模型只有文本，NSH 也没有图片组件 | 图片已导出到 `--attachments-dir`，但**不在消息里显示**，要自己去文件夹找 |
| `workout_plans` 的计划结构 | v3 没有对应模型 | 训练记录都在，只是「原计划几次几组」这个模板没有了 |
| **更早的学期** | 只迁最新的一个学期 | 老学期的课早就上完了；全展开会让同一天的课重复。报告里的 `campus_semesters_skipped` 是跳过的学期数 |
| v2 的设置项 | 两边的设置项对不上 | 需要在新版里重新勾一遍 |

**图片这条是最容易被忽略的**：迁完以后对话里是「一条空正文的消息」，因为 v2 里它就是纯图片消息。去 `attachments` 目录能看到原图。

## 7. 怎么验证迁对了

### 在服务端看

```bash
curl -H "x-rein-account: acc_..." http://127.0.0.1:8080/v1/agenda
```

检查：

- 条目数量对得上 dry-run；
- 随便挑一条，`start_at_utc` 换成本地时间后与 v2 里看到的一致；
- 迁自 v2 的条目 `source_plugin` 是 `rein.v2`；
- 有备注的条目 `note` 非空；
- 专注块的 `related_item_id` 指向一条真实的待办。

### 在客户端看

打开 Rein，日程页应该能直接看到迁来的条目。点开一条能看到：状态、优先级、**备注**、**关联**（专注块会显示它服务的待办）、分类、来源。

**试试改个标题**：改完备注和来源都应该还在（写接口是 PATCH 语义，没给的字段保留原值）。

## 8. 重跑是安全的

迁移是**幂等**的：

- 待办、餐、训练按 `v2:<类型>:<id>` 去重；
- 消息按 `(conversation, seq)` 去重；
- 图片文件名用消息 ID，重跑覆盖同名文件。

所以可以放心重跑——例如补一个 `--attachments-dir`。

**但有一条例外**：**状态不会自动修正**。如果你的 v3 库是在 2026-12-11 之前迁的，那时 `done` 被压成了 `Cancelled`、`doing` 被抹成了 `Confirmed`，**数据上无法区分原本是什么**。这种情况需要在全新库上重迁。

## 9. 怎么把这个工具从 v3 里拆掉

迁移工具是**一个独立的 crate**：

```bash
# 1. 删掉它
rm -rf crates/v2-import

# 2. 从根清单去掉成员
#    Cargo.toml 的 [workspace] members 里删掉 "crates/v2-import"

# 3. 验证没有残留依赖
node scripts/check-layering.mjs
cargo test --workspace
```

分层脚本会确认**没有任何 crate 依赖它**。迁移产生的数据是普通的 v3 事件与日程条目，删掉工具不影响已迁的数据。

## 10. 常见错误

| 退出码 | 含义 | 怎么办 |
|---|---|---|
| `1` | 参数错误**或**写库失败 | 看 stderr：参数问题会打印用法那一行；写库失败会给出具体原因（最常见是 v3 库被另一个进程占用） |
| `2` | `--v2` 不是 v2 的库 | 四张核心表（`todos`/`ai_chats`/`ai_chat_messages`/`pomodoro_sessions`）一张都没有 |

**`1` 同时表示两类问题**——这是当前的实现（实测：无参数和 `--offset-minutes abc` 都返回 `1`）。
看 stderr 的内容区分：有用法提示就是参数问题，否则是写入问题。

（早先的设计想用 `3` 表示参数错误，但代码里没有这么分。文档按实测写。）
| — | 日程整体偏了几小时 | `--offset-minutes` 填错了 |
| — | 营养/运动都是 0 | 老版本 v2 没有那几张表；报告里会有 `*_unavailable` |
| — | 对话里出现空正文消息 | v2 里那就是一条纯图片消息；图在 `attachments` 目录 |

## 11. 迁移之后

v3 里这些数据是**普通数据**，可以正常编辑、标记完成、删除。迁移工具不参与运行时的任何路径——它只在你要搬数据的时候跑一次。
