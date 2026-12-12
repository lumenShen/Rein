# 框架层缺陷修复验证记录（2026-12-09）

> 本记录保留**审查发现的缺陷**与修复证据。按仓库规则，失败与阻塞记录同样要保留，不能只留通过项。
> 本记录只证明自动化测试通过，不构成真机或端到端验证。

## 1. 基本信息

| 项目 | 内容 |
|---|---|
| 验证编号 | `FW-AUTO-002` |
| 主题 | 框架层第一轮交付的 4 个阻断缺陷修复（同步可用性、命令白名单、握手认证、番茄钟 ACK 回滚） |
| 结论 | `通过`（缺陷已修复且有回归测试；相关能力本身的真机/端到端仍未验证） |
| 验证人 | 只读审查代理发现 → 4 个修复子代理修复 → 编排代理全量回归 |
| 日期 | `2026-12-09` |
| 关联里程碑 | M1（同步骨架 / 认证） |
| 前置记录 | `docs/verification/2026-12-09-framework-systems.md`（FW-AUTO-001） |

## 2. 设备与环境

| 项目 | 内容 |
|---|---|
| 操作系统 | Windows（本地开发机），CI 为 `ubuntu-latest` |
| 工具链 | `rustc 1.96.0 (ac68faa20 2026-05-25)`、`cargo 1.96.0`、Node |
| 数据库 | SQLite 内存模式；服务端为进程内 `InMemoryBackend` |
| 网络 | 未涉及真实网络；网关测试走进程内 `axum` 路由 |

## 3. 审查发现的缺陷（修复前全部可复现）

| # | 位置 | 缺陷 | 后果 |
|---|---|---|---|
| 1 | `apps/server/src/lib.rs` `subscribe_channel` | `last_seq == 0 \|\| requested >= last_seq` 直接返回 `subscription_ready`，绕过 `InMemoryBackend::replay` 的 `SnapshotRequired` | 服务端重启/换实例后，客户端 cursor 超前却被告知已追平；后续事件被判 `Gap`，**该流永久无法前进** |
| 2 | `crates/server-core/src/command.rs` `submit` | 只做 `EventKind::parse` 形状校验，无 kind 白名单、无 payload 校验 | 任意客户端可写入客户端无法投影的 kind；客户端 `apply_event` 返回 `Unsupported` 且不推进 cursor，**该账号该流在所有设备永久不可用** |
| 3 | `apps/server/src/lib.rs` 会话建立 | 会话账号取自 `hello.requested_account_id`；本轮订阅已能按账号补发真实事件 | 任意人可指定受害者账号，**读取其历史事件与实时推送**（跨账号数据读取） |
| 4 | `crates/client-core/src/timer.rs` `discard_optimistic_doc` | 用 `revision` 相等判断“本地仍是本命令的乐观结果”；`Rejected` 分支先应用内嵌事件再删文档 | 跨设备 revision 碰撞时**误删权威快照**且 cursor 已越过，客户端与服务端版本永久错位 |
| 5 | `crates/server-sync/src/memory.rs` `replay` | 空洞检测只看首条事件 | 页内中段空洞（1,2,3,5）被当成完整补发，客户端在跳号处判 `Gap` |
| 6 | `crates/server-sync/src/mailbox.rs` delta 合并 | 合并取较新 `seq` 却折叠旧文本，`PublishReport.merged` 记为干净扇出 | 静默制造 seq 空洞，网关不会改发 `resync_required` |

## 4. 修复内容

| # | 修复 |
|---|---|
| 1 / 5 | 订阅改严格三分支：`requested == last_seq` 才 `ready`；`requested > last_seq` 回 `resync_required`（空流 `UnknownStream`、已知流 `WindowExceeded`）；`<` 才补发。`resume` 委托同一函数。`replay` 改逐条校验 `seq == expected`，跳号返回 `SnapshotRequired` |
| 2 | 新增 `CommandPolicy::strict_local()`：`agenda:` → `agenda.item_upserted`/`agenda.item_deleted`，`timer:` → `timer.changed`，其它前缀拒绝；payload 必须非空 object。检查发生在 `next_seq` **之前**，失败不分配 seq、不写事件/outbox/幂等表。错误码复用现有 `PLUGIN_INCOMPATIBLE`/`PROTOCOL_INVALID_FRAME`，未新增协议码 |
| 3 | 新增 `REIN_AUTH_MODE=ticket`：握手 `?ticket=<hex(SessionTicket JSON)>`，在 upgrade 阶段调 `rein_identity::TicketIssuer::verify`，失败返回 401 不建 WS；会话账号来自 `VerifiedSession`，hello 账号/设备降级为防串号断言；缺密钥或取值非法时**拒绝启动**而不是降级 |
| 4 | 判断改为整份 `TimerDoc` 逐字段相等 **且** `updated_by == self.device`；`Rejected` 分支不再调用 `apply_authoritative`，内嵌事件只 `warn!` 丢弃，cursor 不动 |
| 6 | delta 合并后同时写入 `snapshot_requests`，`PublishReport::needs_resync()` 覆盖 `merged`；网关据此改发 `resync_required`，客户端按 cursor 补回被折叠的 seq |

## 5. 回归结果

| # | 命令 | 结果 |
|---|---|---|
| 1 | `cargo fmt --all --check` | 退出 0 |
| 2 | `cargo clippy --workspace --all-targets -- -D warnings` | 退出 0 |
| 3 | `cargo test --workspace` | **350 passed / 0 failed** |
| 4 | `node scripts/check-layering.mjs` | `layering check passed (13 crates)` |

分 crate 测试数：`domain 70`、`protocol 42`、`storage 6`、`storage-sqlite 25`、`client-core 31`、`client-sync 11`、`plugin-host 7`、`agent-core 34`、`server-core 22`、`server-sync 36`、`identity 25`、`windows-integration 10`、`server 31`。

本轮新增 34 条回归测试，覆盖上述 6 个缺陷的负面路径，包括：
- 订阅越界/未知流 → `resync_required`（subscribe 与 resume 各一条）；
- 不可投影 kind / 空 payload → 被拒且**零 seq / 零事件 / 零 outbox / 零幂等记录**；
- 缺票据 / 篡改签名 / 过期 / 账号不一致 / 设备不一致 → 401 或 `ACCOUNT_MISMATCH`；
- 同 revision 跨设备权威快照不被 `Rejected` 删除；
- 页内中段空洞 → `SnapshotRequired`；
- delta 合并 → `needs_snapshot` 为真且 `drain` 可见跳号。

## 6. 已知限制

- **默认 `insecure-dev` 仍无认证**：本次修复只提供 `ticket` 模式，默认部署依旧是“任何能连到端口的人都能读任意账号”，已在 `/v1/protocol`、启动日志、代码注释三处明示。彻底移除该分支需单独改动。
- **无 TLS**：票据与事件在明文 WebSocket 上传输。
- **设备注册表是进程内存**：无持久化、无撤销管理 API、票据固定 5 分钟 TTL、无密钥轮换。
- **策略只做最小形状校验**：kind 白名单 + payload 非空 object；按 kind 的完整 JSON Schema 校验未实现。
- **`conv:` 流被拒绝**：AI 会话的用户消息写入必须先实现客户端 `message.created` 投影，才能扩白名单。
- **`requested > last_seq` 一律重同步**：即使该流存在快照也不直接下发，需另行评审。
- **无真机/端到端/并发/崩溃恢复验证**：与 FW-AUTO-001 的限制相同，不回补。

## 7. 结论

- **结论**：`通过`（缺陷已修复，自动化测试范围内）。
- **是否触发 ADR**：否。
- **后续动作**：剩余非阻断建议（邮箱唤醒与加锁顺序、`with_backend_mut` panic 后后端丢失、任务投影键随 `due_at` 漂移、记忆 `insert` 与 `forget` 的探测语义不一致、`MIN_PROTOCOL` 副本）未在本轮修复，需在下一次接线前处理。
