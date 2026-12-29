//! # Rein 服务端网关
//!
//! 可运行的 HTTP + WebSocket 骨架：
//!
//! - `GET /healthz`：**存活**探测（进程还活着、报告版本与 uptime），不触碰存储；
//! - `GET /readyz`：**就绪**探测（真的读一次后端；失败返回 503），见 [`health`]；
//! - `GET /metrics`：Prometheus 文本格式的进程指标（**不需要认证**，理由见 [`metrics`]）；
//! - `GET /v1/protocol`：协议能力自述，客户端据此选择帧版本与功能；
//! - `GET /v1/ws`：统一协议帧（规范 4.2）的 WebSocket 入口；
//! - `POST /v1/conversations`：为当前账号新建会话并登记归属（见 [`routes_conv`]）；
//! - `GET /v1/conversations`：当前账号的会话列表，按最近活动倒序（见
//!   [`routes_conversations_list`]；数据源是会话索引表，不是扫描事件流）；
//! - `GET /v1/devices`、`POST /v1/devices/{device_id}/revoke`：当前账号的设备列表与撤销
//!   （见 [`devices`]；设备快照由 `REIN_DEVICES_FILE` 持久化）；
//! - `POST /v1/runs`、`GET /v1/runs/{run_id}`：**dev 回显** Run（见 [`routes_run`]）；
//! - `GET /v1/export`：当前账号全部事件的 NDJSON 导出（见 [`routes_export`]；账号数据
//!   「取回」这一半）；
//! - `DELETE /v1/account`：当前账号全部业务数据的删除（见 [`routes_account_delete`]；
//!   「删除」这一半，要求 `?confirm=<账号 id>` 二次确认，设备行保留）。
//!
//! ## 日志格式
//!
//! `REIN_LOG_FORMAT=text`（默认）输出面向人的行文本，`=json` 输出单行 JSON；非法取值
//! 拒绝启动（理由见 [`logging`]）。两种格式共享同一批 `audit = true` 事件，JSON 下
//! `audit` 字段恒定存在（非审计日志为 `false`）。`REIN_LOG_SINK=file:<path>` 把同一批
//! 日志追加写入文件（与格式正交），打不开就拒绝启动。
//!
//! ## TLS 声明
//!
//! 本服务**不实现 TLS**：`axum::serve` 直接跑明文 HTTP/WS，票据是连接级 bearer 凭证。
//! `REIN_TLS_MODE` 声明谁终止 TLS（[`tls_config`]）：`production` 必须显式写
//! `terminated-by-proxy`，否则拒绝启动；`dev` 下未声明时按 `disabled` 运行并打 warn。
//! 启动摘要与 `/v1/protocol` 都带 `tls_mode`，让“这份进程声明了哪种传输形态”可取证。
//!
//! ## 写入限流
//!
//! 写命令（`ClientFrame::Command`）按 `account_id` 走令牌桶：默认每秒 20 次、突发 40，
//! 可用 `REIN_WRITE_RATE_LIMIT=<每秒次数>` 调整（突发固定为 2×）。超限时返回
//! `Ack{status: Rejected}` + `RATE_LIMITED` 与 `retry_after_ms`，**不分配 `seq`、
//! 不写事件、不入 outbox**——判定发生在 [`rein_server_core::CommandService::submit`]
//! 之前，理由见 [`AppState::write_limiter`] 的文档。
//!
//! ## 可观测性
//!
//! [`Metrics`] 记录命令结果、策略拒绝原因、事件追加数、补发分页数、Run 终态与会话
//! 队列深度；拒绝类事件（策略拒绝、限流、归属不符、票据验签失败）另外打一条
//! `audit = true` 的 `warn` 日志（只记“谁、为什么、对哪个流”，**不记载荷**）。

//!
//! HTTP 端点与服务端 WebSocket 握手使用同一套账号来源（ticket 验签 / `insecure-dev`
//! 的 `X-Rein-Account`），原因见 [`routes_conv`] 的模块文档：会话归属就是写权限。
//!
//! ## 认证状态（两种模式）
//!
//! 规范 4.3 要求“服务端必须根据认证会话确定账号，并验证该设备是否属于账号”。
//! 账号只能来自服务端能验证的东西，绝不能来自客户端的 `hello.requested_account_id`：
//! 订阅补发已经能按账号返回真实历史事件，若账号仍由客户端自报，任何人都能读任意账号。
//! 因此网关支持两种模式（见 [`auth`]）：
//!
//! - `ticket`：握手 query 携带 `?ticket=<SessionTicket JSON 的小写十六进制>`，
//!   服务端用 `rein-identity` 的 [`rein_identity::TicketIssuer::verify`] 校验
//!   （签名 → 过期 → 设备存在 → 未撤销 → 账号一致）后才升级为 WebSocket；缺失或失败
//!   一律 401，连接不会建立。账号与设备来自 [`rein_identity::VerifiedSession`]；
//! - `insecure-dev`（默认，仅本机开发）：账号直接来自 `hello.requested_account_id`。
//!   **任何能连到端口的人都能读任意账号的数据**，`/v1/protocol` 会如实声明
//!   [`INSECURE_DEV_AUTH_MODE`]，每次请求都打 `warn` 日志，启动时另有一条警告。
//!   绑定非回环地址时进程直接拒绝启动（见 [`auth::bind_is_allowed`]），只有显式设置
//!   `REIN_ALLOW_INSECURE_BIND=1` 才放行，且每次启动都会打印“明文、可被冒充”的警告；
//!
//! 发布环境由 `REIN_ENV` 声明（`dev` 默认 / `production`）。`production` 会强制一组
//! 启动不变式（见 [`auth::production_violations`]）：认证模式必须是 `ticket`、必须有
//! 合法的 64 位十六进制密钥、`REIN_ALLOW_INSECURE_BIND` 不生效、设备自动注册必须关闭。
//! 任一条不满足就拒绝启动，一次列出全部原因。`/v1/protocol` 的 `env` 字段如实自述环境，
//! 且 production 下 HTTP 端点与 WS 握手都只接受票据（`x-rein-account` 一键失效）。
//!
//! 协议帧没有为此改动：票据是连接级凭证，不属于 `Hello` / `Welcome` 的字段。
//!
//! ## 当前能力边界
//!
//! - 写路径已接 [`rein_server_core::CommandService`]：幂等、revision 校验与按流定序是真的。
//!   后端由 `REIN_SERVER_STORE` 选择（见 [`store_config`]）：默认是进程内
//!   [`rein_server_sync::InMemoryBackend`]（重启即丢），`sqlite:<path>` 则用
//!   [`rein_server_store::ServerStore`] 持久化序号、幂等记录、revision 与会话归属，
//!   重启后继续按同一套 `seq` 补发；两条通路共用 [`backend::Backend`] 的同一套行为，
//!   补发结果的每个字段都必须相等（见 [`backend`] 的模块文档）；
//! - 实时扇出已接入：命令成功后把权威事件投递给**同账号、同频道**的其它会话（发送者靠 ACK，
//!   不重复投递）；每个会话有独立有界队列，积压时合并 delta、丢普通事件后改发
//!   `resync_required`、`Critical` 事件放不下则断开连接（规范 4.5）；
//! - 订阅补发已接入：`subscribe` / `resume` 携带的 cursor 落后于流高水位时按保留窗口补发，
//!   窗口外返回 `resync_required`（有快照则直接发快照）；cursor **超过**服务端高水位
//!   （换实例、内存重启、回滚）一律回 `resync_required`，绝不回 `subscription_ready`，
//!   否则客户端会误判已追平、之后每条事件都被判 Gap 而永久卡死；
//! - 会话登记与 Run 端点已接入：`POST /v1/conversations` 把会话判给当前账号
//!   （`CommandService` 随后才接受该 `conv:` 流的写入），`POST /v1/runs` 用
//!   [`rein_server_core::RunPublisher`] 发布 `run.*` 事件。会话侧栏读
//!   `GET /v1/conversations`：服务端在“建会话”与“消息 Accepted”两个时点维护
//!   `conversation_index` 表，因此刚建的空会话也能出现在列表里。**Run 内容是 dev 回显**
//!   （prompt 原样切块发回），不是模型调用，因此 `features.ai_runs` 仍是
//!   `not_implemented`。
//!   Run 的生成已经**异步化**：202 返回前只保证 `run.started` 已落库（`run:<id>` 流
//!   已存在），其余事件由后台的 [`rein_agent_core::RunWorker`] 边生成边写入并
//!   **逐条扇出**给已订阅会话；因此“发起后客户端退出/断网，服务端照常生成”成立，
//!   在线订阅者也能实时收到 `run.delta`。顺序与不变式见 [`routes_run`] 的模块文档；
//! - 仍然**没有**逐 channel 的资源级授权（账号内设备/插件授权，规范 4.3 的下一层）。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]
pub mod agenda_port;
pub mod auth;
pub mod backend;
pub mod connector_store;
pub mod devices;
pub mod goal_store;
pub mod health;
pub mod logging;
pub mod metrics;
pub mod routes_account_delete;
pub mod routes_advice;
mod routes_agenda;
pub mod routes_agenda_write;
pub mod routes_connectors;
pub mod routes_conv;
pub mod routes_conversations_list;
pub mod routes_export;
pub mod routes_goals;

pub mod approval_desk;

pub mod memory_embedder;
pub mod memory_store;
pub mod plugin_store;
pub mod profile_store;

pub mod system_prompt;

pub mod reflect;

pub mod routes_memories;
pub mod routes_messages;
pub mod routes_plugins;
pub mod routes_profile;
pub mod routes_providers;
pub mod routes_reflect;
pub mod routes_run;
pub mod routes_search;
pub mod routes_timer;
pub mod sessions_http;
pub mod store_config;
pub mod tls_config;

// 原本塞在 lib.rs 里的服务端内核按职责拆开后（见下方模块表），
// 语言层面仍从 crate 根导出，其他模块与集成测试的路径不变。
mod imports;

mod consts;
mod fanout;
mod frame_error;
mod handshake;
mod rate_limit;
mod router;
mod session;
mod socket;
mod state;

pub use auth::{AuthError, AuthMode, AuthState, ReleaseEnv};
pub use backend::{
    AgendaProjectionView, Backend, BackendError, ProjectionView, ReplayGap, ReplayPage,
    ReplayResult, TimerProjectionView,
};
pub use store_config::{ServerStoreConfig, ServerStoreConfigError};
pub use tls_config::{TlsMode, TlsModeError, TlsViolation};

pub use consts::*;
#[allow(unused_imports)]
pub(crate) use fanout::*;
#[allow(unused_imports)]
pub(crate) use frame_error::*;
pub(crate) use handshake::*;
pub use rate_limit::*;
pub use router::*;
pub use session::*;
pub use socket::*;
pub use state::*;
#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports::*;
    use rein_domain::ids::{OpId, StreamId};
    use rein_protocol::{
        Ack, AckStatus, CapabilitiesChanged, ChannelKind, Command, EventEnvelope, EventKind, Hello,
        Ping, Resume, ResyncReason, ResyncRequired, Snapshot, StreamCursor, Subscribe, Unsubscribe,
    };

    fn now() -> Timestamp {
        Timestamp::from_millis(1_796_340_000_000)
    }

    /// `/v1/protocol` 的帧清单必须与真实序列化标签一致，防止新增变体后忘记登记。
    #[test]
    fn protocol_frame_lists_match_serialized_tags() {
        let account = AccountId::new();
        let stream = StreamId::timer();
        let server_frames = [
            ServerFrame::Welcome(Welcome {
                v: 1,
                session_id: "sess_1".to_owned(),
                account_id: account,
                device_id: DeviceId::new(),
                server_ts: now(),
                capability_version: 1,
                protocol_version: 1,
                heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
            }),
            ServerFrame::Ack(Ack {
                v: 1,
                op_id: OpId::new(),
                status: AckStatus::Accepted,
                server_ts: now(),
                stream_id: Some(stream.clone()),
                seq: Some(1),
                revision: None,
                event: None,
                error: None,
            }),
            ServerFrame::Event(EventEnvelope::new(
                account,
                stream.clone(),
                1,
                EventKind::parse("timer.changed").unwrap(),
                now(),
                json!({}),
            )),
            ServerFrame::Snapshot(Snapshot {
                v: 1,
                channel: stream.clone(),
                kind: ChannelKind::Doc,
                revision: Some(1),
                cursor: 1,
                payload: json!({}),
            }),
            ServerFrame::SubscriptionReady(SubscriptionReady {
                v: 1,
                request_id: "sub_1".to_owned(),
                channel: stream.clone(),
                state: ReadyState::Ready,
                cursor: 0,
            }),
            ServerFrame::ResyncRequired(ResyncRequired {
                v: 1,
                channel: stream.clone(),
                reason: ResyncReason::CursorExpired,
                server_ts: now(),
            }),
            ServerFrame::CapabilitiesChanged(CapabilitiesChanged {
                v: 1,
                account_id: account,
                device_id: DeviceId::new(),
                capability_version: 1,
                entitlements: Vec::new(),
                revoked_capabilities: Vec::new(),
                server_ts: now(),
            }),
            ServerFrame::Error(ProtocolServerError::new(
                ErrorCode::ProtocolInvalidFrame,
                "x",
            )),
            ServerFrame::Pong(Pong {
                v: 1,
                client_send_ts: now(),
                server_ts: now(),
            }),
        ];
        let tags: Vec<String> = server_frames
            .iter()
            .map(|frame| {
                serde_json::to_value(frame).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(tags, SERVER_FRAMES.map(str::to_owned).to_vec());

        let client_frames = [
            ClientFrame::Hello(Hello {
                v: 1,
                device_id: DeviceId::new(),
                client_version: "0.0.0-test".to_owned(),
                protocol_version: 1,
                requested_account_id: account,
                known_capability_version: 1,
            }),
            ClientFrame::Subscribe(Subscribe {
                v: 1,
                request_id: "sub_1".to_owned(),
                subscriptions: Vec::new(),
            }),
            ClientFrame::Unsubscribe(Unsubscribe {
                v: 1,
                request_id: "unsub_1".to_owned(),
                channels: Vec::new(),
            }),
            ClientFrame::Command(Command {
                v: 1,
                op_id: OpId::new(),
                stream_id: stream.clone(),
                kind: "timer.changed".to_owned(),
                expected_revision: None,
                correlation_id: None,
                payload: json!({}),
            }),
            ClientFrame::Ping(Ping {
                v: 1,
                client_send_ts: now(),
            }),
            ClientFrame::Resume(Resume {
                v: 1,
                cursors: vec![StreamCursor {
                    stream_id: stream,
                    cursor: 3,
                }],
            }),
        ];
        let tags: Vec<String> = client_frames
            .iter()
            .map(|frame| {
                serde_json::to_value(frame).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(tags, CLIENT_FRAMES.map(str::to_owned).to_vec());
    }

    #[test]
    fn error_code_list_is_unique_and_covers_extension_codes() {
        let mut codes: Vec<&'static str> =
            ALL_ERROR_CODES.iter().map(|code| code.as_str()).collect();
        let listed = codes.len();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), listed, "错误码清单里不应有重复项");
        assert!(codes.contains(&"AUTH_EXPIRED"));
        assert!(codes.contains(&"INTERNAL_RETRYABLE"));
        assert!(codes.contains(&"PROTOCOL_INVALID_FRAME"));
    }

    /// 突发容量用满之后必须拒绝，并按 `retry_after_ms` 恢复。
    ///
    /// 时钟由调用方注入，因此这条用例不 sleep：它同时钉住“等待时间是真的够长”这一点
    /// （用返回的毫秒数推进时间后必须放行），否则客户端会陷入“立即重试 → 再被拒”的忙等。
    #[test]
    fn write_limiter_throttles_burst_then_recovers() {
        let account = AccountId::new();
        let limiter = WriteRateLimiter::new(WriteRateLimit::new(2, 4));
        for _ in 0..4 {
            assert!(
                limiter.try_acquire(account, now()).is_ok(),
                "突发容量内的请求必须放行"
            );
        }
        let retry_after_ms = limiter
            .try_acquire(account, now())
            .expect_err("第 5 条必须被限流");
        assert!(
            (1..=1_000).contains(&retry_after_ms),
            "2 条/秒下等一个令牌约 500ms，实际 {retry_after_ms}"
        );
        let later = Timestamp::from_millis(
            now().as_millis() + i64::try_from(retry_after_ms).expect("毫秒数在 i64 范围内"),
        );
        assert!(
            limiter.try_acquire(account, later).is_ok(),
            "按 retry_after_ms 等待之后必须放行"
        );
    }

    /// 时钟回拨不得凭空生成令牌，也不得把等待时间算成负数。
    #[test]
    fn write_limiter_ignores_backwards_clock() {
        let account = AccountId::new();
        let limiter = WriteRateLimiter::new(WriteRateLimit::new(1, 1));
        assert!(limiter.try_acquire(account, now()).is_ok());
        let retry_after_ms = limiter.try_acquire(account, now()).expect_err("令牌已耗尽");
        assert!(retry_after_ms > 0);

        // 时钟倒退一整秒（NTP 回拨、测试注入错误值）：既不能补充令牌，也不得放行。
        let past = Timestamp::from_millis(now().as_millis() - 1_000);
        assert!(
            limiter.try_acquire(account, past).is_err(),
            "回拨不能凭空补出令牌"
        );
        // 回拨之后回到原时刻仍然要被拒（`last_ms` 只增不减）：否则每次回拨都能再借一桶。
        assert!(limiter.try_acquire(account, now()).is_err());
    }

    /// 限流按账号隔离：一个账号耗尽令牌不影响另一个账号。
    #[test]
    fn write_limiter_is_per_account() {
        let noisy = AccountId::new();
        let quiet = AccountId::new();
        let limiter = WriteRateLimiter::new(WriteRateLimit::new(1, 1));
        assert!(limiter.try_acquire(noisy, now()).is_ok());
        assert!(limiter.try_acquire(noisy, now()).is_err());
        assert!(
            limiter.try_acquire(quiet, now()).is_ok(),
            "限流的键必须是账号：别的账号不该被连坐"
        );
    }
}
