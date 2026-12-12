//! # 无障碍语义层与审计器
//!
//! ## 先说清楚：这不是 UIA 实现
//!
//! 本模块只做两件事：
//!
//! 1. 用**纯 Rust 类型**描述「界面上有哪些控件、它们对辅助技术应该暴露什么」
//!    （[`A11yNode`]、[`A11yRole`]、[`A11yState`]）；
//! 2. 对这些描述做**静态审计**（[`audit`]），一次列出全部无障碍缺陷。
//!
//! 它**没有**、也**不能**替代 UI Automation。让 Narrator/NVDA 真正读到控件，要求把
//! 每个控件实现成 `IRawElementProviderSimple`/`IInvokeProvider` 之类的 COM 提供者，
//! 并在真实窗口上响应 `WM_GETOBJECT`。那需要 `windows-rs`、真实 `HWND` 与**真机
//! 逐屏试听验证**，当前阶段**未实现、未验证**，本模块一行 Win32 代码都没有。
//!
//! 因此不要把「本模块存在」理解为「已支持无障碍」。它保证的是**声明层**不缺
//! 名字/状态/可聚焦性，不保证朗读效果：语义正确是朗读可用的必要条件和可自动化
//! 的部分，剩下的必须等 M3 桌面能力阶段接上真实 UIA 再验。
//!
//! 这样做的收益：NSH 壳动手写 UI 之前就有一份**可执行契约**，而不是口头约定。
//! 「按钮必须有名字」「文本框必须给出值」这类规则在评审时容易被忽略，写成
//! [`audit`] 之后可以在构建期/快照测试里跑。
//!
//! ## 审计规则一览
//!
//! | 规则 | 触发条件 |
//! | --- | --- |
//! | [`A11yIssue::MissingName`] | 角色需要名字（见 [`A11yRole::name_optional`]）但 `name` 为空白 |
//! | [`A11yIssue::EmptyId`] | `id` 为空或纯空白 |
//! | [`A11yIssue::DuplicateId`] | 同一非空 `id` 在树中出现多次 |
//! | [`A11yIssue::FocusableWithoutName`] | `focusable == true` 但 `name` 为空白 |
//! | [`A11yIssue::TextFieldWithoutValue`] | `TextField` 没有 `value`，或 `value` 为空白 |
//! | [`A11yIssue::UnreachableByKeyboard`] | 可交互角色却是 `focusable == false` |
//! | [`A11yIssue::MultipleFocus`] | 同时有多个 `focused == true` |
//! | [`A11yIssue::ProgressBarWithoutValue`] | `ProgressBar` 的 `value` 不是 `0..=100` 的裸整数 |
//! | [`A11yIssue::CheckedOnNonToggle`] | 非 `ToggleButton` 设置了 `checked` |
//!
//! 每条规则的「为什么」写在对应变体与辅助函数的文档里。

use std::collections::BTreeMap;

use crate::window::WindowPlacement;

/// 主窗口节点的固定 id。
///
/// 自动化脚本需要跨版本稳定地定位主窗口，因此这个 id 不是从路由或窗口标题派生的。
pub const WINDOW_NODE_ID: &str = "win:main";

/// `describe` 每一层的缩进宽度（字符数）。
const INDENT: &str = "  ";

/// 控件在辅助技术中的角色。
///
/// 这是 UIA `ControlType` 的**语义子集**，只保留 NSH 界面真正会用到的形状。刻意
/// 不做成 UIA 的完整枚举：多出来的角色（DataGrid、Tree、MenuBar…）在没有对应
/// 实现时会变成「声明了但没人处理」的空壳，审计反而无从判断。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum A11yRole {
    /// 顶层或次级窗口。
    Window,
    /// 模态/非模态对话框。
    Dialog,
    /// 分组容器（无交互语义）。
    Group,
    /// 列表容器。
    List,
    /// 列表项。
    ListItem,
    /// 可点击按钮。
    Button,
    /// 可切换的按钮（勾选/未勾选）。
    ToggleButton,
    /// 单行或多行文本输入。
    TextField,
    /// 纯文本内容。
    Text,
    /// 标题（辅助技术按标题跳读）。
    Heading,
    /// 状态提示（同步状态、保存结果等）。
    Status,
    /// 进度条。
    ProgressBar,
    /// 分隔线。
    Separator,
    /// 图片。
    Image,
}

impl A11yRole {
    /// 稳定的英文标签，用于 [`A11yNode::describe`] 与审计文本。
    ///
    /// 这里手写而不是用 `Debug`：输出会进入自动化断言与排查日志，不能随派生格式
    /// 的变化而漂移。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Window => "Window",
            Self::Dialog => "Dialog",
            Self::Group => "Group",
            Self::List => "List",
            Self::ListItem => "ListItem",
            Self::Button => "Button",
            Self::ToggleButton => "ToggleButton",
            Self::TextField => "TextField",
            Self::Text => "Text",
            Self::Heading => "Heading",
            Self::Status => "Status",
            Self::ProgressBar => "ProgressBar",
            Self::Separator => "Separator",
            Self::Image => "Image",
        }
    }

    /// 该角色是否**允许**没有名字。
    ///
    /// 容器与纯装饰（窗口、对话框、分组、列表、分隔线、图片）在 UIA 里可以是无名
    /// 节点：辅助技术会把它们读成「分组」「列表」这类结构提示，名字留空不会让用户
    /// 丢失信息。反过来，若强制它们必须起名，实现者会为了过审随手填 `group`、
    /// `list` 这类噪音名字，朗读反而更差——这类文案一旦被读出来就撤不掉了。
    ///
    /// 真正需要名字的是**可操作**（按钮、输入框）或**承载文本**（标题、状态、列表项）
    /// 的控件：用户听到的正是那个名字。
    ///
    /// `Image` 归入「可无名」是刻意的：装饰性图片本应被辅助技术忽略，要求每张图都
    /// 有 alt 文案只会逼出「图片」这种零信息描述；有意义的图片由调用方自己给 name。
    #[must_use]
    pub const fn name_optional(self) -> bool {
        matches!(
            self,
            Self::Window | Self::Dialog | Self::Group | Self::List | Self::Separator | Self::Image
        )
    }

    /// 该角色是否必须能被键盘到达（可交互控件）。
    ///
    /// 只列真正「有动作」的角色：`Status`/`Text`/`ProgressBar` 不可聚焦是正常的，
    /// 把它们也算进来会让审计把所有展示型节点都报成违规，规则立刻失去信噪比。
    #[must_use]
    pub const fn is_interactive(self) -> bool {
        matches!(
            self,
            Self::Button | Self::ToggleButton | Self::TextField | Self::ListItem
        )
    }
}

/// 控件当前暴露给辅助技术的状态。
///
/// 字段是**布尔事实**而不是枚举：辅助技术是按属性逐项查询的（`IsEnabled`、
/// `HasKeyboardFocus`、`SelectionItem.IsSelected`…），分开的布尔量比一个组合枚举
/// 更贴近真实协议，也能表达「已聚焦且已选中」这种组合。
///
/// `checked` 之所以是 `Option<bool>` 而不是 `bool`：UIA 的 Toggle 模式存在「不支持
/// 该模式」的第三态。若用 `bool`，所有非开关控件都必须填 `false`，审计就再也分不清
/// 「没勾选」与「根本没有勾选语义」，[`A11yIssue::CheckedOnNonToggle`] 这条规则也
/// 无从实现。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct A11yState {
    /// 控件当前是否启用（禁用控件不应响应激活）。
    pub enabled: bool,
    /// 是否能通过 Tab/方向键到达。
    pub focusable: bool,
    /// 当前是否持有键盘焦点。
    pub focused: bool,
    /// 是否被选中；仅 [`A11yRole::ListItem`] 有意义。
    pub selected: bool,
    /// 是否处于展开态；仅可展开控件（树节点、折叠面板）有意义。
    pub expanded: bool,
    /// 勾选状态；仅 [`A11yRole::ToggleButton`] 有意义，`None` 表示不适用。
    pub checked: Option<bool>,
}

impl A11yState {
    /// 可交互控件的基线状态：已启用、可聚焦，其余为否。
    ///
    /// [`Default`] 表示「什么都没声明」（全部为假），直接用在按钮上会立刻被
    /// [`A11yIssue::UnreachableByKeyboard`] 抓住——这是刻意的：状态必须由构造点
    /// 显式声明，默认值不替调用方猜「这个控件大概能点」。
    #[must_use]
    pub const fn interactive() -> Self {
        Self {
            enabled: true,
            focusable: true,
            focused: false,
            selected: false,
            expanded: false,
            checked: None,
        }
    }

    /// 渲染成 `focusable,focused` 形式的短标记串，供 [`A11yNode::describe`] 使用。
    fn flags(self) -> String {
        let mut flags: Vec<&str> = Vec::new();
        if !self.enabled {
            flags.push("disabled");
        }
        if self.focusable {
            flags.push("focusable");
        }
        if self.focused {
            flags.push("focused");
        }
        if self.selected {
            flags.push("selected");
        }
        if self.expanded {
            flags.push("expanded");
        }
        if let Some(checked) = self.checked {
            flags.push(if checked { "checked" } else { "unchecked" });
        }
        flags.join(",")
    }
}

/// 无障碍树中的一个节点。
///
/// 树是**值**而不是句柄：没有任何原生资源、没有生命周期参数，因此可以整体克隆、
/// 比较与在测试里构造。真实 UIA 实现要自己负责把原生控件与这份声明对齐。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct A11yNode {
    /// 树内唯一标识，用于自动化定位；建议形如 `nav.agenda`、`win:main`。
    pub id: String,
    /// 控件角色。
    pub role: A11yRole,
    /// 辅助技术朗读的名字（按钮文案、标题文本、列表项标题）。
    pub name: String,
    /// 补充说明，朗读在名字之后；`None` 表示没有。
    pub description: Option<String>,
    /// 控件当前值：[`A11yRole::TextField`] 的文本、[`A11yRole::ProgressBar`] 的百分比。
    pub value: Option<String>,
    /// 状态位。
    pub state: A11yState,
    /// 子节点，顺序即朗读/遍历顺序。
    pub children: Vec<A11yNode>,
}

impl A11yNode {
    /// 构造一个叶子节点：无描述、无值、状态全假。
    #[must_use]
    pub fn new(id: &str, role: A11yRole, name: &str) -> Self {
        Self {
            id: id.to_owned(),
            role,
            name: name.to_owned(),
            description: None,
            value: None,
            state: A11yState::default(),
            children: Vec::new(),
        }
    }

    /// 设置值（文本框文本、进度条百分比）。
    #[must_use]
    pub fn with_value(mut self, value: &str) -> Self {
        self.value = Some(value.to_owned());
        self
    }

    /// 设置补充说明。
    #[must_use]
    pub fn with_description(mut self, desc: &str) -> Self {
        self.description = Some(desc.to_owned());
        self
    }

    /// 追加一个子节点，保持插入顺序（朗读顺序）。
    #[must_use]
    pub fn with_child(mut self, child: Self) -> Self {
        self.children.push(child);
        self
    }

    /// 设置状态位（整体替换，不做合并）。
    #[must_use]
    pub fn with_state(mut self, state: A11yState) -> Self {
        self.state = state;
        self
    }

    /// 深度优先查找（含自身）。
    ///
    /// 遍历顺序与 [`Self::flatten`] 完全一致（先序），因此自动化脚本按 id 找到的
    /// 节点与扁平列表中的位置可以互相印证；`id` 重复时返回**先序第一个**，重复本身
    /// 由 [`A11yIssue::DuplicateId`] 报告。
    #[must_use]
    pub fn find(&self, id: &str) -> Option<&Self> {
        if self.id == id {
            return Some(self);
        }
        self.children.iter().find_map(|child| child.find(id))
    }

    /// 收集所有节点的先序扁平列表（含自身）。
    ///
    /// 断言用：可以直接比较 id 序列验证遍历/朗读顺序，不必递归写测试。
    #[must_use]
    pub fn flatten(&self) -> Vec<&Self> {
        let mut nodes = Vec::new();
        self.collect(&mut nodes);
        nodes
    }

    /// 渲染成缩进文本，供自动化读取与人工排查。
    ///
    /// 每行格式：`<indent><role> "<name>" [id=...] [value=...] [state=...]`，
    /// 其中 `[value=...]` 与 `[state=...]` 只在有内容时出现。每行以换行结尾，因此
    /// `describe().lines()` 的行数恰好等于节点数——自动化可以逐行对齐 `flatten()`
    /// 的结果，人工也能一眼看出层级。
    ///
    /// 这是**诊断文本**，不是序列化格式：要结构化数据直接读 [`A11yNode`] 字段。
    #[must_use]
    pub fn describe(&self) -> String {
        let mut out = String::new();
        self.write_line(0, &mut out);
        out
    }

    /// 递归写一行，`depth` 决定缩进层级。
    fn write_line(&self, depth: usize, out: &mut String) {
        for _ in 0..depth {
            out.push_str(INDENT);
        }
        out.push_str(self.role.as_str());
        out.push_str(" \"");
        push_escaped(&self.name, out);
        out.push('"');
        out.push_str(" [id=");
        push_escaped(&self.id, out);
        out.push(']');
        if let Some(value) = &self.value {
            out.push_str(" [value=");
            push_escaped(value, out);
            out.push(']');
        }
        let flags = self.state.flags();
        if !flags.is_empty() {
            out.push_str(" [state=");
            out.push_str(&flags);
            out.push(']');
        }
        out.push('\n');
        for child in &self.children {
            child.write_line(depth + 1, out);
        }
    }

    /// 先序收集：自身 → 子树（保持子节点顺序）。
    fn collect<'a>(&'a self, nodes: &mut Vec<&'a Self>) {
        nodes.push(self);
        for child in &self.children {
            child.collect(nodes);
        }
    }
}

/// 一条无障碍缺陷。
///
/// 缺陷是「问题清单」而不是错误链：一次审计返回全部问题，见 [`audit`]。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum A11yIssue {
    /// 需要名字的角色却没有名字：辅助技术读出来是空停顿。
    #[error("缺少名称: role={role:?} id={id}")]
    MissingName { id: String, role: A11yRole },

    /// 同一 id 出现多次：自动化定位会命中错误节点。
    ///
    /// `count` 是该 id 在整棵树中的出现次数。空 id 不计入此规则——它已被
    /// [`Self::EmptyId`] 报出，把「忘填 id」再算成「重复」只会稀释信号。
    #[error("节点 id 重复: id={id} count={count}")]
    DuplicateId { id: String, count: usize },

    /// 节点没有 id（或只有空白）：无法被自动化定位与回归测试引用。
    #[error("节点 id 为空: role={role:?}")]
    EmptyId { role: A11yRole },

    /// 可聚焦却没有名字：键盘用户 Tab 到一个「什么都不读」的控件。
    #[error("可聚焦节点缺少名称: id={id}")]
    FocusableWithoutName { id: String },

    /// 文本框没有可暴露的当前文本，见 [`has_declared_value`]。
    #[error("文本框没有当前文本: id={id}")]
    TextFieldWithoutValue { id: String },

    /// 可交互控件不可聚焦：鼠标用户能点，键盘用户永远到不了。
    #[error("可交互控件无法用键盘到达: id={id}")]
    UnreachableByKeyboard { id: String },

    /// 同时存在多个焦点：朗读会随实现漂移，用户不知道自己在哪里。
    #[error("同时存在多个焦点: ids={ids:?}")]
    MultipleFocus { ids: Vec<String> },

    /// 进度条缺少可读的百分比，见 [`is_valid_progress`]。
    #[error("进度条缺少 0..=100 的整数值: id={id}")]
    ProgressBarWithoutValue { id: String },

    /// 非开关控件带勾选状态：辅助技术会尝试暴露 Toggle 模式，
    /// 但控件本身没有开关语义，状态永远对不上。
    #[error("非开关控件带有勾选状态: id={id}")]
    CheckedOnNonToggle { id: String },
}

/// 审计一棵无障碍树，返回**全部**问题。
///
/// 不在遇到第一个问题时返回 `Err`：这是给实现者与 CI 用的检查器，一个界面动辄
/// 几十个控件，每次只报一个错意味着修完重跑、来回十几轮；实现者的现实反应会是
/// 关掉检查而不是修完全部。本仓库其他检查器（`rein_plugin_host::package` 的清单
/// 与字节校验）是同一取舍。
///
/// 输出顺序是确定的，便于快照测试：
/// 1. 单节点问题按先序（[`A11yNode::flatten`] 的顺序）；
/// 2. [`A11yIssue::DuplicateId`] 按 id 字典序（用 `BTreeMap` 而不是 `HashMap`，
///    避免输出顺序随哈希种子变化）；
/// 3. [`A11yIssue::MultipleFocus`] 最后，因为它描述的是整棵树而不是某个节点。
///
/// 同一个节点可以同时命中多条规则（例如无名的可聚焦按钮同时是 `MissingName` 与
/// `FocusableWithoutName`）。这是有意的：每条规则对应一种辅助技术行为，合并会丢掉
/// 修复线索。
#[must_use]
pub fn audit(root: &A11yNode) -> Vec<A11yIssue> {
    let nodes = root.flatten();
    let mut issues = Vec::new();
    let mut id_counts: BTreeMap<&str, usize> = BTreeMap::new();
    let mut focused: Vec<String> = Vec::new();

    for node in &nodes {
        // id：空白 id 与空 id 一样无法用于定位，合并处理。
        if node.id.trim().is_empty() {
            issues.push(A11yIssue::EmptyId { role: node.role });
        } else {
            *id_counts.entry(node.id.as_str()).or_insert(0) += 1;
        }

        // name：容器与纯装饰允许无名，见 A11yRole::name_optional。
        if !node.role.name_optional() && node.name.trim().is_empty() {
            issues.push(A11yIssue::MissingName {
                id: node.id.clone(),
                role: node.role,
            });
        }

        // 能聚焦却没名字：与角色无关，任何节点命中都报。
        if node.state.focusable && node.name.trim().is_empty() {
            issues.push(A11yIssue::FocusableWithoutName {
                id: node.id.clone(),
            });
        }

        // 可交互却不可聚焦：鼠标能点、键盘到不了。
        if node.role.is_interactive() && !node.state.focusable {
            issues.push(A11yIssue::UnreachableByKeyboard {
                id: node.id.clone(),
            });
        }

        if node.role == A11yRole::TextField && !has_declared_value(node.value.as_deref()) {
            issues.push(A11yIssue::TextFieldWithoutValue {
                id: node.id.clone(),
            });
        }

        if node.role == A11yRole::ProgressBar && !is_valid_progress(node.value.as_deref()) {
            issues.push(A11yIssue::ProgressBarWithoutValue {
                id: node.id.clone(),
            });
        }

        if node.role != A11yRole::ToggleButton && node.state.checked.is_some() {
            issues.push(A11yIssue::CheckedOnNonToggle {
                id: node.id.clone(),
            });
        }

        if node.state.focused {
            focused.push(node.id.clone());
        }
    }

    for (id, count) in id_counts {
        if count > 1 {
            issues.push(A11yIssue::DuplicateId {
                id: id.to_owned(),
                count,
            });
        }
    }

    // 零个焦点是合法状态（窗口在后台），两个及以上才是缺陷。
    if focused.len() > 1 {
        issues.push(A11yIssue::MultipleFocus { ids: focused });
    }

    issues
}

/// 把窗口放置信息映射成 [`A11yRole::Window`] 节点。
///
/// `name` 用应用名——辅助技术切换窗口时读的就是它。位置、尺寸与呈现模式放进
/// `description` 而不是 `value`：`value` 在 UIA 里是「控件当前值」，窗口没有值，
/// 把 `x,y,w,h` 塞进去会让朗读变成一串数字；`description` 是按需朗读的补充说明，
/// 适合放这类诊断信息。
///
/// 该节点**不带** `focusable`/`focused`：窗口级焦点由真实 Win32/UIA 实现维护，
/// 模型层不预设，避免与子控件的焦点标记互相打架（见 [`A11yIssue::MultipleFocus`]）。
/// 也正因为它是 `Window`，无名豁免与「不可聚焦」都不构成问题。
#[must_use]
pub fn window_node(app_name: &str, placement: &WindowPlacement) -> A11yNode {
    let bounds = placement.bounds;
    let description = format!(
        "route={} x={} y={} w={} h={} mode={} revision={}",
        placement.route,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        placement.mode.as_str(),
        placement.revision,
    );
    A11yNode::new(WINDOW_NODE_ID, A11yRole::Window, app_name).with_description(&description)
}

/// `value` 是否给出了「有内容」的声明。
///
/// `None` 与空白串都算缺失。原因：界面声明通常从 TypeScript/JSON 过来，字段缺省被
/// 序列化成 `""` 是常态，只查 `None` 会让最常见的漏填形式静默通过；而空白串对辅助
/// 技术来说与「没有文本」等价，读出来是空停顿。代价是「用户把输入框清空」这种运行期
/// 合法状态也会被判违规，所以本审计面向**声明阶段**（构建期、快照测试），不适合在
/// 运行期状态上反复调用。真实 UIA 实现里「空输入框」应当暴露为 `value=""` 的
/// `ValuePattern`，而不是省略该属性。
fn has_declared_value(value: Option<&str>) -> bool {
    value.is_some_and(|text| !text.trim().is_empty())
}

/// 进度值必须是 `0..=100` 的裸整数。
///
/// 不接受 `"80%"`：各辅助技术对百分比文本的朗读与本地化不一致（有的读「百分之
/// 八十」，有的连符号一起念），跨端契约要求裸数字，单位由角色本身决定。超出
/// `0..=100`（例如 `"150"`、`"-1"`）同样是违规：朗读一个不可能的进度比不读更糟。
fn is_valid_progress(value: Option<&str>) -> bool {
    value.is_some_and(|text| {
        text.trim()
            .parse::<i64>()
            .is_ok_and(|percent| (0..=100).contains(&percent))
    })
}

/// 把名称/值写进单行文本，转义会破坏「一行一节点」格式的字符。
///
/// [`A11yNode::describe`] 的输出由自动化与人工共用：名称里的换行会把一个节点拆成
/// 两行（与 `flatten()` 的逐行对齐失效），引号会让按 `"` 切分的脚本错位。所以这里
/// 统一转义，而不是放任原始文本。
fn push_escaped(text: &str, out: &mut String) {
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if ch.is_control() => out.push(' '),
            ch => out.push(ch),
        }
    }
}
