//! `rein-server` 服务端子模块：router

#[allow(unused_imports)]
#[path = "tracks_http.rs"]
mod tracks_http;

use crate::consts::*;
#[allow(unused_imports)]
use crate::handshake::*;
#[allow(unused_imports)]
use crate::imports::*;
use crate::routes_connectors;
use crate::routes_goals;
#[allow(unused_imports)]
use crate::routes_memories;
use crate::routes_plugins;
use crate::routes_profile;
use crate::routes_providers;
use crate::routes_reflect;
use crate::routes_search;
#[allow(unused_imports)]
use crate::socket::*;
use crate::state::*;
use axum::extract::DefaultBodyLimit;

/// 构造 HTTP 路由。
///
/// 认证在 `/v1/ws` 的 upgrade 阶段完成（见 [`HandshakeAuth`]）：票据有效的连接才会
/// 升级为 WebSocket，因此路由层本身不需要额外的中间件。
pub fn app(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        // 运维端点：不需要认证，理由见 `health::readyz` 与 `metrics_endpoint` 的注释。
        // 两者都必须像 `/metrics` 一样在网络层限制（回环/内网或前置代理只暴露给探针/抓取网段）。
        .route("/readyz", get(health::readyz))
        .route("/metrics", get(metrics_endpoint))
        .route("/v1/protocol", get(protocol))
        .route("/v1/ws", get(upgrade))
        // 会话登记（POST）与会话列表（GET）：账号由 `AccountAuth` 从票据或开发头取得。
        // 列表读的是建会话/发消息时维护的 `conversation_index`，不从事件流反推
        // （服务端没有枚举流的接口，空会话也不在事件表里；见 `routes_conversations_list`）。
        // 路由层不加中间件：extractor 会在 handler 之前完成认证，未认证请求根本进不来。
        .route(
            "/v1/conversations",
            post(routes_conv::create_conversation)
                .get(routes_conversations_list::list_conversations),
        )
        // 消息读写：只提供 HTTP `fetch` 的客户端（NSH 壳）也必须有收发通道。
        // 写路径仍走 `CommandService::submit`（策略/定序/幂等只有一处实现），
        // 读路径走 `Backend::replay_page`（与订阅补发同一套分页语义）。
        .route(
            "/v1/conversations/{conversation_id}/messages",
            post(routes_messages::create_message).get(routes_messages::list_messages),
        )
        // 日程读写端点：账号来自 `AccountAuth`，流固定为 `agenda:<账号>`。
        // 读：服务端把事件折叠成当前状态（弱网下壳不必反复重算），增量形态留给实时订阅者；
        // 折叠规则与客户端 `apply_event` 逐条对齐（见 routes_agenda 的模块文档）。
        // 写：仍走 `CommandService::submit`，但先把请求体组装成 `AgendaItem` 校验一遍——
        // 一条折叠器读不懂的载荷会让该账号的 `GET /v1/agenda` 永久 500（见
        // routes_agenda_write 的模块文档）。
        .route(
            "/v1/agenda",
            get(routes_agenda::list_agenda).post(routes_agenda_write::create_agenda_item),
        )
        .route(
            "/v1/agenda/{item_id}",
            delete(routes_agenda_write::delete_agenda_item),
        )
        // 跑步轨迹：按账号隔离的文件，PUT 原子覆盖、GET 按需拉取；不写事件流。
        .route(
            "/v1/run-tracks/{track_id}",
            put(tracks_http::put_track)
                .get(tracks_http::get_track)
                .layer(DefaultBodyLimit::max(
                    tracks_http::MAX_TRACK_BYTES,
                )),
        )
        // 跨设备活动会话 presence / 租约 / 代管关闭（ADR 0004 §6）。
        .route(
            "/v1/active-sessions",
            get(crate::sessions_http::list_sessions),
        )
        .route(
            "/v1/active-sessions/{session_id}/heartbeat",
            post(crate::sessions_http::heartbeat_session),
        )
        .route(
            "/v1/active-sessions/{session_id}/stop",
            post(crate::sessions_http::stop_session),
        )
        // 番茄钟读写端点：账号来自 `AccountAuth`，流固定为 `timer:main`。
        // 读：服务端把 `timer.changed` 快照流折叠成当前状态，并由**服务端**算
        // `remaining_ms` / `server_now_ms`（客户端时钟不可信，倒计时以
        // `ends_at_server_ms` 为准）；空流返回 idle 而不是 404。
        // 写：仍走 `CommandService::submit`，但「读当前状态 → 应用命令 → 写事件」在
        // 同一把写锁内完成，否则并发的两条 `start` 会各写一条 revision 相同的事件
        // （见 routes_timer 的模块文档）。
        .route(
            "/v1/timer",
            get(routes_timer::get_timer).post(routes_timer::change_timer),
        )
        // 安排专注：只读地算一份计划（智能 / 到点 / 按颗数）。输入是当前日程与番茄钟配置，
        // 规则在 `rein_domain::focus`；不写事件、不落库（见 routes_timer::plan 的模块文档）。
        .route("/v1/timer/plan", get(routes_timer::plan_focus))
        // 账号数据导出：把当前账号的全部事件按 NDJSON 导出（隐私合规的「取回自己的数据」）。
        // 账号只来自 `AccountAuth`，流清单来自固定流 + 会话索引（服务端没有流枚举接口）；
        // 历史被裁剪时宁可 409 也不给一份缺头的备份（见 `routes_export` 的模块文档）。
        // 重量建议：**无状态**纯计算端点。壳把历史组记录一并送来，服务端只跑
        // `crates/training-score` 里移植过来的算法（v2 的 trainingAdvice），
        // 不折叠事件流、不读存储（见 routes_advice 的模块文档）。
        .route("/v1/training/advice", post(routes_advice::advice))
        .route("/v1/export", get(routes_export::export_account))
        // 账号数据删除：不可逆操作的另半边（隐私合规的「删除自己的数据」）。
        // 必须带 `?confirm=<账号 id>` 且与 `AccountAuth` 解出的账号逐字一致；整组 DELETE 在
        // 同一事务里执行，失败整体回滚。设备/票据行保留（见 `routes_account_delete` 模块文档）。
        .route(
            "/v1/account",
            delete(routes_account_delete::delete_account),
        )
        // 设备管理：账号同样来自 `AccountAuth`；两个端点都不创建/修改设备记录
        // （注册只发生在配对流程，见 `devices` 的模块文档）。
        .route("/v1/devices", get(devices::list_devices))
        .route(
            "/v1/devices/{device_id}/revoke",
            post(devices::revoke_device),
        )
        .route("/v1/runs", post(routes_run::create_run))
        .route("/v1/runs/{run_id}", get(routes_run::get_run))
        // 取消是控制面动作：幂等，且对未知 Run 也回 202（否则会变成 Run 枚举器）。
        // 真正的终态由后台任务写入，见 `routes_run::cancel_run` 的模块说明。
        .route("/v1/runs/{run_id}/cancel", post(routes_run::cancel_run))
        // 运行中插话：步边界注入，不打断当前模型调用或工具执行。
        .route("/v1/runs/{run_id}/steer", post(routes_run::steer_run))
        // 审批：先查待办，再交决定。见 `approval_desk` 的模块文档。
        .route("/v1/runs/{run_id}/approvals", get(routes_run::list_approvals))
        .route("/v1/runs/{run_id}/approvals/{request_id}", post(routes_run::decide_approval))
        // 账号级「以后都不用问」放行管理：设置页列出已放行工具并支持随时撤销。
        .route("/v1/approvals/standing", get(routes_run::list_standing_approvals))
        .route(
            "/v1/approvals/standing/{tool_name}",
            delete(routes_run::revoke_standing_approval),
        )
        // 全文搜索：跨会话或限定单个会话。见 `routes_search` 的模块文档。
        .route("/v1/messages/search", get(routes_search::search_messages))
        // 模型服务商：界面靠它回答"我配了什么、能用哪些模型"。
        // 记忆：查看与删除是"用户能否信任记忆系统"的前提。
        .route(
            "/v1/memories",
            get(routes_memories::list_memories).post(routes_memories::create_memory),
        )
        .route(
            "/v1/memories/search",
            post(routes_memories::search_memories),
        )
        .route(
            "/v1/memories/embedding",
            get(routes_memories::get_embedding_status)
                .put(routes_memories::save_embedding_config),
        )
        .route(
            "/v1/memories/embedding/load",
            post(routes_memories::load_local_embedding),
        )
        .route(
            "/v1/memories/embedding/import",
            post(routes_memories::import_local_embedding),
        )
        .route(
            "/v1/memories/embedding/test",
            post(routes_memories::test_embedding),
        )
        .route(
            "/v1/memories/embedding/rebuild",
            post(routes_memories::rebuild_embeddings),
        )
        .route("/v1/memories/{memory_id}", delete(routes_memories::delete_memory))
        // 用户画像：每次聊天完整注入的个人资料。用户可读写，界面显示真实落盘路径。
        .route(
            "/v1/profile",
            get(routes_profile::get_profile).put(routes_profile::save_profile),
        )
        // 每日 reflect：手动触发（定时由 `daily_reflect_loop` 负责）。
        .route("/v1/reflect", post(routes_reflect::run_reflect_now))
        // 目标循环：一个会话一个目标，宿主自动推进到模型报告完成/阻塞或用户停止。
        .route(
            "/v1/goals",
            get(routes_goals::list_goals).post(routes_goals::create_goal),
        )
        .route("/v1/goals/{goal_id}/stop", post(routes_goals::stop_goal))
        .route("/v1/goals/{goal_id}/resume", post(routes_goals::resume_goal))
        // AI 连接器：工具分组的账号级导入与开关（界面与执行门禁共用同一份状态）。
        .route(
            "/v1/ai/connectors",
            get(routes_connectors::list_connectors),
        )
        .route(
            "/v1/ai/connectors/{connector_id}",
            axum::routing::patch(routes_connectors::patch_connector),
        )
        .route("/v1/providers", get(routes_providers::list_providers)
            .post(routes_providers::upsert_provider))
        .route("/v1/providers/{provider_id}", delete(routes_providers::delete_provider))
        .route("/v1/providers/active", post(routes_providers::set_active_model))
        .route("/v1/providers/test", post(routes_providers::test_provider))
        .route("/v1/providers/models", post(routes_providers::fetch_provider_models))
        .route("/v1/providers/reveal", post(routes_providers::reveal_provider_key))
        .route(
            "/v1/ai/process-settings",
            get(routes_providers::get_process_settings)
                .put(routes_providers::save_process_settings),
        )
        // 插件管理：四态开关、能力授权、配置项、插槽视图、自定义插件安装与 Host API 实时鉴权。
        .route(
            "/v1/plugins",
            get(routes_plugins::list_plugins).post(routes_plugins::install_plugin),
        )
        .route(
            "/v1/plugins/{plugin_id}",
            axum::routing::patch(routes_plugins::patch_plugin)
                .delete(routes_plugins::uninstall_plugin),
        )
        .route(
            "/v1/plugins/{plugin_id}/host-api-test",
            post(routes_plugins::test_plugin_host_api),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// `GET /metrics`：Prometheus 文本格式的进程指标。
///
/// # 为什么这个端点**不需要认证**
///
/// 1. 指标里**没有账号数据**：只有计数、按原因分类的拒绝数与会话队列深度。会话 ID 是
///    进程内序号（`sess_<n>`），跨进程无意义，也不能用来读任何数据。任何真正的身份
///    信息（账号、设备、票据）都不进标签——把它们写进标签会同时造成泄漏与基数爆炸。
/// 2. 监控系统（Prometheus / 云厂商采集器）按设计是**无凭据轮询**的：要求 Bearer 头
///    意味着指标采集要么拿一份长期凭证（多一处可以泄漏的密钥），要么在抓取器里实现
///    票据刷新（票据是连接级、5 分钟有效期，不适合机器轮询）。
/// 3. 泄露的真实风险由“绑定地址”控制，而不是由这个端点控制：生产部署把它放在回环/
///    内网，或由前置代理只暴露给抓取网段——这与 `/healthz` 的处置方式一致。
///
/// 反过来说，如果将来指标里要加“按账号的写入量”这类信息，就必须同时给这个端点加上
/// 认证或聚合，否则它会变成一个账号枚举器。这条约束写在代码里，而不是留给下一个人猜。
///
/// 响应体由 [`Metrics::render`] 生成：渲染是纯内存操作，不碰存储、不加锁等待写路径，
/// 因此抓取不会被写命令阻塞，写命令也不会被抓取拖慢。
pub(crate) async fn metrics_endpoint(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    (
        [(CONTENT_TYPE, METRICS_CONTENT_TYPE)],
        state.metrics().render(),
    )
}

/// 存活探测。只报告进程信息，不触碰存储：健康检查不应因为下游慢而放大故障。
///
/// # 为什么它保持不变（不并入就绪判定）
///
/// 这里**永远**返回 200：它回答的是“进程还在不在跑”，而不是“能不能接流量”。把存储探测
/// 塞进来会让一次 SQLite 忙碌或磁盘抖动触发编排层重启——重启一个本身没坏的进程只会把
/// 一次慢查询放大成重启风暴。需要的那个问题由 [`health::readyz`] 回答（503 时摘流量，
/// 不重启）。两件事分开，才既能发现坏实例又不会自我放大。
pub(crate) async fn healthz(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let elapsed_ms = Timestamp::system_now()
        .as_millis()
        .saturating_sub(state.started_at.as_millis())
        .max(0);
    Json(json!({
        "status": "ok",
        "service": SERVICE_NAME,
        "version": env!("CARGO_PKG_VERSION"),
        "protocol_version": PROTOCOL_VERSION,
        "uptime_ms": u64::try_from(elapsed_ms).unwrap_or(0),
    }))
}

/// 协议自述。客户端据此判断帧版本、错误码与功能可用性。
///
/// `env` 是新增的发布环境自述：客户端（与运维脚本）可以据此确认“我连的是不是一份声明
/// 可发布的配置”，而不必去读启动日志。
///
/// # 为什么 production + `insecure-dev` 要返回 500
///
/// 这个组合在启动门槛（[`auth::production_violations`]）上已经被拒绝，运行期出现只可能是
/// “配置被绕过”。此时**不能**继续自述 `auth_mode=insecure-dev` 并返回 200：那等于对外
/// 宣布“我是一份生产部署，但账号可以自报”，读到的客户端会据此决定不带票据重连。返回 500
/// 是唯一安全的答案——协议自述不可信时，什么都不说比说错好。
pub(crate) async fn protocol(State(state): State<Arc<AppState>>) -> Response {
    let env = state.auth.env;
    if state.auth.is_misconfigured_for_release() {
        tracing::error!(
            env = env.as_str(),
            auth_mode = state.auth.mode.as_str(),
            "生产模式下认证模式不是 ticket：拒绝提供协议自述"
        );
        return server_misconfigured();
    }
    let auth_mode = state.auth.mode.as_str();
    if state.auth.mode == AuthMode::InsecureDev {
        // 只在真的没有认证时告警：ticket 模式下这条 warn 会变成噪音，反而掩盖真实告警。
        tracing::warn!(
            auth_mode,
            "未认证模式：账号来自 Hello 的 requested_account_id，任何能连到端口的人都能读任意账号，禁止用于生产环境"
        );
    }
    let error_codes: Vec<&'static str> = ALL_ERROR_CODES.iter().map(|code| code.as_str()).collect();
    Json(json!({
        "protocol_version": PROTOCOL_VERSION,
        "min_supported_version": MIN_SUPPORTED_VERSION,
        "client_frames": CLIENT_FRAMES,
        "server_frames": SERVER_FRAMES,
        "error_codes": error_codes,
        // 必须反映真实模式：客户端据此决定“要不要带票据重连”，谎报会直接变成事故。
        "auth_mode": auth_mode,
        // 发布环境：`dev` 可以无认证，`production` 只接受票据（启动已强制）。
        "env": env.as_str(),
        // 写路径后端：`memory` 重启即丢，`sqlite` 持久化。客户端与运维据此判断
        // “这台实例重启后历史与序号还在不在”，不必去读启动日志。
        "server_store": state.server_store(),
        // TLS 终止方声明：`disabled`（明文端口就是入口）或 `terminated-by-proxy`
        // （前置代理终止 TLS）。`production` 下只可能是后者（启动门槛已强制）。
        // 这是**声明**，不是“TLS 已生效”的证明——本服务不实现 TLS。
        "tls_mode": state.tls_mode().as_str(),
        // 明确能力边界：实时扇出仍是进程内缓冲（重启即丢），持久化取决于 `server_store`，
        // AI Run 尚未实现。
        "features": {
            "realtime": "in-memory",
            "persistence": state.persistence_feature(),
            "ai_runs": ai_runs_feature(),
        },
    }))
    .into_response()
}
