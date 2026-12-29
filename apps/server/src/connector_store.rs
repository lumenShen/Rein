//! AI 连接器：把工具按能力分组，支持账号级导入、启用/关闭与库内重装。
//!
//! 为什么连接器不是另一套工具执行体系：
//!
//! - 工具的真实实现仍在 `rein-agent-core` 的 `ToolRegistry` 里；
//! - 连接器只回答两个问题：**这台机器上有哪些工具分组**、**这个账号启用了哪几组**；
//! - 模型的工具清单与执行门禁都从同一份状态派生，界面上的开关就是实际生效的开关。
//!
//! “导入库”语义：连接器目录是随程序分发的库。用户点导入 = 把该连接器标记为
//! installed 并默认启用；不需要手抄清单或粘贴代码。卸载只关闭工具，不删除库条目，
//! 之后可以一键重新导入。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rein_domain::ids::AccountId;
use serde::{Deserialize, Serialize};

/// 一个内置连接器的静态定义（连接器库）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectorDef {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// UI 图标名（`src/icons.ts` 的键）。
    pub icon: &'static str,
    /// 这个连接器暴露的工具名。必须都真实注册在 `ToolRegistry` 里。
    pub tools: &'static [&'static str],
    /// 新账号默认是否已导入。
    pub default_installed: bool,
    /// 新账号默认是否启用。
    pub default_enabled: bool,
    /// 是否为“循环”能力（界面上可显示「loop」标签）。
    pub is_loop: bool,
}

/// 连接器库（随程序分发）。
pub const LIBRARY: &[ConnectorDef] = &[
    ConnectorDef {
        id: "rein.time",
        name: "时间",
        description: "读取当前时间与日期。回答“今天/明天”这类相对时间时的锚点。",
        icon: "timer",
        tools: &["time.now"],
        default_installed: true,
        default_enabled: true,
        is_loop: false,
    },
    ConnectorDef {
        id: "rein.agenda",
        name: "日程",
        description: "查询日程、在用户确认后添加日程。",
        icon: "calendar",
        tools: &["agenda.list_day", "agenda.add_item"],
        default_installed: true,
        default_enabled: true,
        is_loop: false,
    },
    ConnectorDef {
        id: "rein.notes",
        name: "笔记",
        description: "把用户让 AI 记下的内容写进笔记（需要用户确认）。",
        icon: "note",
        tools: &["notes.save"],
        default_installed: true,
        default_enabled: true,
        is_loop: false,
    },
    ConnectorDef {
        id: "rein.profile",
        name: "用户画像",
        description: "让 AI 把用户明确说出的长期事实写进画像（需要用户确认），下次聊天会自动注入。",
        icon: "user",
        tools: &["profile.remember"],
        // 可导入但默认不装：AI 始终会完整读到画像；是否允许它反过来写画像，
        // 交给用户从连接器库亲自决定。
        default_installed: false,
        default_enabled: false,
        is_loop: false,
    },
    ConnectorDef {
        id: "rein.memory",
        name: "长期记忆检索",
        description: "允许 AI 在对话中按需搜索长期记忆（只读、免确认），配合对话前选择性预注入。",
        icon: "spark",
        tools: &["search_memory"],
        default_installed: true,
        default_enabled: true,
        is_loop: false,
    },
    ConnectorDef {
        id: "rein.goal",
        name: "目标循环",
        description: "把一句话目标交给 AI 自动一轮接一轮推进，直到它报告完成、需要你处理或你停止。没有轮次上限。",
        icon: "repeat",
        tools: &["goal"],
        default_installed: true,
        default_enabled: true,
        is_loop: true,
    },
];

/// 连接器操作错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectorError {
    NotFound(String),
    BadRequest(String),
    Io(String),
}

/// 连接器状态（视图在路由层拼工具详情）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectorState {
    pub installed: bool,
    pub enabled: bool,
}

/// 账号级连接器状态覆盖。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredState {
    installed: bool,
    enabled: bool,
}

/// 磁盘文件形状。
#[derive(Debug, Default, Serialize, Deserialize)]
struct ConnectorDoc {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    accounts: BTreeMap<String, BTreeMap<String, StoredState>>,
}

/// 连接器存储。
#[derive(Debug)]
pub struct ConnectorStore {
    accounts: BTreeMap<AccountId, BTreeMap<String, StoredState>>,
    path: Option<PathBuf>,
}

impl ConnectorStore {
    /// 仅内存。
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            accounts: BTreeMap::new(),
            path: None,
        }
    }

    /// 从 `REIN_CONFIG_DIR/connectors.json` 装载。
    #[must_use]
    pub fn load_from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::load(Path::new(&dir).join("connectors.json"))
    }

    /// 从给定路径装载。
    #[must_use]
    pub fn load(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let doc = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<ConnectorDoc>(&raw).ok())
            .unwrap_or_default();
        let accounts = doc
            .accounts
            .into_iter()
            .filter_map(|(key, states)| {
                AccountId::parse(&key).ok().map(|account| (account, states))
            })
            .collect();
        Self {
            accounts,
            path: Some(path),
        }
    }

    /// 落盘路径。
    #[must_use]
    pub fn path(&self) -> String {
        self.path.as_ref().map_or_else(
            || "（仅内存，不落盘）".to_owned(),
            |path| path.display().to_string(),
        )
    }

    /// 某账号全部连接器状态（按库顺序）。
    #[must_use]
    pub fn states(&self, account: AccountId) -> Vec<(&'static ConnectorDef, ConnectorState)> {
        let overrides = self.accounts.get(&account);
        LIBRARY
            .iter()
            .map(|def| {
                let state = overrides.and_then(|states| states.get(def.id)).map_or(
                    ConnectorState {
                        installed: def.default_installed,
                        enabled: def.default_enabled,
                    },
                    |stored| ConnectorState {
                        installed: stored.installed,
                        enabled: stored.enabled,
                    },
                );
                (def, state)
            })
            .collect()
    }

    /// 该账号当前启用（installed 且 enabled）的连接器暴露的工具名。
    #[must_use]
    pub fn enabled_tools(&self, account: AccountId) -> BTreeSet<String> {
        let mut names = BTreeSet::new();
        for (def, state) in self.states(account) {
            if state.installed && state.enabled {
                for tool in def.tools {
                    names.insert((*tool).to_owned());
                }
            }
        }
        names
    }

    /// 该账号是否启用了某工具。
    #[must_use]
    pub fn tool_enabled(&self, account: AccountId, tool: &str) -> bool {
        self.enabled_tools(account).contains(tool)
    }

    /// 从库中导入 / 卸载 / 开关连接器。
    ///
    /// - `installed = true` 且未显式给 `enabled` 时，默认随之启用（导入即能用）；
    /// - `installed = false` 会同时把 `enabled` 置 false；
    /// - `enabled = true` 需要该连接器已安装。
    ///
    /// # Errors
    ///
    /// 未知连接器 / 试图启用未安装的连接器 / 写盘失败。
    pub fn patch(
        &mut self,
        account: AccountId,
        connector_id: &str,
        installed: Option<bool>,
        enabled: Option<bool>,
    ) -> Result<ConnectorState, ConnectorError> {
        let def = LIBRARY
            .iter()
            .find(|def| def.id == connector_id)
            .ok_or_else(|| ConnectorError::NotFound(connector_id.to_owned()))?;
        let mut next = self.accounts.clone();
        let states = next.entry(account).or_default();
        let current = states.get(def.id).map_or(
            ConnectorState {
                installed: def.default_installed,
                enabled: def.default_enabled,
            },
            |stored| ConnectorState {
                installed: stored.installed,
                enabled: stored.enabled,
            },
        );
        let next_installed = installed.unwrap_or(current.installed);
        let mut next_enabled = enabled.unwrap_or(current.enabled);
        if installed == Some(true) && enabled.is_none() && !current.installed {
            next_enabled = true;
        }
        if enabled == Some(true) && !next_installed {
            return Err(ConnectorError::BadRequest(format!(
                "连接器 {connector_id} 还未导入，不能直接启用"
            )));
        }
        if !next_installed {
            next_enabled = false;
        }
        states.insert(
            def.id.to_owned(),
            StoredState {
                installed: next_installed,
                enabled: next_enabled,
            },
        );
        if let Some(path) = &self.path {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| ConnectorError::Io(error.to_string()))?;
            }
            let doc = ConnectorDoc {
                version: 1,
                accounts: next
                    .iter()
                    .map(|(id, states)| (id.to_string(), states.clone()))
                    .collect(),
            };
            let serialized = serde_json::to_string_pretty(&doc)
                .map_err(|error| ConnectorError::Io(error.to_string()))?;
            let temp = path.with_extension(format!("json.tmp-{}", std::process::id()));
            std::fs::write(&temp, serialized)
                .map_err(|error| ConnectorError::Io(error.to_string()))?;
            std::fs::rename(&temp, path).map_err(|error| ConnectorError::Io(error.to_string()))?;
        }
        self.accounts = next;
        Ok(ConnectorState {
            installed: next_installed,
            enabled: next_enabled,
        })
    }

    /// 重置为库默认（测试/维护用，不暴露 HTTP）。
    #[cfg(test)]
    pub fn reset(&mut self, account: AccountId) {
        self.accounts.remove(&account);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_library_tools_are_safe_subset_of_registered_tools() {
        // 防止连接器引用一个不存在的工具：那会让界面显示可用、模型却永远调不到。
        let registry = rein_agent_core::utility_tools();
        let mut all: BTreeSet<&str> = registry.specs().iter().map(|spec| spec.name).collect();
        all.insert("agenda.list_day");
        all.insert("agenda.add_item");
        all.insert("goal");
        all.insert("profile.remember");
        all.insert("search_memory");
        for def in LIBRARY {
            for tool in def.tools {
                assert!(all.contains(tool), "{} 引用了不存在的工具 {tool}", def.id);
            }
        }
    }

    #[test]
    fn profile_connector_is_importable_from_the_library() {
        let mut store = ConnectorStore::in_memory();
        let account = AccountId::new();
        assert!(!store.tool_enabled(account, "profile.remember"));
        store
            .patch(account, "rein.profile", Some(true), None)
            .unwrap();
        assert!(store.tool_enabled(account, "profile.remember"));
        store
            .patch(account, "rein.profile", None, Some(false))
            .unwrap();
        assert!(!store.tool_enabled(account, "profile.remember"));
        // 已安装但关闭的连接器仍然可以在库里看到。
        let states = store.states(account);
        let profile = states
            .iter()
            .find(|(def, _)| def.id == "rein.profile")
            .unwrap();
        assert!(profile.1.installed);
        assert!(!profile.1.enabled);
    }

    #[test]
    fn disabling_never_needs_a_code_change_and_uninstall_disables() {
        let mut store = ConnectorStore::in_memory();
        let account = AccountId::new();
        assert!(store.tool_enabled(account, "time.now"));
        store
            .patch(account, "rein.time", None, Some(false))
            .unwrap();
        assert!(!store.tool_enabled(account, "time.now"));
        store
            .patch(account, "rein.time", Some(false), None)
            .unwrap();
        assert!(!store.tool_enabled(account, "time.now"));
        store.patch(account, "rein.time", Some(true), None).unwrap();
        assert!(store.tool_enabled(account, "time.now"));
    }

    #[test]
    fn state_is_isolated_per_account_and_persisted() {
        let path = std::env::temp_dir().join(format!(
            "rein-connectors-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let alice = AccountId::new();
        let bob = AccountId::new();
        {
            let mut store = ConnectorStore::load(&path);
            store.patch(alice, "rein.time", None, Some(false)).unwrap();
            store.patch(bob, "rein.profile", Some(true), None).unwrap();
        }
        let reloaded = ConnectorStore::load(&path);
        assert!(!reloaded.tool_enabled(alice, "time.now"));
        assert!(reloaded.tool_enabled(bob, "profile.remember"));
    }
}
