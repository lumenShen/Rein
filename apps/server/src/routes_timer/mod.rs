//! 番茄钟的 HTTP 读写端点（`GET /v1/timer`、`POST /v1/timer`）。
//!
//! # 为什么需要这两个端点
//!
//! `timer:` 流上的 `timer.changed` 事件此前只有 WebSocket 入口：NSH 壳只提供 HTTP
//! `fetch`、没有 WebSocket，于是番茄钟在壳里完全是本地演示——状态不进服务端，换一台
//! 设备就看不到「还剩多久」。这两个端点把同一条写路径（[`rein_server_core::CommandService::submit`]）
//! 与同一条读路径（`Backend::replay_page`）暴露给 HTTP，不新增第二份状态。
//!
//! # `timer.changed` 载荷是**完整快照**
//!
//! 客户端 outbox 写入的形状是操作后的完整 [`TimerDoc`] 快照（见
//! `crates/client-core/src/timer.rs` 的 `TimerService::submit`），投影侧
//! `crates/storage-sqlite` 的 `parse_timer_payload` 也按「裸快照，其次 `{"doc": ...}` 包装」
//! 解析。本端点沿用同一份领域 serde 定义：写出去的是 `serde_json::to_value(&doc)`，
//! 读进来的先试裸快照、再试 `{"doc": ...}`。这样「服务端折叠」与「客户端自己投影」不会
//! 给出两份互相矛盾的状态——折叠规则只能有一份，改动必须同时改客户端实现。
//!
//! # 为什么 `remaining_ms` / `server_now_ms` 由服务端算
//!
//! 客户端时钟不可信：本地时间可能被用户改、可能因时区/休眠漂移。倒计时的唯一权威锚点是
//! 服务端的 `ends_at_server_ms`（由服务端收到命令时的时刻 + 阶段时长算出），因此
//! 「还剩多少」只能由服务端用**自己的**当前时刻求差。客户端拿到 `server_now_ms` 与
//! `remaining_ms` 两个数，就能用本地单调时钟做平滑显示，而不必信任墙钟。
//!
//! # 为什么空流返回 idle 而不是 404
//!
//! 一个还没用过番茄钟的账号，「空闲」就是它的**正确状态**，不是「资源不存在」。返回 404
//! 会让壳为「第一次启动番茄钟」写一条与本状态无关的特殊分支，也会逼调用方区分
//! 「从没开始过」与「开始后重置过」——这两者对用户是同一件事。因此空流折叠成
//! [`TimerDoc::new`]（`status: "idle"`、`revision: 0`、`cursor: 0`），响应形状与真实状态
//! 完全一致。
//!
//! # 为什么读当前状态与写事件必须在同一把写锁内
//!
//! 命令是**基于当前状态**的语义迁移：`pause` 只在 running 下合法，`start` 会重置循环计数。
//! 如果先读（折叠）再加锁写，两个并发的 `start` 会都读到 `idle`、各自算出 `revision = 1`
//! 并各写一条 `timer.changed`——流里于是出现两条「同一个 revision、不同锚点」的事件，
//! 客户端按 revision 去重时会丢掉其中一条，而它可能正是自己刚发的那条。
//! 因此 [`submit_timer`] 在 `state.command` 的锁内完成「折叠 → 应用 → `submit`」三件事。
//!
//! # 写入口的校验顺序（不可交换）
//!
//! 解析并校验命令 → 幂等键 → 限流 → 折叠并应用 → `submit`：
//!
//! - **校验早于限流**：400 是请求本身要修，不该消耗账号的写配额；
//! - **限流早于 `submit`**：`submit` 的第一步就是分配 `seq`，之后再拒绝会在流里留下
//!   客户端永远无法应用的空洞（见 [`AppState::write_limiter`]）；
//! - **折叠与应用都在锁内**：见上一节；被拒绝的迁移（409）与非法配置（400）都在
//!   `submit` 之前返回，因此**不写事件**。
//!
//! # 为什么 `expected_revision` 传 `None`
//!
//! [`rein_server_core::Submission::expected_revision`] 是「客户端看到的文档版本」的乐观
//! 并发控制。HTTP 客户端不提交文档，服务器自己折叠出的当前版本必然就是最新的，
//! 用客户端自报的 revision 反而会让一次合法的重试被判成冲突。冲突判定在这里由
//! 「当前状态 + 命令」决定（非法迁移 409），不靠 revision 比较。
//!
//! # 幂等
//!
//! `idempotency-key` 与 WS 的 `op_id` 同义：同一个键重发必须拿回首次的 `seq` 与状态，
//! 且不产生第二条事件。首次语义由 `IdempotencyStore` 里的载荷体现——重放时原样复用首次
//! 载荷，让 `submit` 的请求指纹命中并返回 [`AckStatus::Duplicate`]。
//!
//! 请求体是**命令**而不是快照：服务端每次都会按当前状态重新计算锚点，所以「同一键、
//! 不同命令」无法用请求体逐字段比较（首次载荷是快照，本次请求是命令）。幂等键的契约是
//! 「这一次操作」，同键即同操作；若该键记录在别的流/别的种类上，则按
//! `DUPLICATE_OP`（409）如实拒绝，绝不把别人的结果冒充成本次的结果。
//!
//! # 投影优先：读路径从 O(事件数) 降到 O(1)
//!
//! `GET /v1/timer` 先查 `timer_projection`（v3 迁移建的派生表，写路径在同一事务里维护）。
//! 只有投影的 `seq` 追平 `timer:main` 的流高水位时才直接用；落后、为空而流非空、行损坏或
//! 后端没有投影表（内存后端）时回退到整条流折叠——判据与告警在
//! [`crate::backend::Backend::timer_projection`]。
//!
//! 回退不是保守，而是正确性要求：落后的投影与完整的投影在响应里长得一模一样，照用就会
//! 返回「看起来完整、实际是旧状态」的番茄钟，用户会看到「还剩 20 分钟」而实际早已结束。
//! 宁可慢，不可错。
//!
//! # `source` 是内部诊断字段
//!
//! 响应里带 `"source": "projection" | "fold"`，说明这次读走的是哪条路径。**它不是协议
//! 契约**：两条路径的 `revision` / `status` / `cursor` / `corrupt_events` 完全等价，
//! 调用方不得依赖它做业务分支；它只服务运维（投影是否在生效）与测试（回退是否真的发生）。
//!
//! # 专注历史：结束一个专注段时写一条日程记录
//!
//! `timer:main` 只保存**当前**状态：一段专注结束之后，它就从流里消失了。壳的「今日记录」
//! 因此没有真实来源，只能靠演示数据——而假数据比空白更糟（用户会以为自己以前的记录丢了）。
//! 本端点在**结束一个专注段**的命令上追加一条 `agenda.item_upserted` 到
//! `agenda:<当前账号>` 流，让番茄钟历史成为日程主轴的一部分：
//!
//! - 触发命令：`skip` 与 `complete`（后者是前者的同义词，只是要求当前确实有进行中的阶段）。
//!   两者都表示「结束当前阶段、进入下一阶段」；`reset` / `start` 是**丢弃**当前会话，不记录；
//! - 只在结束的是**专注段**时记录：休息段结束没有「专注历史」可写；
//! - 标题取**实际 elapsed**（不是配置时长）：跑满的写 `专注 25 分钟`，中途跳过的写
//!   `专注 3 分钟（中止）`——用户确实专注了那几分钟，抹掉它等于篡改历史；
//! - 短于 [`MIN_RECORDED_FOCUS_MS`] 的段不记录：误点两下不产生「专注 1 分钟」的噪声；
//! - `start_at_utc` / `end_at_utc` 是该段的真实起止（跑满的段以 `ends_at_server_ms` 收尾，
//!   而不是用户点按钮的时刻），暂停过的段按「计划时长 − 冻结剩余」计；
//! - `source_plugin = "rein.focus"`，`source_entity_id = focus:timer:main:<started_at_ms>`：
//!   后者由该段的起点派生，**同一段永远得到同一个键**，这是幂等的第一道保险。
//!
//! ## 幂等
//!
//! 第二道保险是 `idempotency-key`：重放同一条命令时本端点走 `AckStatus::Duplicate` 分支，
//! 不再追加日程事件。第三道是「一段专注只能结束一次」：结束之后 `mode` 已经是休息，
//! 再来一次 `skip` 结束的是休息段，按上面的规则不记录。
//!
//! 日程事件在**同一把写锁内**、番茄钟事件被接受之后追加：两段写入不会交错，日程条目也
//! 一定能看到与之对应的 `timer.changed`。若日程写入失败（后端故障），番茄钟状态已经落库，
//! 本端点记 `error` 审计日志并**照常返回 200**——把一次成功的阶段切换报成失败只会让客户端
//! 重试一条此刻已非法的命令（`skip` 在休息段上是合法的，但重试会结束休息），并不能补回
//! 那条记录。缺失的记录只影响历史展示，返回错误会让用户丢掉当前状态的正确反馈。
//!
//! ## `complete` 为什么是别名而不是新命令
//!
//! `TimerCommand`（`crates/domain`）没有「完成」这一支，也不该为了记录历史新增一支：
//! 是否「完成」由实际 elapsed 决定，与客户端按哪个按钮无关。`complete` 因此被解析成
//! `skip`，只在 `idle` 下额外拒绝（没有阶段可完成，`skip` 在那里是「开始专注」）。

#![allow(unused_imports)]

pub(crate) use std::sync::{Arc, PoisonError};

pub(crate) use axum::Json;
pub(crate) use axum::extract::State;
pub(crate) use axum::http::{HeaderMap, StatusCode};
pub(crate) use axum::response::{IntoResponse, Response};
pub(crate) use rein_domain::DomainError;
pub(crate) use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
pub(crate) use rein_domain::ids::{AccountId, DeviceId, EntityId, OpId, PluginId, StreamId};
pub(crate) use rein_domain::time::Timestamp;
pub(crate) use rein_domain::timer::{TimerCommand, TimerConfig, TimerDoc, TimerMode, TimerStatus};
pub(crate) use rein_protocol::event::{AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
pub(crate) use rein_protocol::{Ack, AckStatus, ErrorCode, EventEnvelope};
pub(crate) use rein_server_core::{
    CommandContext, CommandService, IdempotencyStore, ServerError as CoreServerError, Submission,
};
pub(crate) use rein_server_store::StoreError;
pub(crate) use serde_json::{Value, json};

pub(crate) use crate::backend::{BackendError, ProjectionView, TimerProjectionView};
pub(crate) use crate::metrics::CommandOutcome;
pub(crate) use crate::routes_conv::{AccountAuth, invalid_request};
pub(crate) use crate::routes_messages::IDEMPOTENCY_KEY_HEADER;
pub(crate) use crate::{AppState, Backend, REPLAY_PAGE_LIMIT, ReplayGap, ReplayResult};
// 本文件原来是 1390 行的单文件端点实现，按“解析 / 折叠 / 提交 / 专注记录 / 响应”拆成子模块。

mod consts;
mod focus;
mod fold;
mod handler;
mod parse;
mod plan;
mod response;
mod submit;

// 路由只直接用到三个处理函数，其余仍是模块内部实现。
pub(crate) use handler::{change_timer, get_timer};
pub(crate) use plan::plan_focus;
