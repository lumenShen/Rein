use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use gpui_base::{box_shadow, h_flex, v_flex};
use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _, TitleBar, WindowExt as _,
    button::{Button, ButtonVariants as _},
    checkbox::Checkbox,
    input::{Input, InputEvent, InputState},
    notification::Notification,
    scroll::ScrollableElement as _,
    sidebar::{Sidebar, SidebarCollapsible, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuItem},
};
use gpui_kit::assets::IconName;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Div, Entity, FocusHandle, Focusable as _, Global,
    InteractiveElement as _, IntoElement, KeyBinding, MouseButton, ParentElement as _, Render,
    StatefulInteractiveElement as _, Styled as _, Subscription, WeakEntity, Window,
    WindowAppearance, ScrollHandle, div, px, rgb,
};
use rein_lib::native::{NativeStore, TodaySnapshot};

use crate::pages::sports::{ActiveActivity, active_activity};
use crate::route::{Layout, NavGroup, Route};
use crate::theme::{self, ReinPalette};
use crate::ui;

gpui_kit::actions!(
    rein,
    [
        ToggleInspector,
        ToggleTheme,
        OpenCommandPalette,
        OpenQuickRecord,
        GoBack,
        Quit,
        CommandUp,
        CommandDown,
        CommandOpen,
        CommandClose,
        GoHome,
        GoSports,
        GoAi,
        GoMe,
    ]
);

pub(crate) struct ActionBridge {
    pub(crate) view: WeakEntity<ReinApp>,
}

impl Global for ActionBridge {}

#[derive(Clone)]
enum CommandAction {
    Navigate(Route),
    StartFocus,
    EndFocus,
    ToggleInspector,
    ToggleTheme,
    QuickMeal,
    QuickLedger,
}

#[derive(Clone)]
struct CommandItem {
    id: String,
    group: &'static str,
    label: String,
    subtitle: String,
    keywords: String,
    shortcut: Option<&'static str>,
    icon: IconName,
    action: CommandAction,
}

pub struct ReinApp {
    pub(crate) store: Arc<NativeStore>,
    pub(crate) date: String,
    pub(crate) snapshot: Option<TodaySnapshot>,
    pub(crate) shell_state: serde_json::Value,
    pub(crate) enabled_features: HashSet<String>,
    pub(crate) theme_mode: String,
    pub(crate) loading: bool,
    pub(crate) adding: bool,
    pub(crate) busy_todo: Option<i64>,
    pub(crate) error: Option<String>,
    pub(crate) route: Route,
    pub(crate) history: Vec<(Route, Option<String>)>,
    pub(crate) recent_routes: Vec<Route>,
    pub(crate) route_params: HashMap<Route, String>,
    pub(crate) inspector_open: bool,
    pub(crate) command_open: bool,
    pub(crate) command_needs_focus: bool,
    pub(crate) command_query: String,
    command_index: usize,
    pub(crate) quick_record_open: bool,
    pub(crate) all_menu_open: bool,
    pub(crate) dark: bool,
    pub(crate) palette: ReinPalette,
    pub(crate) todo_input: Entity<InputState>,
    pub(crate) page_data: HashMap<Route, serde_json::Value>,
    route_loading: HashSet<Route>,
    pending_toast: Option<(String, bool)>,
    focus_handle: FocusHandle,
    scroll_handle: ScrollHandle,
    command_input: Entity<InputState>,
    ask_input: Entity<InputState>,
    _input_subscription: Subscription,
    _command_subscription: Subscription,
    _ask_subscription: Subscription,
}

impl ReinApp {
    pub fn new(
        store: Arc<NativeStore>,
        date: String,
        dark: bool,
        theme_mode: String,
        initial_shell: Option<serde_json::Value>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus_handle = cx.focus_handle();
        let todo_input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("添加今天的待办，回车保存")
                .default_value("")
        });
        let subscription = cx.subscribe_in(&todo_input, window, |this, _, event, window, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                this.submit_todo(window, cx);
            }
        });
        let command_input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("搜索页面或动作…")
                .default_value("")
        });
        let command_subscription = cx.subscribe_in(
            &command_input,
            window,
            |this, state, event: &InputEvent, window, cx| {
                if matches!(event, InputEvent::Change) {
                    this.command_query = state.read(cx).value().to_string();
                    this.command_index = 0;
                    cx.notify();
                } else if matches!(event, InputEvent::PressEnter { .. }) {
                    this.open_command(window, cx);
                }
            },
        );
        let ask_input = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("向 AI 提问…")
                .default_value("")
        });
        let ask_subscription =
            cx.subscribe_in(&ask_input, window, |this, _, event, window, cx| {
                if matches!(event, InputEvent::PressEnter { .. }) {
                    this.submit_inspector_ask(window, cx);
                }
            });

        let shell_state = initial_shell.unwrap_or_else(|| serde_json::json!({}));
        let enabled_features = parse_enabled_features(&shell_state);

        Self {
            store,
            date,
            snapshot: None,
            shell_state,
            enabled_features,
            theme_mode,
            loading: true,
            adding: false,
            busy_todo: None,
            error: None,
            route: Route::Home,
            history: Vec::new(),
            recent_routes: Vec::new(),
            route_params: HashMap::new(),
            inspector_open: true,
            command_open: false,
            command_needs_focus: false,
            command_query: String::new(),
            command_index: 0,
            quick_record_open: false,
            all_menu_open: false,
            dark,
            palette: theme::palette(dark),
            todo_input,
            page_data: HashMap::new(),
            route_loading: HashSet::new(),
            pending_toast: None,
            focus_handle,
            scroll_handle: ScrollHandle::new(),
            command_input,
            ask_input,
            _input_subscription: subscription,
            _command_subscription: command_subscription,
            _ask_subscription: ask_subscription,
        }
    }

    pub(crate) fn bind_keys(cx: &mut App) {
        cx.bind_keys([
            KeyBinding::new("ctrl-i", ToggleInspector, None),
            KeyBinding::new("ctrl-shift-l", ToggleTheme, None),
            KeyBinding::new("ctrl-k", OpenCommandPalette, None),
            KeyBinding::new("ctrl-n", OpenQuickRecord, None),
            KeyBinding::new("alt-left", GoBack, None),
            KeyBinding::new("alt-f4", Quit, None),
            KeyBinding::new("up", CommandUp, Some("CommandPalette")),
            KeyBinding::new("down", CommandDown, Some("CommandPalette")),
            KeyBinding::new("return", CommandOpen, Some("CommandPalette")),
            KeyBinding::new("escape", CommandClose, None),
            KeyBinding::new("ctrl-1", GoHome, None),
            KeyBinding::new("ctrl-2", GoSports, None),
            KeyBinding::new("ctrl-3", GoAi, None),
            KeyBinding::new("ctrl-4", GoMe, None),
        ]);
        cx.on_action(|_: &ToggleInspector, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    this.inspector_open = !this.inspector_open;
                    cx.notify();
                });
            }
        });
        cx.on_action(|_: &ToggleTheme, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.toggle_theme(cx));
            }
        });
        cx.on_action(|_: &OpenCommandPalette, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    this.open_command_palette(cx);
                });
            }
        });
        cx.on_action(|_: &OpenQuickRecord, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    this.quick_record_open = !this.quick_record_open;
                    this.command_open = false;
                    this.all_menu_open = false;
                    cx.notify();
                });
            }
        });
        cx.on_action(|_: &GoBack, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.back(cx));
            }
        });
        cx.on_action(|_: &CommandUp, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    if this.command_open {
                        let count = this.command_items().len();
                        if count > 0 {
                            this.command_index = (this.command_index + count - 1) % count;
                            cx.notify();
                        }
                    }
                });
            }
        });
        cx.on_action(|_: &CommandDown, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    if this.command_open {
                        let count = this.command_items().len();
                        if count > 0 {
                            this.command_index = (this.command_index + 1) % count;
                            cx.notify();
                        }
                    }
                });
            }
        });
        cx.on_action(|_: &CommandOpen, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.open_command_without_window(cx));
            }
        });
        cx.on_action(|_: &CommandClose, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| {
                    if this.command_open || this.quick_record_open || this.all_menu_open {
                        this.command_open = false;
                        this.quick_record_open = false;
                        this.all_menu_open = false;
                        this.command_query.clear();
                        cx.notify();
                    }
                });
            }
        });
        cx.on_action(|_: &GoHome, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.navigate(Route::Home, cx));
            }
        });
        cx.on_action(|_: &GoSports, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.navigate(Route::Sports, cx));
            }
        });
        cx.on_action(|_: &GoAi, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.navigate(Route::Ai, cx));
            }
        });
        cx.on_action(|_: &GoMe, cx| {
            let view = cx
                .try_global::<ActionBridge>()
                .map(|bridge| bridge.view.clone());
            if let Some(view) = view {
                let _ = view.update(cx, |this, cx| this.navigate(Route::Me, cx));
            }
        });
        cx.on_action(|_: &Quit, cx| cx.quit());
    }

    pub(crate) fn is_feature_enabled(&self, feature: &str) -> bool {
        self.enabled_features.contains(feature)
    }

    pub(crate) fn is_route_allowed(&self, route: Route) -> bool {
        route
            .owner_feature()
            .is_none_or(|feature| self.is_feature_enabled(feature))
    }

    fn open_command_palette(&mut self, cx: &mut Context<Self>) {
        self.command_open = !self.command_open;
        if self.command_open {
            self.quick_record_open = false;
            self.all_menu_open = false;
            self.command_query.clear();
            self.command_index = 0;
            self.command_needs_focus = true;
        }
        cx.notify();
    }

    fn remember_route(&mut self, route: Route) {
        if route.layout() == Layout::Fullscreen || route == Route::AiKnowledgeFiles {
            return;
        }
        self.recent_routes.retain(|item| *item != route);
        self.recent_routes.insert(0, route);
        self.recent_routes.truncate(5);
    }

    fn command_items(&self) -> Vec<CommandItem> {
        let query = self.command_query.trim().to_lowercase();
        let mut items = Vec::new();

        // 1. 最近访问
        for route in &self.recent_routes {
            if *route != self.route && self.is_route_allowed(*route) {
                items.push(CommandItem {
                    id: format!("recent:{}", route.path()),
                    group: "最近",
                    label: route.title().to_string(),
                    subtitle: route.command_group().to_string(),
                    keywords: format!("{} {}", route.path(), route.keywords()),
                    shortcut: route.primary_shortcut(),
                    icon: route.icon(),
                    action: CommandAction::Navigate(*route),
                });
            }
        }

        // 2. 全局动作（与 CommandPalette.vue 一致）
        items.push(CommandItem {
            id: "act:ai".into(),
            group: "动作",
            label: "问 AI 一句话".into(),
            subtitle: "打开对话".into(),
            keywords: "ai chat 助手 对话".into(),
            shortcut: Some("ctrl-3"),
            icon: IconName::Sparkles,
            action: CommandAction::Navigate(Route::Ai),
        });
        if self.is_feature_enabled("nutrition") {
            items.push(CommandItem {
                id: "act:food".into(),
                group: "动作",
                label: "记饮食".into(),
                subtitle: "快速记录一餐".into(),
                keywords: "饮食 热量 吃饭 food meal".into(),
                shortcut: None,
                icon: IconName::Utensils,
                action: CommandAction::QuickMeal,
            });
        }
        if self.is_feature_enabled("ledger") {
            items.push(CommandItem {
                id: "act:ledger".into(),
                group: "动作",
                label: "记一笔账".into(),
                subtitle: "记账".into(),
                keywords: "记账 支出 收入 账本 ledger".into(),
                shortcut: None,
                icon: IconName::Wallet,
                action: CommandAction::QuickLedger,
            });
        }
        items.push(CommandItem {
            id: "act:todo".into(),
            group: "动作",
            label: "添加待办".into(),
            subtitle: "全部待办".into(),
            keywords: "任务 todo 日程".into(),
            shortcut: None,
            icon: IconName::ListTodo,
            action: CommandAction::Navigate(Route::Todos),
        });
        if self.is_feature_enabled("focus") {
            let mins = crate::pages::sports::focus_minutes_setting();
            items.push(CommandItem {
                id: "act:focus".into(),
                group: "动作",
                label: "开始专注".into(),
                subtitle: format!("番茄钟 · {mins} 分钟"),
                keywords: "番茄 pomodoro 专注 计时".into(),
                shortcut: None,
                icon: IconName::Timer,
                action: CommandAction::StartFocus,
            });
            if crate::pages::sports::is_focus_active() {
                items.push(CommandItem {
                    id: "act:focus-end".into(),
                    group: "动作",
                    label: "结束本轮专注".into(),
                    subtitle: "保存这一轮".into(),
                    keywords: "番茄 pomodoro 结束".into(),
                    shortcut: None,
                    icon: IconName::Square,
                    action: CommandAction::EndFocus,
                });
            }
        }
        items.push(CommandItem {
            id: "act:inspector".into(),
            group: "动作",
            label: "显示 / 隐藏信息栏".into(),
            subtitle: "右侧面板".into(),
            keywords: "信息栏 侧边栏 inspector".into(),
            shortcut: Some("ctrl-i"),
            icon: IconName::PanelRight,
            action: CommandAction::ToggleInspector,
        });
        items.push(CommandItem {
            id: "act:theme".into(),
            group: "动作",
            label: if self.dark {
                "切换到浅色模式".into()
            } else {
                "切换到深色模式".into()
            },
            subtitle: "外观主题".into(),
            keywords: "主题 暗色 亮色 dark light theme".into(),
            shortcut: Some("ctrl-shift-l"),
            icon: if self.dark {
                IconName::Sun
            } else {
                IconName::Moon
            },
            action: CommandAction::ToggleTheme,
        });
        items.push(CommandItem {
            id: "act:features".into(),
            group: "动作",
            label: "打开或关闭功能".into(),
            subtitle: "功能模块开关".into(),
            keywords: "插件 模块 开关 features".into(),
            shortcut: None,
            icon: IconName::ToggleLeft,
            action: CommandAction::Navigate(Route::SettingsFeatures),
        });
        if self.is_feature_enabled("sync") {
            items.push(CommandItem {
                id: "act:sync".into(),
                group: "动作",
                label: "设备同步".into(),
                subtitle: "端到端加密同步".into(),
                keywords: "设备 同步 sync".into(),
                shortcut: None,
                icon: IconName::MonitorSmartphone,
                action: CommandAction::Navigate(Route::SettingsSync),
            });
        }
        items.push(CommandItem {
            id: "act:update".into(),
            group: "动作",
            label: "检查软件更新".into(),
            subtitle: "版本与更新通道".into(),
            keywords: "更新 版本 update".into(),
            shortcut: None,
            icon: IconName::RefreshCw,
            action: CommandAction::Navigate(Route::SettingsUpdate),
        });
        if self.is_feature_enabled("campus") {
            items.push(CommandItem {
                id: "act:schedule".into(),
                group: "动作",
                label: "打开我的课表".into(),
                subtitle: "本周课程".into(),
                keywords: "课程表 上课 课表 campus".into(),
                shortcut: None,
                icon: IconName::CalendarDays,
                action: CommandAction::Navigate(Route::CampusSchedule),
            });
        }

        // 3. 页面路由（排除最近已置顶项、全屏页、别名页、已关闭模块）
        let recent_set: HashSet<Route> = self.recent_routes.iter().copied().collect();
        for route in Route::ALL {
            if route.layout() == Layout::Fullscreen
                || route == Route::AiKnowledgeFiles
                || !self.is_route_allowed(route)
                || (query.is_empty() && recent_set.contains(&route) && route != self.route)
            {
                continue;
            }
            items.push(CommandItem {
                id: format!("route:{}", route.path()),
                group: route.command_group(),
                label: route.title().to_string(),
                subtitle: String::new(),
                keywords: format!("{} {}", route.path(), route.keywords()),
                shortcut: route.primary_shortcut(),
                icon: route.icon(),
                action: CommandAction::Navigate(route),
            });
        }

        if query.is_empty() {
            items
        } else {
            items
                .into_iter()
                .filter(|item| {
                    item.label.to_lowercase().contains(&query)
                        || item.subtitle.to_lowercase().contains(&query)
                        || item.keywords.to_lowercase().contains(&query)
                        || item.group.to_lowercase().contains(&query)
                })
                .collect()
        }
    }

    fn execute_command(&mut self, item: &CommandItem, window: Option<&mut Window>, cx: &mut Context<Self>) {
        self.command_open = false;
        self.command_query.clear();
        if let Some(window) = window {
            self.command_input.update(cx, |input, cx| {
                input.set_value("", window, cx);
            });
        }
        match &item.action {
            CommandAction::Navigate(route) => self.navigate(*route, cx),
            CommandAction::StartFocus => {
                crate::pages::sports::start_focus_from_command(cx);
                self.navigate(Route::Focus, cx);
            }
            CommandAction::EndFocus => {
                crate::pages::sports::end_focus_from_command(self, cx);
                self.pending_toast = Some(("本轮专注已保存".into(), false));
                cx.notify();
            }
            CommandAction::ToggleInspector => {
                self.inspector_open = !self.inspector_open;
                cx.notify();
            }
            CommandAction::ToggleTheme => {
                self.toggle_theme(cx);
            }
            CommandAction::QuickMeal => {
                self.navigate(Route::Home, cx);
                crate::pages::home::open_meal_quick_add(cx);
            }
            CommandAction::QuickLedger => {
                crate::pages::ledger::open_new_entry();
                self.navigate(Route::Ledger, cx);
            }
        }
    }

    fn open_command(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let items = self.command_items();
        if let Some(item) = items.get(self.command_index.min(items.len().saturating_sub(1))) {
            let item = item.clone();
            self.execute_command(&item, Some(window), cx);
        }
    }

    fn open_command_without_window(&mut self, cx: &mut Context<Self>) {
        let items = self.command_items();
        if let Some(item) = items.get(self.command_index.min(items.len().saturating_sub(1))) {
            let item = item.clone();
            self.execute_command(&item, None, cx);
        }
    }

    pub(crate) fn navigate(&mut self, route: Route, cx: &mut Context<Self>) {
        if !self.is_route_allowed(route) {
            let name = route.owner_feature_name().unwrap_or("该模块");
            self.pending_toast = Some((format!("「{name}」已关闭：设置 › 打开或关闭功能"), true));
            if self.route != Route::Home {
                self.route = Route::Home;
            }
            self.command_open = false;
            self.quick_record_open = false;
            self.all_menu_open = false;
            cx.notify();
            return;
        }
        if route == self.route {
            self.command_open = false;
            self.quick_record_open = false;
            self.all_menu_open = false;
            cx.notify();
            return;
        }
        let previous = self.route;
        self.remember_route(previous);
        self.history
            .push((previous, self.route_params.get(&previous).cloned()));
        self.route = route;
        self.route_params.remove(&route);
        self.scroll_handle.scroll_to_top_of_item(0);
        self.command_open = false;
        self.quick_record_open = false;
        self.all_menu_open = false;
        self.command_query.clear();
        self.error = None;
        self.load_route_data(cx);
        self.load_shell_state(cx);
        cx.notify();
    }

    pub(crate) fn back(&mut self, cx: &mut Context<Self>) {
        if let Some((route, param)) = self.history.pop() {
            if self.is_route_allowed(route) {
                self.route = route;
                if let Some(param) = param {
                    self.route_params.insert(route, param);
                } else {
                    self.route_params.remove(&route);
                }
            } else {
                self.route = Route::Home;
                self.route_params.clear();
            }
        } else {
            self.route = Route::Home;
            self.route_params.clear();
        }
        self.command_open = false;
        self.quick_record_open = false;
        self.all_menu_open = false;
        self.error = None;
        self.scroll_handle.scroll_to_top_of_item(0);
        self.load_route_data(cx);
        cx.notify();
    }

    pub(crate) fn load_shell_state(&mut self, cx: &mut Context<Self>) {
        let store = self.store.clone();
        let date = self.date.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.shell_state(&date) })
                .await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(state) = result {
                    this.enabled_features = parse_enabled_features(&state);
                    if let Some(motion) = state["appearance"]["motion"].as_str() {
                        theme::apply_motion(motion, cx);
                    }
                    this.shell_state = state;
                    if !this.is_route_allowed(this.route) {
                        this.route = Route::Home;
                    }
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub(crate) fn refresh_route_data(&mut self, cx: &mut Context<Self>) {
        self.page_data.remove(&self.route);
        self.load_route_data(cx);
    }

    pub(crate) fn load_route_data(&mut self, cx: &mut Context<Self>) {
        if self.page_data.contains_key(&self.route) || self.route_loading.contains(&self.route) {
            return;
        }
        self.route_loading.insert(self.route);
        let store = self.store.clone();
        let date = self.date.clone();
        let path = self.route.path().to_string();
        let route = self.route;
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.route_data(&path, &date) })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.route_loading.remove(&route);
                match result {
                    Ok(data) => {
                        this.page_data.insert(route, data);
                    }
                    Err(error) => this.error = Some(error.to_string()),
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(crate) fn load_today(&mut self, cx: &mut Context<Self>) {
        self.loading = self.snapshot.is_none();
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let date = self.date.clone();
        cx.spawn(async move |this, cx| {
            let result = cx.background_spawn(async move { store.today(&date) }).await;
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                match result {
                    Ok(snapshot) => this.snapshot = Some(snapshot),
                    Err(error) => this.error = Some(error.to_string()),
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(crate) fn submit_todo(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.adding {
            return;
        }
        let title = self.todo_input.read(cx).value().to_string();
        let title = title.trim().to_string();
        if title.is_empty() {
            self.pending_toast = Some(("待办标题不能为空".into(), true));
            cx.notify();
            return;
        }
        self.todo_input.update(cx, |input, cx| {
            input.set_value("", window, cx);
        });
        self.adding = true;
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        let date = self.date.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.create_todo(title, date) })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.adding = false;
                match result {
                    Ok(_) => {
                        this.quick_record_open = false;
                        this.pending_toast = Some(("已添加到今日待办".into(), false));
                        this.page_data.remove(&Route::Home);
                        this.page_data.remove(&Route::Todos);
                        this.load_today(cx);
                    }
                    Err(error) => {
                        this.pending_toast = Some((error.to_string(), true));
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    pub(crate) fn set_todo_done(&mut self, id: i64, done: bool, cx: &mut Context<Self>) {
        if self.busy_todo.is_some() {
            return;
        }
        if let Some(snapshot) = self.snapshot.as_mut() {
            if let Some(todo) = snapshot.todos.iter_mut().find(|todo| todo.id == id) {
                todo.status = if done { "done" } else { "todo" }.to_string();
            }
        }
        self.busy_todo = Some(id);
        self.error = None;
        cx.notify();
        let store = self.store.clone();
        cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { store.set_todo_done(id, done) })
                .await;
            let _ = this.update(cx, |this, cx| {
                this.busy_todo = None;
                match result {
                    Ok(_) => {
                        this.page_data.remove(&Route::Home);
                        this.page_data.remove(&Route::Todos);
                        this.load_today(cx);
                    }
                    Err(error) => {
                        this.load_today(cx);
                        this.pending_toast = Some((error.to_string(), true));
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    pub(crate) fn set_theme_mode(&mut self, mode: &str, cx: &mut Context<Self>) {
        self.theme_mode = mode.to_string();
        let system_dark = matches!(cx.window_appearance(), WindowAppearance::Dark);
        self.dark = match mode {
            "dark" => true,
            "light" => false,
            _ => system_dark,
        };
        self.palette = theme::palette(self.dark);
        theme::apply(self.dark, cx);
        let store = self.store.clone();
        let mode_owned = self.theme_mode.clone();
        cx.background_spawn(async move {
            let _ = store.settings_set_theme(mode_owned);
        })
        .detach();
        cx.notify();
    }

    pub(crate) fn toggle_theme(&mut self, cx: &mut Context<Self>) {
        let next = if self.dark { "light" } else { "dark" };
        self.set_theme_mode(next, cx);
    }

    fn submit_inspector_ask(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let prompt = self.ask_input.read(cx).value().trim().to_string();
        if prompt.is_empty() {
            return;
        }
        self.ask_input.update(cx, |state, cx| {
            state.set_value("", window, cx);
        });
        self.ask_ai_prompt(prompt, window, cx);
    }

    fn ask_ai_prompt(&mut self, prompt: String, window: &mut Window, cx: &mut Context<Self>) {
        self.navigate(Route::Ai, cx);
        crate::pages::ai::ask_prompt(self, prompt, window, cx);
    }

    fn render_titlebar(&mut self, cx: &mut Context<Self>) -> impl IntoElement {
        let mut left = h_flex()
            .items_center()
            .gap_1()
            .child(
                Button::new("titlebar-brand")
                    .ghost()
                    .small()
                    .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::Home, cx)))
                    .child(
                        h_flex()
                            .items_center()
                            .gap_2()
                            .child(
                                div()
                                    .w(px(8.))
                                    .h(px(8.))
                                    .rounded_full()
                                    .bg(rgb(self.palette.primary)),
                            )
                            .child(
                                div()
                                    .text_size(px(13.))
                                    .font_weight(gpui_kit::FontWeight::BOLD)
                                    .text_color(rgb(self.palette.foreground))
                                    .child("Rein"),
                            ),
                    ),
            );

        if self.is_feature_enabled("focus") {
            left = left.child(
                Button::new("topbar-focus")
                    .ghost()
                    .small()
                    .icon(IconName::Timer)
                    .label("专注")
                    .selected(crate::pages::sports::is_focus_active())
                    .on_click(cx.listener(|this, _, _, cx| {
                        if crate::pages::sports::is_focus_active() {
                            crate::pages::sports::toggle_active_activity(cx);
                        } else {
                            crate::pages::sports::start_focus_from_command(cx);
                        }
                    })),
            );
        }
        if self.is_feature_enabled("record") {
            left = left.child(
                Button::new("topbar-record")
                    .ghost()
                    .small()
                    .icon(IconName::AudioLines)
                    .label("录音")
                    .selected(self.route == Route::Record)
                    .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::Record, cx))),
            );
        }
        if self.is_feature_enabled("voice") {
            left = left.child(
                Button::new("topbar-voice")
                    .ghost()
                    .small()
                    .icon(IconName::Mic)
                    .label("语音")
                    .selected(self.route == Route::VoiceLayouts)
                    .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::VoiceLayouts, cx))),
            );
        }

        let mut right = h_flex().items_center().gap_1().mr_2();
        let mut cmd_btn = Button::new("titlebar-command")
            .ghost()
            .small()
            .icon(IconName::Search)
            .tooltip("命令面板 (Ctrl+K)")
            .on_click(cx.listener(|this, _, _, cx| this.open_command_palette(cx)));
        if let Some(kbd) = ui::kbd_hint("ctrl-k") {
            cmd_btn = cmd_btn.child(kbd);
        }
        right = right
            .child(cmd_btn)
            .child(
                Button::new("titlebar-theme")
                    .ghost()
                    .small()
                    .icon(if self.dark {
                        IconName::Sun
                    } else {
                        IconName::Moon
                    })
                    .tooltip("切换深浅外观 (Ctrl+Shift+L)")
                    .on_click(cx.listener(|this, _, _, cx| this.toggle_theme(cx))),
            )
            .child(
                Button::new("titlebar-inspector")
                    .ghost()
                    .small()
                    .icon(IconName::PanelRight)
                    .selected(self.inspector_open)
                    .tooltip("显示或隐藏信息栏 (Ctrl+I)")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.inspector_open = !this.inspector_open;
                        cx.notify();
                    })),
            );

        TitleBar::new().child(
            h_flex()
                .flex_1()
                .items_center()
                .justify_between()
                .child(left)
                .child(right),
        )
    }

    fn render_sidebar(&mut self, cx: &mut Context<Self>) -> Sidebar<SidebarMenu> {
        let mut nav_items = Vec::with_capacity(8);
        for group in NavGroup::ALL {
            if matches!(group, NavGroup::Me | NavGroup::Settings) {
                continue;
            }
            if let Some(feature) = group.feature_id() {
                if !self.is_feature_enabled(feature) {
                    continue;
                }
            }
            nav_items.push(
                SidebarMenuItem::new(group.label())
                    .icon(group.route().icon())
                    .active(self.route.nav_group() == Some(group))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.navigate(group.route(), cx);
                        window.focus(&this.focus_handle, cx);
                    })),
            );
        }

        Sidebar::new("rein-navigation")
            .collapsible(SidebarCollapsible::None)
            .w(px(136.))
            .header(
                SidebarHeader::new().child(
                    Button::new("quick-record")
                        .primary()
                        .small()
                        .w_full()
                        .icon(IconName::Plus)
                        .label("快速记录")
                        .tooltip("快速记录 (Ctrl+N)")
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.quick_record_open = true;
                            this.command_open = false;
                            this.all_menu_open = false;
                            cx.notify();
                        })),
                ),
            )
            .child(SidebarMenu::new().children(nav_items))
            .footer(
                SidebarFooter::new().child(
                    v_flex()
                        .gap_1()
                        .child(
                            Button::new("rail-command")
                                .ghost()
                                .small()
                                .w_full()
                                .icon(IconName::Search)
                                .label("命令")
                                .tooltip("命令面板 (Ctrl+K)")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.open_command_palette(cx);
                                })),
                        )
                        .child(
                            Button::new("rail-inspector")
                                .ghost()
                                .small()
                                .w_full()
                                .icon(IconName::PanelRight)
                                .label("信息栏")
                                .selected(self.inspector_open)
                                .tooltip("显示或隐藏信息栏 (Ctrl+I)")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.inspector_open = !this.inspector_open;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("rail-me")
                                .ghost()
                                .small()
                                .w_full()
                                .icon(IconName::User)
                                .label("关于你")
                                .selected(self.route.nav_group() == Some(NavGroup::Me))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.navigate(Route::Me, cx);
                                })),
                        )
                        .child(
                            Button::new("rail-all")
                                .ghost()
                                .small()
                                .w_full()
                                .icon(IconName::LayoutGrid)
                                .label("全部")
                                .selected(self.all_menu_open)
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.all_menu_open = !this.all_menu_open;
                                    this.command_open = false;
                                    this.quick_record_open = false;
                                    cx.notify();
                                })),
                        )
                        .child(
                            Button::new("rail-settings")
                                .ghost()
                                .small()
                                .w_full()
                                .icon(IconName::Settings)
                                .label("设置")
                                .selected(self.route.nav_group() == Some(NavGroup::Settings))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.navigate(Route::Settings, cx);
                                })),
                        ),
                ),
            )
    }

    fn render_shell(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        if let Some((message, is_warning)) = self.pending_toast.take() {
            let note = if is_warning {
                Notification::warning(message)
            } else {
                Notification::success(message)
            };
            window.push_notification(note, cx);
        }

        if self.command_open && self.command_needs_focus {
            self.command_needs_focus = false;
            let handle = self.command_input.focus_handle(cx);
            window.focus(&handle, cx);
        }

        if self.route.layout() == Layout::Fullscreen {
            return v_flex()
                .size_full()
                .track_focus(&self.focus_handle)
                .bg(rgb(self.palette.background))
                .text_color(rgb(self.palette.foreground))
                .child(self.render_titlebar(cx))
                .child(
                    div()
                        .id("rein-fullscreen-content")
                        .flex_1()
                        .min_h_0()
                        .track_scroll(&self.scroll_handle)
                        .overflow_y_scrollbar()
                        .child(crate::pages::render(self.route, self, window, cx)),
                )
                .into_any_element();
        }

        let max_width = match self.route.layout() {
            Layout::Wide => px(1240.),
            _ => px(1040.),
        };

        let content = div()
            .id("rein-content")
            .flex_1()
            .min_w_0()
            .min_h_0()
            .track_scroll(&self.scroll_handle)
            .overflow_y_scrollbar()
            .bg(rgb(self.palette.background))
            .child(
                v_flex().items_center().px_8().py_7().pb_20().child(
                    v_flex()
                        .gap_6()
                        .w_full()
                        .max_w(max_width)
                        .child(crate::pages::render(self.route, self, window, cx)),
                ),
            );

        let mut center_pane = div().relative().flex_1().min_w_0().min_h_0().flex().child(content);
        if let Some(activity) = self.visible_floating_activity() {
            center_pane = center_pane.child(self.render_floating_activity_bar(activity, cx));
        }

        let mut workspace = h_flex()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .child(self.render_sidebar(cx))
            .child(center_pane);
        if self.inspector_open {
            workspace = workspace.child(self.render_inspector(window, cx));
        }

        let mut root = v_flex()
            .size_full()
            .relative()
            .track_focus(&self.focus_handle)
            .bg(rgb(self.palette.background))
            .text_color(rgb(self.palette.foreground))
            .child(self.render_titlebar(cx))
            .child(workspace);

        if self.command_open {
            root = root.child(self.render_command_palette(window, cx));
        }
        if self.quick_record_open {
            root = root.child(self.render_quick_record_modal(window, cx));
        }
        if self.all_menu_open {
            root = root.child(self.render_all_menu_modal(cx));
        }
        root.into_any_element()
    }

    fn visible_floating_activity(&self) -> Option<ActiveActivity> {
        let activity = active_activity()?;
        if activity.target_route == self.route {
            return None;
        }
        if activity.kind == "focus" && !self.is_feature_enabled("focus") {
            return None;
        }
        if (activity.kind == "run" || activity.kind == "course")
            && !self.is_feature_enabled("sports")
        {
            return None;
        }
        Some(activity)
    }

    fn render_floating_activity_bar(
        &self,
        activity: ActiveActivity,
        cx: &mut Context<Self>,
    ) -> Div {
        let accent = match activity.kind {
            "focus" => self.palette.focus,
            _ => self.palette.sports,
        };
        let icon = match activity.kind {
            "focus" => IconName::Timer,
            "run" => IconName::Footprints,
            _ => IconName::Dumbbell,
        };
        let target = activity.target_route;
        let shadow = box_shadow(0., 8., 28., 0., rgb(0x000000).alpha(0.22).into());
        div()
            .absolute()
            .bottom_5()
            .left_0()
            .right_0()
            .flex()
            .justify_center()
            .child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .px_4()
                    .py_2()
                    .rounded_full()
                    .border_1()
                    .border_color(rgb(accent).alpha(0.35))
                    .bg(rgb(self.palette.surface))
                    .shadow(vec![shadow])
                    .child(
                        div()
                            .w(px(8.))
                            .h(px(8.))
                            .rounded_full()
                            .bg(rgb(if activity.paused {
                                self.palette.warning
                            } else {
                                accent
                            })),
                    )
                    .child(Icon::new(icon).small().text_color(rgb(accent)))
                    .child(
                        div()
                            .text_size(px(13.))
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child(activity.title),
                    )
                    .child(
                        div()
                            .text_size(px(14.))
                            .font_weight(gpui_kit::FontWeight::BOLD)
                            .text_color(rgb(accent))
                            .child(activity.timer),
                    )
                    .child(
                        Button::new("float-activity-toggle")
                            .ghost()
                            .small()
                            .icon(if activity.paused {
                                IconName::Play
                            } else {
                                IconName::Pause
                            })
                            .label(if activity.paused { "继续" } else { "暂停" })
                            .on_click(cx.listener(|_, _, _, cx| {
                                crate::pages::sports::toggle_active_activity(cx);
                            })),
                    )
                    .child(
                        Button::new("float-activity-open")
                            .primary()
                            .small()
                            .label("返回")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.navigate(target, cx);
                            })),
                    ),
            )
    }

    fn render_quick_record_modal(
        &mut self,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let palette = self.palette;
        let shadow = box_shadow(0., 16., 48., 0., rgb(0x000000).alpha(0.28).into());
        let mut grid = div().grid().grid_cols(2).gap_3();

        if self.is_feature_enabled("nutrition") {
            grid = grid.child(self.quick_record_tile(
                "qr-food",
                "记饮食",
                "快速记录一餐与热量",
                IconName::Utensils,
                palette.nutrition,
                cx.listener(|this, _, _, cx| {
                    this.quick_record_open = false;
                    this.navigate(Route::Home, cx);
                    crate::pages::home::open_meal_quick_add(cx);
                }),
            ));
        }
        grid = grid.child(self.quick_record_tile(
            "qr-todo",
            "全部待办",
            "安排日程与重复待办",
            IconName::ListTodo,
            palette.todo,
            cx.listener(|this, _, _, cx| {
                this.quick_record_open = false;
                this.navigate(Route::Todos, cx);
            }),
        ));
        if self.is_feature_enabled("sports") {
            grid = grid.child(self.quick_record_tile(
                "qr-workout",
                "记运动",
                "补录一次跑步或训练",
                IconName::Dumbbell,
                palette.sports,
                cx.listener(|this, _, _, cx| {
                    this.quick_record_open = false;
                    crate::pages::sports::open_manual_workout_from_quick_record();
                    this.navigate(Route::Sports, cx);
                }),
            ));
        }
        if self.is_feature_enabled("ledger") {
            grid = grid.child(self.quick_record_tile(
                "qr-ledger",
                "记一笔账",
                "记录支出或收入流水",
                IconName::Wallet,
                palette.ledger,
                cx.listener(|this, _, _, cx| {
                    this.quick_record_open = false;
                    crate::pages::ledger::open_new_entry();
                    this.navigate(Route::Ledger, cx);
                }),
            ));
        }

        div()
            .id("quick-record-backdrop")
            .absolute()
            .top_0()
            .left_0()
            .size_full()
            .flex()
            .items_start()
            .justify_center()
            .pt_32()
            .bg(rgb(0x000000).alpha(0.32))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.quick_record_open = false;
                    cx.notify();
                }),
            )
            .child(
                v_flex()
                    .w(px(520.))
                    .p_5()
                    .gap_4()
                    .rounded(px(20.))
                    .border_1()
                    .border_color(rgb(palette.border).alpha(palette.border_alpha))
                    .bg(rgb(palette.surface))
                    .shadow(vec![shadow])
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .child(
                                v_flex()
                                    .gap_0p5()
                                    .child(
                                        div()
                                            .text_size(px(17.))
                                            .font_weight(gpui_kit::FontWeight::BOLD)
                                            .child("快速记录"),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(12.))
                                            .text_color(rgb(palette.muted_foreground))
                                            .child("选一项立即记下，或直接回车加一条今日待办"),
                                    ),
                            )
                            .child(
                                Button::new("qr-close")
                                    .ghost()
                                    .small()
                                    .icon(IconName::X)
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.quick_record_open = false;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(grid)
                    .child(ui::divider(palette))
                    .child(
                        h_flex()
                            .items_center()
                            .gap_2()
                            .child(
                                Input::new(&self.todo_input)
                                    .cleanable(true)
                                    .prefix(IconName::ListTodo),
                            )
                            .child(
                                Button::new("qr-todo-submit")
                                    .primary()
                                    .label("添加")
                                    .disabled(self.adding)
                                    .on_click(cx.listener(|this, _, window, cx| {
                                        this.submit_todo(window, cx);
                                    })),
                            ),
                    ),
            )
            .into_any_element()
    }

    fn quick_record_tile(
        &self,
        id: &'static str,
        title: &'static str,
        hint: &'static str,
        icon: IconName,
        accent: u32,
        on_click: impl Fn(&gpui_kit::ClickEvent, &mut Window, &mut App) + 'static,
    ) -> AnyElement {
        let palette = self.palette;
        div()
            .id(id)
            .p_3()
            .rounded(px(14.))
            .border_1()
            .border_color(rgb(palette.border).alpha(palette.border_alpha))
            .bg(rgb(palette.surface_secondary))
            .hover(|this| this.bg(rgb(palette.surface_tertiary)))
            .cursor_pointer()
            .on_click(on_click)
            .child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .w(px(40.))
                            .h(px(40.))
                            .rounded_full()
                            .bg(rgb(accent).alpha(0.14))
                            .text_color(rgb(accent))
                            .flex()
                            .items_center()
                            .justify_center()
                            .flex_none()
                            .child(Icon::new(icon)),
                    )
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w_0()
                            .gap_0p5()
                            .child(
                                div()
                                    .text_size(px(14.))
                                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                    .child(title),
                            )
                            .child(
                                div()
                                    .text_size(px(12.))
                                    .text_color(rgb(palette.muted_foreground))
                                    .child(hint),
                            ),
                    ),
            )
            .into_any_element()
    }

    fn render_all_menu_modal(&self, cx: &mut Context<Self>) -> AnyElement {
        let palette = self.palette;
        let shadow = box_shadow(0., 16., 48., 0., rgb(0x000000).alpha(0.28).into());
        let groups: [(&str, &[Route]); 5] = [
            ("日常与效率", &[Route::Home, Route::Todos, Route::Focus, Route::Record]),
            (
                "健康与运动",
                &[
                    Route::Nutrition,
                    Route::NutritionFoods,
                    Route::NutritionRecipes,
                    Route::Program,
                    Route::Sports,
                    Route::SportsPlans,
                    Route::SportsExercises,
                    Route::SportsRecords,
                ],
            ),
            (
                "校园与财务",
                &[
                    Route::Ledger,
                    Route::CampusSchedule,
                    Route::CampusProgram,
                    Route::CampusCourseSelect,
                    Route::CampusGrabTasks,
                ],
            ),
            (
                "AI 与工作区",
                &[
                    Route::Ai,
                    Route::AiModels,
                    Route::AiKnowledge,
                    Route::AiFiles,
                    Route::AiFilesUsage,
                    Route::Me,
                ],
            ),
            (
                "偏好与系统",
                &[
                    Route::Settings,
                    Route::SettingsFeatures,
                    Route::SettingsAppearance,
                    Route::SettingsApps,
                    Route::SettingsSync,
                    Route::SettingsUpdate,
                ],
            ),
        ];

        let mut sections = v_flex().gap_4();
        for (title, routes) in groups {
            let visible: Vec<Route> = routes
                .iter()
                .copied()
                .filter(|route| self.is_route_allowed(*route))
                .collect();
            if visible.is_empty() {
                continue;
            }
            let mut chips = h_flex().flex_wrap().gap_2();
            for route in visible {
                chips = chips.child(
                    Button::new(format!("all-menu-{}", route.path()))
                        .small()
                        .ghost()
                        .selected(self.route == route)
                        .icon(route.icon())
                        .label(route.title())
                        .on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx))),
                );
            }
            sections = sections.child(
                v_flex()
                    .gap_2()
                    .child(ui::group_title(title, palette))
                    .child(chips),
            );
        }

        div()
            .id("all-menu-backdrop")
            .absolute()
            .top_0()
            .left_0()
            .size_full()
            .flex()
            .items_start()
            .justify_center()
            .pt_24()
            .bg(rgb(0x000000).alpha(0.32))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.all_menu_open = false;
                    cx.notify();
                }),
            )
            .child(
                v_flex()
                    .w(px(640.))
                    .max_h(px(600.))
                    .p_5()
                    .gap_4()
                    .rounded(px(20.))
                    .border_1()
                    .border_color(rgb(palette.border).alpha(palette.border_alpha))
                    .bg(rgb(palette.surface))
                    .shadow(vec![shadow])
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        h_flex()
                            .items_center()
                            .justify_between()
                            .child(
                                div()
                                    .text_size(px(17.))
                                    .font_weight(gpui_kit::FontWeight::BOLD)
                                    .child("全部功能"),
                            )
                            .child(
                                h_flex()
                                    .gap_2()
                                    .child(
                                        Button::new("all-menu-manage")
                                            .small()
                                            .ghost()
                                            .icon(IconName::ToggleLeft)
                                            .label("管理模块")
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.navigate(Route::SettingsFeatures, cx);
                                            })),
                                    )
                                    .child(
                                        Button::new("all-menu-close")
                                            .small()
                                            .ghost()
                                            .icon(IconName::X)
                                            .on_click(cx.listener(|this, _, _, cx| {
                                                this.all_menu_open = false;
                                                cx.notify();
                                            })),
                                    ),
                            ),
                    )
                    .child(div().id("all-menu-body").overflow_y_scrollbar().child(sections)),
            )
            .into_any_element()
    }

    fn render_command_palette(
        &mut self,
        _window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let palette = self.palette;
        let items = self.command_items();
        self.command_index = self.command_index.min(items.len().saturating_sub(1));
        let shadow = box_shadow(0., 18., 52., 0., rgb(0x000000).alpha(0.30).into());

        let mut list = v_flex().gap_1().p_2();
        if items.is_empty() {
            list = list.child(ui::empty_state(
                IconName::Search,
                &format!("没有匹配「{}」的页面或动作", self.command_query.trim()),
                "试试「课表」「记账」「专注」或「外观」",
                palette,
            ));
        } else {
            let mut last_group: Option<&str> = None;
            for (index, item) in items.iter().enumerate() {
                if last_group != Some(item.group) {
                    last_group = Some(item.group);
                    list = list.child(
                        div()
                            .px_2()
                            .pt_2()
                            .pb_1()
                            .text_size(px(11.))
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .text_color(rgb(palette.muted_foreground))
                            .child(item.group),
                    );
                }
                let selected = self.command_index == index;
                let item_for_click = item.clone();
                let mut row = h_flex()
                    .w_full()
                    .items_center()
                    .gap_3()
                    .child(
                        Icon::new(item.icon)
                            .small()
                            .text_color(rgb(if selected {
                                palette.primary
                            } else {
                                palette.muted_foreground
                            })),
                    )
                    .child(
                        div()
                            .flex_1()
                            .text_size(px(13.))
                            .font_weight(gpui_kit::FontWeight::MEDIUM)
                            .child(item.label.clone()),
                    );
                if !item.subtitle.is_empty() {
                    row = row.child(
                        div()
                            .text_size(px(12.))
                            .text_color(rgb(palette.subtle_foreground))
                            .child(item.subtitle.clone()),
                    );
                }
                if let Some(shortcut) = item.shortcut {
                    if let Some(kbd) = ui::kbd_hint(shortcut) {
                        row = row.child(kbd);
                    }
                }
                list = list.child(
                    Button::new(format!("cmd-{}", item.id))
                        .ghost()
                        .w_full()
                        .selected(selected)
                        .child(row)
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.execute_command(&item_for_click, Some(window), cx);
                        })),
                );
            }
        }

        let mut footer = h_flex().items_center().justify_between().px_3().py_2();
        let mut hints = h_flex().items_center().gap_3();
        if let Some(kbd) = ui::kbd_hint("ctrl-k") {
            hints = hints.child(
                h_flex()
                    .items_center()
                    .gap_1()
                    .child(kbd)
                    .child(self.subtle_text("命令面板")),
            );
        }
        hints = hints.child(self.subtle_text("↑↓ 移动 · Enter 打开 · Esc 关闭"));
        footer = footer.child(hints);

        div()
            .id("command-palette-backdrop")
            .absolute()
            .key_context("CommandPalette")
            .top_0()
            .left_0()
            .size_full()
            .flex()
            .items_start()
            .justify_center()
            .pt(px(108.))
            .bg(rgb(0x000000).alpha(0.32))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    this.command_open = false;
                    this.command_query.clear();
                    cx.notify();
                }),
            )
            .child(
                v_flex()
                    .w(px(600.))
                    .max_h(px(560.))
                    .rounded(px(20.))
                    .border_1()
                    .border_color(rgb(palette.border).alpha(palette.border_alpha))
                    .bg(rgb(palette.surface))
                    .shadow(vec![shadow])
                    .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    .child(
                        div()
                            .p_3()
                            .border_b_1()
                            .border_color(rgb(palette.border).alpha(palette.border_alpha))
                            .child(
                                Input::new(&self.command_input)
                                    .cleanable(true)
                                    .prefix(IconName::Search),
                            ),
                    )
                    .child(
                        div()
                            .id("command-results")
                            .flex_1()
                            .min_h(px(140.))
                            .max_h(px(420.))
                            .overflow_y_scrollbar()
                            .child(list),
                    )
                    .child(ui::divider(palette))
                    .child(footer),
            )
            .into_any_element()
    }

    fn subtle_text(&self, text: impl Into<String>) -> Div {
        div()
            .text_size(px(11.))
            .text_color(rgb(self.palette.subtle_foreground))
            .child(text.into())
    }

    fn render_inspector(&self, _window: &mut Window, cx: &mut Context<Self>) -> Div {
        let palette = self.palette;
        let group = self.route.nav_group();
        let mut cards = v_flex().gap_4();

        match group {
            Some(NavGroup::Home | NavGroup::Todos | NavGroup::Focus | NavGroup::Record) => {
                cards = cards.child(self.today_inspector_card(true, cx));
                if let Some(program_card) = self.program_inspector_card(cx) {
                    cards = cards.child(program_card);
                }
                cards = cards.child(self.todo_inspector_card(cx));
            }
            Some(NavGroup::Me | NavGroup::Settings) => {
                cards = cards.child(self.today_inspector_card(false, cx));
                if let Some(program_card) = self.program_inspector_card(cx) {
                    cards = cards.child(program_card);
                }
                let mut links = v_flex()
                    .gap_1()
                    .child(self.inspector_link(
                        Route::SettingsFeatures,
                        "打开或关闭功能",
                        IconName::ToggleLeft,
                        cx,
                    ))
                    .child(self.inspector_link(
                        Route::SettingsAppearance,
                        "外观与性能",
                        IconName::Palette,
                        cx,
                    ));
                if self.is_feature_enabled("sync") {
                    links = links.child(self.inspector_link(
                        Route::SettingsSync,
                        "设备同步",
                        IconName::MonitorSmartphone,
                        cx,
                    ));
                }
                links = links.child(self.inspector_link(
                    Route::SettingsUpdate,
                    "软件更新",
                    IconName::RefreshCw,
                    cx,
                ));
                cards = cards.child(ui::section_card("设置", palette).child(links));
            }
            Some(NavGroup::Sports) => {
                let mins = self.shell_state["weekWorkoutMinutes"].as_i64().unwrap_or(0);
                let kcal = self.shell_state["weekWorkoutKcal"].as_i64().unwrap_or(0);
                let count = self.shell_state["weekWorkoutCount"].as_i64().unwrap_or(0);
                cards = cards.child(
                    ui::section_card("本周运动", palette).child(
                        h_flex()
                            .gap_2()
                            .child(ui::metric("分钟", mins.to_string(), "", palette.sports, palette))
                            .child(ui::metric("大卡", kcal.to_string(), "", palette.nutrition, palette))
                            .child(ui::metric("次", count.to_string(), "", palette.primary, palette)),
                    ),
                );
                if let Some(recent) = self.shell_state["recentWorkouts"]
                    .as_array()
                    .filter(|items| !items.is_empty())
                {
                    let mut list = v_flex().gap_2();
                    for item in recent.iter().take(3) {
                        list = list.child(self.info_row(
                            item["name"].as_str().unwrap_or("训练"),
                            &format!("{} 分钟", item["durationMin"].as_i64().unwrap_or(0)),
                        ));
                    }
                    cards = cards.child(ui::section_card("最近运动", palette).child(list));
                }
                cards = cards.child(
                    ui::section_card("运动入口", palette).child(
                        v_flex()
                            .gap_1()
                            .child(self.inspector_link(
                                Route::SportsPlans,
                                "全部课程",
                                IconName::ListTodo,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::SportsExercises,
                                "动作库",
                                IconName::Dumbbell,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::SportsRecords,
                                "运动记录",
                                IconName::ChartPie,
                                cx,
                            )),
                    ),
                );
                cards = cards.child(self.todo_inspector_card(cx));
            }
            Some(NavGroup::Nutrition) => {
                cards = cards.child(self.nutrition_inspector_card());
                cards = cards.child(
                    ui::section_card("营养工具", palette).child(
                        v_flex()
                            .gap_1()
                            .child(self.inspector_link(
                                Route::NutritionFoods,
                                "饮食库",
                                IconName::BookOpen,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::NutritionRecipes,
                                "食谱库",
                                IconName::ChefHat,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::NutritionAdjust,
                                "饮食调整",
                                IconName::Utensils,
                                cx,
                            )),
                    ),
                );
            }
            Some(NavGroup::Ledger) => {
                let expense = self.shell_state["monthExpenseCents"].as_i64().unwrap_or(0);
                let income = self.shell_state["monthIncomeCents"].as_i64().unwrap_or(0);
                cards = cards.child(
                    ui::section_card("本月收支", palette).child(
                        h_flex()
                            .gap_3()
                            .child(ui::metric(
                                "支出",
                                format!("¥{}", ui::format_cents(expense)),
                                "",
                                palette.danger,
                                palette,
                            ))
                            .child(ui::metric(
                                "收入",
                                format!("¥{}", ui::format_cents(income)),
                                "",
                                palette.success,
                                palette,
                            )),
                    ),
                );
                if let Some(entries) = self.shell_state["recentLedger"]
                    .as_array()
                    .filter(|items| !items.is_empty())
                {
                    let mut list = v_flex().gap_2();
                    for entry in entries.iter().take(3) {
                        let note = entry["note"].as_str().unwrap_or("");
                        let title = if note.is_empty() {
                            entry["category"].as_str().unwrap_or("记录")
                        } else {
                            note
                        };
                        let sign = if entry["kind"] == "income" { "+" } else { "−" };
                        let amount = ui::format_cents(entry["amountCents"].as_i64().unwrap_or(0));
                        list = list.child(self.info_row(title, &format!("{sign}¥{amount}")));
                    }
                    cards = cards.child(ui::section_card("最近三笔", palette).child(list));
                }
            }
            Some(NavGroup::Campus) => {
                let mut links = v_flex()
                    .gap_1()
                    .child(self.inspector_link(
                        Route::CampusSchedule,
                        "我的课表",
                        IconName::CalendarDays,
                        cx,
                    ))
                    .child(self.inspector_link(
                        Route::CampusProgram,
                        "培养方案",
                        IconName::GraduationCap,
                        cx,
                    ))
                    .child(self.inspector_link(
                        Route::CampusSettings,
                        "课表配置",
                        IconName::Settings,
                        cx,
                    ));
                if self.is_feature_enabled("campus-grab") {
                    links = links.child(self.inspector_link(
                        Route::CampusCourseSelect,
                        "选课 · 抢课",
                        IconName::Zap,
                        cx,
                    ));
                }
                cards = cards.child(ui::section_card("课表", palette).child(links));
            }
            Some(NavGroup::Ai) => {
                cards = cards.child(
                    ui::section_card("AI 工具", palette).child(
                        v_flex()
                            .gap_1()
                            .child(self.inspector_link(
                                Route::AiModels,
                                "管理模型",
                                IconName::Sparkles,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::AiKnowledge,
                                "知识库",
                                IconName::BookOpen,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::AiFiles,
                                "文件",
                                IconName::FolderOpen,
                                cx,
                            ))
                            .child(self.inspector_link(
                                Route::AiFilesUsage,
                                "空间总览",
                                IconName::Database,
                                cx,
                            )),
                    ),
                );
                let mut chips = v_flex().gap_1();
                for prompt in [
                    "分析今日饮食",
                    "这周运动量怎么样",
                    "帮我把明天安排满",
                    "总结这个月的开销",
                ] {
                    chips = chips.child(
                        Button::new(format!("ai-quick-{prompt}"))
                            .ghost()
                            .small()
                            .w_full()
                            .icon(IconName::Sparkles)
                            .label(prompt)
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.ask_ai_prompt(prompt.to_string(), window, cx);
                            })),
                    );
                }
                cards = cards.child(ui::section_card("试试问", palette).child(chips));
            }
            None => {}
        }

        let ask_hint = match group {
            Some(NavGroup::Sports) => "这周练得够吗？",
            Some(NavGroup::Ai) => "帮我记一笔午饭",
            Some(NavGroup::Nutrition) => "今天还能吃点什么？",
            Some(NavGroup::Ledger) => "本月餐饮花了多少？",
            Some(NavGroup::Campus) => "明天几点有课？",
            Some(NavGroup::Me | NavGroup::Settings) => "怎么添加一台设备？",
            _ => "今天的蛋白质够吗？",
        };

        let ask_bar = v_flex()
            .flex_none()
            .p_4()
            .gap_2()
            .border_t_1()
            .border_color(rgb(palette.border).alpha(palette.border_alpha))
            .bg(rgb(palette.surface))
            .child(
                div()
                    .text_size(px(11.))
                    .text_color(rgb(palette.muted_foreground))
                    .child(format!("向 AI 提问 · 例如「{ask_hint}」")),
            )
            .child(
                h_flex()
                    .items_center()
                    .gap_2()
                    .child(Input::new(&self.ask_input).cleanable(true))
                    .child(
                        Button::new("inspector-ask-send")
                            .primary()
                            .small()
                            .icon(IconName::ArrowRight)
                            .accessibility_label("发送")
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.submit_inspector_ask(window, cx);
                            })),
                    ),
            );

        v_flex()
            .w(px(304.))
            .flex_none()
            .h_full()
            .border_l_1()
            .border_color(rgb(palette.border).alpha(palette.border_alpha))
            .bg(rgb(palette.surface))
            .child(
                div()
                    .id("rein-inspector-scroll")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scrollbar()
                    .child(div().p_4().child(cards)),
            )
            .child(ask_bar)
    }

    fn inspector_link(
        &self,
        route: Route,
        label: &str,
        icon: IconName,
        cx: &mut Context<Self>,
    ) -> Button {
        Button::new(format!("insp-{}", route.path()))
            .ghost()
            .small()
            .w_full()
            .icon(icon)
            .label(label)
            .selected(self.route == route)
            .on_click(cx.listener(move |this, _, _, cx| this.navigate(route, cx)))
    }

    fn ring_ratios(&self) -> [(f32, u32); 3] {
        let Some(snapshot) = self.snapshot.as_ref() else {
            return [
                (0.0, self.palette.nutrition),
                (0.0, self.palette.sports),
                (0.0, self.palette.campus),
            ];
        };
        let kcal_target = (snapshot.summary.targets.kcal + snapshot.summary.exercise_kcal).max(1.0);
        let kcal_ratio = (snapshot.summary.intake.kcal / kcal_target) as f32;
        let protein_ratio =
            (snapshot.summary.intake.protein / snapshot.summary.targets.protein.max(1.0)) as f32;
        let total_todos = snapshot.todos.len();
        let done_todos = snapshot
            .todos
            .iter()
            .filter(|todo| todo.status == "done")
            .count();
        let todo_ratio = if total_todos == 0 {
            0.0
        } else {
            done_todos as f32 / total_todos as f32
        };
        [
            (kcal_ratio, self.palette.nutrition),
            (protein_ratio, self.palette.sports),
            (todo_ratio, self.palette.campus),
        ]
    }

    fn today_inspector_card(&self, show_expense: bool, cx: &mut Context<Self>) -> Div {
        let Some(snapshot) = self.snapshot.as_ref() else {
            return ui::section_card("今日", self.palette).child("正在读取…");
        };
        let intake = snapshot.summary.intake.kcal.round() as i64;
        let nickname = if snapshot.nickname.trim().is_empty() {
            "你好"
        } else {
            snapshot.nickname.as_str()
        };
        let (focus_value, focus_label) =
            if let Some((clock, label)) = crate::pages::sports::focus_inspector_live() {
                (clock, label)
            } else {
                let mins = self.shell_state["todayFocusMin"].as_i64().unwrap_or(0);
                (format!("{mins} 分"), "专注")
            };
        let today_expense = self.shell_state["todayExpenseCents"].as_i64().unwrap_or(0);

        let mut stats = v_flex()
            .flex_1()
            .min_w_0()
            .gap_2()
            .child(self.info_row("摄入", &format!("{intake} kcal")))
            .child(self.info_row(focus_label, &focus_value));
        if show_expense && self.is_feature_enabled("ledger") {
            stats = stats.child(self.info_row(
                "今日支出",
                &format!("¥{}", ui::format_cents(today_expense)),
            ));
        }

        let mut card = ui::card(self.palette).child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .text_size(px(15.))
                        .child("今日"),
                )
                .child(
                    Button::new("insp-home-link")
                        .ghost()
                        .small()
                        .label("总览")
                        .icon(IconName::ChevronRight)
                        .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::Home, cx))),
                ),
        );
        card = card
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(self.palette.muted_foreground))
                    .child(format!("{nickname} · {}", ui::format_date(&snapshot.date))),
            )
            .child(
                h_flex()
                    .items_center()
                    .gap_4()
                    .child(ui::activity_rings("inspector-today-rings", self.ring_ratios(), 84.0))
                    .child(stats),
            );
        card
    }

    fn program_inspector_card(&self, cx: &mut Context<Self>) -> Option<Div> {
        if !self.is_feature_enabled("program") {
            return None;
        }
        let program = &self.shell_state["activeProgram"];
        if program.is_null() {
            return None;
        }
        let heading = program["heading"].as_str().unwrap_or("健康方案");
        let today = program["today"].as_str().unwrap_or("");
        let due = program["reviewDue"].as_bool() == Some(true);
        let mut card = ui::card(self.palette)
            .gap_2()
            .child(
                h_flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .text_size(px(15.))
                            .child("健康方案"),
                    )
                    .child(
                        Button::new("insp-program-open")
                            .ghost()
                            .small()
                            .label("方案")
                            .icon(IconName::ChevronRight)
                            .on_click(
                                cx.listener(|this, _, _, cx| this.navigate(Route::Program, cx)),
                            ),
                    ),
            )
            .child(
                div()
                    .text_size(px(16.))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .child(heading.to_string()),
            )
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(self.palette.muted_foreground))
                    .child(today.to_string()),
            );
        if due {
            card = card.child(
                Button::new("insp-program-review")
                    .small()
                    .primary()
                    .label("本周复盘可做")
                    .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::Program, cx))),
            );
        }
        Some(card)
    }

    fn todo_inspector_card(&self, cx: &mut Context<Self>) -> Div {
        let palette = self.palette;
        let mut card = ui::card(palette).gap_3().child(
            h_flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                        .text_size(px(15.))
                        .child("今日待办"),
                )
                .child(
                    Button::new("insp-todos-all")
                        .ghost()
                        .small()
                        .label("全部")
                        .icon(IconName::ChevronRight)
                        .on_click(cx.listener(|this, _, _, cx| this.navigate(Route::Todos, cx))),
                ),
        );
        let todos = self
            .snapshot
            .as_ref()
            .map(|snapshot| snapshot.todos.as_slice())
            .unwrap_or(&[]);
        if todos.is_empty() {
            card = card.child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(palette.muted_foreground))
                    .child("今天还没有待办"),
            );
        } else {
            let mut list = v_flex().gap_2();
            for todo in todos.iter().take(4) {
                let id = todo.id;
                let done = todo.status == "done";
                let read_only = todo.course_session_id.is_some();
                let mut row = h_flex()
                    .items_center()
                    .gap_2()
                    .child(
                        Checkbox::new(format!("insp-todo-{id}"))
                            .checked(done)
                            .disabled(read_only || self.busy_todo.is_some())
                            .on_change(cx.listener(move |this, checked, _, cx| {
                                this.set_todo_done(id, *checked, cx);
                            })),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(px(13.))
                            .text_color(rgb(if done {
                                palette.subtle_foreground
                            } else {
                                palette.foreground
                            }))
                            .child(todo.title.clone()),
                    );
                if let Some(time) = ui::todo_time(todo) {
                    row = row.child(
                        div()
                            .text_size(px(11.))
                            .text_color(rgb(palette.subtle_foreground))
                            .child(time),
                    );
                }
                list = list.child(row);
            }
            card = card.child(list);
        }
        card
    }

    fn nutrition_inspector_card(&self) -> Div {
        let Some(snapshot) = self.snapshot.as_ref() else {
            return ui::section_card("今日营养", self.palette).child("正在读取…");
        };
        let intake = snapshot.summary.intake.kcal.round() as i64;
        let target = (snapshot.summary.targets.kcal + snapshot.summary.exercise_kcal).round() as i64;
        let remaining = (target - intake).max(0);
        let protein_ratio =
            (snapshot.summary.intake.protein / snapshot.summary.targets.protein.max(1.0)) as f32;
        let carb_ratio =
            (snapshot.summary.intake.carb / snapshot.summary.targets.carb.max(1.0)) as f32;
        let fat_ratio =
            (snapshot.summary.intake.fat / snapshot.summary.targets.fat.max(1.0)) as f32;

        ui::section_card("今日营养", self.palette)
            .child(
                h_flex()
                    .items_center()
                    .gap_4()
                    .child(ui::activity_rings(
                        "inspector-nutrition-rings",
                        self.ring_ratios(),
                        76.0,
                    ))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_2()
                            .child(self.info_row("热量", &format!("{intake}/{target}")))
                            .child(self.info_row("剩余", &format!("{remaining} kcal"))),
                    ),
            )
            .child(
                v_flex()
                    .gap_2()
                    .child(self.info_row(
                        "蛋白质",
                        &format!(
                            "{}/{} g",
                            snapshot.summary.intake.protein.round() as i64,
                            snapshot.summary.targets.protein.round() as i64
                        ),
                    ))
                    .child(ui::progress_animated(
                        "insp-macro-protein",
                        protein_ratio,
                        self.palette.sports,
                    ))
                    .child(self.info_row(
                        "碳水",
                        &format!(
                            "{}/{} g",
                            snapshot.summary.intake.carb.round() as i64,
                            snapshot.summary.targets.carb.round() as i64
                        ),
                    ))
                    .child(ui::progress_animated(
                        "insp-macro-carb",
                        carb_ratio,
                        self.palette.campus,
                    ))
                    .child(self.info_row(
                        "脂肪",
                        &format!(
                            "{}/{} g",
                            snapshot.summary.intake.fat.round() as i64,
                            snapshot.summary.targets.fat.round() as i64
                        ),
                    ))
                    .child(ui::progress_animated(
                        "insp-macro-fat",
                        fat_ratio,
                        self.palette.ledger,
                    )),
            )
    }

    fn info_row(&self, label: &str, value: &str) -> Div {
        h_flex()
            .items_center()
            .justify_between()
            .gap_4()
            .child(
                div()
                    .text_size(px(12.))
                    .text_color(rgb(self.palette.muted_foreground))
                    .child(label.to_string()),
            )
            .child(
                div()
                    .text_size(px(13.))
                    .font_weight(gpui_kit::FontWeight::MEDIUM)
                    .child(value.to_string()),
            )
    }
}

fn parse_enabled_features(state: &serde_json::Value) -> HashSet<String> {
    if let Some(items) = state["enabledFeatures"].as_array() {
        return items
            .iter()
            .filter_map(serde_json::Value::as_str)
            .map(str::to_string)
            .collect();
    }
    [
        "nutrition",
        "ledger",
        "focus",
        "voice",
        "record",
        "sync",
        "sports",
        "campus",
        "program",
    ]
    .into_iter()
    .map(str::to_string)
    .collect()
}

impl Render for ReinApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.snapshot.is_none() && !self.loading && self.error.is_none() {
            self.load_today(cx);
        }
        if !self.page_data.contains_key(&self.route) {
            self.load_route_data(cx);
        }
        self.render_shell(window, cx)
    }
}
