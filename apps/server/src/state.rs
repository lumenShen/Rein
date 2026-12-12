//! `rein-server` 服务端子模块：state

#[allow(unused_imports)]
use crate::consts::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::rate_limit::*;
#[allow(unused_imports)]
use crate::router::*;
#[allow(unused_imports)]
use crate::socket::*;

/// 进程级共享状态。
///
/// `command` 用 [`std::sync::Mutex`] 粗粒度串行化：提交本身是同步的，而 SQLite 后端
/// 的连接也由它自己的互斥量串行化（端口 trait 是同步形状）。用一把外层锁换取
/// “同 stream 定序不被打乱”即可；将来换 connection pool 时，锁的粒度再随事务边界调整。
/// 注意它与 [`Backend`] 的**内层**锁不是一回事：外层锁保护“服务实例”，内层锁保护连接。
///
/// `hub` 同时持有订阅表与每会话有界队列：扇出与背压必须看到同一份订阅关系，
/// 分成两把锁会出现“订阅了但没进队列”的窗口。
#[derive(Debug)]
pub struct AppState {
    /// 写路径：幂等、revision、定序与权威事件构造。
    ///
    /// 后端是 [`Backend`]（内存或 SQLite），由 `REIN_SERVER_STORE` 在启动时选定；
    /// 选哪一个是启动配置，运行期不切换（切换会让 `/v1/protocol` 的自述与真实状态矛盾）。
    pub command: Mutex<CommandService<Backend>>,
    /// 订阅关系 + 每会话有界队列（扇出与背压）。
    pub hub: Mutex<Hub>,
    /// 会话 → 唤醒通道。扇出后只发“有新数据”的信号，真正的数据留在有界队列里，
    /// 这样慢客户端的积压由队列容量兜底，而不是把内存堆在通道里。
    pub(crate) wakers: Mutex<BTreeMap<String, tokio::sync::mpsc::UnboundedSender<()>>>,
    /// 进程启动时间，用于 `/healthz` 的 `uptime_ms`。
    pub(crate) started_at: Timestamp,
    /// 握手认证：模式、票据校验器与设备注册表（见 [`auth`]）。
    pub auth: AuthState,
    /// 进程内会话序号，生成 `sess_<n>`。跨进程不保证唯一，仅用于日志关联。
    pub(crate) next_session: AtomicU64,
    /// 写路径后端类别（`memory` / `sqlite`），`/v1/protocol` 与启动摘要如实自述。
    ///
    /// 单独存一份而不是每次从 `command` 里读：`/v1/protocol` 会被高频调用，
    /// 为了读一个永不改变的字符串去抢写路径的锁没有意义，也会把协议自述和写命令耦合在一起。
    pub(crate) server_store: &'static str,
    /// TLS 终止方声明（`REIN_TLS_MODE`），`/v1/protocol` 的 `tls_mode` 字段。
    ///
    /// 与 `server_store` 一样是**启动配置**：运行期不切换。它描述的是“部署方声明的传输
    /// 形态”，不是“TLS 已经生效”（本进程不实现 TLS，见 [`tls_config`]）。
    pub(crate) tls_mode: TlsMode,
    /// 进程级指标（`GET /metrics` 的唯一数据来源）。
    pub(crate) metrics: Metrics,
    /// 按账号的写入限流（令牌桶）。
    pub(crate) write_limiter: WriteRateLimiter,
}

impl AppState {
    /// 构造进程级共享状态，认证模式为 `insecure-dev`（仅本机开发），后端为内存，
    /// 限流取默认值。
    ///
    /// 生产装配不要用它：那条路径必须先按 `REIN_SERVER_STORE` 打开后端
    /// （见 [`store_config`]），再调用 [`AppState::with_backend`]。
    #[must_use]
    pub fn new() -> Self {
        Self::with_auth(AuthState::insecure_dev())
    }

    /// 用指定的认证状态构造共享状态（生产装配与测试用），限流取默认值。
    ///
    /// 认证状态必须在构造时就确定：运行期切换模式会让“已建立的连接”与
    /// `/v1/protocol` 的自述互相矛盾。
    #[must_use]
    pub fn with_auth(auth: AuthState) -> Self {
        Self::with_auth_and_write_limit(auth, WriteRateLimit::standard())
    }

    /// 用指定的认证状态与写入限流构造共享状态（后端为进程内内存）。
    ///
    /// 测试与开发用这个入口；生产走 [`AppState::with_backend`]。
    ///
    /// 限流参数在构造时固定，而不是每次请求重读环境变量：配置只应该在启动期解析一次，
    /// 否则“运行中改了变量”会让同一进程里的不同连接面对不同限流，排障时无从复现。
    #[must_use]
    pub fn with_auth_and_write_limit(auth: AuthState, write_limit: WriteRateLimit) -> Self {
        Self::with_backend(auth, write_limit, Backend::memory())
    }

    /// 用指定的认证状态、写入限流与后端构造共享状态。
    ///
    /// 这是生产装配（`main`）与 SQLite 用例的唯一入口：后端必须是**已经打开并迁移过的**
    /// 实例，构造 [crate::AppState] 时不再触碰文件系统——启动期的 I/O 失败要能在绑定端口
    /// 之前以非零退出码暴露，而不是让服务“启动成功、第一次写入才失败”。
    ///
    /// TLS 终止方默认为 [`TlsMode::Disabled`]（仅 `dev` 可能走到）：`main` 解析
    /// `REIN_TLS_MODE` 之后用 [`AppState::with_tls_mode`] 覆盖，`production` 下它必定是
    /// [`TlsMode::TerminatedByProxy`]（否则启动门槛已经拒绝）。
    #[must_use]
    pub fn with_backend(auth: AuthState, write_limit: WriteRateLimit, backend: Backend) -> Self {
        let server_store = backend.kind();
        Self {
            command: Mutex::new(CommandService::new(backend)),
            // 容量在编译期常量上已是非零，构造失败只可能是常量被改成 0（配置错误）。
            hub: Mutex::new(
                Hub::with_mailbox_capacity(SESSION_QUEUE_CAPACITY).unwrap_or_else(|_| Hub::new()),
            ),
            wakers: Mutex::new(BTreeMap::new()),
            started_at: Timestamp::system_now(),
            auth,
            next_session: AtomicU64::new(1),
            server_store,
            // 默认 `disabled`：只有 `main` 会把 `REIN_TLS_MODE` 的解析结果挂上来。
            // `production` 下 `disabled` 在启动门槛就被拒绝，因此这个默认值只会在 dev 下生效。
            tls_mode: TlsMode::Disabled,
            metrics: Metrics::new(Instant::now()),
            write_limiter: WriteRateLimiter::new(write_limit),
        }
    }

    /// 设置 TLS 终止方声明（启动装配用）。
    ///
    /// 只由 `main` 在解析完 `REIN_TLS_MODE` 之后调用一次：运行期切换会让已建立的连接与
    /// `/v1/protocol` 的自述互相矛盾（与 [`AppState::with_auth`] 的账号来源同理）。
    #[must_use]
    pub const fn with_tls_mode(mut self, tls_mode: TlsMode) -> Self {
        self.tls_mode = tls_mode;
        self
    }

    /// TLS 终止方声明，`/v1/protocol` 的 `tls_mode` 字段。
    ///
    /// 它是**声明**而不是探测结果：本进程无法验证前置代理是否真的终止了 TLS
    /// （见 [`tls_config`] 的模块文档）。
    #[must_use]
    pub const fn tls_mode(&self) -> TlsMode {
        self.tls_mode
    }

    /// 进程级指标。
    #[must_use]
    pub const fn metrics(&self) -> &Metrics {
        &self.metrics
    }

    /// 写路径后端类别（`memory` / `sqlite`），`/v1/protocol` 的 `server_store` 字段。
    ///
    /// 它描述的是**这份进程真的在用哪个后端**，不是“配置里写了什么”：两者在装配阶段
    /// 就应当一致（不一致说明启动路径写错了），因此这里读的是构造时从后端本身取到的值。
    #[must_use]
    pub const fn server_store(&self) -> &'static str {
        self.server_store
    }

    /// `/v1/protocol` 的 `features.persistence` 取值。
    ///
    /// 内存后端是 `in-memory`（重启即丢），SQLite 是 `sqlite`。诚实自述是为了让客户端
    /// 与运维不必去读启动日志就能判断“这台实例重启后历史还在不在”。
    #[must_use]
    pub fn persistence_feature(&self) -> &'static str {
        if self.server_store == "sqlite" {
            "sqlite"
        } else {
            "in-memory"
        }
    }

    /// 按账号的写入限流器。
    ///
    /// # 为什么限流必须在 `CommandService::submit` 之前
    ///
    /// `submit` 的第一步就是分配 `seq`：一旦它被调用，事件就已经进入日志与 outbox。
    /// 之后任何拒绝都只是“对客户端说不行”，而这条命令已经占掉一个序号——同流的下一条
    /// 事件会从 `seq + 2` 开始，客户端的 cursor 停在 `seq`，于是**每条后续事件都被判
    /// 成序号空洞**，该账号该流在所有设备上永久卡死。因此限流判定必须在拿到
    /// `CommandService` 的锁之前完成（见 [`handle_client_frame`] 的 `Command` 分支）。
    #[must_use]
    pub const fn write_limiter(&self) -> &WriteRateLimiter {
        &self.write_limiter
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

/// 构造进程级共享状态（默认 `insecure-dev`，内存后端）。
#[must_use]
pub fn shared_state() -> Arc<AppState> {
    Arc::new(AppState::new())
}
