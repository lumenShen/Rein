# 框架层自动化测试验证记录（2026-12-09）

> 本记录只证明**自动化测试**通过。它不构成三端渲染、真机、网络、崩溃恢复或性能验证。
> 按 `docs/roadmap.md` 的规则，本轮新增能力只能记为“有自动化测试证据”，**不能**把任何里程碑标为通过。

## 1. 基本信息

| 项目 | 内容 |
|---|---|
| 验证编号 | `FW-AUTO-001` |
| 主题 | 第一批底层框架系统：任务/调度、番茄钟、同步补发与扇出、AI Run 骨架与记忆检索、身份设备 |
| 结论 | `通过`（限自动化测试范围；真机与端到端仍未验证） |
| 验证人 | 编排代理 + 5 个实现子代理 + 1 个只读审查代理 |
| 日期 | `2026-12-09` |
| 关联里程碑 | M1（部分）、M2（骨架）、M3（身份规则） |
| 关联 ADR | 无新增 ADR；沿用 ADR-0001 的分层与同步存储 trait |

## 2. 设备与环境

| 项目 | 内容 |
|---|---|
| 设备型号 | 开发机（非目标真机） |
| 操作系统 / 版本 | Windows（本地），CI 为 `ubuntu-latest` |
| 应用版本 | 工作区未提交，无 commit hash |
| 工具链 | `rustc 1.96.0 (ac68faa20 2026-05-25)`、`cargo 1.96.0`、Node（分层检查） |
| 数据库 / 存储 | SQLite 内存模式（测试） |
| 网络 | 未涉及真实网络；网关测试走进程内 `axum` 路由 |

## 3. 前置条件

- [x] 工作区根目录为 `Rein_v3`
- [x] `cargo test --workspace` 在骨架期基线为 198 个测试全绿
- [x] 未修改 `crates/protocol` 的线上形状
- [ ] 未准备真机数据（本记录不覆盖）

## 4. 执行步骤与结果

| # | 命令 | 预期 | 实际 |
|---|---|---|---|
| 1 | `cargo fmt --all --check` | 无输出、退出 0 | 无输出，退出 0 |
| 2 | `node scripts/check-layering.mjs` | `layering check passed (13 crates)` | `layering check passed (13 crates)` |
| 3 | `cargo clippy --workspace --all-targets -- -D warnings` | 无 warning、退出 0 | `Finished dev profile`，退出 0 |
| 4 | `cargo test --workspace` | 全部通过 | **316 passed / 0 failed** |

## 5. 各 crate 测试分布

| crate | 测试数 | 本轮新增 | 证据文件 |
|---|---|---|---|
| `rein-domain` | 70 | +30 | `crates/domain/src/{task,schedule}.rs` 内联测试 |
| `rein-protocol` | 42 | 0 | `crates/protocol/tests/frames.rs` |
| `rein-storage` | 6 | +4 | `crates/storage/src/{repo,migrations}.rs` |
| `rein-storage-sqlite` | 25 | +14 | `crates/storage-sqlite/tests/store.rs` |
| `rein-client-core` | 27 | +18 | `crates/client-core/tests/{agenda_flow,timer_flow}.rs` |
| `rein-client-sync` | 11 | 0 | `crates/client-sync/tests/session.rs` |
| `rein-plugin-host` | 7 | 0 | `crates/plugin-host/tests/host.rs` |
| `rein-agent-core` | 34 | +21 | `crates/agent-core/tests/{state,runtime}.rs` |
| `rein-server-core` | 16 | 0 | `crates/server-core/tests/command.rs` |
| `rein-server-sync` | 32 | +15 | `crates/server-sync/tests/{backend,replay}.rs` |
| `rein-identity` | 25 | +25 | `crates/identity/tests/*.rs` |
| `rein-windows-integration` | 10 | 0 | `crates/windows-integration/tests/placement.rs` |
| `rein-server` | 11 | +4 | `apps/server/tests/http.rs` |

合计 **316**，较骨架期 **198** 增加 **118**。

## 6. 本轮覆盖的关键不变量

| 系统 | 已验证的不变量 |
|---|---|
| 任务 | 标题/估算时长/时间顺序校验；终态不可回退；取消或无截止时间不投影；投影必须通过 `AgendaItem::validate()` |
| 调度 | 相邻不算冲突；重叠区间精确；全天与重复投影不参与；结果稳定排序；自动排程不修改输入且两次调用相等 |
| 番茄钟 | 乐观写入与 outbox 同事务；乐观路径拒绝 revision 回退；`Skip` 推进 `cycle_index` 并正确进入长休；ACK accepted/duplicate/rejected 三条路径；`timer.changed` 投影幂等、空洞不推进 cursor、流/账号不匹配返回 `Unsupported` |
| 同步 | 分页补发与 `has_more`；`after_seq` 排他；容量与时间双维度淘汰后返回 `SnapshotRequired` 而非残缺历史；快照 `seq` 必须等于流 cursor；`Critical` 队满队列不变；`Delta` 合并计数；`Normal` 丢弃后标记需快照；跨账号不扇出；网关 ACK 后扇出、subscribe 补发与 resync |
| AI Run | 只从 `queued` 启动；delta 序号递增；`Stop` → `Completed`；`Error` → `Interrupted` 且保留文本；终态后 `step` 拒绝；中断/取消幂等；`Length` 后可续接；终帧不参与合并 |
| 记忆 | 强制过 `visible_to`（跨账号/删除/过期/敏感作用域）；`kinds` 与 `min_confidence` 过滤；`limit=0` 返回空；`forget` 幂等；`correct` 保留元数据 |
| 身份 | 非法设备字段拒绝；跨账号一律 `AccountMismatch`；撤销幂等且立即失效；`touch` 不倒退；能力版本只在内容变化时递增；篡改票据任一字段验签失败；过期边界；不同密钥不能互验；多设备淘汰保留最近活跃 |

## 7. 已知限制（不要误读为本记录未覆盖的“已完成”）

- **没有任何真机/三端验证**：NSH 未构建、Android 无工程、Web 无运行时。
- **没有任何真实网络验证**：网关测试使用进程内路由与内存后端，未验证 TLS、跨进程、多实例。
- **没有崩溃恢复验证**：`InMemoryBackend` 重启即丢；SQLite 事务崩溃恢复未做断电测试。
- **没有并发/压力验证**：mailbox 与补发只在单线程测试中覆盖，未做并发竞态与长时间运行。
- **身份层未接入网关**：`insecure-dev` 仍然是唯一握手方式。
- **番茄钟服务端命令处理不存在**：outbox 载荷是完整文档快照，`expected_revision` 协商未实现。

## 8. 结论

- **结论**：`通过`（自动化测试范围内）。
- **是否触发 ADR**：否。
- **后续动作**：真机与端到端验证见 `docs/verification/m0-checklist.md`；M1 通过条件仍未满足（缺 PostgreSQL、认证、崩溃恢复、双设备端到端）。
- **复核**：由只读审查代理复核正确性、安全与测试缺口，结论见本轮交付说明。
