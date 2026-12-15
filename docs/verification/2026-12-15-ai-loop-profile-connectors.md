# AI 模型循环 / 用户画像 / AI 连接器 端到端验证（2026-12-15）

## 自动化

```text
cargo test -p rein-agent-core --lib    23 passed
cargo test -p rein-server --lib        68 passed
node --test apps/nsh-shell/tests/*.mjs 359 passed
esbuild bundle（App.tsx）               语法检查通过
```

注：`nsh check` / `nsh test` 本机没有 NSH 0.8 工具链，未运行；Rust 侧
`cargo test --workspace` 未完整跑完，本记录只声称上述三个目标包的测试结果。

## 端到端（本地 OpenAI 兼容 mock 服务）

用 `/tmp/mock_llm.py` 提供一个 OpenAI 兼容的 `POST /v1/chat/completions`，
以 `REIN_AI_BASE_URL=http://127.0.0.1:19090/v1` 启动 `rein-server`。

### 1. 一条响应里的多个工具调用

模型响应同时给出两个 `time.now` 调用（id 为 `call_time_1` / `call_time_2`）。
Run 事件：

```text
run.started
step.started   tool=time.now
step.completed tool=time.now ok=true
step.started   tool=time.now
step.completed tool=time.now ok=true
run.delta      工具结果已收到，回答完成。
run.completed  工具结果已收到，回答完成。
```

抓到的第二次模型请求里，`messages` 顺序为
`system, user, assistant(tool_calls×2), tool, tool`，两个 `tool_call_id` 分别
是 `call_time_1` / `call_time_2`。工具结果没有拼进 user prompt。

### 2. 每次聊天注入用户上下文

写入画像：

```text
称呼：李雷
职业：后端工程师
长期目标：写完 Rein
```

再写入一条长期记忆「用户早上喜欢专注」，然后发起 Run。模型请求的 system 消息里
同时出现「用户画像」小节与这条记忆；`rein.profile` 连接器导入后，
`profile.remember` 也出现在请求的 `tools` 清单中。

### 3. 完整会话历史

同一会话先发「记住我喜欢早上跑步」→ 一个正常 Run，再发「我刚才说了什么」。
第二次请求的 `messages`：

```text
system, user(记住我喜欢早上跑步), assistant(模拟回复…), user(我刚才说了什么)
```

历史不是只带最近若干条（本机模式同时去掉了 `slice(-11,-1)`）。

### 4. 关闭连接器即时生效

`PATCH /v1/ai/connectors/rein.time {"enabled":false}` 后：

- 下一次请求的 `tools` 中没有 `time.now`；
- 让 mock 仍强行返回 `time.now` 调用，服务端两步都以
  「工具 time.now 当前未启用」失败并回灌给模型，Run 仍能正常收尾。

重新启用后 `time.now` 回到工具清单。

### 5. 目标循环

`POST /v1/goals` 创建目标「把这个任务做完」，mock 第 1 轮只回文本，不提交目标。
服务端自动进入第 2 轮（continuation prompt 为
「上一轮结束时没有提交目标结果…」），第 2 轮 mock 调 `goal(action=finish)`。
最终目标记录 `round=2, status=finished`，会话消息为：

```text
user(把这个任务做完)
assistant(第 1 轮进展报告)
assistant(目标已完成。)
```

没有轮次上限；失败/取消/停止会暂停目标（`goal_store` 单测覆盖）。

## 本机模式

- `LOCAL_REGISTERED_TOOLS` 新增 `profile.remember`，连接器库与服务端对齐；
  `connectors` 状态保存在本机快照中，工具清单与执行门禁都从同一集合派生。
- 系统提示改为注入完整画像 + 全部记忆；历史消息不再 slice。
- 工具循环去掉 3 轮上限；`steerRun` 在下一个模型请求前注入插话并写入本机消息。

## 未覆盖 / 已知限制

- 目标循环只有服务端接口与状态机，尚未提供客户端入口。
- 没有找到真实 baseurl/key/model 配置，真实供应商未重跑；以上用 mock 验证协议
  与本地循环。真实供应商的超时、限额与 SSE 行为仍需线上验证。
- 模型调用仍是同步 `ureq` + `block_in_place`；每个并发模型请求占用一个阻塞线程。
  后续优化方向是异步流式 HTTP，而不是加 worker 数量。
