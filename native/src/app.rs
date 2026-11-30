use std::sync::Arc;

use chrono::NaiveDate;
use gpui_kit::assets::IconName;
use gpui_kit::component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _, Toggle},
    input::{Input, InputEvent, InputState},
    scroll::ScrollableElement as _,
    sidebar::{Sidebar, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuItem},
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Div, Entity, FocusHandle, Global,
    InteractiveElement as _, IntoElement, KeyBinding, ParentElement as _, Render, Styled as _,
    Subscription, WeakEntity, Window, div, px, relative, rgb,
};
use rein_lib::native::{NativeStore, TodaySnapshot};

use crate::theme::{self, ReinPalette};

gpui_kit::actions!(rein, [ToggleInspector, ToggleTheme, Quit]);

pub(crate) struct ActionBridge {
    pub(crate) view: WeakEntity<ReinApp>,
}

impl Global for ActionBridge {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Page {
    Today,
    Nutrition,
    Todos,
    Focus,
    Sports,
    Ledger,
    Campus,
    Ai,
    Me,
    Settings,
}

impl Page {
    const ALL: [Self; 10] = [
        Self::Today,
        Self::Nutrition,
        Self::Todos,
        Self::Focus,
        Self::Sports,
        Self::Ledger,
        Self::Campus,
        Self::Ai,
        Self::Me,
        Self::Settings,
    ];

    fn label(self) -> &'static str {
        match self {
            Self::Today => "总览",
            Self::Nutrition => "营养",
            Self::Todos => "待办",
            Self::Focus => "专注",
            Self::Sports => "运动",
            Self::Ledger => "记账",
            Self::Campus => "课表",
            Self::Ai => "AI",
            Self::Me => "关于你",
            Self::Settings => "设置",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Self::Today => "今天",
            Self::Nutrition => "营养全览",
            Self::Todos => "今日待办",
            Self::Focus => "专注",
            Self::Sports => "运动",
            Self::Ledger => "记账",
            Self::Campus => "课表",
            Self::Ai => "AI",
            Self::Me => "关于你",
            Self::Settings => "设置",
        }
    }

    fn icon(self) -> IconName {
        match self {
            Self::Today => IconName::House,
            Self::Nutrition => IconName::Utensils,
            Self::Todos => IconName::ListTodo,
            Self::Focus => IconName::Timer,
            Self::Sports => IconName::Dumbbell,
            Self::Ledger => IconName::Wallet,
            Self::Campus => IconName::GraduationCap,
            Self::Ai => IconName::Sparkles,
            Self::Me => IconName::User,
            Self::Settings => IconName::Settings,
        }
    }

    fn subtitle(self) -> &'static str {
        match self {
            Self::Today => "摄入、待办与今天的进度",
            Self::Nutrition => "直接读取 Rust 营养域的每日汇总",
            Self::Todos => "新增、完成与恢复今天的事项",
            Self::Focus => "该页面尚未迁移",
            Self::Sports => "该页面尚未迁移",
            Self::Ledger => "该页面尚未迁移",
            Self::Campus => "该页面尚未迁移",
            Self::Ai => "该页面尚未迁移",
            Self::Me => "该页面尚未迁移",
            Self::Settings => "原生主题与迁移状态",
        }
    }
}

pub struct ReinApp {
    store: Arc<NativeStore>,
    date: String,
    snapshot: Option<TodaySnapshot>,
    loading: bool,
    adding: bool,
    busy_todo: Option<i64>,
    error: Option<String>,
    page: Page,
    inspector_open: bool,
    dark: bool,
    palette: ReinPalette,
    todo_input: Entity<InputState>,
    focus_handle: FocusHandle,
    _input_subscription: Subscription,
}

impl ReinApp {
    pub fn new(
        store: Arc<NativeStore>,
        date: String,
        dark: bool,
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
        Self {
            store,
            date,
            snapshot: None,
            loading: true,
            adding: false,
            busy_todo: None,
            error: None,
            page: Page::Today,
            inspector_open: true,
            dark,
            palette: theme::palette(dark),
            todo_input,
            focus_handle,
            _input_subscription: subscription,
        }
    }

    pub(crate) fn bind_keys(cx: &mut App) {
        cx.bind_keys([
            KeyBinding::new("ctrl-i", ToggleInspector, None),
            KeyBinding::new("ctrl-shift-l", ToggleTheme, None),
            KeyBinding::new("alt-f4", Quit, None),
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
        cx.on_action(|_: &Quit, cx| cx.quit());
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

    fn submit_todo(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.adding {
            return;
        }
        let title = self.todo_input.read(cx).value().to_string();
        let title = title.trim().to_string();
        if title.is_empty() {
            self.error = Some("待办标题不能为空".into());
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
                    Ok(_) => this.load_today(cx),
                    Err(error) => {
                        this.error = Some(error.to_string());
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    fn set_todo_done(&mut self, id: i64, done: bool, cx: &mut Context<Self>) {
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
                    Ok(_) => this.load_today(cx),
                    Err(error) => {
                        this.load_today(cx);
                        this.error = Some(error.to_string());
                        cx.notify();
                    }
                }
            });
        })
        .detach();
    }

    fn toggle_theme(&mut self, cx: &mut Context<Self>) {
        self.dark = !self.dark;
        self.palette = theme::palette(self.dark);
        theme::apply(self.dark, cx);
        cx.notify();
    }

    fn card(&self) -> Div {
        div()
            .flex()
            .flex_col()
            .gap_4()
            .p_5()
            .rounded_lg()
            .border_1()
            .border_color(rgb(self.palette.border).alpha(self.palette.border_alpha))
            .bg(rgb(self.palette.surface))
    }

    fn render_shell(&mut self, _: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let mut sidebar_items = Vec::with_capacity(Page::ALL.len());
        for page in Page::ALL {
            sidebar_items.push(
                SidebarMenuItem::new(page.label())
                    .icon(page.icon())
                    .active(self.page == page)
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.page = page;
                        window.focus(&this.focus_handle, cx);
                        cx.notify();
                    })),
            );
        }
        let theme_icon = if self.dark {
            IconName::Sun
        } else {
            IconName::Moon
        };
        let theme_label = if self.dark { "浅色" } else { "深色" };
        let sidebar = Sidebar::new("rein-navigation")
            .collapsible(gpui_kit::component::sidebar::SidebarCollapsible::None)
            .w(px(108.))
            .header(SidebarHeader::new().child("Rein"))
            .child(SidebarMenu::new().children(sidebar_items))
            .footer(
                SidebarFooter::new().child(
                    Button::new("theme")
                        .ghost()
                        .small()
                        .icon(theme_icon)
                        .label(theme_label)
                        .on_click(cx.listener(|this, _, _, cx| this.toggle_theme(cx))),
                ),
            );

        let topbar = div()
            .h(px(44.))
            .flex_none()
            .px_5()
            .flex()
            .items_center()
            .justify_between()
            .border_b_1()
            .border_color(rgb(self.palette.border).alpha(self.palette.border_alpha))
            .bg(rgb(self.palette.surface))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .text_color(rgb(self.palette.muted_foreground))
                    .child("Rein · GPUI Kit 迁移原型"),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        Button::new("inspector")
                            .ghost()
                            .small()
                            .icon(IconName::PanelRight)
                            .selected(self.inspector_open)
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.inspector_open = !this.inspector_open;
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("topbar-theme")
                            .ghost()
                            .small()
                            .icon(theme_icon)
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_theme(cx))),
                    ),
            );

        let content = div()
            .id("rein-content")
            .flex_1()
            .min_w_0()
            .min_h_0()
            .overflow_y_scrollbar()
            .bg(rgb(self.palette.background))
            .child(
                div().flex().flex_col().items_center().p_10().child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_6()
                        .w_full()
                        .max_w(px(1040.))
                        .child(self.render_page_header(cx))
                        .child(self.render_page(cx)),
                ),
            );

        let mut panes = div().flex_1().min_w_0().min_h_0().flex().child(content);
        if self.inspector_open {
            panes = panes.child(self.render_inspector(cx));
        }
        let body = div()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .flex()
            .flex_col()
            .child(topbar)
            .child(panes);

        div()
            .size_full()
            .flex()
            .track_focus(&self.focus_handle)
            .bg(rgb(self.palette.background))
            .text_color(rgb(self.palette.foreground))
            .child(sidebar)
            .child(body)
            .into_any_element()
    }

    fn render_page_header(&self, _: &mut Context<Self>) -> Div {
        div()
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .text_color(rgb(self.palette.foreground))
                    .font_weight(gpui_kit::FontWeight::BOLD)
                    .text_size(px(28.))
                    .child(self.page.title()),
            )
            .child(
                div()
                    .text_color(rgb(self.palette.muted_foreground))
                    .text_size(px(14.))
                    .child(self.page.subtitle()),
            )
    }

    fn render_page(&mut self, cx: &mut Context<Self>) -> AnyElement {
        match self.page {
            Page::Today => self
                .card()
                .child(self.render_error(cx))
                .child(self.render_nutrition(cx))
                .child(self.render_todos(cx))
                .into_any_element(),
            Page::Nutrition => self
                .card()
                .child(self.render_error(cx))
                .child(self.render_nutrition(cx))
                .into_any_element(),
            Page::Todos => self
                .card()
                .child(self.render_error(cx))
                .child(self.render_todos(cx))
                .into_any_element(),
            Page::Settings => self.render_settings(cx),
            _ => self.render_placeholder(cx),
        }
    }

    fn render_error(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.loading {
            return div()
                .flex()
                .items_center()
                .gap_2()
                .p_3()
                .rounded_md()
                .bg(rgb(self.palette.surface_secondary))
                .text_color(rgb(self.palette.muted_foreground))
                .child(Icon::new(IconName::LoaderCircle).small())
                .child("正在读取 Rein 数据…")
                .into_any_element();
        }
        let Some(error) = self.error.as_deref() else {
            return div().into_any_element();
        };
        div()
            .flex()
            .items_center()
            .justify_between()
            .gap_4()
            .p_3()
            .rounded_md()
            .bg(rgb(self.palette.danger).alpha(0.10))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .text_color(rgb(self.palette.danger))
                    .child(Icon::new(IconName::CircleAlert).small())
                    .child(error.to_string()),
            )
            .child(
                Button::new("retry")
                    .small()
                    .label("重试")
                    .on_click(cx.listener(|this, _, _, cx| this.load_today(cx))),
            )
            .into_any_element()
    }

    fn render_nutrition(&self, _: &mut Context<Self>) -> AnyElement {
        let Some(snapshot) = self.snapshot.as_ref() else {
            return div().into_any_element();
        };
        let summary = &snapshot.summary;
        let intake = summary.intake.kcal.round() as i64;
        let target = (summary.targets.kcal + summary.exercise_kcal).round() as i64;
        let remaining = target - intake;
        let protein = summary.intake.protein.round() as i64;
        let protein_target = summary.targets.protein.round() as i64;
        let carbs = summary.intake.carb.round() as i64;
        let carbs_target = summary.targets.carb.round() as i64;
        let fat = summary.intake.fat.round() as i64;
        let fat_target = summary.targets.fat.round() as i64;

        div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .text_size(px(16.))
                            .child("摄入总览"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(rgb(self.palette.muted_foreground))
                            .child(format!(
                                "运动加回 {} 大卡",
                                summary.exercise_kcal.round() as i64
                            )),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_end()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::BOLD)
                            .text_size(px(36.))
                            .text_color(rgb(if remaining < 0 {
                                self.palette.danger
                            } else {
                                self.palette.foreground
                            }))
                            .child(intake.to_string()),
                    )
                    .child(
                        div()
                            .pb_1()
                            .text_color(rgb(self.palette.muted_foreground))
                            .child(format!("/ {target} 大卡")),
                    )
                    .child(
                        div()
                            .ml_auto()
                            .pb_1()
                            .text_color(rgb(self.palette.muted_foreground))
                            .child(if remaining < 0 {
                                format!("已超 {} 大卡", -remaining)
                            } else {
                                format!("剩余 {remaining} 大卡")
                            }),
                    ),
            )
            .child(
                self.render_progress(intake as f32 / target.max(1) as f32, self.palette.nutrition),
            )
            .child(
                div()
                    .flex()
                    .gap_6()
                    .pt_2()
                    .child(self.render_macro(
                        "蛋白质",
                        protein,
                        protein_target,
                        self.palette.sports,
                    ))
                    .child(self.render_macro("碳水", carbs, carbs_target, self.palette.campus))
                    .child(self.render_macro("脂肪", fat, fat_target, self.palette.ledger)),
            )
            .into_any_element()
    }

    fn render_macro(&self, label: &str, current: i64, target: i64, color: u32) -> Div {
        div()
            .flex_1()
            .min_w_0()
            .flex()
            .flex_col()
            .gap_2()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .text_size(px(12.))
                    .text_color(rgb(self.palette.muted_foreground))
                    .child(label.to_string())
                    .child(format!("{current} / {target} g")),
            )
            .child(self.render_progress(current as f32 / target.max(1) as f32, color))
    }

    fn render_progress(&self, ratio: f32, color: u32) -> Div {
        div()
            .w_full()
            .h(px(6.))
            .rounded_full()
            .bg(rgb(self.palette.surface_tertiary))
            .child(
                div()
                    .h_full()
                    .w(relative(ratio.clamp(0.0, 1.0)))
                    .rounded_full()
                    .bg(rgb(color)),
            )
    }

    fn render_todos(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let todos = self
            .snapshot
            .as_ref()
            .map(|snapshot| snapshot.todos.as_slice())
            .unwrap_or(&[]);
        let done = todos.iter().filter(|todo| todo.status == "done").count();
        let mut section = div()
            .flex()
            .flex_col()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .text_size(px(16.))
                            .child("今日待办"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(rgb(self.palette.muted_foreground))
                            .child(format!("{done} / {} 已完成", todos.len())),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        Input::new(&self.todo_input)
                            .cleanable(true)
                            .prefix(IconName::Plus),
                    )
                    .child(
                        Button::new("add-todo")
                            .primary()
                            .icon(IconName::Plus)
                            .label("添加")
                            .loading(self.adding)
                            .disabled(self.adding)
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.submit_todo(window, cx);
                            })),
                    ),
            );
        if todos.is_empty() && !self.loading {
            section = section.child(
                div()
                    .p_6()
                    .rounded_md()
                    .bg(rgb(self.palette.surface_secondary))
                    .text_color(rgb(self.palette.muted_foreground))
                    .child("今天还没有待办。添加第一件事，或去「全部待办」安排未来。"),
            );
        }
        for todo in todos {
            section = section.child(self.render_todo_row(todo, cx));
        }
        section.into_any_element()
    }

    fn render_todo_row(&self, todo: &rein_lib::native::Todo, cx: &mut Context<Self>) -> Div {
        let done = todo.status == "done";
        let busy = self.busy_todo.is_some();
        let read_only = todo.course_session_id.is_some();
        let todo_id = todo.id;
        let time = todo
            .start_min
            .map(|minutes| format!("{:02}:{:02}", minutes / 60, minutes % 60));
        div()
            .flex()
            .items_center()
            .gap_3()
            .p_3()
            .rounded_md()
            .bg(rgb(if done {
                self.palette.surface_secondary
            } else {
                self.palette.background
            }))
            .child(
                Toggle::new(format!("todo-{}", todo.id))
                    .icon(IconName::Check)
                    .checked(done)
                    .disabled(read_only || busy)
                    .on_click(cx.listener(move |this, checked: &bool, _, cx| {
                        this.set_todo_done(todo_id, *checked, cx);
                    })),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(
                        div()
                            .text_color(rgb(if done || read_only {
                                self.palette.muted_foreground
                            } else {
                                self.palette.foreground
                            }))
                            .child(todo.title.clone()),
                    )
                    .when_some(time, |this, time| {
                        this.child(
                            div()
                                .text_size(px(12.))
                                .text_color(rgb(self.palette.subtle_foreground))
                                .child(if read_only {
                                    format!("{time} · 课表自动完成")
                                } else {
                                    time
                                }),
                        )
                    }),
            )
            .when(read_only, |this| {
                this.child(
                    div()
                        .text_size(px(12.))
                        .text_color(rgb(self.palette.muted_foreground))
                        .child("只读"),
                )
            })
    }

    fn render_placeholder(&self, cx: &mut Context<Self>) -> AnyElement {
        self.card()
            .items_center()
            .p_8()
            .gap_4()
            .child(
                Icon::new(self.page.icon())
                    .large()
                    .text_color(rgb(self.palette.primary)),
            )
            .child(
                div()
                    .text_size(px(18.))
                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                    .child(format!("{}尚未迁移", self.page.label())),
            )
            .child(
                div()
                    .max_w(px(420.))
                    .text_center()
                    .text_color(rgb(self.palette.muted_foreground))
                    .child("今天、营养与待办已经接通原生 Rust 数据层；该模块保留在现有 Vue 应用中，等待后续按域迁移。"),
            )
            .child(
                Button::new("back-today")
                    .label("回到今天")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.page = Page::Today;
                        cx.notify();
                    })),
            )
            .into_any_element()
    }

    fn render_settings(&self, cx: &mut Context<Self>) -> AnyElement {
        self.card()
            .child(
                div()
                    .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                    .text_size(px(16.))
                    .child("外观"),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div().flex().flex_col().gap_1().child("深色主题").child(
                            div()
                                .text_size(px(12.))
                                .text_color(rgb(self.palette.muted_foreground))
                                .child("沿用 Rein 的亮暗设计令牌，并同步 GPUI Kit 组件主题"),
                        ),
                    )
                    .child(
                        Button::new("settings-theme")
                            .icon(if self.dark {
                                IconName::Sun
                            } else {
                                IconName::Moon
                            })
                            .label(if self.dark {
                                "切换浅色"
                            } else {
                                "切换深色"
                            })
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_theme(cx))),
                    ),
            )
            .child(
                div()
                    .h(px(1.))
                    .bg(rgb(self.palette.border).alpha(self.palette.border_alpha)),
            )
            .child(self.render_info_row("UI 框架", "gpui-kit 0.11.0 / GPUI"))
            .child(self.render_info_row("数据层", "Rein Rust 领域逻辑 + SQLite"))
            .child(self.render_info_row("IPC", "直接函数调用，不经过 WebView"))
            .child(self.render_info_row("快捷键", "Ctrl+I 信息栏 · Ctrl+Shift+L 主题"))
            .into_any_element()
    }

    fn render_info_row(&self, label: &str, value: &str) -> Div {
        div()
            .flex()
            .items_center()
            .justify_between()
            .gap_6()
            .child(
                div()
                    .text_color(rgb(self.palette.muted_foreground))
                    .child(label.to_string()),
            )
            .child(value.to_string())
    }

    fn render_inspector(&self, _: &mut Context<Self>) -> Div {
        let mut inspector = div()
            .w(px(298.))
            .flex_none()
            .h_full()
            .p_6()
            .flex()
            .flex_col()
            .gap_6()
            .border_l_1()
            .border_color(rgb(self.palette.border).alpha(self.palette.border_alpha))
            .bg(rgb(self.palette.surface));
        if let Some(snapshot) = self.snapshot.as_ref() {
            let target = snapshot.summary.targets.kcal + snapshot.summary.exercise_kcal;
            let remaining = (target - snapshot.summary.intake.kcal).round() as i64;
            let done = snapshot
                .todos
                .iter()
                .filter(|todo| todo.status == "done")
                .count();
            let nickname = if snapshot.nickname.trim().is_empty() {
                "你好"
            } else {
                snapshot.nickname.as_str()
            };
            inspector = inspector
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap_1()
                        .child(
                            div()
                                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                                .text_size(px(16.))
                                .child(format!("{nickname}，今天")),
                        )
                        .child(
                            div()
                                .text_size(px(12.))
                                .text_color(rgb(self.palette.muted_foreground))
                                .child(format_date(&snapshot.date)),
                        ),
                )
                .child(self.render_info_row("剩余热量", &format!("{remaining} 大卡")))
                .child(self.render_info_row(
                    "蛋白质",
                    &format!(
                        "{} / {} g",
                        snapshot.summary.intake.protein.round() as i64,
                        snapshot.summary.targets.protein.round() as i64
                    ),
                ))
                .child(
                    self.render_info_row("今日待办", &format!("{done} / {}", snapshot.todos.len())),
                );
        }
        inspector
            .child(
                div()
                    .h(px(1.))
                    .bg(rgb(self.palette.border).alpha(self.palette.border_alpha)),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                            .child("迁移状态"),
                    )
                    .child(
                        div()
                            .text_size(px(12.))
                            .text_color(rgb(self.palette.muted_foreground))
                            .child("原生外壳、主题、今日营养与待办已接通。其余领域页面仍使用 Vue 版本。"),
                    )
                    .child(
                        div()
                            .mt_2()
                            .px_3()
                            .py_2()
                            .rounded_md()
                            .bg(rgb(self.palette.primary).alpha(0.10))
                            .text_color(rgb(self.palette.primary))
                            .text_size(px(12.))
                            .child("Windows · Rust · GPU 渲染"),
                    ),
            )
    }
}

impl Render for ReinApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.snapshot.is_none() && !self.loading && self.error.is_none() {
            self.load_today(cx);
        }
        self.render_shell(window, cx)
    }
}

fn format_date(date: &str) -> String {
    NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|date| date.format("%Y年%m月%d日").to_string())
        .unwrap_or_else(|_| date.to_string())
}
