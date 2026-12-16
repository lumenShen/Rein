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
   `sample_backdrop`、不回读子节点 `sample_content`）则按除数切到 24 / 16 / 10 次采样
   （单 pass 有效模糊半径收敛至 `[2, 14]` 点，平坦中段仅 1 次读取、不重复采 R/B 色散）。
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
   - **预计算 12-tap 黄金角 Vogel 盘**（`VOGEL_12`）：循环内零 `sqrt`/`cos`/`sin`/`exp`（每像素 96 次超越函数 → 2 次），多项式径向高斯权重 `(1 - 0.65 * r²)²`；
   - **解耦边缘双采样色散**：仅在玻璃最外缘额外做 2 次红/蓝偏移采样，边缘纹理读取从 **72 → 14**（2× 档 10、4× 档 7）；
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

- 真机测量基线并补进本节（Android 真机当前未连接；Windows 上已有 `nsh` 可跑构建与测试）。
- 继续找启动/渲染热点（例如左侧列表/工具栏在每次 state 变化时的重算、首次建壳时间）。
