# 业务面接线验证记录（2026-12-09）

> 本记录证明「会话归属 → 消息写路径 → Run 端点」在**自动化测试**范围内成立。
> 不构成真实网络、真机、真实模型或崩溃恢复验证。

## 1. 基本信息

| 项目 | 内容 |
|---|---|
| 验证编号 | `FW-AUTO-004` |
| 主题 | 业务面接线：会话归属、`message.created` 投影、`conv:` 写路径、Run 端点 |
| 结论 | `通过`（自动化测试范围内） |
| 验证人 | 编排代理（原子写与终审）+ 4 个实现子代理 |
| 日期 | `2026-12-09` |
| 关联里程碑 | M1（同步骨架）、M2（AI Run 骨架） |
| 前置记录 | FW-AUTO-001 / 002 / 003 |

## 2. 环境

| 项目 | 内容 |
|---|---|
| 操作系统 | Windows（本地）；CI 为 `ubuntu-latest` |
| 工具链 | `rustc 1.96.0 (ac68faa20 2026-05-25)`、`cargo 1.96.0`、Node |
| 数据库 | SQLite 内存模式（迁移 v1..v7）；服务端为进程内 `InMemoryBackend` |
| 网络 | 未开真实 socket；WS 语义用 `handle_client_frame` 模拟 |

## 3. 本轮落地

### 3.1 存储层（v7）

| 改动 | 原因 |
|---|---|
| `conversations` + `messages` 表（v7） | `conv:` 流需要本地投影；会话行是归属记录的本地副本 |
| `ConversationRepository` / `MessageRepository` | 会话列表与消息分页（`seq` 升序，复用事件序号） |
| `apply_event` 支持 `message.created` | 流后缀必须等于 `conversation_id`；`role` 未知即 `Unsupported`；消息与会话行同事务 |
| `append_message_with_pending` | **消息行与 outbox 必须原子写**；分两步会留下「可见但永不发送」的孤儿消息 |

### 3.2 服务端归属

| 改动 | 原因 |
|---|---|
| `ConversationPort::conversation_owner` 并入 `CommandPorts` | `submit` 要在定序前判定归属 |
| `InMemoryBackend::register_conversation` | 归属必须显式登记，`append`/`replay` 不自动创建（自动创建 = 第一个写入者即所有者） |
| `strict_local` 放开 `conv:` + `message.created` | 客户端已有投影，可以消费 |
| `submit` 的 `conv:` 归属校验 | 未登记与不属于同一律 `AccountMismatch`，防会话枚举 |

### 3.3 客户端服务

| 改动 | 原因 |
|---|---|
| `ConversationService::send_message` | `seq=0` 标记未确认；消息行 + outbox 同事务 |
| `acknowledge` 的 `Rejected` 先于 apply | 与 agenda/timer 同源：先应用再撤销会留下 cursor 已越过、数据却被删的永久空洞 |
| 撤销按 `role/text/created_at` 等价 + `seq==0` | 只看 `message_id` 会误删其它设备已确认的消息 |
| `messages()` 在 `after==0` 时从 outbox 回补 | 存储分页是严格 `seq > after`，`seq=0` 的乐观消息取不到 |

### 3.4 网关端点

| 端点 | 行为 |
|---|---|
| `POST /v1/conversations` | 生成 `ConversationId` 并登记归属，返回 201 |
| `POST /v1/runs` | 校验会话归属 → `RunPublisher` 写 `start`/`delta`/`completed`，返回 202 |
| `GET /v1/runs/{id}` | 按账号 replay；未知流 404 `RUN_NOT_ACTIVE`、窗口不足 409，**不返回空事件冒充成功** |

账号来源：`ticket` 模式 `?ticket=`，`insecure-dev` 模式 `x-rein-account` 且每次 `warn!`。

## 4. 回归结果

| # | 命令 | 结果 |
|---|---|---|
| 1 | `cargo fmt --all --check` | 退出 0 |
| 2 | `cargo clippy --workspace --all-targets -- -D warnings` | 退出 0 |
| 3 | `cargo test --workspace` | **443 passed / 0 failed** |
| 4 | `node scripts/check-layering.mjs` | `layering check passed (13 crates)` |

分 crate：`domain 71`、`protocol 42`、`storage 7`、`storage-sqlite 55`、`client-core 55`、`client-sync 12`、`plugin-host 7`、`agent-core 34`、`server-core 32`、`server-sync 41`、`identity 25`、`windows-integration 10`、`server 52`（合计 443，逐 crate 实测）。

较上一轮 400 增加 **43**（12 存储 + 10 服务端归属 + 9 客户端 + 12 网关）。

## 5. 已验证的真实链路

```
POST /v1/conversations (X-Rein-Account / ?ticket=)
        │  登记 ConversationPort
        ▼
WS hello → command{conv:<id>, message.created}
        │  CommandService: policy → 归属 → 定序 → 事件
        ▼
ACK{Accepted, seq:1, event}
        │
        ├─ 设备 A：ConversationService::acknowledge → seq=0 覆盖为 1
        └─ 设备 B：replay 0 → apply_event → 逐字段一致
```

Run 链路：

```
POST /v1/runs {conversation_id, prompt}
        │  dev 回显切块
        ▼
RunPublisher: run.started → run.delta* → run.completed
        │
        ├─ GET /v1/runs/{id} → 事件序列
        └─ WS subscribe run:<id> → 补发
```

## 6. 已知限制

| 项 | 说明 |
|---|---|
| Run 端点不是模型 | `prompt` 按 8 字符回显；`features.ai_runs` 仍为 `not_implemented` |
| Run 事件未走 `fanout` | 订阅者只能事后 `subscribe` 补发，实时推送未接 |
| `insecure-dev` 的 HTTP 写端点无认证 | 任何能连到端口的人都能替任意账号建会话/跑 Run；仅本机可用 |
| 会话归属仅进程内 | 重启后需重新登记；未登记期间写入 fail closed |
| 无消息删除接口 | `Rejected` 用哨兵 `seq` 覆盖（`i64::MAX`），`get_message` 仍可读到 |
| `after==0` 首页可能多于 `limit` | 依赖 outbox 仍处于 `pending/sending` |
| 无 `conv:` update/delete | 消息只能追加 |
| 无真实双设备进程级端到端 | 仍是库级集成测试 |

## 7. 结论

- **结论**：`通过`（自动化测试范围内）。
- **是否触发 ADR**：否。
- **后续动作**：Run 事件接 `fanout`、`GET /v1/runs` 分页、消息删除接口、`conv:` update/delete；M1 仍缺 PostgreSQL、崩溃恢复与真实双设备。
