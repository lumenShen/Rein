//! 番茄钟历史：结束一个专注段时写入的 `rein.focus` 日程记录。
//!
//! 背景：`timer:main` 只保存**当前**状态，一段专注结束之后就从流里消失了。壳的「今日记录」
//! 因此没有真实来源，只能显示演示数据——而假数据比空白更糟（用户会以为自己以前的记录丢了）。
//! `POST /v1/timer` 在结束专注段时向 `agenda:<账号>` 追加一条 `agenda.item_upserted`，
//! 这些用例锁定那份契约：
//!
//! - 跑满的专注 → 一条 `rein.focus` 条目，起止是**该段**的真实起止，标题取实际分钟数；
//! - 同一次 complete 重复调用 → 不产生第二条（幂等键 + 「一段只能结束一次」）；
//! - 休息段结束 → **不**记录；
//! - 中止的专注 → 记录，但标题带「（中止）」；
//! - 两个连续专注段 → 两条记录，`source_entity_id` 不同；
//! - 短于 1 秒的误点与 `reset` 丢弃 → 不记录（噪声不是历史）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, OpId, StreamId};
use rein_protocol::EventEnvelope;
use rein_protocol::event::AGENDA_ITEM_UPSERTED;
use rein_server::{AppState, app, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 跑满一个专注段需要 `focus_ms` 真实流逝：领域允许的最小值是 1 秒，测试用它把
/// 「跑满」压到 1.1 秒的等待里（配置值本身就是 1 秒，所以 1.1 秒一定跑满）。
const ONE_SECOND_FOCUS: i64 = 1_000;

/// 发一次请求并解析 JSON 响应。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: AccountId,
    headers: &[(&str, &str)],
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    builder = builder.header("x-rein-account", account.to_string());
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

/// 发一条番茄钟命令（可带 `idempotency-key`）。
async fn post_timer(
    state: &Arc<AppState>,
    account: AccountId,
    body: Value,
    idempotency_key: Option<&str>,
) -> (StatusCode, Value) {
    let mut headers = Vec::new();
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key", key));
    }
    call(state, "POST", "/v1/timer", account, &headers, body).await
}

/// 读当前番茄钟状态。
async fn get_timer(state: &Arc<AppState>, account: AccountId) -> Value {
    let (status, body) = call(state, "GET", "/v1/timer", account, &[], Value::Null).await;
    assert_eq!(status, StatusCode::OK, "读番茄钟必须 200: {body}");
    body
}

/// `GET /v1/agenda` 折叠后的 `items`。
async fn agenda_items(state: &Arc<AppState>, account: AccountId, query: &str) -> Vec<Value> {
    let uri = if query.is_empty() {
        "/v1/agenda".to_owned()
    } else {
        format!("/v1/agenda?{query}")
    };
    let (status, body) = call(state, "GET", &uri, account, &[], Value::Null).await;
    assert_eq!(status, StatusCode::OK, "读日程必须 200: {body}");
    body["items"].as_array().cloned().unwrap_or_default()
}

/// 该账号 `agenda:` 流上的全部事件（断言「记了几条」用）。
fn agenda_events(state: &Arc<AppState>, account: AccountId) -> Vec<EventEnvelope> {
    state
        .with_backend_mut(|backend| backend.events_for(account, &StreamId::agenda(account)))
        .expect("内存后端读取事件不应失败")
}

/// 改配置：把专注/休息压到测试能等待的秒级。
async fn set_config(state: &Arc<AppState>, account: AccountId, focus_ms: i64, short_break_ms: i64) {
    let (status, body) = post_timer(
        state,
        account,
        json!({
            "command": "update_config",
            "config": {
                "focus_ms": focus_ms,
                "short_break_ms": short_break_ms,
                "long_break_ms": 120_000,
                "cycles_before_long_break": 4,
            },
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "update_config 必须成功: {body}");
}

/// 1) 跑满一个专注段 → 一条 `rein.focus` 条目，起止与分钟数都正确。
#[tokio::test]
async fn complete_focus_writes_an_agenda_record() {
    let state = shared_state();
    let account = AccountId::new();
    set_config(&state, account, ONE_SECOND_FOCUS, 60_000).await;

    let (status, started) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    let view = get_timer(&state, account).await;
    let start_ms = view["started_at_server_ms"].as_i64().expect("started_at");
    let end_ms = view["ends_at_server_ms"].as_i64().expect("ends_at");
    assert_eq!(
        end_ms - start_ms,
        ONE_SECOND_FOCUS,
        "锚点差必须是 focus_ms: {view}"
    );

    // 让 1 秒的专注真实跑满，再结束它。
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, body) = post_timer(&state, account, json!({ "command": "complete" }), None).await;
    assert_eq!(status, StatusCode::OK, "complete 必须成功: {body}");
    assert_eq!(body["status"], "running", "结束后进入下一段: {body}");

    let items = agenda_items(&state, account, "").await;
    assert_eq!(items.len(), 1, "跑满一个专注段必须写一条记录: {items:?}");
    let item = &items[0];
    assert_eq!(item["source_plugin"], "rein.focus");
    assert_eq!(
        item["source_entity_id"],
        format!("focus:timer:main:{start_ms}"),
        "幂等键由该段起点派生: {item}"
    );
    assert_eq!(item["title"], "专注 1 分钟");
    assert_eq!(item["start_at_utc"].as_i64(), Some(start_ms), "{item}");
    assert_eq!(
        item["end_at_utc"].as_i64(),
        Some(end_ms),
        "跑满的段以 ends_at_server_ms 收尾，而不是用户按键的时刻: {item}"
    );
    assert_eq!(item["status"], "confirmed");
    assert_eq!(item["priority"], "normal");
    assert_eq!(item["action_route"], Value::Null);
    assert_eq!(item["all_day"], false);
    assert_eq!(item["revision"], 1, "新建条目的 revision 是 1: {item}");
    assert!(
        item["item_id"]
            .as_str()
            .is_some_and(|id| id.starts_with("ent_")),
        "条目 ID 必须是规范化的 ent_ 文本: {item}"
    );

    // 事件层：agenda 流里正好一条 upsert（不是两条，也没有别的种类）。
    let events = agenda_events(&state, account);
    assert_eq!(events.len(), 1, "只该有一条日程事件: {events:?}");
    assert_eq!(events[0].kind.as_str(), AGENDA_ITEM_UPSERTED);

    // 壳读「今日」用的窗口形态（from/to 过滤的是条目与窗口的交集）。
    let window = format!("from={}&to={}", start_ms - 3_600_000, start_ms + 3_600_000);
    let windowed = agenda_items(&state, account, &window).await;
    assert_eq!(
        windowed.len(),
        1,
        "今日窗口里必须能看到这条记录: {windowed:?}"
    );
}

/// 2) 同一次 complete 重复调用 → 不产生第二条（幂等）。
#[tokio::test]
async fn repeated_complete_does_not_write_a_second_record() {
    let state = shared_state();
    let account = AccountId::new();
    set_config(&state, account, ONE_SECOND_FOCUS, 60_000).await;
    let key = OpId::new().to_string();

    let (status, started) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    tokio::time::sleep(Duration::from_millis(1_100)).await;

    let (status, first) = post_timer(
        &state,
        account,
        json!({ "command": "complete" }),
        Some(&key),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let first_seq = first["seq"].as_u64().expect("seq");
    assert_eq!(agenda_items(&state, account, "").await.len(), 1);

    // 同一个幂等键重发：服务端必须拿回首次的 seq 与状态，而不是再走一次迁移。
    let (status, second) = post_timer(
        &state,
        account,
        json!({ "command": "complete" }),
        Some(&key),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "重放必须 200: {second}");
    assert_eq!(
        second["seq"].as_u64(),
        Some(first_seq),
        "重放必须拿回首次的 seq"
    );
    let items = agenda_items(&state, account, "").await;
    assert_eq!(items.len(), 1, "重放不得产生第二条记录: {items:?}");
    assert_eq!(
        agenda_events(&state, account).len(),
        1,
        "重放不得在 agenda 流里再写一条事件"
    );

    // 不带幂等键再发一次 complete：此时结束的是**休息段**（同样不该记录）。
    let (status, _) = post_timer(&state, account, json!({ "command": "complete" }), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        agenda_items(&state, account, "").await.len(),
        1,
        "一段专注只能结束一次：结束后再 complete 的是休息段，不得再记一条"
    );
}

/// 3) 休息段结束 → **不**产生记录。
#[tokio::test]
async fn completing_a_break_writes_nothing() {
    let state = shared_state();
    let account = AccountId::new();
    set_config(&state, account, ONE_SECOND_FOCUS, ONE_SECOND_FOCUS).await;

    // `skip` 在 idle 下是「开始专注」：这一步不结束任何段。
    let (status, opened) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK, "{opened}");
    assert_eq!(opened["status"], "running");
    // 立刻跳过专注：不足 1 秒，按策略不记录（见下一个用例）。
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let view = get_timer(&state, account).await;
    assert_eq!(view["mode"], "short_break", "{view}");
    assert!(
        agenda_items(&state, account, "").await.is_empty(),
        "不足 1 秒的专注不记录：{view}"
    );

    // 让短休跑满再结束它。
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, body) = post_timer(&state, account, json!({ "command": "complete" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "running", "{body}");
    let view = get_timer(&state, account).await;
    assert_eq!(view["mode"], "focus", "休息结束后回到专注: {view}");
    assert!(
        agenda_items(&state, account, "").await.is_empty(),
        "休息段结束不得产生专注记录: {view}"
    );
    assert!(
        agenda_events(&state, account).is_empty(),
        "休息段结束不得写 agenda 事件"
    );
}

/// 4) 中止的专注 → 记录，但标题带「（中止）」并只用实际 elapsed。
#[tokio::test]
async fn aborted_focus_is_recorded_with_marker() {
    let state = shared_state();
    let account = AccountId::new();
    // 计划 60 秒，实际只跑 1 秒多就跳过。
    set_config(&state, account, 60_000, 60_000).await;

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let view = get_timer(&state, account).await;
    let start_ms = view["started_at_server_ms"].as_i64().expect("started_at");
    let planned_end_ms = view["ends_at_server_ms"].as_i64().expect("ends_at");

    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let before_skip = rein_domain::time::Timestamp::system_now().as_millis();
    let (status, body) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let items = agenda_items(&state, account, "").await;
    assert_eq!(
        items.len(),
        1,
        "中止的专注也要记录（用户确实专注了那几分钟）: {items:?}"
    );
    let item = &items[0];
    assert_eq!(
        item["title"], "专注 1 分钟（中止）",
        "标题必须区分中止与完成，且用实际分钟数: {item}"
    );
    let end_ms = item["end_at_utc"].as_i64().expect("end_at_utc");
    assert_eq!(item["start_at_utc"].as_i64(), Some(start_ms), "{item}");
    assert!(
        end_ms > start_ms && end_ms < planned_end_ms,
        "中止段的终点是命令到达的时刻，不是计划终点: {item}"
    );
    assert!(
        end_ms >= before_skip && end_ms <= before_skip + 2_000,
        "终点必须近似于跳过命令的服务端时刻: {item}"
    );
    assert_eq!(
        item["source_entity_id"],
        format!("focus:timer:main:{start_ms}"),
        "{item}"
    );
}

/// 5) 两个连续专注段 → 两条记录，`source_entity_id` 不同。
#[tokio::test]
async fn two_focus_segments_write_two_records_with_distinct_keys() {
    let state = shared_state();
    let account = AccountId::new();
    set_config(&state, account, ONE_SECOND_FOCUS, ONE_SECOND_FOCUS).await;

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);

    // 短休结束 → 回到新的专注段。
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let view = get_timer(&state, account).await;
    assert_eq!(view["mode"], "focus", "{view}");
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);

    let items = agenda_items(&state, account, "").await;
    assert_eq!(items.len(), 2, "两段专注必须各自留下一条记录: {items:?}");
    let first = &items[0];
    let second = &items[1];
    assert_ne!(
        first["source_entity_id"], second["source_entity_id"],
        "{items:?}"
    );
    assert_ne!(first["item_id"], second["item_id"], "{items:?}");
    assert_eq!(first["title"], "专注 1 分钟");
    assert_eq!(second["title"], "专注 1 分钟");
    assert_eq!(agenda_events(&state, account).len(), 2);
}

/// 6) 不足 1 秒的「点开就跳」不产生记录（噪声不是历史）。
#[tokio::test]
async fn click_through_focus_is_not_recorded() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);

    assert!(
        agenda_items(&state, account, "").await.is_empty(),
        "误点两下不得留下一条「专注 1 分钟」"
    );
    assert!(agenda_events(&state, account).is_empty());
}

/// 7) `reset` 是丢弃当前会话：不写记录（显式作废不是中止）。
#[tokio::test]
async fn reset_discards_the_segment_without_a_record() {
    let state = shared_state();
    let account = AccountId::new();
    set_config(&state, account, ONE_SECOND_FOCUS, 60_000).await;

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, body) = post_timer(&state, account, json!({ "command": "reset" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "idle");

    assert!(
        agenda_items(&state, account, "").await.is_empty(),
        "reset 是用户要求作废这一段，不该在历史里留下记录"
    );
}
