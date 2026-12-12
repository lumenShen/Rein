//! 设备注册表（内存、纯逻辑）。
//!
//! 这里刻意不接数据库：注册表只表达“账号 → 设备”的**隔离规则**与淘汰策略，
//! 持久化属于基础设施层。因此所有方法都显式接收 `account_id`，并且先按账号过滤，
//! 再谈设备是否存在。
//!
//! 为什么跨账号查询必须返回
//! [`IdentityError::AccountMismatch`] 而不是 [`IdentityError::UnknownDevice`]：
//! 如果 `get(other_account, some_device_id)` 对“属于别人的设备”和“根本不存在的
//! 设备”返回不同结果，攻击者就能用错误码枚举出其它账号的 `device_id`（`dev_` 前缀
//! 的 UUIDv7 虽然难猜，但撤销、日志、共享链接等场景都可能泄漏 ID）。所以：
//! - 设备存在但属于别的账号 → `AccountMismatch`（不区分“存在”以外任何信息）；
//! - 设备在本账号下不存在 → `UnknownDevice`。
//!
//! 注意这仍然会把“该 device_id 在整个系统里是否存在”暴露给持有它的人；真正的
//! 防枚举要靠上层认证：只有认证通过的账号才允许调用本注册表。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;

use crate::device::DeviceRecord;
use crate::error::IdentityError;

/// 内存设备注册表。
///
/// 内部结构是两层 `BTreeMap`：外层账号、内层设备。账号隔离由结构本身保证——
/// 任何访问都必须先拿到账号那一层，不存在“按 device_id 全局取一条记录”的入口。
/// 内层用 `BTreeMap` 也让 `list_for_account` 天然有序，不依赖哈希种子。
#[derive(Debug, Clone, Default)]
pub struct DeviceRegistry {
    accounts: BTreeMap<AccountId, BTreeMap<DeviceId, DeviceRecord>>,
}

impl DeviceRegistry {
    /// 空注册表。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 注册设备。
    ///
    /// - 同一账号重复注册同一 `device_id` → [`IdentityError::AlreadyRegistered`]；
    /// - 同一 `device_id` 已属于另一个账号 → [`IdentityError::AccountMismatch`]。
    ///
    /// 两种失败都不改动已有记录：身份边界一旦建立，只能通过显式撤销 + 重新注册
    /// 改变归属，避免“悄悄把设备搬到别的账号”这种越权路径。
    pub fn register(&mut self, record: DeviceRecord) -> Result<(), IdentityError> {
        if let Some(owner) = self.owner_of(record.device_id) {
            return if owner == record.account_id {
                Err(IdentityError::AlreadyRegistered(
                    record.device_id.to_string(),
                ))
            } else {
                Err(IdentityError::AccountMismatch)
            };
        }
        let account_id = record.account_id;
        let device_id = record.device_id;
        self.accounts
            .entry(account_id)
            .or_default()
            .insert(device_id, record);
        Ok(())
    }

    /// 读取本账号下的设备记录。
    ///
    /// 跨账号查询返回 [`IdentityError::AccountMismatch`]，本账号内不存在返回
    /// [`IdentityError::UnknownDevice`]；见模块文档里的防枚举说明。
    pub fn get(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
    ) -> Result<&DeviceRecord, IdentityError> {
        if let Some(record) = self
            .accounts
            .get(&account_id)
            .and_then(|devices| devices.get(&device_id))
        {
            return Ok(record);
        }
        Err(self.not_found(account_id, device_id))
    }

    /// 可写访问本账号下的设备记录。
    pub fn get_mut(
        &mut self,
        account_id: AccountId,
        device_id: DeviceId,
    ) -> Result<&mut DeviceRecord, IdentityError> {
        // 先做存在性判断，避免在同一个表达式里同时持有可变与不可变借用；
        // 这里多一次查找换来清晰的错误优先级（跨账号先于不存在）。
        let exists = self
            .accounts
            .get(&account_id)
            .is_some_and(|devices| devices.contains_key(&device_id));
        if !exists {
            return Err(self.not_found(account_id, device_id));
        }
        self.accounts
            .get_mut(&account_id)
            .and_then(|devices| devices.get_mut(&device_id))
            .ok_or_else(|| IdentityError::UnknownDevice(device_id.to_string()))
    }

    /// 本账号全部设备，按 `device_id` 字符串升序排列。
    ///
    /// 显式按字符串排序而不是依赖 `DeviceId` 的字节序：两者对 UUID 的十六进制
    /// 表示一致，但把它写成契约后，即使 ID 内部表示变化，UI 与测试看到的顺序也稳定。
    #[must_use]
    pub fn list_for_account(&self, account_id: AccountId) -> Vec<&DeviceRecord> {
        let mut devices: Vec<&DeviceRecord> = self
            .accounts
            .get(&account_id)
            .map(|devices| devices.values().collect())
            .unwrap_or_default();
        devices.sort_by_key(|record| record.device_id.to_string());
        devices
    }

    /// 本账号的设备数量（含已撤销设备，撤销不删除记录）。
    #[must_use]
    pub fn device_count(&self, account_id: AccountId) -> usize {
        self.accounts.get(&account_id).map_or(0, BTreeMap::len)
    }

    /// 撤销设备，幂等。
    pub fn revoke(
        &mut self,
        account_id: AccountId,
        device_id: DeviceId,
        now: Timestamp,
    ) -> Result<(), IdentityError> {
        self.get_mut(account_id, device_id)?.revoke(now)
    }

    /// 撤销本账号除 `keep` 以外的所有可用设备，返回被撤销的设备。
    ///
    /// 用于“只保留当前设备登录”这类操作；`keep` 里的 ID 即使不属于本账号也不会
    /// 影响其它账号，因为遍历范围已经被账号层限制住。已撤销的设备不重复计数。
    pub fn revoke_all_except(
        &mut self,
        account_id: AccountId,
        keep: &[DeviceId],
        now: Timestamp,
    ) -> usize {
        let Some(devices) = self.accounts.get_mut(&account_id) else {
            return 0;
        };
        let mut revoked = 0;
        for (device_id, record) in devices.iter_mut() {
            if keep.contains(device_id) || record.is_revoked() {
                continue;
            }
            if record.revoke(now).is_ok() {
                revoked += 1;
            }
        }
        revoked
    }

    /// 记录一次活跃（只前进不后退）。
    pub fn touch(
        &mut self,
        account_id: AccountId,
        device_id: DeviceId,
        now: Timestamp,
    ) -> Result<(), IdentityError> {
        self.get_mut(account_id, device_id)?.touch(now);
        Ok(())
    }

    /// 把账号的设备数压到 `max` 以内，返回被撤销的设备。
    ///
    /// 淘汰规则：在**未撤销**设备里按 `last_seen_at` 升序（相同时间再按
    /// `device_id` 字符串）取前 `len - max` 个撤销，因此最久未活跃的先走，
    /// 最近活跃的那台一定保留（`max >= 1` 保证它不在淘汰区间内）。
    /// 已撤销设备不占名额，否则“撤销一台再加一台”会被误判超限。
    ///
    /// `max == 0` 直接拒绝：`0` 意味着“任何设备都不允许”，那是策略层该拒绝的注册，
    /// 不该用淘汰把账号下所有设备一次性撤销（这种破坏性操作必须有显式意图）。
    pub fn enforce_max_devices(
        &mut self,
        account_id: AccountId,
        max: usize,
        now: Timestamp,
    ) -> Result<Vec<DeviceId>, IdentityError> {
        if max == 0 {
            return Err(IdentityError::Invalid("max_devices 必须 >= 1".to_owned()));
        }
        let Some(devices) = self.accounts.get(&account_id) else {
            return Ok(Vec::new());
        };
        let mut active: Vec<(Timestamp, DeviceId)> = devices
            .iter()
            .filter(|(_, record)| record.is_usable(now))
            .map(|(device_id, record)| (record.last_seen_at, *device_id))
            .collect();
        if active.len() <= max {
            return Ok(Vec::new());
        }
        active.sort_by(|left, right| {
            left.0
                .cmp(&right.0)
                .then_with(|| left.1.to_string().cmp(&right.1.to_string()))
        });
        let excess = active.len() - max;
        let evicted: Vec<DeviceId> = active
            .iter()
            .take(excess)
            .map(|(_, device_id)| *device_id)
            .collect();
        for device_id in &evicted {
            if let Some(record) = self
                .accounts
                .get_mut(&account_id)
                .and_then(|devices| devices.get_mut(device_id))
            {
                record.revoke(now)?;
            }
        }
        Ok(evicted)
    }

    /// 统一构造“查不到”的错误：先判断设备是否存在于别的账号。
    ///
    /// 顺序很重要：跨账号必须优先返回 `AccountMismatch`，否则同一份错误码会把
    /// “别人有此设备”和“谁都没有”区分开，形成设备存在性探测面。
    fn not_found(&self, _account_id: AccountId, device_id: DeviceId) -> IdentityError {
        match self.owner_of(device_id) {
            Some(_) => IdentityError::AccountMismatch,
            None => IdentityError::UnknownDevice(device_id.to_string()),
        }
    }

    /// 设备当前归属的账号（全库扫描，仅用于区分两种错误，不对外暴露）。
    fn owner_of(&self, device_id: DeviceId) -> Option<AccountId> {
        self.accounts
            .iter()
            .find(|(_, devices)| devices.contains_key(&device_id))
            .map(|(account_id, _)| *account_id)
    }
}
