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

## 13. 真机滚动性能（Android，120 Hz）

**目标**：动作库长列表滚动要贴住屏幕刷新率（这台机器是 120 Hz，单帧预算 8.33 ms）。

### 怎么测

```bash
export PATH="$ANDROID_HOME/platform-tools:$PATH"
adb shell cmd display set-user-preferred-display-mode <displayId> 2   # 切到 120 Hz（或用 settings 的
                                                                      # peak_refresh_rate/min_refresh_rate）
adb shell am force-stop com.gozaoo.rein.v3
adb shell am start -W -n com.gozaoo.rein.v3/com.longbridge.nsh.AppActivity
# 进「健身 → 开始训练 → 动作库」，然后：
adb shell dumpsys gfxinfo com.gozaoo.rein.v3 reset
for i in $(seq 1 6); do adb shell input swipe 780 2200 780 700 110; sleep 0.4; done
adb shell dumpsys gfxinfo com.gozaoo.rein.v3 framestats > frames.txt
```

`frames.txt` 里看三件事：`50th/90th percentile`（单帧耗时）、`---PROFILEDATA---` 里
`IntendedVsync` 的间隔（8.4 ms = 按 120 Hz 要帧、16.7 ms = 掉到 60 Hz）、以及
`FrameCompleted - Vsync`（提交延迟，超过一个 vsync 就说明这帧迟到了）。

### 结果（24069RA21C / Android 16 / 1220×2712 / 120 Hz）

| 版本 | 单帧 p50 | 单帧 p90 | 要帧间隔 | 提交延迟 p50 | 有效帧率 |
|---|---|---|---|---|---|
| 基线（动作库用 `Scroll`+`Each`） | 32 ms | 36 ms | 16.7 ms（60 Hz） | 32.7 ms | ~31 fps |
| 动作库换 `List`（虚拟化） | 30 ms | 34 ms | 16.7 ms | 31.3 ms | ~33 fps |
| + 关掉 `backdropFilter`（Android） | 13 ms | 16 ms | **8.4 ms（120 Hz）** | 14.2 ms | ~77 fps |
| + 卡片去掉 `overflow: hidden` / `boxShadow` | 12 ms | 14 ms | 8.4 ms | 13.1 ms | ~83 fps |
| + 沉浸浮层盖住时把壳 `display: none` | **8 ms** | **9/11 ms** | **8.4 ms（101/120 帧）** | **9.3 ms** | **贴住 120 Hz** |

最后一版的 `p50 8 ms / p90 9 ms` 与 8.33 ms 的预算基本重合：滑动过程中 116/120 帧按 8.4 ms
要帧，提交延迟 8.8 ms ≈ 一个 vsync。GPU 侧 p50 从 6 ms 降到 4 ms。

### 三个结论（按收益排序）

1. **`backdropFilter` 是最大的一笔**。壳的导航栏、工具栏、Tab Bar、AI 输入条都是玻璃效果
   （`blur(18–30px)`），每帧都要把背后的内容重新合成一遍：单帧 30–46 ms 里有一大半花在这里，
   而且与列表有多少内容无关（日程页同样 46 ms）。
   当场修法是按平台直接关掉（旧的 `theme.glassBlur()` 在 Android 上返回 `undefined`）。
   现在这变成一个**用户可见的档位**（设置 → 外观 → 画面档位）：低 = 不透明底、中 = 背景模糊、
   高 = 液态玻璃；手机默认「低」（保住这张表里的 8 ms），桌面默认「高」。另外「分辨率除数」
   （1 / 2 / 4）把 CSS 模糊半径按 1/N 缩小，高档的 GPU 折射着色器（`<ShaderEffect>`，仅采
   `sample_backdrop`、不回读子节点 `sample_content`）则按除数切到 12 / 8 / 5 次采样
   （单 pass 有效模糊半径收敛至 `[2, 10]` 点；不画色散，边缘不再重复采 R/B）。
   实现见 `src/lib/glass.ts` / `src/lib/glassShader.ts` / `src/lib/glassRuntime.ts` /
   `src/components/GlassSurface.tsx`，材质表见 `docs/design/shell-ui-spec.md` §1.2.1。
   Windows 端随 NSH 升级至 `0.9.0`，并通过 `apps/nsh-shell/.cargo/config.toml` +
   `apps/nsh-shell/vendor/nsh-platform-windows/` 临时修补了三处后端缺陷：`window_frame` /
   `popup_frame` / `snapshot` 补调 `shader::reveal()`（并按设备 generation 记住跨 GPU 共享纹理失败，
   避免双显卡本的 `<Window>` 无限重绘与着色器不可见）、`Readback::read` 按源位图格式建读回缓冲
   （修复 `D2D1_ALPHA_MODE_IGNORE` 下 `CopyFromBitmap` 报 `E_INVALIDARG` 静默丢弃背景），以及
   `take_backdrop` 对不透明目标的窗口内像素补齐 alpha `0xFF`。
2. **长列表必须用 `List`**。163 张卡片塞在 `Scroll`+`Each` 里时每帧都要为整份内容布局；
   换成原生虚拟化的 `List`（只保留视口附近的行、单元格复用、分组标题粘顶）后，视图从 ~2000
   个降到 323 个。它本身只把 30 ms 降到 30 ms——**说明当时的瓶颈是模糊，不是列表**；
   但两者叠加才有 8 ms。
3. **被盖住的界面不该继续画**。沉浸浮层（动作库 / 训练页）是不透明整屏，底下的壳看不见却照样
   布局+绘制。`App.tsx` 在 `sessionMounted()` 时把 `<AppShell>` 的 `display` 设成 `none`，
   单帧从 12 ms 降到 8 ms、GPU 从 5 ms 降到 3–4 ms。这是最后一笔"从 83 fps 到 120 fps"的改动。

   一开始用的是 `visibility: hidden`（数字一样好），但**它会把命中测试搞乱**：真机上传动
   用例 `tests/session-ui.test.tsx`（长按拎起卡片改顺序）在隐藏壳之后稳定失败，改用
   `display: none` 后既保留性能又恢复正常。表里那一行就是 `display: none` 的复测数字。

### 仍然存在的成本

- 单帧 8 ms 已经在预算边缘：卡片再多一点特效（阴影、玻璃、模糊）就会回到 60 Hz 那一档。
- `Total frames rendered` 不是「每秒帧数」的口径：实测 15 次连续滑动 7.7 s 报 1794 帧
  （≈233/s，120 Hz 下不可能），滑动惯性、同一进程的多个 ViewRootImpl（动作库那一屏同时存在
  两个）都会掺进来。判断帧率看 `---PROFILEDATA---` 里 `IntendedVsync` 的间隔，不要用总数除时间。
- `cmd game set --fps 120 <package>` 在这台机器上不可用：应用没有声明 `android:appCategory="game"`。
  刷新率只能靠系统设置 + `cmd display set-user-preferred-display-mode`，并由 SF 按 120 Hz 供帧。

## 14. 动作库：首屏与懒加载（GIF）

**目标**：打开「动作库」时尽快看到能读的卡片，滑动时不要因为一堆 GIF 同时解码掉帧。

### 检查到的瓶颈（按影响排序）

1. **远程媒体的缓存头让每次启动都重新校验**（2026-12 修复）。原来的远程根是
   `raw.githubusercontent.com/.../main`，响应头 `Cache-Control: max-age=300`；NSH 的图片
   磁盘缓存严格按头走，所以启动 5 分钟之后，**每一张图都要发一次条件请求**（实测 TTFB
   0.5–1.7 s）。1324 张缩略图叠起来就是「每次启动都要等很久」。现在远程根改为
   **jsDelivr 固定 commit**（`Cache-Control: public, max-age=31536000, immutable`），
   同一张图下载一次、一年内零请求；单张失败逐张回退到同 commit 的 raw
   （`exerciseMediaFallbackUrl`）。固定 commit 取上游唯一一次媒体提交，逐文件 sha 比对过
   `main`，内容一致。
2. **媒体探测挡在首屏前面**。`probeExerciseMedia()` 原来拿三张缩略图做 `Image.getSize`，
   `Promise.allSettled` 等**三个**请求全部结束才把 `exerciseMediaReady` 打开；卡片在那之前
   只画占位。现在：包内清单非空 → 直接置位；否则本地 `asset:` 试读（读盘，最多等 400 ms），
   再到远程时**乐观放行**（立即打开 `exerciseMediaReady`）并在后台做一次健康检查，失败才
   收回到占位（`src/lib/exerciseMedia.ts`）。
3. **GIF 解码是可滚动的最大成本**。库里有 1324 个动画，每个 12 帧（中位）/ 180×180。之前
   卡片只显示 JPG，所以还好；一旦卡片要播动画，屏幕边上那几行（`List` 的 overscan）
   会一次性开十几个解码器。现在只有 `onViewableItemsChange` 报上来的行才挂 GIF
   （`itemVisibleThreshold: 0.2` + `minimumViewTime: 120`），其余显示静帧；被判定「看得见」
   的同时 `Image.prefetch` 预热，用户停下来的那一瞬间动画已经在缓存里。
4. **行拍平被重复计算**。`flattenSections()` 与「哪些行是分组标题」原来是两个普通函数，
   各被属性表达式读一次就重算一次（163 张卡 → 每行 2 张 → 90 多个列表项）。改成
   `computed` 之后按筛选变化算一次，滚动时为零。行数是**按当前列数**切的（一行 2~5 张随
   窗口宽度变），所以宽窗口的行更少、虚拟化省的更多：列数只在 `onLayout` 报来新宽度时变。
5. **缩略图的淡入**。`Image` 的默认 `fadeDuration` 在 Android 上是 300 ms，列表滚过去就是
   「先白一下再出图」。静帧改成 `fadeDuration: 0`。
6. **GIF 的帧延时**（不是性能，但同一批文件）：1324 个文件实测每个循环里只有 1 s 在动
   （10 帧 × 100 ms）+ 2 s 定格，一次下放 0.5 s。归一化脚本把运动帧统一抬到 200 ms、定格
   帧不动（中位循环 3.0 s → 4.0 s，像素不变、幂等），见 `docs/design/workout-immersive.md` §5.2。

### 还没做的

- `src/data/exercises.ts` 820 KB（含 1324 条中文说明）在启动时就被解析：动作库这一屏只需要
  id / 名字 / 部位 / 肌群 / 器械 / 缩略图路径，说明与 GIF 路径只有详情抽屉用得上。拆成
  两个模块的前提是 NSH 的动态 `import()` 可用（尚未验证），否则静态 import 一样在启动时
  解析，拆了也不省时间。
- 「看得见就播」目前没有并发上限：一屏大约 6 行 × 2 张 = 12 个动画同时在播。真机上如果
  还有掉帧，下一步是给同时解码的数量设一个常量（例如 8），超出部分排队。

### 怎么复测

```bash
# 帧延时（只读，不写文件）
node scripts/normalize-gif-timing.mjs --check
# 首屏：进「健身 → 开始训练」，看缩略图出现的时间与滚动时的帧耗时（tools/perf 或 gfxinfo）
nsh test tests/session-ui.test.tsx     # 动作库 → 状态板 → 编辑页的完整按压链路
```

## 15. Backdrop 模糊与液态玻璃折射极致优化（Windows + Mobile）

**目标**：中画质（`backdropFilter` 模糊）与高画质（液态玻璃折射）在桌面端达到 **300–600+ FPS**（单帧 ≤ 1.67–3.33 ms），移动端（Android 120–180 Hz）消除 GPU→CPU 回读并把片元着色器与带宽开销压缩至可稳定 **120–180 FPS** 的量级。

### 怎么测（Windows 确定性 GPU+CPU 基准）

基准位于 `apps/nsh-shell/vendor/nsh-platform-windows/src/render/tests/capture.rs`（`bench_backdrop_perf`），每帧真实滚动列表、真实执行 D2D / D3D11 + D3D12 wgpu 渲染并通过 `D3D11_QUERY_EVENT` 同步等待 GPU 完成：

```powershell
Set-Location apps/nsh-shell
$env:NSH_BENCH_FRAMES="120"
cargo test --manifest-path .nsh\rust\Cargo.toml -p nsh-platform-windows --lib bench_backdrop_perf -- --ignored --nocapture
```

### Windows 实测对比（AMD Ryzen 9 8945HX + NVIDIA RTX 5060 Laptop GPU）

窄屏布局 `390×844 DIP @ 2x = 780×1688 px`（6 个悬浮玻璃控件 + 14 张滚动卡片，每帧滚动，120 帧）与桌面宽屏 `1280×800 DIP @ 1.5x = 1920×1200 px`（左侧 `Rail` 模糊 + 6 个悬浮玻璃）：

| 场景 | 优化前（mean / FPS） | 优化后（mean / p50 / FPS） | 提升 |
|---|---|---|---|
| `low`（不透明，6 悬浮） | 0.232 ms（4314 fps） | 0.20–0.30 ms（3359–4885 fps） | 基线 |
| `medium`（6 悬浮，1×） | 1.197 ms（836 fps） | **0.767 ms / 0.737 ms（1304 fps）** | **1.56×** |
| `medium`（原含 14 卡片模糊 → 去冗余 `panel` 模糊） | 3.168 ms（316 fps） | **0.767 ms（1304 fps）** | **4.13×** |
| `medium`（桌面宽屏 1920×1200，Rail + 6 悬浮，1×） | — | **0.741 ms / 0.714 ms（1350 fps）** | 远超 600 fps |
| `high`（6 悬浮，1×） | 3.194 ms（313 fps，`shared=false`） | **1.13–1.31 ms / 1.06–1.20 ms（762–884 fps）** | **2.44–2.82×** |
| `high`（6 悬浮，2×） | 2.670 ms（375 fps，`shared=false`） | **1.08–1.30 ms / 1.05–1.17 ms（766–922 fps）** | **2.05–2.46×** |
| `high`（6 悬浮，4×） | 2.668 ms（375 fps，`shared=false`） | **1.11–1.15 ms / 1.04–1.09 ms（870–904 fps）** | **2.32–2.41×** |
| `high`（桌面宽屏 1920×1200，Rail + 6 悬浮，1×） | — | **1.245 ms / 1.144 ms（803 fps）** | 远超 600 fps |

> 关键拆解：`high` 的 `draw_into`（含 6 路背景截取）从 **2.260 ms** 降至 **0.35–0.40 ms**（**~6× 加速**），`shared_out=true` 且 `shared_in=true`，全程零 GPU→CPU `Map(READ)` 停顿。

### 核心优化项

1. **Windows 中画质 `backdropFilter`（`vendor/nsh-platform-windows/src/decor/layer.rs`, `cache.rs`, `decor.rs`）**：
   - 线程级每帧复用 `BackdropScratchPool`（复用 `ID2D1Bitmap1` 与 `Scale` / `ColorMatrix` / `GaussianBlur` `ID2D1Effect`，消除每帧 COM 分配与销毁）；
   - Nyquist 安全 2 的幂次 GPU 降采样（`sigma_px ≥ 20 → 0.125×`、`≥ 10 → 0.25×`、`≥ 5 → 0.5×`）+ `D2D1_GAUSSIANBLUR_OPTIMIZATION_SPEED`；
   - 矩形与等圆角面改用 `ID2D1ImageBrush` + `FillRectangle` / `FillRoundedRectangle` 直接绘制，完全省去 `PushLayer` / `PopLayer` 中间靶面切换。
2. **Windows 高画质全链路零拷贝 D3D11 ↔ D3D12（`vendor/nsh-engine/src/shader.rs`, `shader_surfaces_windows.rs`, `vendor/nsh-platform-windows/src/gfx.rs`, `surface.rs`, `shader.rs`）**：
   - **双显卡 LUID 对齐**：`Gfx::adapter_luid()` 传给 `Renderer::open_with_luid`，确保 wgpu D3D12 与 D3D11 打开同一块 GPU（如 RTX 5060），根治双显卡笔记本共享纹理退化为 CPU 回读的问题；
   - **D3D11 → D3D12 零拷贝背景输入**：`SharedInputs` 双槽 ping-pong 共享纹理 + `CopySubresourceRegion` + `ID3D11DeviceContext4::Signal` + D3D12 `ID3D12CommandQueue::Wait` + 单三角形 alpha/边界 blit（当 `render_scale ≤ 0.6` 时顺带做免费 2×2 硬件双线性预降采样）；每帧末 `signal_drawn` 统一单次 `Flush()`；
   - **`ShaderRole::Fill` 直接圆角填充**：`shader::draw` 在 `overflow == 0` 且等圆角时同样改走 `ID2D1ImageBrush` + `FillRoundedRectangle`（零 `PushLayer`）。
3. **WGSL 玻璃折射着色器与组件架构（`src/lib/glassShader.ts`, `glassRuntime.ts`, `glass.ts`, `src/components/GlassSurface.tsx`）**：
   - **预计算 32 点黄金角 Vogel 盘**（`VOGEL_32`）：循环内零 `sqrt`/`cos`/`sin`/`exp`（每像素 96 次超越函数 → 2 次），多项式径向高斯权重 `(1 - 0.65 * r²)²`。点数由 12 提到 32 是因为核半径从 10pt 抬到 16pt 后 12 点盘出现可见颗粒（同一块正文区域方差 7.3 → 2.9）；实际采样数按档位取 **32 / 16 / 8**；有 `backdropFilter` 的平台进一步降到 **1**（见下条）；
   - **无色散**（0.21 之后删除）：原来玻璃最外缘会额外做 2 次红 / 蓝偏移采样（边缘纹理读取 72 → 14），但 1px 宽的三色彩边在深色背景上只读作色差故障；整条路径删掉后边缘读取回到模糊核本身 **32 / 16 / 8** 次（1× / 2× / 4× 档）

   **真高斯两段式**（第 13 轮）：平台有 `backdropFilter` 时，`GlassSurface` 会在着色器
   **下面**先铺一层只做 `blur()` 的兄弟节点（渲染器侧的 D2D/RenderEffect 高斯），着色器
   退化成 1 次 `sample_backdrop` + 折射位移，采样从 32 次降到 1 次，颗粒彻底消失。
   Android 窄屏的共用采图档（§17）不吃这条：那份快照是模糊前的像素。
；
   - **凸透镜向内折射 + `<Shader renderScale>`**：沿 `-sdf_round_box_normal` 向盒内折射并夹紧 UV，`maxSampleOffset = 0`（消除 2.1×–4.4× 越界扩框像素）；切回 `<Shader>`（`ShaderRole::Fill`）后，在 Android 上直接解锁**零拷贝 `TextureView` 呈现**，并通过自适应 `renderScale`（桌面 `1.0 / 0.5 / 0.35`，移动端 `0.5 / 0.35 / 0.25`）把移动端片元着色开销再降 **4×–16×**；
   - **移除 `panel` 内容卡片冗余 `backdropFilter`**：11 处 `glass("panel")` 卡片落在平滑渐变底上，保留半透明底色与液态镜面/倒角、省去逐卡背景模糊，滚动页实时模糊面从 ~20 压至 3–6 个。
4. **Android 原生背景输入管线（`vendor/nsh-platform-android/src/shader.rs`）**：
   - 跨步 64-bit `fast_backdrop_hash` 取代全缓冲区逐字节哈希（UI 线程哈希耗时降 ~16–30×）；
   - 无分支 SWAR 2×2 RGBA 降采样（复用 `backdrop_scratch`，零堆分配），对 `render_scale ≤ 0.65` 的背景输入将 `write_texture` 上传带宽与移动端 GPU L2 纹理缓存占用直接降为 **1/4**。
   - 备注：本次优化已完成 `aarch64-linux-android` NDK 交叉编译校验；当前未连接实体 Android 手机，待连机后可用 §13 的 `dumpsys gfxinfo` 命令复测真机 120–180 Hz 实测曲线。

## 16. 启动加载与渲染性能管线（移动端「打开先空白、卡住数十秒」）

**目标**：打开应用后不再先显示空白/空数据，不在启动窗口里占满主线程，本地数据尽快可操作，服务器数据在后台补齐。

### 已确认的成因（代码审查）

1. **没有加载态**：`agendaItems` 初始 `[]`，首帧把「还没加载」画成一整页空数据，只有出错才有横幅。
2. **启动链在首帧前用微任务连着跑**：`connectHost()` 在渲染中调用，原来只等一个 `Promise.resolve()`，本机读取与十几路 signal 写入都挤在绘制之前。
3. **串行瀑布 + 重复全量拉取**：`refreshFromBackend` 4 个 `await` 串行、`refreshAiState` 5 个串行；探活 `fetchAllAgendaRows` 把整份日程翻页拉完，`syncWithServer` 又拉一遍，`refreshFromBackend` 再拉一遍（每页 200 条，服务端每页都要重新读/折叠快照）。
4. **写放大**：`LocalStore` 每次 `mutate` 对整份文档 `JSON.stringify` + `Storage.setItem`（NSH 原生 `FileStorage` 把所有键存进一个 `storage.json`，每次写都整文件重写并 `fsync`）；`syncWithServer` 每推一条日程/删除/记忆/轨迹就 mutate 一次；`ResilientHostApi.listAgenda` 每个分页都 `await store.mutate`。
5. **非首屏任务抢启动资源**：设置页设备/游标（含最多 10 页消息翻页）、AI 历史/服务商/记忆、课表重投影与教务自动同步、媒体探测、版本检查都在启动瞬间发起。
6. **渲染**：`pageProps()` 每次为全部页面构造 props（12 个页面），且 `FocusImmersive` 一处 JSX 里调用了 5 次 `pageProps()`；启动期十几路 signal 更新（以及计时每秒跳动）都在反复重建全部页面 props。

### 本轮已落地

- **启动埋点** `src/lib/bootPerf.ts`：输出 `[boot] +<elapsed>ms (+<gap>ms) <name> <detail>`，相邻间隔 ≥80ms 标 `STALL`，结束时一行 `[boot] summary …`。真机用 `adb logcat` 过滤 `[boot]`。
- **启动占位** `src/components/BootSplash.tsx`：`bootSplash` 为 true 时先在原生 `<View>` 的子表达式里渲染占位；占位期间 **不构建 `AppShell`**（`{bootSplash() ? null : <AppShell …/>}`，省掉首帧全部页面 props 与整棵壳的构建），壳容器同时 `display: none`（不参与布局与绘制）；本机主数据就绪后一次性带数据建壳显示。两条实测约束写在这里：条件切换放在 `ErrorBoundary` 的 children 顶层时不会替换子树（界面会一直停在占位上），必须放在原生 View 内；也不要在壳内容外再包一层 `<View>`（会让窄屏周视图的横向拖拽失效，见 `tests/agenda-ui.test.tsx`），占位与壳保持兄弟节点。启动链改用宏任务 `deferTask` 放到首帧之后开始，意外出错也会收掉占位露出壳与错误横幅。
- **并行化**：`refreshFromBackend` 的日程/计时/今日专注/计划预览同时发出；`refreshAiState` 的会话/服务商/记忆/自动放行并行；各域失败独立降级。
- **启动去重**：探活只读第一页（1 个请求）；同步完整结束时日程直接从本机合并结果投影（`agendaRowsFromLocal`），不再第三次全量翻页；`fetchAllAgendaRows` / `pullServerAgenda` 显式 `limit=500`（服务端上限），500 条从 3 页降到 2 页、服务端快照折叠次数同步减少。
- **非首屏任务延后**：本地/远端 AI 状态、待同步摘要、设置刷新（1500ms）、计划草案/热力图/插件（下一宏任务）、课表生命周期（800ms）、媒体探测（200ms）、版本检查（1500ms）。
- **写合并与去写放大**：`LocalStore.mutate` 对「返回同一引用」的 mutator 直接跳过整库写；`syncWithServer` 每个阶段（日程/删除/记忆/轨迹/合并）只在阶段末落盘一次（推送本身按 `sync_op_id` 幂等）；`ResilientHostApi.listAgenda` 不再 await 整库写，改为 60ms 合并窗口 + 一次 flush，revision 未变不写；`FocusImmersive` 的 5 次 `pageProps()` 合为 1 次。
- **页面 props 按页惰性构造**：`App.tsx` 原来的 `pageProps()` 拆成 `pagePropBuilders`（每页一个构造器，共 13 个键），路由渲染改为 `pagePropsFor(page)` 只构造当前页面的 props；`pageProps()` 保留为仅含 getter 的惰性视图（壳的底部导航/沉浸层只读它需要的那一页）。`RoutesView` 的类型改为 `Partial<RoutesViewProps> & { route }` 以接受单页 props。效果：任意一路 signal 更新（启动各域数据、计时每秒、AI 消息等）不再重建其余 11 个页面的 props。
- **动作库索引与说明拆分（按需加载）**：`src/data/exercises.ts` 原为 820KB 单字面量（1324 条含长段中文 `instructions`）。`scripts/build-exercise-names.mjs` 改为生成两份：索引 `exercises.ts`（328KB，去掉 `instructions`）与 `src/data/exerciseInstructions.ts`（482KB，id→步骤[]），`--check` 两份都校验。新增 `src/lib/exerciseInstructions.ts`：第一次打开动作详情（`SessionPage` 的 `openDetail` / `openLibraryDetail`）才 `import()` 说明表并注入 `src/demo/session.ts` 的详情投影；`instructionsReady` signal 让详情抽屉在加载完成后刷新。已用无头探针验证 NSH 打包器把 `import()` 的模块包成 `__esmMin` 惰性初始化器（启动期不执行字面量求值）。不做定时预取（实测 480KB 解析会在训练交互中造成卡顿）。
- **回归测试** `tests/startup-perf.test.mjs`：埋点格式与长间隔；无变化不写库；8 条日程 + 1 条记忆同步的整库写 ≤5 次；`setItem` 被闸住时 `listAgenda` 仍立即返回且两页合并成一次镜像写、revision 未变不重写。
- **动作库测试** `tests/exercise-lazy.test.mjs`（索引不含 instructions、两份 id 一一对应且非空、文件体积约束、加载器按需 import 并只通知一次）与 `tests/exercise-instructions-ui.test.tsx`（真实打开详情抽屉后步骤文字出现）。
- **渲染：沉浸层收起不白算**：`FocusImmersive` 自身无状态，外层 IIFE 先判断 `immersiveLevel() === 0` 就返回 `null`；否则每秒 timer tick 都会重算整份番茄钟页 props（`pageProps().timer`，含今日记录/记录投影）并重建元素。
- **设置页刷新并行 + 启动预热减负**：`refreshSettings` 的设备列表 / 日程游标 / 会话列表 / 计时器改为并行发出（原 4 个串行 RTT）；启动后 1500ms 的后台预热改成 `refreshSettings({ light: true })` 只取设备列表，日程首页与「最多 10 页 × 500 条」的会话游标只在打开设置页（路由监听触发完整刷新）或手动刷新时才读。
- **同步推送有限并发**：`syncWithServer` 的日程/删除/记忆/轨迹推送改为 `runLimited(..., 4, ...)`，待同步条目不再逐条串行等 RTT（新增回归测试断言最大并发 2–4）。
- **分页 `limit` 兼容性修正**：第一页不再带 `limit=500` 查询参数（保持 URL 形状与旧服务端 / UI 测试桩兼容），仅当 `has_more` 且 `offset > 0` 时放大后续页到 500 条；顺带修复了 `tests/ai-dock-and-mobile-settings.test.tsx` 因 `?limit=500` 桩不匹配导致的失败。
- **首屏建壳耗时埋点 `shell-painted`**：`bootSplash.set(false)` 之后在下一个宏任务打点，用来区分「信号翻过去」与「运行时真正把带数据的壳渲染/布局完」。无头 runner 实测 `shell-visible` ≈59ms → `shell-painted` ≈90ms（差 ≈30ms，含一个宏任务时隙）。
- **窄屏日程底部切换条不再重建整页 props**：底部 `PeriodSwitch` 原先把 `pageProps().agenda` 整份 `demoAgendaProps`（日/周/月/列表全部投影）再算一遍，加上 `children()` 里路由那一遍，手机日程页每次渲染成本翻倍；现在直接取 `agendaViewFor(s, narrow())` 并内联同样的翻页/切视角/今天回调，只读所需信号。
- **课表底部导航同样改为轻量计算**：`TimetableBottomBar` 不再构建整份课表页 props，只从 `timetableDoc()` / `activeSemesterOf` / `computeCurrentWeek` / `timetableActiveExams()` 取底部条需要的周次、考试数与回调。
- **日程按天投影缓存 + 过滤结果引用稳定（大数据量首屏建壳大提速）**：`demo/agenda.ts` 的 `projected()` 增加按「条目数组引用 + 今天 + 日期」的按天缓存（上限 260 天，跨天/换数组自动失效，导出 `clearProjectedCache()`）；`App.tsx` 把 `filterAgendaItemsByPlugins(agendaItems() ?? state().items, managedPlugins())` 提升为 `computed` 的 `agendaFilteredItems`，固定数组引用，日程页 props、浏览列数据源、左栏列表三处共用，使缓存跨渲染命中。根因：一次 `demoAgendaProps` 同时构造前/当前/后三个周期，日视图周期内还调 `buildStrip` 再投影 7 天、月视图 42 格，同一批日期被反复投影上万次；而原先每次渲染 `filter` 都产新数组，缓存永远不命中。
- **大数据量启动对照（无头 runner，注入 600 条日程 + 4×6000 轨迹点 + 30 会话/300 消息 + 60 记忆的本机库）**：优化前 `local-ready` 160ms → `shell-visible` 638ms → `shell-painted` 1198ms → `boot:done` 1480ms；优化后 `local-ready` 149ms → `shell-visible` 239ms → `shell-painted` 279ms → `boot:done` 551ms。首屏建壳 478ms → 91ms，到达可绘制 1038ms → 131ms。
- **本机日程默认列表分页缓存**：`LocalHostApi.listAgenda` 在无 `from/to` 的默认全量读取时，按「记录数组引用（写入即换新数组）+ 本地日期」缓存排好序的全量 DTO，后续页只 `slice`；原来启动 `fetchAllAgendaRows` 每翻一页都把全部记录重新展开、全量排序、重新映射 DTO（600 条 3 页即 3 次），设置页读游标等后续默认读取也复用同一份。显式窗口查询（今日专注记录等）保持原样不缓存；新增 `startup-perf` 回归测试覆盖分页顺序/`has_more`、新增/删除后缓存失效、窗口查询隔离。
- **本机库读取细分埋点**：`LocalStore.load` 增加 `store:read`（`storage.getItem` 返回）与 `store:loaded`（`JSON.parse` + 校验完成）两个启动埋点，用来把本地首屏耗时分到「存储读 / 解析 / 展开转换与建壳」。
- **大数据量本机读取分解（3.17M 字符本机库，无头 runner）**：`store:read` 相隔 +17.7ms（异步 Storage 读取）、`store:loaded` 相隔 **+70.8ms（`JSON.parse` + 校验，目前本地首屏最大单项）**、`refresh:agenda` +33.9ms（展开/转换/写入界面）。
- **负向实验（已回退并改用正确方案）**：曾尝试用 JS 逐字符扫描顶层 JSON 把 `tracks` 原文切出来延迟解析；实测在 NSH 的 JS 运行时里扫描 3.1M 字符要 ~780ms（比整份 `JSON.parse` 慢一个数量级），已回退。
- **轨迹拆 sidecar Storage 键（持久化层拆库）**：`LocalStore` 现在把主文档（不含轨迹，`tracks: []`）写 `rein.local.v1`，轨迹另写 `rein.local.v1.tracks`；轨迹 JSON 未变时不重写 sidecar（避免 NSH 整文件重写）。旧版内联轨迹完全兼容（读到非空直接用，下次保存自动迁移）；`wipe()` 两个键一起删；配额降级仍先丢轨迹并移除 sidecar。新增 `LocalStore.coreSnapshot()`：不触发 sidecar 读取/解析；`LocalHostApi` 的日程/计时/计划/记忆/画像/连接器/设备/插件读方法与本地 AI 引擎全部改走 `coreSnapshot()`，只有同步、改库、读轨迹等真正需要完整快照时才 `hydrateTracks()`。
- **大数据量拆库前后对照（无头 runner，同一份 600 日程 + 4×6000 轨迹点 + 30 会话/300 消息 + 60 记忆）**：拆前主文档 3.17M 字符，`store:loaded` 间隔 70.8ms、`local-ready` 149ms、`shell-visible` 239ms、`shell-painted` 279ms；拆后主文档 397.5KB（轨迹 2.77M 字符在 sidecar 延迟加载），`store:loaded` 间隔 **7.3ms**、`local-ready` 77.9ms、`shell-visible` 169ms、`shell-painted` 210ms。首屏解析成本降约 90%；需要完整快照的后台任务（同步/改库/读轨迹）仍会在真正需要时读一次 sidecar。
- **「待同步」摘要不再触发 sidecar 解析**：主文档持久化一个轻量提示字段 `__tracks_pending`（未同步轨迹条数，每次保存按当时 tracks 重算），`LocalStore.knownPendingTracks()` 在轨迹未解析时直接返回该提示；`pendingSummary(snapshot, pendingTracks?)` 支持传入覆盖值；`refreshLocalPending(coreOnly)` 在启动后、设置页刷新、切回本机/断线回退时走 `coreSnapshot()` + 提示值，不再在首屏之后立刻 `JSON.parse` 2.77M 字符的轨迹 sidecar（本地模式下可整轮启动都不解析轨迹，直到用户真正改库/同步/看轨迹）。回归测试断言强制解析前 `knownPendingTracks()` 与 `pendingSummary` 数值正确、解析后/已同步后归零。
- **焦点日投影去掉逐条日期解析（`agenda/model.ts` 的 `projectDayItems`）**：原来循环里对每个 item 调 `occursOn`（内部 `parseDateKey`：正则 + `new Date`），`day` 偏移条目还要经 `offsetOfDate` 再解析 3 次日期；600 条日程 × 每个可见日期就是上万次日期解析。现在目标日期与基准日期在循环外只解析一次，dows/daily/workday/day 规则内联（与 `occursOn` 完全一致），`occurrenceId` 也省略了重复的 `normalizeDateKey`。
- **投影无日期解析优化前后（无头 runner，600 条日程本机库）**：`local-ready` 73.1ms → `shell-visible` 90.1ms（首屏建壳 **17ms**，上一轮同数据集为 91.3ms；更早未做缓存时为 478ms），`shell-painted` 130.6ms。
- **修掉一个让轨迹延迟加载失效的入口**：`setAgendaRows` 里在非服务器模式下会 `void refreshLocalPending()`（默认走完整 `snapshot()`），而启动读日程就会调用 `setAgendaRows` → 轨迹 sidecar 会在首屏之前被解析，延迟加载白做。改为 `refreshLocalPending(true)`（核心快照 + 轻量提示）。同时 `LocalStore.hydrateTracks` 增加启动埋点 `store:tracks-loaded`（带字符数），真机/探针可直接确认轨迹何时被解析。
- **sidecar 探针复测（600 条日程主文档 323KB + 2.77M 字符轨迹 sidecar）**：启动全程无 `store:tracks-loaded` 埋点（轨迹在本地模式启动中完全未解析）；`store:read` 9.2ms、`store:loaded` 5.6ms（`JSON.parse` 主文档）、`refresh:agenda` 33.3ms、`local-ready` 73.2ms、`shell-visible` 90.4ms（建壳 17.2ms）、`shell-painted` 130.2ms。

### 验证

- `node --test tests/startup-perf.test.mjs tests/local-mode.test.mjs tests/reconnect.test.mjs tests/server-profiles.test.mjs` 全绿（27 passed）。
- `tsc -p apps/nsh-shell/tsconfig.json`（pinned TypeScript 7.0.2）0 错误；`nsh build App.tsx` 成功；`nsh test tests/agenda-host-data.test.tsx` 2 passed。
- 无头 runner（Windows，本机模式、空数据）实测启动时间线（第 4 轮埋点，`bootPerf` 已提到第一个 import，新增 `app-body-done`）：`module-eval-done` ≈6ms、`first-render` ≈6ms、`app-body-done` ≈19–21ms（App 函数体本身约 13–15ms）、`boot:start` ≈24–28ms（首帧之后）、`refresh:agenda` ≈41–45ms、`shell-visible` ≈48–50ms；`boot:done` 的「STALL」是等待服务器连接失败（无响应/超时）的间隔，不是主线程卡顿——它发生在本地界面已可交互之后。
- UI 回归（第 2 轮补充）：`offline-full-use` 4/4、`agenda-ui` 通过、`left-pane-ui` 5/5、`timer-immersive` 4/4、`fitness-stats-ui` 3/3、`settings-real-data` 15/15、`timetable-ui` 5/5（覆盖 pageProps 惰性化后的日程/计时/统计/课表/设置/AI 页面）。顺带修正 `offline-full-use` 里过期的工具数量断言（6 → 7，本机已注册 `profile.remember`）。
- `tsc -p tsconfig.json` 0 错误、`nsh build App.tsx` 成功。
- 第 3 轮：`node --test tests/*.mjs` 418 passed / 0 failed（含新增 `exercise-lazy.test.mjs` 3 项）；`nsh test tests/exercise-instructions-ui.test.tsx` 1 passed、`library-grid-ui.test.tsx` 4 passed；`node scripts/build-exercise-names.mjs --check` 通过。
- 第 4 轮：`node --test tests/*.mjs` 420 passed / 0 failed（`startup-perf.test.mjs` 新增「同步推送有限并发」断言最大并发 2–4）；`tsc -p tsconfig.json` 0 错误；`nsh build App.tsx` 成功；UI 回归：`timer-immersive` 4/4、`ai-dock-and-mobile-settings` 3/3、`ai-control-center` 3/3、`agenda-sheet` 6/6、`settings-real-data` 15/15、`offline-full-use` 4/4。
- 第 5 轮：`tests/session-ui.test.tsx` 心率抽屉用例修正后通过（3/4；剩余长按拖拽用例偶发时序失败）；`node --test tests/*.mjs` 420 passed / 0 failed 复跑；`tsc` 0 错误；`nsh build App.tsx` 成功。
- 第 6 轮：`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` 420 passed / 0 failed；`nsh build App.tsx` 成功；UI 回归：`agenda-ui` 1/1、`agenda-narrow-views` 5/5（覆盖底部切换条的前后翻页与今天）、`exercise-instructions-ui` 1/1（采到 `shell-painted`≈90ms）。
- 第 7 轮：`tests/session-ui.test.tsx` **4/4 通过**（长按拖拽用例改为 hold 1600ms 后稳定触发）；`tests/timetable-ui.test.tsx` 5/5；`tsc` 0 错误；`node --test tests/*.mjs` 420 passed / 0 failed 复跑；`nsh build App.tsx` 成功。
- 第 8 轮：`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` 420 passed / 0 failed；`nsh build App.tsx` 成功；`tests/agenda-ui.test.tsx` 通过（日/周/月切换在投影缓存下正确）；大数据量启动对照见上（`shell-painted` 1198ms → 279ms）。
- 第 9 轮：`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` **421 passed / 0 failed**（新增本机默认列表分页缓存回归测试）；`nsh build App.tsx` 成功；`tests/offline-full-use.test.tsx` 4/4。
- 第 10 轮：`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` 421 passed / 0 failed；`nsh build App.tsx` 成功；大数据量探针复测确认回退后时间线回到 `store:loaded`≈117ms / `refresh:agenda`≈151ms。
- 第 11 轮：轨迹 sidecar 拆分落地；`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` **423 passed / 0 failed**（新增 2 个 sidecar 回归测试：核心读取不读轨迹键、重启/写入轨迹不丢、旧内联轨迹迁移、wipe 清理双键）；UI 回归 `offline-full-use` 4/4、`run-app-ui` passed。
- 第 12 轮：`knownPendingTracks` 轻量提示 + `refreshLocalPending(true)` 落地；`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` 423 passed / 0 failed；`nsh build App.tsx` 成功；`tests/offline-full-use.test.tsx` 4/4。
- 第 13 轮：`projectDayItems` 日期解析外提；`tsc -p tsconfig.json` 0 错误；`node --test tests/*.mjs` 423 passed / 0 failed；`nsh build App.tsx` 成功；`tests/agenda-ui.test.tsx` 通过（日/周/月视图投影结果一致）；600 条日程建壳 91.3ms → 17ms。
- 第 14 轮：`setAgendaRows` 改走 `refreshLocalPending(true)` 修正轨迹延迟加载被提前触发的入口；新增 `store:tracks-loaded` 埋点；`tsc` 0 错误；`node --test tests/*.mjs` 423 passed / 0 failed；`nsh build App.tsx` 成功；`tests/offline-full-use.test.tsx` 4/4；sidecar 探针确认启动全程未解析轨迹。
- `tests/session-ui.test.tsx`：心率抽屉断言已更新（无头环境无心率设备/样本，抽屉不画「本次曲线」，改为等待抽屉关闭按钮 `id:sheet-heart-close`）；「长按拖拽改顺序」用例 root cause 已定位——无头 runner 里 `app.drag(..., { hold })` 的 600/800ms 按住经常不投递 `onLongPress`（临时日志确认 `lift` 从未触发），改为 `hold: 1600` 后稳定触发并完成换位。现在 **4/4 通过**（29.6s）。
- 真机复测（待连机）：`adb logcat | grep '\[boot\]'` 看各阶段耗时与间隔；目标：启动占位 <300ms、本地主数据可操作 <1.5s、首个可交互窗口内无 ≥100ms 主线程间隔、启动 HTTP 请求显著少于改造前（探活 1 次 + 同步分页 + 同步后本地投影）。

### 仍待做（下一轮）

- 真机启动/内存基线已并入 §17.2（2026-12-16，0.20.0 / 120 Hz 真机）；Android 真机在 17:50 后已断开。
- 逐页面 / 逐交互的滚动与开合真机数据、根因、已实施的自适应材质与待复测项见 **§17**。

## 17. 逐页面 / 逐交互真机性能审计（0.20.0 · 120 Hz 目标）

> 2026-12-16。设备：Xiaomi 24069RA21C（HyperOS V816 / Android 17 / 1220×2712 @ 480 dpi /
> 120 Hz 已锁定，系统 peak/min_refresh_rate = 120）。安装包：0.20.0（versionCode 9）。
> 方法：每个场景 `am force-stop` 后冷启动到同一入口；`dumpsys gfxinfo com.gozaoo.rein.v3 reset`
> 后由 `adb shell input` 注入真实触摸（tap / swipe 240 ms），再取 `dumpsys gfxinfo … framestats`。
> 脚本与原始数据在 `.perf/`（`measure.mjs`、`ui.mjs`、`scenarios/`、`data/*.summary.json`）。
> 注意：`framestats` 的 PROFILEDATA 只保留最近 120 帧；短内容页面滑到尽头后没有新帧，
> 其「有效 fps」会被空闲间隔拉低，所以表中对这些页面标 `*` 并给出 120 Hz 节拍占比
> （帧间隔 8.35 ms 的帧数 / 总帧数）。一帧预算 = 8.33 ms（120 Hz）。

### 17.1 结论（先看这里）

| 画面档位（本机 4× 除数） | 日程-日滚动 | 课表-周滚动 | 训练会话（沉浸、无壳） |
|---|---|---|---|
| 低 · 不透明 | **116.8 fps**，UI 1.1 ms / RT 4.5 / GPU 4.5 | **116.8 fps**，UI 1.0 ms / RT 5.5 / GPU 6.7 | 119.7 fps |
| 中 · 背景模糊 | 36.9 fps，渲染线程 24.8 ms | 30.7 fps，渲染线程 34.8 ms | 同上（无玻璃面） |
| 高 · 液态玻璃（**手机当前设置**） | 34.3 fps，UI 26.8 ms | 25.6 fps，UI 38.6 ms | 同上 |

- 手机当前「画面档位 = 高 / 分辨率除数 4×」下，**除隐藏外壳的沉浸页（训练会话）外，
  所有带壳页面（日程 / 运动 / 课表 / AI / 番茄 / 设置 / 插件）的滚动与开合浮层都低于 60 fps**。
- 瓶颈**不是**页面内容，也**不是** GPU 着色器算力：同一棵树在低档下 UI 只需 1 ms、
  GPU 4–7 ms，帧间隔 118/120 稳定落在 8.35 ms 节拍上。高档把成本放在 **UI 线程**
  （每个玻璃面每帧重新采一次背景），中档放在 **渲染线程**（背景模糊）。
- 临时切到低档只是验证下限的对照，**不是**达标方案：用户明确要求**不允许降低已选的画质档位**，
  此前试过的「滚动期间临时退到不透明」自适应材质已全部撤回（§17.6）。
- 修复方向（§17.6，已编码、待真机复测）：不降档、不改成着色器，而是把「每个玻璃面每帧各自拍一张背景」
  改成「整条外壳拍 **1 张** 背景（透明 provider），原生端切给所有外壳玻璃面」。
  6–10 次 GPU 同步/回读 → 2 次（顶条 + 底条），着色器/uniforms/画质逐字不变。
- 与档位无关、低档下仍存在的小卡顿：计时页每秒 1 次 tick 单帧 **36 ms**（高档 79 ms）；
  日程详情 Sheet 开合 p90 **28–44 ms**（GPU 单帧 16–18 ms）；日程切到周视图偶发 **79 ms** 单帧。

### 17.2 冷启动（真机，高档）

- `am start -W`：TotalTime **211 ms**。
- `[boot]` 埋点：`shell-painted` ≈ **88 ms**（JS 启动到外壳首帧）；`boot:done` ≈ **360 ms**，
  其中 `boot:done` 前的间隔是等待服务器探测失败（界面已可交互，不是主线程卡顿）。
- 空载静止时 `gfxinfo` 新增帧数 = **0**：没有无意义的定时重绘。
- 模拟器（x86_64，软件 GPU，仅供对照）：`local-ready` 89 ms、`shell-visible` 223 ms、
  `shell-painted` 455 ms、`boot:done` 756 ms，无崩溃。

### 17.3 页面滚动矩阵（3 次上滑，240 ms/次，间隔 420 ms）

每格格式：**有效 fps** · 帧总耗时 p50 ms（UI / 渲染线程 / GPU p50 ms）。
`*` = 内容在 3 次滑动内到底，空闲间隔拉低了有效 fps；此时 120 Hz 节拍占比见括号。

| 页面 / 视图 | 高（手机当前） | 中 | 低 |
|---|---|---|---|
| 日程 · 日（时间轴） | 34.3 · 47.5 (26.8 / 3.1 / 3.8)，jank 31.2% | 36.9 · 58.4 (6.5 / 24.8 / 5.7)，jank 33.7% | **116.8** · 10.1 (1.1 / 4.5 / 4.5)，jank 0.18% |
| 运动 · 首页（热力图 / 本周运动 / 课程） | 46.6 · 41.2 (23.2 / 3.9 / 4.0)，jank 17.1% | — | **104.7** · 9.9 (1.2 / 3.7 / 4.9)，jank 0.17% |
| 运动 · 历史统计 | 20.7 · 45.1 (25.7 / 3.9 / 3.7)，jank 23.3% | — | **120 节拍*** · 9.2 (1.5 / 3.9 / 3.8)，116/120 帧 |
| 运动 · 全部记录 | 45.4 · 15.7 (11.0 / 1.8 / 2.8)，jank 1.6% | — | **120 节拍*** · 6.6 (1.5 / 1.9 / 3.0)，116/120 帧 |
| 课表 · 周课表（5 列 × 12 节） | 25.6 · 72.7 (38.6 / 3.5 / 4.0)，jank 16.4% | 30.7 · 80.0 (6.1 / 34.8 / 10.6)，jank 36.7% | **116.8** · 13.3 (0.95 / 5.5 / 6.7)，jank 0.18% |
| 课表 · 考试 | 46.1 · 42.5 (24.1 / 3.0 / 3.8)，jank 20.0% | — | **116.8** · 9.5 (1.2 / 3.9 / 4.4)，jank 0.19% |
| 课表 · 课程 | 30.6 · 62.5 (31.6 / 5.6 / 4.3)，jank 40.1% | — | **101.8** · 12.3 (1.0 / 5.0 / 4.4)，jank 0.17% |
| AI · 对话消息流 | 36.7 · 27.9 (17.1 / 2.5 / 3.3)，jank 3.3% | — | **120 节拍*** · 4.6 (1.3 / 1.4 / 1.7)，115/120 帧 |
| 设置 · 外观与窗口 | 49.5 · 38.8 (22.5 / 2.3 / 3.6)，jank 0.75% | — | **116.8** · 8.8 (1.3 / 3.1 / 4.4)，jank 0.16% |
| 更多 · 插件 | 42.0 · 19.1 (12.7 / 2.5 / 3.3)，jank 1.7% | — | **120 节拍*** · 8.0 (1.5 / 2.8 / 3.5)，116/120 帧 |
| 训练会话（动作库参考 / 状态板 / 编辑页） | **119.7** · 11.7 (2.2 / 5.5 / 3.9)，jank 0% | — | —（无玻璃面，档位不影响） |

补充事实：

- 训练会话（`SessionPage`）是双列虚拟化动作库 + GIF 演示动画 + 每秒计时；高档下仍 119.7 fps，
  **证明这台手机的 CPU / GPU 足以跑 120 Hz**，差距只在带壳页面的玻璃。
- 动作库滚动（会话内）与详情 Sheet 的 GIF 加载没有把帧率拉下来；沉浸页把外壳设成
  `display: none`，玻璃面不再参与合成是它跑满 120 fps 的直接原因。
- 低档下 `UI 线程` 一律约 1 ms，说明页面本身的 JS / 布局 / 录制不是瓶颈；中高档多出来的
  11–39 ms 全部来自每个玻璃面的背景采样。

### 17.4 交互矩阵（单次点击 / 开合）

格式：**总耗时 p50 / p90 ms** · UI 线程 p50 ms。高档 = 手机当前设置；低档 = 目标档位。

| 交互 | 高（当前） | 低（目标） |
|---|---|---|
| 日程：切到「周」 | 73.9 / 185.5 · UI 39.2（7.1 fps） | 18.5 / 79.2 · UI 5.2（单帧 79 ms） |
| 日程：切到「月」 | 56.5 / 168.9 · UI 42.1 | 14.2 / 17.8 · UI 3.2 |
| 日程：切到「四象限」 | 80.8 / 89.8 · UI 43.8 | 13.6 / 17.2 · UI 1.0 |
| 日程：切到「浏览」 | 68.9 / 93.4 · UI 42.6 | 10.2 / 17.8 · UI 1.4 |
| 打开日程详情 Sheet | 36.9 / 115.9 · UI 24.7（6.0 fps） | 12.0 / 31.0 · UI 1.7（GPU 单帧 p90 15.1 ms） |
| 关闭日程详情 Sheet | 75.8 / 138.2 · UI 37.0 | 21.1 / 44.0 · UI 4.2（GPU p90 17.2 ms） |
| 打开「更多」面板 | 56.3 / 84.3 · UI 30.6 | 12.4 / 34.1 · UI 3.7 |
| 关闭「更多」面板 | 76.4 / 124.7 · UI 42.4 | 11.6 / 21.1 · UI 1.5 |
| 打开 AI 控制中心 | 48.2 / 66.9 · UI 23.8（11.6 fps） | 10.4 / 18.7 · UI 1.6 |
| 番茄钟：开始专注 | 37.2 / 82.0 · UI 24.7 | 9.8 / 15.4 · UI 1.6 |
| 番茄钟：运行中每秒 tick | **79.4** · UI 65.3（1 Hz） | **35.7** · UI 8.5，GPU 单帧 p90 21.0 ms（1 Hz） |
| AI 输入条：点聚焦（系统键盘弹起） | 35.8 / 48.7 · UI 20.4（36.8 fps） | 7.4 / 9.9 · UI 1.8（83/92 帧在 120 节拍） |
| 底部 Tab：日程 → 运动 | —（未单测高档） | 10.7 / 16.5 · UI 1.2（106 fps，单帧 26 ms 级） |
| 底部 Tab：日程 → AI / 番茄 | — | 页面切换帧数太少（2 帧），p90 27 ms 级；主要是单次重建 |

要点：

- 高档把「开一个浮层」从 ~10 ms 放大到 **37–81 ms**：菜单/Sheet 是玻璃面，浮层动画期间背景每帧变化，
  每个玻璃面都要重新采背景。
- 低档下浮层的 GPU 单帧仍有 **15–18 ms**（整屏遮罩 + Sheet 合成），所以开合 p90 落在 31–44 ms；
  这是下一批值得优化的点（§17.7）。
- 番茄钟每秒 tick 在**任何档位**都会卡一下：整页重渲染 + 圆环 Canvas 重新上传，低档 35.7 ms / 高档 79.4 ms。

### 17.5 根因

1. **高档（液态玻璃）**：`GlassSurface` 在高档且支持折射时启用 `<Shader>`。Java 运行时
   （`Box.takePictures` → `Pictures.take`）在每帧绘制前**为每个读取背景的 Shader 单独**
   `HardwareRenderer.syncAndDraw()`（同步等 GPU 画完）+ `ImageReader.acquireLatestImage()`
   + 把像素经 JNI 交给 Rust（`shader.rs` `input()`：哈希 → 2×2 降采样 → 上传）。一屏
   6–10 个玻璃面（工具栏键 2–3、周期/课表底条 2–3、悬浮任务条 1–2、AI 输入条 1、
   Tab Bar + 主屏键 2）= 6–10 次 GPU 往返与回读，且滚动时背景逐帧变化，哈希无法命中。
   每多一个面约 +3.5–4.8 ms：训练会话 0 个 → 120 fps；全部记录 11.0 ms；插件 12.7 ms；
   AI 17.1 ms；外观 22.5 ms；运动首页 23.2 ms；日程 26.8 ms；课表 38.6 ms。与「GPU 4 ms」
   不矛盾：成本在 UI 线程的逐面采图/同步，不在片元着色。
2. **中档（背景模糊）**：`backdrop-filter: blur` 由系统合成器在 **渲染线程** 处理，
   同样每个玻璃面一块模糊区域：24.8–34.8 ms，GPU 也升到 5.7–10.6 ms。
3. **低档（不透明）**：无背景采样、无模糊；UI 1 ms、RT 3–5.5 ms、GPU 4–7 ms 三条流水并行，
   每帧总耗时 8–13 ms 但节拍稳定 8.35 ms（双缓冲流水线），所以有效 117–120 fps。
4. **沉浸页为什么快**：`SessionPage` 打开时外壳（Tab Bar / AI 输入条 / 工具栏 / 底栏）整体
   `display: none`，没有玻璃面要采背景；GIF 动画与计时只走普通绘制。

### 17.6 已实施的优化：外壳玻璃共用一次背景采图（provider → consumer 分发，不降档）

**先纠正方向**：2026-12-16 曾加过「滚动/惯性期间把材质临时退到不透明」的自适应材质，
被用户明确否决（不允许退化用户选的画质档位），已全部撤回（`glassRuntime.ts` 的
`glassScrolling` / `glassScrollProps`、`app.tsx` / 各页的滚动回调、`glass-scroll-quiesce` 测试）。
本节的方案不改着色器、不改 uniforms、不改档位、不改观感，只减少"每帧拍几张背景"。

前提（实测确认）：本仓库 `vendor/` 的 `nsh-platform-android` / `nsh-engine` 是
**Rust 部分在 `nsh package` 时编译进 `libnsh.so`**（真机 0.20.0 的 `libnsh.so` 里能看到
`/home/runner/work/Rein/Rein/apps/nsh-shell/vendor/nsh-platform-android/src/...` 的源码路径）；
Java 层（`Box.java` / `Pictures.java` / `classes.dex`）是 nsh 工具链的预编译件，改 `vendor/**/java`
不会进 APK。所以优化落在 JS 应用 + 可编译的 Rust 运行时上。

做法（画质档位与着色器逐字不变，只改"拍几张背景"）：

- **JS**
  - `src/lib/glassShader.ts`：新增 `GLASS_CAPTURE_PROVIDER_WGSL`（透明 Shader：读
    `sample_backdrop(uv)` 后全部 `× 0.0` 输出透明）与 `GLASS_CAPTURE_CONSUMER_MARK =
    "// nsh:capture-consumer"`；`glassRefractionPlan` 只在 `sharedBackdrop: true` 时往
    `GLASS_REFRACTION_WGSL` 末尾追加这一行注释，uniforms / renderScale / maxSampleOffset 完全相同。
  - `src/lib/glassCapture.ts`：`glassCaptureActive = platform.os === "android" &&
    windowSize().width <= NARROW_BREAK`（只对 Android 窄屏生效；宽屏/桌面走各自原路径）。
  - `src/components/GlassCaptureProvider.tsx`：透明 provider（`renderScale 0.25`、`pointerEvents: none`）。
  - `src/app.tsx`（AppShell）在窄屏挂两个 provider：
    - `glass-capture-top`：内容列第一个子节点、zIndex 5（同 z 但 DOM 在 Toolbar 前 → 画在
      顶栏键之下、`NarrowTopEdge`(z4)之上），`top 0 / 高 narrowHeadH+12`；窄屏列表屏同样一份；
    - `glass-capture-bottom`：根级、插在 `AiDock` 之前、zIndex 6、`bottom: keyboardLift()`、
      高 `bottomStackHeight() + homeBarSlot() + 48`（画在底部渐隐(z5)之后，dock / 底条 /
      悬浮任务条 / Tab Bar / 主屏键之下；键盘抬起时跟着上移）。
  - 外壳玻璃面加 `sharedBackdrop`：`Toolbar`（3 处）、`TabBar` 主胶囊 + 主屏键、`AiDock` 输入条、
    `PeriodSwitch`（3 处）、`TimetableBottomBar`（2 处）、`TaskFloatWindow`（2 处）。
    页面内容里的玻璃（设置预览卡、浏览列表等）、MorePanel、AI 附件面板、Sheet 等**不加**，
    它们仍各自拍图。
- **Rust（`vendor/nsh-platform-android`，随 APK 编译）**
  - `encode.rs`：发给 Java 的 shader `inputs` 位掩码中，带 consumer 标记的 Shader 去掉
    `Backdrop` 位 → Java `Box.takePictures()` 不再为它们 `picture(BACKDROP)`；
  - `host.rs`：`Native.shaderInput` 收到 provider 的 Backdrop 图时改调 `Shaders::provide_backdrop`；
  - `shader.rs`：按 WGSL 源里的标记区分 provider / consumer；`provide_backdrop` 用 JNI 调
    `NshView.mounter()` → `Mounter.view(id)` → `View.getLocationInWindow/getWidth/getHeight`
    取 provider 与各消费者的窗口像素矩形，从 provider 图中切出每个消费者的矩形：
    `fast_backdrop_hash_rect` 比哈希（没变就不上传）→ `downsample_2x2_rect`（`renderScale ≤ 0.65`
    时 2×2 降采样，与原 `Shaders::input` 同规则）或 `copy_rect` → `ShaderView::set_input`
    走同样的 `queue.write_texture`。消费者照常被标脏、请求自己的帧；provider 自己的输入/渲染跳过。
  - `java.rs`：缓存 `NshView.mounter()`、`Mounter.view(int)`、`View.getLocationInWindow/getWidth/getHeight`
    的 JNI method ID。
- 效果：每帧 Java 背景采图从 **6–10 次**降到 **2 次**（顶条约 0.17 MP + 底条约 0.45 MP），
  消费面的折射着色器、uniforms、画质档位一字不改。

否决/未采用的思路：滚动时降档到不透明（违反"不允许降低画质"）；滚动时缓存旧背景（观感过期）；
只合并某几个组件（仍有 4–5 次采图，UI 线程约 16 ms 仍到不了 120 fps）。

### 17.7 验证与未完成项

已验证（本机）：

- `nsh check` 通过；`node --test tests/*.mjs` 全量通过（并新增
  `tests/glass-shared-backdrop.test.mjs` 2 项：`sharedBackdrop` 只追加标记注释，着色器 /
  uniforms / renderScale / maxSampleOffset 与普通高档逐字相同；provider WGSL 读背景但输出透明）。
- `nsh test` UI/运行时回归 25 项通过：`glass-settings` 5、`glass-visual` 1、`agenda-ui` 1、
  `ai-dock-and-mobile-settings` 3、`ai-control-center` 3、`agenda-sheet` 6、
  `timer-immersive` 4（自适应回滚后 `glass-scroll-quiesce` 已删除）。
- Rust：`nsh-platform-android` 在 x86_64 与 arm64-v8a 都编译通过；
  `dist/android-x86/Rein.apk`（0.20.0）在模拟器上能安装、冷启动到日程页，无 FATAL；
  `dist/android-perf/Rein.apk` 是带本轮改动的 arm64 侧装包（`com.gozaoo.rein.v3.perf`）。
- 模拟器的限制：本机 AVD 只有软件 Vulkan（SwiftShader），高档渲染下
  `qemu-system-x86_64-headless.exe` 会不定时崩溃（Windows 应用程序日志 1000，c0000005），
  所以模拟器只能做启动/页面功能冒烟，不能作为高档帧率或稳定性证据。

待真机复测（需要把手机重新 USB 连上、解锁并保持亮屏）：

- 手机上已装的 0.20.0 证书 `32E9156A…` 与仓库发布密钥 `E1A95797…` 不同，`adb install -r` 报
  `INSTALL_FAILED_UPDATE_INCOMPATIBLE`；`adb install` 侧装 `com.gozaoo.rein.v3.perf` 会被 HyperOS
  以 `INSTALL_FAILED_USER_RESTRICTED` 拒绝（「USB 安装」未开）。
- 可行路径（已验证过）：`adb push dist/android-perf/Rein.apk /sdcard/Download/rein-perf.apk`，再
  `am start -a android.intent.action.INSTALL_PACKAGE -d file:///sdcard/Download/rein-perf.apk -t application/vnd.android.package-archive`
  走 MIUI 安装器（2026-12-16 曾用它装上 perf 包，不动原应用与数据）；更新已有 perf 包时若有确认按钮需点一下。
- 复测内容：perf 包设为「高 / 4×」，重复 §17.3 的高档滚动矩阵（日程/课表/运动/AI/设置），
  同时 `logcat | grep '\[glass\]'` 确认出现 `provider … served=N skipped=0`、且没有
  `java picture for consumer` 日志。预期高档滚动 UI 线程从 26.8–38.6 ms 降到「2 次采图 + 切图上传」
  的量级（目标 ≤ 8.33 ms → 120 fps）。
- 当前 perf/x86 包带临时 `[glass]` 日志（`shader.rs` / `host.rs`），真机验证后删除再出正式包。

尚未覆盖（设备被拿走，下一轮补测）：

- 跑步页（地图平移/缩放、开始跑步）——页面已打开确认结构，未取帧数据。
- 课程编辑页、设置其余子页（服务器连接 / 同步 / 数据与安全 / 我的与账号）、AI 控制中心其余页签
  （记忆与画像 / 自动放行 / 连接器）、营养插件（本机未激活）。
- 高 / 中档下底部 Tab 切换与动作库详情 Sheet 的帧数据（低档已测，高档按 §17.5 机制预计同量级劣化）。

下一批值得做的优化（按收益排序）：

1. **番茄钟 tick 隔离**（低档仍 36 ms/秒）：把倒计时数字与圆环 Canvas 拆成只订阅时间锚点的小组件，
   tick 时不重建整页、不重传圆环位图（或圆环用静态底图 + 进度层）。
2. **Sheet 开合**（低档 p90 31–44 ms）：整屏遮罩 alpha 动画与玻璃 Sheet 合成可合并为一层，
   或开合期间同样跳过 Sheet 背景采样；同时核对新动效（`motionRuntime`）在真机上的开合帧。
3. **周视图切换单帧 79 ms**（低档）：切换时一次重建 5 列 × 12 节全部单元格；可先只渲染可见时段或缓存上周单元格。
4. 若共用采图复测后高档滚动仍略超 8.33 ms：把顶条 provider 与底条 provider 合成 1 个根级
   provider（1 次采图而不是 2 次），或对 provider 图按区域哈希只上传变化的矩形；不要用降档 / 改观感。

### 17.8 复现

```bash
# 设备序列号默认 f924524f，可用 REIN_SERIAL 覆盖；ADB 路径可用 ADB_EXE 覆盖
node .perf/scenarios/tier-suite.mjs        # 低/中/高三档滚动对照（注意：脚本内坐标按 1220×2712 真机）
node .perf/scenarios/matrix-high.mjs       # 高档逐页面滚动矩阵
node .perf/scenarios/matrix-low.mjs        # 低档逐页面滚动矩阵
node .perf/scenarios/interactions-high.mjs # 高档交互矩阵
node .perf/scenarios/interactions-low3.mjs # 低档交互矩阵（使用无障碍树定位条目）
node .perf/measure.mjs reset               # 手动重置 gfxinfo
node .perf/measure.mjs collect my-label    # 取一份 framestats 并生成 summary
```

切换档位后务必用 `uiautomator dump` 核对 `ToggleButton` 的 `checked` 状态：
设置页从「更多」进入时先落在根列表，需再点「外观与窗口」才到档位开关；
2026-12-16 第一轮 `tier-*` 数据就是没点进子页而误测成低档，已在结果中剔除，只采用
经 `checked` 校验的 `high2-*` / `medium2-*` / `low-*` 数据。


## 18. 真机 120 Hz 全链路同效优化（Redmi Turbo 3 实测验收）

> 本节数据全部来自**真机 Xiaomi Redmi Turbo 3**（`24069RA21C` / `peridot`，序列号 `f924524f`，
> 1220×2712 @ 480 dpi / 3× scale，120 Hz，Android 17 / HyperOS）。所有灌数、安装、采样、
> `atrace` 与清数据均严格隔离在独立测试包 **`com.gozaoo.rein.v3.perf`**；真机正式包
> **`com.gozaoo.rein.v3`**（`lastUpdateTime=2026-12-29 11:48:06`）全程未触碰。
>
> 全程坚守**同效优化红线**：不降画质档位、不换材质、不改模糊半径与遮罩参数、不在滚动中关模糊。
> 经多轮真机截图目视对比（顶/底 `GradualBlur`、底栏 `PillTrack` + `今天`、`AiDock`、`TabBar` +
> 主页圆钮、顶栏圆钮外投影与液态玻璃折射）与基线观感完全一致。

### 18.1 根因定位与架构演进

最初在模拟器上验证的 `HardwareRenderer.notifyFramePending()` 方案在真机上失效——`HardwareRenderer`
未连接 Choreographer 时 `notifyFramePending()` 根本不触发帧提交，且真机高档（4× 液态玻璃）与低档
分别存在多重叠加瓶颈。通过 Redmi Turbo 3 `atrace`（`gfx view sched` + 应用级打点）逐层定位并消除
了全部 6 处根因：

1. **渐进边缘模糊合并为单 `RenderNode` + 2-pass AGSL `RenderEffect`（`ProgressiveBlur.java` / `Backdrop.java` / `Box.java`）**：
   - 基线顶/底 `GradualBlur` 各由 5 层同几何 `onlyBlurs` 切片组成，每层独立录制、独立 `RenderEffect`
     模糊并加 `saveLayer + DST_IN` 遮罩，单低档即吃掉 `rtDrawP50 = 16.63 ms / rtP50 = 36.95 ms`。
   - API 33+ 将连续同几何、同轴线性遮罩的 `onlyBlurs` 栈折叠为 **1 个 `RenderNode` + 两趟可分离 AGSL
     `RuntimeShader` `RenderEffect`**（`createChainEffect(vEffect, hEffect)` + 64×1 线性 LUT，零
     `saveLayer`/`DST_IN`）；当 `maxSigma ∈ (2.5, 5.0]`（覆盖顶/底 `GradualBlur`）时锁定整倍 `0.5×`
     降采样（`610×81` / `610×138`），配合 4 对双线性 tap（单趟最多 9 次采样 + `wp < 0.004` 早停）与
     单 `exp` 递推权重，Python 精度校验最坏平均误差 `0.28 / 255`，GPU 负载降低约 **12×**。
   - 折叠从片（`collapsedMode == 2`）在 `onPreDraw` / `draw` 走 O(1) 零分配快路径并跳过 `Decor.drawMasked`。
2. **零 `RenderThread` 争用的双路径异步共享拍图 + 缩尺直传（`Pictures.java` / `Backdrop.java` / `encode.rs` / `shader.rs`）**：
   - 替换失效的 `notifyFramePending()`：当 provider 背景裁剪区内无硬件专属视图（`WebView`/`Video`/
     `TextureView`/`SurfaceView`/动画 Drawable/分层特效）时，UI 线程用单趟裁剪遍历 `Backdrop.behindCulledSoftware`
     录制轻量软件 `Picture`，交给独立工作线程 `nsh-picture-in` 在复用 `ARGB_8888` `SwRaster` 上光栅化
     （4× 档仅 `305×64` / `305×186` px）并经池化 direct `ByteBuffer` 回投主线程 `Native.shaderInput`，
     **彻底消除主窗口与拍图之间的 RenderThread/GPU 锁竞争**；遇到硬件视图时自动无缝回退到
     `HardwareRenderer` + `FrameRenderRequest.setWaitForPresent(false).setFrameCommitCallback(...)`。
   - `encode.rs` 在 `SHADER` 挂载指令末尾追加 `captureScale` float（仅 provider 下发 `render_scale`），
     `provide_backdrop` 直接将 consumer 裁剪矩形映射到缩尺图坐标并 `copy_rect` 上传，省去 CPU 2×2 二次降采样。
     （协议一致性要求：`classes.dex` 与 `libnsh.so` 必须同包更新。）
3. **零 JNI 浮点矩形裁剪 + `TextBox` 背景显示列表缓存（`Backdrop.java` / `TextBox.java`）**：
   - `Backdrop.recordStandalone` 改为直接录制硬件 `RecordingCanvas`（消除 `Picture -> drawPicture` 双重录制），
     `drawSubtree` 改为传递局部浮点裁剪矩形 `(cL, cT, cR, cB)`（离屏子树零 `canvas.save/translate/getClipBounds`
     JNI 调用），并补齐 `Box`/`ScrollBox`/`ScrollView`/`HorizontalScrollView`/`StackBox`/`ScreenBox` 递归裁剪。
   - 应用级 trace 抓到 `Backdrop.drawLeaf` 对仅 17–39 个 `TextBox` 逐次调 `StaticLayout.draw()` 触发
     Minikin CJK 重排，每帧耗掉 4.3–5.3 ms UI CPU；为 `TextBox` 增加按需惰性缓存的背景显示列表
     （API 29+ 硬件 `RenderNode` + 不可变软件 `Picture`，在 `invalidate`/`invalidateDrawable`/`onSizeChanged`/
     `onDetachedFromWindow` 自动失效与释放），将 `BEFORE draw-VRI` 从 `3.25 ms p50 / 4.92 ms p90` 压降至 **`~1.0 ms`**。
4. **Rust 侧 Android 异步合批 Vulkan 提交与呈现（`nsh-engine/src/frames.rs` / `shader.rs`、`nsh-platform-android/src/shader.rs`）**：
   - 基线高档 UI 线程 `animation` 阶段每帧阻塞在 5.6 次同步 `vkQueuePresentKHR` + 14 次 `device.poll(Poll)`
     （`p50 = 3.74 ms`）。
   - 在 Android 上启用独立 `"nsh-shader-submit"` 提交线程，经 `try_recv()` 合批所有待提交命令为单次
     `queue.submit(cmd_bufs)` 并异步执行 `SurfaceTexture::present()` 与每批单次 `device.poll`，通过
     `Window::in_flight` 原子标志无锁防重入，并在窗口重配/销毁（`configure_window` / `show_on_window` /
     `Shaders::clear` / `delete` / `Drop`）前调用 `Renderer::flush_submissions()` 保障生命周期安全；
     UI 线程 `animation` 耗时降至 **`p50 = 0.56–0.74 ms`**（5× 下降）。
5. **解析锐利阴影 + 同极性模糊阴影合批 `drawVertices` + `TextureView` 原生轮廓裁剪（`Decor.java` / `Box.java`）**：
   - `Decor.drawSharpRingShadow` 扩展支持单轴锐利内嵌色条（如 `TimelineItem` 的 `inset 3px 0 0 <tint>`，
     剪裁区 `drawDoubleRoundRect` 无共享角锯齿边）与无圆角外细线，消除日程卡片约 **173 个 `BitmapShader` `FillRectOp`**。
   - `Decor.drawLayeredShadows` / `drawCachedShadowRange` 将玻璃面连续同极性模糊阴影层（如浅色玻璃
     `contact + ambient`）合并缓存为单 `ShadowEntry`（复用不可变 `BitmapShader`），并用单次
     `canvas.drawVertices`（全部 slice 片）+ 连续 `drawBitmap(curves)`（Skia 自动合批为单 `TextureOp`）
     替代每块玻璃 16–32 次不可合批的 `FillRectOp`，整帧 `FillRectOp` 从 **101 降至 19**。
   - `Box` 为统一圆角 `shaderTexture`（`TextureView`）配置原生硬件 `ViewOutlineProvider + setClipToOutline(true)`
     （兼容动画圆角实时同步），消除 `canvas.clipPath()` 引发的 `DrawAtlasPathOp` 路径遮罩光栅化。

### 18.2 真机温控交叉 A/B 与干净包验收结果（Redmi Turbo 3，120.00 Hz）

在同一会话、面板全程 `SurfaceFlinger renderRate=120.00 Hz`、电池温度稳定在 **34.3–34.4 °C** 下，按
**`optv6-p1 → base-p1 → optv6-p2`** 交叉顺序实测（207 条日程种子，高档除数 4；`DRAG` 为连续 1.4 s 拖拽，
`BURST` 为多轮快滑；`dp` = 相邻 `DisplayPresentTime` 差，`dp120Pct` = `< 10.5 ms` 占比，`ui` = `SyncQueued - Vsync`，
`rtDraw` = `IssueDrawCommandsStart - SyncStart`，`rt` = `SwapBuffers - SyncStart`，`gpu` = `GpuCompleted - SwapBuffers`，单位 ms）：

#### A. 同温交叉 A/B（`.perf/ab-120-final.json`）

| 档位 | 场景 | 版本（温度） | 口径 | 实测 fps | dp120Pct (%) | dpP50 / dpP90 | uiP50 / uiP90 | rtDrawP50 / rtP50 | gpuP50 |
| --- | --- | --- | --- | ---: | ---: | --- | --- | --- | ---: |
| 高 4× | 日程·日 | base-p1 (34.4°C) | BURST | 10.0 | 0.0 | 100.24 / — | 83.51 / 88.99 | 16.83 / 26.43 | 11.95 |
| 高 4× | 日程·日 | optv6-p1 (34.4°C) | BURST | **119.7** | **100.0** | **8.35 / 8.35** | **3.08 / 4.08** | **0.92 / 6.27** | 7.19 |
| 高 4× | 日程·日 | optv6-p2 (34.4°C) | BURST | **89.6** | **75.6** | **8.35 / 16.71** | **2.85 / 5.22** | **0.98 / 6.64** | 7.18 |
| 高 4× | 日程·周 | base-p1 (34.4°C) | DRAG / BURST | 2.7 / 10.3 | 0.0 / 0.0 | 91.89 / 100.24 | 78.70 / 84.44 | 11.64 / 26.35 | 15.26 |
| 高 4× | 日程·周 | optv6-p1 (34.3°C) | DRAG | **111.3** | **95.0** | **8.35 / 8.35** | **2.67 / 3.34** | **1.11 / 5.27** | 6.72 |
| 高 4× | 日程·周 | optv6-p2 (34.4°C) | DRAG | **98.2** | **81.5** | **8.35 / 16.71** | **2.60 / 3.31** | **1.14 / 5.52** | 5.89 |
| 高 4× | 运动 | base-p1 (34.4°C) | DRAG / BURST | 9.7 / 17.0 | 0.0 / 0.0 | 58.47 / 75.18 | 52.33 / 64.38 | 8.24 / 14.09 | 6.25 |
| 高 4× | 运动 | optv6-p1 (34.3°C) | DRAG / BURST | **113.1 / 119.7** | **95.8 / 100.0** | **8.35 / 8.35** | **2.74 / 3.35** | **0.82 / 4.31** | 6.55 |
| 高 4× | 运动 | optv6-p2 (34.4°C) | DRAG / BURST | **98.9 / 94.3** | **84.0 / 73.1** | **8.35 / 16.71** | **2.53 / 3.42** | **0.85 / 4.60** | 6.51 |
| 低 | 日程·日 | base-p1 (34.3°C) | DRAG / BURST | 8.2 / 26.0 | 3.6 / 0.0 | 33.41 / 41.77 | 6.37 / 9.64 | 15.43 / 33.90 | 12.11 |
| 低 | 日程·日 | optv6-p2 (34.4°C) | DRAG | **112.2** | **94.1** | **8.35 / 8.35** | **1.92 / 2.20** | **1.09 / 5.70** | 6.90 |

#### B. 干净发布版 `.perf` 包（无 `perfSeedUrl` 钩子）无干扰连续拖拽验收（高 · 液态玻璃 4×）

覆盖安装 `dist/android-perf-id/Rein.apk`（保留已种好的高档 4× 数据），确认 `SurfaceFlinger renderRate=120.00 Hz`、
logcat 零报错/零回退，三主视图热态连续 1.4 s 拖拽（无中途 `dumpsys` 锁干扰与循环 `input swipe` 进程启动间隙）实测：

| 场景（高 4×，干净 APK） | 实测 fps | dp120Pct (%) | dp60Pct (%) | dpP50 / dpP90 / dpP95 | uiP50 / uiP90 | rtDrawP50 | rtP50 | gpuP50 |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: |
| 日程·日（`agenda-day`） | **119.7** | **100.0** | **0.0** | **8.35 / 8.35 / 8.35** | **2.62 / 3.07** | **1.01** | **6.14** | **6.02** |
| 日程·周（`agenda-week`） | **119.7** | **100.0** | **0.0** | **8.35 / 8.35 / 8.35** | **2.22 / 2.62** | **1.08** | **5.39** | **5.84** |
| 运动（`fitness`） | **118.7** | **99.2** | **0.8** | **8.35 / 8.35 / 8.35** | **2.54 / 2.97** | **0.75** | **4.45** | **5.80** |

> 附注：旧 `probe-120.mjs` 采用 `for i in $(seq 1 16); do input swipe ... 200; done` 循环且在结束后取最近 120 帧，
> 每次 `input swipe` 进程启停与末次停滑会引入约 100–200 ms 静止帧间隙，因此总跨度 `fps` 会偏低（实测 `dp120Pct`
> 仍达 82.4%–99.2%）；而无干扰连续拖拽直接反映真实 120 Hz 滚动管线能力（三页全部 **99.2%–100.0% 稳锁 8.35 ms**）。

### 18.3 已知边界：页面内非 `sharedBackdrop` 玻璃仍同步采图

「更多 → 设置 → 外观与窗口」页内嵌的非 `sharedBackdrop` 预览卡片（`w=630 h=509`、`input=BACKDROP`、
`capScale=1.0`）不在顶/底 provider 条带内，仍走独立同步 `Pictures.take`（基线同样存在），与共享外壳玻璃
优化正交，未在本次强行改动。

### 18.4 正式产物与验证摘要

两份干净产物均由 `node scripts/build-android-apk.mjs` 从干净工作区产出，已通过 `apksigner verify` V2/V3 验签，
包含完全一致的 `libnsh.so`（arm64-v8a，44,335,800 B，sha256 `23cf14dce80d3a58...`）与 `classes.dex`
（90 个 Java 源文件，661,212 B，sha256 `186d254b91081f3f...`，确认不含 `perfSeedUrl`）：

- **正式包（未安装到测试真机）**：`dist/android-perf/Rein.apk`（`com.gozaoo.rein.v3`，22.1 MB，sha256 `5e046a9382ac0ad1176e8b57d7b4c681bea0cd5d1fa9cdf0ab868ad8d73870ca`）
- **独立 `.perf` 验收包**：`dist/android-perf-id/Rein.apk`（`com.gozaoo.rein.v3.perf`，22.1 MB，sha256 `140ac7bb6774f1110a9ba5368b331728570fdf0f78d50164e7928339d61596ee`）

回归检查：`node --test apps/nsh-shell/tests/android-runtime-dex.test.mjs` 通过，`typescript-7.0.2`
`tsc --noEmit -p apps/nsh-shell/tsconfig.json` 零错误，`nsh check` 通过。

## 19. 托举容器 / 容器遮罩过渡性能（无头确定性计数）

测量的是 `App.tsx` 里「运动主页 → 历史统计」的 400ms 托举容器过渡（以及课程浮层、减弱动态效果分支）。
数据来自 NSH 确定性工作量计数 `app.workCounts()`（ops / commits / mountItems / layouts / textMeasures，
与机器快慢无关），由 `apps/nsh-shell/tests/fitness-morph-perf.test.tsx` 跑出并守门。无头 runner 不做
真实 GPU 光栅，所以这里只覆盖 JS / 提交 / 布局成本，真机 GPU 合成另需按 §17 的方法实测。

### 19.1 飞行帧：只改浮层外框与透明度

400ms ≈ 24 个 60Hz 帧；不含 commit 时挂载历史统计页的那一帧：

| 指标 | 每飞行帧平均 | 单帧上限 | 整段 24 帧合计 |
|---|---|---|---|
| ops | **7.9** | ≤ 32 | ≤ 190 |
| commits | 1 | ≤ 2 | 24 |
| mountItems | **24.1** | — | ≤ 580 |
| layouts | **6.1**（峰值 12） | ≤ 24 | ≤ 150 |
| textMeasures | **0** | 0 | **0** |

- 飞行期间没有任何文字重测，也没有整页重排；每帧只更新固定定位的叠加层（外框 `left/top/width/height`、
  `borderRadius`、底色/阴影）、壳内容 `opacity` 与原生 `clipPath: inset(... round ...)` 裁切串
  （裁切是纯绘制/命中属性，不参与布局）。
- 透明度的 `rampWindow` 与几何共用平缓的 `EASE.glide`，只改 opacity 的帧不触发布局（减弱动态效果分支
  实测 `layouts = 0`）。

### 19.2 页面切换那一帧才是大头（且与动画无关）

| 场景 | ops | commits | mountItems | layouts | textMeasures |
|---|---|---|---|---|---|
| 400ms 过渡的 commit 帧（挂载历史统计页） | 1259 | 2 | 1047 | 596 | 50 |
| 减弱动态效果：立即切页的 commit 帧 | 1243 | 3 | 1040 | 593 | 50 |

两者几乎相等：页面挂载 / props 重建的成本是切页本身固有的，托举容器动画只在前后多出 24 个轻量飞行帧。
全屏浮层（「全部课程」→ `CourseListPage`）整段 400ms 过渡合计约 600 ops、26 commits、730 mountItems、
320 layouts、19 textMeasures（含列表页挂载）。裁切遮罩（`clipPath`）逐帧更新没有增加布局或文字重测。

### 19.3 减弱动态效果（140ms 原地淡入）

8 个活跃帧：每帧 ops ≈ 1.5、`layouts = 0`、`textMeasures = 0`；仅透明度提交，无几何变化。

### 19.4 纯函数 JS 成本

Node 26 微基准（`src/ui/containerMotionTokens.ts`，含 `shared` 幽灵框 + 底色混色的最重路径）：
`computeContainerFrame` 约 **0.68 µs / 帧**（≈ 147 万帧/秒），`cubicBezierAt` 约 35 ns / 次。
即使 120Hz 下跑 48 帧，整段数学计算也只有约 33 µs，相比 NSH 每帧提交成本可忽略。

### 复测

```bash
cd apps/nsh-shell
nsh test tests/fitness-morph-perf.test.tsx   # 打印并断言上面的每帧预算
nsh test tests/fitness-morph-ui.test.tsx     # 过渡行为与中间帧几何
node --test tests/container-motion.test.mjs  # 曲线/窗口平缓度单测
```

## 20. 模拟器图形性能热点分析（Android x86_64 / SwiftShader · 2027-01-01）

> 设备拿走后的替代环境：AVD `rein_api35`（`emulator-5554`，1080×2400 @ 60 Hz，API 35，软件 GPU SwiftShader）。
> 独立测试包 `com.gozaoo.rein.v3.scrollperf`（`dist/emu-scroll*/Rein.apk`，低档 / 除数 4 / 207 条日程种子），
> 不触碰 `com.gozaoo.rein.v3` 与 `.perf` 包。脚本与原始数据在 `.perf/gfx-hotspots/`。
> **口径**：`dumpsys gfxinfo` 会混入同进程多个 ViewRootImpl，页面间横向对比以 `atrace`（`gfx view sched freq`）为准；
> 模拟器是软件光栅，绝对毫秒数不代表真机，只看**热点占比与 A/B 相对变化**。

### 20.1 热点定位（`atrace` RenderThread / UI 线程）

| 场景（模拟器，滚动中） | RT `Drawing` p50 | UI `postAndWait` p50 / p90 | Skia op / 帧（主要） |
|---|---:|---:|---|
| 运动首页 | 16.39 ms | 3.49 / 18.17 ms | `CircularRRectOp` 61.7、`FillRectOp` 39.9、`AtlasTextOp` 23.3、`TextureOp` 16.0、`DrawAtlasPathOp` 14.9、`MeshOp` 14.0、`FillRRectOp` 10.6、`CircleOp` 7.2 |
| 日程·日 | 18.47 ms | 15.96 / 19.60 ms | `CircularRRectOp` 112.5、`FillRectOp` 40.0、`AtlasTextOp` 34.8、`CircleOp` 22.5、`TextureOp` 20.6、`MeshOp` 18.9、`DrawAtlasPathOp` 10.0 |
| 设置·外观与窗口 | 15.18 ms | 3.23 / 4.50 ms | `CircularRRectOp` 63.2、`FillRectOp` 33.7、`MeshOp` 23.0、`AtlasTextOp` 18.8、`TextureOp` 18.2、`DrawAtlasPathOp` 8.0 |

结论：

1. **UI 线程本身很轻**（`traversal` 扣除 `postAndWait` 后 <1 ms；`Record View#draw` p50 0.03 ms），页面内容显示列表已缓存；
   卡顿来自 `postAndWait` 等 RenderThread，而 RT 的 15–19 ms 几乎全部花在 `Drawing → flush commands / flush layers → OpsTask`
   执行 Skia 绘制命令（SwiftShader 软执行）。
2. **最大宗绘制命令是圆角矩形族**：`CircularRRectOp` + `FillRRectOp` + `DrawAtlasPathOp` + `PathStencilCoverOp`
   在模拟器运动页合计约 90 条/帧；其中大量来自 `boxShadow: 0 0 0 0.5px` / `inset 0 0 0 0.5px`
   的「零模糊圆角环」——`Decor.drawSharpRingShadow` 原先用 `drawDoubleRoundRect`（outer − inner），
   在 HWUI 上会拆成多条圆角/路径裁剪 op。
3. 真机同口径交叉核对（`.perf/optv6-high.trace`，Redmi Turbo 3，高档）：RT `Drawing` p50 8.25 ms（已贴近 120 Hz 8.33 ms 预算）、
   `flush` p50 1.29 / p90 3.73 ms；op 排名一致：`CircularRRectOp` 167.0/帧（300.3 ms）、`FillRectOp` 40.0（164.1 ms）、
   `AtlasTextOp` 56.9（150.8 ms）、`TextureOp` 32.1（89.9 ms）、`CircleOp` 33.3（59.4 ms）、`MeshOp` 16.1（51.7 ms）、
   `DrawAtlasPathOp` 10.0（22.1 ms）。说明**削减圆角环 op 数在真机上同样落在 RT 关键路径上**。

### 20.2 已实施同效优化：零模糊圆角环 → 单次描边 `drawRoundRect`

`vendor/nsh-platform-android/java/com/longbridge/nsh/Decor.java` 的 `drawSharpRingShadow`：

- 外扩环（`dx=dy=0, spread>0`）：`outer` 是 `base` 外扩 `spread`、半径 `r+spread`，`inner` 是 `base`、半径 `r`；
  `outer − inner` 几何上就是一条宽 `spread` 的圆角描边（中心线取内外中线：矩形各边内缩 `spread/2`、半径 `(outerR+innerR)/2`）。
  改用 `Paint.Style.STROKE` + `drawRoundRect`，覆盖区域与 `drawDoubleRoundRect` 逐点重合；inset 环同理
  （`spread > 圆角半径` 时内圆角被夹到 0，不再是等距环，保留旧 `drawDoubleRoundRect` 回退）。
- 不改颜色、圆角、粗细、阴影参数、画质档位；布局零变化。

A/B（模拟器运动首页，`atrace` 6 s，前后同脚本同数据）：

| 指标（每帧） | 优化前 | 优化后 | 变化 |
|---|---:|---:|---:|
| RT `Drawing` p50 / p90 | 16.39 / 20.35 ms | **15.63 / 18.07 ms** | −0.76 / −2.28 ms |
| RT `DrawFrames` p50 | 17.14 ms | **16.28 ms** | −0.86 ms |
| UI `postAndWait` p50 / p90（总等待） | 3.49 / 18.17 ms（2066.7 ms） | **5.34 / 7.60 ms（1551.5 ms）** | p90 −10.6 ms，总等待 −25% |
| `CircularRRectOp` | 61.7 | **35.0** | **−43%** |
| `DrawAtlasPathOp` | 14.9 | **0.3** | **−98%** |
| `FillRRectOp` | 10.6 | **4.4** | −58% |
| `PathStencilCoverOp` | 3.5 | **0.3** | −91% |
| `TextureOp` | 16.0 | 34.2 | +18.2（描边环改走纹理描边 op） |
| `glVertexAttribPointerOffset encode` | 258.7 | **192.8** | −26% |
| `glVertexAttribDivisor encode` | 52.3 | **5.2** | −90% |
| `glUseProgram encode` | 91.0 | **76.4** | −16% |

- `gfxinfo` 辅助口径（同一脚本 8 次往返滑动）：运动页有效 fps 44.1 → **54.1**，总帧耗时 p50 37.96 → **25.11 ms**；
  注意该项受多 ViewRoot 干扰，仅作旁证。
- 视觉一致性：静止截图逐像素对比（`base0-fitness.png` vs `var-fitness.png`），2,592,000 像素中 3,211 个有差异（0.12%，
  均在发丝环/圆角抗锯齿边缘，最大差 93；同版本二次截图噪声为 423 px、最大差 150）；局部放大目视无差异。

### 20.3 复测

```bash
# 独立测试包（x86_64），AVD rein_api35 已启动时：
node scripts/build-android-apk.mjs --abi x86_64 --out dist/emu-scroll-ab --id com.gozaoo.rein.v3.scrollperf
adb -s emulator-5554 install -r dist/emu-scroll-ab/Rein.apk
REIN_SERIAL=emulator-5554 REIN_PKG=com.gozaoo.rein.v3.scrollperf node .perf/gfx-hotspots/run.mjs fitness agenda-day
REIN_SERIAL=emulator-5554 REIN_PKG=com.gozaoo.rein.v3.scrollperf node .perf/gfx-hotspots/trace.mjs fitness 6
python .perf/gfx-hotspots/analyze_trace.py .perf/gfx-hotspots/data/fitness.trace.txt <pid> top
```

原始产物：`.perf/gfx-hotspots/data/`（`base-*` 为优化前 trace/截图，`fitness.trace.txt` 为优化后）；
`analyze_trace.py` 输出各线程 self time 与 op/帧统计；`shot.mjs` 做静止截图对比；`ov-sheet.png` 为模拟器上
Android JS 驱动滚动（`scrollable={false}` + `jsWheel`）从运动页滚动到底部并回弹的录屏抽帧验证。

### 20.4 后续可继续挖的方向（按模拟器 trace 收益排序）

1. `FillRectOp`（34–40/帧，全页面几乎恒定）与 `MeshOp`/`TextureOp` 阴影缓存组：来自外壳/浮动玻璃的缓存阴影切片与角贴图，
   下一步可把「同半径/同阴影的外壳面」合并为共享的环形几何或一次多实例绘制，减少每面 1 MeshOp + 2–4 TextureOp。
2. `AtlasTextOp`（19–57/帧）：高密度文字页可评估同段落相邻 Text 合并成单 TextBox 以减少字形 op 数（需保证换行/可访问性不变）。
3. 真机复测：手机连回后用 `dist/emu-scroll-ab` 同版本源码出 arm64 包，在高档 4× 下按 §18.2 口径重跑
   `agenda-day` / `fitness`，确认 `CircularRRectOp`/`DrawAtlasPathOp` 下降对 RT `Drawing`（8.25 ms 预算边缘）的实际余量。

### 20.5 真机复测（Redmi Turbo 3 · 120 Hz · 手机连回后）

- 安装：`com.gozaoo.rein.v3.perf` 覆盖安装 `dist/android-perf-scroll/Rein.apk`（arm64-v8a，含最新滚动系统 + 圆角环描边优化；
  `lastUpdateTime 2027-01-01 18:17:25`）。正式包 `com.gozaoo.rein.v3` 仍为 12-29 旧构建（旧证书 `32E9…` 与发布密钥 `E1A9…` 不一致，未动用户数据）。
- 功能：`verify-scroll-phone.mjs` 录屏抽帧（`data/ov-phone-sheet.png`）确认运动页从计算小工具区上甩到底部出现超伸位移并回弹。
- 帧耗时（同一 `run.mjs` 口径，4 次往返滑动，`framestats` 120 帧，高档 4×）：

| 场景（真机 120 Hz） | 有效 fps | 总帧耗时 p50 / p90 | UI p50 / p90 | RT `IssueDraw` p50 | RT 总 p50 | GPU p50 |
|---|---:|---:|---:|---:|---:|---:|
| 运动 | **119.7** | 11.21 / 12.24 ms | **1.65 / 2.48 ms** | 0.84 ms | 4.62 ms | **4.48 ms** |
| 日程·日 | **118.7** | 14.93 / 17.91 ms | **1.94 / 2.46 ms** | 0.93 ms | 6.79 ms | **5.60 ms** |
| 日程·周 | **118.7** | 15.18 / 18.07 ms | **2.15 / 2.67 ms** | 1.02 ms | 6.50 ms | **6.17 ms** |
| 设置·外观与窗口 | **119.7** | 14.47 / 15.16 ms | **1.87 / 2.29 ms** | 0.95 ms | 6.76 ms | **5.53 ms** |

对照 §18.2 干净版（原生滚动、圆角环优化前，同设备同口径）：运动 UI p50 2.54→**1.65 ms**、GPU p50 5.80→**4.48 ms**、
有效 fps 118.7→**119.7**；日程·日 UI p50 2.62→**1.94 ms**、GPU 6.02→**5.60 ms**。说明 JS 全权驱动的 Android 滚动
没有拖慢 120 Hz 管线，圆角环描边优化在真机上也落到 GPU/UI 余量上；三主页面稳定 120 Hz 节拍。
