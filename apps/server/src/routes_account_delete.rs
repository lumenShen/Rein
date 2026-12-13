//! 账号数据删除端点（`DELETE /v1/account`）。
//!
//! `docs/release-readiness.md` 的 L3-7 写着「有导出、无删除」。导出端点（
//! [`crate::routes_export`]）解决了「取回自己的数据」，本模块补上另一半：**删除**。
//!
//! # 端点契约
//!
//! ```text
//! DELETE /v1/account?confirm=<账号 id>
//! 请求头（可选）：idempotency-key: <客户端自选的不透明字符串>
//! ```
//!
//! | 情形 | 状态码 | 响应体 |
//! | --- | --- | --- |
//! | 缺少 `confirm`、或与请求账号不一致 | 400 | `{"error":"CONFIRMATION_REQUIRED","message":"...需要 ?confirm=<你的账号 id> 才能删除"}` |
//! | 首次删除成功 | 200 | `{"deleted":true,"events":N,"streams":N,"conversations":N,"agenda_items":N}` |
//! | 同一 `idempotency-key` 重发 | 200 | 首次的计数 + `"already_deleted":true` |
//! | 无键重发（数据已删） | 200 | 同样的字段，计数为 0（资源级别的幂等） |
//! | 存储故障 | 500 | `{"error":"INTERNAL_RETRYABLE",...}`；事务已回滚，**一行都没删** |
//!
//! # 删除范围
//!
//! 同一事务内删除该账号在 `events`、`streams`、`conversation_index`、`conversations`、
//! `agenda_projection`、`timer_projection`、`projection_state`、`idempotency`、`revisions`、
//! `outbox` 里的**每一行**。前三张业务表之外的三张容易被漏掉，但都是账号数据：
//! `idempotency` 存着首次请求的完整事件与载荷（正文就在里面），`revisions` 与 `outbox`
//! 则是指向已删流/事件的残留引用。
//!
//! 端点响应只暴露四个业务计数（`events` / `streams` / `conversations` / `agenda_items`）；
//! 其余各表的行数进审计日志。注意 `agenda_items` 是 `agenda_projection` 的行数：
//! **内存后端没有投影表，该字段恒为 0**（日程事件本身仍被删除，`GET /v1/agenda` 随即读空）；
//! SQLite 后端则是真实的投影行数。
//!
//! # 为什么 `confirm` 必须逐字等于请求账号
//!
//! 删除不可逆，且账号 id 通常是客户端从配置里读出来的——一次复制粘贴错误、一次把
//! `?confirm=` 留在脚本里复用、一次「删除 B 账号却带着 A 的请求头」，都会删掉错的人。
//! 因此本端点要求调用方**手工重述**它要删的账号：`confirm` 必须与 [`AccountAuth`] 解出的
//! 账号 `to_string()` 完全相等（同一份 `acc_<uuid>` 文本、不加空格、不做大小写折叠）。
//!
//! 三个细节是刻意的：
//!
//! - **不做百分号解码**：`confirm` 的值里出现 `%` 就说明它不是原样账号 id；把
//!   `acc%5F...` 悄悄解成 `acc_...` 等于替调用方猜意图（与票据参数同一立场）。
//! - **不接受多个 `confirm`**：`?confirm=别人的&confirm=我的` 若取第一个，就成了“哪条先
//!   被服务端读到就删哪个”的歧义；这里要求恰好一个值。
//! - **不回显收到的值**：它可能是别人的账号 id，把它写进响应或日志等于把「某个账号存在」
//!   变成可探测事实。日志只记「收到了几个 confirm」。
//!
//! 账号本身只来自 [`AccountAuth`]（票据或开发头），因此**任何人只能删自己的账号**：
//! 即使 `confirm` 是别人的 id，也只会得到 400，不会触达别人的数据。
//!
//! # 为什么删除必须在一个事务里
//!
//! 账号数据分布在十张表里（事件、流、会话索引、归属、两张投影 + 水位、幂等、revision、
//! outbox）。拆分提交会留下比「没删干净」更糟的中间态：
//!
//! - 事件删了、幂等记录还在：客户端重发同一条命令会拿回一个指向**不存在事件**的 ACK；
//! - 投影删了、流还在：读路径发现投影落后，永久回退折叠（每次读都 O(事件数)）；
//! - 一半表删了、一半没删：这份账号既不是“有数据”也不是“没有数据”，导出端点可能给出
//!   一份缺了开头的备份（那正是 [`crate::routes_export`] 拒绝 409 的情形，但这里连 409
//!   都救不了——数据已经真的没了）。
//!
//! 所以删除要么整体生效、要么整体回滚；SQLite 后端的 `BEGIN IMMEDIATE` 事务见
//! [`Backend::delete_account`]。删除在 [`AppState::with_backend_mut`] 的写路径锁里执行，
//! 期间不会有新事件插进 DELETE 之间。
//!
//! # 为什么不删设备 / 票据
//!
//! 设备行（`devices`）与票据属于身份层：它们记录「这台机器曾经/正在属于这个账号」。
//! 删掉业务数据后设备会变成孤儿，下一次登录重新绑定即可；而顺手删设备会让“重新登录”
//! 变成一次不可恢复的配对丢失——用户必须重新走配对流程，旧设备的撤销记录也一并消失。
//! 设备表的清理涉及所有权转移、撤销、审计保留期等独立决策，**本批次明确不做**。
//!
//! 同理，已经扇出到**在线会话有界队列**里的事件副本也不在本端点的删除范围：那是一份
//! 进程内的投递缓冲，连接断开或客户端重新订阅时补发路径读到的就是已被清空的存储。
//! 这条边界写在端点文档里，而不是让调用方以为“删完立刻就再也没有任何副本”。
//!
//! # 为什么审计日志不记业务内容
//!
//! 成功的删除必须留下 `warn!` 级别的审计行：账号、各表删除行数、请求来源
//! （`auth_mode`）。但**不记录**标题、正文、事件载荷、会话 id——审计日志通常会被集中
//! 收集并长期保留，而本端点的全部意义就是让用户的数据消失；如果删除把用户内容抄进
//! 运维日志，这个端点就自己成了泄漏渠道。行数足以回答「删了什么规模」，内容不属于审计。
//!
//! # 幂等回执的作用域（必须说清楚的限制）
//!
//! `idempotency-key` 的“首次结果”保存在进程内的回执表里（与 [`AppState`] 同寿命）：
//! 同一个键重发返回首次计数与 `already_deleted: true`，不会第二次统计（也就不会被监控
//! 当成两次删除）。这是幂等键的严格语义：**首次成功之后新写入的数据不会被这个键删掉**。
//! 进程重启后回执丢失，同键重发的行为退化为**无键重发**：所有 DELETE
//! 匹配 0 行、返回计数 0。这仍然是安全的（删除是资源级幂等，不会误删别的数据），
//! 只是不再回放首次计数——回执是“响应缓存”，不是数据；把首次回执持久化需要一张新表
//! 与迁移，不在本批次范围内。
//!
//! # 顺序（不可交换）
//!
//! 二次确认 → 幂等键校验 → 回执查询 → 删除 → 审计 → 回执写入。
//!
//! 确认失败必须在**任何**存储访问之前返回：一次拼错的 `confirm` 不应该消耗数据库事务，
//! 更不应该留下“反正删了再说”的可能。删除不做写限流：它不是写命令（不分配 `seq`、
//! 不产生事件），首次成功之后的重复请求本身就是零行删除；更重要的是，写限流桶会被写命令
//! 耗光——如果删除共享它，恰好在上传/写入频繁时用户就删不掉自己的数据，隐私端点反而成了
//! 限流的受害者。

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use rein_domain::ids::AccountId;
use rein_protocol::ErrorCode;
use rein_server_store::AccountDeletionReport;
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::backend::Backend;
use crate::routes_conv::{AccountAuth, invalid_request};
use crate::routes_messages::IDEMPOTENCY_KEY_HEADER;

/// 二次确认的查询参数名。
const CONFIRM_PARAM: &str = "confirm";

/// 缺少/不匹配二次确认时的错误码。
///
/// 协议的错误码表里没有「需要二次确认」，而 `crates/**` 不在本端点的改动范围里。这个字面量
/// 只出现在本端点的 400 响应体，不进协议帧；语义是“这个请求还不够资格触发删除”，
/// 客户端应当停下来向用户确认，而不是退避重试。
const CONFIRMATION_REQUIRED: &str = "CONFIRMATION_REQUIRED";

/// `idempotency-key` 的最大字符数。
///
/// 键只用于回执查表，长到几百字符没有意义；设上限是为了让回执表的内存占用有界
/// （键会被复制进回执表，而端点本身没有限流兜底）。
const MAX_IDEMPOTENCY_KEY_CHARS: usize = 200;

/// 进程内回执表最多保留多少条。
///
/// 删除是极低频操作，1024 条已经远超正常客户端的重试并发。超过后丢弃一条最早的键
/// （`BTreeMap` 按键排序，丢谁都安全）：该键的重发退化成“再删一次、计数 0”，仍然幂等。
const MAX_RECEIPTS: usize = 1024;

/// “首次删除结果”的进程内回执表，键是 `(账号, idempotency-key)`。
///
/// 为什么放在静态变量而不是 [`AppState`] 的字段：本批次的改动范围只允许在网关层新增
/// 路由与模块（`AppState` 的字段属于共享状态的形状，改它要同时动所有装配点）。回执是
/// **纯展示缓存**：丢了只会少回放一次首次计数，不会改变任何删除语义；线上一个进程只有
/// 一个 `AppState`，两者寿命本来就相同。
static DELETION_RECEIPTS: OnceLock<
    tokio::sync::Mutex<BTreeMap<(AccountId, String), AccountDeletionReport>>,
> = OnceLock::new();

/// `DELETE /v1/account?confirm=<账号 id>`：删除当前账号的全部业务数据。
///
/// 账号只来自 [`AccountAuth`]，请求里不接受任何“删哪个账号”的参数（`confirm` 只是对
/// 同一个账号的重述）。审计与回执的行为见模块文档。
pub(crate) async fn delete_account(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Response {
    // 二次确认必须在任何存储访问之前：拼错的 confirm 不该消耗一次事务，也不该有任何
    // “可能已经开始删了”的窗口。
    let expected = account_id.to_string();
    let confirmations = query_values(query.as_deref(), CONFIRM_PARAM);
    if confirmations.len() != 1 || confirmations[0] != expected {
        tracing::warn!(
            audit = true,
            account = %account_id,
            auth_mode = state.auth.mode.as_str(),
            reason = if confirmations.is_empty() {
                "confirm_missing"
            } else {
                "confirm_mismatch"
            },
            // 只记“收到了几个值”，不记值本身：它可能是别人的账号 id。
            confirm_values = confirmations.len(),
            "账号删除缺少有效的二次确认，拒绝请求（审计）"
        );
        return confirmation_required();
    }

    let idempotency_key = match read_idempotency_key(&headers) {
        Ok(key) => key,
        Err(response) => return response,
    };

    // 同一个键的重发必须拿回首次结果。这里用异步互斥量串行化**同一进程内**的删除：
    // 两个并发的同键请求若各自读一遍回执再各自删除，第二个会拿到计数 0 而不是首次计数，
    // 而且会在审计里留下两条“已删除”。删除本身低频，串行化的代价可以忽略。
    let mut receipts = match idempotency_key.as_ref() {
        Some(_) => Some(receipts().lock().await),
        None => None,
    };
    if let (Some(guard), Some(key)) = (receipts.as_ref(), idempotency_key.as_ref())
        && let Some(previous) = guard.get(&(account_id, key.clone()))
    {
        tracing::info!(
            audit = true,
            account = %account_id,
            auth_mode = state.auth.mode.as_str(),
            original_total_rows = previous.total(),
            "账号删除的幂等重放，未重复删除（审计）"
        );
        return deleted_response(previous, true);
    }

    // 同步 SQLite 写会阻塞线程：与其他写端点一致，放进阻塞线程池，绝不占用异步执行器。
    let state_for_delete = Arc::clone(&state);
    let outcome = tokio::task::spawn_blocking(move || {
        state_for_delete
            .with_backend_mut(|backend: &mut Backend| backend.delete_account(account_id))
    })
    .await;

    let report = match outcome {
        Ok(Ok(report)) => report,
        Ok(Err(error)) => {
            // 细节（SQL、路径）只进日志；对外只回“没删成功，可以重试”。
            tracing::error!(
                account = %account_id,
                auth_mode = state.auth.mode.as_str(),
                error = %error,
                "账号数据删除失败，事务已回滚"
            );
            return internal_error("删除账号失败，未删除任何数据，请稍后重试");
        }
        Err(join_error) => {
            // 阻塞线程 panic 会返回 `JoinError`：不能 unwrap，否则客户端只看到连接被关闭。
            // `with_backend_mut` 在 panic 时会把后端放回，所以这里丢掉的是这一次删除，
            // 不是整个后端。
            tracing::error!(
                account = %account_id,
                auth_mode = state.auth.mode.as_str(),
                error = %join_error,
                "账号数据删除的提交线程 panic，事务未提交"
            );
            return internal_error("删除账号失败，未删除任何数据，请稍后重试");
        }
    };

    // 事件流之外还有跑步轨迹文件：它们是账号数据，必须一起删。
    let tracks = state.run_tracks_dir().join(account_id.to_string());
    match std::fs::remove_dir_all(&tracks) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::error!(account = %account_id, error = %error, "删除跑步轨迹目录失败（事件已删）");
        }
    }

    // 审计：只记“谁、来源、各表删了多少行”。不记标题/正文/会话 id（见模块文档）。
    tracing::warn!(
        audit = true,
        account = %account_id,
        auth_mode = state.auth.mode.as_str(),
        events = report.events,
        streams = report.streams,
        conversation_index = report.conversation_index,
        conversations = report.conversations,
        agenda_items = report.agenda_items,
        timer_projection = report.timer_projection,
        projection_state = report.projection_state,
        idempotency = report.idempotency,
        revisions = report.revisions,
        outbox = report.outbox,
        total_rows = report.total(),
        "账号数据已删除（不可逆，审计）"
    );

    if let (Some(guard), Some(key)) = (receipts.as_mut(), idempotency_key.as_ref()) {
        if guard.len() >= MAX_RECEIPTS {
            // 丢弃一条最早的键：它的重发退化为“再删一次、计数 0”，仍然是安全的幂等。
            guard.pop_first();
        }
        guard.insert((account_id, key.clone()), report);
    }

    deleted_response(&report, false)
}

/// 进程内回执表（首次访问时初始化）。
fn receipts() -> &'static tokio::sync::Mutex<BTreeMap<(AccountId, String), AccountDeletionReport>> {
    DELETION_RECEIPTS.get_or_init(|| tokio::sync::Mutex::new(BTreeMap::new()))
}

/// 200：成功（含同键重放）。
///
/// 首次成功**不带** `already_deleted` 字段（缺省即“这次真的删了”）；重放带
/// `already_deleted: true` 与首次的计数。两者的其余字段名完全一致，客户端不需要两套解析。
fn deleted_response(report: &AccountDeletionReport, already_deleted: bool) -> Response {
    let mut body = Map::new();
    body.insert("deleted".to_owned(), Value::Bool(true));
    if already_deleted {
        body.insert("already_deleted".to_owned(), Value::Bool(true));
    }
    body.insert("events".to_owned(), Value::from(report.events));
    body.insert("streams".to_owned(), Value::from(report.streams));
    body.insert(
        "conversations".to_owned(),
        Value::from(report.conversations),
    );
    body.insert("agenda_items".to_owned(), Value::from(report.agenda_items));
    (StatusCode::OK, Json(Value::Object(body))).into_response()
}

/// 400：缺少/不匹配二次确认（不删除任何东西）。
fn confirmation_required() -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": CONFIRMATION_REQUIRED,
            "message": "删除账号是不可逆操作，需要 ?confirm=<你的账号 id> 才能删除",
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

/// 从查询串里取出某个参数的全部原始值。
///
/// 与 `crate::query_param` 一样不做百分号解码（理由见模块文档）；区别是**保留重复参数**：
/// `confirm` 出现多次时调用方必须能看见“有歧义”，而不是被取第一个值悄悄消解。
fn query_values<'a>(query: Option<&'a str>, name: &str) -> Vec<&'a str> {
    let Some(query) = query else {
        return Vec::new();
    };
    let mut values = Vec::new();
    for pair in query.split('&') {
        let (key, value) = match pair.split_once('=') {
            Some(pair) => pair,
            None => (pair, ""),
        };
        if key == name {
            values.push(value);
        }
    }
    values
}

/// 读取可选的 `idempotency-key`。
///
/// 空键与超长键都返回 400：前者无法作为回执的键（会让所有“没填”的请求互相顶掉），
/// 后者会让回执表的内存占用失去上界。键本身按**不透明字符串**处理——它不是 `OpId`，
/// 因为删除不是命令、不分配 `seq`，也没有命令幂等表可用。
fn read_idempotency_key(headers: &HeaderMap) -> Result<Option<String>, Response> {
    let Some(raw) = headers.get(IDEMPOTENCY_KEY_HEADER) else {
        return Ok(None);
    };
    let key = raw
        .to_str()
        .map_err(|_| invalid_request("请求头 idempotency-key 不是合法的 UTF-8 文本"))?;
    if key.trim().is_empty() {
        return Err(invalid_request("请求头 idempotency-key 不能为空"));
    }
    if key.chars().count() > MAX_IDEMPOTENCY_KEY_CHARS {
        return Err(invalid_request(&format!(
            "请求头 idempotency-key 过长（最多 {MAX_IDEMPOTENCY_KEY_CHARS} 个字符）"
        )));
    }
    Ok(Some(key.to_owned()))
}
