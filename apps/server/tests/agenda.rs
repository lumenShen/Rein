//! 日程 HTTP 读端点（`GET /v1/agenda`）的行为测试。
//!
//! 这些用例锁定的是「服务端折叠 + 两种响应形态」这份契约：
//!
//! - 全量快照（不带 `after_seq`）：事件按客户端的折叠规则折成当前条目集合，
//!   时间过滤发生在折叠之后；
//! - 增量（带 `after_seq`）：原样返回流上新增的事件，不折叠、不按时间过滤；
//! - 已知 kind 的坏载荷按 500 上报（不静默丢数据），历史被裁剪时按 409
//!   `RESYNC_REQUIRED` 要求重新同步。
//!
//! 事件通过 `Backend` 的 `next_seq` + `append` 直接构造：命令策略允许 `agenda:` 流上的
//! `agenda.item_upserted` / `agenda.item_deleted`，但 HTTP 目前没有日程写入口（见
//! `docs/design/agenda-page-architecture.md` 与本次交付说明）。直接 `append` 能覆盖
//! “其它设备/插件写入的事件”这一真实来源，也能构造读路径必须容忍的边界数据。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{AccountId, EntityId, PluginId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::workout::{WorkoutDetail, WorkoutExercise, WorkoutSet};
use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED};
use rein_protocol::{EventEnvelope, EventKind, PROTOCOL_VERSION};
use rein_server::{AppState, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use rein_server_sync::RetentionPolicy;
use serde_json::{Value, json};
use tower::ServiceExt;

/// 固定的基准时间（UTC 毫秒），避免测试依赖运行机器的时钟。
const BASE_MS: i64 = 1_700_000_000_000;
const HOUR_MS: i64 = 3_600_000;

/// 发一次 `GET /v1/agenda` 并解析 JSON 响应。
async fn get_agenda(state: &Arc<AppState>, account: AccountId, query: &str) -> (StatusCode, Value) {
    let uri = if query.is_empty() {
        "/v1/agenda".to_owned()
    } else {
        format!("/v1/agenda?{query}")
    };
    let request = Request::builder()
        .method("GET")
        .uri(&uri)
        .header("x-rein-account", account.to_string())
        .body(Body::empty())
        .unwrap();
    let response = app(Arc::clone(state)).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

/// 向该账号的 `agenda:` 流追加一条事件，返回分配到的 `seq`。
fn append_event(state: &Arc<AppState>, account: AccountId, kind: &str, payload: Value) -> u64 {
    state.with_backend_mut(|backend| {
        let stream = StreamId::agenda(account);
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        let event = EventEnvelope::new(
            account,
            stream,
            seq,
            EventKind::parse(kind).expect("测试使用的事件种类必须合法"),
            // 信封时间用系统时钟（真实写入就是这样）：保留窗口的年龄判定依赖它，
            // 用固定历史时间会让 `trim_stream` 把事件按“太旧”全部删掉。
            Timestamp::system_now(),
            payload,
        );
        EventSink::append(backend, &event).expect("写入事件");
        seq
    })
}

/// 追加一条 `agenda.item_upserted`（载荷就是客户端写出的 `AgendaItem` 形状）。
fn append_upsert(state: &Arc<AppState>, account: AccountId, item: &AgendaItem) -> u64 {
    append_event(
        state,
        account,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(item).expect("日程条目必须可序列化"),
    )
}

/// 追加一条 `agenda.item_deleted`（`id` 用调用方给的线上表示）。
fn append_delete(state: &Arc<AppState>, account: AccountId, raw_id: &str) -> u64 {
    append_event(state, account, AGENDA_ITEM_DELETED, json!({ "id": raw_id }))
}

/// 构造一条合法的日程条目。
fn agenda_item(
    account: AccountId,
    id: EntityId,
    title: &str,
    start: i64,
    end: i64,
    revision: u64,
) -> AgendaItem {
    AgendaItem {
        note: None,
        related_item_id: None,
        workout: None,
        location: None,
        attachments: Vec::new(),
        check_in: None,
        detail: None,
        sync_mode: None,
        id,
        account_id: account,
        source_plugin: PluginId::parse("rein.timetable").expect("合法插件 ID"),
        source_entity_id: format!("course-{id}"),
        series_id: None,
        title: title.to_owned(),
        start_at_utc: Timestamp::from_millis(start),
        end_at_utc: Timestamp::from_millis(end),
        time_zone: None,
        all_day: false,
        recurrence: None,
        status: AgendaStatus::Confirmed,
        priority: Priority::Normal,
        action_route: Some("/timetable/course/42".to_owned()),
        revision,
    }
}

/// 响应里的 `items` 数组。
fn items_of(body: &Value) -> &Vec<Value> {
    body["items"].as_array().expect("items 必须是数组")
}

/// 响应里的 `events` 数组。
fn events_of(body: &Value) -> &Vec<Value> {
    body["events"].as_array().expect("events 必须是数组")
}

/// 1) 空流 → 空快照、`cursor = 0`，且绝不混入 `events` 键。
#[tokio::test]
async fn empty_stream_returns_empty_snapshot() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "空流也必须 200: {body}");
    assert!(items_of(&body).is_empty(), "空流不应有条目: {body}");
    assert_eq!(body["cursor"], 0, "从未建立的流高水位是 0: {body}");
    assert_eq!(body["has_more"], false);
    assert!(
        body.get("events").is_none(),
        "全量快照不能带 events 键（两种形态不混在一个响应里）: {body}"
    );
}

/// 2) 两条 `agenda.item_upserted` → 全量返回两条，`cursor = 2`。
#[tokio::test]
async fn snapshot_folds_upserts_into_items() {
    let state = shared_state();
    let account = AccountId::new();
    let first = agenda_item(
        account,
        EntityId::new(),
        "早课",
        BASE_MS,
        BASE_MS + HOUR_MS,
        1,
    );
    let second = agenda_item(
        account,
        EntityId::new(),
        "晚课",
        BASE_MS + 8 * HOUR_MS,
        BASE_MS + 9 * HOUR_MS,
        1,
    );
    append_upsert(&state, account, &first);
    append_upsert(&state, account, &second);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 2, "两条事件应折成两个条目: {body}");
    assert_eq!(body["cursor"], 2, "cursor 是本快照覆盖到的流高水位: {body}");
    assert_eq!(body["has_more"], false);

    // 顺序按（开始时间，结束时间，id）：早课在前。
    assert_eq!(items[0]["title"], "早课");
    assert_eq!(items[1]["title"], "晚课");
    assert_eq!(items[0]["start_at_utc"], BASE_MS);
    assert_eq!(items[0]["end_at_utc"], BASE_MS + HOUR_MS);
    assert_eq!(items[0]["status"], "confirmed");
    assert_eq!(items[0]["revision"], 1);
    let item_id = items[0]["item_id"].as_str().expect("item_id 必须是字符串");
    assert!(
        item_id.starts_with("ent_"),
        "条目 ID 必须规范化为带前缀的文本: {item_id}"
    );
    assert_eq!(
        items[0]["source_plugin"], "rein.timetable",
        "快照必须带渲染所需的插件字段: {body}"
    );
    assert!(
        body.get("events").is_none(),
        "全量快照不能带 events 键: {body}"
    );
}

/// 2b) 快照响应带 `workout`：有组明细时是结构化对象，没有时是 `null`。
///
/// 界面的「照着再练一遍」需要动作清单；标题里的摘要（`推日 · 9 个动作 29 组 9597.5kg`）
/// 不能代替它。
#[tokio::test]
async fn snapshot_exposes_workout_detail() {
    let state = shared_state();
    let account = AccountId::new();
    let plain = agenda_item(
        account,
        EntityId::new(),
        "普通课程",
        BASE_MS,
        BASE_MS + HOUR_MS,
        1,
    );
    let mut trained = agenda_item(
        account,
        EntityId::new(),
        "推日 · 1 个动作 2 组 960kg",
        BASE_MS + HOUR_MS,
        BASE_MS + 2 * HOUR_MS,
        1,
    );
    trained.workout = Some(WorkoutDetail {
        exercises: vec![WorkoutExercise {
            name: "杠铃卧推".to_owned(),
            sets: vec![
                WorkoutSet {
                    weight_kg: Some(40.0),
                    reps: Some(10),
                    warmup: true,
                    load_basis: None,
                    unilateral: None,
                },
                WorkoutSet {
                    weight_kg: Some(60.0),
                    reps: Some(8),
                    warmup: false,
                    load_basis: None,
                    unilateral: None,
                },
            ],
        }],
        heart_rate: None,
        run: None,
    });
    append_upsert(&state, account, &plain);
    append_upsert(&state, account, &trained);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 2, "{body}");
    // 字段恒在：不是训练就输出 null，调用方不必区分“缺键”与“没有明细”。
    assert!(items[0]["workout"].is_null(), "{body}");
    let workout = &items[1]["workout"];
    assert_eq!(workout["exercises"][0]["name"], "杠铃卧推");
    assert_eq!(workout["exercises"][0]["sets"][0]["weight_kg"], 40.0);
    assert_eq!(workout["exercises"][0]["sets"][0]["reps"], 10);
    assert_eq!(workout["exercises"][0]["sets"][0]["warmup"], true);
    assert_eq!(workout["exercises"][0]["sets"][1]["warmup"], false);
}

/// 3) 同 id 的 `agenda.item_upserted` 整份覆盖 → 仍是 1 条、新标题、revision 递增。
#[tokio::test]
async fn newer_upsert_replaces_title_and_revision() {
    let state = shared_state();
    let account = AccountId::new();
    let id = EntityId::new();
    let original = agenda_item(account, id, "旧标题", BASE_MS, BASE_MS + HOUR_MS, 1);
    let updated = agenda_item(account, id, "新标题", BASE_MS, BASE_MS + HOUR_MS, 2);
    append_upsert(&state, account, &original);
    append_upsert(&state, account, &updated);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 1, "同一 id 的 upsert 不得产生第二条: {body}");
    assert_eq!(items[0]["title"], "新标题", "必须整份覆盖为最新版本");
    assert_eq!(items[0]["revision"], 2, "revision 以载荷为准");
    assert_eq!(items[0]["item_id"], id.to_string());
    assert_eq!(body["cursor"], 2);
}

/// 4) `agenda.item_deleted` → 该条不再出现在全量快照里；重复删除幂等。
#[tokio::test]
async fn deleted_item_disappears_from_snapshot() {
    let state = shared_state();
    let account = AccountId::new();
    let kept = agenda_item(
        account,
        EntityId::new(),
        "保留",
        BASE_MS,
        BASE_MS + HOUR_MS,
        1,
    );
    let removed = agenda_item(
        account,
        EntityId::new(),
        "删除",
        BASE_MS + 2 * HOUR_MS,
        BASE_MS + 3 * HOUR_MS,
        1,
    );
    append_upsert(&state, account, &kept);
    append_upsert(&state, account, &removed);
    // 删除事件接受两种 id 表示：这里用带 `ent_` 前缀的规范文本。
    append_delete(&state, account, &removed.id.to_string());

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 1, "被删除的条目不得再出现: {body}");
    assert_eq!(items[0]["title"], "保留");
    assert_eq!(body["cursor"], 3, "删除事件也要推进 cursor");

    // 重复删除（以及用裸 UUID 表示的 id）是幂等的，不能让快照变成 500。
    append_delete(&state, account, &removed.id.as_uuid().to_string());
    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "删除未知条目必须幂等: {body}");
    assert_eq!(items_of(&body).len(), 1);
}

/// 5) `from` / `to` 在折叠之后过滤：完全在内 + 跨左边界的留下，完全在外的被裁掉。
#[tokio::test]
async fn window_filter_runs_after_folding() {
    let state = shared_state();
    let account = AccountId::new();
    let from = BASE_MS;
    let to = BASE_MS + 12 * HOUR_MS;
    let inside = agenda_item(
        account,
        EntityId::new(),
        "窗口内",
        BASE_MS + HOUR_MS,
        BASE_MS + 2 * HOUR_MS,
        1,
    );
    // 跨左边界：开始早于 `from`、结束晚于 `from`。
    let straddling = agenda_item(
        account,
        EntityId::new(),
        "跨边界",
        BASE_MS - HOUR_MS,
        BASE_MS + 60_000,
        1,
    );
    let outside = agenda_item(
        account,
        EntityId::new(),
        "窗口外",
        BASE_MS + 24 * HOUR_MS,
        BASE_MS + 25 * HOUR_MS,
        1,
    );
    append_upsert(&state, account, &inside);
    append_upsert(&state, account, &straddling);
    append_upsert(&state, account, &outside);

    let (status, body) = get_agenda(&state, account, &format!("from={from}&to={to}")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let titles: Vec<&str> = items_of(&body)
        .iter()
        .map(|item| item["title"].as_str().expect("title"))
        .collect();
    assert_eq!(
        titles,
        vec!["跨边界", "窗口内"],
        "只保留与 [from, to] 有交集的条目: {body}"
    );
    assert_eq!(
        body["cursor"], 3,
        "过滤只影响条目，cursor 仍是折叠到的高水位"
    );

    // 窗口与任何条目都不相交：空 items，但 cursor 仍前进（调用方继续增量读取）。
    let (status, body) = get_agenda(
        &state,
        account,
        &format!(
            "from={}&to={}",
            BASE_MS + 48 * HOUR_MS,
            BASE_MS + 49 * HOUR_MS
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(items_of(&body).is_empty(), "窗口外没有条目: {body}");
    assert_eq!(body["cursor"], 3);
}

/// 6) `from > to` → 400（两个都解析成功却互相矛盾的窗口不能被静默纠正）。
#[tokio::test]
async fn from_after_to_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_agenda(&state, account, "from=2000&to=1000").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    assert!(
        body["message"].as_str().is_some_and(|m| m.contains("from")),
        "错误信息必须指出是 from/to 的顺序问题: {body}"
    );

    // 相等的端点合法（单点窗口），必须 200。
    let (status, body) = get_agenda(&state, account, "from=1000&to=1000").await;
    assert_eq!(status, StatusCode::OK, "from == to 必须合法: {body}");
}

/// 7) `after_seq` → 增量形态：只含 `seq > after_seq` 的事件，且不带 `items` 键。
#[tokio::test]
async fn incremental_returns_events_after_cursor() {
    let state = shared_state();
    let account = AccountId::new();
    let id = EntityId::new();
    append_upsert(
        &state,
        account,
        &agenda_item(account, id, "一", BASE_MS, BASE_MS + HOUR_MS, 1),
    );
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "二",
            BASE_MS + HOUR_MS,
            BASE_MS + 2 * HOUR_MS,
            1,
        ),
    );
    append_upsert(
        &state,
        account,
        &agenda_item(account, id, "一改", BASE_MS, BASE_MS + HOUR_MS, 2),
    );
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "三",
            BASE_MS + 3 * HOUR_MS,
            BASE_MS + 4 * HOUR_MS,
            1,
        ),
    );

    let (status, body) = get_agenda(&state, account, "after_seq=2&limit=10").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let events = events_of(&body);
    assert_eq!(events.len(), 2, "只返回 seq > 2 的事件: {body}");
    assert_eq!(events[0]["seq"], 3);
    assert_eq!(events[0]["kind"], AGENDA_ITEM_UPSERTED);
    assert_eq!(
        events[0]["payload"]["title"], "一改",
        "增量必须原样转发事件载荷，不折叠: {body}"
    );
    assert_eq!(events[1]["seq"], 4);
    assert_eq!(body["cursor"], 4);
    assert_eq!(body["has_more"], false);
    assert!(
        body.get("items").is_none(),
        "增量形态不能带 items 键（两种形态不混在一个响应里）: {body}"
    );

    // 增量分页：limit=1 只取一页，has_more 如实报告。
    let (status, body) = get_agenda(&state, account, "after_seq=1&limit=1").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(events_of(&body).len(), 1);
    assert_eq!(events_of(&body)[0]["seq"], 2);
    assert_eq!(body["cursor"], 2);
    assert_eq!(body["has_more"], true);
}

/// 8) `after_seq` 超过高水位 → 200 + 空 `events` + `cursor = 高水位`（不是 409）。
#[tokio::test]
async fn cursor_beyond_high_water_is_empty_not_conflict() {
    let state = shared_state();
    let account = AccountId::new();
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "一",
            BASE_MS,
            BASE_MS + HOUR_MS,
            1,
        ),
    );
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "二",
            BASE_MS + HOUR_MS,
            BASE_MS + 2 * HOUR_MS,
            1,
        ),
    );

    let (status, body) = get_agenda(&state, account, "after_seq=99").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "轮询超过高水位是正常情形，不能变成错误: {body}"
    );
    assert!(events_of(&body).is_empty(), "{body}");
    assert_eq!(body["cursor"], 2, "cursor 对齐到高水位: {body}");
    assert_eq!(body["has_more"], false);

    // 追平高水位同样是 200 + 空页。
    let (status, body) = get_agenda(&state, account, "after_seq=2").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(events_of(&body).is_empty());
    assert_eq!(body["cursor"], 2);
}

/// 9) 未知 kind → 折叠时跳过，但 cursor 照常前进；增量形态原样返回它。
#[tokio::test]
async fn unknown_kind_is_skipped_but_cursor_advances() {
    let state = shared_state();
    let account = AccountId::new();
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "一",
            BASE_MS,
            BASE_MS + HOUR_MS,
            1,
        ),
    );
    // 人工混入一条非日程事件（排查时手工写入、或未来扩展的 kind）。
    append_event(&state, account, "run.delta", json!({ "text": "不是日程" }));
    append_upsert(
        &state,
        account,
        &agenda_item(
            account,
            EntityId::new(),
            "二",
            BASE_MS + HOUR_MS,
            BASE_MS + 2 * HOUR_MS,
            1,
        ),
    );

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 2, "未知 kind 不得变成条目: {body}");
    assert_eq!(
        body["cursor"], 3,
        "跳过事件但 cursor 必须覆盖它，否则轮询永远停在同一条: {body}"
    );

    // 增量形态是原始事件流：未知 kind 也要如实返回，订阅者自己决定怎么处理。
    let (status, body) = get_agenda(&state, account, "after_seq=0&limit=10").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let events = events_of(&body);
    assert_eq!(events.len(), 3);
    assert_eq!(events[1]["kind"], "run.delta");
    assert_eq!(body["cursor"], 3);
}

/// 10) 全量快照分页：`limit=1` + `offset` 逐条拿全，`has_more` 正确；`limit=0` 取上限。
#[tokio::test]
async fn snapshot_pages_by_limit_and_offset() {
    let state = shared_state();
    let account = AccountId::new();
    for (index, title) in ["一", "二", "三"].iter().enumerate() {
        let start = BASE_MS + (index as i64) * HOUR_MS;
        append_upsert(
            &state,
            account,
            &agenda_item(
                account,
                EntityId::new(),
                title,
                start,
                start + 30 * 60_000,
                1,
            ),
        );
    }

    let (status, body) = get_agenda(&state, account, "limit=1").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 1);
    assert_eq!(items_of(&body)[0]["title"], "一");
    assert_eq!(body["has_more"], true, "还有条目没返回时必须报告 has_more");
    assert_eq!(body["cursor"], 3, "cursor 始终覆盖整条流，而不是只到本页");

    let (status, body) = get_agenda(&state, account, "limit=1&offset=1").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 1);
    assert_eq!(items_of(&body)[0]["title"], "二");
    assert_eq!(body["has_more"], true);

    let (status, body) = get_agenda(&state, account, "limit=1&offset=2").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 1);
    assert_eq!(items_of(&body)[0]["title"], "三");
    assert_eq!(body["has_more"], false, "最后一页不得报告 has_more");

    // offset 越界：空页而不是错误。
    let (status, body) = get_agenda(&state, account, "limit=1&offset=99").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(items_of(&body).is_empty());
    assert_eq!(body["has_more"], false);

    // `limit=0` 按文档收敛到上限（500）：三条一次拿到。
    let (status, body) = get_agenda(&state, account, "limit=0").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 3);
    assert_eq!(body["has_more"], false);
}

/// 11) 历史被裁剪 → 409 `RESYNC_REQUIRED` + `reason = trimmed`，绝不返回残缺快照。
#[tokio::test]
async fn trimmed_history_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    for index in 0..3 {
        let start = BASE_MS + index * HOUR_MS;
        append_upsert(
            &state,
            account,
            &agenda_item(account, EntityId::new(), "条目", start, start + 60_000, 1),
        );
    }
    let removed = state
        .with_backend_mut(|backend| {
            backend.trim_stream(
                account,
                &StreamId::agenda(account),
                RetentionPolicy::new(1, 86_400_000),
                Timestamp::system_now(),
            )
        })
        .expect("内存后端裁剪不应失败");
    assert_eq!(removed, 2, "只保留最新一条");

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "被裁剪后不能返回残缺快照: {body}"
    );
    assert_eq!(body["error"], "RESYNC_REQUIRED");
    assert_eq!(body["reason"], "trimmed");
    assert_eq!(body["cursor"], 3, "409 必须告诉客户端服务端高水位");
    assert_eq!(
        body["stream"].as_str(),
        Some(StreamId::agenda(account).to_string().as_str())
    );
    assert!(body.get("items").is_none(), "409 不得夹带残段: {body}");

    // 显式 after_seq=0 同样不可增量读取。
    let (status, body) = get_agenda(&state, account, "after_seq=0").await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["reason"], "trimmed");

    // 已经追平高水位：正常空页。
    let (status, body) = get_agenda(&state, account, "after_seq=3").await;
    assert_eq!(status, StatusCode::OK, "追平高水位必须 200: {body}");
    assert!(events_of(&body).is_empty());
    assert_eq!(body["cursor"], 3);
}

/// 12) 已知 kind 的载荷损坏 → 跳过并计数，**不再** 500。
///
/// 语义变更的理由：一条坏载荷曾让该账号的日程**永久**读不出来，而其余数据是好的。
/// 静默跳过同样不可接受（快照「看起来完整、实际缺条目」）。折中是跳过坏事件、
/// 在响应里带 `corrupt_events` 让调用方知道这份快照少了东西。
#[tokio::test]
async fn corrupt_upsert_payload_is_skipped_and_counted() {
    let state = shared_state();
    let account = AccountId::new();
    // `CommandService` 只校验“载荷是非空 object”，不校验 AgendaItem 字段；
    // 这种事件一旦落库，任何折叠它的消费者都必须报错而不是猜。
    append_event(
        &state,
        account,
        AGENDA_ITEM_UPSERTED,
        json!({ "title": "缺少 id" }),
    );

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["items"].as_array().map(Vec::len), Some(0), "{body}");
    assert_eq!(body["corrupt_events"], 1, "坏事件必须被计数，不能静默丢弃");

    // 增量形态不折叠，所以仍能如实返回这条事件（订阅者会自己发现它不可投影）。
    let (status, body) = get_agenda(&state, account, "after_seq=0").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(events_of(&body).len(), 1);
    assert_eq!(events_of(&body)[0]["kind"], AGENDA_ITEM_UPSERTED);
}

/// 13) 载荷账号与事件账号不一致 → 跳过并计数（不能把别人的条目读进本账号的快照）。
#[tokio::test]
async fn upsert_with_foreign_account_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();
    let foreign = AccountId::new();
    let item = agenda_item(
        foreign,
        EntityId::new(),
        "别人的日程",
        BASE_MS,
        BASE_MS + HOUR_MS,
        1,
    );
    append_upsert(&state, account, &item);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["items"].as_array().map(Vec::len), Some(0), "{body}");
    assert_eq!(body["corrupt_events"], 1);
}

/// 14) 账号隔离：B 读不到 A 的日程，自己的流仍是空快照。
#[tokio::test]
async fn agenda_streams_are_isolated_by_account() {
    let state = shared_state();
    let owner = AccountId::new();
    let other = AccountId::new();
    append_upsert(
        &state,
        owner,
        &agenda_item(
            owner,
            EntityId::new(),
            "私有日程",
            BASE_MS,
            BASE_MS + HOUR_MS,
            1,
        ),
    );

    let (status, body) = get_agenda(&state, other, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(items_of(&body).is_empty(), "不得看到别的账号的条目: {body}");
    assert_eq!(body["cursor"], 0, "别的账号的流与本次请求无关: {body}");
}

/// 15) `v` 字段：事件信封的协议版本不影响折叠（读路径只看 kind 与载荷）。
#[tokio::test]
async fn protocol_version_of_stored_event_is_not_reinterpreted() {
    let state = shared_state();
    let account = AccountId::new();
    let item = agenda_item(
        account,
        EntityId::new(),
        "条目",
        BASE_MS,
        BASE_MS + HOUR_MS,
        1,
    );
    let payload = serde_json::to_value(&item).expect("日程条目必须可序列化");
    let seq = state.with_backend_mut(|backend| {
        let stream = StreamId::agenda(account);
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        let event = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: account,
            channel: stream.clone(),
            stream_id: stream.clone(),
            seq,
            kind: EventKind::parse(AGENDA_ITEM_UPSERTED).expect("合法事件种类"),
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            correlation_id: None,
            server_ts: Timestamp::from_millis(BASE_MS),
            payload,
        };
        EventSink::append(backend, &event).expect("写入事件");
        seq
    });
    assert_eq!(seq, 1);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(items_of(&body).len(), 1);
    assert_eq!(body["cursor"], 1);
}

/// 2c) 跑步条目：workout.run 原样返回，且没有组明细时不得伪造力量得分。
///
/// 这是「跑步不污染运动分析」的服务端一半：壳侧按 kind 分开统计，服务端不能
/// 把一条 run-only 的训练算成 0 分 + 「未分类」。
#[tokio::test]
async fn snapshot_exposes_run_summary_without_strength_score() {
    use rein_domain::ids::RunTrackId;
    use rein_domain::run::{
        RunAlgorithm, RunGoal, RunSource, RunSplit, RunSummary, RunTrackRef, TrackEncoding,
    };

    let state = shared_state();
    let account = AccountId::new();
    let mut run_item = agenda_item(
        account,
        EntityId::new(),
        "户外跑 · 5.23 km",
        BASE_MS,
        BASE_MS + 30 * 60 * 1_000,
        1,
    );
    run_item.workout = Some(WorkoutDetail {
        exercises: Vec::new(),
        heart_rate: None,
        run: Some(RunSummary {
            distance_m: 5_230,
            duration_s: 1_830,
            moving_s: 1_790,
            paused_s: 20,
            auto_paused_s: 20,
            auto_pause_count: 2,
            avg_pace_s_per_km: Some(342),
            best_pace_s_per_km: Some(330),
            elevation_gain_m: Some(84),
            elevation_loss_m: Some(79),
            kcal: Some(412),
            kcal_source: Some(rein_domain::run::KcalSource::Acsm),
            splits: vec![RunSplit {
                index: 1,
                distance_m: 1_000,
                duration_s: 342,
                pace_s_per_km: Some(342),
                ascent_m: Some(12),
                suspect: false,
            }],
            gaps: rein_domain::run::RunGapSummary {
                count: 1,
                seconds: 12,
                meters: 30,
            },
            track: RunTrackRef {
                id: RunTrackId::new(),
                points: 4_321,
                encoding: TrackEncoding::V1,
                distance_m: 5_230,
                synced: false,
                bytes: Some(48_000),
            },
            goal: RunGoal::Open,
            goal_achieved: None,
            source: RunSource::Gps,
            algorithm: RunAlgorithm::ReinRunV1,
            started_at_ms: BASE_MS,
            ended_at_ms: BASE_MS + 1_830_000,
        }),
    });
    append_upsert(&state, account, &run_item);

    let (status, body) = get_agenda(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 1, "{body}");
    let run = &items[0]["workout"]["run"];
    assert_eq!(run["distance_m"], 5_230, "{body}");
    assert_eq!(run["algorithm"], "rein_run_v1", "{body}");
    assert_eq!(run["splits"][0]["pace_s_per_km"], 342, "{body}");
    assert!(items[0]["score"].is_null(), "跑步不能伪造力量得分：{body}");
}
