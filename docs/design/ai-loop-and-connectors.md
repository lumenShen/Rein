# AI 模型循环、用户画像与连接器（2026-12-15）

这份文档记录从 EffiBuddy 接入 Rein 的模型循环语义、每次对话的用户上下文，以及
「AI 连接器」的导入/开关。

## 1. 模型循环（从 EffiBuddy `run_loop` 移植）

实现在 `crates/agent-core/src/agent_loop.rs`，服务端由
`apps/server/src/routes_run.rs` 驱动，本机模式在
`apps/nsh-shell/src/host/local/ai.ts` 中保持同构规则：

1. **一步 = 一次模型调用**；工具结果回灌为 `role=tool` 消息，不再拼进 user prompt。
2. **一条响应可以有多个工具调用**（OpenAI 协议的 `tool_calls` 全部保留）；
   每个调用必须有结果才能问下一次。
3. **没有步数上限，也没有工具轮数上限**。循环只在模型给出最终回答、用户取消、
   上游失败或进程退出时结束。服务端不再有 Worker 64 步 / 工具 3 轮上限，
   本机模式也不再有 3 轮上限。
4. **长度续写没有次数上限**：模型以 `length` 结束时追加“从断点继续”的 user
   消息；绝不把半截回答当完成。
5. **steer 只在步边界注入**：模型调用或工具执行中途不打断；在当前模型响应与
   全部工具结果落账后追加为 user 消息。`POST /v1/runs/{id}/steer` 会先把
   user 消息写进会话流，避免“user 说了但历史里没有”。
6. 工具执行仍逐个走审批台；取消在模型调用前后与每个工具之前检查。

## 2. 每次聊天模型都能了解用户

- **用户画像**：`profile.json`（按账号）保存，AI 控制中心「记忆与画像」可编辑。
  每次 Run 的系统提示里完整注入，不截断。
- **全部长期记忆**：`state.memory_all(account)` 返回该账号全部 Active 记忆，
  按置信度/时间稳定排序后全部放进系统提示；不再走 top-5 检索。
- **完整会话历史**：从 `conv:<id>` 流读出全部 `message.created`，映射为
  user/assistant 消息交给 `AgentLoop::with_messages`。本机模式取消 `slice(-11)`，
  按会话文件顺序全量传入。
- **可选画像写入**：`profile.remember` 工具（连接器「用户画像」）把用户明确
  说出的长期事实追加为画像条目；它是写工具，默认需要确认，连接器关闭时
  工具不会出现在模型清单里且服务端会拒绝调用。

## 3. AI 连接器

连接器是一组工具的语义分组，不是第二套工具执行体系：

- 真实工具在 `ToolRegistry`；
- 服务端 `connector_store.rs` 只维护「账号 × 连接器」的 installed/enabled；
- 本机 `src/lib/connectors.ts` 维护同构的连接器库（本机有专注工具，服务端
  有目标循环，id/tool 名对齐）；
- 发起 Run 时按 enabled 工具名过滤模型可见工具，执行时再用同一集合做门禁；
  关闭连接器不会改配置，下一次模型请求就看不到其工具。

内置库：

| 连接器 | 工具 | 默认 |
| --- | --- | --- |
| `rein.time` 时间 | `time.now` | 已导入/启用 |
| `rein.agenda` 日程 | `agenda.list_day`, `agenda.add_item` | 已导入/启用 |
| `rein.notes` 笔记 | `notes.save` | 已导入/启用 |
| `rein.profile` 用户画像 | `profile.remember` | 未导入（从库导入） |
| `rein.goal` 目标循环 | `goal` | 已导入/启用 |

「导入」= 将连接器标记 installed 并默认启用；「移除」= 关闭工具但保留库条目，
可随时重新导入。连接器库随程序分发，不需要手动复制清单。

## 4. 目标循环（服务端）

`goal_store.rs` / `routes_goals.rs` 提供 EffiBuddy `/goal` 的 Rein 版本：

- 每会话最多一个目标；第 N 轮是一个独立 Run，模型通过 `goal` 工具提交
  `action=finish` 或 `action=blocked`，宿主才算目标结束（模型不能自己决定循环生死）；
- 每轮正常结束且未提交结果 → 宿主自动准备下一轮 continuation prompt；
  **没有轮次上限**；
- 失败、取消、用户停止会暂停目标；重启后运行中的目标变为可恢复的等待状态；
- 关闭「目标循环」连接器会真正停止当前账号所有运行中的目标并取消其 Run。

HTTP：`GET/POST /v1/goals`、`POST /v1/goals/{id}/stop`、
`POST /v1/goals/{id}/resume`。当前客户端尚未提供专门的目标循环入口，接口与
状态机可直接接入后续 UI。

## 5. 验收

见 `docs/verification/2026-12-15-ai-loop-profile-connectors.md`。
