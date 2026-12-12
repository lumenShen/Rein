//! 存活与就绪分离：`GET /healthz`（只证明进程活着）与 `GET /readyz`（探测后端可用性）。
//!
//! # 为什么两个端点必须分开
//!
//! `/healthz` 探的是“进程还在不在跑”，`/readyz` 探的是“现在能不能接流量”。把它们合并成
//! 一个端点只有两种结果，而且都错：
//!
//! - 合并“严格一点”（含存储探测）：SQLite 短暂忙、磁盘一时满、迁移脚本正在跑，都会让存活
//!   探针失败，编排层于是**重启一个本身没坏的进程**——故障被放大成重启风暴；
//! - 合并“宽松一点”（只看进程）：SQLite 文件损坏、目录被清空、库被换成别的实例的副本时，
//!   负载均衡仍然把写请求打进来。写入全部失败，而探针一路 200。
//!
//! 因此：
//!
//! - `GET /healthz`（`lib.rs` 里的 `healthz`）**保持原样**：只回进程信息
//!   （版本、协议版本、uptime），永远 200（除非监听本身失败，那时整个端口都不通）。
//!   它不碰存储，也不该碰。
//! - [`readyz`]（`/readyz`）真的读一次后端：内存后端恒 `ok`（没有可失败的读），
//!   SQLite 后端读一次 `schema_version` 并核对迁移版本；失败返回 503。
//!
//! # 为什么 503 的响应体里**没有**失败原因
//!
//! `/readyz` 不需要认证（见 [`readyz`]），因此它的响应体对**任何能连到端口的人**可见。
//! SQLite 的错误文本里直接带着数据库文件路径（`StoreError::Backend` 会把
//! `parent.display()` 拼进去），有的还会带 SQL 片段或表名——那是一张现成的地图：库在哪、
//! 什么表、用什么语句查的。探针只需要一个布尔量，因此响应体只给 `ok` / `error`，
//! 详细原因进**日志**（那里本来就只有运维能读，而且与其它诊断信息在一起）。
//!
//! 这条规则与 `/metrics` 相同：真正的边界在网络层（回环/内网、或由前置代理只暴露给抓取
//! 网段），而不是靠端点自己做认证。
//!
//! # 为什么探测不放到 `spawn_blocking`
//!
//! 一次探测是一条主键级别的读（`PRAGMA user_version`），在内存/单文件 SQLite 上是微秒级；
//! 把它挪到阻塞线程池会引入一次调度往返与一个 `Arc<AppState>` 的生命周期问题，收益为负。
//! `/metrics` 渲染同样是就地完成的。若将来探测扩成多次 IO，再改成 `spawn_blocking`。
//!
//! # 为什么测试用 [`probe_with`] 而不是在 [`Backend`] 上开后门
//!
//! “打开成功、随后读失败”的 SQLite 状态在跨平台测试里无法稳定构造（Windows 上无法删除
//! 一个仍被连接持有的库文件）。与其在 [`Backend`] 上加一个只给测试用的失败开关（那会
//! 让生产类型多出一条永不发生的分支），不如把“读一次”抽象成闭包参数：
//! [`probe`] 对真实后端调用 [`probe_with`]，测试则可以直接构造失败结论。

use std::sync::{Arc, PoisonError};

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_server_store::MIGRATIONS;
use serde_json::{Value, json};

use crate::AppState;
use crate::backend::Backend;

/// 就绪探测的结论。
///
/// `detail` 是**只给日志**的失败原因：它可能带数据库路径、SQL 或表名，因此永远不进
/// HTTP 响应体（理由见模块文档）。构造只能通过 [`probe_with`]，避免“有 detail 但
/// `ready=true`”这种自相矛盾的状态。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProbeReport {
    server_store: &'static str,
    detail: Option<String>,
}

impl ProbeReport {
    /// 后端当前可用（可以接流量）。
    #[must_use]
    pub const fn is_ready(&self) -> bool {
        self.detail.is_none()
    }

    /// 后端类别（`memory` / `sqlite`），与 `/v1/protocol` 的 `server_store` 同源。
    #[must_use]
    pub const fn server_store(&self) -> &'static str {
        self.server_store
    }

    /// 失败原因（**只用于日志**）。成功时为 `None`。
    #[must_use]
    pub fn detail(&self) -> Option<&str> {
        self.detail.as_deref()
    }

    /// 探针响应体：`{ready, server_store, checks:{store}}`。
    ///
    /// 刻意用常量 `"ok"` / `"error"` 而不是把 `detail` 塞进来：见模块文档“为什么 503 的
    /// 响应体里没有失败原因”。
    #[must_use]
    pub fn body(&self) -> Value {
        let store = if self.is_ready() { "ok" } else { "error" };
        json!({
            "ready": self.is_ready(),
            "server_store": self.server_store,
            "checks": { "store": store },
        })
    }

    /// 把结论变成 HTTP 响应：就绪 200，否则 503。
    ///
    /// 503（`Service Unavailable`）而不是 500：语义是“暂时不能接流量，稍后重试”，
    /// 负载均衡与编排层据此把本实例摘掉而不是当成程序崩溃。
    #[must_use]
    pub fn response(&self) -> Response {
        let status = if self.is_ready() {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        };
        (status, Json(self.body())).into_response()
    }
}

/// 探测一个后端。
///
/// - 内存后端恒 `ok`：没有磁盘，也就没有“读失败”这一种状态。仍然返回完整结构，是为了让
///   探针（与本进程的运维脚本）不必按后端类别分支。
/// - SQLite 后端真的读一次：`schema_version()` 读 `PRAGMA user_version`（会触到库文件），
///   并要求它等于本程序支持的最新迁移版本。版本对不上意味着库没迁移完、或文件被换成了
///   别的实例的副本——两种状态下写入都会在运行期随机失败，正是就绪探测该拦的。
#[must_use]
pub fn probe(backend: &Backend) -> ProbeReport {
    match backend {
        Backend::Memory(_) => probe_with(backend.kind(), || Ok(())),
        Backend::Sqlite(store) => probe_with(backend.kind(), || {
            let version = store
                .schema_version()
                .map_err(|error| format!("schema_version 读取失败: {error}"))?;
            let expected = expected_schema_version();
            if version != expected {
                return Err(format!(
                    "schema_version={version} 与程序支持的 {expected} 不一致（库未迁移或被替换）"
                ));
            }
            Ok(())
        }),
    }
}

/// 程序支持的最新 schema 版本（`MIGRATIONS` 的最后一条）。
fn expected_schema_version() -> u32 {
    MIGRATIONS.last().map_or(0, |migration| migration.version)
}

/// 用一次“读探测”构造结论。
///
/// 这是探测的唯一构造入口：真实后端走 [`probe`]，测试（与将来新增的后端）直接注入
/// 一次可能失败的操作。`Err` 的内容只进日志。
#[must_use]
pub fn probe_with(kind: &'static str, check: impl FnOnce() -> Result<(), String>) -> ProbeReport {
    match check() {
        Ok(()) => ProbeReport {
            server_store: kind,
            detail: None,
        },
        Err(detail) => ProbeReport {
            server_store: kind,
            detail: Some(detail),
        },
    }
}

/// 探测进程当前持有的后端。
///
/// 与 `/metrics` 的渲染一样在请求线程里就地读：见模块文档“为什么不放到 spawn_blocking”。
///
/// 锁中毒不改变结论：`PoisonError::into_inner` 继续取值，因为“有人 panic 过”不等于
/// “后端已经不可读”，而就绪探测必须回答后者。
#[must_use]
pub fn probe_state(state: &AppState) -> ProbeReport {
    let service = state.command.lock().unwrap_or_else(PoisonError::into_inner);
    probe(service.ports())
}

/// `GET /readyz`：就绪探测（后端可用性）。
///
/// # 为什么这个端点**不需要认证**
///
/// 1. 探针（负载均衡、编排层、`kubectl` 之外的 systemd/云健康检查）按设计是**无凭据轮询**
///    的：要求 Bearer 头意味着探针要持有一份长期凭证（多一处可泄漏的密钥），或者实现
///    票据刷新（票据是连接级、5 分钟有效期，不适合机器轮询）。
/// 2. 响应体里**没有账号数据**：只有 `ready`、后端类别与 `ok`/`error`。失败原因刻意不返回
///    （见模块文档），因此这个端点不会变成“路径/表名泄漏器”。
/// 3. 真实的边界在网络层，和 `/metrics` 完全一样：部署时把它放在回环/内网，或由前置代理
///    只暴露给探针网段。**必须**像 `/metrics` 一样在网络层限制——本端点自身不做认证，
///    这一点写在代码里，而不是留给下一个人猜。
pub async fn readyz(State(state): State<Arc<AppState>>) -> Response {
    let report = probe_state(&state);
    if let Some(detail) = report.detail() {
        // 详细原因进日志（可能带库路径/SQL）。这条日志是排障的唯一入口：响应体只有 "error"。
        tracing::warn!(
            server_store = report.server_store(),
            reason = %detail,
            "就绪探测失败：后端存储不可读，返回 503（响应体不携带原因）"
        );
    }
    report.response()
}
