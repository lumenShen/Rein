//! 设备注册表的可持久化快照（序列化 + 加载校验，**不做文件 IO**）。
//!
//! 为什么把“格式”单独拿出来，而不是让注册表直接读写文件：
//! - [`crate::DeviceRegistry`] 是纯逻辑层，文件路径、编码、原子替换（`tmp` + rename）
//!   属于应用层，混进来会让“账号隔离规则”依赖磁盘；
//! - 快照代表**权威状态**，加载时必须能拒绝不认识的内容，而不是“尽量读出点什么”。
//!
//! # 为什么 `version` 必须显式
//!
//! 设备记录含能力集合、能力版本与撤销状态。如果文件里没有版本号，将来给记录加字段
//! （或改变某个字段语义）时，旧代码只能按当前结构反序列化；一旦它把“缺字段”当成
//! 空表/默认值，再按整表回写，就会覆盖掉文件里的全部设备与撤销记录。所以：
//! - 版本号写在最外层且必须是数字；
//! - 未知版本一律 [`IdentityError::UnsupportedSnapshotVersion`]，**绝不降级为空表**；
//! - 版本检查发生在反序列化设备**之前**（先只解析顶层信封），这样未来版本即使新增了
//!   当前代码不认识的设备字段，报出来的也是“版本不认识”，而不是误导性的“第 3 条
//!   记录字段不认识”。
//!
//! # 为什么不因为一条坏记录整体失败
//!
//! 快照可能由别的版本、别的机器写出。一条记录损坏（空设备名、非法协议版本、负时间）
//! 不该让整台服务起不来；但坏记录也不能被“静默修好”——裁剪字段等于篡改审计数据。
//! 因此 [`DeviceSnapshot::install_into`] 逐条校验：坏记录计入
//! [`InstallReport::skipped_invalid`]，其余照常安装，返回的报告让调用方自行决定
//! 是否告警或拒绝启动。
//!
//! # 为什么“以快照为准覆盖”
//!
//! 合并内存与快照（例如“取较新的 `revoked_at`”或“内存优先”）在“快照已撤销、内存
//! 未撤销”时会给出歧义：任何偏向内存的规则都等于让撤销**复活**，这是权限层面的
//! 安全回归。快照是权威状态，因此已存在但内容不同的记录直接用快照覆盖，并计入
//! `installed`（这是安装成功，不是跳过）。

use std::collections::BTreeSet;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

use crate::device::{
    DeviceRecord, MAX_APP_VERSION_CHARS, MAX_CAPABILITY_CHARS, MAX_DEVICE_NAME_CHARS, MAX_PROTOCOL,
    MIN_PROTOCOL,
};
use crate::error::IdentityError;
use crate::registry::DeviceRegistry;

/// 当前快照格式版本。
///
/// 只在**不兼容**变更时 +1（删除字段、改语义、改 ID 编码）。加一个可缺省字段属于
/// 兼容变更，但本 crate 仍要求同时与旧版本共存读取，所以宁可用新版本号 + 迁移函数，
/// 也不要依赖 serde 的默认值模糊新旧差异。
pub const SNAPSHOT_VERSION: u32 = 1;

/// 设备注册表的可持久化快照。
///
/// 字段顺序即 JSON 字段顺序（`version` 在前），保证同一份数据序列化出的字节稳定，
/// 便于测试与人工 diff。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceSnapshot {
    /// 格式版本；当前只有 [`SNAPSHOT_VERSION`]。
    pub version: u32,
    /// 快照内的设备记录（顺序由 [`Self::from_registry`] 的排序契约决定）。
    pub devices: Vec<DeviceRecord>,
}

/// [`DeviceSnapshot::install_into`] 的结果统计。
///
/// 三个计数互斥且加起来不大于快照长度；调用方应把 `skipped_*` 当作**数据损坏信号**
/// 上报（而不是忽略），否则“设备重启后消失”会变成“设备静默少了几台”。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct InstallReport {
    /// 成功安装（含“已存在且内容相同”的幂等重复安装）。
    pub installed: usize,
    /// 记录里的账号与注册表中该 `device_id` 的归属冲突，已跳过且未改动原归属。
    pub skipped_account_mismatch: usize,
    /// 校验失败或快照内 `device_id` 重复，已跳过。
    pub skipped_invalid: usize,
}

impl InstallReport {
    /// 被跳过的记录总数，便于一行日志输出。
    #[must_use]
    pub const fn skipped(&self) -> usize {
        self.skipped_account_mismatch + self.skipped_invalid
    }
}

impl DeviceSnapshot {
    /// 解析快照 JSON。
    ///
    /// 顺序固定：**先看版本，再看设备**。未知版本不会走到设备反序列化，因此未来版本
    /// 快照一定得到 [`IdentityError::UnsupportedSnapshotVersion`] 而不是字段错误。
    pub fn from_json_str(raw: &str) -> Result<Self, IdentityError> {
        let value: serde_json::Value = serde_json::from_str(raw)
            .map_err(|_| IdentityError::Invalid("设备快照不是合法 JSON".to_owned()))?;
        let version = value
            .get("version")
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| IdentityError::Invalid("设备快照缺少数字 version 字段".to_owned()))?;
        // 超出 u32 的版本号同样是“不认识”，记为 u32::MAX 而不是截断成某个看似支持的
        // 数字（截断可能恰好等于 SNAPSHOT_VERSION，那就变成了静默接受）。
        let found = u32::try_from(version).unwrap_or(u32::MAX);
        if found != SNAPSHOT_VERSION {
            return Err(IdentityError::UnsupportedSnapshotVersion {
                found,
                expected: SNAPSHOT_VERSION,
            });
        }
        serde_json::from_value::<Self>(value)
            .map_err(|err| IdentityError::Invalid(format!("设备快照结构不正确: {err}")))
    }

    /// 序列化为 JSON。
    ///
    /// `pretty = false` 输出紧凑单行（字段顺序固定，测试与 diff 友好）；`true` 输出
    /// 缩进形式，便于人工查看。这里**不**改写 `version`：调用方若在编写迁移工具，
    /// 需要能写出“非当前版本”的文件；只有 [`SNAPSHOT_VERSION`] 的快照能被
    /// [`Self::from_json_str`] 读回。
    pub fn to_json_string(&self, pretty: bool) -> Result<String, IdentityError> {
        let encoded = if pretty {
            serde_json::to_string_pretty(self)
        } else {
            serde_json::to_string(self)
        };
        encoded.map_err(|err| IdentityError::Invalid(format!("设备快照序列化失败: {err}")))
    }

    /// 从注册表导出指定账号的设备。
    ///
    /// 排序键是 `(last_seen_at, device_id 字符串)`：
    /// - 必须是**全序**且不依赖哈希种子，否则同一注册表两次导出的字节可能不同，
    ///   文件就会在每次启动时“假变化”，破坏审计与幂等备份；
    /// - `DeviceRecord` 目前没有 `created_at` 字段，`last_seen_at` 是唯一的时间维度，
    ///   同时间再按 `device_id` 字符串打破平局（与 `list_for_account` 的排序契约一致）。
    ///
    /// 只导出目标账号：快照是“每个账号一份”的，把别的账号的设备写进同一份文件会让
    /// 文件路径（账号数据目录）与内容对不上，也会把跨账号数据带进不该看见的位置。
    #[must_use]
    pub fn from_registry(registry: &DeviceRegistry, account: AccountId) -> Self {
        let mut keyed: Vec<(Timestamp, String, DeviceRecord)> = registry
            .list_for_account(account)
            .into_iter()
            .map(|record| {
                (
                    record.last_seen_at,
                    record.device_id.to_string(),
                    record.clone(),
                )
            })
            .collect();
        keyed.sort_by(|left, right| (left.0, left.1.as_str()).cmp(&(right.0, right.1.as_str())));
        Self {
            version: SNAPSHOT_VERSION,
            devices: keyed.into_iter().map(|(_, _, record)| record).collect(),
        }
    }

    /// 把快照安装进注册表，返回逐条统计。
    ///
    /// 规则（顺序即优先级，任何一条失败都只影响这条记录）：
    /// 1. 同一快照内 `device_id` 重复 → 只认**第一条**。理由：如果认最后一条，
    ///    “后面的记录覆盖前面的撤销状态”就会把顺序当成权限写入通道——攻击者只要把
    ///    一条“未撤销”的同 ID 记录排在撤销记录之后就能复活设备。保留第一条让快照
    ///    的语义是“首次出现即权威”，与 `DeviceRegistry::register` 拒绝重复注册一致。
    /// 2. [`validate_record`] 失败 → 计入 `skipped_invalid`，不尝试修复字段。
    /// 3. `device_id` 已属于**另一个账号** → 计入 `skipped_account_mismatch`，
    ///    **不覆盖**：允许快照跨账号夺号等于把“设备换账号必须重新注册”的边界交给
    ///    文件内容决定，历史审计与撤销语义会一起失效。
    /// 4. 本账号下已存在 → 以快照为准覆盖（见模块文档“为什么以快照为准覆盖”）；
    ///    内容相同时等价于重复安装，仍然计入 `installed`（幂等）。
    /// 5. 本账号下不存在 → 走 [`DeviceRegistry::register`] 建立记录。
    ///
    /// 目前不会返回 `Err`：签名保留 `Result` 是为了将来接入“审计写入”这类可能失败的
    /// 外部动作时不改调用点。坏记录一律走 `skipped_*`，绝不整体失败。
    pub fn install_into(
        &self,
        registry: &mut DeviceRegistry,
    ) -> Result<InstallReport, IdentityError> {
        let mut report = InstallReport::default();
        // 记录“本快照里已经占位的 device_id”：先占位再校验，保证“第一条坏记录”
        // 也不会让后面的同 ID 记录趁机生效（否则先塞一条非法记录、再塞一条合法记录
        // 就能绕过“保留第一条”的意图）。
        let mut seen: BTreeSet<DeviceId> = BTreeSet::new();

        for record in &self.devices {
            if !seen.insert(record.device_id) {
                report.skipped_invalid += 1;
                continue;
            }
            if validate_record(record).is_err() {
                report.skipped_invalid += 1;
                continue;
            }
            match registry.get(record.account_id, record.device_id) {
                Ok(_) => {
                    // 已存在：直接写回快照内容。相同内容写入是无副作用的幂等操作，
                    // 所以不需要先比较；这里用 `if let` 而不是 `?`，因为上面刚确认
                    // 存在，理论上不可能失败，而一条记录的任何异常都不该中断整表安装。
                    if let Ok(target) = registry.get_mut(record.account_id, record.device_id) {
                        *target = record.clone();
                    }
                    report.installed += 1;
                }
                Err(IdentityError::AccountMismatch) => {
                    // 跨账号夺号：跳过且不改动原归属。
                    report.skipped_account_mismatch += 1;
                }
                Err(_) => match registry.register(record.clone()) {
                    Ok(()) => report.installed += 1,
                    // 理论上不可达（上一步已确认本账号没有该设备）；仍然按冲突类型计数，
                    // 而不是 panic 或整体失败。
                    Err(IdentityError::AccountMismatch) => report.skipped_account_mismatch += 1,
                    Err(_) => report.skipped_invalid += 1,
                },
            }
        }
        Ok(report)
    }
}

/// 安装前的记录校验。
///
/// 规则与 [`DeviceRecord::new`] 完全一致（快照不是“可信输入”，不能跳过构造期校验），
/// 额外加两条只看得到“整条记录”的不变量：
/// - 时间戳不得为负：负毫秒等于 1970 年之前，只可能来自损坏文件或时间溢出；
///   放行会让“最久未活跃淘汰”的排序出现排在所有正常设备之前的历史垃圾。
/// - `capabilities` 非空但 `capability_version == 0` 非法：协商逻辑把版本 `0` 当作
///   “客户端还没拿到任何版本”，有能力的设备停在 `0` 会让增量协商永远重新全量下发。
///   反方向（能力为空但版本 > 0）是合法的：移除全部能力会让版本继续前进。
fn validate_record(record: &DeviceRecord) -> Result<(), IdentityError> {
    validate_text("device_name", &record.device_name, MAX_DEVICE_NAME_CHARS)?;
    validate_text("app_version", &record.app_version, MAX_APP_VERSION_CHARS)?;
    if !(MIN_PROTOCOL..=MAX_PROTOCOL).contains(&record.protocol_version) {
        return Err(IdentityError::UnsupportedProtocol(record.protocol_version));
    }
    for capability in &record.capabilities {
        if capability.trim().is_empty() || capability.chars().count() > MAX_CAPABILITY_CHARS {
            return Err(IdentityError::InvalidCapability(capability.clone()));
        }
    }
    if !record.capabilities.is_empty() && record.capability_version == 0 {
        return Err(IdentityError::Invalid(
            "capabilities 非空时 capability_version 必须 >= 1".to_owned(),
        ));
    }
    if record.last_seen_at < Timestamp::UNIX_EPOCH {
        return Err(IdentityError::Invalid("last_seen_at 不得为负".to_owned()));
    }
    if record
        .revoked_at
        .is_some_and(|revoked_at| revoked_at < Timestamp::UNIX_EPOCH)
    {
        return Err(IdentityError::Invalid("revoked_at 不得为负".to_owned()));
    }
    Ok(())
}

/// 校验非空文本字段（与 `device.rs` 的同名规则一致：`trim()` 判空 + 按字符计长）。
fn validate_text(field: &str, value: &str, max_chars: usize) -> Result<(), IdentityError> {
    if value.trim().is_empty() {
        return Err(IdentityError::Invalid(format!("{field} 不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(IdentityError::Invalid(format!(
            "{field} 超过 {max_chars} 个字符"
        )));
    }
    Ok(())
}
