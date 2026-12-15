//! 用户画像存储：AI 每次聊天都必须看到的“关于这个人”的完整资料。
//!
//! 为什么是独立文件而不是记忆条目：
//!
//! - **画像必须完整注入**。记忆是“很多条事实”，检索会按相关度截断；画像是一份
//!   用户资料，缺一段就会让模型对这个人判断错误。
//! - **画像可由用户直接编辑**。它是一份文本，用户可以像改个人简介一样修改，
//!   不需要理解内部条目结构。
//!
//! 数据按账号隔离，落在 `<REIN_CONFIG_DIR>/profile.json`；读取失败时保留原始文件
//! 不覆盖，避免一次坏 JSON 把用户资料清空。写入用临时文件 + rename，保证不会写半截。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::json;

/// 一次读取的结果：画像正文、落盘路径、最近更新时间。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ProfileView {
    pub profile: String,
    pub config_path: String,
    pub updated_at_ms: i64,
}

/// 单个账号的画像。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct AccountProfile {
    #[serde(default)]
    profile: String,
    #[serde(default)]
    updated_at_ms: i64,
}

/// 磁盘文件格式。
#[derive(Debug, Default, Serialize, Deserialize)]
struct ProfileDoc {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    accounts: BTreeMap<String, AccountProfile>,
}

/// 用户画像存储。
#[derive(Debug)]
pub struct ProfileStore {
    accounts: BTreeMap<AccountId, AccountProfile>,
    path: Option<PathBuf>,
}

impl ProfileStore {
    /// 进程内存储（测试与 `REIN_SERVER_STORE=memory` 且未配置配置目录时）。
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            accounts: BTreeMap::new(),
            path: None,
        }
    }

    /// 从 `REIN_CONFIG_DIR/profile.json` 装载。
    #[must_use]
    pub fn load_from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::load(Path::new(&dir).join("profile.json"))
    }

    /// 从给定路径装载。文件不存在 = 空画像（不是错误）。
    #[must_use]
    pub fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let doc = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<ProfileDoc>(&raw).ok())
            .unwrap_or_default();
        let accounts = doc
            .accounts
            .into_iter()
            .filter_map(|(key, value)| AccountId::parse(&key).ok().map(|id| (id, value)))
            .collect();
        Self {
            accounts,
            path: Some(path),
        }
    }

    /// 落盘路径（界面显示用）。
    #[must_use]
    pub fn path(&self) -> String {
        self.path.as_ref().map_or_else(
            || "（仅内存，不落盘）".to_owned(),
            |path| path.display().to_string(),
        )
    }

    /// 读取某账号的画像。
    #[must_use]
    pub fn get(&self, account: AccountId) -> ProfileView {
        let account_profile = self.accounts.get(&account);
        ProfileView {
            profile: account_profile.map_or_else(String::new, |p| p.profile.clone()),
            config_path: self.path(),
            updated_at_ms: account_profile.map_or(0, |p| p.updated_at_ms),
        }
    }

    /// 写入某账号的画像。`profile` 原样保存（只去掉末尾空行，不替用户改内容）。
    ///
    /// # Errors
    ///
    /// 写盘失败返回人话错误；失败时不改内存状态，避免“界面显示保存了、磁盘没变”。
    pub fn save(
        &mut self,
        account: AccountId,
        profile: &str,
        now: Timestamp,
    ) -> Result<ProfileView, String> {
        let mut next = self.accounts.clone();
        next.insert(
            account,
            AccountProfile {
                profile: profile.trim_end().to_owned(),
                updated_at_ms: now.as_millis(),
            },
        );
        if let Some(path) = &self.path {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| format!("建不了画像目录 {}：{error}", parent.display()))?;
            }
            let doc = ProfileDoc {
                version: 1,
                accounts: next
                    .iter()
                    .map(|(id, p)| (id.to_string(), p.clone()))
                    .collect(),
            };
            let serialized = serde_json::to_string_pretty(&doc)
                .map_err(|error| format!("画像序列化失败：{error}"))?;
            let temp = path.with_extension(format!("json.tmp-{}", std::process::id()));
            std::fs::write(&temp, serialized)
                .map_err(|error| format!("写不进画像文件 {}：{error}", temp.display()))?;
            std::fs::rename(&temp, path)
                .map_err(|error| format!("替换画像文件 {} 失败：{error}", path.display()))?;
        }
        self.accounts = next;
        Ok(self.get(account))
    }

    /// 返回给界面 / 调试的 JSON 形状。
    #[must_use]
    pub fn get_json(&self, account: AccountId) -> serde_json::Value {
        let view = self.get(account);
        json!({
            "profile": view.profile,
            "config_path": view.config_path,
            "updated_at_ms": view.updated_at_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "rein-profile-{tag}-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ))
    }

    #[test]
    fn save_persists_per_account_and_reloads() {
        let path = temp_path("save");
        let alice = AccountId::new();
        let bob = AccountId::new();
        {
            let mut store = ProfileStore::load(&path);
            store
                .save(
                    alice,
                    "姓名：李雷\n职业：后端工程师",
                    Timestamp::from_millis(10),
                )
                .unwrap();
            store
                .save(bob, "喜欢跑步", Timestamp::from_millis(20))
                .unwrap();
        }
        let reloaded = ProfileStore::load(&path);
        assert!(reloaded.get(alice).profile.contains("李雷"));
        assert_eq!(reloaded.get(bob).profile, "喜欢跑步");
        assert!(reloaded.get(AccountId::new()).profile.is_empty());
    }

    #[test]
    fn bad_json_does_not_overwrite_or_crash() {
        let path = temp_path("bad");
        std::fs::write(&path, "{not json").unwrap();
        let store = ProfileStore::load(&path);
        assert!(store.get(AccountId::new()).profile.is_empty());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{not json");
    }

    #[test]
    fn in_memory_mode_never_touches_disk() {
        let mut store = ProfileStore::in_memory();
        let account = AccountId::new();
        store
            .save(account, "画像", Timestamp::from_millis(1))
            .unwrap();
        assert_eq!(store.get(account).profile, "画像");
        assert!(store.path().contains("仅内存"));
    }
}
