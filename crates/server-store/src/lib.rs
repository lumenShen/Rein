//! # 服务端持久化后端
//!
//! 把 [`rein_server_core`] 的六个端口（定序、幂等、事件、outbox、revision、会话归属）
//! 实现到一个**可重启**的 SQLite 文件上。
//!
//! 与 `rein_server_sync` 的关系：那是一个进程内内存实现，用来跑单测与本地开发；
//! 本 crate 是同一组端口的持久化实现，用来回答「进程重启后序号、幂等记录、会话归属
//! 是否还在」这个问题。两者实现同一组 trait，`CommandService` 不需要知道用的是哪个。
//!
//! 边界：
//! - 本 crate 只做存储，不做网络、不做业务规则；
//! - 事务边界必须落在端口方法内部（调用方没有 `UnitOfWork` 可用，这一点在实现里
//!   用 `BEGIN IMMEDIATE` 保证，而不是把事务交给上层拼接）；
//! - 不信任调用方传入的 `seq`：定序必须由本 crate 的 `Sequencer` 在事务内分配。
//!
//! ## 崩溃点：为什么流里会合法地出现“序号空洞”
//!
//! [`rein_server_core::CommandService::submit`] 是**分步**调用端口的，顺序固定：
//!
//! ```text
//! next_seq → append（含 revision 推进）→ enqueue → record
//! ```
//!
//! 每一步都是独立提交的短事务（这是端口 trait 的形状决定的：`Sequencer` 与 `EventSink`
//! 是两次调用，调用方无法让它们共用一个事务）。因此在任意两步之间崩溃都会留下中间态，
//! 最典型的是**已分配序号但事件未写入**：`streams.last_seq` 前进了，`events` 里没有那一行。
//!
//! 本 crate 的立场：
//!
//! 1. **事件表是唯一真相**。空洞不会被“补齐”成假事件，也不会被静默跳过：
//!    补发（[`ServerStore::replay`]）逐条校验 `seq == 前一条 + 1`，一旦发现缺号就返回
//!    [`ReplayOutcome::SnapshotRequired`]（原因 [`ReplayGapReason::Trimmed`]），
//!    与内存实现完全一致。**不能**把“有洞的一批”配上“看起来已追平”的 cursor 发出去，
//!    客户端按 `seq == cursor + 1` 逐条应用时必然判 `Gap`，而服务端已经宣称补到了更远处。
//! 2. [`ServerStore::gaps`] 提供运维诊断：直接列出缺失序号，便于判断是“崩溃留下的洞”
//!    还是“数据被外部改动”。
//! 3. 正确的解法是 `UnitOfWork`（把 `next_seq` / `append` / `enqueue` / `record` 收进
//!    一次提交），**本 crate 尚未实现**：`CommandPorts` 里没有事务对象这个概念，
//!    而把事务藏在 `Sequencer::next_seq` 里一直持有到 `record` 结束，等于让一个端口
//!    隐式拥有跨四个端口的事务生命周期，会在“调用方少调一步”时静默留下未提交事务。
//!    在 `UnitOfWork` 落地之前，本 crate 不假装写路径是原子的。
//!
//! 为什么 `next_seq` 仍然必须在**自己的**事务内：即使整条命令不是原子提交，
//! 序号分配本身也不能两个调用方拿到同一个号。`BEGIN IMMEDIATE` → 读 `streams.last_seq`
//! （缺省 0）→ `+1` → upsert → 提交，把“读-改-写”放进一个写事务，
//! 并发的第二个连接会被 SQLite 的写锁挡在事务外，而不是并行读到同一个旧值。
//!
//! ## 保留窗口：裁剪未实现，`ReplayWindow` 恒为完整历史
//!
//! [`ReplayWindow`] 的两个方法按规范 4.5 的语义实现，但**保留窗口裁剪没有实现**：
//! `retained_from` 恒为 `1`（从未淘汰任何事件），`high_water` 读 `streams.last_seq`。
//! 也就是说本 crate 目前永远可以给出完整历史。将来接入裁剪（`trim_stream`）时必须同时
//! 实现 `retained_from` 的真实水位，否则被裁掉的事件会被当成“窗口内”的事件补发出去。
//!
//! ## outbox 重启后允许为空
//!
//! `outbox` 是**扇出缓冲**，不是账本：权威数据永远在 `events` 里，客户端断线后靠
//! `cursor` 补发恢复（[`ServerStore::replay`]），不依赖在线推送是否曾入队。
//! 因此“重启后 outbox 是空的”是合法状态——只要事件还在，客户端就能补齐；
//! 反过来，把 outbox 当唯一投递记录才会在崩溃后永久丢事件。表仍然建好并正确实现
//! （[`OutboxQueue::enqueue`] / [`ServerStore::drain_outbox`] / [`ServerStore::outbox_len`]），
//! 供同进程的发布器使用；重复入队按幂等处理（至少一次投递，发布器按
//! `(account, stream, seq)` 去重）。
//!
//! ## 会话列表：为什么需要一张独立索引表
//!
//! `GET /v1/conversations` 要回答“这个账号有哪些会话、按最近活动怎么排”。服务端**没有**
//! 枚举流的接口：`events` / `streams` 都按 `(account_id, stream_id)` 索引，
//! `SELECT DISTINCT stream_id` 是全表扫描；而且空会话（刚建、还没发消息）在事件表里
//! 根本不存在。因此 v2 增加了 [`MIGRATIONS`] 里的 `conversation_index` 表，由
//! [`ServerStore::upsert_conversation`] 在“建会话”与“消息已接受”两个时点写入，
//! 由 [`ServerStore::list_conversations`] 按 `updated_at` 倒序读出。
//!
//! 它的名字**不是** `conversations`：v1 的 `conversations` 是归属表
//! （`conversation_id` 全局唯一 → `account_id`），是写路径的授权依据，两者不变式不同，
//! 不能合并（理由见 `schema::MIGRATION_V2_SQL` 的文档）。
//!
//! 索引是**派生视图**而不是事实：权威内容仍是 `conv:` 流里的事件。索引写失败不会被
//! 回滚成“消息写入失败”（消息已经落库，且幂等重放不会再推进索引），调用方只记录错误、
//! 照常返回消息 ACK；列表排序可能暂时落后，但绝不会丢消息。
//!
//! ## 投影表：把「每次读写都重放整条流」变成一次查询
//!
//! v3 增加了 `agenda_projection` / `timer_projection` 两张表：日程与番茄钟的**当前状态**
//! 直接落库，写路径在事件同一事务里 upsert（[`ServerStore::append_event`] 调用
//! `crate::projection::apply_event`），迁移 v3 时从 `events` 回填（同一事务）。
//! 读路径（`GET /v1/agenda`、`GET /v1/timer`）与日程写端点的 revision 计算因此从
//! O(事件数) 降到 O(条目数)/O(log n)。
//!
//! 三条不变式，改动时必须同时守住：
//!
//! 1. **投影是派生视图**。事件是唯一真相；投影读不懂的载荷不会阻断写入，也不会让迁移
//!    失败——只记 `warn!` 并跳过（写路径）/计数（迁移）。
//! 2. **投影要么完整、要么不用**。读路径先比较 `MAX(agenda_projection.seq)` 与
//!    `streams.last_seq`（番茄钟是单行 `seq`），不相等就回退折叠；绝不返回「看起来完整、
//!    实际缺条目」的快照。
//! 3. **同事务**。事件与投影、DDL 与回填都在各自的事务里，崩溃不会留下半成品。
//!
//! ## 事务与线程模型
//!
//! 内部是 `std::sync::Mutex<rusqlite::Connection>`（与 `rein-storage-sqlite` 同一形状），
//! 接口保持同步；调用方负责把数据库操作放到异步运行时的阻塞线程池里。
//! 跨进程并发依赖 SQLite 自身：每个写方法都用 `BEGIN IMMEDIATE` 拿写锁，
//! 并用 5 秒 busy timeout 吸收短时争抢。
//!
//! ## 表结构
//!
//! 见 `crate::schema` 的模块文档：那里逐条说明了与“最小表”草图的差异（`events` 的补充列、
//! `event_id` 的派生规则、幂等表主键为什么必须带 `device_id`）。
//!
//! ## 与 `rein_server_sync` 的类型重复
//!
//! [`ReplayOutcome`] / [`ReplayGapReason`] 在本 crate 里重复定义了一份：分层依赖表不允许
//! `rein-server-store → rein-server-sync`。两者字段与语义 1:1 对应，装配层负责映射，
//! 改动必须同时改两边。

#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

// 本 crate 曾经是单个 1691 行的 `lib.rs`（其中 `impl ServerStore` 一块就有 1270 行），
// 按职责拆开后，语言层面仍从 crate 根导出，其他 crate 的路径不变。
mod codec;
mod error;
mod projection;
mod replay;
mod schema;

mod imports;

mod account_delete;
mod consts;
mod internal;
mod ports_read;
mod ports_write;
mod rows;
mod store;
mod store_account_delete;
mod store_conversations;
mod store_core;
mod store_events;
mod store_idempotency;
mod store_outbox;
mod store_projection_reads;
mod store_replay;

pub use error::{RegistrationError, StoreError};
pub use projection::{BackfillReport, ProjectedAgendaItem, ProjectedTimer};
pub use replay::{MAX_REPLAY_LIMIT, MIN_REPLAY_LIMIT, ReplayGapReason, ReplayOutcome};
pub use schema::{MIGRATIONS, Migration, MigrationBackfill};

pub use store::ServerStore;

pub use account_delete::*;
pub use consts::*;
pub use rows::*;
