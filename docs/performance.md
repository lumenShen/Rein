# 性能基线与优化记录

> 本文件只记录**可复现**的数字与改动。单机数字仅用于相对比较，不能当成 SLA。

## 1. 如何复测

```bash
cargo run --release -p rein-server-store --example perf_probe
# 换规模：
REIN_PERF_N=5000 cargo run --release -p rein-server-store --example perf_probe
```

探针输出五条：`next_seq`、`append`、`replay`、`conversation_owner`、`CommandService::submit`。
它只打印、不断言——性能不是正确性，不应该让 CI 因机器波动变红。

## 2. 首轮基线（优化前）

```
next_seq (独立事务)      n=1000   0.873s   1145 ops/s
append   (独立事务)      n=1000   0.919s   1088 ops/s
replay   (200/页)        n=1000   0.002s  468121 ops/s
conversation_owner       n=1000   0.003s  304683 ops/s
CommandService::submit   n=1000   3.608s    277 ops/s
```

读路径已经很快（30 万 ops/s），**写路径慢 1000 倍**。原因：`submit` 内部是 5 次独立事务（定序、写入、outbox、revision、幂等），每次提交两份 fsync。

## 3. 优化 1：WAL 下 `synchronous=NORMAL`

`crates/server-store/src/lib.rs` 的 `configure()`：

```rust
// 默认 NORMAL；可用 REIN_SQLITE_SYNCHRONOUS=FULL/OFF 覆盖
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
```

结果：

| 指标 | 优化前 | 优化后 | 倍数 |
|---|---|---|---|
| `next_seq` | 1 145 | 42 430 | **37×** |
| `append` | 1 088 | 17 583 | **16×** |
| `CommandService::submit` | 277 | **5 745** | **21×** |
| `replay` | 468 121 | 554 385 | 1.2× |
| `conversation_owner` | 304 683 | 303 693 | 持平 |

### 语义代价（必须写在明处）

| 场景 | `FULL` | `NORMAL`（当前默认） |
|---|---|---|
| 干净关闭 / `kill -9`（进程死亡） | 不丢 | **不丢**（数据在 OS page cache，内核会写回） |
| 断电 / 内核崩溃 | 不丢 | **可能丢最后若干条已提交事务** |
| 数据库损坏 | 不会 | **不会**（WAL 记录本身原子，`NORMAL` 只影响刷盘时机） |

为什么可以接受：

- 客户端有 outbox，未 ACK 的命令会重发；
- 服务端有 `(account, device, op_id)` 幂等表；
- 丢失窗口是「最后几次提交」，不是随机丢；
- 最坏情况是「服务端 ACK 了但掉电后没了」，客户端重发时幂等表可能也已丢失，会重新分配 seq——这会表现为客户端看到重复内容的新序号，而不是数据损坏。

如果部署要求「已 ACK 的事件绝不丢」，必须设 `REIN_SQLITE_SYNCHRONOUS=FULL`，并接受 21 倍的写入下降。

## 4. 已评估但不做的优化

| 候选 | 收益估计 | 不做的理由 |
|---|---|---|
| 把 `submit` 的 5 次事务合并为 1 次 | 在 `FULL` 下 5×，在 `NORMAL` 下约 1.5–2× | 端口 trait 要求 `Send + Sync`，而 `rusqlite::Transaction` 不是 `Sync`，无法用 `CommandService<TransactionPorts>` 复用现有逻辑；替代方案（`SAVEPOINT` 嵌套）要求把每个端口方法的 `transaction()` 改成可选 savepoint，改动面覆盖全部 6 个端口，风险高于收益。当前 5 745 ops/s 对单用户产品已过剩（每秒几条命令）。**该项的正确解法是 `UnitOfWork` 抽象，应作为独立批次设计，而不是在性能优化里顺手改。** |
| 读路径加缓存 | 读已是 30–55 万 ops/s | 无可测收益，且引入失效逻辑 |
| 用 `Mutex<Connection>` 改成连接池 | 读并行 | 当前单进程写入频率极低；连接池的锁竞争不会成为瓶颈，反而增加 `busy_timeout` 冲突概率 |

## 5. 审核发现的隐患：`PRAGMA journal_mode` 静默回落（已修）

两个 SQLite 后端最初都只检查 `PRAGMA journal_mode = WAL` 的 **`Err`**，不检查**返回值**。

在不支持 WAL 的文件系统（SMB/NFS、部分容器卷）上，SQLite **不会报错**，而是静默留在 rollback-journal 模式。而 `synchronous=NORMAL` 在 rollback-journal 下是官方文档明确写过的「断电可能损坏数据库」组合。

也就是说：`synchronous=NORMAL` 这个性能优化的安全性，**完全依赖于 WAL 真的生效**。

已改为校验返回值，并在文件库上做交叉检查：

```rust
let journal: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
if file_backed && !journal.eq_ignore_ascii_case("wal") && synchronous != "FULL" {
    return Err(...);   // 拒绝启动，并给出两条出路
}
```

拒绝启动时给出的可选出路：改用本地磁盘，或显式 `REIN_SQLITE_SYNCHRONOUS=FULL`（rollback-journal + FULL 是安全的，只是慢）。

这个隐患是审核发现的，不是写代码时想到的——它说明「性能优化改动了持久化语义」时必须有人重新审视不变量。

## 6. 与发布门槛的关系

写路径吞吐不是当前发布阻塞项（阻塞项见 `docs/release-readiness.md`：TLS、PostgreSQL、`UnitOfWork`）。
本记录的价值是：**下次有人怀疑「是不是数据库慢」时，可以直接跑探针，而不是靠感觉。**

## 7. 待办（审核团结论，逐步补充）

- [ ] 存储层：`apply_event` 每事件一事务、`list_*` 全表加载后内存过滤
- [ ] 服务端：`AppState` 全局锁内做 `fanout`/序列化
- [ ] 领域：`detect_conflicts` / `FreeBusy` 的 `O(n²)`
- [ ] 客户端：`MemoryIndex::search` 全表扫描 + 每项 `clone`


## 7. 存储层结构优化（v8）

| 改动 | 改前 | 改后 | 为什么 |
|---|---|---|---|
| `list_tasks` | 全表加载 → 逐行 `serde_json::from_str` → Rust 端排序 | `ORDER BY (due_at IS NULL), due_at, created_at, id LIMIT ?` | 列表刷新不再随任务数线性增长；解析只发生在返回的行上 |
| `list_conversations` | `ORDER BY updated_at` 无索引、无 LIMIT | 新索引 `idx_conversations_updated` + `LIMIT` | 每条消息都会推进 `updated_at`，排序每次都要重算 |
| `run.delta` | 读全文 → `clone` → `push_str` → 整行回写（O(L²) 字节） | `UPDATE runs SET text = text || ?` | 4 万字符的回答约 156 条 delta，旧实现累计读写数 MB |
| 会话首页未确认消息 | 全量扫描 outbox + 每条一次 `get_message`（N+1） | 一条 `WHERE seq = 0 ORDER BY created_at LIMIT ?` | 离线积压 100 条 = 100 次额外点查，而离线正是最需要流畅的场景 |
| `applied_ops` 的 `op_id` 查询 | 无可用索引，扫该账号全部已应用事件 | 新增 `idx_applied_op (account_id, op_id)` | v1→v3 主键变更留下的索引回归 |
| `idx_applied_seq` | 与 v3 主键完全重复，纯写放大 | 删除 | 每个事件多维护一棵重复 B 树 |

迁移 v8 的 `tasks.created_at` 回填在 Rust 侧解析 JSON，**与迁移 SQL 和 `user_version` 同一个事务**提交：否则中途崩溃会留下「列与索引建了、数据没回填、版本号没前进」的半成品，下次启动再跑 `ALTER TABLE` 就会失败。坏 JSON 行保持 `NULL` 并记 warn，不让迁移整体失败（否则老库无法升级）。

对应测试（`crates/storage-sqlite/tests/store.rs`）：`list_tasks_orders_by_due_then_created_and_honours_limit`、`list_unconfirmed_returns_only_seq_zero_in_creation_order`、`run_delta_appends_in_engine_and_terminal_text_wins`、`append_message_with_pending_makes_conversation_visible_immediately`。

## 9. 服务端：写路径移出 async worker

**问题**（审核 P1）：`submit` 是同步 SQLite 写，却直接在 `.await` 的 handler 里执行。tokio worker 默认等于 CPU 核数，**8 核机器上 8 个并发写命令就能占满全部 worker**——心跳、其它会话的 `drain_mailbox`、`/healthz` 一起停摆，表现为「无关连接突然卡住」。

**改动**（`apps/server/src/lib.rs` 命令分支）：

```rust
let state_for_submit = Arc::clone(state);
let result = match tokio::task::spawn_blocking(move || {
    let mut service = state_for_submit.command.lock().unwrap_or_else(PoisonError::into_inner);
    service.submit(&context, submission)
}).await {
    Ok(result) => result,
    Err(error) => Err(rein_server_core::ServerError::Backend(format!("写线程在提交命令时 panic：{error}"))),
};
```

要点：
- 只把 `Arc<AppState>` 与值参数搬进闭包，**锁在闭包内获取与释放，不跨 `await`**；
- `JoinError`（blocking 任务 panic）转成错误帧而不是 `unwrap`——一个坏命令不该让整条连接静默消失。

验证：`cargo test -p rein-server` → **152 passed**（行为未变，只换了执行线程）。

## 10. 评估后不做的优化（有理由，不是遗漏）

| 候选 | 收益 | 不做的理由 |
|---|---|---|
| `outbox` 改成空实现（审核 P2） | 每事件少一次提交，约 +25% 写吞吐 | `outbox` 确实没有消费者，但**去掉它会改变 `server-core` 的语义并破坏 2 条测试**（`outbox_enqueue_is_idempotent_and_drain_returns_events`、`apps/server/tests/backend.rs` 的 outbox 用例）。当前 5 400 ops/s 对单用户产品已过剩，为 25% 去动语义边界不划算。**正确做法是接上后台发布器**，那是独立批次。 |
| `commit_command` 合并 4 次提交（审核 P3） | `NORMAL` 下约 1.5× | 需要给 `server-core` 加 `AtomicCommandPorts` 并改写 `submit` 的形状，同时会让「序号空洞」这个既有诊断语义失去主要触发源——文档与测试都要跟着改。收益在 5 400 ops/s 下没有实际意义。 |
| 读写分离连接池（审核 #2） | 读不再被写阻塞 | 需要 `wal_checkpoint(TRUNCATE)` 周期管理与多连接生命周期；风险与工作量都高。 |

## 8. 服务端审核结论（已确认的问题）

| 优先级 | 问题 | 影响 |
|---|---|---|
| P1 | 同步 SQLite IO 直接跑在 tokio worker 上 | 8 核机器上 8 个并发请求即可占满全部 worker，心跳与 `/healthz` 一起停摆 |
| P2 | `outbox` 每条事件都写、却无消费者 | 多付约 1/4 提交开销；表随事件数无界增长 |
| P3 | `submit` 4 次提交 | 实测成本 ≈ 提交次数 × 固定开销 |
| P4 | `GET /v1/runs` 一次加 3 次全局锁，`last_seq` 读两遍 | 轮询端点与写路径互相抢占 |
| — | 读写分离连接池 | **明确不做**：需要 `wal_checkpoint(TRUNCATE)` 周期管理与多连接生命周期，留给独立批次 |

## 11. `replay` 的行解码移出连接锁

**问题**（审核 #2）：`ServerStore` 用单个 `Mutex<Connection>`，`replay` 的 1000 条补发要在**锁内**做 1000 次 UUID 解析、时间戳转换与 JSON 反序列化。这期间所有写入（包括别的会话的 `submit`）都在等这把锁——一次慢客户端重连就能把写吞吐压到接近 0。

**改动**（`crates/server-store/src/lib.rs`）：

```rust
let raw_events = Self::read_event_range(&conn, ...)?;   // 锁内：只读原始行
// 先放锁再解码：慢客户端补发 1000 条时的解码时间不该算进写锁的持有时间。
drop(conn);
let mut events = Vec::with_capacity(raw_events.len());
for row in raw_events { events.push(row.decode()?); }
```

`read_event_range` 的返回类型从 `Vec<EventEnvelope>` 改成 `Vec<codec::EventRow>`，解码责任移到调用方。

**为什么不在锁内做「部分解码」**：行是紧凑的字符串元组，复制出去比在锁里解析便宜得多；而解码失败（`Corrupt`）的语义不变——仍然整次调用报错，不会返回半截历史。

**未做**：读写分离连接池。它能让读完全不阻塞写，但需要 `wal_checkpoint(TRUNCATE)` 周期管理与多连接生命周期，风险与工作量都高，留给独立批次。

## 12. 日程 / 番茄钟投影表（迁移 v3）

**问题**：日程与番茄钟的每个写请求都要把该账号整条流从 0 重放到高水位，只为拿当前 `revision`；读端点也一样，所以**每次轮询都是 O(事件数)**。1000 条历史下每次写都要分页读 1000 条并逐条解码。

**改动**（`crates/server-store`，迁移 v3）：

```sql
CREATE TABLE agenda_projection (account_id, item_id, payload_json, revision, seq, updated_at, ...);
CREATE TABLE timer_projection  (account_id, payload_json, revision, seq, updated_at, ...);
```

- 投影在**写事件的同一事务**里维护（`RowOutcome::Applied / Skipped / Unrelated`）；
- 迁移时**从 `events` 回填**，坏载荷跳过并计数（与读端点的 `corrupt_events` 语义一致）；
- 读端点优先读投影，但 `ProjectionView::Stale`（投影高水位落后于流高水位）时**回退折叠**并 `warn!`；
- 响应新增 `"source": "projection" | "fold"` 诊断字段。

### 实测（`target/proj-verify.sh`，SQLite 后端）

```
POST ×2                    → revision=1, seq=1 / seq=2
GET                        → source=projection, cursor=2, items=2
重启进程（同一 DB 文件）    → source=projection, items=2      ← 投影落盘
同 id 再 POST              → revision=2, seq=3
GET                        → 甲 rev 2 seq 3、乙 rev 1 seq 2
DELETE 甲                  → 200
GET                        → source=fold, items=1            ← 见下
```

### 缺陷与修复：删除后永久回退到折叠（迁移 v4）

删除走的是 `DELETE FROM agenda_projection WHERE ...`——**行消失了，高水位就退回到剩余行的最大 `seq`**。而删除本身也占一个流序号，于是 `MAX(seq)` 永远追不上 `last_seq`，读路径从此**永久走 `source=fold`**，直到下一次 upsert 把高水位重新推上去。

这不影响正确性（回退折叠结果是对的），但让「删完之后读变慢」成为常态。

**修复**（迁移 **v4**，不改已发布的 v3——跑过 v3 的库不会重新执行同一段 SQL）：

```sql
CREATE TABLE IF NOT EXISTS projection_state (
    account_id TEXT PRIMARY KEY,
    agenda_seq INTEGER NOT NULL DEFAULT 0,
    agenda_corrupt INTEGER NOT NULL DEFAULT 0
);
```

三个要点：

1. **删除也推进水位**：`advance_watermark` 对 `Applied` 与 `Skipped` 都执行，`Unrelated`（别的流）不执行；
2. **坏载荷也要推进**：否则一条解不开的事件会让投影永久 stale，同样退化成永久折叠；
3. **坏载荷计数必须落在水位表里**：投影路径**不折叠**，拿不到折叠时的 `corrupt_events`。最初 `GetAgenda` 的投影分支把它硬编码成 `0`，等于告诉调用方「这份快照完整」——而实际上少了一条。被两条测试当场抓住（`assert_eq!(body["source"], "fold")` 的那两条），改成语义更严格的版本：`source == "projection"` 且 `corrupt_events == 1`。

### 修复前后对比（同一脚本 `target/proj-verify.sh`）

| 步骤 | 修复前 | 修复后 |
|---|---|---|
| 删除后 `GET` | `source=fold`（永久慢） | `source=projection` |
| 坏载荷后 `GET` | 回退折叠 | `source=projection` + `corrupt_events=1` |

### 一条迁移教训

`CREATE TABLE` 一开始没写 `IF NOT EXISTS`，测试里「先跑到 v3、再跑全部迁移」的用例直接炸了：

```
执行迁移 projection_watermark 失败：table projection_state already exists
```

迁移 SQL 必须能容忍「被重复执行到一半」的状态，即使 `user_version` 逻辑上保证只跑一次。

### 性能结论的诚实边界

- 结构上：写路径从「重放整条流」变成「按主键查一行」，读路径从 O(事件数) 变成 O(条目数)；
- **没有可复现的基准数字**。代理写了一个 100 条 vs 1000 条历史的耗时比值断言，我没有独立复现它的数字，所以这里不写任何毫秒数。
