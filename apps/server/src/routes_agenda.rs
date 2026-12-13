//! 日程的 HTTP 读端点（`GET /v1/agenda`）。
//!
//! # 为什么折叠放在服务端
//!
//! NSH 运行时只有 `fetch`、没有 WebSocket，日程页只能按周期轮询。如果每次轮询都把
//! `agenda:<acc_...>` 整条流的事件拉下来由壳自己折叠，弱网下会反复解析、重算，而且
//! 「删除」这类只对历史成立的事实一旦丢了顺序就会出现幽灵条目。服务端折叠一次，调用方
//! 拿到的就是**当前状态**，也才有机会用 `from`/`to` 只取视图窗口。增量形态
//! （带 `after_seq`）留给将来的实时订阅者：它关心事件本身，而不是折叠后的状态。
//!
//! # 为什么响应有两种形态，而不是一个“可选字段”的响应
//!
//! `items`（折叠后的状态）与 `events`（原始事件）语义不同：前者可以直接渲染，后者必须
//! 按 `kind` 逐条应用。混在一个响应里会让调用方猜「这一次到底该覆盖还是追加」，也会让
//! 「没有新事件」与「没有条目」看起来一样。因此形态由 `after_seq` **是否存在**决定：
//! 调用方看请求参数就知道该读哪个键，不需要先检查响应体里有什么。
//!
//! # 折叠规则：与客户端逐条对齐
//!
//! 客户端的权威应用路径是 `rein_client_core::AgendaService::apply_authoritative`
//! （`crates/client-core/src/agenda.rs`），它把事件交给 `rein_storage::EventStore::apply_event`；
//! 投影的 SQLite 实现见 `crates/storage-sqlite/src/lib.rs` 的 `apply_agenda_upsert` /
//! `apply_agenda_delete`，规则只有三条：
//!
//! - `agenda.item_upserted` → 按条目 `id` **整份覆盖**（UPSERT：标题、时间、`revision`
//!   都以载荷为准，不做“取较大 revision”之类的本地合并）；
//! - `agenda.item_deleted` → 按 `id` 删除；本地没有该条时静默成功（删除幂等）；
//! - 其它 `kind` → 客户端投影不认识；这里跳过，但 `cursor` 照常前进。
//!
//! 本仓库的协议种类是 `agenda.item_upserted` / `agenda.item_deleted`
//! （`crates/protocol/src/event.rs`），不存在 `agenda.created` / `agenda.updated` /
//! `agenda.deleted`。`CommandPolicy::strict_local` 只放行前两个，客户端 `apply_event`
//! 也只投影前两个——本端点必须认同一组名字，否则“写入成功、读端永远看不到”。
//!
//! 任何折叠规则的改动都必须同时改那份客户端实现，否则「服务端折叠」与「客户端自己折叠」
//! 会给出两份互相矛盾的状态。这就是这里不追求“更聪明”的合并、只逐条复刻的原因。
//!
//! # 为什么时间过滤放在折叠之后
//!
//! 折叠回答“现在有哪些条目”，过滤回答“这个视图窗口要画哪些”。顺序颠倒会出错：
//!
//! - 一条条目可能先以旧时间写入、再被改期到窗口内（或反过来）。按**事件**过滤会把
//!   “旧版本在窗口内”的中间态当成现存条目，也会漏掉“当前版本在窗口内”的最终态；
//! - `agenda.item_deleted` 的载荷只有 `id`，没有时间字段，按事件过滤根本无法判断它是否
//!   属于窗口；漏掉它就会把已删除的条目留在结果里。
//!
//! 因此先折成当前状态、再按 `[from, to]` 与条目 `[start_at_utc, end_at_utc]` 的交集裁剪。
//! 过滤只影响返回的条目，不影响 `cursor`：`cursor` 始终是“这次读到的流高水位”，调用方
//! 据此继续增量读取。
//!
//! # 为什么超过高水位返回 200 而不是 409
//!
//! 与消息端点同一理由：`GET` 是 HTTP 客户端唯一的接收通道，`after_seq > 高水位` 只说明
//! “这次没有新数据”（可能刚换了实例/流被重建），不说明本地状态不可信。把它当
//! `RESYNC_REQUIRED` 会让正常轮询变成错误。真正不可增量读取（历史被裁剪、中段空洞）
//! 仍由 `replay_page` 的 `SnapshotRequired` 判定，按 409 `RESYNC_REQUIRED` 如实上报。
//!
//! # 为什么没有 403
//!
//! 消息端点要判会话归属，因为 `conv:<id>` 是共享命名空间里的一段可枚举 ID。日程流
//! 固定为 `agenda:<当前账号>`：账号来自 [`AccountAuth`]，调用方无法请求别人的流。
//! 空流就是空快照，不需要也无法区分“不存在”与“不属于你”。
//!
//! # 投影优先：读路径从 O(事件数) 降到 O(条目数)
//!
//! 全量快照先查 `agenda_projection`（v3 迁移建的派生表，由写路径在同一事务里维护）。
//! 只有投影**追平流高水位**时才直接用；投影落后、为空而流非空、行损坏或后端没有投影表
//! （内存后端）时，回退到下面的整条流折叠——落后与否的判据与告警在
//! [`crate::backend::Backend::agenda_projection`]。
//!
//! 回退不是保守，而是正确性要求：落后的投影与完整的投影在响应里长得一模一样，照用就会
//! 返回「看起来完整、实际缺条目」的快照，而缺的那条永远不会再出现。宁可慢，不可错。
//!
//! # `source` 是内部诊断字段
//!
//! 快照响应里带 `"source": "projection" | "fold"`，说明这次走的是哪条读路径。
//! **它不是协议契约**：两条路径的 `items` / `cursor` / `has_more` 完全等价，调用方不得
//! 依赖它做业务分支。它存在是为了让运维（投影是否真的在生效）与测试（回退是否真的发生）
//! 能一眼看出路径，而不用去翻服务端日志。

use std::str::FromStr;
use std::sync::Arc;

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, EntityId, StreamId};
use rein_domain::time::TimeZoneId;
use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED};
use rein_protocol::{ErrorCode, EventEnvelope};
use rein_server_store::StoreError;
use serde_json::{Value, json};

use crate::backend::{BackendError, ProjectionView};
use crate::routes_conv::{AccountAuth, invalid_request};
use crate::{AppState, REPLAY_PAGE_LIMIT, ReplayGap, ReplayPage, ReplayResult};

/// 全量快照一次最多返回的条目数。
///
/// 与消息端点的读上限一致：没有硬上限的 `limit` 会把一次请求变成 OOM；`0` 按上限处理，
/// 与读路径既有的“宽松参数”约定一致（见 [`read_limit`]）。
const MAX_AGENDA_READ_LIMIT: usize = 500;

/// `GET /v1/agenda?from=<ms>&to=<ms>&after_seq=<u64>&limit=<usize>&offset=<usize>`。
///
/// - 不带 `after_seq`：全量快照形态，返回折叠后的 `items`；
/// - 带 `after_seq`：增量形态，返回 `seq > after_seq` 的 `events`；
/// - `from` / `to`：UTC 毫秒，可选；都给时必须 `from <= to`，否则 400；
/// - `limit`：默认 [`REPLAY_PAGE_LIMIT`]、上限 [`MAX_AGENDA_READ_LIMIT`]、`0` 取上限；
/// - `offset`：仅全量快照形态使用的条目偏移（见 [`snapshot_response`]）。
///
/// 这一层只做参数解析与形态选择；两条读路径共用同一个 `agenda:<account_id>` 流。
pub(crate) async fn list_agenda(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    RawQuery(query): RawQuery,
) -> Response {
    let query = query.unwrap_or_default();
    // 读路径对数字参数是宽松的（与 `GET /v1/runs`、消息端点一致）：手敲错误的
    // `?limit=abc` 不应该让整个响应失败，否则排障时反而看不到数据。唯一的例外是
    // `from > to`——那不是“参数写错一个数”，而是两个都解析成功却互相矛盾的窗口，
    // 静默纠正（例如交换）会返回调用方没要的数据。
    let from = query_number::<i64>(&query, "from");
    let to = query_number::<i64>(&query, "to");
    if let (Some(from), Some(to)) = (from, to)
        && from > to
    {
        return invalid_request("from 必须 <= to（均为 UTC 毫秒）");
    }

    let limit = read_limit(&query);
    let offset = query_number::<usize>(&query, "offset").unwrap_or(0);
    let stream = StreamId::agenda(account_id);

    // `after_seq` 解析失败当作“没给”：读路径宽松，且 `0` 与“从头折叠”在语义上等价。
    // 形态只看这个 `Option`，两种响应绝不会混在一起。
    match query_number::<u64>(&query, "after_seq") {
        None => snapshot_response(&state, account_id, &stream, from, to, limit, offset),
        Some(after_seq) => incremental_response(&state, account_id, &stream, after_seq, limit),
    }
}

/// 全量快照：优先用投影，投影不可信时把整条流折叠成当前条目集合，再按时间窗口过滤。
///
/// # 为什么先读完整条流再裁剪条目
///
/// 见模块文档：过滤必须发生在折叠之后。这里先取高水位作为**快照目标**，再分页补发到
/// 该位置为止：折叠期间新追加的事件不属于本次快照，`cursor` 与 `items` 因此描述同一个
/// 时刻。调用方拿 `cursor` 继续增量读取不会跳事件，也不会看到“cursor 之后的事件已经
/// 影响过 items”这种撕裂状态。
///
/// # 投影优先，但必须可回退
///
/// 投影追平流高水位时，它就是同一份历史折叠出的当前状态，查询是 O(条目数)；投影落后、
/// 为空而流非空、或后端没有投影表（内存）时，走完整的折叠。回退判据与告警在
/// [`crate::backend::Backend::agenda_projection`] 里，这里只按 `source` 记账。绝不把
/// 一份落后的投影当成完整快照返回：缺的条目不会自愈。
///
/// # `offset` 为什么存在
///
/// 快照分页不能复用 `after_seq`：它是事件序号，而条目是多条事件的折叠结果（10 条事件
/// 可能只产生 1 个条目）；而且“有 `after_seq` 就是增量形态”是硬约定，拿它做条目偏移
/// 会让调用方分不清该读 `items` 还是 `events`。因此快照分页用独立的 `offset`：
/// `?limit=1` 取第一条，`?limit=1&offset=1` 取第二条，`has_more` 判断是否还有。
/// 两次请求之间若有写入，条目顺序可能移动（快照本来就不是事务视图）；窗口较大时应优先
/// 用 `from`/`to` 收窄，而不是深翻页。
fn snapshot_response(
    state: &AppState,
    account_id: AccountId,
    stream: &StreamId,
    from: Option<i64>,
    to: Option<i64>,
    limit: usize,
    offset: usize,
) -> Response {
    let (folded, cursor, source, corrupt) = match projection_snapshot(state, account_id) {
        Ok(AgendaSnapshot::Ready {
            items,
            cursor,
            corrupt,
        }) => (items, cursor, "projection", corrupt),
        Ok(AgendaSnapshot::Fallback) => {
            let (fold, cursor) = match fold_stream(state, account_id, stream) {
                Ok(result) => result,
                Err(failure) => return failure_response(account_id, stream, failure),
            };
            (
                fold.items.into_values().collect::<Vec<_>>(),
                cursor,
                "fold",
                u32::try_from(fold.corrupt).unwrap_or(u32::MAX),
            )
        }
        Err(failure) => return failure_response(account_id, stream, failure),
    };

    let mut items: Vec<&FoldedItem> = folded
        .iter()
        .filter(|item| item.intersects(from, to))
        .collect();
    // 固定顺序：同一份快照反复读取必须给出同样的序列，否则 `offset` 分页与前端缓存
    // 都会得到随机结果。按（开始时间，结束时间，id）排序也正好是日程页的自然顺序。
    items.sort_by_key(|item| (item.item.start_at_utc, item.item.end_at_utc, item.item.id));

    let total = items.len();
    let start = offset.min(total);
    let end = start.saturating_add(limit).min(total);
    let page: Vec<Value> = items[start..end]
        .iter()
        .map(|item| item_view(item))
        .collect();

    (
        StatusCode::OK,
        Json(json!({
            "items": page,
            "cursor": cursor,
            // 只表示“过滤后还有条目没返回”：调用方应收窄 `from`/`to` 或翻页，
            // 而不是以为 `cursor` 之后还有事件（事件已全部折叠进本页）。
            "has_more": end < total,
            // 被跳过的坏事件数。**恒出现**：0 也是一个有意义的值（“这份快照没丢东西”），
            // 隐藏它会让调用方无法区分“没有坏数据”与“服务端不支持这个字段”。
            // 投影路径恒为 0：坏载荷在写入投影时就被跳过了，而且当它是最后一条事件时
            // 高水位检查会强制回退折叠（折叠会如实计数）。
            "corrupt_events": corrupt,
            // 内部诊断字段（不属于协议契约）：`projection` / `fold` 表示这次快照走的哪条
            // 读路径。运维据此判断投影是否在生效，测试据此断言回退真的发生了；
            // 调用方不应依赖它做业务分支——两条路径的 `items` / `cursor` 完全等价。
            "source": source,
        })),
    )
        .into_response()
}

/// 当前全部日程条目：投影可信就用投影，否则折叠权威事件。
///
/// 与 [`list_agenda`] 的区别是**不做分页、不做时间过滤、不构造响应**：它服务的是
/// 需要「本账号现在有哪些条目」的内部调用方（例如 `GET /v1/timer/plan` 的智能排程）。
///
/// 失败时直接返回**已经构造好的响应**而不是错误类型：日程快照有两条失败语义完全不同
/// 的出口（409 要求重新同步 / 500 内部故障），调用方把其中任何一条改写成自己的错误
/// 都会丢掉 `reason` 与 `cursor`，让客户端无法判断该重试还是该重同步。
///
/// # Errors
///
/// 返回 [`Response`]：409 `RESYNC_REQUIRED`（历史被裁剪/有空洞）或 500（存储不可读、
/// 载荷损坏）。
pub(crate) fn current_items(
    state: &AppState,
    account_id: AccountId,
) -> Result<(Vec<AgendaItem>, &'static str), Response> {
    let stream = StreamId::agenda(account_id);
    match projection_snapshot(state, account_id) {
        Ok(AgendaSnapshot::Ready { items, .. }) => Ok((
            items.into_iter().map(|folded| folded.item).collect(),
            "projection",
        )),
        Ok(AgendaSnapshot::Fallback) => match fold_stream(state, account_id, &stream) {
            Ok((fold, _cursor)) => Ok((
                fold.items.into_values().map(|folded| folded.item).collect(),
                "fold",
            )),
            Err(failure) => Err(failure_response(account_id, &stream, failure)),
        },
        Err(failure) => Err(failure_response(account_id, &stream, failure)),
    }
}

/// 一次日程快照的来源。
enum AgendaSnapshot {
    /// 投影可信：已经是当前状态，无需折叠。
    Ready {
        /// 当前条目（与折叠路径的 [`FoldedItem`] 同形）。
        items: Vec<FoldedItem>,
        /// 快照覆盖到的流高水位。
        cursor: u64,
        /// 写投影时被跳过的坏载荷数（来自 `projection_state`，不是硬编码 0）。
        corrupt: u32,
    },
    /// 投影不可用（无投影表 / 落后 / 损坏）：调用方必须折叠。
    Fallback,
}

/// 尝试用投影直接给出当前日程。
///
/// 任何「投影不能代表当前状态」的情形都返回 [`AgendaSnapshot::Fallback`] 而不是错误：
/// 投影是派生视图，它坏了不该让读端点失败，权威答案在事件流里。
fn projection_snapshot(
    state: &AppState,
    account_id: AccountId,
) -> Result<AgendaSnapshot, FoldFailure> {
    let view = match state.with_ports(|ports| ports.agenda_projection(account_id, 0)) {
        Ok(view) => view,
        // 投影行本身解不开（ID / revision / seq 坏了）：它已经不是「当前状态」，
        // 回退折叠由权威事件决定结果，而不是把一次派生视图的损坏升级成 500。
        Err(BackendError::Store(StoreError::Corrupt(detail))) => {
            tracing::warn!(
                account = %account_id,
                detail = %detail,
                "日程投影损坏，回退到折叠"
            );
            return Ok(AgendaSnapshot::Fallback);
        }
        Err(error) => {
            return Err(FoldFailure::Backend(format!("读取日程投影失败: {error}")));
        }
    };
    let view = match view {
        ProjectionView::Ready(view) => view,
        ProjectionView::Unsupported | ProjectionView::Stale => {
            return Ok(AgendaSnapshot::Fallback);
        }
    };

    let mut items = Vec::with_capacity(view.items.len());
    for row in view.items {
        let item: AgendaItem = match serde_json::from_str(&row.payload_json) {
            Ok(item) => item,
            Err(error) => {
                // 与「投影行解不开」同一立场：派生视图可疑就回退，不返回残缺快照。
                tracing::warn!(
                    account = %account_id,
                    item_id = %row.item_id,
                    error = %error,
                    "日程投影行的载荷无法解码，回退到折叠"
                );
                return Ok(AgendaSnapshot::Fallback);
            }
        };
        items.push(FoldedItem { item, seq: row.seq });
    }
    Ok(AgendaSnapshot::Ready {
        items,
        cursor: view.cursor,
        corrupt: view.corrupt,
    })
}

/// 增量形态：只返回 `seq > after_seq` 的原始事件，不折叠、不按时间过滤。
///
/// # 为什么这里不做折叠
///
/// 调用方明确要的是“流上新增了什么”。折叠后的条目会丢掉事件顺序与删除事实，无法被
/// 实时订阅者用来推进自己的状态；而按时间过滤会隐藏“改期到窗口外”的事件，让订阅者
/// 的本地投影停在旧值。过滤是视图语义，只属于快照形态。
///
/// # 超过高水位不返回 409
///
/// 见模块文档：正常轮询追平或略微超前都应是 200 + 空 `events` + `cursor = 高水位`。
/// 必须在看 `replay_page` 的结果之前短路：后端对 `after_seq > 高水位` 一律返回
/// `SnapshotRequired(WindowExceeded)`（那是给订阅 cursor 超前用的信号）。
fn incremental_response(
    state: &AppState,
    account_id: AccountId,
    stream: &StreamId,
    after_seq: u64,
    limit: usize,
) -> Response {
    // 高水位与补发必须在**同一次**借用里读：分两次加锁会读到“别的写入已经追加过”的
    // 高水位，`cursor` 与事件页就可能对不上（与消息端点同一理由）。
    let (outcome, last_seq) = state.with_ports(|ports| {
        (
            ports.replay_page(account_id, stream, after_seq, limit),
            ports.last_seq(account_id, stream),
        )
    });
    let last_seq = match last_seq {
        Ok(last_seq) => last_seq,
        Err(error) => {
            tracing::error!(
                account = %account_id,
                stream = %stream,
                error = %error,
                "读取日程流高水位失败"
            );
            return internal_error("读取日程失败，请稍后重试");
        }
    };

    if after_seq > last_seq {
        return (
            StatusCode::OK,
            Json(json!({
                "events": [],
                "cursor": last_seq,
                "has_more": false,
            })),
        )
            .into_response();
    }

    match outcome {
        Ok(ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        })) => {
            let events: Vec<Value> = events.iter().map(event_view).collect();
            (
                StatusCode::OK,
                Json(json!({
                    "events": events,
                    "cursor": cursor,
                    // 超过单页上限时如实告知，而不是让调用方以为已经追平。
                    "has_more": has_more,
                })),
            )
                .into_response()
        }
        Ok(ReplayResult::SnapshotRequired { cursor, reason }) => {
            // 增量不可用（历史被裁剪 / 中段空洞）：绝不能返回裁剪后的残段冒充历史。
            // 与消息端点、`GET /v1/runs` 使用同一个错误码与 `reason` 取值。
            tracing::warn!(
                account = %account_id,
                stream = %stream,
                cursor,
                reason = %reason,
                "日程事件无法增量读取，要求重新同步"
            );
            resync_response(stream, cursor, reason)
        }
        Err(error) => {
            tracing::error!(
                account = %account_id,
                stream = %stream,
                error = %error,
                "读取日程事件失败"
            );
            internal_error("读取日程失败，请稍后重试")
        }
    }
}

/// 把 `agenda:<account>` 从 `seq = 0` 折叠到当前高水位。
///
/// 返回折叠结果与本次快照覆盖到的高水位。逐页补发（每页 [`REPLAY_PAGE_LIMIT`] 条），
/// 不把整条流读进内存：内存里只保留折叠后的条目，事件页读完即丢。
pub(crate) fn fold_stream(
    state: &AppState,
    account_id: AccountId,
    stream: &StreamId,
) -> Result<(AgendaFold, u64), FoldFailure> {
    // 先固定快照目标：折叠过程中新追加的事件不属于本次快照。否则在高频写入下
    // “读到哪算哪”，`cursor` 与 `items` 会描述两个不同的时刻。
    let target = state
        .with_ports(|ports| ports.last_seq(account_id, stream))
        .map_err(|error| FoldFailure::Backend(format!("读取日程高水位失败: {error}")))?;

    let mut fold = AgendaFold::default();
    let mut after = 0u64;
    while after < target {
        let outcome = state
            .with_ports(|ports| ports.replay_page(account_id, stream, after, REPLAY_PAGE_LIMIT))
            .map_err(|error| FoldFailure::Backend(format!("读取日程事件失败: {error}")))?;
        let page = match outcome {
            ReplayResult::Events(page) => page,
            ReplayResult::SnapshotRequired { cursor, reason } => {
                return Err(FoldFailure::Resync { cursor, reason });
            }
        };
        if page.events.is_empty() {
            // 高水位说还有事件，补发却是空的：保留窗口与页边界不一致。绝不能把
            // “只折叠了一部分”的结果当成完整快照返回。
            return Err(FoldFailure::Backend(format!(
                "日程流在 seq {after} 之后没有可补发事件，但高水位是 {target}"
            )));
        }
        for event in &page.events {
            fold.apply(event)?;
        }
        if page.cursor <= after {
            // `cursor` 不前进会让上面的循环永不结束。后端不该返回这种页；
            // 真遇到时按内部错误上报，而不是把请求挂死。
            return Err(FoldFailure::Backend(format!(
                "日程补发 cursor 未前进（after={after}, cursor={}）",
                page.cursor
            )));
        }
        after = page.cursor;
    }
    Ok((fold, target))
}

/// 折叠后的条目集合：`id → 条目`，与客户端投影的主键一致。
#[derive(Debug, Default)]
pub(crate) struct AgendaFold {
    pub(crate) items: std::collections::BTreeMap<EntityId, FoldedItem>,
    /// 已知 kind 但载荷无法解码（或被写串账号）的事件数。
    ///
    /// 这里刻意**既不是 500 也不是静默跳过**：
    /// - 500 会让一条坏载荷把该账号的日程**永久**读不出来，而其余数据是好的；
    /// - 静默跳过会让快照「看起来完整、实际缺条目」，调用方无从察觉。
    ///
    /// 折中做法是跳过坏事件、在响应里带 `corrupt_events`，并在日志里记下 seq 与原因。
    corrupt: usize,
}

impl AgendaFold {
    /// 应用一条事件。未知 kind 被跳过（返回 `Ok`），`cursor` 由调用方按整页推进。
    ///
    /// 已知 kind 的载荷无法解码时返回 [`FoldFailure::Corrupt`]（调用方转 500）：
    /// 这与客户端投影的行为一致——`apply_agenda_upsert` 解析失败会让事务回滚、
    /// cursor 不前进。静默跳过会让快照“看起来完整、实际缺条目”，而缺的那条永远不会
    /// 再出现。
    fn apply(&mut self, event: &EventEnvelope) -> Result<(), FoldFailure> {
        match event.kind.as_str() {
            AGENDA_ITEM_UPSERTED => {
                // 整份反序列化成领域类型，而不是手工挑字段：字段集、ID 形状与
                // `revision` 都交给 `AgendaItem` 的 serde 定义（与客户端同一份）。
                let item: AgendaItem = match serde_json::from_value(event.payload.clone()) {
                    Ok(item) => item,
                    Err(error) => {
                        self.corrupt += 1;
                        tracing::warn!(
                            seq = event.seq,
                            account = %event.account_id,
                            error = %error,
                            "跳过无法解码的 agenda.item_upserted"
                        );
                        return Ok(());
                    }
                };
                // 与 SQLite 投影 `apply_agenda_upsert` 的账号校验一致：流是按账号隔离的，
                // 载荷里的账号对不上说明数据被写串了。放过去会让 A 的流读出 B 的条目。
                if item.account_id != event.account_id {
                    self.corrupt += 1;
                    tracing::warn!(
                        seq = event.seq,
                        account = %event.account_id,
                        item_account = %item.account_id,
                        "日程条目账号与事件账号不一致，跳过"
                    );
                    return Ok(());
                }
                // UPSERT：同 id 的后一条事件整份覆盖前一条（含 revision），不做字段合并。
                self.items.insert(
                    item.id,
                    FoldedItem {
                        item,
                        seq: event.seq,
                    },
                );
                Ok(())
            }
            AGENDA_ITEM_DELETED => {
                let Some(raw) = event.payload.get("id").and_then(Value::as_str) else {
                    self.corrupt += 1;
                    tracing::warn!(
                        seq = event.seq,
                        account = %event.account_id,
                        "跳过缺少字符串 id 的 agenda.item_deleted"
                    );
                    return Ok(());
                };
                let Ok(id) = parse_entity_id(raw) else {
                    self.corrupt += 1;
                    tracing::warn!(
                        seq = event.seq,
                        account = %event.account_id,
                        raw,
                        "跳过 id 无法解析的 agenda.item_deleted"
                    );
                    return Ok(());
                };
                // 删除幂等：本地没有该条时静默成功（与 `apply_agenda_delete` 一致）。
                self.items.remove(&id);
                Ok(())
            }
            // 未知 kind（或不属于日程投影的已知 kind）：跳过，但 cursor 仍前进。
            // 与消息端点跳过非 `message.created` 事件同一理由：停在最后一条“认识”的
            // 事件上会让下一页反复拿到同一批事件，轮询永远不前进。
            _ => Ok(()),
        }
    }
}

/// 折叠后的单条条目。
#[derive(Debug)]
pub(crate) struct FoldedItem {
    /// 领域对象（反序列化自事件载荷，字段与客户端投影完全一致）。
    pub(crate) item: AgendaItem,
    /// 最后一条写入它的 `seq`；仅用于响应里的诊断字段，不参与折叠判断。
    pub(crate) seq: u64,
}

impl FoldedItem {
    /// 条目与查询窗口 `[from, to]` 是否有交集（两端都是闭区间）。
    ///
    /// 只比较两个不等式：`to` 与条目开始时间、`from` 与条目结束时间。日程的
    /// `end_at_utc` 表示“结束时刻”（`AgendaItem::validate` 保证 `end > start`），
    /// 因此“在 `from` 之前就已结束”的条目可以用 `end < from` 排除。两端取闭区间，
    /// 是为了让“恰好从 `from` 开始 / 恰好到 `to` 结束”的条目也被包含；需要半开窗口
    /// 的调用方把 `to` 减 1 毫秒即可（日历视图的相邻窗口通常这么算）。
    fn intersects(&self, from: Option<i64>, to: Option<i64>) -> bool {
        let start = self.item.start_at_utc.as_millis();
        let end = self.item.end_at_utc.as_millis();
        from.is_none_or(|from| end >= from) && to.is_none_or(|to| start <= to)
    }
}

/// 已知 kind 的载荷损坏、或存储不可读时，为什么不能给出快照。
#[derive(Debug)]
pub(crate) enum FoldFailure {
    /// 后端/存储错误：细节只进日志，对外是 500。
    Backend(String),
    /// 增量不可用：调用方必须重新同步（409）。
    Resync {
        /// 服务端高水位（或请求位置，取决于 `reason`）。
        cursor: u64,
        /// 为什么不能补发。
        reason: ReplayGap,
    },
    /// 已知 kind 的事件载荷无法解码：数据损坏，不能返回残缺快照。
    Corrupt(String),
}

/// 快照折叠失败 → HTTP 响应。
fn failure_response(account_id: AccountId, stream: &StreamId, failure: FoldFailure) -> Response {
    match failure {
        FoldFailure::Resync { cursor, reason } => {
            tracing::warn!(
                account = %account_id,
                stream = %stream,
                cursor,
                reason = %reason,
                "日程历史已超出可增量读取的窗口，要求重新同步"
            );
            resync_response(stream, cursor, reason)
        }
        FoldFailure::Backend(detail) => {
            tracing::error!(
                account = %account_id,
                stream = %stream,
                detail = %detail,
                "折叠日程流失败"
            );
            internal_error("读取日程失败，请稍后重试")
        }
        FoldFailure::Corrupt(detail) => {
            tracing::error!(
                account = %account_id,
                stream = %stream,
                detail = %detail,
                "日程事件载荷损坏，无法返回完整快照"
            );
            internal_error("服务端日程载荷损坏，无法返回完整快照")
        }
    }
}

/// 409：历史已不可增量读取（裁剪 / 空洞），调用方必须重新同步。
fn resync_response(stream: &StreamId, cursor: u64, reason: ReplayGap) -> Response {
    (
        StatusCode::CONFLICT,
        Json(json!({
            "error": ErrorCode::ResyncRequired.as_str(),
            "message": "该账号的日程历史已超出可增量读取的窗口，不能返回残缺状态",
            "reason": gap_reason(reason),
            "stream": stream.to_string(),
            "cursor": cursor,
        })),
    )
        .into_response()
}

/// 500：服务端内部故障（细节只进日志）。
fn internal_error(message: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": ErrorCode::InternalRetryable.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

/// 一次训练的三重得分（肌肉 / 动作 / 器械）。
///
/// 这是**读时派生**，不写进事件、不进投影：换目标、改肌群表、修动作名规则之后，
/// 下一次读就会自动反映出来，不需要重跑迁移。
///
/// `goal` 目前固定 `Bulk`：设置页还没有这个选项。写死是**已知的临时决定**，
/// 不是遗漏——给它加一个假的默认值再让用户以为能调会更糟。
fn score_view(workout: &rein_domain::workout::WorkoutDetail) -> Option<Value> {
    use rein_training_score::{ScoreGoal, ScoredExercise, equipment_of, score_workout};

    // 跑步没有组明细：0 分会以「未分类」课程行污染训练分析。跑步的负荷由
    // `workout.run` 单独表达（见 `training-score::aerobic`），这里返回 `null`。
    if workout.exercises.is_empty() {
        return None;
    }

    let exercises: Vec<ScoredExercise> = workout
        .exercises
        .iter()
        .map(|exercise| ScoredExercise {
            name: exercise.name.clone(),
            // 只数正式组：热身组不构成训练刺激，算进去会把分数抬高。
            sets: exercise.sets.iter().filter(|set| !set.warmup).count() as f64,
            equipment: equipment_of(&exercise.name).map(str::to_owned),
        })
        .collect();
    let scored = score_workout(ScoreGoal::Bulk, &exercises);
    let triple = &scored.triple;
    Some(json!({
        "total": triple.total,
        "muscle": triple.muscle,
        "exercise": triple.exercise,
        "equipment": triple.equipment,
        "weakest": triple.weakest.map(rein_training_score::triple::triple_label),
        "coverage": triple.coverage,
        "notes": triple.notes,
        "unresolved": scored.unresolved,
        "groups": scored
            .groups
            .iter()
            .map(|(key, sets)| json!({
                "key": format!("{key:?}"),
                "label": rein_training_score::group_label(*key),
                // 组数保留一位小数：辅助肌群按 0.5 权重折算，取整会把它抹平。
                "sets": (sets * 10.0).round() / 10.0,
            }))
            .collect::<Vec<_>>(),
    }))
}

/// 快照形态里的一条条目。
///
/// 字段是 `AgendaItem` 的完整投影（而不是只挑标题/时间）：日程页要画全天条、优先级与
/// 插件跳转，少一个字段就得再加一个端点。`item_id` 是**规范化**文本（`ent_<uuid>`），
/// 因为领域 serde 把 `EntityId` 序列化成裸 UUID，直接回显会让调用方拿不到带前缀的 ID。
fn item_view(item: &FoldedItem) -> Value {
    let agenda = &item.item;
    json!({
        "item_id": agenda.id.to_string(),
        "account_id": agenda.account_id.to_string(),
        "source_plugin": agenda.source_plugin.as_str(),
        "source_entity_id": agenda.source_entity_id,
        "series_id": agenda.series_id,
        "title": agenda.title,
        "start_at_utc": agenda.start_at_utc.as_millis(),
        "end_at_utc": agenda.end_at_utc.as_millis(),
        "time_zone": agenda.time_zone.as_ref().map(TimeZoneId::as_str),
        "all_day": agenda.all_day,
        "recurrence": agenda.recurrence,
        "status": agenda.status,
        "priority": agenda.priority,
        "action_route": agenda.action_route,
        "note": agenda.note,
        "related_item_id": agenda.related_item_id.map(|id| id.to_string()),
        // 详情插槽与用户注解：读侧字段恒在（值可为 null / []），调用方据此判断
        // 「这条日程有没有位置 / 附件 / 打卡」，不需要猜缺失键的含义。
        "location": agenda.location,
        "attachments": agenda.attachments,
        "check_in": agenda.check_in,
        "detail": agenda.detail,
        // 生效的归属（已按来源推导过）：壳据此决定哪些字段可编辑。
        "sync_mode": agenda.effective_sync_mode(),
        // 训练明细：没有时输出 null（与 note / related_item_id 的“字段恒在、值可为 null”
        // 风格一致）。调用方据此判断“这条日程是不是一次训练”，而不是去解析标题。
        "workout": agenda.workout,
        // 三重得分：**派生值，不入库**。只有带训练明细的条目才有。
        // 目标默认 `bulk`——设置页还没有「增肌/减脂」这个选项；一旦有了，
        // 这里应该读账号设置而不是写死（见 `score_view` 的文档）。
        "score": agenda.workout.as_ref().and_then(score_view),
        "revision": agenda.revision,
        "seq": item.seq,
    })
}

/// 增量形态里的一条事件。
///
/// 只回 `kind` / `seq` / `payload`：`channel`、`account_id` 由请求上下文唯一确定，
/// 回显只会让调用方误以为它们可能不同。
fn event_view(event: &EventEnvelope) -> Value {
    json!({
        "kind": event.kind.as_str(),
        "seq": event.seq,
        "payload": event.payload,
    })
}

/// 解析日程载荷里的实体 ID。
///
/// 与 `crates/storage-sqlite` 的 `parse_entity_id` 同规则：`AgendaItem` 的 serde 形状把
/// `EntityId` 序列化成裸 UUID，而协议示例使用带 `ent_` 前缀的文本。删除事件两种表示都
/// 接受，以免一个表示差异就让整条流永久卡住；两种都失败才视为载荷损坏。
fn parse_entity_id(raw: &str) -> Result<EntityId, FoldFailure> {
    EntityId::parse(raw)
        .or_else(|_| EntityId::parse(&format!("{}{raw}", EntityId::PREFIX)))
        .map_err(|error| FoldFailure::Corrupt(format!("日程 id 非法: {error}")))
}

/// 读路径的 `limit`：缺省/非法用默认页大小，`0` 与超限收敛到 [`MAX_AGENDA_READ_LIMIT`]。
fn read_limit(query: &str) -> usize {
    match query_number::<usize>(query, "limit") {
        None => REPLAY_PAGE_LIMIT,
        Some(0) => MAX_AGENDA_READ_LIMIT,
        Some(limit) => limit.min(MAX_AGENDA_READ_LIMIT),
    }
}

/// 从查询串里取一个可解析的数字参数；缺省或解析失败都返回 `None`。
///
/// 与 `routes_messages` / `routes_run` 的同名辅助一致：`apps/server` 没有直接依赖
/// `serde`，而这里只需要几个整数参数；也不做百分号解码——数字参数不需要编码。
fn query_number<T: FromStr>(query: &str, key: &str) -> Option<T> {
    for pair in query.split('&') {
        let Some((name, value)) = pair.split_once('=') else {
            continue;
        };
        if name == key {
            return value.parse::<T>().ok();
        }
    }
    None
}

/// 补发失败原因的线上名，与 [`ReplayGap`] 的 `Display` 一致。
///
/// 显式枚举而不是 `to_string()`：这些字符串是对外诊断契约，新增变体时编译器会提醒
/// 回来决定线上名（与消息端点、`GET /v1/runs` 保持同一组取值）。
const fn gap_reason(reason: ReplayGap) -> &'static str {
    match reason {
        ReplayGap::WindowExceeded => "window_exceeded",
        ReplayGap::Trimmed => "trimmed",
        ReplayGap::UnknownStream => "unknown_stream",
    }
}
