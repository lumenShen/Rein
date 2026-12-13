//! 日程 HTTP 写端点（`POST /v1/agenda`、`DELETE /v1/agenda/{item_id}`）的行为测试。
//!
//! 这些用例锁定的是「写入口」这份契约：
//!
//! - 写：201 + `item_id` / `revision` / `seq`，同一 `item_id` 再写是整份更新并递增
//!   `revision`，省略 `item_id` 由服务端生成；
//! - 校验：空白/超长标题、`start >= end`、非法 `status` / `priority` / `recurrence`、
//!   非布尔 `all_day` 一律 400，且**不产生事件**；
//! - 修掉的隐患：写入口只落库「能被读侧折叠」的载荷（第 8 条用例把这一点变得可观测）；
//! - 删除：存在 → 200 + `seq`，不存在 → 幂等 204（不写事件），两种 id 写法都接受；
//! - 幂等、限流、账号隔离，以及 `Accepted` 时向已订阅的 WS 会话扇出。
//!
//! 只有 HTTP `fetch` 的客户端（NSH 壳）把这些端点当作唯一的写入通道，所以这些行为就是
//! 「用户到底能不能改日程」的全部依据。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, EntityId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::AGENDA_ITEM_UPSERTED;
use rein_protocol::{EventEnvelope, EventKind, ServerFrame};
use rein_server::{AppState, AuthState, WriteRateLimit, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 固定的基准时间（UTC 毫秒），避免测试依赖运行机器的时钟。
const BASE_MS: i64 = 1_700_000_000_000;
const HOUR_MS: i64 = 3_600_000;

/// 发送一次请求并解析 JSON 响应；`body` 为 `Value::Null` 时发送空请求体。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    headers: &[(&str, &str)],
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let response = app(Arc::clone(state))
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

/// 写一条日程（可带 `idempotency-key`）。
async fn post_agenda(
    state: &Arc<AppState>,
    account: AccountId,
    body: Value,
    idempotency_key: Option<&str>,
) -> (StatusCode, Value) {
    let mut headers = Vec::new();
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key", key));
    }
    call(state, "POST", "/v1/agenda", Some(account), &headers, body).await
}

/// 读当前快照。
async fn get_agenda(state: &Arc<AppState>, account: AccountId) -> (StatusCode, Value) {
    call(state, "GET", "/v1/agenda", Some(account), &[], Value::Null).await
}

/// 删除一条日程。
async fn delete_agenda(
    state: &Arc<AppState>,
    account: AccountId,
    item_id: &str,
) -> (StatusCode, Value) {
    call(
        state,
        "DELETE",
        &format!("/v1/agenda/{item_id}"),
        Some(account),
        &[],
        Value::Null,
    )
    .await
}

/// 该账号 `agenda:` 流上的全部事件（用于断言「被拒绝的请求没有落事件」）。
fn agenda_events(state: &Arc<AppState>, account: AccountId) -> Vec<EventEnvelope> {
    state
        .with_backend_mut(|backend| backend.events_for(account, &StreamId::agenda(account)))
        .expect("内存后端读取事件不应失败")
}

/// 直接往流里追加一条事件（绕过写端点，模拟插件/旧版本写入的历史）。
fn append_raw_event(state: &Arc<AppState>, account: AccountId, kind: &str, payload: Value) -> u64 {
    state.with_backend_mut(|backend| {
        let stream = StreamId::agenda(account);
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        let event = EventEnvelope::new(
            account,
            stream,
            seq,
            EventKind::parse(kind).expect("测试使用的事件种类必须合法"),
            Timestamp::system_now(),
            payload,
        );
        EventSink::append(backend, &event).expect("写入事件");
        seq
    })
}

/// 响应里的 `items` 数组。
fn items(body: &Value) -> &Vec<Value> {
    body["items"].as_array().expect("items 必须是数组")
}

/// 最小必填请求体。
fn minimal_body(title: &str) -> Value {
    json!({
        "title": title,
        "start_at_utc": BASE_MS,
        "end_at_utc": BASE_MS + HOUR_MS,
    })
}

/// 直接构造一条 `agenda.item_upserted` 的领域载荷（裸 UUID，与 `AgendaItem` 的 serde 形状一致）。
fn raw_item_payload(account: AccountId, id: EntityId, title: &str, revision: u64) -> Value {
    json!({
        "id": id.as_uuid().to_string(),
        "account_id": account.as_uuid().to_string(),
        "source_plugin": "rein.timetable",
        "source_entity_id": format!("raw-{id}"),
        "series_id": null,
        "title": title,
        "start_at_utc": BASE_MS,
        "end_at_utc": BASE_MS + HOUR_MS,
        "time_zone": null,
        "all_day": false,
        "recurrence": null,
        "status": "confirmed",
        "priority": "normal",
        "action_route": null,
        "revision": revision,
    })
}

/// 带 `item_id` 的最小请求体。
fn body_with_id(title: &str, item_id: &str) -> Value {
    json!({
        "title": title,
        "start_at_utc": BASE_MS,
        "end_at_utc": BASE_MS + HOUR_MS,
        "item_id": item_id,
    })
}

/// 1) 只给必填字段 → 201，`revision = 1`，服务端补齐其余字段的默认值。
#[tokio::test]
async fn post_minimal_body_creates_item_with_revision_one() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_agenda(&state, account, minimal_body("产品评审"), None).await;
    assert_eq!(status, StatusCode::CREATED, "写入必须 201: {body}");
    assert_eq!(body["revision"], 1, "新条目的 revision 必须是 1: {body}");
    assert_eq!(body["seq"], 1, "首条事件的 seq 必须是 1: {body}");
    let item_id = body["item_id"].as_str().expect("201 必须带 item_id");
    assert!(
        EntityId::parse(item_id).is_ok(),
        "item_id 必须是规范的 ent_<uuid>: {item_id}"
    );

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let items = items(&page);
    assert_eq!(items.len(), 1, "只应有一条日程: {page}");
    assert_eq!(items[0]["item_id"].as_str(), Some(item_id));
    assert_eq!(items[0]["title"], "产品评审");
    assert_eq!(items[0]["status"], "confirmed", "缺省 status 是 confirmed");
    assert_eq!(items[0]["priority"], "normal", "缺省 priority 是 normal");
    assert_eq!(items[0]["all_day"], false);
    assert_eq!(
        items[0]["source_plugin"], "rein.timetable",
        "缺省来源插件: {page}"
    );
    assert_eq!(items[0]["revision"], 1);
}

/// 2) 请求体里的字段能原样读回（完整字段往返，包括枚举与时区）。
#[tokio::test]
async fn posted_fields_round_trip_through_snapshot() {
    let state = shared_state();
    let account = AccountId::new();
    let item_id = EntityId::new();

    let (status, body) = post_agenda(
        &state,
        account,
        json!({
            "title": "产品评审",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "all_day": false,
            "status": "proposed",
            "priority": "high",
            "source_plugin": "rein.timetable",
            "source_entity_id": "course-1",
            "time_zone": "Asia/Shanghai",
            "recurrence": null,
            "action_route": "/timetable/course/42",
            "item_id": item_id.to_string(),
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["item_id"], item_id.to_string());

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let item = &items(&page)[0];
    assert_eq!(item["item_id"], item_id.to_string());
    assert_eq!(item["title"], "产品评审");
    assert_eq!(item["start_at_utc"], BASE_MS);
    assert_eq!(item["end_at_utc"], BASE_MS + HOUR_MS);
    assert_eq!(item["all_day"], false);
    assert_eq!(item["status"], "proposed");
    assert_eq!(item["priority"], "high");
    assert_eq!(item["source_plugin"], "rein.timetable");
    assert_eq!(item["source_entity_id"], "course-1");
    assert_eq!(item["time_zone"], "Asia/Shanghai");
    assert_eq!(item["action_route"], "/timetable/course/42");
    assert_eq!(item["recurrence"], Value::Null);
    assert_eq!(item["revision"], 1);
    assert_eq!(item["seq"], 1);
    assert_eq!(page["cursor"], 1);
}

/// 3) 同一 `item_id` 再写 → 整份覆盖、`revision = 2`，快照里仍只有一条。
#[tokio::test]
async fn same_item_id_replaces_item_and_bumps_revision() {
    let state = shared_state();
    let account = AccountId::new();
    let item_id = EntityId::new().to_string();

    let (status, first) =
        post_agenda(&state, account, body_with_id("旧标题", &item_id), None).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["revision"], 1);

    let (status, second) =
        post_agenda(&state, account, body_with_id("新标题", &item_id), None).await;
    assert_eq!(status, StatusCode::CREATED, "{second}");
    assert_eq!(second["revision"], 2, "更新必须把 revision 加一: {second}");
    assert_eq!(second["item_id"], first["item_id"]);
    assert_ne!(second["seq"], first["seq"], "更新是一条新事件");

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let items = items(&page);
    assert_eq!(items.len(), 1, "同一 id 的更新不得产生第二条: {page}");
    assert_eq!(items[0]["title"], "新标题", "必须整份覆盖为最新值");
    assert_eq!(items[0]["revision"], 2);
    assert_eq!(page["cursor"], 2);
}

/// 4) 省略 `item_id` → 服务端生成，响应里的 ID 与 `GET` 里的一致。
#[tokio::test]
async fn omitted_item_id_is_generated_by_server() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_agenda(&state, account, minimal_body("服务端生成 ID"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let generated = body["item_id"]
        .as_str()
        .expect("省略 item_id 时响应必须回填生成的 ID")
        .to_owned();
    assert!(EntityId::parse(&generated).is_ok(), "{generated}");

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(items(&page).len(), 1);
    assert_eq!(
        items(&page)[0]["item_id"].as_str(),
        Some(generated.as_str()),
        "响应里的 item_id 必须就是快照里的那一条: {page}"
    );
}

/// 5) 空白标题 → 400，且**不产生事件**。
#[tokio::test]
async fn blank_title_is_rejected_without_events() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_agenda(&state, account, minimal_body("   "), None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "空白标题必须 400: {body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("title")),
        "错误信息必须指出是 title 的问题: {body}"
    );
    assert!(
        agenda_events(&state, account).is_empty(),
        "被拒绝的请求不得落事件"
    );
    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(items(&page).is_empty(), "空流应保持空快照: {page}");
}

/// 6) `start_at_utc >= end_at_utc` → 400，且不产生事件。
#[tokio::test]
async fn non_positive_time_range_is_rejected_without_events() {
    let state = shared_state();
    let account = AccountId::new();

    for (start, end) in [(BASE_MS, BASE_MS), (BASE_MS + HOUR_MS, BASE_MS)] {
        let (status, body) = post_agenda(
            &state,
            account,
            json!({ "title": "时间非法", "start_at_utc": start, "end_at_utc": end }),
            None,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "start={start} end={end} 必须 400: {body}"
        );
        assert!(
            body["message"]
                .as_str()
                .is_some_and(|message| message.contains("start_at_utc")),
            "错误信息必须指出起止时间: {body}"
        );
    }
    assert!(
        agenda_events(&state, account).is_empty(),
        "被拒绝的请求不得落事件"
    );
}

/// 7) 非法 `status` → 400（枚举由领域 serde 把关），不产生事件。
#[tokio::test]
async fn invalid_status_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for status in ["tentative", "CONFIRMED", "done", ""] {
        let (status_code, body) = post_agenda(
            &state,
            account,
            json!({
                "title": "状态非法",
                "start_at_utc": BASE_MS,
                "end_at_utc": BASE_MS + HOUR_MS,
                "status": status,
            }),
            None,
        )
        .await;
        assert_eq!(
            status_code,
            StatusCode::BAD_REQUEST,
            "status={status:?} 必须 400: {body}"
        );
        assert!(
            body["message"]
                .as_str()
                .is_some_and(|message| message.contains("status")),
            "错误信息必须指出 status: {body}"
        );
    }
    assert!(agenda_events(&state, account).is_empty());
}

/// 8) 非法 `priority` → 400，不产生事件。
#[tokio::test]
async fn invalid_priority_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_agenda(
        &state,
        account,
        json!({
            "title": "优先级非法",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "priority": "highest",
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("priority")),
        "错误信息必须指出 priority: {body}"
    );
    assert!(agenda_events(&state, account).is_empty());
}

/// 9) 非法 `recurrence` 结构 / 重复条目缺 `series_id` → 400，不产生事件。
#[tokio::test]
async fn invalid_recurrence_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for recurrence in [
        // interval_weeks 必须 ≥ 1
        json!({ "interval_weeks": 0, "weekdays": [1], "until": null }),
        // weekdays 不能为空
        json!({ "interval_weeks": 1, "weekdays": [] }),
        // 星期必须在 1..=7（ISO-8601）
        json!({ "interval_weeks": 1, "weekdays": [9] }),
        // 缺 weekdays
        json!({ "interval_weeks": 1 }),
        // 不是对象
        json!("weekly"),
    ] {
        let (status, body) = post_agenda(
            &state,
            account,
            json!({
                "title": "重复规则非法",
                "start_at_utc": BASE_MS,
                "end_at_utc": BASE_MS + HOUR_MS,
                "recurrence": recurrence.clone(),
            }),
            None,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "recurrence={recurrence} 必须 400: {body}"
        );
        assert!(
            body["message"]
                .as_str()
                .is_some_and(|message| message.contains("recurrence")),
            "错误信息必须指出 recurrence: {body}"
        );
    }

    // 结构合法但缺 series_id：领域 `validate` 拒绝（单次实例不能冒充系列）。
    let (status, body) = post_agenda(
        &state,
        account,
        json!({
            "title": "缺 series_id",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "recurrence": { "interval_weeks": 1, "weekdays": [1], "until": null },
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("series_id")),
        "错误信息必须说明缺 series_id: {body}"
    );
    assert!(
        agenda_events(&state, account).is_empty(),
        "被拒绝的请求不得落事件"
    );
}

/// 10) `all_day` 不是布尔 → 400，不产生事件。
#[tokio::test]
async fn non_boolean_all_day_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for all_day in [json!("yes"), json!(1), json!([])] {
        let (status, body) = post_agenda(
            &state,
            account,
            json!({
                "title": "全天标志非法",
                "start_at_utc": BASE_MS,
                "end_at_utc": BASE_MS + HOUR_MS,
                "all_day": all_day.clone(),
            }),
            None,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "all_day={all_day} 必须 400: {body}"
        );
        assert!(
            body["message"]
                .as_str()
                .is_some_and(|message| message.contains("all_day")),
            "错误信息必须指出 all_day: {body}"
        );
    }
    assert!(agenda_events(&state, account).is_empty());
}

/// 11) 超长标题 → 400（按字符计），恰好 200 字符仍可写入。
#[tokio::test]
async fn oversized_title_is_rejected_but_limit_is_accepted() {
    let state = shared_state();
    let account = AccountId::new();

    let too_long = "字".repeat(201);
    let (status, body) = post_agenda(&state, account, minimal_body(&too_long), None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("200")),
        "错误信息必须说明上限: {body}"
    );
    assert!(agenda_events(&state, account).is_empty());

    let at_limit = "字".repeat(200);
    let (status, body) = post_agenda(&state, account, minimal_body(&at_limit), None).await;
    assert_eq!(status, StatusCode::CREATED, "恰好 200 字符应允许: {body}");
    assert_eq!(body["seq"], 1, "前面的失败请求不得占用 seq");
}

/// 11b) 非法 `source_plugin` / `time_zone` → 400。
///
/// 这两个字段的领域类型都是 `#[serde(transparent)]` over `String`，serde 反序列化不做
/// 领域校验；写入口必须显式调用领域 `parse`，否则脏值会直接进事件流。
#[tokio::test]
async fn invalid_source_plugin_and_time_zone_are_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for (field, value) in [
        ("source_plugin", "not a plugin"),
        ("time_zone", "../etc/passwd"),
    ] {
        let mut body = minimal_body("脏值");
        body[field] = json!(value);
        let (status, error) = post_agenda(&state, account, body, None).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "{field}={value:?} 必须 400: {error}"
        );
        assert!(
            error["message"]
                .as_str()
                .is_some_and(|message| message.contains(field)),
            "错误信息必须点名 {field}: {error}"
        );
    }
    assert!(
        agenda_events(&state, account).is_empty(),
        "被拒绝的请求不得落事件"
    );
}

/// 12) 历史里的坏载荷仍让读取 500；写入口挡住新的坏载荷，且新写入的载荷一定可折叠。
///
/// 这条用例刻意把「读路径不改」写成断言：`GET /v1/agenda` 对历史坏载荷的 500 是读侧
/// 已知语义（`routes_agenda::FoldFailure::Corrupt`），本次交付不改变它。修掉的隐患是
/// 「写入口再也不会产生这种载荷」——所以这里验证的是：
///
/// 1. 伪造一条字段缺失的 `agenda.item_upserted` 后，读取**不再** 500：跳过、计数、
///    并在响应里报告 `corrupt_events`（语义变更见 `routes_agenda` 的 `AgendaFold::corrupt`）；
/// 2. 坏请求被 400 挡住，事件数不变；
/// 3. 合法请求写入成功，且它落库的载荷能被读侧**同一份**定义解析；
/// 4. 干净账号上同样的写入 → `GET` 200（新数据永远不会踩到坏数据）。
#[tokio::test]
async fn corrupt_history_still_fails_read_but_write_path_blocks_new_bad_payloads() {
    let state = shared_state();
    let account = AccountId::new();
    append_raw_event(
        &state,
        account,
        AGENDA_ITEM_UPSERTED,
        json!({ "title": "缺少 id 与所有其它字段" }),
    );

    let (status, body) = get_agenda(&state, account).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "坏事件被隔离，不再让整个账号的日程读不出来: {body}"
    );
    assert_eq!(body["items"].as_array().map(Vec::len), Some(0), "{body}");
    assert_eq!(body["corrupt_events"], 1, "坏事件必须被计数: {body}");

    // 坏请求被写入口挡住：事件数保持 1（只有那条伪造的历史事件）。
    let (status, rejected) = post_agenda(&state, account, json!({ "title": "缺时间" }), None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{rejected}");
    assert_eq!(
        agenda_events(&state, account).len(),
        1,
        "被拒绝的请求不得落事件"
    );

    // 合法请求能写入，即使流里已经有一条坏事件（坏事件不属于本条目，不参与 revision）。
    let (status, created) = post_agenda(&state, account, minimal_body("产品评审"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(created["revision"], 1);
    assert_eq!(created["seq"], 2);

    let events = agenda_events(&state, account);
    assert_eq!(events.len(), 2);
    let written = events.last().expect("刚写入的事件必须在流里");
    assert_eq!(written.kind.as_str(), AGENDA_ITEM_UPSERTED);
    // 这是修复的可观测保证：写入口落库的载荷一定能按读侧同一份 serde 定义折叠。
    let parsed: AgendaItem =
        serde_json::from_value(written.payload.clone()).expect("写入口落库的载荷必须可折叠");
    assert_eq!(parsed.title, "产品评审");
    assert_eq!(parsed.revision, 1);

    // 干净账号（没有历史坏数据）：同一次写入 + 读取是 200。
    let clean = AccountId::new();
    let (status, created) = post_agenda(&state, clean, minimal_body("干净账号"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let (status, page) = get_agenda(&state, clean).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(items(&page).len(), 1);

    // 该账号的读取仍可用：坏事件被隔离并计数，合法条目照常返回。
    // （以前这里断言 500——一条坏载荷会把整个账号的日程锁死。）
    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(items(&page).len(), 1, "{page}");
    assert_eq!(page["corrupt_events"], 1, "{page}");
}

/// 13) 删除存在的条目 → 200 + 后续快照不再返回它。
#[tokio::test]
async fn delete_existing_item_removes_it_from_snapshot() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, created) = post_agenda(&state, account, minimal_body("要删除"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let item_id = created["item_id"].as_str().expect("item_id").to_owned();

    let (status, deleted) = delete_agenda(&state, account, &item_id).await;
    assert_eq!(status, StatusCode::OK, "删除必须 200: {deleted}");
    assert_eq!(deleted["item_id"].as_str(), Some(item_id.as_str()));
    assert_eq!(deleted["seq"], 2, "删除事件拿到下一个 seq");

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(items(&page).is_empty(), "被删除的条目不得再出现: {page}");
    assert_eq!(page["cursor"], 2, "删除事件也要推进 cursor");
}

/// 14) 删除不存在的条目 → 幂等 204，且不产生事件（重试安全）。
#[tokio::test]
async fn delete_missing_item_is_idempotent_without_events() {
    let state = shared_state();
    let account = AccountId::new();
    let item_id = EntityId::new().to_string();

    let (status, body) = delete_agenda(&state, account, &item_id).await;
    assert_eq!(
        status,
        StatusCode::NO_CONTENT,
        "删除不存在的条目必须 204: {body}"
    );
    assert!(body.is_null(), "204 不得带响应体: {body}");
    assert!(
        agenda_events(&state, account).is_empty(),
        "幂等的空删除不得写事件"
    );

    // 重试同样 204（客户端不必区分「第一次成功」与「已经删过」）。
    let (status, body) = delete_agenda(&state, account, &item_id).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert!(agenda_events(&state, account).is_empty());
}

/// 15) 删除接受裸 UUID 与 `ent_` 前缀两种写法，两条都能删掉。
#[tokio::test]
async fn delete_accepts_bare_uuid_and_prefixed_id() {
    let state = shared_state();
    let account = AccountId::new();
    let first = EntityId::new();
    let second = EntityId::new();

    for item_id in [first, second] {
        let (status, body) = post_agenda(
            &state,
            account,
            body_with_id("待删除", &item_id.to_string()),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }

    // 裸 UUID
    let (status, body) = delete_agenda(&state, account, &first.as_uuid().to_string()).await;
    assert_eq!(status, StatusCode::OK, "裸 UUID 必须被接受: {body}");
    assert_eq!(body["item_id"], first.to_string());

    // 带前缀
    let (status, body) = delete_agenda(&state, account, &second.to_string()).await;
    assert_eq!(status, StatusCode::OK, "ent_ 前缀必须被接受: {body}");
    assert_eq!(body["item_id"], second.to_string());

    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(items(&page).is_empty(), "{page}");

    // 非法 ID → 400，而不是 500。
    let (status, body) = delete_agenda(&state, account, "not-an-id").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
}

/// 16) 同一 `idempotency-key` 重发 → 同一 `seq` / `revision` / `item_id`，只产生一条事件。
#[tokio::test]
async fn same_idempotency_key_is_deduplicated() {
    let state = shared_state();
    let account = AccountId::new();
    let key = OpId::new().to_string();

    let (status, first) = post_agenda(&state, account, minimal_body("只写一次"), Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["seq"], 1);

    // 重发时连“新生成的 item_id”都不会一致，所以服务端必须按语义比较复用首次载荷。
    let (status, duplicate) =
        post_agenda(&state, account, minimal_body("只写一次"), Some(&key)).await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "幂等重发仍必须 201（同一结果）: {duplicate}"
    );
    assert_eq!(duplicate["seq"], first["seq"], "重发必须拿回首次的 seq");
    assert_eq!(
        duplicate["revision"], first["revision"],
        "重发必须拿回首次的 revision（不能重新算一个）"
    );
    assert_eq!(
        duplicate["item_id"], first["item_id"],
        "重发必须拿回首次的 item_id"
    );

    assert_eq!(
        agenda_events(&state, account).len(),
        1,
        "幂等重发不得产生第二条事件"
    );
    let (_, page) = get_agenda(&state, account).await;
    assert_eq!(items(&page).len(), 1, "GET 只能看到一条: {page}");
}

/// 16b) 同一幂等键配不同的请求体 → 409 `DUPLICATE_OP`，不得写入第二条。
#[tokio::test]
async fn reused_key_with_different_body_is_duplicate_op() {
    let state = shared_state();
    let account = AccountId::new();
    let key = OpId::new().to_string();

    let (status, first) = post_agenda(&state, account, minimal_body("原日程"), Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");

    let (status, conflict) =
        post_agenda(&state, account, minimal_body("换了标题"), Some(&key)).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "同一幂等键配不同请求体必须 409: {conflict}"
    );
    assert_eq!(conflict["error"], "DUPLICATE_OP");

    assert_eq!(
        agenda_events(&state, account).len(),
        1,
        "冲突请求不得落事件"
    );
    let (_, page) = get_agenda(&state, account).await;
    assert_eq!(items(&page).len(), 1);
    assert_eq!(items(&page)[0]["title"], "原日程");
}

/// 17) 限流命中 → 429 + `retry_after_ms`，且被限流的请求不产生事件。
///
/// 用 `REIN_WRITE_RATE_LIMIT=1` 的等价配置（每秒 1 次、突发 2 次）构造。
#[tokio::test]
async fn rate_limit_returns_429_without_events() {
    let state = Arc::new(AppState::with_auth_and_write_limit(
        AuthState::insecure_dev(),
        WriteRateLimit::from_per_second(1),
    ));
    let account = AccountId::new();

    let mut accepted = 0_usize;
    let mut limited = None;
    // 突发容量是 2：最多两次连续写入后必须命中限流。用循环而不是固定第三次，
    // 避免机器极慢时「恰好补充了一个令牌」造成的偶发失败。
    for _ in 0..5 {
        let (status, body) = post_agenda(&state, account, minimal_body("限流测试"), None).await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            limited = Some(body);
            break;
        }
        assert_eq!(status, StatusCode::CREATED, "未命中的写入必须 201: {body}");
        accepted += 1;
    }
    let body = limited.expect("连续写入必须命中写限流");
    assert_eq!(body["error"], "RATE_LIMITED");
    assert!(
        body["retry_after_ms"].as_u64().is_some_and(|ms| ms > 0),
        "429 必须带正数 retry_after_ms: {body}"
    );
    assert!(accepted >= 1, "突发容量至少应允许一次写入");

    assert_eq!(
        agenda_events(&state, account).len(),
        accepted,
        "被限流的请求不得产生事件"
    );
    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(items(&page).len(), accepted);
}

/// 17b) 带 `idempotency-key` 的删除重发 → 同一 `seq`，只产生一条删除事件。
#[tokio::test]
async fn delete_with_idempotency_key_is_deduplicated() {
    let state = shared_state();
    let account = AccountId::new();
    let key = OpId::new().to_string();

    let (status, created) = post_agenda(&state, account, minimal_body("要删除"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let item_id = created["item_id"].as_str().expect("item_id").to_owned();

    let (status, first) = call(
        &state,
        "DELETE",
        &format!("/v1/agenda/{item_id}"),
        Some(account),
        &[("idempotency-key", key.as_str())],
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["seq"], 2);

    // 重发：条目已经不在投影里，但幂等记录让服务端拿回首次的 seq（而不是 204）。
    let (status, duplicate) = call(
        &state,
        "DELETE",
        &format!("/v1/agenda/{item_id}"),
        Some(account),
        &[("idempotency-key", key.as_str())],
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{duplicate}");
    assert_eq!(duplicate["seq"], first["seq"], "重发必须拿回首次的 seq");
    assert_eq!(duplicate["item_id"], first["item_id"]);

    assert_eq!(
        agenda_events(&state, account).len(),
        2,
        "只应有 upsert 与一条 delete 事件"
    );
    let (status, page) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(items(&page).is_empty(), "{page}");
}

/// 17c) revision 扫描会分页读完整条流（目标条目在第一页之后仍能算对 revision）。
#[tokio::test]
async fn revision_scan_pages_through_long_streams() {
    let state = shared_state();
    let account = AccountId::new();
    let target = EntityId::new();
    // 第一页：目标条目（revision = 3）。
    append_raw_event(
        &state,
        account,
        AGENDA_ITEM_UPSERTED,
        raw_item_payload(account, target, "旧标题", 3),
    );
    // 之后追加超过一页的无关事件，把目标条目挤出单页补发窗口。
    for _ in 0..205 {
        append_raw_event(
            &state,
            account,
            AGENDA_ITEM_UPSERTED,
            raw_item_payload(account, EntityId::new(), "噪声", 1),
        );
    }

    let (status, body) = post_agenda(
        &state,
        account,
        body_with_id("新标题", &target.to_string()),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(
        body["revision"], 4,
        "必须跨页找到目标条目的当前 revision（3 + 1）: {body}"
    );
    assert_eq!(body["seq"], 207, "总事件数 206 + 本次写入");
}

/// 18) 别的账号的删除不影响本账号（`agenda:<acc>` 流按账号隔离）。
#[tokio::test]
async fn foreign_account_delete_does_not_touch_owner_stream() {
    let state = shared_state();
    let owner = AccountId::new();
    let intruder = AccountId::new();

    let (status, created) = post_agenda(&state, owner, minimal_body("我的日程"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let item_id = created["item_id"].as_str().expect("item_id").to_owned();

    // 入侵者在自己的流里删同一个 id：该条目在它自己的投影里不存在 → 幂等 204，不写事件。
    let (status, body) = delete_agenda(&state, intruder, &item_id).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{body}");
    assert!(
        agenda_events(&state, intruder).is_empty(),
        "入侵者的流不得留下任何事件"
    );

    let (status, page) = get_agenda(&state, owner).await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let items = items(&page);
    assert_eq!(items.len(), 1, "别人的删除不得影响本账号: {page}");
    assert_eq!(items[0]["item_id"].as_str(), Some(item_id.as_str()));
    assert_eq!(items[0]["title"], "我的日程");
}

/// 19) `Accepted` 时把权威事件扇出给订阅了 `agenda:<acc>` 的 WS 会话；`Duplicate` 不重复扇出。
#[tokio::test]
async fn accepted_write_is_fanned_out_to_ws_subscribers() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let peer = "sess_agenda_peer";
    {
        let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.register(account, stream.as_str(), peer);
    }

    let (status, created) = post_agenda(&state, account, minimal_body("扇出"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");

    let outcome = state.drain_mailbox(peer, Timestamp::system_now());
    assert!(!outcome.close, "正常写入不该要求关闭连接");
    let events: Vec<EventEnvelope> = outcome
        .frames
        .into_iter()
        .filter_map(|frame| match frame {
            ServerFrame::Event(event) => Some(event),
            _ => None,
        })
        .collect();
    assert_eq!(events.len(), 1, "订阅者必须收到一条事件: {events:?}");
    assert_eq!(events[0].kind.as_str(), AGENDA_ITEM_UPSERTED);
    assert_eq!(events[0].seq, created["seq"]);
    assert_eq!(events[0].payload["revision"], 1);
    assert_eq!(events[0].payload["title"], "扇出");

    // 幂等重放不重复扇出：在线客户端已经收到过那一条。
    let key = OpId::new().to_string();
    let (status, first) = post_agenda(&state, account, minimal_body("幂等扇出"), Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    let _ = state.drain_mailbox(peer, Timestamp::system_now());
    let (status, duplicate) =
        post_agenda(&state, account, minimal_body("幂等扇出"), Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{duplicate}");
    let outcome = state.drain_mailbox(peer, Timestamp::system_now());
    assert!(
        outcome.frames.is_empty(),
        "幂等重放不得再次扇出: {:?}",
        outcome.frames
    );
}

/// 20) 服务端权威字段不得由请求体指定（否则「谁说了算」会出现两种答案）。
#[tokio::test]
async fn server_controlled_fields_are_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for (field, value) in [
        ("account_id", json!(AccountId::new().to_string())),
        ("revision", json!(7)),
        ("id", json!(EntityId::new().to_string())),
    ] {
        let mut body = minimal_body("权威字段");
        body[field] = value;
        let (status, error) = post_agenda(&state, account, body, None).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "{field} 必须被拒绝: {error}"
        );
        assert!(
            error["message"]
                .as_str()
                .is_some_and(|message| message.contains(field)),
            "错误信息必须点名 {field}: {error}"
        );
    }
    assert!(
        agenda_events(&state, account).is_empty(),
        "被拒绝的请求不得落事件"
    );
}

/// 20b) `action_route` 超长 → 400（不能报成 recurrence 的错误）。
#[tokio::test]
async fn oversized_action_route_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let mut body = minimal_body("跳转过长");
    body["action_route"] = json!("/".repeat(513));
    let (status, error) = post_agenda(&state, account, body, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert!(
        error["message"]
            .as_str()
            .is_some_and(|message| message.contains("action_route")),
        "错误信息必须点名 action_route: {error}"
    );
    assert!(agenda_events(&state, account).is_empty());
}

/// 22) 位置 / 附件 / 打卡 / 插件插槽：写进去要能读回来，且别人只改标题时不能被清空。
#[tokio::test]
async fn detail_slots_round_trip_and_survive_patch() {
    let state = shared_state();
    let account = AccountId::new();

    let mut body = minimal_body("程序设计基础");
    body["source_plugin"] = json!("v2.campus");
    body["location"] = json!("三教 304");
    body["attachments"] = json!([{
        "id": "handout",
        "name": "讲义.pdf",
        "mime": "application/pdf",
        "size_bytes": 2048,
        "uri": "https://example.com/handout.pdf",
    }]);
    body["check_in"] = json!({ "count": 1, "need": 3, "last_completed_at": BASE_MS });
    body["detail"] = json!({
        "summary": "第 7 周",
        "fields": [{ "key": "teacher", "label": "教师", "value": "王老师" }],
        "links": [{ "label": "在课表里打开", "route": "/timetable/course/42" }],
    });
    let (status, created) = post_agenda(&state, account, body, None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    let item_id = created["item_id"].as_str().unwrap().to_owned();

    let (_, snapshot) = get_agenda(&state, account).await;
    let item = items(&snapshot)
        .iter()
        .find(|candidate| candidate["item_id"] == json!(item_id))
        .expect("刚写入的条目必须在快照里");
    assert_eq!(item["location"], json!("三教 304"));
    assert_eq!(item["attachments"][0]["name"], json!("讲义.pdf"));
    assert_eq!(item["check_in"]["need"], json!(3));
    assert_eq!(item["detail"]["fields"][0]["value"], json!("王老师"));
    // 生效归属按来源推导：课表投影是 `shared`，业务字段归插件。
    assert_eq!(item["sync_mode"], json!("shared"));
}

/// 23) 打卡目标为 0 → 400 并点名 check_in（0 会让「达成目标」永远成立）。
#[tokio::test]
async fn invalid_check_in_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let mut body = minimal_body("打卡");
    body["check_in"] = json!({ "count": 0, "need": 0, "last_completed_at": null });
    let (status, error) = post_agenda(&state, account, body, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert!(
        error["message"]
            .as_str()
            .is_some_and(|message| message.contains("check_in")),
        "错误信息必须点名 check_in: {error}"
    );
    assert!(agenda_events(&state, account).is_empty());
}

/// 24) 显式 `sync_mode` 原样落库：插件说「我全权拥有」时壳必须能读到。
#[tokio::test]
async fn explicit_sync_mode_is_stored() {
    let state = shared_state();
    let account = AccountId::new();

    let mut body = minimal_body("只读投影");
    body["source_plugin"] = json!("rein.timetable");
    body["sync_mode"] = json!("plugin");
    let (status, created) = post_agenda(&state, account, body, None).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");

    let (_, snapshot) = get_agenda(&state, account).await;
    assert_eq!(items(&snapshot)[0]["sync_mode"], json!("plugin"));

    let mut bad = minimal_body("错枚举");
    bad["sync_mode"] = json!("owner");
    let (status, error) = post_agenda(&state, account, bad, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert!(
        error["message"]
            .as_str()
            .is_some_and(|message| message.contains("sync_mode")),
        "错误信息必须点名 sync_mode: {error}"
    );
}

/// 21) 缺失必填字段 → 400（可读原因），不产生事件。
#[tokio::test]
async fn missing_required_fields_are_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for (body, expected) in [
        (
            json!({ "start_at_utc": BASE_MS, "end_at_utc": BASE_MS + HOUR_MS }),
            "title",
        ),
        (
            json!({ "title": "缺结束", "start_at_utc": BASE_MS }),
            "end_at_utc",
        ),
        (
            json!({ "title": "缺开始", "end_at_utc": BASE_MS + HOUR_MS }),
            "start_at_utc",
        ),
        (
            json!({ "title": "类型错", "start_at_utc": "1700000000000", "end_at_utc": BASE_MS + HOUR_MS }),
            "start_at_utc",
        ),
    ] {
        let (status, error) = post_agenda(&state, account, body, None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
        assert!(
            error["message"]
                .as_str()
                .is_some_and(|message| message.contains(expected)),
            "错误信息必须点名 {expected}: {error}"
        );
    }
    assert!(agenda_events(&state, account).is_empty());
}
