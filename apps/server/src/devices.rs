//! 设备注册表的**文件持久化**与 `/v1/devices` 管理端点。
//!
//! # 为什么设备必须能落盘（而不是“进程内够用”）
//!
//! 设备注册表是账号隔离的最后一层：票据只声明“这台设备要在这个账号下用”，
//! 服务端认可的归属在设备记录里（见 `rein_identity` 的模块文档）。如果注册表只存在
//! 内存里，**每次重启都会丢掉全部设备**——结果是票据全部验签失败、每台设备都必须
//! 重新配对。这种“重启即丢身份”的形态看起来服务是健康的（`/healthz` 正常、日志正常），
//! 因此它必须是一条**启动门槛**而不是文档约定：`REIN_ENV=production` 下没配
//! `REIN_DEVICES_FILE` 直接拒绝启动（见 [`crate::auth::production_violations`]）。
//!
//! # 为什么加载失败不能静默当空表
//!
//! 空表不是“没有设备”，而是一份**权威声明**：`AuthState` 随后会用它校验票据，并在
//! 下一次注册/撤销时把整表回写。于是“文件损坏被当成空表”会连锁成两件事：
//!
//! 1. 所有已配对设备立刻失去授权（用户看到的是“凭什么让我重新配对”）；
//! 2. 第一次写入把损坏文件**覆盖**掉——原本还能人工修复的撤销记录彻底消失。
//!
//! 所以 [`DeviceStore::load`] 只在“文件不存在”这一种情况下返回空快照（首次启动），
//! 解析失败、版本不符一律 `Err`。`dev` 环境允许带着空表继续跑（否则本机开发会被一个
//! 坏文件彻底堵死），但必须在启动摘要里留下 `devices_load_failed=true`，
//! 让“我正在用一份空设备表服务”这件事无法被忽略。
//!
//! # 为什么撤销别人的设备返回 404 而不是 403
//!
//! 403 的语义是“资源存在，但你没权限”——它本身就是一次**存在性确认**。拿着一个
//! `dev_<uuid>` 的调用方只要收到 403 与 404 的差别，就能枚举出“这台设备在全系统里
//! 是否存在”，进而把“某个账号有几台设备、谁在线”变成可探测的事实。本仓库在
//! `DeviceRegistry` 里已经为同一件事选择过 `AccountMismatch` 与 `UnknownDevice` 的
//! 区分只留在服务端（见 `crates/identity/src/registry.rs` 的模块文档），HTTP 层把两者
//! 统一压成 `404 DEVICE_REVOKED` 是同一条取舍的延续。
//!
//! 顺带说，`DEVICE_REVOKED` 对客户端也是**正确**的最终动作：它意味着“这台设备（或这个
//! 设备 ID）在这个账号下不可再用，请重新配对”，而不是“换个 token 再试一次”。

use std::collections::BTreeSet;
use std::fmt;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_identity::{
    DeviceRecord, DeviceRegistry, DeviceSnapshot, IdentityError, InstallReport, SNAPSHOT_VERSION,
};
use serde_json::{Value, json};

use crate::AppState;
use crate::routes_conv::AccountAuth;

/// 环境变量：设备快照文件路径。未设置 = 只存在进程内（与加入持久化之前的行为一致）。
pub const ENV_DEVICES_FILE: &str = "REIN_DEVICES_FILE";

/// 启动摘要里“没有配置文件、设备仅存在内存”的标注值。
pub const DEVICES_MEMORY_LABEL: &str = "memory";

/// 启动摘要字段名：设备快照加载失败（`dev` 下空表继续跑，但必须肉眼可见）。
pub const DEVICES_LOAD_FAILED_FIELD: &str = "devices_load_failed";

/// `REIN_DEVICES_FILE` 的启动期取值。
///
/// 与 [`crate::auth::SecretSetting`] 同样的思路：区分“没设置”与“设置了但不可用”，
/// 因为两者给部署方的动作不同（配一个变量 vs 修一个路径）。显式空串按“未设置”处理：
/// 空路径不是“根目录”，把它当成路径只会得到一条难懂的 IO 错误。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum DevicesFileSetting {
    /// 变量未设置或为空：不持久化，进程退出即丢。
    #[default]
    Missing,
    /// 已配置的快照文件路径。
    File(PathBuf),
}

impl DevicesFileSetting {
    /// 从原始取值构造。纯函数：不读环境变量，因此“空串算什么”可以被单测钉住
    /// （Rust 2024 里 `std::env::set_var` 是 `unsafe`，测试无法安全地改环境变量）。
    #[must_use]
    pub fn from_raw(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            None | Some("") => Self::Missing,
            Some(path) => Self::File(PathBuf::from(path)),
        }
    }

    /// 配置的路径（未配置时为 `None`）。
    #[must_use]
    pub const fn path(&self) -> Option<&PathBuf> {
        match self {
            Self::Missing => None,
            Self::File(path) => Some(path),
        }
    }

    /// 是否配置了持久化文件。
    #[must_use]
    pub const fn is_configured(&self) -> bool {
        matches!(self, Self::File(_))
    }
}

/// 设备快照文件（只负责“路径”，状态在文件里）。
///
/// 刻意不做内存缓存：快照的**权威副本就是文件**，缓存会让“进程内已撤销、磁盘上未撤销”
/// 这种半状态变成可能。读写都走一次性操作，注册表本身在 [`DeviceTable`] 里。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceStore {
    path: PathBuf,
}

impl DeviceStore {
    /// 以给定路径构造（不做 IO，也不创建文件）。
    #[must_use]
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// 快照文件路径。
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 加载设备快照。
    ///
    /// # Errors
    ///
    /// - 文件存在但读不出来（权限、路径其实是目录、非法 UTF-8）；
    /// - 内容不是合法快照 JSON，或 `version` 不是 [`SNAPSHOT_VERSION`]。
    ///
    /// 只有“文件不存在”返回空快照：那是首次启动的唯一合法形态，其它任何情况都必须
    /// 报错（理由见模块文档“为什么加载失败不能静默当空表”）。
    pub fn load(&self) -> Result<DeviceSnapshot, DeviceStoreError> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(DeviceSnapshot {
                    version: SNAPSHOT_VERSION,
                    devices: Vec::new(),
                });
            }
            Err(error) => return Err(DeviceStoreError::read(&self.path, error)),
        };
        DeviceSnapshot::from_json_str(&text)
            .map_err(|error| DeviceStoreError::parse(&self.path, error))
    }

    /// 原子替换整份快照：写 `<path>.tmp` → fsync → rename。
    ///
    /// # 为什么要 tmp + rename，而不是直接改写目标文件
    ///
    /// 直接 `File::create(path)` 会立刻把原内容截断到 0 字节。写一半断电/磁盘满/进程被
    /// 杀，文件就停在“既不是旧快照也不是新快照”的状态——而它正是下一次启动唯一信任的
    /// 设备表。先写 tmp 再 rename，使目标文件在任何时刻都是**某一份完整快照**。
    ///
    /// `sync_all` 必须在 rename 之前：rename 只保证目录项指向新 inode，不保证内容落盘；
    /// 少了 fsync，断电后可能 rename 生效而数据块丢失，得到一个空文件。
    ///
    /// 父目录不存在时会创建（首次部署常见形态：`REIN_DEVICES_FILE` 指向还没建出来的
    /// 数据目录）；创建失败仍按 IO 错误上报，不静默忽略。
    ///
    /// # Errors
    ///
    /// 序列化失败、父目录创建失败、写/同步/rename 任一步失败。
    pub fn save(&self, snapshot: &DeviceSnapshot) -> Result<(), DeviceStoreError> {
        // 先序列化：格式错误必须发生在碰文件之前，否则会把上一份可用快照换成半个文件。
        let encoded = snapshot
            .to_json_string(false)
            .map_err(|error| DeviceStoreError::parse(&self.path, error))?;
        if let Some(parent) = self.path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| DeviceStoreError::write(&self.path, error))?;
            }
        }
        let tmp = self.tmp_path();
        let written = std::fs::File::create(&tmp).and_then(|mut file| {
            file.write_all(encoded.as_bytes())?;
            // 先 flush 再 sync：`File` 的写入是直接 syscall，这里 flush 只是明确表达
            // “把用户态缓冲全部交出去”，真正的落盘点交给 sync_all。
            file.flush()?;
            file.sync_all()
        });
        if let Err(error) = written {
            // tmp 必须清掉：残留文件会让“下一次启动读到半个快照”成为现实风险
            // （虽然 load 只看正式路径，但人工排查时两个文件并存极易误判）。
            let _ = std::fs::remove_file(&tmp);
            return Err(DeviceStoreError::write(&self.path, error));
        }
        std::fs::rename(&tmp, &self.path).map_err(|error| {
            let _ = std::fs::remove_file(&tmp);
            DeviceStoreError::rename(&self.path, error)
        })
    }

    /// 原子替换用的临时文件路径（`<path>.tmp`，与目标同目录，保证 rename 不跨卷）。
    fn tmp_path(&self) -> PathBuf {
        let mut raw = self.path.clone().into_os_string();
        raw.push(".tmp");
        PathBuf::from(raw)
    }
}

/// 设备快照的读写错误。
///
/// `Display` 必须**可操作**：带上路径与原因。启动失败时这条字符串就是部署方唯一的
/// 线索，写成“设备文件读取失败”会让人去翻源码找到底是哪个文件。
#[derive(Debug)]
pub struct DeviceStoreError {
    path: PathBuf,
    kind: DeviceStoreErrorKind,
}

/// 失败阶段。分开的原因：给部署方的动作不同（修权限 / 修内容 / 腾磁盘）。
#[derive(Debug)]
enum DeviceStoreErrorKind {
    /// 读取目标文件失败。
    Read(std::io::Error),
    /// 内容不是可接受的快照（JSON 结构或版本号）。
    Parse(IdentityError),
    /// 写临时文件（或建父目录）失败。
    Write(std::io::Error),
    /// 原子替换失败。
    Rename(std::io::Error),
}

impl DeviceStoreError {
    /// 被读写的快照路径。
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn read(path: &Path, error: std::io::Error) -> Self {
        Self {
            path: path.to_path_buf(),
            kind: DeviceStoreErrorKind::Read(error),
        }
    }

    fn parse(path: &Path, error: IdentityError) -> Self {
        Self {
            path: path.to_path_buf(),
            kind: DeviceStoreErrorKind::Parse(error),
        }
    }

    fn write(path: &Path, error: std::io::Error) -> Self {
        Self {
            path: path.to_path_buf(),
            kind: DeviceStoreErrorKind::Write(error),
        }
    }

    fn rename(path: &Path, error: std::io::Error) -> Self {
        Self {
            path: path.to_path_buf(),
            kind: DeviceStoreErrorKind::Rename(error),
        }
    }
}

impl fmt::Display for DeviceStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let path = self.path.display();
        match &self.kind {
            DeviceStoreErrorKind::Read(error) => write!(
                f,
                "设备快照 {path} 读取失败: {error}（请检查权限与路径；\
                 文件不存在会以空表启动，其它错误一律拒绝启动）"
            ),
            DeviceStoreErrorKind::Parse(error) => write!(
                f,
                "设备快照 {path} 内容不可用: {error}（不会当成空表：\
                 请修复或删除该文件后重启，删除会丢掉全部设备与撤销记录）"
            ),
            DeviceStoreErrorKind::Write(error) => write!(
                f,
                "设备快照 {path} 写入失败（临时文件 {path}.tmp）: {error}（请检查目录权限与磁盘空间）"
            ),
            DeviceStoreErrorKind::Rename(error) => write!(
                f,
                "设备快照 {path} 原子替换失败: {error}（临时文件已清理；原文件保持不变）"
            ),
        }
    }
}

impl std::error::Error for DeviceStoreError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match &self.kind {
            DeviceStoreErrorKind::Read(error)
            | DeviceStoreErrorKind::Write(error)
            | DeviceStoreErrorKind::Rename(error) => Some(error),
            DeviceStoreErrorKind::Parse(error) => Some(error),
        }
    }
}

/// 一次撤销请求的结果。
///
/// 三种状态必须分开：HTTP 层对 [`Self::Revoked`] 与 [`Self::AlreadyRevoked`] 回不同的
/// 响应体（`already` 字段），而 [`Self::NotFound`] 绝不能带上“是不是别人的设备”的信息。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevokeOutcome {
    /// 本次调用真的撤销了设备；时间戳是写入的撤销时刻。
    Revoked(Timestamp),
    /// 设备此前已被撤销，本次不改动首次的 `revoked_at`（审计要的是真正生效的时刻）。
    AlreadyRevoked(Timestamp),
    /// 本账号下不存在该设备（**包含**“属于别的账号”，故意不区分）。
    NotFound,
}

/// 设备表：内存注册表 + 已知账号集合 + 可选的快照文件。
///
/// # 为什么需要有“已知账号集合”
///
/// `DeviceRegistry` 只能按账号查询（这是账号隔离的结构保证，见其模块文档），
/// 但快照必须导出**整份**设备表。凭空遍历 `AccountId` 空间是不可能的，因此这里显式
/// 记录出现过的账号：注册、加载时各写入一次，导出时按账号逐个调用
/// [`DeviceSnapshot::from_registry`]。这个集合只用于“枚举”，不参与任何授权判定。
#[derive(Debug)]
pub struct DeviceTable {
    registry: DeviceRegistry,
    accounts: BTreeSet<AccountId>,
    store: Option<DeviceStore>,
}

impl DeviceTable {
    /// 以可选的文件存储构造空表。
    #[must_use]
    pub fn new(store: Option<DeviceStore>) -> Self {
        Self {
            registry: DeviceRegistry::new(),
            accounts: BTreeSet::new(),
            store,
        }
    }

    /// 配置的存储（未配置 = 只存在内存）。
    #[must_use]
    pub const fn store(&self) -> Option<&DeviceStore> {
        self.store.as_ref()
    }

    /// 只读注册表（票据验签需要它）。
    #[must_use]
    pub const fn registry(&self) -> &DeviceRegistry {
        &self.registry
    }

    /// 把快照装进空表（启动加载路径，**不回写**磁盘）。
    ///
    /// 不回写的原因：加载刚读到的内容与文件一致，立刻再写一次只会制造无意义的
    /// “每次启动都修改文件”，破坏基于 mtime 的备份与人工核对。
    pub fn install(&mut self, snapshot: &DeviceSnapshot) -> InstallReport {
        // 逐条校验由 `install_into` 负责：坏记录计入 `skipped_*`，绝不整体失败
        // （一台坏设备不该让整台服务起不来）。签名保留 `Result` 是为了将来的审计写入，
        // 目前不会返回 Err；真出现了也只记错误并按“零安装”继续，不 panic。
        let report = match snapshot.install_into(&mut self.registry) {
            Ok(report) => report,
            Err(error) => {
                tracing::error!(
                    error = %error,
                    "设备快照安装失败：以当前内存状态继续（后续写入会覆盖该文件）"
                );
                InstallReport::default()
            }
        };
        for record in &snapshot.devices {
            self.accounts.insert(record.account_id);
        }
        report
    }

    /// 注册设备并落盘。
    ///
    /// # 落盘失败时内存状态已经是“已注册”
    ///
    /// 顺序是“先改内存、再落盘”：反过来的话，落盘成功而内存失败会留下“文件里有、内存
    /// 里没有”的幽灵设备，下次启动才会出现，更难排查。当前顺序下唯一的中间态是
    /// “内存有、文件没有”，它会在下一次成功写入时自动收敛，而错误仍然会返回给调用方
    /// （握手因此失败，不会让用户以为设备已持久注册）。
    ///
    /// # Errors
    ///
    /// 重复注册 / 跨账号注册（[`DeviceTableError::Identity`]），或快照写入失败
    /// （[`DeviceTableError::Persist`]）。
    pub fn register(&mut self, record: DeviceRecord) -> Result<(), DeviceTableError> {
        let account_id = record.account_id;
        self.registry.register(record)?;
        self.accounts.insert(account_id);
        self.persist()?;
        Ok(())
    }

    /// 本账号的全部设备（含已撤销设备，撤销不删除记录）。
    #[must_use]
    pub fn list(&self, account_id: AccountId) -> Vec<DeviceRecord> {
        self.registry
            .list_for_account(account_id)
            .into_iter()
            .cloned()
            .collect()
    }

    /// 撤销本账号的一台设备并落盘。
    ///
    /// 幂等：已撤销设备返回 [`RevokeOutcome::AlreadyRevoked`] 且**不重写**
    /// `revoked_at`（审计要的是真正生效的时刻）。但幂等分支仍然写回一次快照：
    /// 上一次调用可能“内存里已撤销、磁盘没写上”（落盘失败），这一次重放正好让磁盘
    /// 状态收敛，而不是让一个 500 之后的设备永远停在“只撤销了一半”的状态。
    ///
    /// # Errors
    ///
    /// 只可能来自落盘（[`DeviceTableError::Persist`]）。设备不存在/属于别人是
    /// `Ok(RevokeOutcome::NotFound)`，由 HTTP 层统一映射成 404。
    pub fn revoke(
        &mut self,
        account_id: AccountId,
        device_id: DeviceId,
        now: Timestamp,
    ) -> Result<RevokeOutcome, DeviceTableError> {
        let existing = match self.registry.get(account_id, device_id) {
            Ok(record) => record.revoked_at,
            // 两种失败必须在这里合流：哪怕上层忘了，也不会出现“别人的设备”这条分支。
            Err(IdentityError::UnknownDevice(_) | IdentityError::AccountMismatch) => {
                return Ok(RevokeOutcome::NotFound);
            }
            Err(error) => return Err(DeviceTableError::Identity(error)),
        };
        if let Some(revoked_at) = existing {
            self.persist()?;
            return Ok(RevokeOutcome::AlreadyRevoked(revoked_at));
        }
        self.registry.revoke(account_id, device_id, now)?;
        self.persist()?;
        Ok(RevokeOutcome::Revoked(now))
    }

    /// 导出整份快照（与落盘内容同构）。
    ///
    /// 账号按 `AccountId` 升序遍历、账号内按 [`DeviceSnapshot::from_registry`] 的排序
    /// 契约：同一份状态两次导出必须字节相同，否则文件会在每次写入时“假变化”，
    /// 让基于内容哈希的备份与审计失效。
    #[must_use]
    pub fn snapshot(&self) -> DeviceSnapshot {
        let mut devices = Vec::new();
        for account_id in &self.accounts {
            devices.extend(DeviceSnapshot::from_registry(&self.registry, *account_id).devices);
        }
        DeviceSnapshot {
            version: SNAPSHOT_VERSION,
            devices,
        }
    }

    /// 把整表写回存储（未配置存储时是空操作：进程内模式）。
    fn persist(&self) -> Result<(), DeviceStoreError> {
        let Some(store) = self.store.as_ref() else {
            return Ok(());
        };
        store.save(&self.snapshot())
    }
}

/// 设备表操作的结构化错误。
///
/// 两种失败给调用方的动作不同：`Identity` 是“这次注册/撤销本身不合法”，
/// `Persist` 是“内存已改但磁盘没写上”——后者必须让调用方看到（握手失败、端点 500），
/// 否则重启后设备消失会变成一起无法追溯的事故。
#[derive(Debug)]
pub enum DeviceTableError {
    /// 注册表拒绝（重复注册、跨账号、记录非法）。
    Identity(IdentityError),
    /// 快照写入失败（内存状态已变更）。
    Persist(DeviceStoreError),
}

impl fmt::Display for DeviceTableError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Identity(error) => write!(f, "设备注册表拒绝: {error}"),
            Self::Persist(error) => write!(f, "设备变更未能落盘: {error}"),
        }
    }
}

impl std::error::Error for DeviceTableError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Identity(error) => Some(error),
            Self::Persist(error) => Some(error),
        }
    }
}

impl From<IdentityError> for DeviceTableError {
    fn from(error: IdentityError) -> Self {
        Self::Identity(error)
    }
}

impl From<DeviceStoreError> for DeviceTableError {
    fn from(error: DeviceStoreError) -> Self {
        Self::Persist(error)
    }
}

/// `GET /v1/devices`：列出**当前账号**的设备（含已撤销，`revoked_at` 非空即已撤销）。
///
/// 只读端点，不修改任何状态；账号来自 [`AccountAuth`]（票据或 `insecure-dev` 的自报头），
/// 因此返回集合天然被账号隔离约束，不存在“按 device_id 查任意设备”的参数。
pub(crate) async fn list_devices(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let devices: Vec<Value> = state
        .auth
        .list_devices(account_id)
        .iter()
        .map(device_json)
        .collect();
    tracing::debug!(
        account_id = %account_id,
        count = devices.len(),
        "设备列表已返回"
    );
    (StatusCode::OK, Json(json!({ "devices": devices }))).into_response()
}

/// 单条设备的线上形状。
///
/// 时间戳用毫秒整数（与协议里其它时间字段一致），不用字符串：客户端做排序/比较时
/// 不需要解析日期，也不会因为时区或格式差异对不上。
fn device_json(record: &DeviceRecord) -> Value {
    json!({
        "device_id": record.device_id.to_string(),
        "platform": record.platform.as_str(),
        "device_name": record.device_name,
        "app_version": record.app_version,
        "protocol_version": record.protocol_version,
        "capabilities": record.capabilities.iter().collect::<Vec<_>>(),
        "capability_version": record.capability_version,
        "last_seen_at": record.last_seen_at.as_millis(),
        "revoked_at": record.revoked_at.map(Timestamp::as_millis),
    })
}

/// `POST /v1/devices/{device_id}/revoke`：撤销当前账号的一台设备。
///
/// 撤销后必须同时完成三件事（缺一不可）：
/// 1. **落盘**：否则重启后设备复活，撤销变成一次“看起来生效”的假操作；
/// 2. **审计日志**：`audit = true, reason = "device_revoked"`，与其它安全事件共用一条
///    管道（JSON 日志下同样带 `audit` 字段，见 [`crate::logging`]）；
/// 3. **告知调用方既有连接的状态**：本进程没有“按 device 的会话索引”（会话只按
///    `session_id` 与 `(account, channel)` 组织，见 `Hub`），因此已建立的 WS 会话
///    **不会**被强制断开——它们会一直用到自己断开为止。响应里用
///    `already_connected: true` + `disconnected: false` 明确这一点，而不是让调用方
///    以为“撤销 = 立刻下线”。新连接在握手阶段就会被拒（票据验签包含“设备未撤销”）。
pub(crate) async fn revoke_device(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    AxumPath(raw_device_id): AxumPath<String>,
) -> Response {
    let device_id = match DeviceId::parse(&raw_device_id) {
        Ok(device_id) => device_id,
        Err(error) => {
            tracing::warn!(
                account_id = %account_id,
                raw = %raw_device_id,
                error = %error,
                "撤销请求里的设备 ID 不是合法 DeviceId"
            );
            // 形状错误（不是授权问题）：400 让调用方去修请求，而不是去猜权限。
            return crate::routes_conv::invalid_request(
                "路径里的设备 ID 不是合法标识（形如 dev_<uuid>）",
            );
        }
    };

    match state
        .auth
        .revoke_device(account_id, device_id, Timestamp::system_now())
    {
        Ok(RevokeOutcome::NotFound) => {
            // 审计里记下“谁试图撤销一个不属于自己的设备”：这正是越权探测的形态。
            tracing::warn!(
                audit = true,
                reason = "device_revoke_not_found",
                account_id = %account_id,
                device_id = %device_id,
                "撤销请求指向本账号下不存在的设备，回 404（与“属于别人”不可区分）"
            );
            device_not_found()
        }
        Ok(RevokeOutcome::AlreadyRevoked(revoked_at)) => {
            tracing::info!(
                audit = true,
                reason = "device_revoke_idempotent",
                account_id = %account_id,
                device_id = %device_id,
                revoked_at_ms = revoked_at.as_millis(),
                "设备此前已撤销，本次为幂等重复（不覆盖首次撤销时刻）"
            );
            (
                StatusCode::OK,
                Json(json!({
                    "revoked": true,
                    "device_id": device_id.to_string(),
                    "already": true,
                    "revoked_at": revoked_at.as_millis(),
                    // 幂等重复同样不会强制断开既有连接：语义与首次撤销一致。
                    "already_connected": true,
                    "disconnected": false,
                })),
            )
                .into_response()
        }
        Ok(RevokeOutcome::Revoked(revoked_at)) => {
            tracing::warn!(
                audit = true,
                reason = "device_revoked",
                account_id = %account_id,
                device_id = %device_id,
                revoked_at_ms = revoked_at.as_millis(),
                "设备已撤销：已落盘，后续握手会被拒（审计）"
            );
            // 既有连接未被断开这件事必须进日志：事后追“撤销之后为什么还有数据在写”时，
            // 这是唯一的解释来源。
            tracing::warn!(
                audit = true,
                reason = "device_sessions_kept",
                account_id = %account_id,
                device_id = %device_id,
                "本进程没有按 device 的会话索引：已建立的 WS 会话不会被强制断开（新连接已失效）"
            );
            (
                StatusCode::OK,
                Json(json!({
                    "revoked": true,
                    "device_id": device_id.to_string(),
                    "revoked_at": revoked_at.as_millis(),
                    // 告知调用方：撤销生效的是“以后连不上”，不是“立刻掉线”。
                    "already_connected": true,
                    "disconnected": false,
                })),
            )
                .into_response()
        }
        Err(error) => {
            // 内存状态可能已经撤销（见 `DeviceTable::revoke`），但磁盘没写上。
            // 这里必须 500：回 200 等于告诉调用方“撤销已持久”，而重启后它会复活。
            tracing::error!(
                audit = true,
                reason = "device_revoke_persist_failed",
                account_id = %account_id,
                device_id = %device_id,
                error = %error,
                "设备撤销未能落盘，回 500（撤销状态可能只在内存中生效）"
            );
            internal_error("设备撤销未能持久化，请稍后重试；若持续失败请联系部署方检查设备快照文件")
        }
    }
}

/// 统一的 404：设备不存在**或**属于别的账号。
///
/// 用 `DEVICE_REVOKED` 而不是新造错误码：客户端对这个码的动作（停止重连、重新配对）
/// 与“撤销”完全一致，而新错误码只会被老客户端当成内部错误。
fn device_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({
            "error": rein_protocol::ErrorCode::DeviceRevoked.as_str(),
            "message": "设备不存在或不属于当前账号；请重新配对后再试",
        })),
    )
        .into_response()
}

/// 持久化失败的 500。
///
/// 用 `INTERNAL_RETRYABLE`：这类失败（磁盘满、权限）通常可以重试，且客户端没有任何
/// 需要修正的输入。消息里不写路径等内部细节——它们只进日志。
fn internal_error(message: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": rein_protocol::ErrorCode::InternalRetryable.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

/// 启动摘要里使用的“设备来源”标注。
///
/// 单独成函数是因为它同时出现在 tracing 与 stderr 两份摘要里，两处必须一致
/// （否则运维拿到的两条启动记录会互相矛盾）。
#[must_use]
pub fn devices_source_label(setting: &DevicesFileSetting) -> String {
    match setting {
        DevicesFileSetting::Missing => DEVICES_MEMORY_LABEL.to_owned(),
        DevicesFileSetting::File(path) => path.display().to_string(),
    }
}
