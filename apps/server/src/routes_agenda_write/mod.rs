//! 日程的 HTTP 写端点（`POST /v1/agenda`、`DELETE /v1/agenda/{item_id}`）。
//!
//! # 为什么需要写入口
//!
//! `GET /v1/agenda` 让只有 `fetch`、没有 WebSocket 的运行时（NSH 壳）能读到折叠后的当前
//! 日程；但写入此前只有 WS 的 `ClientFrame::Command`，于是同一个用户「能看不能改」。这两个
//! 端点只是**同一套写路径的另一个入口**：仍然经 [`rein_server_core::CommandService::submit`]
//! （命令策略、幂等、按流定序、`seq` 分配都只有那一处实现），不碰存储、不另造事件。
//!
//! # 为什么写时必须校验，而不是读时容错（本端点修掉的隐患）
//!
//! `GET /v1/agenda` 的折叠是**整条流**的折叠：`fold_stream` 逐条把 `agenda.item_upserted`
//! 反序列化成 [`AgendaItem`]，一条解析不了的载荷就让该账号的日程**永久** 500。这条隐患
//! 已经复现过：一条 UUID 少一位的 upsert 写进流里，之后该账号再也读不出任何条目。
//!
//! 修法只能落在写侧：
//!
//! - 读侧静默跳过坏事件，等于返回「看起来完整、实际缺条目」的快照，而缺的那条永远不会
//!   再出现（见 `routes_agenda::FoldFailure::Corrupt`）；
//! - 因此本端点在写之前把请求体组装成完整的 `AgendaItem` 并 `serde_json::from_value`
//!   校验一遍——与读侧使用同一份 serde 定义与同一个领域 `validate`；
//! - 落库的载荷由**已校验的类型重新序列化**得到：未知字段、错误的形状与客户端自报的
//!   服务端字段都在这里被丢掉，客户端没有办法再往流里塞一条折叠器读不懂的事件。
//!
//! 边界要说清楚：本端点只保证**新写入**的载荷可折叠；历史里已经存在的坏载荷仍然会让
//! 读取 500。那是读侧语义（`routes_agenda` 的 `FoldFailure::Corrupt`），本次不改变它。
//!
//! # 为什么 `revision` 由服务端算
//!
//! [`AgendaItem::revision`] 的文档写明「客户端乐观数据不得伪造递增值」。客户端提交的
//! revision 不可信：它可能是重试时的旧值、可能被并发写覆盖、也可能被伪造。因此请求体
//! **不接受** `revision`（见 [`parse_upsert`]），而是按当前投影算出「该 `item_id` 的
//! 当前 revision + 1」（不存在则 1）。
//!
//! 「读 revision」与「写事件」必须在**同一把锁**里完成：分两次的话，两个并发 POST 会读到
//! 同一个当前 revision，各自写出「同一版本、不同内容」的条目，乐观并发控制就失效了。
//! 这也是 [`submit_upsert`] 把 revision 读取放在 `CommandService` 的锁内的原因。
//!
//! # revision 的来源：投影优先，投影不可信时折叠
//!
//! v3 迁移给日程建了投影表（`agenda_projection`），写路径在事件的同一事务里维护它。
//! 因此「该条目的当前 revision」是一次主键查询（O(log n)），不再是每个请求重放一遍
//! `agenda:<acc>`——1000 条历史下的写延迟不再随历史线性增长。
//!
//! 投影**没有追平流高水位**时（落后、为空而流非空、行损坏、或内存后端没有投影表），
//! [`item_revision`] 回退到折叠：落后意味着我们可能没看到该条目最近的一次更新，按旧
//! revision 算出的「+1」会让版本倒退，客户端的乐观并发控制随之失效。宁可慢，不可错。
//!
//! # 为什么删除不存在的条目返回 204
//!
//! 删除的目标状态是「这条日程不存在」；它已经不存在，说明目标已经达成。报 404 只会让
//! 「第一次其实成功了、只是响应丢了」的网络重试变成一个用户可见的错误。因此投影里没有该
//! 条目时**不写事件**、直接 204。
//!
//! 真正写入了 `agenda.item_deleted` 时返回 200 + `{ item_id, seq }`，而不是同样回 204：
//! 调用方需要那个 `seq` 才能确认权威写入并据此继续增量读取；「什么都没做」没有可报告的
//! 序号。两者都是成功，重试都安全——这是本端点对「200 还是 204」的选择，理由就在这里。
//!
//! # 顺序（不可交换）
//!
//! 解析并校验 → 幂等键 → 限流 → `submit`：
//!
//! - **校验早于限流**：400 是请求本身要修，不该消耗账号的写配额；
//! - **限流早于 `submit`**：`submit` 的第一步就是分配 `seq`，之后再拒绝会在流里留下
//!   客户端永远无法应用的空洞（见 [`AppState::write_limiter`]）；
//! - 同步 SQLite 写会阻塞线程，因此 `submit` 放进 `spawn_blocking`（与消息端点、
//!   `handle_client_frame` 的 `Command` 分支一致）。

#![allow(unused_imports)]

pub(crate) use std::sync::{Arc, PoisonError};

pub(crate) use axum::Json;
pub(crate) use axum::extract::{Path, State};
pub(crate) use axum::http::{HeaderMap, StatusCode};
pub(crate) use axum::response::{IntoResponse, Response};
pub(crate) use rein_domain::DomainError;
pub(crate) use rein_domain::agenda::{
    AgendaCheckIn, AgendaDetail, AgendaItem, MAX_LOCATION_CHARS, RecurrenceRule,
};
pub(crate) use rein_domain::ids::{AccountId, DeviceId, EntityId, OpId, PluginId, StreamId};
pub(crate) use rein_domain::time::{TimeZoneId, Timestamp};
pub(crate) use rein_domain::workout::WorkoutDetail;
pub(crate) use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED};
pub(crate) use rein_protocol::{Ack, AckStatus, ErrorCode};
pub(crate) use rein_server_core::{
    CommandContext, CommandService, IdempotencyStore, ServerError as CoreServerError, StoredOp,
    Submission,
};
pub(crate) use serde_json::{Map, Value, json};

pub(crate) use crate::backend::{Backend, ProjectionView};
pub(crate) use crate::metrics::CommandOutcome;
pub(crate) use crate::routes_conv::{AccountAuth, invalid_request};
pub(crate) use crate::routes_messages::IDEMPOTENCY_KEY_HEADER;
pub(crate) use crate::{AppState, REPLAY_PAGE_LIMIT, ReplayResult};
// 本文件原来是 1487 行的单文件端点实现，按“解析 / 提交 / 响应 / 版本折叠”拆成子模块。

mod consts;
mod handler;
mod parse;
mod response;
mod revision;
mod submit;

// 路由只直接用到两个处理函数，其余仍是模块内部实现。
pub(crate) use handler::{create_agenda_item, delete_agenda_item};
// 工具写日程要走与 HTTP 完全相同的解析与提交通路，因此把内部实现暴露给 crate 内。
pub(crate) use parse::parse_upsert;
pub(crate) use submit::{BlockingOutcome, UpsertDraft, submit_upsert};
