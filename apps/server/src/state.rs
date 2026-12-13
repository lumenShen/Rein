//! `rein-server` 服务端子模块：state

#[allow(unused_imports)]
use crate::consts::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::rate_limit::*;
#[allow(unused_imports)]
use crate::router::*;

// `SecretStore` 提供 `load`/`save`：放行表与模型配置共用同一份落盘实现。
#[allow(unused_imports)]
use crate::routes_run::with_publisher;
#[allow(unused_imports)]
use crate::socket::*;
use rein_model_openai::SecretStore;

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
    /// 已请求取消、但后台任务还没收尾的 Run。
    ///
    /// # 为什么是进程内集合，而不是往事件流里写一条"取消命令"
    ///
    /// `run:` 流是**生成产物**，不是控制面：把取消写进流里，客户端就得区分"用户取消"
    /// 与"模型中断"两种同形事件，而且 `run:` 流没有 `op_id` 幂等（见
    /// `crates/server-core/src/run.rs` 的模块文档），重复取消会追加重复事件。
    /// 控制面走内存标记，生成产物只保留**唯一一个终态**，由后台任务写入。
    ///
    /// # 代价
    ///
    /// 取消**不跨进程**：多实例部署时，取消请求必须落到持有该 Run 的那个实例。
    /// 当前是单实例，这个约束成立；一旦要横向扩展，这里要换成共享状态（如 Redis
    /// 标记或消息总线广播），而不是继续在进程内加字段。
    pub(crate) cancelled_runs: Mutex<BTreeSet<RunId>>,
    /// 可执行工具注册表。启动时注册 `utility_tools()`（不依赖存储端口）；
    /// 需要 `FocusRecordPort` 的工具等端口接好后在这里追加。
    tools: rein_agent_core::ToolRegistry,
    /// 账号级「以后都不用问」。
    standing: Mutex<rein_agent_core::StandingTable>,
    /// 待审批请求。见 `approval_desk` 的模块文档。
    approvals: crate::approval_desk::ApprovalDesk,
    /// 记忆库（AI 记住的东西）。
    ///
    /// 用 `Mutex` 而不是 `RwLock`：检索与写入都很短，且写入要落盘，串行化更省心。
    memory: Mutex<crate::memory_store::MemoryStore>,
    /// 插件注册表、四态开关、能力授权与配置存储（按账号隔离并落盘）。
    plugins: Mutex<crate::plugin_store::PluginStore>,
    /// 记事文件路径（AI 用 `notes.save` 写到这里）。
    notes_path: std::path::PathBuf,
    /// 跑步轨迹目录（跨设备拉取；与 notes 同一个配置目录）。
    run_tracks_dir: std::path::PathBuf,
    /// 跨设备活动会话 presence / 租约表（ADR 0004 §6）。
    pub(crate) active_sessions: Mutex<crate::sessions_http::ActiveSessionStore>,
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
        let notes_path = notes_path_from_env();
        let run_tracks_dir = notes_path.parent().map_or_else(
            || std::path::PathBuf::from(".rein/run_tracks"),
            |dir| dir.join("run_tracks"),
        );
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
            cancelled_runs: Mutex::new(BTreeSet::new()),
            tools: {
                // 只注册"这台机器真的能执行"的工具：
                // `utility_tools` 不依赖端口，`agenda.list_day` 由下面的端口支撑。
                let mut tools = rein_agent_core::utility_tools();
                let _ = tools.register(Box::new(rein_agent_core::ListAgendaDayTool));
                let _ = tools.register(Box::new(rein_agent_core::AddAgendaItemTool));
                tools
            },
            standing: Mutex::new(rein_agent_core::StandingTable::new()),
            approvals: crate::approval_desk::ApprovalDesk::new(),
            memory: Mutex::new(crate::memory_store::MemoryStore::load_from_env()),
            plugins: Mutex::new(
                if server_store == "memory" && std::env::var_os("REIN_CONFIG_DIR").is_none() {
                    crate::plugin_store::PluginStore::in_memory()
                } else {
                    crate::plugin_store::PluginStore::load_from_env()
                },
            ),
            notes_path,
            run_tracks_dir,
            active_sessions: Mutex::new(crate::sessions_http::ActiveSessionStore::default()),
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

    /// 标记某个 Run 需要取消。重复调用幂等（集合语义）。
    ///
    /// 只置标记，不写事件：写终态是后台任务的职责，两条路径同时写会违反
    /// "同一 Run 只能有一个终态"。
    pub(crate) fn request_cancel(&self, run_id: RunId) {
        self.cancelled_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(run_id);
    }

    /// 消费取消标记：返回 `true` 表示后台任务这次该收尾了。
    ///
    /// **只返回一次**：消费后即清除，避免同一标记在后续循环里重复触发中断。
    pub(crate) fn take_cancel(&self, run_id: RunId) -> bool {
        self.cancelled_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&run_id)
    }

    /// 丢弃残留标记（Run 已自行结束时调用），避免集合随进程运行无限增长。
    pub(crate) fn forget_cancel(&self, run_id: RunId) {
        self.cancelled_runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&run_id);
    }

    /// 把一轮生成的结果写成一条 assistant 消息（`message.created` + `message.committed`）。
    ///
    /// 返回两条事件的 `seq`，调用方负责读回权威事件并扇出——与 `run:*` 同一条纪律：
    /// 扇出的必须是**已落库的那份**，不是就地重新构造的。
    ///
    /// # Errors
    ///
    /// 定序 / 落库 / 入队失败时返回字符串错误。第一条已写入时不回滚：
    /// 留下一条只有正文的消息，好过整段回复消失。
    // 与发布器同名同参：两条事件用的就是这同一组字段，拆结构体只会多一层解包。
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn commit_message(
        &self,
        account: AccountId,
        conversation: ConversationId,
        message_id: MessageId,
        role: &str,
        text: &str,
        parts: &Value,
        run_id: Option<RunId>,
    ) -> Result<(u64, u64), String> {
        let now = Timestamp::system_now();
        let published = with_publisher(self, |publisher| {
            publisher.commit_message(
                account,
                conversation,
                message_id,
                role,
                text,
                parts,
                run_id,
                now,
            )
        });
        let seqs = published.map_err(|error: CoreServerError| error.to_string())?;
        // 一条 assistant 消息 = 两条事件（created + committed）。
        self.metrics().record_event_appended();
        self.metrics().record_event_appended();
        Ok(seqs)
    }

    /// 工具注册表（只读视图）。
    pub(crate) fn tools(&self) -> &rein_agent_core::ToolRegistry {
        &self.tools
    }

    /// 审批台。
    pub(crate) fn approvals(&self) -> &crate::approval_desk::ApprovalDesk {
        &self.approvals
    }

    /// 按文本检索记忆，返回给模型注入的片段。
    ///
    /// 检索失败返回空：宁可这次没有记忆，也不要因为一条坏记忆让整轮对话失败。
    pub(crate) fn memory_retrieve(
        &self,
        account: AccountId,
        text: &str,
        limit: usize,
    ) -> Vec<rein_agent_core::MemorySnippet> {
        self.memory
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .retrieve(account, text, limit)
    }

    /// 记一条（供 reflect / 工具 / 接口调用）。
    pub(crate) fn memory_remember(
        &self,
        account: AccountId,
        content: &str,
        source: rein_agent_core::MemorySource,
    ) -> Result<String, String> {
        let now = Timestamp::system_now();
        self.memory
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remember(account, content, source, now)
    }

    /// 列出某账号的记忆。
    pub(crate) fn memory_list(&self, account: AccountId) -> Vec<crate::memory_store::MemoryView> {
        self.memory
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .list(account)
    }

    /// 记忆文件位置与损坏行数（界面透明度用）。
    pub(crate) fn memory_meta(&self) -> (String, usize) {
        let memory = self.memory.lock().unwrap_or_else(PoisonError::into_inner);
        (memory.location(), memory.corrupt_lines())
    }

    /// 忘记一条记忆。
    pub(crate) fn memory_forget(
        &self,
        account: AccountId,
        memory_id: &str,
    ) -> Result<bool, String> {
        self.memory
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .forget(account, memory_id)
    }

    /// 列出指定账号的插件视图（内置 + 自定义安装）。
    pub(crate) fn plugins_list(
        &self,
        account: AccountId,
        platform: rein_domain::plugin::Platform,
    ) -> crate::plugin_store::PluginListResponse {
        self.plugins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .list(account, platform)
    }

    /// 更新指定账号下某个插件的开关、能力授权或配置项。
    pub(crate) fn plugins_patch(
        &self,
        account: AccountId,
        plugin_id: &str,
        req: crate::plugin_store::PatchPluginRequest,
        platform: rein_domain::plugin::Platform,
    ) -> Result<crate::plugin_store::PluginView, crate::plugin_store::PluginStoreError> {
        self.plugins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .patch(account, plugin_id, req, platform)
    }

    /// 为指定账号安装一个自定义插件清单。
    pub(crate) fn plugins_install(
        &self,
        account: AccountId,
        req: crate::plugin_store::InstallPluginRequest,
        platform: rein_domain::plugin::Platform,
    ) -> Result<crate::plugin_store::PluginView, crate::plugin_store::PluginStoreError> {
        self.plugins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .install(account, req, platform)
    }

    /// 卸载指定账号下的自定义插件。
    pub(crate) fn plugins_uninstall(
        &self,
        account: AccountId,
        plugin_id: &str,
    ) -> Result<(), crate::plugin_store::PluginStoreError> {
        self.plugins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .uninstall(account, plugin_id)
    }

    /// 使用 `rein-plugin-host` 实时探测某个插件调用指定 Host API 的鉴权结果。
    pub(crate) fn plugins_test_host_api(
        &self,
        account: AccountId,
        plugin_id: &str,
        api_name: &str,
        platform: rein_domain::plugin::Platform,
    ) -> Result<crate::plugin_store::HostApiTestResponse, crate::plugin_store::PluginStoreError>
    {
        self.plugins
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .test_host_api(account, plugin_id, api_name, platform)
    }

    /// 记事文件路径（给工具端口用）。
    pub(crate) fn notes_path(&self) -> &std::path::Path {
        &self.notes_path
    }

    /// 跑步轨迹目录。
    pub(crate) fn run_tracks_dir(&self) -> &std::path::Path {
        &self.run_tracks_dir
    }

    /// 允许某个工具以后不再询问（"以后都不用问"）。
    ///
    /// **同时落盘**：用户点这一下的意思是"以后都不问了"，重启后又开始问，
    /// 等于没记住他的决定。写盘失败只记日志——内存里已经生效，不问是当前进程的事实。
    pub(crate) fn allow_standing(&self, account: AccountId, tool: &str) {
        let now = Timestamp::system_now();
        self.standing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .allow(rein_agent_core::StandingApproval {
                account_id: account,
                tool_name: tool.to_owned(),
                created_at: now,
                origin_device_id: None,
                revoked_at: None,
            });

        let store = rein_model_openai::JsonFileStore::from_env();
        let mut config = match store.load() {
            Ok(config) => config.unwrap_or_default(),
            Err(error) => {
                tracing::warn!(error = %error, "读配置失败，放行只在本进程内生效");
                return;
            }
        };
        config.allow_standing(&account.to_string(), tool, now.as_millis());
        if let Err(error) = store.save(&config) {
            tracing::warn!(error = %error, "放行落盘失败，重启后会重新询问");
        }
    }

    /// 从磁盘装载账号级放行（进程启动时调一次）。
    ///
    /// 只读不写：文件不存在或读不出来时保持"什么都没放行"的保守状态——
    /// 忘记放行只会多问一次，而错误地放行会替用户点头。
    pub fn load_standing_from_disk(&self) {
        let store = rein_model_openai::JsonFileStore::from_env();
        let config = match store.load() {
            Ok(Some(config)) => config,
            Ok(None) => return,
            Err(error) => {
                tracing::warn!(error = %error, "读不到放行配置，按未放行处理");
                return;
            }
        };
        let mut table = self.standing.lock().unwrap_or_else(PoisonError::into_inner);
        for entry in &config.standing {
            if entry.revoked_at_ms.is_some() {
                continue;
            }
            // 账号 ID 解不开就跳过并记日志：宁可多问，也不要挂到一个猜出来的账号上。
            let Ok(account) = AccountId::parse(&entry.account_id) else {
                tracing::warn!(account = %entry.account_id, "放行记录里的账号 ID 非法，已跳过");
                continue;
            };
            table.allow(rein_agent_core::StandingApproval {
                account_id: account,
                tool_name: entry.tool_name.clone(),
                created_at: Timestamp::from_millis(entry.created_at_ms),
                origin_device_id: None,
                revoked_at: None,
            });
        }
        tracing::info!(count = table.len(), "已装载账号级放行");
    }

    /// 放行表的快照。工具调用是同步路径，不能长期持锁。
    pub(crate) fn standing_snapshot(&self) -> rein_agent_core::StandingTable {
        self.standing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// 列出某账号当前有效的「以后都不用问」放行记录。
    pub(crate) fn list_standing(
        &self,
        account: AccountId,
    ) -> Vec<rein_agent_core::StandingApproval> {
        self.standing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .active_for(account)
            .into_iter()
            .cloned()
            .collect()
    }

    /// 撤销某账号对指定工具的「以后都不用问」放行（同时落盘）。
    ///
    /// 幂等：未放行或已撤销返回 `false`，不报错。
    pub(crate) fn revoke_standing(&self, account: AccountId, tool: &str) -> bool {
        let now = Timestamp::system_now();
        let revoked = self
            .standing
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .revoke(account, tool, now);

        let store = rein_model_openai::JsonFileStore::from_env();
        if let Ok(Some(mut config)) = store.load() {
            if config.revoke_standing(&account.to_string(), tool, now.as_millis()) {
                if let Err(error) = store.save(&config) {
                    tracing::warn!(error = %error, "放行撤销落盘失败，重启后可能恢复");
                }
            }
        }
        revoked
    }

    /// 发布"一步开始"。
    pub(crate) fn publish_step_started(
        &self,
        account: AccountId,
        run_id: RunId,
        title: &str,
        tool: &str,
    ) -> Result<u64, String> {
        let now = Timestamp::system_now();
        let seq = with_publisher(self, |publisher| {
            publisher.step_started(account, run_id, title, tool, now)
        })
        .map_err(|error: CoreServerError| error.to_string())?;
        self.metrics().record_event_appended();
        Ok(seq)
    }

    /// 发布"一步结束"。
    pub(crate) fn publish_step_completed(
        &self,
        account: AccountId,
        run_id: RunId,
        tool: &str,
        ok: bool,
        summary: &str,
    ) -> Result<u64, String> {
        let now = Timestamp::system_now();
        let seq = with_publisher(self, |publisher| {
            publisher.step_completed(account, run_id, tool, ok, summary, now)
        })
        .map_err(|error: CoreServerError| error.to_string())?;
        self.metrics().record_event_appended();
        Ok(seq)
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

/// 记事文件位置：与 `providers.json` 同一个目录（用户在配置面板里已经能看到那个路径）。
fn notes_path_from_env() -> std::path::PathBuf {
    let dir = std::env::var("REIN_CONFIG_DIR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| ".rein".to_owned());
    std::path::Path::new(&dir).join("notes.jsonl")
}
