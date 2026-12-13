//! 安排专注：`GET /v1/timer/plan` 的排程契约。
//!
//! 这套排法从 v2 的 `src/utils/focusPlan.ts` 移植到 `rein_domain::focus`，端点只负责
//! 把「日程」与「番茄钟配置」两个输入喂进去。这里锁定的是**端口行为**——领域层自己的
//! 边界（末颗阈值、长休取模、兜底 4 颗）在 `crates/domain` 的单元测试里逐条覆盖，
//! 不在这里重复。
//!
//! 重点有四条：
//!
//! 1. 智能排程读的是**真实日程**：进行中就排到它结束，没进行中就排到下一个之前；
//! 2. 两个输入都来自服务端（日程事件流 + 番茄钟文档），壳不参与计算；
//! 3. 它是**只读**的：查一次计划不能在任何一个流上留下事件；
//! 4. 参数错误是 400 而不是排出一份错的计划。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, StreamId};
use rein_domain::time::Timestamp;
use rein_server::{AppState, app, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

const MINUTE_MS: i64 = 60_000;

fn now_ms() -> i64 {
    Timestamp::system_now().as_millis()
}

/// 发一次请求并解析 JSON 响应。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: AccountId,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    builder = builder.header("x-rein-account", account.to_string());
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

async fn get_plan(state: &Arc<AppState>, account: AccountId, query: &str) -> (StatusCode, Value) {
    let uri = format!("/v1/timer/plan?{query}");
    call(state, "GET", &uri, account, Value::Null).await
}

/// 断言计划请求成功并返回响应体。
async fn plan_ok(state: &Arc<AppState>, account: AccountId, query: &str) -> Value {
    let (status, body) = get_plan(state, account, query).await;
    assert_eq!(status, StatusCode::OK, "计划必须 200: {body}");
    body
}

/// 在日程上放一条条目（起点相对现在，单位分钟）。
async fn add_item(
    state: &Arc<AppState>,
    account: AccountId,
    title: &str,
    start_offset_min: i64,
    len_min: i64,
) {
    let start = now_ms() + start_offset_min * MINUTE_MS;
    let end = start + len_min * MINUTE_MS;
    let (status, body) = call(
        state,
        "POST",
        "/v1/agenda",
        account,
        json!({ "title": title, "start_at_utc": start, "end_at_utc": end }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "写入日程必须 201: {body}");
}

/// 该账号某条流上的事件数（断言「只读」用）。
fn event_count(state: &Arc<AppState>, account: AccountId, stream: &StreamId) -> usize {
    state
        .with_backend_mut(|backend| backend.events_for(account, stream))
        .expect("内存后端读取事件不应失败")
        .len()
}

/// 1) 有进行中的条目 → 排到它结束，并把它标成「这次专注在做哪件事」。
#[tokio::test]
async fn smart_plan_follows_the_ongoing_item() {
    let state = shared_state();
    let account = AccountId::new();
    // 30 分钟前开始、还有约 42 分钟结束的一条。取 42 而不是正好 45，是为了让
    // 「末颗多长」离边界有 2 分钟余量：`now` 在两次取样之间会差几毫秒，贴着阈值
    // 会让用例变成在测时钟精度，而不是在测排程规则。
    add_item(&state, account, "写架构文档", -30, 72).await;

    let body = plan_ok(&state, account, "mode=smart").await;
    assert_eq!(body["kind"], "ongoing", "{body}");
    assert_eq!(body["chosen"]["title"], "写架构文档", "{body}");

    let plan = &body["plan"];
    assert_eq!(plan["source"], "smart", "{body}");
    assert_eq!(plan["fallback"], false, "{body}");
    // 42 分钟：25 分钟专注 + 5 分钟休息 → 剩 12 分钟排成缩短的末颗（≥10 分钟才补）。
    let rounds = plan["rounds"].as_array().expect("rounds 必须是数组");
    assert_eq!(rounds.len(), 2, "{body}");
    assert_eq!(rounds[0]["focus_ms"], 25 * MINUTE_MS);
    assert_eq!(rounds[0]["break_after_ms"], 5 * MINUTE_MS);
    assert_eq!(
        rounds[1]["break_after_ms"],
        Value::Null,
        "收尾不排休息: {body}"
    );
    // 末颗吃掉全部剩余：这是「末颗可缩短」的判据，用响应里的 available 精确表达，
    // 避免把「现在几点」写进断言。
    let available = body["available_ms"].as_i64().expect("available_ms");
    assert_eq!(
        plan["last_focus_ms"].as_i64(),
        Some(available - 30 * MINUTE_MS),
        "{body}"
    );

    // 计划的关联条目就是进行中的那条（壳据此显示「在做哪件」）。
    assert_eq!(
        plan["linked_item_id"].as_str().map(str::to_owned),
        body["chosen"]["item_id"].as_str().map(str::to_owned),
        "{body}"
    );
    assert_eq!(
        body["deadline_ms"], body["chosen"]["end_at_ms"],
        "截止时刻 = 进行中条目的结束: {body}"
    );
    // 计划结束不晚于截止时刻，且等于起点加总时长。
    let ends_at = plan["ends_at_ms"].as_i64().unwrap();
    assert!(ends_at <= body["deadline_ms"].as_i64().unwrap(), "{body}");
    assert_eq!(
        ends_at,
        plan["start_at_ms"].as_i64().unwrap() + plan["total_ms"].as_i64().unwrap(),
        "{body}"
    );
}

/// 2) 没有进行中但有下一个 → 排到「下一个开始 − 缓冲」，缓冲可调。
#[tokio::test]
async fn smart_plan_uses_the_gap_before_the_next_item() {
    let state = shared_state();
    let account = AccountId::new();
    add_item(&state, account, "产品评审", 100, 60).await;

    // 缓冲 20 分钟（缺省）→ 可用约 80 分钟 → 25+5+25+5+20 = 80。
    let body = plan_ok(&state, account, "mode=smart").await;
    assert_eq!(body["kind"], "gap", "{body}");
    assert_eq!(body["next"]["title"], "产品评审", "{body}");
    assert_eq!(body["buffer_ms"], 20 * MINUTE_MS, "{body}");
    let available = body["available_ms"].as_i64().expect("available_ms");
    assert!(
        (available - 80 * MINUTE_MS).abs() <= 5_000,
        "可用时长应约为 80 分钟，实际 {available}: {body}"
    );
    let rounds = body["plan"]["rounds"].as_array().expect("rounds");
    assert_eq!(rounds.len(), 3, "{body}");
    assert_eq!(
        body["plan"]["last_focus_ms"].as_i64(),
        Some(available - 60 * MINUTE_MS),
        "末颗 = 可用 − 已用的两颗与两次短休: {body}"
    );

    // 缓冲改成 40 分钟 → 只剩约 60 分钟 → 两颗整颗。
    let body = plan_ok(&state, account, "mode=smart&buffer_ms=2400000").await;
    assert_eq!(body["buffer_ms"], 40 * MINUTE_MS, "{body}");
    let available = body["available_ms"].as_i64().expect("available_ms");
    assert!(
        (available - 60 * MINUTE_MS).abs() <= 5_000,
        "可用时长应约为 60 分钟，实际 {available}: {body}"
    );
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        2,
        "{body}"
    );
    assert_eq!(body["plan"]["last_focus_ms"], Value::Null, "{body}");
}

/// 3) 今天没有后续安排 → 4 颗兜底，且不设截止时刻。
#[tokio::test]
async fn smart_plan_falls_back_to_four_rounds() {
    let state = shared_state();
    let account = AccountId::new();

    let body = plan_ok(&state, account, "mode=smart").await;
    assert_eq!(body["kind"], "fallback", "{body}");
    assert_eq!(body["deadline_ms"], Value::Null, "{body}");
    let plan = &body["plan"];
    assert_eq!(plan["fallback"], true, "{body}");
    assert_eq!(plan["rounds"].as_array().unwrap().len(), 4, "{body}");
    // 4 颗：25+5+25+5+25+5+25 = 115 分钟。
    assert_eq!(plan["total_ms"], 115 * MINUTE_MS, "{body}");
}

/// 4) 到点模式：必须给一个未来的截止时刻，否则 400。
#[tokio::test]
async fn until_mode_requires_a_future_deadline() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_plan(&state, account, "mode=until").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "缺 until 必须 400: {body}");

    let past = now_ms() - MINUTE_MS;
    let (status, body) = get_plan(&state, account, &format!("mode=until&until={past}")).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "过去的截止必须 400: {body}"
    );

    let deadline = now_ms() + 60 * MINUTE_MS;
    let body = plan_ok(&state, account, &format!("mode=until&until={deadline}")).await;
    assert_eq!(body["kind"], Value::Null, "到点没有智能情形: {body}");
    assert_eq!(body["buffer_ms"], Value::Null, "到点没有空档缓冲: {body}");
    assert_eq!(body["deadline_ms"].as_i64(), Some(deadline), "{body}");
    // 60 分钟：25+5+25 = 55，剩 5 分钟不够末颗 → 两颗。
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        2,
        "{body}"
    );

    // 只剩 9 分钟：排不出计划，但请求本身是合法的。
    let deadline = now_ms() + 9 * MINUTE_MS;
    let body = plan_ok(&state, account, &format!("mode=until&until={deadline}")).await;
    assert_eq!(body["plan"], Value::Null, "{body}");
}

/// 5) 按颗数：夹到 1..=24，颗数决定结束时间。
#[tokio::test]
async fn count_mode_is_clamped() {
    let state = shared_state();
    let account = AccountId::new();

    let body = plan_ok(&state, account, "mode=count&count=3").await;
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        3,
        "{body}"
    );
    assert_eq!(body["plan"]["source"], "count", "{body}");

    let body = plan_ok(&state, account, "mode=count&count=0").await;
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        1,
        "0 颗夹到 1: {body}"
    );

    let body = plan_ok(&state, account, "mode=count&count=99").await;
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        24,
        "99 颗夹到 24: {body}"
    );
}

/// 6) 计划是只读的：查一次不能在日程或番茄钟流上留下任何事件。
#[tokio::test]
async fn planning_writes_nothing() {
    let state = shared_state();
    let account = AccountId::new();
    add_item(&state, account, "写架构文档", -10, 40).await;
    let agenda_before = event_count(&state, account, &StreamId::agenda(account));
    let timer_before = event_count(&state, account, &StreamId::timer());

    for query in [
        "mode=smart",
        "mode=count&count=4",
        &format!("mode=until&until={}", now_ms() + 45 * MINUTE_MS),
    ] {
        let _ = plan_ok(&state, account, query).await;
    }

    assert_eq!(
        event_count(&state, account, &StreamId::agenda(account)),
        agenda_before,
        "计划不得写日程事件"
    );
    assert_eq!(
        event_count(&state, account, &StreamId::timer()),
        timer_before,
        "计划不得写番茄钟事件"
    );
}

/// 7) 计划用的是**当前**番茄钟配置与轮次：改配置立刻反映到颗数与末颗上。
#[tokio::test]
async fn plan_uses_current_timer_config() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = call(
        &state,
        "POST",
        "/v1/timer",
        account,
        json!({
            "command": "update_config",
            "config": {
                "focus_ms": 50 * MINUTE_MS,
                "short_break_ms": 10 * MINUTE_MS,
                "long_break_ms": 30 * MINUTE_MS,
                "cycles_before_long_break": 2,
            },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "改配置必须成功: {body}");

    let body = plan_ok(&state, account, "mode=count&count=2").await;
    assert_eq!(body["config"]["focus_ms"], 50 * MINUTE_MS, "{body}");
    let rounds = body["plan"]["rounds"].as_array().unwrap();
    assert_eq!(rounds.len(), 2, "{body}");
    assert_eq!(rounds[0]["focus_ms"], 50 * MINUTE_MS, "{body}");
    // 2 颗一个长休周期：第 1 颗之后仍是短休（10 分钟）。
    assert_eq!(rounds[0]["break_after_ms"], 10 * MINUTE_MS, "{body}");
    assert_eq!(rounds[0]["long_break"], false, "{body}");
}

/// 8) 长休按「今日已完成轮次」偏移：跑满一轮之后再排 2 颗，第 1 颗后就是长休。
#[tokio::test]
async fn plan_offset_by_completed_cycles() {
    let state = shared_state();
    let account = AccountId::new();

    // 配置压到 1 秒，真实跑满一轮（领域允许的最小专注时长）。
    let (status, body) = call(
        &state,
        "POST",
        "/v1/timer",
        account,
        json!({
            "command": "update_config",
            "config": {
                "focus_ms": 1_000,
                "short_break_ms": 5 * MINUTE_MS,
                "long_break_ms": 30 * MINUTE_MS,
                "cycles_before_long_break": 2,
            },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, body) = call(
        &state,
        "POST",
        "/v1/timer",
        account,
        json!({ "command": "start" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let (status, body) = call(
        &state,
        "POST",
        "/v1/timer",
        account,
        json!({ "command": "complete" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let body = plan_ok(&state, account, "mode=count&count=2").await;
    assert_eq!(body["cycles_done"], 1, "跑满一轮后已完成 1 轮: {body}");
    let rounds = body["plan"]["rounds"].as_array().unwrap();
    // 已完成 1 轮 → 计划第 1 颗是第 2 轮 → 命中长休间隔。
    assert_eq!(rounds[0]["long_break"], true, "{body}");
    assert_eq!(rounds[0]["break_after_ms"], 30 * MINUTE_MS, "{body}");
}

/// 9) 参数与窗口的错误一律 400，不排一份「差不多」的计划。
#[tokio::test]
async fn invalid_parameters_are_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_plan(&state, account, "mode=magic").await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "非法 mode 必须 400: {body}"
    );

    let (status, body) = get_plan(&state, account, "mode=smart&from=100&to=50").await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "from > to 必须 400: {body}"
    );
}

/// 10) 已取消的条目不参与排程：它不再占用时间。
#[tokio::test]
async fn cancelled_items_are_ignored() {
    let state = shared_state();
    let account = AccountId::new();
    add_item(&state, account, "已取消的会", -30, 90).await;

    let items_before = call(&state, "GET", "/v1/agenda", account, Value::Null)
        .await
        .1;
    let item_id = items_before["items"][0]["item_id"]
        .as_str()
        .expect("条目应有 id")
        .to_owned();
    let (status, body) = call(
        &state,
        "DELETE",
        &format!("/v1/agenda/{item_id}"),
        account,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "删除必须 200: {body}");

    let body = plan_ok(&state, account, "mode=smart").await;
    assert_eq!(body["kind"], "fallback", "取消的条目不占用时间: {body}");
}

/// 11) 夜间终点：次日的安排不再把计划推到第二天凌晨。
///
/// 这是线上真实出现过的问题：下午打开番茄钟，日程里下一个安排是第二天早上 8 点的课，
/// 于是智能排程一路排到第二天 08:05、共 49 颗。智能排程不该这样安排作息。
#[tokio::test]
async fn next_day_item_does_not_extend_the_plan_past_the_cutoff() {
    let state = shared_state();
    let account = AccountId::new();
    // 第二天早上 8 点的一节课（相对现在 +17 小时）。
    add_item(&state, account, "明天的课", 17 * 60, 90).await;

    // 夜间终点 = 现在 + 7 小时（相当于「今天 22:00」）。
    let cutoff = now_ms() + 7 * 60 * MINUTE_MS;
    let body = plan_ok(&state, account, &format!("mode=smart&cutoff_ms={cutoff}")).await;

    assert_eq!(body["kind"], "fallback", "次日的安排不参与排程: {body}");
    assert_eq!(
        body["next"],
        Value::Null,
        "次日条目不该成为「接下来」: {body}"
    );
    assert_eq!(body["blocked"], Value::Null, "{body}");
    assert_eq!(
        body["deadline_ms"].as_i64(),
        Some(cutoff),
        "终点即夜间终点: {body}"
    );

    let rounds = body["plan"]["rounds"].as_array().expect("rounds");
    assert!(
        rounds.len() <= 15,
        "7 小时最多排 15 颗，实际 {}: {body}",
        rounds.len()
    );
    assert!(
        body["plan"]["ends_at_ms"].as_i64().unwrap() <= cutoff,
        "计划不得晚于夜间终点: {body}"
    );
}

/// 12) 正在做的事要到夜里才结束：规则性拒绝，不偷偷截断到 22:00。
#[tokio::test]
async fn ongoing_item_running_past_the_cutoff_is_blocked() {
    let state = shared_state();
    let account = AccountId::new();
    // 两小时前开始、还要 12 小时才结束。
    add_item(&state, account, "加班的会", -120, 14 * 60).await;

    let cutoff = now_ms() + 7 * 60 * MINUTE_MS;
    let body = plan_ok(&state, account, &format!("mode=smart&cutoff_ms={cutoff}")).await;

    assert_eq!(body["kind"], "ongoing", "{body}");
    assert_eq!(body["blocked"], "past_night_cutoff", "{body}");
    assert_eq!(
        body["plan"],
        Value::Null,
        "越界时必须不给计划，而不是排一份做到一半被打断的计划: {body}"
    );
}

/// 13) 已经过了夜间终点：同样拒绝（今天智能不排了）。
#[tokio::test]
async fn cutoff_in_the_past_is_blocked() {
    let state = shared_state();
    let account = AccountId::new();
    let cutoff = now_ms() - 60 * MINUTE_MS;
    let body = plan_ok(&state, account, &format!("mode=smart&cutoff_ms={cutoff}")).await;

    assert_eq!(body["blocked"], "past_night_cutoff", "{body}");
    assert_eq!(body["plan"], Value::Null, "{body}");
    assert_eq!(body["available_ms"], 0, "可用时长夹到 0: {body}");
}

/// 14) 到点 / 按颗数不受夜间终点影响：用户自己选的时间就是他的选择。
#[tokio::test]
async fn explicit_modes_ignore_the_cutoff() {
    let state = shared_state();
    let account = AccountId::new();
    let cutoff = now_ms() + 60 * MINUTE_MS;
    let deadline = now_ms() + 3 * 60 * MINUTE_MS;

    let body = plan_ok(
        &state,
        account,
        &format!("mode=until&until={deadline}&cutoff_ms={cutoff}"),
    )
    .await;
    assert_eq!(
        body["blocked"],
        Value::Null,
        "自选时间不该被夜间终点挡住: {body}"
    );
    assert!(
        body["plan"]["rounds"].as_array().unwrap().len() >= 5,
        "{body}"
    );

    let body = plan_ok(
        &state,
        account,
        &format!("mode=count&count=6&cutoff_ms={cutoff}"),
    )
    .await;
    assert_eq!(body["blocked"], Value::Null, "{body}");
    assert_eq!(
        body["plan"]["rounds"].as_array().unwrap().len(),
        6,
        "{body}"
    );
}
