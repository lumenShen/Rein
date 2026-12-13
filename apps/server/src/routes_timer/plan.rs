//! 番茄钟端点的子模块：plan（安排专注）
//!
//! # 为什么「排几颗、末颗多长、几点结束」要在服务端算
//!
//! 这套算法来自 v2 的 `src/utils/focusPlan.ts`，但那边跑在壳里：它读的是壳自己缓存的
//! 今日待办，用的是本机墙钟。v3 的两个输入都不在壳里——**日程**是服务端事件流折叠出来的，
//! **当前时刻**只有服务端可信。壳自己算一遍，就会出现「计划条写着 5 颗、真跑起来只有 4 颗」
//! 这类不一致，而且每加一个客户端（Windows / Android / Web）都要再抄一份算法。
//!
//! 所以规则留在 [`rein_domain::focus`]（纯函数），本端点只是把两个输入喂进去：
//!
//! ```text
//! GET /v1/agenda（当前条目） ┐
//!                           ├─→ resolve_smart_plan / plan_until / plan_count → 计划 JSON
//! GET /v1/timer（配置与轮次）┘
//! ```
//!
//! # 三种排法
//!
//! - `smart`（缺省）：读今天的日程。有进行中的条目就排到它结束（并列时取最晚结束的那条）；
//!   没有进行中但有下一个就排到「它开始 − 缓冲」；都没有就 4 颗兜底；
//! - `until`：用户给截止时刻（UTC 毫秒），排能塞下的番茄；
//! - `count`：用户给几颗（夹到 1..=24），结束时间跟着算。
//!
//! # 这是一个**只读**端点
//!
//! 计划不落库、不写事件：它是「如果现在开始，会是这么排」的一次预览。真正开始专注仍然
//! 走 `POST /v1/timer`（语义命令），历史仍然由 `timer:main` 的折叠结果决定。把计划做成
//! 同步文档会引入第二份「当前计划是什么」的状态，而它与计时状态一旦不同步，用户就会
//! 对着一个早已失效的计划按开始。
//!
//! # 窗口
//!
//! `from` / `to`（UTC 毫秒，可选）限定读哪些日程条目，缺省是 `[now − 24h, now + 24h]`。
//! 之所以向前取一天，是为了让**已经开始的**条目（`start < now`）也进得来——智能排程的第一
//! 种情形就是「正在做的那件事」。向后取一天，是为了不把三天后的一节课当成「下一个安排」，
//! 那会让空档计划算出几十个小时的可用时间。

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::fold::*;
#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::response::*;
#[allow(unused_imports)]
use super::*;

use std::str::FromStr;

use axum::extract::RawQuery;
use rein_domain::focus::{
    DEFAULT_SMART_BUFFER_MS, FocusPlan, FocusRound, PlanWindow, SmartPlan, SmartPlanKind,
    plan_count, plan_until, resolve_smart_plan,
};

/// 缺省窗口：向前一天（接住已开始的条目）、向后一天（不把下周的课当成下一个安排）。
const DEFAULT_WINDOW_MS: i64 = 24 * 60 * 60 * 1_000;

/// 缓冲上限：两小时。再长的「提前收手」已经不是缓冲，而是不去做那件事。
const MAX_BUFFER_MS: i64 = 2 * 60 * 60 * 1_000;

/// `GET /v1/timer/plan?mode=smart|until|count&until=<ms>&count=<n>&buffer_ms=<n>&cutoff_ms=<ms>&from=<ms>&to=<ms>`
///
/// 响应字段：
/// | 字段 | 含义 |
/// | --- | --- |
/// | `now_ms` | 服务端当前时刻（计划的锚点） |
/// | `mode` | 请求的排法 |
/// | `kind` | 智能排程落在哪种情形：`ongoing` / `gap` / `fallback`；其它模式为 `null` |
/// | `available_ms` | 到截止时刻为止可用的时长 |
/// | `buffer_ms` | 智能排程生效的空档缓冲 |
/// | `cutoff_ms` | **夜间终点**（本地 22:00 由壳换算成 UTC 毫秒）。智能排程的计划终点不晚于它；`null` = 不限 |
/// | `blocked` | 规则性拒绝的原因：`past_night_cutoff`（会排进夜里/已过终点）；`null` = 不是被规则挡住的 |
/// | `deadline_ms` | 目标截止时刻（兜底为 `null`） |
/// | `chosen` | 进行中的条目（`ongoing` 才有） |
/// | `covered` | 与 `chosen` 时间重叠的全部条目 |
/// | `next` | 下一个条目（`gap` 才有） |
/// | `cycles_done` | 今日已完成轮次（来自番茄钟文档的 `cycle_index`） |
/// | `config` | 生效的阶段时长与长休周期 |
/// | `plan` | 计划本体；可用时间不足一颗末颗时为 `null` |
/// | `source` | 内部诊断字段：`projection` / `fold`（日程快照走的哪条读路径） |
///
/// 400：`mode` 非法、`until` 缺失/已过/格式错误、窗口 `from > to`。
/// 409 / 500：日程快照不可用（语义与 `GET /v1/agenda` 完全一致，直接透传）。
pub(crate) async fn plan_focus(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    RawQuery(raw): RawQuery,
) -> Response {
    let query = raw.unwrap_or_default();

    let mode = query_text(&query, "mode").unwrap_or_else(|| "smart".to_owned());
    let mode = match mode.as_str() {
        "smart" | "until" | "count" => mode,
        other => {
            return invalid_request(&format!(
                "mode 只能是 smart / until / count，收到 {other:?}"
            ));
        }
    };

    let now = Timestamp::system_now();

    // 窗口：读路径对数字参数从宽（与 `GET /v1/agenda` 一致），只有 `from > to` 是硬错误。
    let from = query_number::<i64>(&query, "from");
    let to = query_number::<i64>(&query, "to");
    if let (Some(from), Some(to)) = (from, to)
        && from > to
    {
        return invalid_request("from 必须 <= to（均为 UTC 毫秒）");
    }
    let window_from =
        Timestamp::from_millis(from.unwrap_or_else(|| now.as_millis() - DEFAULT_WINDOW_MS));
    let window_to =
        Timestamp::from_millis(to.unwrap_or_else(|| now.as_millis() + DEFAULT_WINDOW_MS));

    // 日程：投影优先，不可信则折叠（失败响应直接透传，见 `current_items` 的文档）。
    let (items, source) = match crate::routes_agenda::current_items(&state, account_id) {
        Ok(result) => result,
        Err(response) => return response,
    };
    let windows: Vec<PlanWindow> = items
        .iter()
        .filter(|item| item.end_at_utc >= window_from && item.start_at_utc <= window_to)
        .filter_map(PlanWindow::from_agenda_item)
        .collect();

    // 配置与轮次：番茄钟文档。空流就是全新账号（idle + 默认配置 + 0 轮），不是错误。
    let doc = match state.with_ports(|ports| fold_timer_stream(ports, account_id)) {
        Ok(folded) => folded
            .doc
            .unwrap_or_else(|| TimerDoc::new(http_device(account_id))),
        Err(failure) => {
            tracing::error!(
                account = %account_id,
                error = ?failure,
                "读取番茄钟状态失败，无法生成专注计划"
            );
            return internal_error("读取番茄钟状态失败，请稍后重试");
        }
    };

    let config = doc.config;
    let cycles_done = doc.cycle_index;

    // 三个排法共用同一份领域规则，这里只做参数翻译与响应组装。
    let buffer_ms = query_number::<i64>(&query, "buffer_ms")
        .unwrap_or(DEFAULT_SMART_BUFFER_MS)
        .clamp(0, MAX_BUFFER_MS);

    // 夜间终点：壳按本地时区算好「今天 22:00」再传进来——服务端不知道用户的时区，
    // 也不该猜。没传就是不限（老客户端 / 无作息约束的场景）。
    let cutoff = query_number::<i64>(&query, "cutoff_ms").map(Timestamp::from_millis);

    // 只有智能排程会被规则挡住；到点 / 按颗数永远 `None`。
    let mut blocked_reason: Option<rein_domain::focus::SmartPlanBlock> = None;
    let (plan, kind, chosen, covered, next, available_ms, buffer, deadline) = match mode.as_str() {
        "until" => {
            let Some(deadline_ms) = query_number::<i64>(&query, "until") else {
                return invalid_request("mode=until 需要 until（UTC 毫秒）");
            };
            let deadline = Timestamp::from_millis(deadline_ms);
            if deadline_ms <= now.as_millis() {
                return invalid_request("until 必须晚于当前时刻");
            }
            let plan = plan_until(now, deadline, &config, cycles_done);
            let available = deadline_ms - now.as_millis();
            // `kind` / `buffer_ms` 只在智能排程里有意义：到点与按颗数没有「情形」，也没有
            // 空档缓冲。给它们填一个形似有值的默认值，会让调用方以为这两种模式也读了日程。
            (
                plan,
                None,
                None,
                Vec::new(),
                None,
                available,
                None,
                Some(deadline),
            )
        }
        "count" => {
            let count = query_number::<u16>(&query, "count").unwrap_or(4);
            let plan = plan_count(now, count, &config, cycles_done);
            let available = plan.as_ref().map_or(0, |plan| plan.total_ms);
            (plan, None, None, Vec::new(), None, available, None, None)
        }
        _ => {
            let smart = resolve_smart_plan(now, &windows, &config, cycles_done, buffer_ms, cutoff);
            let SmartPlan {
                plan,
                kind,
                chosen,
                covered,
                next,
                buffer_ms: buffer,
                available_ms,
                deadline,
                cutoff: _effective_cutoff,
                blocked,
            } = smart;
            blocked_reason = blocked;
            (
                plan,
                Some(kind),
                chosen,
                covered,
                next,
                available_ms,
                Some(buffer),
                deadline,
            )
        }
    };

    (
        StatusCode::OK,
        Json(json!({
            "now_ms": now.as_millis(),
            "mode": mode,
            "kind": kind.map(SmartPlanKind::as_str),
            "available_ms": available_ms,
            "buffer_ms": buffer,
            "deadline_ms": deadline.map(|value| value.as_millis()),
            "chosen": chosen.as_ref().map(window_view),
            "covered": covered.iter().map(window_view).collect::<Vec<_>>(),
            "next": next.as_ref().map(window_view),
            "cutoff_ms": match mode.as_str() {
                "smart" => cutoff.map(Timestamp::as_millis),
                _ => None,
            },
            "blocked": blocked_reason.map(rein_domain::focus::SmartPlanBlock::as_str),
            "cycles_done": cycles_done,
            "config": {
                "focus_ms": config.focus_ms,
                "short_break_ms": config.short_break_ms,
                "long_break_ms": config.long_break_ms,
                "cycles_before_long_break": config.cycles_before_long_break,
            },
            "plan": plan.as_ref().map(plan_view),
            // 内部诊断字段（不属于协议契约）：日程快照走的哪条读路径。
            "source": source,
        })),
    )
        .into_response()
}

/// 计划条目的 JSON 形状。
fn plan_view(plan: &FocusPlan) -> Value {
    json!({
        "source": plan.source.as_str(),
        "focus_ms": plan.focus_ms,
        "break_ms": plan.break_ms,
        "total_focus_ms": plan.total_focus_ms,
        "total_ms": plan.total_ms,
        "start_at_ms": plan.start_at.as_millis(),
        "ends_at_ms": plan.ends_at.as_millis(),
        "deadline_ms": plan.deadline.map(|value| value.as_millis()),
        "linked_item_id": plan.linked_item_id.map(|id| id.to_string()),
        "last_focus_ms": plan.last_focus_ms,
        "fallback": plan.fallback,
        "rounds": plan.rounds.iter().map(round_view).collect::<Vec<_>>(),
    })
}

/// 一颗的 JSON 形状。
fn round_view(round: &FocusRound) -> Value {
    json!({
        "focus_ms": round.focus_ms,
        "break_after_ms": round.break_after_ms,
        "long_break": round.long_break,
    })
}

/// 时间窗的 JSON 形状。
fn window_view(window: &PlanWindow) -> Value {
    json!({
        "item_id": window.item_id.to_string(),
        "title": window.title,
        "start_at_ms": window.start_at.as_millis(),
        "end_at_ms": window.end_at.as_millis(),
    })
}

/// 从查询串里取一个数字参数；缺省或解析失败都返回 `None`。
///
/// 与 `routes_agenda` / `routes_messages` 的同名辅助一致：`apps/server` 不直接依赖
/// `serde_urlencoded`，这里只需要几个数字；也不做百分号解码——数字与 `mode` 都不需要编码。
fn query_number<T: FromStr>(query: &str, key: &str) -> Option<T> {
    query_text(query, key)?.parse::<T>().ok()
}

/// 从查询串里取一个文本参数（用于 `mode`）。
fn query_text(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        let Some((name, value)) = pair.split_once('=') else {
            continue;
        };
        if name == key {
            return Some(value.to_owned());
        }
    }
    None
}
