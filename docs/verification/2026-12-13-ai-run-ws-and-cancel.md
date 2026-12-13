# P0：AI 回复不再被 18 秒截断 + 停止按钮接真（2026-12-13）

对应设计文档 [`../design/ai-assistant-rollout.md`](../design/ai-assistant-rollout.md) 的 P0 两节。

## 1. 改了什么

### 1.1 前端：AI 回复改走 WebSocket（P0-1）

| 文件 | 改动 |
| --- | --- |
| `apps/nsh-shell/src/host/ws.ts` | **新增**。`subscribeRun(config, runId, handlers)`：建连 → `hello` → `subscribe run:<id>` → 分发 `run.delta` / `run.snapshot` / `run.completed` / `run.interrupted`；心跳、重连（3 次）、**空闲判定**（默认 120s 无帧才判死） |
| `apps/nsh-shell/src/host/config.ts` | 新增 `resolveHostConfig()`（HTTP 与 WS 必须用同一份配置）与 `DEV_DEVICE` |
| `apps/nsh-shell/src/host/http.ts` | 纠正模块注释（原写"NSH 没有 WebSocket"，是错的）；`HostApiConfig` 加 `deviceId`；新增 `cancelRun(runId)` |
| `apps/nsh-shell/App.tsx` | `pollRun`（60 轮 × 300ms）→ `runStream`（WS 优先、轮询降级**无轮数上限**）；`send()` 先放一条 `streaming: true` 的空 assistant 消息，增量到达就地更新；停止按钮改成先 `cancelRun` 再改本地状态 |

**关键取舍**：`run.completed` 用服务端下发的权威全文覆盖；`run.interrupted` 保留已生成部分并标「已停止」，**不追加任何解释性文字**——把"AI 说的话"和"系统提示"混进同一条气泡是伪造。

### 1.2 后端：取消端点（P0-2）

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/state.rs` | 新增 `cancelled_runs: Mutex<BTreeSet<RunId>>` + `request_cancel` / `take_cancel` / `forget_cancel` |
| `apps/server/src/routes_run.rs` | 新增 `cancel_run`；`drive_run` 在循环开头与每条 delta 之后消费取消标记 |
| `apps/server/src/router.rs` | 挂 `POST /v1/runs/{run_id}/cancel` |
| `apps/server/src/imports.rs` | 补 `BTreeSet`、`RunId` |

**三条设计约束**：

1. **幂等 + 不泄漏存在性**：在跑 / 已终态 / 不存在三种情况都回 `202`，区别只在日志——否则端点会变成 Run 枚举器。
2. **不写事件**：终态只能有一个，由后台任务写入（它手里有已生成的文本）；端点只置内存标记。
3. **只给在跑的 Run 置标记**：已终态置标记没人消费，集合会随运行时间增长。

## 2. 验证

### 2.1 自动化测试

```
cargo test -p rein-server          # 79 passed（含新增 3 条 cancel 用例）
node scripts/check-layering.mjs    # layering check passed (16 crates)
cd apps/nsh-shell && nsh check     # 通过（exit 0）
```

新增用例（`apps/server/tests/http.rs`）：

| 用例 | 断言 |
| --- | --- |
| `cancel_run_interrupts_running_run_and_keeps_partial_text` | 取消后终态 `interrupted`、原因 `用户取消`、已有 delta 保留、**不得**出现 `run.completed` |
| `cancel_run_is_idempotent_and_does_not_enumerate_runs` | 已结束/不存在/别人的 Run 都回 202，且不改变本账号 Run 的终态 |
| `cancel_run_rejects_malformed_run_id` | 非法 ID 是请求错误（400），不是"不存在"（202） |

### 2.2 真机端到端冒烟（真 socket、真服务端）

`REIN_BIND=127.0.0.1:18091` 起服务，Node 内置 `WebSocket` 直连 `/v1/ws`：

| 场景 | 结果 |
| --- | --- |
| 长回复（100 字，13 块） | 终态 `completed`，**首块 30ms**，文本与 prompt 逐字相等，**不含"（回复尚未结束）"** |
| 第一块到达后取消 | 终态 `interrupted`，原因 `用户取消`，已生成 8 字保留 |

对比修复前：轮询每轮 300ms，且 60 轮（≈18 秒）后会把「（回复尚未结束）」拼进正文——那是伪造内容。

## 3. 没验证到的

- **壳内 WS 未在真机跑过**：`nsh check` 只做类型/语法检查；`nsh run` 会开原生窗口，本轮没有启动。下一次验证应确认 `ws://127.0.0.1:8080` 在 `nsh.json` 的 `network.http` 能力表下被放行（若被拦，会走降级轮询并在 UI 上看不出差别，需要看日志区分）。
- 设备 ID 目前是固定的开发常量（`DEV_DEVICE`），没有持久化到本地存储；多实例/多设备场景需要按安装持久化，属于 S5。
- 空闲判定取 120 秒，是按"长思考"折中的经验值，没有用真实模型校准。
