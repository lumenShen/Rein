//! 认证的子模块：state

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::mode::*;
#[allow(unused_imports)]
use super::release::*;
#[allow(unused_imports)]
use super::ticket::*;
#[allow(unused_imports)]
use super::*;

/// 进程级认证状态：模式 +（ticket 模式下）票据校验器与设备表。
///
/// `devices` 用 [`std::sync::Mutex`]：设备表只在握手与设备管理端点读写，临界区是几十
/// 微秒的纯内存查找（唯一的 IO 是“注册/撤销后写一次快照”），不需要异步锁；用异步锁
/// 反而会把“锁竞争”变成任务调度问题。
#[derive(Debug)]
pub struct AuthState {
    /// 发布环境；`AccountAuth` / 握手 / `/v1/protocol` 据此决定“是否只接受票据”。
    ///
    /// 运行期不会改变：环境是启动时声明的事实，中途切换会让已建立的连接与
    /// `/v1/protocol` 的自述互相矛盾。
    pub env: ReleaseEnv,
    /// 当前模式；握手与 `/v1/protocol` 都据此分支。
    pub mode: AuthMode,
    /// ticket 模式的票据校验器；`insecure-dev` 下为 `None`（没有密钥也不该有）。
    pub(crate) issuer: Option<TicketIssuer>,
    /// 设备表：票据校验要求设备存在、未撤销且确实属于票据账号；
    /// 配置了 `REIN_DEVICES_FILE` 时还会在每次注册/撤销后写回快照。
    pub(crate) devices: Mutex<DeviceTable>,
    /// 开发期自动注册开关：只影响“设备不存在”这一种失败。
    pub(crate) autoregister: bool,
    /// 启动时设备快照加载失败（仅 `dev` 可能出现：production 会拒绝启动）。
    ///
    /// 保留这个标记是为了让启动摘要能写 `devices_load_failed=true`：
    /// “正在用一份空设备表服务”必须肉眼可见，而不是只留在一条容易被刷掉的 warn 里。
    pub(crate) devices_load_failed: bool,
}

impl AuthState {
    /// 仅本机开发模式：不做认证。
    #[must_use]
    pub fn insecure_dev() -> Self {
        Self {
            env: ReleaseEnv::Dev,
            mode: AuthMode::InsecureDev,
            issuer: None,
            devices: Mutex::new(DeviceTable::new(None)),
            autoregister: false,
            devices_load_failed: false,
        }
    }

    /// 用已有的票据签发器构造 ticket 模式状态（测试与装配入口）。
    ///
    /// 生产路径应当走 [`AuthState::from_env`]，把密钥来源固定成环境变量，
    /// 避免代码里出现硬编码密钥。
    #[must_use]
    pub fn ticket(issuer: TicketIssuer, autoregister: bool) -> Self {
        Self {
            env: ReleaseEnv::Dev,
            mode: AuthMode::Ticket,
            issuer: Some(issuer),
            devices: Mutex::new(DeviceTable::new(None)),
            autoregister,
            devices_load_failed: false,
        }
    }

    /// 把状态标记成某个发布环境（装配与测试用）。
    ///
    /// 只是打标签：它不会改变认证模式，也不会事后补上密钥。生产路径必须走
    /// [`AuthState::from_env`]，那里会先跑 [`production_violations`] 再构造状态。
    #[must_use]
    pub fn with_env(mut self, env: ReleaseEnv) -> Self {
        self.env = env;
        self
    }

    /// 生产环境下认证模式却不是 `ticket`：这是**不可能**的启动状态（启动门槛已拒绝），
    /// 只剩“运行期被绕过”这一种来源。
    ///
    /// 单独抽成方法，是为了让 HTTP 端点与握手 extractor 用同一条判定 fail closed，
    /// 而不是各自记一遍“production 下要检查什么”。
    #[must_use]
    pub const fn is_misconfigured_for_release(&self) -> bool {
        self.env.is_production() && !matches!(self.mode, AuthMode::Ticket)
    }

    /// 从环境变量装配认证状态。
    ///
    /// # Errors
    ///
    /// - `REIN_ENV` 取值未识别；
    /// - `REIN_AUTH_MODE` 取值未识别；
    /// - `REIN_ENV=production` 且违反任一发布不变式（[`AuthError::Production`]，一次列出全部）；
    /// - `ticket` 模式缺 `REIN_SERVER_SECRET`、或不是 64 位十六进制、或为全零；
    /// - `REIN_DEVICE_AUTOREGISTER` 不是 `0` / `1`；
    /// - 环境变量不是合法 UTF-8（Windows 上可能出现）；
    /// - production 下设备快照加载失败（见 [`AuthError::DevicesStore`]）。
    ///
    /// 任何一项失败都必须让进程拒绝启动：见模块文档“为什么缺密钥时必须拒绝启动”。
    pub fn from_env() -> Result<Self, AuthError> {
        let config = ReleaseConfig::from_env()?;
        let violations = production_violations(&config);
        if !violations.is_empty() {
            // 把所有违规项一起带走：部署方改一轮就能过，而不是“改一条、重启、再撞下一条”。
            return Err(AuthError::Production(violations));
        }
        Self::from_config(config)
    }

    /// 按已读到的配置构造状态。
    ///
    /// 不读环境变量，也不重复发布判定：调用方（[`AuthState::from_env`]）必须先跑
    /// [`production_violations`]。这里只负责把配置变成运行期结构，并加载设备快照。
    fn from_config(config: ReleaseConfig) -> Result<Self, AuthError> {
        let (issuer, mode) = match config.auth_mode {
            AuthMode::InsecureDev => (None, AuthMode::InsecureDev),
            AuthMode::Ticket => {
                let secret = match config.secret {
                    SecretSetting::Valid(secret) => secret,
                    SecretSetting::Missing => return Err(AuthError::MissingSecret),
                    SecretSetting::Invalid(reason) => {
                        return Err(AuthError::InvalidSecret(reason));
                    }
                };
                // 全零密钥在这里被 `TicketIssuer` 拒绝：它是“可用性”问题（签名可预测），
                // 与“格式对不对”分成两步判断，启动提示才能说清是哪一种。
                let issuer =
                    TicketIssuer::new(secret, TICKET_TTL_MS).map_err(AuthError::TicketIssuer)?;
                (Some(issuer), AuthMode::Ticket)
            }
        };
        let (devices, devices_load_failed) = Self::load_devices(&config)?;
        Ok(Self {
            env: config.env,
            mode,
            issuer,
            devices: Mutex::new(devices),
            autoregister: config.device_autoregister,
            devices_load_failed,
        })
    }

    /// 按 `REIN_DEVICES_FILE` 装配设备表。
    ///
    /// 三种结果：
    /// - 未配置：内存表（启动摘要会写 `devices=memory`）；
    /// - 配置且加载成功：把快照装进注册表；
    /// - 配置但加载失败：**production 拒绝启动**（`Err`），`dev` 带着空表继续跑并返回
    ///   `load_failed = true`（启动摘要必须标出 `devices_load_failed=true`）。
    ///
    /// # 为什么 dev 允许继续，但必须“可见”
    ///
    /// 本机开发时一个损坏的快照文件不该让服务彻底起不来（否则只有改文件才能继续调试），
    /// 但“我正在用空设备表服务”这个事实不能被静默：空表会让下一次注册/撤销把文件
    /// 覆盖掉，等于丢掉里面的设备与撤销记录。因此 warn 日志 + 启动摘要标记双写。
    ///
    /// # Errors
    ///
    /// 仅 production 下的加载失败（[`AuthError::DevicesStore`]）。
    fn load_devices(config: &ReleaseConfig) -> Result<(DeviceTable, bool), AuthError> {
        let Some(path) = config.devices_file.path().cloned() else {
            return Ok((DeviceTable::new(None), false));
        };
        let store = DeviceStore::new(path.clone());
        let snapshot = match store.load() {
            Ok(snapshot) => snapshot,
            Err(error) => {
                if config.env.is_production() {
                    // 生产下“设备表不可读”等价于“所有设备都已丢失”：带着空表启动会让
                    // 全量设备失去授权，而进程看起来一切正常。只能在启动时拒绝。
                    return Err(AuthError::DevicesStore(error));
                }
                tracing::warn!(
                    devices_file = %path.display(),
                    error = %error,
                    "设备快照加载失败：以空设备表启动（下一次注册/撤销会覆盖该文件）"
                );
                // 保留 store：配置已经声明了持久化，悄悄退化成“仅内存”会让下一次重启
                // 出现第二次意外。代价是下一次写入会覆盖那份坏文件——上面的 warn 已写明。
                return Ok((DeviceTable::new(Some(store)), true));
            }
        };
        let mut table = DeviceTable::new(Some(store));
        let report = table.install(&snapshot);
        tracing::info!(
            devices_file = %path.display(),
            loaded = snapshot.devices.len(),
            installed = report.installed,
            skipped_invalid = report.skipped_invalid,
            skipped_account_mismatch = report.skipped_account_mismatch,
            "设备快照已加载"
        );
        Ok((table, false))
    }

    /// 校验握手票据，返回服务端**已验证**的会话身份。
    ///
    /// 校验顺序完全由 [`TicketIssuer::verify`] 决定（签名 → 过期 → 设备存在 → 未撤销 →
    /// 账号一致），这里不做任何重排或“部分通过”：先验签可以避免攻击者用伪造票据探测
    /// 设备是否存在。
    ///
    /// # Errors
    ///
    /// - 票据不是十六进制 / 不是合法 `SessionTicket` JSON（[`AuthError::MalformedTicket`]）；
    /// - 签名、有效期、设备状态或账号绑定任一项不通过（[`AuthError::Ticket`]）；
    /// - 当前不是 ticket 模式（[`AuthError::TicketModeRequired`]）。
    pub fn verify_ticket(
        &self,
        ticket_json_hex: &str,
        now: Timestamp,
    ) -> Result<VerifiedSession, AuthError> {
        let Some(issuer) = self.issuer.as_ref() else {
            return Err(AuthError::TicketModeRequired);
        };
        let ticket = decode_ticket(ticket_json_hex)?;
        // 显式放入语句块：让临时 MutexGuard 在 `verify` 返回后立刻释放，
        // 否则下面的自动注册分支再去加锁就会自锁。
        let verification = {
            let devices = self.devices();
            issuer.verify(&ticket, devices.registry(), now)
        };
        match verification {
            Ok(verified) => Ok(verified),
            // 只有“签名有效 + 未过期 + 设备确实不存在”才可能返回 UnknownDevice：
            // 前两步失败时 verify 已经返回，因此这里不会为伪造或过期票据写入注册表。
            Err(IdentityError::UnknownDevice(_)) if self.autoregister => {
                self.register_minimal_device(ticket.account_id, ticket.device_id, now)?;
                let devices = self.devices();
                issuer
                    .verify(&ticket, devices.registry(), now)
                    .map_err(AuthError::Ticket)
            }
            Err(error) => Err(AuthError::Ticket(error)),
        }
    }

    /// 注册设备（测试、管理入口与自动注册共用）。
    ///
    /// 配置了 `REIN_DEVICES_FILE` 时会**立即**把整份快照写回（原子替换）：设备归属是
    /// 账号隔离的最后一层，不能等到进程退出时才落盘（进程可能被直接杀掉）。
    ///
    /// # Errors
    ///
    /// - 同一账号重复注册或同一设备已属于别的账号（[`DeviceTableError::Identity`]），
    ///   已有记录不会被改动（身份边界只能通过显式撤销重建）；
    /// - 快照写入失败（[`DeviceTableError::Persist`]）：内存里已注册，但磁盘上没有，
    ///   调用方必须把它当成失败（握手失败），否则重启后设备会静默消失。
    pub fn register_device(&self, record: DeviceRecord) -> Result<(), DeviceTableError> {
        self.devices().register(record)
    }

    /// 本账号的全部设备（含已撤销；`revoked_at` 非空即已撤销）。
    ///
    /// 只返回本账号：账号过滤发生在 [`rein_identity::DeviceRegistry::list_for_account`]，
    /// 结构上不存在“列出全部账号设备”的入口。
    #[must_use]
    pub fn list_devices(&self, account_id: AccountId) -> Vec<DeviceRecord> {
        self.devices().list(account_id)
    }

    /// 撤销本账号的一台设备（并落盘）。
    ///
    /// “设备不存在”与“设备属于别的账号”都返回 [`RevokeOutcome::NotFound`]，HTTP 层
    /// 据此统一回 404（见 [`crate::devices`] 的模块文档：403 会泄漏设备存在性）。
    ///
    /// # Errors
    ///
    /// 仅落盘失败（[`DeviceTableError::Persist`]）。调用方必须回 5xx：回 2xx 等于告诉
    /// 客户端“撤销已持久”，而重启后它会复活。
    pub fn revoke_device(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        now: Timestamp,
    ) -> Result<RevokeOutcome, DeviceTableError> {
        self.devices().revoke(account_id, device_id, now)
    }

    /// 当前整份设备快照（与落盘内容同构）。
    #[must_use]
    pub fn device_snapshot(&self) -> DeviceSnapshot {
        self.devices().snapshot()
    }

    /// 设备持久化来源：`memory`（未配置 `REIN_DEVICES_FILE`）或快照文件路径。
    ///
    /// 启动摘要必须显示它：同一份配置在“设备会持久化”与“重启即丢”之间没有其它可观测
    /// 差异，摘要里不写就只能靠读环境变量猜。
    #[must_use]
    pub fn devices_source(&self) -> String {
        self.devices().store().map_or_else(
            || crate::devices::DEVICES_MEMORY_LABEL.to_owned(),
            |store| store.path().display().to_string(),
        )
    }

    /// 启动时设备快照是否加载失败（仅 `dev` 可能为真；production 会拒绝启动）。
    #[must_use]
    pub const fn devices_load_failed(&self) -> bool {
        self.devices_load_failed
    }

    /// 让当前状态使用设备快照文件：加载并安装，之后每次注册/撤销写回。
    ///
    /// 生产路径走 [`AuthState::from_env`]（它还会跑发布判定）；这个入口供测试与
    /// 嵌入式装配使用，字段装配逻辑与 `from_env` 完全一致（`load_devices`）。
    ///
    /// # Errors
    ///
    /// 加载失败（文件损坏、版本不符、IO 错误）。**不**降级为空表：调用方要么拒绝启动，
    /// 要么显式决定用空表（`AuthState::from_env` 的 dev 分支就是这么做的）。
    pub fn with_device_store(mut self, store: DeviceStore) -> Result<Self, AuthError> {
        let snapshot = store.load().map_err(AuthError::DevicesStore)?;
        let mut table = DeviceTable::new(Some(store));
        table.install(&snapshot);
        self.devices = Mutex::new(table);
        self.devices_load_failed = false;
        Ok(self)
    }

    /// 是否允许自动注册未登记设备（仅本机开发）。
    #[must_use]
    pub const fn autoregister(&self) -> bool {
        self.autoregister
    }

    /// 注册一个最小设备记录。
    ///
    /// 平台取 `Windows`：自动注册发生在解析 `hello` 之前，此时没有平台信息可推断，
    /// 只能用一个**明确写死**的默认值（而不是留空让后续逻辑猜）。能力集合为空，
    /// 因为自动注册的设备没有任何已协商能力——能力来自设备自己的上报。
    fn register_minimal_device(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        now: Timestamp,
    ) -> Result<(), AuthError> {
        let record = DeviceRecord::new(
            device_id,
            account_id,
            Platform::Windows,
            device_id.to_string(),
            AUTOREGISTER_APP_VERSION,
            rein_identity::MIN_PROTOCOL,
            std::iter::empty::<&str>(),
            now,
        )
        .map_err(AuthError::Ticket)?;
        match self.register_device(record) {
            // 并发握手时同一设备可能被另一条连接抢先注册：结果等价，视为成功。
            Ok(()) | Err(DeviceTableError::Identity(IdentityError::AlreadyRegistered(_))) => Ok(()),
            Err(DeviceTableError::Identity(error)) => Err(AuthError::Ticket(error)),
            // 落盘失败不能当成“设备已就绪”：下一次重启它就消失了。
            Err(error @ DeviceTableError::Persist(_)) => Err(AuthError::DeviceTable(error)),
        }
    }

    fn devices(&self) -> MutexGuard<'_, DeviceTable> {
        // 锁中毒说明上一次持有者 panic 过；注册表内部结构仍然完整（纯内存 BTreeMap），
        // 继续使用比让所有后续握手失败更合理。
        self.devices.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
