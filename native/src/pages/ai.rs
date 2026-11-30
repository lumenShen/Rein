use std::collections::{HashMap, HashSet};

use gpui_base::{h_flex, v_flex};
use gpui_component::{
    Disableable as _, Icon, Selectable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    input::{Input, InputEvent, InputState, Textarea, TextareaState},
    scroll::ScrollableElement as _,
    spinner::Spinner,
};
use gpui_kit::assets::IconName;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, AppContext as _, Context, Div, Entity, Global, IntoElement, ParentElement as _,
    Styled as _, Subscription, Window, div, px, relative, rgb,
};
use rein_lib::native::NativeStore;

use crate::app::ReinApp;
use crate::route::Route;
use crate::theme::ReinPalette;
use crate::ui;

#[derive(Default)]
struct AiUiState {
    views: HashMap<Route, serde_json::Value>,
    inputs: HashMap<String, Entity<InputState>>,
    textareas: HashMap<String, Entity<TextareaState>>,
    subscriptions: HashMap<String, Subscription>,
    busy: HashSet<String>,
}

impl Global for AiUiState {}

fn ensure_ui(cx: &mut Context<ReinApp>) {
    if !cx.has_global::<AiUiState>() {
        cx.set_global(AiUiState::default());
    }
}

fn view(route: Route, cx: &Context<ReinApp>) -> serde_json::Value {
    cx.try_global::<AiUiState>()
        .and_then(|state| state.views.get(&route).cloned())
        .unwrap_or_else(|| serde_json::json!({}))
}

fn set_view(route: Route, value: serde_json::Value, cx: &mut Context<ReinApp>) {
    ensure_ui(cx);
    cx.global_mut::<AiUiState>().views.insert(route, value);
    cx.notify();
}

fn update_view(
    route: Route,
    update: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>),
    cx: &mut Context<ReinApp>,
) {
    ensure_ui(cx);
    let mut value = view(route, cx);
    if !value.is_object() {
        value = serde_json::json!({});
    }
    update(value.as_object_mut().expect("object"));
    cx.global_mut::<AiUiState>().views.insert(route, value);
    cx.notify();
}

fn set_field(
    route: Route,
    key: &str,
    value: impl Into<serde_json::Value>,
    cx: &mut Context<ReinApp>,
) {
    update_view(
        route,
        move |object| {
            object.insert(key.into(), value.into());
        },
        cx,
    );
}

fn view_string(route: Route, key: &str, cx: &Context<ReinApp>) -> String {
    view(route, cx)
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn view_bool(route: Route, key: &str, cx: &Context<ReinApp>) -> bool {
    view(route, cx)
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn set_busy(key: &str, busy: bool, cx: &mut Context<ReinApp>) {
    ensure_ui(cx);
    if busy {
        cx.global_mut::<AiUiState>().busy.insert(key.into());
    } else {
        cx.global_mut::<AiUiState>().busy.remove(key);
    }
    cx.notify();
}

fn is_busy(key: &str, cx: &Context<ReinApp>) -> bool {
    cx.try_global::<AiUiState>()
        .map(|state| state.busy.contains(key))
        .unwrap_or(false)
}

fn text_input(
    key: &str,
    placeholder: &str,
    default: &str,
    masked: bool,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Entity<InputState> {
    ensure_ui(cx);
    if let Some(input) = cx.global::<AiUiState>().inputs.get(key).cloned() {
        return input;
    }
    let input = cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder(placeholder.to_string())
            .default_value(default.to_string())
            .masked(masked)
    });
    cx.global_mut::<AiUiState>()
        .inputs
        .insert(key.into(), input.clone());
    input
}

fn text_area(
    key: &str,
    placeholder: &str,
    default: &str,
    rows: usize,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> Entity<TextareaState> {
    ensure_ui(cx);
    if let Some(input) = cx.global::<AiUiState>().textareas.get(key).cloned() {
        return input;
    }
    let input = cx.new(|cx| {
        TextareaState::new(window, cx)
            .placeholder(placeholder.to_string())
            .default_value(default.to_string())
            .rows(rows)
    });
    cx.global_mut::<AiUiState>()
        .textareas
        .insert(key.into(), input.clone());
    input
}

fn bind_enter(
    input: &Entity<InputState>,
    key: &str,
    window: &mut Window,
    action: impl Fn(&mut ReinApp, &mut Window, &mut Context<ReinApp>) + 'static,
    cx: &mut Context<ReinApp>,
) {
    ensure_ui(cx);
    if cx.global::<AiUiState>().subscriptions.contains_key(key) {
        return;
    }
    let subscription = cx.subscribe_in(input, window, move |this, _, event, window, cx| {
        if matches!(event, InputEvent::PressEnter { .. }) {
            action(this, window, cx);
        }
    });
    cx.global_mut::<AiUiState>()
        .subscriptions
        .insert(key.into(), subscription);
}

fn stored_input(key: &str, cx: &Context<ReinApp>) -> Entity<InputState> {
    cx.global::<AiUiState>()
        .inputs
        .get(key)
        .cloned()
        .unwrap_or_else(|| panic!("input {key} was not created"))
}

fn stored_textarea(key: &str, cx: &Context<ReinApp>) -> Entity<TextareaState> {
    cx.global::<AiUiState>()
        .textareas
        .get(key)
        .cloned()
        .unwrap_or_else(|| panic!("textarea {key} was not created"))
}

fn input_value(input: &Entity<InputState>, cx: &Context<ReinApp>) -> String {
    input.read(cx).value().to_string()
}

fn textarea_value(input: &Entity<TextareaState>, cx: &Context<ReinApp>) -> String {
    input.read(cx).value().to_string()
}

fn s(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn n(value: &serde_json::Value, key: &str) -> i64 {
    value
        .get(key)
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0)
}

fn f(value: &serde_json::Value, key: &str) -> f64 {
    value
        .get(key)
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0)
}

fn b(value: &serde_json::Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn array<'a>(value: &'a serde_json::Value, key: &str) -> &'a [serde_json::Value] {
    value
        .get(key)
        .and_then(serde_json::Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn message_payload(message: &serde_json::Value) -> serde_json::Value {
    match message.get("payload") {
        Some(serde_json::Value::String(raw)) => {
            serde_json::from_str(raw).unwrap_or_else(|_| serde_json::json!({}))
        }
        Some(value) => value.clone(),
        None => serde_json::json!({}),
    }
}

fn human_bytes(bytes: i64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / 1073741824.0)
    } else if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / 1048576.0)
    } else if bytes >= 1024 {
        format!("{} KB", bytes / 1024)
    } else {
        format!("{bytes} B")
    }
}

fn percent(value: f64, total: f64) -> String {
    if total <= 0.0 || value <= 0.0 {
        return "0%".into();
    }
    let value = value / total * 100.0;
    if value < 1.0 {
        "<1%".into()
    } else {
        format!("{}%", value.round())
    }
}

fn source_label(source: &str) -> &'static str {
    match source {
        "todo" => "日程与附件",
        "todo_attachment" => "待办附件",
        "workout" => "运动记录",
        "plan" => "训练课程",
        "meal" => "饮食记录",
        "body_metric" => "体测数据",
        "food" => "自建食物",
        "program" => "健康方案",
        "program_meal" => "方案菜单",
        "voice_memo" => "语音纪要",
        "chat" => "对话",
        "chat_message" => "历史聊天",
        "chat_attachment" => "对话附件",
        "memory" => "长期记忆",
        "note" => "笔记",
        _ => "其他",
    }
}

fn memory_type_label(memory_type: &str) -> &'static str {
    match memory_type {
        "preference" => "偏好",
        "constraint" => "约束",
        "event" => "事件",
        "entity" => "实体",
        "profile" => "画像",
        "pattern" => "规律",
        _ => "记忆",
    }
}

fn origin_label(origin: &str) -> &'static str {
    match origin {
        "conversation" => "对话",
        "dream_summary" => "梦境",
        "marked_important" => "重要",
        _ => "手动",
    }
}

fn state_label(state: &str) -> &'static str {
    match state {
        "dormant" => "休眠",
        "archived" => "归档",
        _ => "活跃",
    }
}

fn event_label(event: &str) -> &'static str {
    match event {
        "birth" => "诞生",
        "search_hit" => "检索命中",
        "manual_mark" => "标记重要",
        "manual_edit" => "手动编辑",
        "manual_archive" => "归档",
        "manual_restore" => "恢复",
        "dream_consolidate" => "梦境合并",
        "dream_revive" => "梦境唤醒",
        "dream_supersede" => "梦境替换",
        _ => "事件",
    }
}

fn mode_label(mode: &str) -> &'static str {
    match mode {
        "local" => "本地模型",
        "cloud" => "云端",
        _ => "关键词",
    }
}

fn adapter_label(id: &str) -> &'static str {
    match id {
        "volc-ark" => "火山方舟",
        "dashscope" => "阿里云百炼",
        "deepseek" => "DeepSeek",
        "siliconflow" => "硅基流动",
        "openai-compatible" => "自定义（OpenAI 兼容）",
        _ => "未知适配器",
    }
}

fn kind_icon(kind: &str) -> IconName {
    match kind {
        "folder" => IconName::Folder,
        "image" => IconName::Image,
        "audio" => IconName::FileMusic,
        "video" => IconName::FileVideoCamera,
        "file" => IconName::Paperclip,
        _ => IconName::FileText,
    }
}

fn muted(text: impl Into<String>, size: f32, palette: ReinPalette) -> Div {
    div()
        .text_size(px(size))
        .text_color(rgb(palette.muted_foreground))
        .child(text.into())
}

fn heading(text: impl Into<String>, size: f32, palette: ReinPalette) -> Div {
    div()
        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
        .text_size(px(size))
        .text_color(rgb(palette.foreground))
        .child(text.into())
}

fn icon_tile(icon: IconName, palette: ReinPalette) -> Div {
    div()
        .w(px(34.))
        .h(px(34.))
        .rounded_md()
        .bg(rgb(palette.surface_secondary))
        .text_color(rgb(palette.primary))
        .flex()
        .items_center()
        .justify_center()
        .child(Icon::new(icon).small())
}

fn section_head(title: &str, subtitle: Option<&str>, palette: ReinPalette) -> Div {
    let mut head = h_flex()
        .items_center()
        .justify_between()
        .gap_4()
        .child(heading(title, 16., palette));
    if let Some(subtitle) = subtitle {
        head = head.child(muted(subtitle, 12., palette));
    }
    head
}

fn loading_page(route: Route, palette: ReinPalette) -> AnyElement {
    v_flex()
        .gap_6()
        .child(ui::page_header(
            route,
            "正在读取本机数据",
            palette,
            None,
            None,
        ))
        .child(
            ui::card(palette)
                .child(heading("正在读取…", 18., palette))
                .child(muted("数据来自 Rein Rust 与 SQLite。", 13., palette))
                .child(Spinner::new().color(rgb(palette.primary).into())),
        )
        .into_any_element()
}

fn reload(app: &mut ReinApp, route: Route, cx: &mut Context<ReinApp>) {
    app.page_data.remove(&route);
    app.error = None;
    cx.notify();
    let store = app.store.clone();
    let date = app.date.clone();
    cx.spawn(async move |this, cx| {
        let result = cx
            .background_spawn(async move { store.route_data(route.path(), &date) })
            .await;
        let _ = this.update(cx, |this, cx| {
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

fn run_action(
    app: &mut ReinApp,
    route: Route,
    key: &'static str,
    action: impl FnOnce(&NativeStore) -> rein_lib::error::Result<serde_json::Value> + 'static,
    on_success: impl FnOnce(&mut ReinApp, serde_json::Value, &mut Context<ReinApp>) + 'static,
    cx: &mut Context<ReinApp>,
) {
    if is_busy(key, cx) {
        return;
    }
    set_busy(key, true, cx);
    app.error = None;
    let store = app.store.clone();
    let result = action(&store);
    set_busy(key, false, cx);
    match result {
        Ok(value) => on_success(app, value, cx),
        Err(error) => {
            app.error = Some(error.to_string());
            cx.notify();
        }
    }
}

fn go(route: Route, app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    app.navigate(route, cx);
}

fn retry_button(route: Route, app: &mut ReinApp, cx: &mut Context<ReinApp>) -> AnyElement {
    Button::new(format!("retry-{}", route.path()))
        .label("重试")
        .on_click(cx.listener(move |this, _, _, cx| reload(this, route, cx)))
        .into_any_element()
}

fn page_error(route: Route, app: &ReinApp, palette: ReinPalette) -> AnyElement {
    ui::card(palette)
        .child(ui::empty_state(
            IconName::CircleAlert,
            "读不到这一页的数据",
            app.error.as_deref().unwrap_or("未知错误"),
            palette,
        ))
        .into_any_element()
}

pub fn render(
    route: Route,
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let Some(data) = app.page_data.get(&route).cloned() else {
        if let Some(error) = app.error.clone() {
            let mut page = v_flex()
                .gap_6()
                .child(ui::page_header(route, "读取失败", app.palette, None, None))
                .child(page_error(route, app, app.palette))
                .child(retry_button(route, app, cx));
            return page.into_any_element();
        }
        return loading_page(route, app.palette);
    };
    let palette = app.palette;
    match route {
        Route::Ai => render_ai(app, &data, window, cx),
        Route::AiModels => render_models(app, &data, window, cx),
        Route::AiKnowledge => render_knowledge(app, &data, window, cx),
        Route::AiFiles => render_files(app, &data, window, cx),
        Route::AiKnowledgeFiles => render_files(app, &data, window, cx),
        Route::AiFilesUsage => render_space(app, &data, window, cx),
        Route::AiFilesUsageLarge => render_large_files(app, &data, window, cx),
        Route::VoiceLayouts => render_voice_layouts(app, &data, window, cx),
        Route::Me => render_me(app, &data, window, cx),
        Route::MeFolder => render_folder(app, &data, window, cx),
        Route::MeProgram => render_program(app, &data, window, cx),
        _ => render_ai(app, &data, window, cx),
    }
}

fn render_ai(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let input = text_input(
        "ai-composer",
        "问点什么，或文字记一餐",
        "",
        false,
        window,
        cx,
    );
    bind_enter(
        &input,
        "ai-composer-enter",
        window,
        |app, window, cx| send_ai(app, window, cx),
        cx,
    );
    let history_open = view_bool(Route::Ai, "historyOpen", cx);
    let drafts_open = view_bool(Route::Ai, "draftsOpen", cx);
    let selected_chat = view_string(Route::Ai, "selectedChatId", cx);
    let messages = array(data, "messages")
        .iter()
        .filter(|message| !selected_chat.is_empty() && s(message, "chatId") == selected_chat)
        .cloned()
        .collect::<Vec<_>>();
    let chats = array(data, "chats");
    let memories = array(&data["memories"], "shards");
    let main = data["roles"]["main"]
        .as_object()
        .map(|_| data["roles"]["main"].clone());

    let header = h_flex()
        .items_center()
        .justify_between()
        .gap_4()
        .child(
            Button::new("ai-history")
                .ghost()
                .icon(IconName::ClockArrowDown)
                .label("历史")
                .selected(history_open)
                .on_click(cx.listener(move |this, _, _, cx| {
                    let open = !view_bool(Route::Ai, "historyOpen", cx);
                    set_field(Route::Ai, "historyOpen", open, cx);
                })),
        )
        .child(
            h_flex()
                .items_center()
                .gap_2()
                .child(
                    Button::new("ai-new-chat")
                        .primary()
                        .icon(IconName::Plus)
                        .label("新建对话")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::Ai, "selectedChatId", "", cx);
                            set_field(Route::Ai, "historyOpen", false, cx);
                        })),
                )
                .child(
                    Button::new("ai-models")
                        .ghost()
                        .icon(IconName::SlidersHorizontal)
                        .label("管理模型")
                        .on_click(cx.listener(move |this, _, _, cx| go(Route::AiModels, this, cx))),
                ),
        );

    let mut page = v_flex().gap_4().child(header);
    if history_open {
        page = page.child(render_ai_history(app, chats, window, cx));
    }
    if drafts_open {
        page = page.child(render_drafts(app, array(data, "drafts"), cx));
    }
    if let Some(error) = app.error.clone() {
        page = page.child(
            ui::card(app.palette)
                .border_color(rgb(app.palette.danger).alpha(0.35))
                .child(muted(error, 13., app.palette)),
        );
    }
    if !memories.is_empty() {
        let mut cards = v_flex().gap_2();
        for memory in memories
            .iter()
            .filter(|memory| s(memory, "origin") != "conversation")
            .take(3)
        {
            cards = cards.child(
                ui::card(app.palette)
                    .child(
                        h_flex()
                            .items_center()
                            .gap_2()
                            .child(Icon::new(IconName::Brain).small())
                            .child(heading(s(memory, "topic"), 14., app.palette)),
                    )
                    .child(muted(s(memory, "content"), 13., app.palette))
                    .child(
                        Button::new(format!("memory-open-{}", n(memory, "id")))
                            .ghost()
                            .small()
                            .label("知识库")
                            .on_click(
                                cx.listener(move |this, _, _, cx| go(Route::AiKnowledge, this, cx)),
                            ),
                    ),
            );
        }
        page = page.child(cards);
    }
    if messages.is_empty() {
        page = page.child(render_ai_board(app, data, chats, &input, window, cx));
    } else {
        let mut stream = v_flex().gap_3();
        for message in &messages {
            stream = stream.child(render_ai_message(app, message, window, cx));
        }
        page = page.child(stream);
    }

    let model_line = if let Some(model) = main {
        format!("主模型：{} · 安全文字工具已接入", s(&model, "name"))
    } else {
        "尚未配置主模型 · 可先使用安全文字工具".into()
    };
    let composer = ui::card(palette)
        .child(muted(model_line, 12., palette))
        .child(
            h_flex()
                .items_center()
                .gap_2()
                .child(Input::new(&input).cleanable(true).prefix(IconName::MessageCircle))
                .child(
                    Button::new("ai-send")
                        .primary()
                        .icon(IconName::ArrowUp)
                        .label("发送")
                        .disabled(is_busy("ai-send", cx))
                        .loading(is_busy("ai-send", cx))
                        .on_click(cx.listener(move |this, _, window, cx| send_ai(this, window, cx))),
                )
                .child(
                    Button::new("ai-attach")
                        .ghost()
                        .icon(IconName::Paperclip)
                        .label("文件库")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::AiFiles, "uploadHint", true, cx);
                            go(Route::AiFiles, this, cx);
                        })),
                ),
        )
        .child(muted(
            "可执行：文字记饮食、目标调整、历史检索、今日数据、周运动总结、记笔记。未接入的模型请求不会生成虚假回复。",
            12.,
            palette,
        ));
    page.child(composer).into_any_element()
}

fn render_ai_history(
    app: &mut ReinApp,
    chats: &[serde_json::Value],
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut list = ui::card(palette).child(section_head("历史", None, palette));
    list = list.child(
        h_flex()
            .flex_wrap()
            .gap_2()
            .child(
                Button::new("history-files")
                    .ghost()
                    .small()
                    .icon(IconName::Folder)
                    .label("文件")
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::AiFiles, this, cx))),
            )
            .child(
                Button::new("history-knowledge")
                    .ghost()
                    .small()
                    .icon(IconName::BookOpen)
                    .label("知识库")
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::AiKnowledge, this, cx))),
            )
            .child(
                Button::new("history-search")
                    .ghost()
                    .small()
                    .icon(IconName::Search)
                    .label("搜索历史")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        let input = text_input("ai-composer", "", "", false, window, cx);
                        input.update(cx, |input, cx| {
                            input.set_value("搜一下我的历史记录：", window, cx)
                        });
                    })),
            )
            .child(
                Button::new("history-drafts")
                    .ghost()
                    .small()
                    .icon(IconName::Archive)
                    .label("食物草稿箱")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::Ai, "draftsOpen", true, cx)
                    })),
            ),
    );
    list = list.child(heading("历史会话", 15., palette));
    if chats.is_empty() {
        list = list.child(ui::empty_state(
            IconName::ClockArrowDown,
            "还没有会话",
            "从下面选一件事开始。",
            app.palette,
        ));
    }
    for chat in chats {
        let id = s(chat, "id");
        list = list.child(
            Button::new(format!("chat-{id}"))
                .ghost()
                .w_full()
                .icon(IconName::Sparkles)
                .label(s(chat, "title"))
                .on_click(cx.listener(move |this, _, _, cx| select_chat(this, id.clone(), cx))),
        );
    }
    list.into_any_element()
}

fn render_drafts(
    app: &mut ReinApp,
    drafts: &[serde_json::Value],
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let mut card =
        ui::card(app.palette)
            .child(section_head("食物草稿箱", None, app.palette))
            .child(
                Button::new("drafts-close")
                    .ghost()
                    .small()
                    .label("关闭")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::Ai, "draftsOpen", false, cx)
                    })),
            );
    if drafts.is_empty() {
        card = card.child(ui::empty_state(
            IconName::Archive,
            "暂无草稿",
            "拍照识别后点「存草稿箱」，稍后可以回来继续改重量再写入。",
            app.palette,
        ));
    }
    for draft in drafts {
        let id = s(draft, "id");
        let names = array(draft, "items")
            .iter()
            .map(|item| s(item, "foodName"))
            .collect::<Vec<_>>()
            .join("、");
        card = card.child(
            h_flex()
                .items_center()
                .gap_3()
                .child(heading(names, 14., app.palette))
                .child(muted(s(draft, "createdAt"), 11., app.palette))
                .child(
                    Button::new(format!("draft-delete-{id}"))
                        .ghost()
                        .small()
                        .icon(IconName::Trash)
                        .label("删除")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let id = id.clone();
                            run_action(
                                this,
                                Route::Ai,
                                "draft-delete",
                                move |store| store.native_delete_draft(&id),
                                |_, _, cx| reload_route(Route::Ai, cx),
                                cx,
                            );
                        })),
                ),
        );
    }
    card.into_any_element()
}

fn reload_route(route: Route, cx: &mut Context<ReinApp>) {
    let app = cx
        .try_global::<crate::app::ActionBridge>()
        .map(|bridge| bridge.view.clone());
    if let Some(app) = app {
        cx.spawn(async move |_, cx| {
            let _ = app.update(cx, |app, cx| reload(app, route, cx));
        })
        .detach();
    }
}

fn select_chat(app: &mut ReinApp, id: String, cx: &mut Context<ReinApp>) {
    run_action(
        app,
        Route::Ai,
        "chat-select",
        move |store| store.native_chat(&id),
        |app, value, cx| {
            set_field(Route::Ai, "selectedChatId", s(&value["chat"], "id"), cx);
            if let Some(data) = app.page_data.get_mut(&Route::Ai) {
                data["messages"] = value["messages"].clone();
                let mut chats = array(data, "chats").to_vec();
                chats.retain(|chat| s(chat, "id") != s(&value["chat"], "id"));
                chats.insert(0, value["chat"].clone());
                data["chats"] = serde_json::json!(chats);
            }
            set_field(Route::Ai, "historyOpen", false, cx);
        },
        cx,
    );
}

fn render_ai_board(
    app: &mut ReinApp,
    data: &serde_json::Value,
    chats: &[serde_json::Value],
    input: &Entity<InputState>,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut board = v_flex().gap_6();
    let today = &data["today"];
    let intake = f(&today["intake"], "kcal").round() as i64;
    let target = f(&today["targets"], "kcal").round() as i64;
    let exercise = f(today, "exerciseKcal").round() as i64;
    let left = (target - intake).max(0);
    board = board.child(
        ui::card(palette)
            .child(
                h_flex()
                    .items_end()
                    .gap_2()
                    .child(heading(intake.to_string(), 32., palette))
                    .child(muted("大卡 · 已摄入", 13., palette))
                    .child(muted(
                        format!("目标 {target} · 还可吃 {left}"),
                        12.,
                        palette,
                    )),
            )
            .child(ui::progress(
                intake as f32 / target.max(1) as f32,
                palette.nutrition,
                palette,
            ))
            .child(muted(format!("运动消耗 {exercise} 大卡"), 12., palette)),
    );
    board = board.child(section_head(
        "做什么",
        Some("点一下只是把话递给你"),
        palette,
    ));
    let asks = [
        (
            "说一句记一餐",
            "描述吃了什么",
            "我刚吃了",
            IconName::MessageCircle,
        ),
        (
            "分析今日",
            "让 AI 看真实条目",
            "看看我今天的饮食摄入，分析一下结构和问题，并给出明天可以怎么调整的建议。",
            IconName::ChartPie,
        ),
        (
            "记一笔账",
            "说金额和用途",
            "帮我记一笔账：",
            IconName::Wallet,
        ),
        (
            "问训练",
            "看这周练了什么",
            "看一下我这周练了几次，帮我总结一下",
            IconName::Dumbbell,
        ),
        (
            "翻记录",
            "找以前提过的事",
            "搜一下我的历史记录里关于",
            IconName::Search,
        ),
        (
            "记一条",
            "随手记进知识库",
            "帮我记一条笔记：",
            IconName::NotebookPen,
        ),
    ];
    let mut grid = h_flex().flex_wrap().gap_3();
    for (label, hint, prompt, icon) in asks {
        let input = input.clone();
        grid = grid.child(
            Button::new(format!("ask-{label}"))
                .ghost()
                .w(px(220.))
                .icon(icon)
                .child(
                    v_flex()
                        .gap_1()
                        .child(heading(label, 14., palette))
                        .child(muted(hint, 12., palette)),
                )
                .on_click(move |_, window, cx| {
                    input.update(cx, |input, cx| input.set_value(prompt, window, cx));
                }),
        );
    }
    board = board.child(grid);
    board = board.child(ui::badge(
        "点一下只是把话递给你",
        palette.surface_secondary,
        palette.muted_foreground,
    ));
    board = board.child(section_head("接着聊", None, palette));
    if chats.is_empty() {
        board = board.child(ui::empty_state(
            IconName::TrendingUp,
            "还没有会话",
            "上面选一件事开始，或者直接在下面说话",
            palette,
        ));
    } else {
        for chat in chats.iter().take(4) {
            let id = s(chat, "id");
            board = board.child(
                Button::new(format!("recent-{id}"))
                    .ghost()
                    .w_full()
                    .icon(IconName::Sparkles)
                    .label(s(chat, "title"))
                    .on_click(cx.listener(move |this, _, _, cx| select_chat(this, id.clone(), cx))),
            );
        }
    }
    let _ = window;
    board.into_any_element()
}

fn render_ai_message(
    app: &mut ReinApp,
    message: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let user = s(message, "role") == "user";
    let kind = s(message, "kind");
    let id = s(message, "id");
    let text = s(message, "text");
    let mut bubble = ui::card(palette).max_w(px(760.)).child(muted(
        if user { "你" } else { "Rein" },
        11.,
        palette,
    ));
    if kind == "food-parse" {
        let payload = message_payload(message);
        let meal = view_string(Route::Ai, &format!("meal-{id}"), cx);
        let meal = if meal.is_empty() {
            "lunch".to_string()
        } else {
            meal
        };
        bubble = bubble.child(heading("文字识食", 16., palette));
        for item in array(&payload, "items") {
            bubble = bubble.child(
                h_flex()
                    .items_center()
                    .gap_3()
                    .child(heading(s(item, "foodName"), 14., palette))
                    .child(muted(
                        format!(
                            "{} g · {} 大卡",
                            f(item, "grams").round(),
                            f(item, "kcalEstimate").round()
                        ),
                        12.,
                        palette,
                    )),
            );
        }
        let mut meals = h_flex().gap_2();
        for (value, label) in [
            ("breakfast", "早餐"),
            ("lunch", "午餐"),
            ("dinner", "晚餐"),
            ("snack", "加餐"),
        ] {
            let message_id = id.clone();
            meals = meals.child(
                Button::new(format!("meal-{id}-{value}"))
                    .ghost()
                    .small()
                    .label(label)
                    .selected(meal == value)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::Ai, &format!("meal-{message_id}"), value, cx);
                    })),
            );
        }
        bubble = bubble.child(meals);
        if b(&payload, "committed") {
            bubble = bubble.child(ui::badge(
                "已加入记录",
                palette.success,
                palette.primary_foreground,
            ));
        } else {
            let commit_id = id.clone();
            bubble = bubble.child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new(format!("save-draft-{id}"))
                            .ghost()
                            .label("存草稿箱")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let payload = payload.clone();
                                run_action(
                                    this,
                                    Route::Ai,
                                    "draft-save",
                                    move |store| store.native_save_draft(payload),
                                    |_, _, cx| reload_route(Route::Ai, cx),
                                    cx,
                                );
                            })),
                    )
                    .child(
                        Button::new(format!("commit-{id}"))
                            .primary()
                            .label("加入记录")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let commit_id = commit_id.clone();
                                let meal = view_string(Route::Ai, &format!("meal-{commit_id}"), cx);
                                let meal = if meal.is_empty() {
                                    "lunch".to_string()
                                } else {
                                    meal
                                };
                                let date = this.date.clone();
                                run_action(
                                    this,
                                    Route::Ai,
                                    "food-commit",
                                    move |store| {
                                        store.native_commit_parse(&commit_id, &meal, &date)
                                    },
                                    |_, _, cx| reload_route(Route::Ai, cx),
                                    cx,
                                );
                            })),
                    ),
            );
        }
    } else {
        bubble = bubble.child(div().text_size(px(14.)).child(text));
        let payload = message_payload(message);
        if payload.get("proposal").is_some() {
            bubble = bubble.child(
                Button::new(format!("apply-target-{id}"))
                    .primary()
                    .small()
                    .label("应用目标")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        run_action(
                            this,
                            Route::Ai,
                            "target-apply",
                            move |store| store.native_apply_target(&id),
                            |_, _, cx| reload_route(Route::Ai, cx),
                            cx,
                        );
                    })),
            );
        }
    }
    if user {
        h_flex().justify_end().child(bubble).into_any_element()
    } else {
        h_flex().justify_start().child(bubble).into_any_element()
    }
}

pub(crate) fn ask_prompt(
    app: &mut ReinApp,
    prompt: String,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return;
    }
    let input = text_input(
        "ai-composer",
        "问点什么，或文字记一餐",
        "",
        false,
        window,
        cx,
    );
    input.update(cx, |state, cx| {
        state.set_value(prompt, window, cx);
    });
    send_ai(app, window, cx);
}

fn send_ai(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) {
    let input = stored_input("ai-composer", cx);
    let text = input_value(&input, cx).trim().to_string();
    if text.is_empty() {
        app.error = Some("先写一句要记录或查询的内容".into());
        cx.notify();
        return;
    }
    if is_busy("ai-send", cx) {
        return;
    }
    input.update(cx, |state, cx| {
        state.set_value("", window, cx);
    });
    let chat_id = view_string(Route::Ai, "selectedChatId", cx);
    let date = app.date.clone();
    let title = text.chars().take(16).collect::<String>();
    let request_text = text.clone();
    let store = app.store.clone();
    set_busy("ai-send", true, cx);
    app.error = None;
    cx.notify();
    cx.spawn(async move |this, cx| {
        let result = cx
            .background_spawn(async move { store.native_send(&request_text, &chat_id, &date).await })
            .await;
        let _ = this.update(cx, |app, cx| {
            set_busy("ai-send", false, cx);
            match result {
                Ok(value) => {
                    let chat_id = s(&value, "chatId");
                    set_field(Route::Ai, "selectedChatId", chat_id.clone(), cx);
                    if let Some(data) = app.page_data.get_mut(&Route::Ai) {
                        let mut messages = array(data, "messages").to_vec();
                        messages.retain(|message| {
                            s(message, "chatId") != chat_id
                                || s(message, "id") != s(&value["message"], "id")
                        });
                        messages.push(serde_json::json!({
                            "id": format!("local-user-{}", s(&value["message"], "id")),
                            "chatId": chat_id,
                            "role": "user",
                            "kind": "text",
                            "text": text,
                            "createdAt": value["message"]["createdAt"],
                        }));
                        messages.push(value["message"].clone());
                        data["messages"] = serde_json::json!(messages);
                        let mut chats = array(data, "chats").to_vec();
                        if let Some(chat) = chats.iter_mut().find(|chat| s(chat, "id") == chat_id) {
                            chat["title"] = serde_json::json!(title);
                        } else {
                            chats.insert(0, serde_json::json!({ "id": chat_id, "title": title, "createdAt": value["message"]["createdAt"], "updatedAt": value["message"]["createdAt"] }));
                        }
                        data["chats"] = serde_json::json!(chats);
                    }
                    cx.notify();
                }
                Err(error) => {
                    app.error = Some(error.to_string());
                    cx.notify();
                }
            }
        });
    })
    .detach();
}

fn render_models(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let needs_main = b(&data["roles"], "needsMainModel");
    let title = if needs_main {
        "配置 AI"
    } else {
        "管理模型"
    };
    let subtitle = if needs_main {
        "先配置一个能对话的模型"
    } else {
        "聊天、看图、语音与检索各用哪个模型"
    };
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(
                v_flex()
                    .gap_1()
                    .child(heading(title, 28., palette))
                    .child(muted(subtitle, 14., palette)),
            )
            .child(
                Button::new("add-provider")
                    .primary()
                    .icon(IconName::Plus)
                    .label("添加提供商")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        open_provider_form(this, None, window, cx)
                    })),
            ),
    );
    if let Some(error) = app.error.clone() {
        page = page.child(
            ui::card(palette)
                .child(muted(error, 13., palette))
                .child(retry_button(Route::AiModels, app, cx)),
        );
    }
    let mode = view_string(Route::AiModels, "panel", cx);
    if mode == "provider-form" {
        page = page.child(render_provider_form(app, window, cx));
    } else if mode == "model-form" {
        page = page.child(render_model_form(app, window, cx));
    } else if mode == "online" {
        page = page.child(render_online_panel(app, data, window, cx));
    } else if mode == "voice" {
        page = page.child(render_voice_panel(app, data, window, cx));
    } else if mode == "all-models" {
        page = page.child(render_all_models(app, data, window, cx));
    } else if let Some(provider_id) = view(Route::AiModels, cx)
        .get("providerId")
        .and_then(serde_json::Value::as_i64)
    {
        page = page.child(render_provider_detail(app, data, provider_id, window, cx));
    } else {
        let role = view_string(Route::AiModels, "pickerRole", cx);
        if !role.is_empty() {
            page = page.child(render_model_picker(app, data, &role, window, cx));
        }
    }

    if needs_main {
        page = page.child(
            ui::card(palette)
                .child(heading("先配置一个能对话的模型", 17., palette))
                .child(muted("添加服务商并拉取模型清单，或手动填写模型信息。配好后才能使用 AI 记录、语音和知识检索。", 13., palette))
                .child(
                    h_flex().gap_2()
                        .child(Button::new("setup-provider").label("添加服务商").on_click(cx.listener(move |this, _, window, cx| open_provider_form(this, None, window, cx))))
                        .child(Button::new("setup-model").ghost().label("手动添加模型").on_click(cx.listener(move |this, _, window, cx| open_model_form(this, None, window, cx)))),
                ),
        );
    }
    page = page.child(render_service_models(app, data, window, cx));
    page =
        page.child(
            Button::new("online-service")
                .ghost()
                .w_full()
                .icon(IconName::Server)
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading("Rein 在线服务", 15., palette))
                                .child(ui::badge(
                                    s(&data["online"], "statusText"),
                                    if s(&data["online"], "tone") == "ok" {
                                        palette.success
                                    } else {
                                        palette.surface_tertiary
                                    },
                                    palette.foreground,
                                )),
                        )
                        .child(muted(s(&data["online"], "accountText"), 12., palette)),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(Route::AiModels, "panel", "online", cx)
                })),
        );
    page = page.child(
        h_flex()
            .items_center()
            .justify_between()
            .child(heading("提供商", 16., palette))
            .child(
                Button::new("all-models")
                    .ghost()
                    .small()
                    .label(format!("全部模型（{}）›", array(data, "models").len()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::AiModels, "panel", "all-models", cx)
                    })),
            ),
    );
    let providers = array(data, "providers");
    if providers.is_empty() && !needs_main {
        page = page.child(ui::card(palette).child(ui::empty_state(
            IconName::Boxes,
            "还没有提供商",
            "添加一个服务商账号，拉一次模型列表就能逐条启用。",
            palette,
        )));
    }
    for provider in providers {
        let id = n(provider, "id");
        page = page.child(
            Button::new(format!("provider-{id}"))
                .ghost()
                .w_full()
                .icon(IconName::Boxes)
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading(s(provider, "name"), 15., palette))
                                .child(ui::badge(
                                    s(provider, "adapterLabel"),
                                    palette.surface_secondary,
                                    palette.muted_foreground,
                                )),
                        )
                        .child(muted(s(provider, "summary"), 12., palette)),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    update_view(
                        Route::AiModels,
                        move |object| {
                            object.insert("providerId".into(), serde_json::json!(id));
                            object.insert("panel".into(), serde_json::json!(""));
                        },
                        cx,
                    );
                })),
        );
    }
    page = page.child(
        Button::new("voice-service")
            .ghost()
            .w_full()
            .icon(IconName::Mic)
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(
                        h_flex()
                            .gap_2()
                            .child(heading("语音服务", 15., palette))
                            .child(ui::badge(
                                if b(&data["voice"], "configured") {
                                    "已连接"
                                } else {
                                    "未配置"
                                },
                                palette.surface_secondary,
                                palette.muted_foreground,
                            )),
                    )
                    .child(muted("识别与朗读的凭据", 12., palette))
                    .child(muted("音色与语速 · 连通性测试", 11., palette)),
            )
            .on_click(
                cx.listener(move |this, _, _, cx| set_field(Route::AiModels, "panel", "voice", cx)),
            ),
    );
    if data["roles"]["main"].is_object() {
        page = page.child(
            Button::new("ai-setup")
                .ghost()
                .w_full()
                .icon(IconName::Sparkles)
                .child(v_flex().flex_1().gap_1().child(heading("让 AI 帮我配置", 15., palette)).child(muted("检查缺失项、拉取模型并测试连接；密钥仍在配置表单里填写", 12., palette)))
                .on_click(cx.listener(move |this, _, window, cx| {
                    let input = text_input("ai-composer", "", "", false, window, cx);
                    input.update(cx, |input, cx| input.set_value("帮我检查模型与提供商的配置（主模型、语音识别、向量），缺什么请带我到对应配置表单；不要让我在聊天里贴 API Key，最后测试连接", window, cx));
                    go(Route::Ai, this, cx);
                })),
        );
    }
    page.into_any_element()
}

fn render_service_models(
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut card = ui::card(palette).child(section_head(
        "服务模型",
        Some("聊天 · 看图 · 语音识别 · 语义检索"),
        palette,
    ));
    for slot in array(&data["roles"], "slots") {
        let role = s(slot, "role");
        card = card.child(
            Button::new(format!("slot-{role}"))
                .ghost()
                .w_full()
                .disabled(!b(slot, "interactive"))
                .icon(match role.as_str() {
                    "vision" => IconName::Eye,
                    "asr" => IconName::Mic,
                    "embedding" => IconName::Boxes,
                    _ => IconName::MessageSquareText,
                })
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading(s(slot, "label"), 14., palette))
                                .child(ui::badge(
                                    if b(slot, "ok") {
                                        "已就绪"
                                    } else {
                                        "未就绪"
                                    },
                                    if b(slot, "ok") {
                                        palette.success
                                    } else {
                                        palette.surface_tertiary
                                    },
                                    palette.foreground,
                                )),
                        )
                        .child(heading(s(slot, "value"), 15., palette))
                        .child(muted(s(slot, "sub"), 12., palette)),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    let role = role.clone();
                    update_view(
                        Route::AiModels,
                        move |object| {
                            object.insert("pickerRole".into(), serde_json::json!(role));
                            object.insert("panel".into(), serde_json::json!(""));
                            object.remove("providerId");
                        },
                        cx,
                    );
                })),
        );
    }
    card.into_any_element()
}

fn render_model_picker(
    app: &mut ReinApp,
    data: &serde_json::Value,
    role: &str,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let is_llm = role == "llm";
    let mut card = ui::card(palette).child(section_head("选择模型", Some(role), palette));
    let close = Button::new("picker-close")
        .ghost()
        .small()
        .label("关闭")
        .on_click(
            cx.listener(move |this, _, _, cx| set_field(Route::AiModels, "pickerRole", "", cx)),
        );
    card = card.child(close);
    if role == "llm" || role == "vision" {
        if role == "vision" {
            for (value, label) in [
                ("auto", "自动选择支持视觉的模型"),
                ("off", "不另配视觉模型"),
            ] {
                card = card.child(
                    Button::new(format!("vision-{value}"))
                        .ghost()
                        .w_full()
                        .label(label)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            run_action(
                                this,
                                Route::AiModels,
                                "vision-ref",
                                move |store| store.native_set_vision_ref(value),
                                |_, _, cx| {
                                    set_field(Route::AiModels, "pickerRole", "", cx);
                                    reload_route(Route::AiModels, cx);
                                },
                                cx,
                            );
                        })),
                );
            }
        }
        for model in array(data, "models") {
            let id = n(model, "id");
            card = card.child(
                Button::new(format!("pick-model-{id}"))
                    .ghost()
                    .w_full()
                    .icon(IconName::Sparkles)
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(heading(s(model, "name"), 14., palette))
                            .child(muted(
                                format!(
                                    "{} · {}",
                                    s(model, "modelId"),
                                    if model["vision"] == serde_json::json!(true) {
                                        "支持视觉"
                                    } else {
                                        "对话"
                                    }
                                ),
                                12.,
                                palette,
                            )),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if is_llm {
                            run_action(
                                this,
                                Route::AiModels,
                                "model-default",
                                move |store| store.native_model_set_default(id),
                                |_, _, cx| {
                                    set_field(Route::AiModels, "pickerRole", "", cx);
                                    reload_route(Route::AiModels, cx);
                                },
                                cx,
                            );
                        }
                    })),
            );
        }
    } else if role == "embedding" {
        card = card.child(
            Button::new("embedding-keyword")
                .ghost()
                .w_full()
                .label("关键词检索（不用向量模型）")
                .on_click(cx.listener(move |this, _, _, cx| {
                    run_action(
                        this,
                        Route::AiModels,
                        "embedding-keyword",
                        |store| {
                            store.native_kb_settings(serde_json::json!({"embeddingMode":"keyword"}))
                        },
                        |_, _, cx| {
                            set_field(Route::AiModels, "pickerRole", "", cx);
                            reload_route(Route::AiModels, cx);
                        },
                        cx,
                    );
                })),
        );
        for model in array(&data["kb"]["embedCatalog"], "models") {
            let id = s(model, "id");
            card = card.child(
                Button::new(format!("embedding-{id}"))
                    .ghost()
                    .w_full()
                    .disabled(!b(model, "installed"))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(heading(s(model, "label"), 14., palette))
                            .child(muted(
                                format!(
                                    "{} 维 · {}",
                                    n(model, "dim"),
                                    if b(model, "installed") {
                                        "已下载"
                                    } else {
                                        "未下载"
                                    }
                                ),
                                12.,
                                palette,
                            )),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        run_action(
                            this,
                            Route::AiModels,
                            "embedding-local",
                            move |store| {
                                store.native_kb_settings(
                                    serde_json::json!({"embeddingMode":"local","localModel":id}),
                                )
                            },
                            |_, _, cx| {
                                set_field(Route::AiModels, "pickerRole", "", cx);
                                reload_route(Route::AiModels, cx);
                            },
                            cx,
                        );
                    })),
            );
        }
        for provider in array(data, "providers") {
            for model in array(provider, "models")
                .iter()
                .filter(|model| s(model, "kind") == "embedding")
            {
                let provider_id = n(provider, "id");
                let model_id = s(model, "modelId");
                card = card.child(
                    Button::new(format!("embedding-cloud-{provider_id}-{model_id}"))
                        .ghost()
                        .w_full()
                        .label(format!("{} · {}", s(provider, "name"), model_id))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let model_id = model_id.clone();
                            run_action(
                                this,
                                Route::AiModels,
                                "embedding-cloud",
                                move |store| {
                                    store.native_activate_provider_model(
                                        provider_id,
                                        &model_id,
                                        "embedding",
                                    )
                                },
                                |_, _, cx| {
                                    set_field(Route::AiModels, "pickerRole", "", cx);
                                    reload_route(Route::AiModels, cx);
                                },
                                cx,
                            );
                        })),
                );
            }
        }
    } else if role == "asr" {
        card = card.child(
            ui::card(palette)
                .child(heading("语音服务", 15., palette))
                .child(muted(
                    format!(
                        "{} · {}",
                        s(&data["voice"], "asrResourceId"),
                        if b(&data["voice"], "configured") {
                            "已配置"
                        } else {
                            "缺凭据"
                        }
                    ),
                    12.,
                    palette,
                ))
                .child(
                    Button::new("asr-voice-config")
                        .label("配置语音服务")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::AiModels, "panel", "voice", cx)
                        })),
                ),
        );
        for provider in array(data, "providers") {
            for model in array(provider, "models")
                .iter()
                .filter(|model| s(model, "kind") == "asr")
            {
                let provider_id = n(provider, "id");
                let model_id = s(model, "modelId");
                card = card.child(
                    Button::new(format!("asr-{provider_id}-{model_id}"))
                        .ghost()
                        .w_full()
                        .label(format!("{} · {}", s(provider, "name"), model_id))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let model_id = model_id.clone();
                            run_action(
                                this,
                                Route::AiModels,
                                "asr-activate",
                                move |store| {
                                    store.native_activate_provider_model(
                                        provider_id,
                                        &model_id,
                                        "asr",
                                    )
                                },
                                |_, _, cx| {
                                    set_field(Route::AiModels, "pickerRole", "", cx);
                                    reload_route(Route::AiModels, cx);
                                },
                                cx,
                            );
                        })),
                );
            }
        }
    }
    card.into_any_element()
}

fn open_provider_form(
    app: &mut ReinApp,
    provider: Option<serde_json::Value>,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) {
    let provider = provider.unwrap_or_else(|| serde_json::json!({}));
    let adapter = s(&provider, "adapter");
    let adapter = if adapter.is_empty() {
        "volc-ark".to_string()
    } else {
        adapter
    };
    for (key, value) in [
        ("provider-name", s(&provider, "name")),
        ("provider-base", s(&provider, "baseUrl")),
        ("provider-key", String::new()),
    ] {
        let input = text_input(key, "", &value, key == "provider-key", window, cx);
        input.update(cx, |input, cx| input.set_value(value, window, cx));
    }
    update_view(
        Route::AiModels,
        move |object| {
            object.insert("panel".into(), serde_json::json!("provider-form"));
            object.insert("providerDraft".into(), provider);
            object.insert("adapter".into(), serde_json::json!(adapter));
            object.remove("providerId");
        },
        cx,
    );
}

fn render_provider_form(
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let draft = view(Route::AiModels, cx);
    let adapter = view_string(Route::AiModels, "adapter", cx);
    let name = text_input("provider-name", "提供商昵称", "", false, window, cx);
    let base = text_input(
        "provider-base",
        "https://api.example.com/v1",
        "",
        false,
        window,
        cx,
    );
    let key = text_input("provider-key", "API Key（留空不改）", "", true, window, cx);
    let mut card = ui::card(palette).child(section_head(
        if draft.get("id").is_some() {
            "编辑提供商"
        } else {
            "添加提供商"
        },
        None,
        palette,
    ));
    let mut adapters = h_flex().flex_wrap().gap_2();
    for id in [
        "volc-ark",
        "dashscope",
        "deepseek",
        "siliconflow",
        "openai-compatible",
    ] {
        let label = adapter_label(id);
        adapters =
            adapters.child(
                Button::new(format!("adapter-{id}"))
                    .ghost()
                    .small()
                    .label(label)
                    .selected(adapter == id)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::AiModels, "adapter", id, cx)
                    })),
            );
    }
    card = card
        .child(adapters)
        .child(Input::new(&name).prefix(IconName::Boxes))
        .child(Input::new(&base).prefix(IconName::Link))
        .child(Input::new(&key).prefix(IconName::Lock));
    card =
        card.child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("provider-save")
                        .primary()
                        .label("保存")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            save_provider_form(this, window, cx)
                        })),
                )
                .child(
                    Button::new("provider-cancel")
                        .ghost()
                        .label("关闭")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::AiModels, "panel", "", cx);
                            set_field(Route::AiModels, "providerDraft", serde_json::json!({}), cx);
                        })),
                ),
        );
    card.into_any_element()
}

fn save_provider_form(app: &mut ReinApp, window: &mut Window, cx: &mut Context<ReinApp>) {
    let draft = view(Route::AiModels, cx);
    let input = serde_json::json!({
        "id": draft.get("id").and_then(serde_json::Value::as_i64),
        "adapter": view_string(Route::AiModels, "adapter", cx),
        "name": input_value(&text_input("provider-name", "", "", false, window, cx), cx),
        "baseUrl": input_value(&text_input("provider-base", "", "", false, window, cx), cx),
        "apiKey": input_value(&text_input("provider-key", "", "", true, window, cx), cx),
    });
    run_action(
        app,
        Route::AiModels,
        "provider-save",
        move |store| store.native_provider_save(input),
        |_, _, cx| {
            set_field(Route::AiModels, "panel", "", cx);
            reload_route(Route::AiModels, cx);
        },
        cx,
    );
}

fn render_provider_detail(
    app: &mut ReinApp,
    data: &serde_json::Value,
    provider_id: i64,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let Some(provider) = array(data, "providers")
        .iter()
        .find(|provider| n(provider, "id") == provider_id)
    else {
        return ui::empty_state(IconName::Boxes, "提供商不存在", "它可能已被删除。", palette)
            .into_any_element();
    };
    let mut card = ui::card(palette).child(section_head(
        &s(provider, "name"),
        Some(&s(provider, "adapterLabel")),
        palette,
    ));
    if let Some(error) = provider
        .get("lastError")
        .and_then(serde_json::Value::as_str)
    {
        card = card.child(muted(error, 12., palette));
    }
    let add_id = text_input("provider-model-id", "模型 ID", "", false, window, cx);
    let add_kind = view_string(Route::AiModels, "providerModelKind", cx);
    let add_kind = if add_kind.is_empty() {
        "llm".to_string()
    } else {
        add_kind
    };
    let add_kind_for_action = add_kind.clone();
    card = card.child(
        h_flex().gap_2().child(Input::new(&add_id)).child(
            Button::new("provider-model-add")
                .label("添加模型")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let model_id = input_value(&add_id, cx);
                    let add_kind_for_action = add_kind_for_action.clone();
                    run_action(
                        this,
                        Route::AiModels,
                        "provider-model-add",
                        move |store| {
                            store.native_provider_model_add(
                                provider_id,
                                &model_id,
                                &add_kind_for_action,
                            )
                        },
                        |_, _, cx| reload_route(Route::AiModels, cx),
                        cx,
                    );
                })),
        ),
    );
    let mut kinds = h_flex().gap_2();
    for kind in ["llm", "vision", "asr", "embedding"] {
        kinds = kinds.child(
            Button::new(format!("provider-kind-{kind}"))
                .ghost()
                .small()
                .label(kind)
                .selected(add_kind == kind)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(Route::AiModels, "providerModelKind", kind, cx)
                })),
        );
    }
    card = card.child(kinds);
    for model in array(provider, "models") {
        let model_id = s(model, "modelId");
        let kind = s(model, "kind");
        let activate_id = model_id.clone();
        let activate_kind = kind.clone();
        let remove_id = model_id.clone();
        card = card.child(
            h_flex()
                .items_center()
                .gap_2()
                .child(heading(model_id.clone(), 14., palette))
                .child(ui::badge(
                    kind.clone(),
                    palette.surface_secondary,
                    palette.muted_foreground,
                ))
                .child(
                    Button::new(format!("activate-{provider_id}-{model_id}"))
                        .small()
                        .label("启用")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let activate_id = activate_id.clone();
                            let activate_kind = activate_kind.clone();
                            run_action(
                                this,
                                Route::AiModels,
                                "provider-activate",
                                move |store| {
                                    store.native_activate_provider_model(
                                        provider_id,
                                        &activate_id,
                                        &activate_kind,
                                    )
                                },
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                )
                .child(
                    Button::new(format!("remove-model-{provider_id}-{model_id}"))
                        .ghost()
                        .small()
                        .icon(IconName::Trash)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let remove_id = remove_id.clone();
                            run_action(
                                this,
                                Route::AiModels,
                                "provider-model-remove",
                                move |store| {
                                    store.native_provider_model_remove(provider_id, &remove_id)
                                },
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                ),
        );
    }
    let provider_for_edit = provider.clone();
    card = card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("provider-fetch")
                    .label("拉取模型列表")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        run_action(
                            this,
                            Route::AiModels,
                            "provider-fetch",
                            move |store| store.native_provider_fetch(provider_id),
                            |_, _, cx| reload_route(Route::AiModels, cx),
                            cx,
                        );
                    })),
            )
            .child(
                Button::new("provider-edit")
                    .label("编辑")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        open_provider_form(this, Some(provider_for_edit.clone()), window, cx)
                    })),
            )
            .child(
                Button::new("provider-delete")
                    .ghost()
                    .icon(IconName::Trash)
                    .label("删除提供商")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        run_action(
                            this,
                            Route::AiModels,
                            "provider-delete",
                            move |store| store.native_provider_delete(provider_id),
                            |_, _, cx| {
                                update_view(
                                    Route::AiModels,
                                    |object| {
                                        object.remove("providerId");
                                    },
                                    cx,
                                );
                                reload_route(Route::AiModels, cx);
                            },
                            cx,
                        );
                    })),
            )
            .child(
                Button::new("provider-close")
                    .ghost()
                    .label("关闭")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        update_view(
                            Route::AiModels,
                            |object| {
                                object.remove("providerId");
                            },
                            cx,
                        )
                    })),
            ),
    );
    card.into_any_element()
}

fn open_model_form(
    app: &mut ReinApp,
    model: Option<serde_json::Value>,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) {
    let model = model.unwrap_or_else(|| serde_json::json!({}));
    for (key, field) in [
        ("model-name", "name"),
        ("model-base", "baseUrl"),
        ("model-id", "modelId"),
        ("model-key", "apiKey"),
    ] {
        let value = if key == "model-key" {
            String::new()
        } else {
            s(&model, field)
        };
        let input = text_input(key, "", &value, key == "model-key", window, cx);
        input.update(cx, |input, cx| input.set_value(value, window, cx));
    }
    update_view(
        Route::AiModels,
        move |object| {
            object.insert("panel".into(), serde_json::json!("model-form"));
            object.insert("modelDraft".into(), model);
        },
        cx,
    );
}

fn render_model_form(
    app: &mut ReinApp,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let name = text_input("model-name", "模型显示名", "", false, window, cx);
    let base = text_input(
        "model-base",
        "https://api.example.com/v1",
        "",
        false,
        window,
        cx,
    );
    let id = text_input("model-id", "模型 ID", "", false, window, cx);
    let key = text_input("model-key", "API Key（留空不改）", "", true, window, cx);
    ui::card(palette)
        .child(section_head("手动添加模型", None, palette))
        .child(Input::new(&name))
        .child(Input::new(&base))
        .child(Input::new(&id))
        .child(Input::new(&key))
        .child(h_flex().gap_2()
            .child(Button::new("model-save").primary().label("保存").on_click(cx.listener(move |this, _, window, cx| {
                let draft = view(Route::AiModels, cx);
                let input = serde_json::json!({
                    "id": draft.get("id").and_then(serde_json::Value::as_i64),
                    "name": input_value(&name, cx),
                    "provider": draft.get("provider").and_then(serde_json::Value::as_str).unwrap_or("openai-compatible"),
                    "baseUrl": input_value(&base, cx),
                    "modelId": input_value(&id, cx),
                    "apiKey": input_value(&key, cx),
                    "isDefault": draft.get("isDefault").and_then(serde_json::Value::as_bool).unwrap_or(false),
                });
                run_action(this, Route::AiModels, "model-save", move |store| store.native_model_save(input), |_, _, cx| { set_field(Route::AiModels, "panel", "", cx); reload_route(Route::AiModels, cx); }, cx);
            })))
            .child(Button::new("model-cancel").ghost().label("关闭").on_click(cx.listener(move |this, _, _, cx| set_field(Route::AiModels, "panel", "", cx)))))
        .into_any_element()
}

fn render_all_models(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut card = ui::card(palette).child(section_head("全部模型", None, palette));
    for model in array(data, "models") {
        let id = n(model, "id");
        let model_for_edit = model.clone();
        card = card.child(
            h_flex()
                .items_center()
                .gap_2()
                .child(heading(s(model, "name"), 14., palette))
                .child(muted(s(model, "modelId"), 12., palette))
                .child(if b(model, "isDefault") {
                    ui::badge("默认", palette.primary, palette.primary_foreground)
                } else {
                    div()
                })
                .child(
                    Button::new(format!("model-edit-{id}"))
                        .ghost()
                        .small()
                        .label("编辑")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            open_model_form(this, Some(model_for_edit.clone()), window, cx)
                        })),
                )
                .child(
                    Button::new(format!("model-delete-{id}"))
                        .ghost()
                        .small()
                        .icon(IconName::Trash)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            run_action(
                                this,
                                Route::AiModels,
                                "model-delete",
                                move |store| store.native_model_delete(id),
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                ),
        );
    }
    card.into_any_element()
}

fn render_online_panel(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let base = text_input(
        "online-base",
        "服务地址",
        &s(&data["online"], "baseUrl"),
        false,
        window,
        cx,
    );
    let key = text_input("online-key", "rein_sk_…（留空不改）", "", true, window, cx);
    let mut card = ui::card(palette)
        .child(section_head(
            "Rein 在线服务",
            Some(&s(&data["online"], "statusText")),
            palette,
        ))
        .child(muted(s(&data["online"], "accountText"), 13., palette))
        .child(Input::new(&base))
        .child(Input::new(&key))
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("online-save")
                        .primary()
                        .label("保存")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let base = input_value(&base, cx);
                            let key = input_value(&key, cx);
                            run_action(
                                this,
                                Route::AiModels,
                                "online-save",
                                move |store| store.native_online_save(&base, &key),
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                )
                .child(
                    Button::new("online-refresh")
                        .label("获取模型列表")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            run_action(
                                this,
                                Route::AiModels,
                                "online-refresh",
                                |store| store.native_online_refresh(),
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                )
                .child(Button::new("online-close").ghost().label("关闭").on_click(
                    cx.listener(move |this, _, _, cx| set_field(Route::AiModels, "panel", "", cx)),
                )),
        );
    if let Some(models) = data["online"]["catalog"]
        .get("models")
        .and_then(serde_json::Value::as_array)
    {
        for model in models {
            card = card.child(
                h_flex()
                    .gap_2()
                    .child(heading(s(model, "id"), 14., palette))
                    .child(muted(s(model, "providerName"), 12., palette)),
            );
        }
    }
    card.into_any_element()
}

fn render_voice_panel(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let app_key = text_input(
        "voice-app-key",
        "App ID / API Key（留空不改）",
        "",
        true,
        window,
        cx,
    );
    let access_key = text_input(
        "voice-access-key",
        "Access Token（legacy，留空不改）",
        "",
        true,
        window,
        cx,
    );
    let resource = text_input(
        "voice-resource",
        "ASR Resource-Id",
        &s(&data["voice"], "asrResourceId"),
        false,
        window,
        cx,
    );
    let voice = text_input(
        "voice-name",
        "朗读音色",
        &s(&data["voice"], "voiceName"),
        false,
        window,
        cx,
    );
    ui::card(palette)
        .child(section_head(
            "语音服务",
            Some(if b(&data["voice"], "configured") {
                "已连接"
            } else {
                "未配置"
            }),
            palette,
        ))
        .child(muted("识别与朗读的凭据", 13., palette))
        .child(Input::new(&app_key))
        .child(Input::new(&access_key))
        .child(Input::new(&resource))
        .child(Input::new(&voice))
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("voice-save")
                        .primary()
                        .label("保存")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let patch = serde_json::json!({
                                "appKey": input_value(&app_key, cx),
                                "accessKey": input_value(&access_key, cx),
                                "asrResourceId": input_value(&resource, cx),
                                "voiceName": input_value(&voice, cx),
                            });
                            run_action(
                                this,
                                Route::AiModels,
                                "voice-save",
                                move |store| store.native_voice_save(patch),
                                |_, _, cx| reload_route(Route::AiModels, cx),
                                cx,
                            );
                        })),
                )
                .child(Button::new("voice-close").ghost().label("关闭").on_click(
                    cx.listener(move |this, _, _, cx| set_field(Route::AiModels, "panel", "", cx)),
                )),
        )
        .into_any_element()
}

fn render_knowledge(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let settings_open = view_bool(Route::AiKnowledge, "settingsOpen", cx);
    let editor_open = view_bool(Route::AiKnowledge, "editorOpen", cx);
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(
                v_flex()
                    .gap_1()
                    .child(heading("知识库", 28., palette))
                    .child(muted("让 AI 记得住你", 14., palette)),
            )
            .child(
                Button::new("kb-settings")
                    .ghost()
                    .icon(IconName::Settings2)
                    .label("检索设置")
                    .selected(settings_open)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::AiKnowledge, "settingsOpen", !settings_open, cx)
                    })),
            ),
    );
    if let Some(error) = app.error.clone() {
        page = page.child(ui::card(palette).child(muted(error, 13., palette)));
    }
    let query = text_input("kb-query", "关键词，留空看最近内容", "", false, window, cx);
    bind_enter(
        &query,
        "kb-query-enter",
        window,
        |app, _, cx| search_knowledge(app, cx),
        cx,
    );
    let mut search_card = ui::card(palette)
        .child(section_head(
            "检索",
            Some(mode_label(&s(&data["kb"]["settings"], "embeddingMode"))),
            palette,
        ))
        .child(
            h_flex()
                .gap_2()
                .child(Input::new(&query).prefix(IconName::Search))
                .child(
                    Button::new("kb-search")
                        .primary()
                        .label("搜索")
                        .loading(is_busy("kb-search", cx))
                        .on_click(cx.listener(move |this, _, _, cx| search_knowledge(this, cx))),
                ),
        );
    if let Some(hits) = app
        .page_data
        .get(&Route::AiKnowledge)
        .and_then(|data| data.get("hits"))
        .and_then(serde_json::Value::as_array)
    {
        if hits.is_empty() {
            search_card = search_card.child(ui::empty_state(
                IconName::Search,
                "没有命中",
                "换个更短的关键词再试",
                palette,
            ));
        }
        for hit in hits {
            let id = n(hit, "id");
            search_card = search_card.child(
                Button::new(format!("kb-hit-{id}"))
                    .ghost()
                    .w_full()
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(
                                h_flex()
                                    .gap_2()
                                    .child(ui::badge(
                                        source_label(&s(hit, "sourceType")),
                                        palette.primary,
                                        palette.primary_foreground,
                                    ))
                                    .child(muted(s(hit, "occurredOn"), 11., palette)),
                            )
                            .child(heading(s(hit, "title"), 15., palette))
                            .child(muted(s(hit, "snippet"), 13., palette)),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| open_kb_reader(this, id, cx))),
            );
        }
    }
    page = page.child(search_card);
    page = page.child(render_memory_card(app, data, cx));
    let mut files_card =
        ui::card(palette)
            .child(section_head("文件", None, palette))
            .child(
                h_flex()
                    .gap_2()
                    .child(
                        Button::new("kb-files")
                            .ghost()
                            .icon(IconName::FolderOpen)
                            .label("文件库")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                go(Route::AiKnowledgeFiles, this, cx)
                            })),
                    )
                    .child(
                        Button::new("kb-new-note")
                            .ghost()
                            .icon(IconName::FilePlus)
                            .label("新建笔记")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                set_field(Route::AiKnowledge, "editorOpen", true, cx)
                            })),
                    ),
            )
            .child(ui::badge(
                "笔记、文档与记录都存在 AI 工作区",
                palette.surface_secondary,
                palette.muted_foreground,
            ));
    if editor_open {
        let path = text_input("note-path", "笔记/训练笔记.md", "", false, window, cx);
        let content = text_area("note-content", "markdown 正文", "", 10, window, cx);
        files_card =
            files_card
                .child(Input::new(&path))
                .child(Textarea::new(&content).h(px(220.)))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            Button::new("note-create")
                                .primary()
                                .label("创建")
                                .on_click(cx.listener(move |this, _, _, cx| create_note(this, cx))),
                        )
                        .child(Button::new("note-close").ghost().label("关闭").on_click(
                            cx.listener(move |this, _, _, cx| {
                                set_field(Route::AiKnowledge, "editorOpen", false, cx)
                            }),
                        )),
                );
    }
    page = page.child(files_card);
    if let Some(reader) = view(Route::AiKnowledge, cx).get("reader").cloned() {
        page = page.child(render_kb_reader(app, &reader, cx));
    }
    let duplicates = array(&data["memories"], "duplicates");
    let events = array(&data["memories"], "events");
    if !duplicates.is_empty() || !events.is_empty() {
        let mut audit = ui::card(palette).child(section_head("整理线索", None, palette));
        for duplicate in duplicates {
            audit = audit.child(muted(
                format!(
                    "相似度 {:.2} · {}\n{}",
                    f(duplicate, "score"),
                    s(duplicate, "aContent"),
                    s(duplicate, "bContent")
                ),
                12.,
                palette,
            ));
        }
        for event in events.iter().take(3) {
            audit = audit.child(muted(
                format!(
                    "{} · {}：{}",
                    s(event, "at").chars().take(16).collect::<String>(),
                    event_label(&s(event, "event")),
                    s(event, "content")
                ),
                12.,
                palette,
            ));
        }
        page = page.child(audit);
    }
    if settings_open {
        page = page.child(render_kb_settings(app, data, window, cx));
    }
    page.into_any_element()
}

fn search_knowledge(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let query = input_value(&stored_input("kb-query", cx), cx);
    run_action(
        app,
        Route::AiKnowledge,
        "kb-search",
        move |store| store.native_kb_search(&query),
        |app, value, cx| {
            if let Some(data) = app.page_data.get_mut(&Route::AiKnowledge) {
                data["hits"] = value;
            }
            cx.notify();
        },
        cx,
    );
}

fn create_note(app: &mut ReinApp, cx: &mut Context<ReinApp>) {
    let path = input_value(&stored_input("note-path", cx), cx);
    let content = textarea_value(&stored_textarea("note-content", cx), cx);
    if path.trim().is_empty() || content.trim().is_empty() {
        app.error = Some("路径与正文不能为空".into());
        cx.notify();
        return;
    }
    run_action(
        app,
        Route::AiKnowledge,
        "note-create",
        move |store| store.native_kb_write(&path, &content),
        |_, _, cx| {
            set_field(Route::AiKnowledge, "editorOpen", false, cx);
            reload_route(Route::AiKnowledge, cx);
        },
        cx,
    );
}

fn render_memory_card(
    app: &mut ReinApp,
    data: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let state = view_string(Route::AiKnowledge, "memoryState", cx);
    let state = if state.is_empty() {
        "active".to_string()
    } else {
        state
    };
    let origin = view_string(Route::AiKnowledge, "memoryOrigin", cx);
    let origin = if origin.is_empty() {
        "curated".to_string()
    } else {
        origin
    };
    let shards = if let Some(filtered) = view(Route::AiKnowledge, cx)
        .get("filteredMemories")
        .and_then(serde_json::Value::as_array)
    {
        filtered.clone()
    } else {
        array(&data["memories"], "shards")
            .iter()
            .filter(|memory| {
                (state == "all" || s(memory, "state") == state)
                    && (origin == "all"
                        || (origin == "curated" && s(memory, "origin") != "conversation")
                        || s(memory, "origin") == origin)
            })
            .cloned()
            .collect()
    };
    let stats = &data["memories"]["stats"];
    let mut card = ui::card(palette).child(section_head(
        "长期记忆",
        Some(&format!("{} 条", shards.len())),
        palette,
    ));
    let mut states = h_flex().flex_wrap().gap_2();
    for (value, label) in [
        ("active", "活跃"),
        ("dormant", "休眠"),
        ("archived", "归档"),
        ("all", "全部"),
    ] {
        let origin_for_click = origin.clone();
        states = states.child(
            Button::new(format!("memory-state-{value}"))
                .ghost()
                .small()
                .label(label)
                .selected(state == value)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_memory_filter(this, value, &origin_for_click, cx)
                })),
        );
    }
    let mut origins = h_flex()
        .flex_wrap()
        .gap_2()
        .child(muted("来源", 12., palette));
    for (value, label) in [
        ("curated", "精选"),
        ("manual_write", "手动"),
        ("dream_summary", "梦境"),
        ("marked_important", "重要"),
        ("conversation", "对话"),
        ("all", "全部"),
    ] {
        let state_for_click = state.clone();
        origins = origins.child(
            Button::new(format!("memory-origin-{value}"))
                .ghost()
                .small()
                .label(label)
                .selected(origin == value)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_memory_filter(this, &state_for_click, value, cx)
                })),
        );
    }
    card = card.child(states).child(origins);
    card = card.child(muted(
        format!(
            "{} 条活跃、{} 条休眠记忆（含对话分片） · {} 条会注入对话（预算 {} tokens）",
            n(stats, "active"),
            n(stats, "dormant"),
            n(stats, "injected"),
            n(stats, "budgetTokens")
        ),
        12.,
        palette,
    ));
    card = card.child(
        h_flex()
            .gap_2()
            .child(
                Button::new("memory-sweep")
                    .ghost()
                    .label("衰减维护")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        run_action(
                            this,
                            Route::AiKnowledge,
                            "memory-sweep",
                            |store| store.native_memory_sweep(),
                            |_, _, cx| reload_route(Route::AiKnowledge, cx),
                            cx,
                        );
                    })),
            )
            .child(
                Button::new("memory-dream")
                    .ghost()
                    .icon(IconName::Sparkles)
                    .label("AI 整理")
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::AiModels, this, cx))),
            ),
    );
    if shards.is_empty() {
        card = card.child(ui::empty_state(
            IconName::Brain,
            "还没有长期记忆",
            "默认会在每次会话结束时自动提炼。也可以直接对 AI 说「记住……」",
            palette,
        ));
    }
    for memory in &shards {
        let id = n(memory, "id");
        let confirming = view_i64(Route::AiKnowledge, &format!("delete-{id}"), cx) == 1;
        let mut row = ui::card(palette)
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .child(ui::badge(
                        memory_type_label(&s(memory, "memType")),
                        palette.primary,
                        palette.primary_foreground,
                    ))
                    .child(ui::badge(
                        origin_label(&s(memory, "origin")),
                        palette.surface_secondary,
                        palette.muted_foreground,
                    ))
                    .child(ui::badge(
                        state_label(&s(memory, "state")),
                        palette.surface_secondary,
                        palette.muted_foreground,
                    ))
                    .child(muted(
                        format!(
                            "稳定期 {:.0} 天 · 强度 {:.2}",
                            f(memory, "stability"),
                            f(memory, "effectiveWeight")
                        ),
                        11.,
                        palette,
                    )),
            )
            .child(div().text_size(px(14.)).child(s(memory, "content")));
        row =
            row.child(
                h_flex()
                    .gap_2()
                    .child(if s(memory, "state") == "archived" {
                        Button::new(format!("memory-restore-{id}"))
                            .ghost()
                            .small()
                            .icon(IconName::RotateCcw)
                            .label("恢复")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                memory_action(this, "restore", id, cx)
                            }))
                    } else {
                        Button::new(format!("memory-archive-{id}"))
                            .ghost()
                            .small()
                            .icon(IconName::Archive)
                            .label("归档")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                memory_action(this, "archive", id, cx)
                            }))
                    })
                    .child(
                        Button::new(format!("memory-important-{id}"))
                            .ghost()
                            .small()
                            .icon(IconName::Star)
                            .label("重要")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                memory_action(this, "important", id, cx)
                            })),
                    )
                    .child(
                        Button::new(format!("memory-delete-{id}"))
                            .ghost()
                            .small()
                            .icon(IconName::Trash)
                            .label(if confirming { "确认删除" } else { "删除" })
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if confirming {
                                    memory_action(this, "delete", id, cx);
                                } else {
                                    set_field(Route::AiKnowledge, &format!("delete-{id}"), 1, cx);
                                }
                            })),
                    ),
            );
        card = card.child(row);
    }
    card.into_any_element()
}

fn view_i64(route: Route, key: &str, cx: &Context<ReinApp>) -> i64 {
    view(route, cx)
        .get(key)
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0)
}

fn set_memory_filter(app: &mut ReinApp, state: &str, origin: &str, cx: &mut Context<ReinApp>) {
    let state = state.to_string();
    let origin = origin.to_string();
    set_field(Route::AiKnowledge, "memoryState", state.as_str(), cx);
    set_field(Route::AiKnowledge, "memoryOrigin", origin.as_str(), cx);
    run_action(
        app,
        Route::AiKnowledge,
        "memory-filter",
        move |store| store.native_memory_list(&state, &origin),
        |app, value, cx| {
            update_view(
                Route::AiKnowledge,
                move |object| {
                    object.insert("filteredMemories".into(), value);
                },
                cx,
            );
            cx.notify();
        },
        cx,
    );
}

fn memory_action(app: &mut ReinApp, action: &str, id: i64, cx: &mut Context<ReinApp>) {
    let action = action.to_string();
    run_action(
        app,
        Route::AiKnowledge,
        "memory-action",
        move |store| store.native_memory_action(&action, id),
        |_, _, cx| reload_route(Route::AiKnowledge, cx),
        cx,
    );
}

fn render_kb_settings(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let settings = &data["kb"]["settings"];
    let status = &data["kb"]["status"];
    let mode = view_string(Route::AiKnowledge, "mode", cx);
    let mode = if mode.is_empty() {
        s(settings, "embeddingMode")
    } else {
        mode
    };
    let mut card = ui::card(palette).child(section_head("检索设置", None, palette));
    card = card.child(heading("索引概况", 15., palette)).child(
        h_flex()
            .gap_4()
            .child(ui::metric(
                "条目",
                n(status, "docs").to_string(),
                "",
                palette.primary,
                palette,
            ))
            .child(ui::metric(
                "分段",
                n(status, "chunks").to_string(),
                "",
                palette.campus,
                palette,
            ))
            .child(ui::metric(
                "向量",
                n(status, "vectors").to_string(),
                "",
                palette.sports,
                palette,
            ))
            .child(ui::metric(
                "待更新",
                n(status, "pending").to_string(),
                "",
                palette.nutrition,
                palette,
            )),
    );
    card = card.child(heading("检索模式", 15., palette));
    let mut modes = h_flex().gap_2();
    for (value, label) in [
        ("keyword", "关键词"),
        ("local", "本地模型"),
        ("cloud", "云端"),
    ] {
        modes = modes.child(
            Button::new(format!("kb-mode-{value}"))
                .ghost()
                .label(label)
                .selected(mode == value)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(Route::AiKnowledge, "mode", value, cx);
                    run_action(
                        this,
                        Route::AiKnowledge,
                        "kb-mode",
                        move |store| {
                            store.native_kb_settings(serde_json::json!({"embeddingMode":value}))
                        },
                        |_, _, cx| reload_route(Route::AiKnowledge, cx),
                        cx,
                    );
                })),
        );
    }
    card = card.child(modes).child(muted(
        match mode.as_str() {
            "local" => "在设备上运行本地语义模型（需先下载），意思相近也能搜到，数据不出设备。",
            "cloud" => "调用兼容 OpenAI 的云端服务，速度快；索引文本会发送给该服务商。",
            _ => "按字面关键词匹配，零配置、所有设备可用，改完立即生效。",
        },
        12.,
        palette,
    ));
    if mode == "cloud" {
        let base = text_input(
            "kb-cloud-base",
            "https://api.example.com/v1",
            settings
                .get("cloudBaseUrl")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            false,
            window,
            cx,
        );
        let key = text_input("kb-cloud-key", "密钥（留空不改）", "", true, window, cx);
        let model = text_input(
            "kb-cloud-model",
            "bge-m3",
            settings
                .get("cloudModel")
                .and_then(serde_json::Value::as_str)
                .unwrap_or(""),
            false,
            window,
            cx,
        );
        card = card.child(Input::new(&base)).child(Input::new(&key)).child(Input::new(&model)).child(Button::new("kb-cloud-save").primary().label("应用").on_click(cx.listener(move |this, _, _, cx| {
            let patch = serde_json::json!({"embeddingMode":"cloud","cloudBaseUrl":input_value(&base,cx),"cloudApiKey":input_value(&key,cx),"cloudModel":input_value(&model,cx)});
            run_action(this, Route::AiKnowledge, "kb-cloud-save", move |store| store.native_kb_settings(patch), |_, _, cx| reload_route(Route::AiKnowledge, cx), cx);
        })));
    }
    if mode == "local" {
        for model in array(&data["kb"]["embedCatalog"], "models") {
            let id = s(model, "id");
            card = card.child(h_flex().items_center().gap_2().child(heading(s(model, "label"), 14., palette)).child(muted(format!("{} 维 · {}", n(model, "dim"), human_bytes(n(model, "bytes"))), 12., palette)).child(ui::badge(if b(model, "installed") { "已下载" } else { "未下载" }, palette.surface_secondary, palette.muted_foreground)).child(Button::new(format!("kb-local-{id}")).small().label("使用").disabled(!b(model, "installed")).on_click(cx.listener(move |this, _, _, cx| {
                let id = id.clone();
                run_action(this, Route::AiKnowledge, "kb-local", move |store| store.native_kb_settings(serde_json::json!({"embeddingMode":"local","localModel":id})), |_, _, cx| reload_route(Route::AiKnowledge, cx), cx);
            }))));
        }
    }
    card = card.child(
        Button::new("kb-reindex")
            .ghost()
            .icon(IconName::RefreshCw)
            .label("重建索引")
            .on_click(cx.listener(move |this, _, _, cx| {
                run_action(
                    this,
                    Route::AiKnowledge,
                    "kb-reindex",
                    |store| store.native_kb_reindex(),
                    |_, _, cx| reload_route(Route::AiKnowledge, cx),
                    cx,
                );
            })),
    );
    card = card.child(heading("索引范围", 15., palette)).child(muted(
        "告诉 AI 可以从哪些记录里找知识，点一下即生效。",
        12.,
        palette,
    ));
    let enabled = settings
        .get("sourcesEnabled")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    for (group, sources) in [
        ("训练与身体", ["workout", "plan", "body_metric"].as_slice()),
        (
            "饮食与方案",
            ["meal", "food", "program", "program_meal"].as_slice(),
        ),
        ("日程与任务", ["todo"].as_slice()),
        (
            "对话与记忆",
            ["voice_memo", "chat_message", "memory"].as_slice(),
        ),
    ] {
        card = card.child(heading(group, 13., palette));
        let mut toggles = h_flex().flex_wrap().gap_2();
        for source in sources {
            let on = enabled
                .get(*source)
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true);
            let enabled = enabled.clone();
            toggles = toggles.child(
                Button::new(format!("kb-source-{source}"))
                    .ghost()
                    .small()
                    .label(source_label(source))
                    .selected(on)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let mut next = enabled.clone();
                        if !next.is_object() {
                            next = serde_json::json!({});
                        }
                        next[*source] = serde_json::json!(!on);
                        run_action(
                            this,
                            Route::AiKnowledge,
                            "kb-source",
                            move |store| {
                                store.native_kb_settings(serde_json::json!({"sourcesEnabled":next}))
                            },
                            |_, _, cx| reload_route(Route::AiKnowledge, cx),
                            cx,
                        );
                    })),
            );
        }
        card = card.child(toggles);
    }
    for (key, label) in [
        ("autoMemory", "会话结束时自动提炼长期记忆"),
        (
            "autoConsolidate",
            "定期整理记忆库（合并重复、归档噪声，每天最多一次）",
        ),
    ] {
        let on = b(settings, key);
        card = card.child(
            Button::new(format!("kb-toggle-{key}"))
                .ghost()
                .w_full()
                .label(label)
                .selected(on)
                .on_click(cx.listener(move |this, _, _, cx| {
                    run_action(
                        this,
                        Route::AiKnowledge,
                        "kb-toggle",
                        move |store| store.native_kb_settings(serde_json::json!({key:!on})),
                        |_, _, cx| reload_route(Route::AiKnowledge, cx),
                        cx,
                    );
                })),
        );
    }
    card.into_any_element()
}

fn open_kb_reader(app: &mut ReinApp, id: i64, cx: &mut Context<ReinApp>) {
    run_action(
        app,
        Route::AiKnowledge,
        "kb-read",
        move |store| store.native_kb_read(id, "l2", 0, 64),
        |_, value, cx| {
            update_view(
                Route::AiKnowledge,
                move |object| {
                    object.insert("reader".into(), value);
                },
                cx,
            );
        },
        cx,
    );
}

fn render_kb_reader(
    app: &mut ReinApp,
    reader: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut card = ui::card(palette).child(section_head(
        &s(reader, "title"),
        reader.get("path").and_then(serde_json::Value::as_str),
        palette,
    ));
    for chunk in array(reader, "chunks") {
        card = card.child(div().text_size(px(14.)).child(s(chunk, "text")));
    }
    card = card.child(
        Button::new("kb-reader-close")
            .ghost()
            .label("关闭")
            .on_click(cx.listener(move |this, _, _, cx| {
                update_view(
                    Route::AiKnowledge,
                    |object| {
                        object.remove("reader");
                    },
                    cx,
                )
            })),
    );
    card.into_any_element()
}

fn open_kb_in_files(app: &mut ReinApp, id: i64, cx: &mut Context<ReinApp>) {
    run_action(
        app,
        Route::AiFiles,
        "kb-file-read",
        move |store| store.native_kb_read(id, "l2", 0, 64),
        |app, value, cx| {
            update_view(
                Route::AiFiles,
                move |object| {
                    object.insert(
                        "reader".into(),
                        serde_json::json!({ "detail": value, "file": null }),
                    );
                },
                cx,
            );
            go(Route::AiFiles, app, cx);
        },
        cx,
    );
}

fn render_files(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let reader = view(Route::AiFiles, cx).get("reader").cloned();
    let usage = &data["files"]["usage"];
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(heading("AI工作区", 28., palette))
            .child(
                Button::new("files-space")
                    .ghost()
                    .icon(IconName::HardDrive)
                    .label(if n(usage, "totalBytes") > 0 {
                        human_bytes(n(usage, "totalBytes"))
                    } else {
                        "空间总览".into()
                    })
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::AiFilesUsage, this, cx))),
            ),
    );
    if let Some(reader) = reader {
        page = page.child(render_file_reader(app, &reader, window, cx));
        return page.into_any_element();
    }
    let path = view_string(Route::AiFiles, "currentPath", cx);
    let listing = view(Route::AiFiles, cx)
        .get("listing")
        .cloned()
        .unwrap_or_else(|| data["files"]["root"].clone());
    if !path.is_empty() {
        let mut crumbs = h_flex().flex_wrap().gap_2().child(
            Button::new("files-root")
                .ghost()
                .small()
                .label("AI工作区")
                .on_click(cx.listener(move |this, _, _, cx| {
                    run_action(
                        this,
                        Route::AiFiles,
                        "files-list",
                        |store| store.native_kb_list(""),
                        |_, value, cx| {
                            update_view(
                                Route::AiFiles,
                                move |object| {
                                    object.insert("listing".into(), value);
                                    object.insert("currentPath".into(), serde_json::json!(""));
                                },
                                cx,
                            )
                        },
                        cx,
                    );
                })),
        );
        let mut accumulated = String::new();
        for segment in path.split('/') {
            accumulated = if accumulated.is_empty() {
                segment.to_string()
            } else {
                format!("{accumulated}/{segment}")
            };
            let target = accumulated.clone();
            let target_for_action = target.clone();
            crumbs = crumbs
                .child(Icon::new(IconName::ChevronRight).small())
                .child(
                    Button::new(format!("crumb-{target}"))
                        .ghost()
                        .small()
                        .label(segment)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let target_for_action = target_for_action.clone();
                            let target = target.clone();
                            run_action(
                                this,
                                Route::AiFiles,
                                "files-list",
                                move |store| store.native_kb_list(&target_for_action),
                                |_, value, cx| {
                                    update_view(
                                        Route::AiFiles,
                                        move |object| {
                                            object.insert("listing".into(), value);
                                            object.insert(
                                                "currentPath".into(),
                                                serde_json::json!(target),
                                            );
                                        },
                                        cx,
                                    )
                                },
                                cx,
                            );
                        })),
                );
        }
        page = page.child(crumbs);
    }
    if view_bool(Route::AiFiles, "uploadHint", cx) {
        let import = text_input("import-path", "设备文件路径", "", false, window, cx);
        page =
            page.child(
                ui::card(palette)
                    .child(heading("从设备选择文件", 16., palette))
                    .child(muted(
                        "导入后先落在「未分类数据」，Rein 会按内容归类。",
                        13.,
                        palette,
                    ))
                    .child(Input::new(&import))
                    .child(h_flex().gap_2()
                        .child(Button::new("choose-import-file").primary().label("选择文件").on_click(
                            cx.listener(move |this, _, _, cx| {
                                run_action(
                                    this,
                                    Route::AiFiles,
                                    "import-file-dialog",
                                    |store| store.native_import_file_dialog(),
                                    |_, _, cx| {
                                        set_field(Route::AiFiles, "uploadHint", false, cx);
                                        reload_route(Route::AiFiles, cx);
                                    },
                                    cx,
                                );
                            }),
                        ))
                        .child(Button::new("import-file").label("按路径导入").on_click(
                            cx.listener(move |this, _, _, cx| {
                                let path = input_value(&import, cx);
                                run_action(
                                    this,
                                    Route::AiFiles,
                                    "import-file",
                                    move |store| store.native_import_file(&path),
                                    |_, _, cx| {
                                        set_field(Route::AiFiles, "uploadHint", false, cx);
                                        reload_route(Route::AiFiles, cx);
                                    },
                                    cx,
                                );
                            }),
                        ))),
            );
    }
    let entries = array(&listing, "entries");
    if is_busy("files-list", cx) || is_busy("directory-open", cx) {
        page = page.child(
            ui::card(palette)
                .child(heading("正在读取目录…", 16., palette))
                .child(Spinner::new().color(rgb(palette.primary).into())),
        );
    }
    if entries.is_empty() && !is_busy("files-list", cx) && !is_busy("directory-open", cx) {
        page = page.child(ui::card(palette).child(ui::empty_state(
            IconName::FolderOpen,
            if path.is_empty() {
                "工作区还是空的"
            } else {
                "空文件夹"
            },
            "新建笔记、导入本体或让 AI 归类之后，内容会出现在这里。",
            palette,
        )));
    }
    for entry in entries {
        let entry_path = s(entry, "path");
        let entry_path_for_action = entry_path.clone();
        let folder = s(entry, "kind") == "folder";
        page = page.child(
            Button::new(format!("file-{entry_path}"))
                .ghost()
                .w_full()
                .icon(kind_icon(&s(entry, "kind")))
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading(s(entry, "name"), 14., palette))
                                .child(if b(entry, "system") {
                                    ui::badge(
                                        "只读",
                                        palette.surface_secondary,
                                        palette.muted_foreground,
                                    )
                                } else {
                                    div()
                                }),
                        )
                        .child(muted(
                            if folder {
                                format!("{} 项", n(entry, "childCount"))
                            } else {
                                format!(
                                    "{} · {}",
                                    source_label(&s(entry, "sourceType")),
                                    human_bytes(n(entry, "size"))
                                )
                            },
                            12.,
                            palette,
                        )),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    if folder {
                        let entry_path_for_action = entry_path_for_action.clone();
                        let entry_path = entry_path.clone();
                        run_action(
                            this,
                            Route::AiFiles,
                            "files-list",
                            move |store| store.native_kb_list(&entry_path_for_action),
                            |_, value, cx| {
                                update_view(
                                    Route::AiFiles,
                                    move |object| {
                                        object.insert("listing".into(), value);
                                        object.insert(
                                            "currentPath".into(),
                                            serde_json::json!(entry_path),
                                        );
                                    },
                                    cx,
                                )
                            },
                            cx,
                        );
                    } else {
                        open_file_path(this, entry_path.clone(), cx);
                    }
                })),
        );
    }
    if path.is_empty() {
        page = page.child(section_head("最近内容", None, palette));
        for hit in array(&data["files"], "recent") {
            let id = n(hit, "id");
            page = page.child(
                Button::new(format!("recent-file-{id}"))
                    .ghost()
                    .w_full()
                    .icon(kind_icon(&s(hit, "kind")))
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_1()
                            .child(heading(s(hit, "title"), 14., palette))
                            .child(muted(
                                hit.get("path")
                                    .and_then(serde_json::Value::as_str)
                                    .unwrap_or(source_label(&s(hit, "sourceType"))),
                                12.,
                                palette,
                            )),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| open_kb_in_files(this, id, cx))),
            );
        }
    }
    page.into_any_element()
}

fn open_file_path(app: &mut ReinApp, path: String, cx: &mut Context<ReinApp>) {
    run_action(
        app,
        app.route,
        "file-open",
        move |store| store.native_kb_open_path(&path),
        |app, value, cx| {
            update_view(
                Route::AiFiles,
                move |object| {
                    object.insert("reader".into(), value);
                    object.remove("listing");
                },
                cx,
            );
            go(Route::AiFiles, app, cx);
        },
        cx,
    );
}

fn open_directory(app: &mut ReinApp, path: String, cx: &mut Context<ReinApp>) {
    let path_for_action = path.clone();
    run_action(
        app,
        app.route,
        "directory-open",
        move |store| store.native_kb_list(&path_for_action),
        |app, value, cx| {
            update_view(
                Route::AiFiles,
                move |object| {
                    object.insert("listing".into(), value);
                    object.insert("currentPath".into(), serde_json::json!(path));
                    object.remove("reader");
                },
                cx,
            );
            go(Route::AiFiles, app, cx);
        },
        cx,
    );
}

fn render_file_reader(
    app: &mut ReinApp,
    reader: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let detail = &reader["detail"];
    let file = reader
        .get("file")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let id = detail
        .get("id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    let file_id = file
        .get("id")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(0);
    let editing = view_bool(Route::AiFiles, "editing", cx);
    let mut card = ui::card(palette).child(
        h_flex()
            .items_center()
            .gap_3()
            .child(
                Button::new("reader-back")
                    .ghost()
                    .icon(IconName::ChevronLeft)
                    .label("返回列表")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        update_view(
                            Route::AiFiles,
                            |object| {
                                object.remove("reader");
                                object.insert("editing".into(), serde_json::json!(false));
                            },
                            cx,
                        )
                    })),
            )
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(heading(s(detail, "title"), 20., palette))
                    .child(muted(
                        detail
                            .get("path")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or(""),
                        12.,
                        palette,
                    )),
            ),
    );
    card = card.child(
        h_flex()
            .flex_wrap()
            .gap_2()
            .child(ui::badge(
                source_label(&s(detail, "sourceType")),
                palette.primary,
                palette.primary_foreground,
            ))
            .child(if b(detail, "system") {
                ui::badge(
                    "系统文件",
                    palette.surface_secondary,
                    palette.muted_foreground,
                )
            } else {
                div()
            })
            .child(if b(&file, "pinned") {
                ui::badge(
                    "已钉住",
                    palette.surface_secondary,
                    palette.muted_foreground,
                )
            } else {
                div()
            }),
    );
    if let Some(summary) = detail
        .get("summary")
        .and_then(serde_json::Value::as_str)
        .filter(|summary| !summary.trim().is_empty() && *summary != s(detail, "title"))
    {
        card = card.child(muted(summary, 13., palette));
    }
    let text = array(detail, "chunks")
        .iter()
        .map(|chunk| s(chunk, "text"))
        .collect::<Vec<_>>()
        .join("\n");
    let edit_text = text.clone();
    let pinned = b(&file, "pinned");
    let reader_path = detail
        .get("path")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    if editing {
        let content = text_area("reader-content", "正文", &text, 16, window, cx);
        card =
            card.child(Textarea::new(&content).h(px(360.))).child(
                h_flex()
                    .gap_2()
                    .child(Button::new("reader-save").primary().label("保存").on_click(
                        cx.listener(move |this, _, _, cx| {
                            let content = textarea_value(&content, cx);
                            let reader_path = reader_path.clone();
                            run_action(
                                this,
                                Route::AiFiles,
                                "reader-save",
                                move |store| store.native_kb_write(&reader_path, &content),
                                |_, _, cx| {
                                    set_field(Route::AiFiles, "editing", false, cx);
                                    reload_route(Route::AiFiles, cx);
                                },
                                cx,
                            );
                        }),
                    ))
                    .child(Button::new("reader-cancel").ghost().label("取消").on_click(
                        cx.listener(move |this, _, _, cx| {
                            set_field(Route::AiFiles, "editing", false, cx)
                        }),
                    )),
            );
    } else {
        card = card.child(div().text_size(px(14.)).child(if text.trim().is_empty() {
            "这条记录没有更多正文".to_string()
        } else {
            text
        }));
    }
    let mut actions = h_flex().flex_wrap().gap_2();
    if file_id > 0 && b(detail, "editable") && !b(detail, "system") {
        actions = actions.child(
            Button::new("reader-edit")
                .ghost()
                .icon(IconName::Pencil)
                .label("编辑")
                .on_click(cx.listener(move |this, _, window, cx| {
                    let edit_text = edit_text.clone();
                    let content = text_area("reader-content", "", &edit_text, 16, window, cx);
                    content.update(cx, |content, cx| content.set_value(edit_text, window, cx));
                    set_field(Route::AiFiles, "editing", true, cx);
                })),
        );
    }
    if file_id > 0 && !b(detail, "system") {
        actions = actions.child(
            Button::new("reader-pin")
                .ghost()
                .icon(if pinned {
                    IconName::PinOff
                } else {
                    IconName::Pin
                })
                .label(if pinned { "取消钉住" } else { "钉住" })
                .on_click(cx.listener(move |this, _, _, cx| {
                    run_action(
                        this,
                        Route::AiFiles,
                        "reader-pin",
                        move |store| store.native_kb_pin(file_id, !pinned),
                        |_, _, cx| reload_route(Route::AiFiles, cx),
                        cx,
                    );
                })),
        );
        actions = actions.child(
            Button::new("reader-move")
                .ghost()
                .icon(IconName::MoveRight)
                .label("归类")
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(
                        Route::AiFiles,
                        "moveOpen",
                        !view_bool(Route::AiFiles, "moveOpen", cx),
                        cx,
                    )
                })),
        );
        actions = actions.child(
            Button::new("reader-delete")
                .ghost()
                .icon(IconName::Trash)
                .label("删除")
                .on_click(cx.listener(move |this, _, _, cx| {
                    run_action(
                        this,
                        Route::AiFiles,
                        "reader-delete",
                        move |store| store.native_kb_trash(file_id),
                        |_, _, cx| {
                            update_view(
                                Route::AiFiles,
                                |object| {
                                    object.remove("reader");
                                },
                                cx,
                            )
                        },
                        cx,
                    );
                })),
        );
    }
    card = card.child(actions);
    if view_bool(Route::AiFiles, "moveOpen", cx) {
        let target = text_input(
            "move-target",
            "目标目录，如「运动/知识」",
            "",
            false,
            window,
            cx,
        );
        let mut targets = h_flex().flex_wrap().gap_2();
        for directory in [
            "运动",
            "饮食",
            "日程",
            "笔记",
            "文档",
            "语音",
            "视频",
            "用户记忆",
            "未分类数据",
        ] {
            targets = targets.child(
                Button::new(format!("move-{directory}"))
                    .ghost()
                    .small()
                    .label(directory)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        run_action(
                            this,
                            Route::AiFiles,
                            "reader-move",
                            move |store| store.native_kb_move(file_id, directory),
                            |_, _, cx| {
                                set_field(Route::AiFiles, "moveOpen", false, cx);
                                reload_route(Route::AiFiles, cx);
                            },
                            cx,
                        );
                    })),
            );
        }
        card = card.child(Input::new(&target)).child(targets).child(
            Button::new("move-confirm")
                .primary()
                .label("移动")
                .on_click(cx.listener(move |this, _, _, cx| {
                    let target = input_value(&target, cx);
                    run_action(
                        this,
                        Route::AiFiles,
                        "reader-move",
                        move |store| store.native_kb_move(file_id, &target),
                        |_, _, cx| {
                            set_field(Route::AiFiles, "moveOpen", false, cx);
                            reload_route(Route::AiFiles, cx);
                        },
                        cx,
                    );
                })),
        );
    }
    let _ = id;
    card.into_any_element()
}

fn render_space(
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let usage = &data["space"];
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(
                v_flex()
                    .gap_1()
                    .child(heading("空间总览", 28., palette))
                    .child(muted("工作区存了什么、占在哪", 14., palette)),
            )
            .child(
                Button::new("space-refresh")
                    .ghost()
                    .icon(IconName::RefreshCw)
                    .label("重新统计")
                    .on_click(
                        cx.listener(move |this, _, _, cx| reload(this, Route::AiFilesUsage, cx)),
                    ),
            ),
    );
    let total = n(usage, "totalBytes");
    page = page.child(
        ui::card(palette)
            .child(section_head("真源内容占用", None, palette))
            .child(
                h_flex()
                    .items_baseline()
                    .gap_2()
                    .child(heading(
                        human_bytes(total).split_whitespace().next().unwrap_or("0"),
                        36.,
                        palette,
                    ))
                    .child(muted(
                        human_bytes(total).split_whitespace().nth(1).unwrap_or("B"),
                        16.,
                        palette,
                    )),
            )
            .child(muted(
                format!(
                    "{} 个文件 · {} 个本体 · {} 条索引文档",
                    n(usage, "fileCount"),
                    n(usage, "assetCount"),
                    n(usage, "docCount")
                ),
                12.,
                palette,
            ))
            .child(composition_bar(
                "可删除的内容",
                &[
                    ("文本", n(usage, "textBytes"), palette.primary),
                    ("本体", n(usage, "assetBytes"), palette.ledger),
                ],
                palette,
            ))
            .child(composition_bar(
                "缓存与索引",
                &[
                    ("索引", n(usage, "indexBytes"), palette.campus),
                    ("数据库", n(usage, "dbBytes"), palette.subtle_foreground),
                ],
                palette,
            )),
    );
    page = page.child(render_areas(app, usage, cx));
    page = page.child(render_largest_preview(app, usage, cx));
    page = page.child(render_distribution(
        "索引来源",
        array(usage, "sources"),
        n(usage, "indexBytes"),
        source_label,
        palette,
    ));
    page = page.child(render_distribution(
        "本体模态",
        array(usage, "modals"),
        n(usage, "assetBytes"),
        |name| match name {
            "image" => "图片",
            "audio" => "音频",
            "video" => "视频",
            "text" => "文本",
            _ => "本体文件",
        },
        palette,
    ));
    let orphan_count = n(usage, "orphanCount");
    let mut maintenance =
        ui::card(palette).child(section_head("维护", Some("磁盘上的碎片与丢失"), palette));
    if orphan_count == 0 {
        maintenance = maintenance.child(
            h_flex()
                .items_center()
                .gap_2()
                .child(
                    Icon::new(IconName::CircleCheck)
                        .small()
                        .text_color(rgb(palette.success)),
                )
                .child(heading("没有发现可回收的碎片", 14., palette)),
        );
    } else {
        let confirming = view_bool(Route::AiFilesUsage, "cleanConfirm", cx);
        maintenance = maintenance.child(
            h_flex()
                .items_center()
                .gap_3()
                .child(heading(
                    format!(
                        "{orphan_count} 个可回收碎片 · {}",
                        human_bytes(n(usage, "orphanBytes"))
                    ),
                    14.,
                    palette,
                ))
                .child(
                    Button::new("clean-orphans")
                        .ghost()
                        .icon(IconName::Trash)
                        .label(if confirming {
                            "确认清理?"
                        } else {
                            "清理"
                        })
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if confirming {
                                run_action(
                                    this,
                                    Route::AiFilesUsage,
                                    "clean-orphans",
                                    |store| store.native_clean_orphans(),
                                    |_, _, cx| {
                                        set_field(Route::AiFilesUsage, "cleanConfirm", false, cx);
                                        reload_route(Route::AiFilesUsage, cx);
                                    },
                                    cx,
                                );
                            } else {
                                set_field(Route::AiFilesUsage, "cleanConfirm", true, cx);
                            }
                        })),
                ),
        );
    }
    if n(usage, "missingCount") > 0 {
        maintenance = maintenance.child(muted(
            format!(
                "{} 个本体登记在册，文件却不在盘上",
                n(usage, "missingCount")
            ),
            13.,
            palette,
        ));
    }
    page = page.child(maintenance);
    page.into_any_element()
}

fn composition_bar(title: &str, segments: &[(&str, i64, u32)], palette: ReinPalette) -> Div {
    let total = segments.iter().map(|(_, bytes, _)| *bytes).sum::<i64>();
    let mut bar = h_flex()
        .gap_1()
        .h(px(10.))
        .rounded_full()
        .overflow_hidden()
        .bg(rgb(palette.surface_secondary));
    for (_, bytes, color) in segments {
        if *bytes > 0 {
            bar = bar.child(
                div()
                    .h_full()
                    .w(relative(*bytes as f32 / total.max(1) as f32))
                    .bg(rgb(*color)),
            );
        }
    }
    let mut legend = h_flex().flex_wrap().gap_4();
    for (label, bytes, color) in segments {
        legend = legend.child(
            h_flex()
                .items_center()
                .gap_2()
                .child(div().w(px(8.)).h(px(8.)).rounded_full().bg(rgb(*color)))
                .child(muted(
                    format!(
                        "{label} {} · {}",
                        human_bytes(*bytes),
                        percent(*bytes as f64, total as f64)
                    ),
                    12.,
                    palette,
                )),
        );
    }
    v_flex()
        .gap_2()
        .child(heading(title, 13., palette))
        .child(bar)
        .child(legend)
}

fn render_areas(
    app: &mut ReinApp,
    usage: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let areas = array(usage, "areas");
    let expanded = view_bool(Route::AiFilesUsage, "areasOpen", cx);
    let shown = if expanded {
        areas
    } else {
        &areas[..areas.len().min(6)]
    };
    let mut card = ui::card(palette).child(section_head(
        "目录占用",
        Some("文本 + 本体 · 按一级目录"),
        palette,
    ));
    for area in shown {
        let name = s(area, "name");
        card = card.child(
            Button::new(format!("area-{name}"))
                .ghost()
                .w_full()
                .child(
                    v_flex()
                        .gap_2()
                        .child(
                            h_flex()
                                .gap_3()
                                .child(heading(name.clone(), 14., palette))
                                .child(muted(format!("{} 项", n(area, "count")), 11., palette))
                                .child(muted(human_bytes(n(area, "bytes")), 12., palette)),
                        )
                        .child(ui::progress(
                            n(area, "bytes") as f32
                                / (n(usage, "textBytes") + n(usage, "assetBytes")).max(1) as f32,
                            palette.primary,
                            palette,
                        )),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    open_directory(this, name.clone(), cx);
                })),
        );
    }
    if areas.len() > 6 {
        card = card.child(
            Button::new("areas-more")
                .ghost()
                .w_full()
                .label(if expanded {
                    "收起".to_string()
                } else {
                    format!("展开全部 {} 个目录", areas.len())
                })
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(Route::AiFilesUsage, "areasOpen", !expanded, cx)
                })),
        );
    }
    card.into_any_element()
}

fn render_largest_preview(
    app: &mut ReinApp,
    usage: &serde_json::Value,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let files = array(usage, "largest");
    let mut card = ui::card(palette).child(section_head(
        "大文件",
        Some("文本 + 本体 · 按体积倒序"),
        palette,
    ));
    for file in files.iter().take(3) {
        let path = s(file, "path");
        card = card.child(usage_file_row(app, file, path, cx));
    }
    card = card.child(
        Button::new("large-files")
            .ghost()
            .w_full()
            .label("查看完整榜单")
            .on_click(cx.listener(move |this, _, _, cx| go(Route::AiFilesUsageLarge, this, cx))),
    );
    card.into_any_element()
}

fn usage_file_row(
    app: &mut ReinApp,
    file: &serde_json::Value,
    path: String,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let total = n(file, "bytes");
    let text = n(file, "textBytes");
    let asset = n(file, "assetBytes");
    Button::new(format!("usage-file-{path}"))
        .ghost()
        .w_full()
        .icon(kind_icon(if asset > text { "file" } else { "text" }))
        .child(
            v_flex()
                .flex_1()
                .gap_2()
                .child(
                    h_flex()
                        .gap_3()
                        .child(heading(path.clone(), 14., palette))
                        .child(muted(human_bytes(total), 12., palette)),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .h(px(6.))
                        .rounded_full()
                        .overflow_hidden()
                        .bg(rgb(palette.surface_secondary))
                        .child(
                            div()
                                .h_full()
                                .w(relative(text as f32 / total.max(1) as f32))
                                .bg(rgb(palette.primary)),
                        )
                        .child(div().h_full().flex_1().bg(rgb(palette.ledger))),
                ),
        )
        .on_click(cx.listener(move |this, _, _, cx| open_file_path(this, path.clone(), cx)))
        .into_any_element()
}

fn render_distribution(
    title: &str,
    rows: &[serde_json::Value],
    total: i64,
    label: impl Fn(&str) -> &'static str,
    palette: ReinPalette,
) -> AnyElement {
    let mut card = ui::card(palette).child(section_head(
        title,
        Some(&format!("共 {}", human_bytes(total))),
        palette,
    ));
    if rows.is_empty() {
        card = card.child(ui::empty_state(
            IconName::Search,
            "还没有建立索引",
            "写进工作区的文本会自动编目。",
            palette,
        ));
    }
    let max = rows.first().map(|row| n(row, "bytes")).unwrap_or(0);
    for row in rows.iter().take(5) {
        card = card.child(
            v_flex()
                .gap_2()
                .child(
                    h_flex()
                        .gap_3()
                        .child(heading(label(&s(row, "name")), 14., palette))
                        .child(muted(format!("{} 条", n(row, "count")), 11., palette))
                        .child(muted(human_bytes(n(row, "bytes")), 12., palette)),
                )
                .child(ui::progress(
                    n(row, "bytes") as f32 / max.max(1) as f32,
                    palette.campus,
                    palette,
                )),
        );
    }
    card.into_any_element()
}

fn render_large_files(
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let files = array(&data["large"], "files");
    let total = files.iter().map(|file| n(file, "bytes")).sum::<i64>();
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(
                v_flex()
                    .gap_1()
                    .child(heading("大文件", 28., palette))
                    .child(muted(
                        "文本 + 图片 / 音视频等文件 · 按体积倒序",
                        14.,
                        palette,
                    )),
            )
            .child(
                Button::new("large-refresh")
                    .ghost()
                    .icon(IconName::RefreshCw)
                    .label("重新统计")
                    .on_click(cx.listener(move |this, _, _, cx| {
                        reload(this, Route::AiFilesUsageLarge, cx)
                    })),
            ),
    );
    let mut card = ui::card(palette).child(section_head(
        "占用最多的文件",
        Some(&format!("{} 个 · 合计 {}", files.len(), human_bytes(total))),
        palette,
    ));
    if files.is_empty() {
        card = card.child(ui::empty_state(
            IconName::HardDrive,
            "还没有文件",
            "写进工作区的笔记与导入的图片 / 音视频等文件会按体积排在这里",
            palette,
        ));
    }
    for file in files {
        card = card.child(usage_file_row(app, file, s(file, "path"), cx));
    }
    card = card.child(muted(
        "蓝 = 文本，紫 = 图片 / 音视频等文件。点一行进文件管理器打开它。",
        12.,
        palette,
    ));
    if files.len() >= 100 {
        card = card.child(muted("只列最大的 100 个，更小的未列出。", 12., palette));
    }
    page.child(card).into_any_element()
}

fn render_me(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let memories = array(&data["me"], "memories");
    let stats = &data["me"]["stats"];
    let latest = memories
        .iter()
        .filter_map(|memory| memory.get("updatedAt").and_then(serde_json::Value::as_str))
        .max()
        .unwrap_or("");
    let subtitle = if memories.is_empty() {
        "还没有记忆".to_string()
    } else {
        format!(
            "{} 条记忆 · 更新于 {}",
            memories.len(),
            latest.chars().take(10).collect::<String>()
        )
    };
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_end()
            .justify_between()
            .gap_4()
            .child(
                v_flex()
                    .gap_1()
                    .child(heading("关于你", 28., palette))
                    .child(muted(subtitle, 14., palette)),
            )
            .child(
                Button::new("me-settings")
                    .ghost()
                    .icon(IconName::Settings2)
                    .label("设置")
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::Settings, this, cx))),
            ),
    );
    page = page.child(
        ui::card(palette)
            .child(heading("让 Rein 更了解你", 20., palette))
            .child(muted(
                "给 Rein 一些可参考的信息。它知道得越多，就越能帮到你。",
                14.,
                palette,
            ))
            .child(guide_row(
                "上传文件",
                "文档、图片或录音都可以",
                IconName::Upload,
                Route::AiFiles,
                app,
                cx,
            ))
            .child(guide_row(
                "设置连接应用",
                "安卓与 Windows 的数据入口",
                IconName::Link2,
                Route::SettingsApps,
                app,
                cx,
            ))
            .child(guide_row(
                "和 Rein 聊聊",
                "说得越多，这里越像你",
                IconName::MessageCircle,
                Route::Ai,
                app,
                cx,
            )),
    );
    let mut memory_card = ui::card(palette).child(section_head("我对你的了解", None, palette));
    if memories.is_empty() {
        memory_card = memory_card
            .child(heading("我还不太了解你", 17., palette))
            .child(muted("多聊聊、上传一些资料，我会慢慢记住。", 14., palette));
    } else {
        let mut top = memories.to_vec();
        top.sort_by(|a, b| {
            f(b, "effectiveWeight")
                .partial_cmp(&f(a, "effectiveWeight"))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        for memory in top.iter().take(5) {
            memory_card = memory_card.child(div().text_size(px(14.)).child(s(memory, "content")));
        }
        let avg_stability = if memories.is_empty() {
            0.0
        } else {
            memories.iter().map(|memory| f(memory, "stability")).sum::<f64>() / memories.len() as f64
        };
        let avg_strength = if memories.is_empty() {
            0.0
        } else {
            memories.iter().map(|memory| f(memory, "effectiveWeight")).sum::<f64>() / memories.len() as f64
        };
        memory_card = memory_card.child(muted(
            format!(
                "{} 活跃 · {} 休眠 · {} 条注入 · 平均稳定期 {avg_stability:.0} 天 · 平均强度 {avg_strength:.2}",
                n(stats, "active"),
                n(stats, "dormant"),
                n(stats, "injected"),
            ),
            12.,
            palette,
        ));
        memory_card = memory_card.child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("me-memory-manage")
                        .ghost()
                        .label(format!("查看全部 {} 条记忆", memories.len()))
                        .on_click(
                            cx.listener(move |this, _, _, cx| go(Route::AiKnowledge, this, cx)),
                        ),
                )
                .child(
                    Button::new("me-cognition")
                        .ghost()
                        .label("查看 AI 实际读到的版本")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::Me, "cognitionOpen", true, cx)
                        })),
                ),
        );
    }
    page = page.child(memory_card);
    if view_bool(Route::Me, "cognitionOpen", cx) {
        page = page.child(
            ui::card(palette)
                .child(heading("AI 实际读到的版本", 17., palette))
                .child(
                    div().text_size(px(13.)).child(
                        data["me"]["cognition"]
                            .get("text")
                            .and_then(serde_json::Value::as_str)
                            .unwrap_or("还没有可注入的记忆。")
                            .to_string(),
                    ),
                ),
        );
    }
    page = page.child(heading("全部", 20., palette));
    page = page.child(render_health_card(app, data, window, cx));
    for (key, title, roots) in workspace_groups() {
        let count = roots
            .iter()
            .map(|root| root_count(&data["me"], root))
            .sum::<i64>();
        page = page.child(
            Button::new(format!("folder-{key}"))
                .ghost()
                .w_full()
                .icon(IconName::Folder)
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(heading(title, 15., palette))
                        .child(muted(format!("{count} 项"), 12., palette)),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    update_view(
                        Route::MeFolder,
                        move |object| {
                            object.insert("group".into(), serde_json::json!(key));
                            object.insert("path".into(), serde_json::json!(""));
                        },
                        cx,
                    );
                    go(Route::MeFolder, this, cx);
                })),
        );
    }
    page = page.child(
        Button::new("me-program")
            .ghost()
            .w_full()
            .icon(IconName::Database)
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(heading("程序数据", 15., palette))
                    .child(muted(
                        "系统提示词、规范与自动生成的投影 · 只读",
                        12.,
                        palette,
                    )),
            )
            .on_click(cx.listener(move |this, _, _, cx| go(Route::MeProgram, this, cx))),
    );
    if view_bool(Route::Me, "profileOpen", cx) {
        page = page.child(render_profile_form(app, data, window, cx));
    }
    page.into_any_element()
}

fn guide_row(
    title: &str,
    subtitle: &str,
    icon: IconName,
    route: Route,
    app: &mut ReinApp,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    Button::new(format!("guide-{title}"))
        .ghost()
        .w_full()
        .icon(icon)
        .child(
            v_flex()
                .flex_1()
                .gap_1()
                .child(heading(title, 14., app.palette))
                .child(muted(subtitle, 12., app.palette)),
        )
        .on_click(cx.listener(move |this, _, _, cx| {
            if route == Route::AiFiles {
                set_field(Route::AiFiles, "uploadHint", true, cx);
            }
            go(route, this, cx);
        }))
        .into_any_element()
}

fn workspace_groups() -> [(&'static str, &'static str, &'static [&'static str]); 5] {
    [
        ("about", "关于你", &["用户记忆"]),
        ("life", "生活", &["日程", "饮食"]),
        ("voice", "语音笔记", &["语音"]),
        ("notes", "笔记与文档", &["笔记", "文档", "未分类数据"]),
        ("corner", "Rein 的角落", &["记忆", "对话", "附件"]),
    ]
}

fn root_count(data: &serde_json::Value, root: &str) -> i64 {
    array(&data["me"], "roots")
        .iter()
        .find(|row| s(row, "name") == root)
        .map(|row| n(row, "childCount"))
        .unwrap_or(0)
}

fn render_health_card(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let mut card =
        ui::card(palette).child(section_head("健康", Some("体测 · 运动 · 方案"), palette));
    let mut tiles = h_flex().flex_wrap().gap_3();
    for (metric, label, unit) in [
        ("sleep_min", "睡眠", ""),
        ("resting_hr_bpm", "静息心率", "次/分"),
        ("hrv_rmssd_ms", "HRV", "ms"),
        ("steps", "步数", "步"),
    ] {
        let series = array(&data["me"], "health")
            .iter()
            .find(|series| s(series, "metric") == metric);
        let value = series
            .map(|series| {
                let value = f(series, "latestValue");
                if metric == "sleep_min" {
                    format!("{}小时{}分", (value / 60.0).floor(), (value % 60.0).round())
                } else {
                    format!("{value:.0}")
                }
            })
            .unwrap_or_else(|| "--".into());
        tiles = tiles.child(
            ui::card(palette)
                .child(muted(label, 12., palette))
                .child(heading(value, 22., palette))
                .child(muted(unit, 11., palette)),
        );
    }
    card = card.child(tiles);
    let profile = &data["me"]["profile"];
    let bmi = profile
        .get("weightKg")
        .and_then(serde_json::Value::as_f64)
        .zip(profile.get("heightCm").and_then(serde_json::Value::as_f64))
        .map(|(weight, height)| {
            if height > 0.0 {
                weight / (height / 100.0).powi(2)
            } else {
                0.0
            }
        });
    card = card.child(
        Button::new("me-constraints")
            .ghost()
            .w_full()
            .child(
                v_flex()
                    .flex_1()
                    .gap_1()
                    .child(heading("身体数据与训练约束", 14., palette))
                    .child(muted(
                        bmi.map(|bmi| format!("BMI {bmi:.1}"))
                            .unwrap_or_else(|| "还没填身体数据".into()),
                        12.,
                        palette,
                    )),
            )
            .on_click(cx.listener(move |this, _, window, cx| {
                set_field(Route::Me, "profileOpen", true, cx)
            })),
    );
    card = card.child(
        Button::new("me-health-auth")
            .ghost()
            .w_full()
            .label("健康数据授权 · 仅 Android 可授权")
            .disabled(true),
    );
    let _ = window;
    card.into_any_element()
}

fn render_profile_form(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let profile = &data["me"]["profile"];
    let nickname = text_input(
        "profile-nickname",
        "昵称",
        profile.get("nickname").and_then(serde_json::Value::as_str).unwrap_or(""),
        false,
        window,
        cx,
    );
    let birthday = text_input(
        "profile-birthday",
        "生日 YYYY-MM-DD",
        profile.get("birthday").and_then(serde_json::Value::as_str).unwrap_or(""),
        false,
        window,
        cx,
    );
    let height = text_input(
        "profile-height",
        "身高 cm",
        &profile
            .get("heightCm")
            .and_then(serde_json::Value::as_f64)
            .map(|value| value.to_string())
            .unwrap_or_default(),
        false,
        window,
        cx,
    );
    let weight = text_input(
        "profile-weight",
        "体重 kg",
        &profile
            .get("weightKg")
            .and_then(serde_json::Value::as_f64)
            .map(|value| value.to_string())
            .unwrap_or_default(),
        false,
        window,
        cx,
    );
    let target_weight = text_input(
        "profile-target-weight",
        "目标体重 kg",
        &profile
            .get("targetWeightKg")
            .and_then(serde_json::Value::as_f64)
            .map(|value| value.to_string())
            .unwrap_or_default(),
        false,
        window,
        cx,
    );
    let training_days = text_input(
        "profile-training-days",
        "每周训练天数 1-7",
        &profile
            .get("trainingDaysPerWeek")
            .and_then(serde_json::Value::as_i64)
            .map(|value| value.to_string())
            .unwrap_or_default(),
        false,
        window,
        cx,
    );
    let restrictions = text_input(
        "profile-restrictions",
        "忌口 / 过敏，用逗号分隔",
        &profile
            .get("dietRestrictions")
            .and_then(serde_json::Value::as_array)
            .map(|items| {
                items.iter().filter_map(serde_json::Value::as_str).collect::<Vec<_>>().join("，")
            })
            .unwrap_or_default(),
        false,
        window,
        cx,
    );

    let stored_sex = view_string(Route::Me, "profileSex", cx);
    let default_sex = profile.get("sex").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
    let sex = if stored_sex.is_empty() { default_sex.clone() } else { stored_sex };
    let mut sex_row = h_flex().gap_2().flex_wrap();
    for (value, label) in [("male", "男"), ("female", "女"), ("other", "其他")] {
        sex_row = sex_row.child(
            Button::new(format!("profile-sex-{value}"))
                .secondary()
                .small()
                .label(label)
                .selected(sex == value)
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_field(Route::Me, "profileSex", value, cx)
                })),
        );
    }

    let stored_equipment = view_string(Route::Me, "profileEquipment", cx);
    let default_equipment = profile.get("equipment").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
    let equipment = if stored_equipment.is_empty() { default_equipment.clone() } else { stored_equipment };
    let mut equipment_row = h_flex().gap_2().flex_wrap();
    for (value, label) in [("gym", "健身房"), ("home", "居家"), ("mixed", "混合")] {
        equipment_row = equipment_row.child(
            Button::new(format!("profile-equipment-{value}"))
                .secondary()
                .small()
                .label(label)
                .selected(equipment == value)
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_field(Route::Me, "profileEquipment", value, cx)
                })),
        );
    }

    let stored_experience = view_string(Route::Me, "profileExperience", cx);
    let default_experience = profile.get("experience").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
    let experience = if stored_experience.is_empty() { default_experience.clone() } else { stored_experience };
    let mut experience_row = h_flex().gap_2().flex_wrap();
    for (value, label) in [("beginner", "新手"), ("intermediate", "进阶"), ("advanced", "熟练")] {
        experience_row = experience_row.child(
            Button::new(format!("profile-experience-{value}"))
                .secondary()
                .small()
                .label(label)
                .selected(experience == value)
                .on_click(cx.listener(move |_, _, _, cx| {
                    set_field(Route::Me, "profileExperience", value, cx)
                })),
        );
    }

    let stored_slots = view(Route::Me, cx)
        .get("profileSlots")
        .and_then(serde_json::Value::as_array)
        .cloned();
    let default_slots = profile.get("preferredTimeSlots").cloned().unwrap_or_else(|| serde_json::json!([]));
    let slots = stored_slots.unwrap_or_else(|| default_slots.as_array().cloned().unwrap_or_default());
    let mut slots_row = h_flex().gap_2().flex_wrap();
    for (value, label) in [("morning", "早上"), ("noon", "中午"), ("evening", "晚上")] {
        let selected = slots.iter().any(|item| item.as_str() == Some(value));
        let slots_for_action = slots.clone();
        slots_row = slots_row.child(
            Button::new(format!("profile-slot-{value}"))
                .secondary()
                .small()
                .label(label)
                .selected(selected)
                .on_click(cx.listener(move |_, _, _, cx| {
                    let mut next = slots_for_action.clone();
                    if selected {
                        next.retain(|item| item.as_str() != Some(value));
                    } else {
                        next.push(serde_json::json!(value));
                    }
                    set_field(Route::Me, "profileSlots", serde_json::json!(next), cx);
                })),
        );
    }

    ui::card(palette)
        .child(section_head("身体数据与训练约束", None, palette))
        .child(muted("昵称", 12., palette))
        .child(Input::new(&nickname))
        .child(muted("生理性别", 12., palette))
        .child(sex_row)
        .child(muted("生日", 12., palette))
        .child(Input::new(&birthday))
        .child(h_flex().gap_3().child(Input::new(&height)).child(Input::new(&weight)).child(Input::new(&target_weight)))
        .child(Input::new(&training_days))
        .child(muted("器械条件", 12., palette))
        .child(equipment_row)
        .child(muted("训练经验", 12., palette))
        .child(experience_row)
        .child(muted("偏好运动时段", 12., palette))
        .child(slots_row)
        .child(Input::new(&restrictions))
        .child(h_flex().gap_2()
            .child(Button::new("profile-save").primary().label("保存").on_click(cx.listener(move |this, _, _, cx| {
                let restrictions = input_value(&restrictions, cx)
                    .split(['，', ','])
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>();
                let saved_slots = view(Route::Me, cx)
                    .get("profileSlots")
                    .cloned()
                    .unwrap_or(default_slots.clone());
                let saved_sex = view_string(Route::Me, "profileSex", cx);
                let saved_equipment = view_string(Route::Me, "profileEquipment", cx);
                let saved_experience = view_string(Route::Me, "profileExperience", cx);
                let patch = serde_json::json!({
                    "nickname": input_value(&nickname, cx),
                    "sex": if saved_sex.is_empty() { default_sex.clone() } else { saved_sex },
                    "birthday": input_value(&birthday, cx),
                    "heightCm": input_value(&height, cx).parse::<f64>().ok(),
                    "weightKg": input_value(&weight, cx).parse::<f64>().ok(),
                    "targetWeightKg": input_value(&target_weight, cx).parse::<f64>().ok(),
                    "trainingDaysPerWeek": input_value(&training_days, cx).parse::<i64>().ok(),
                    "equipment": if saved_equipment.is_empty() { default_equipment.clone() } else { saved_equipment },
                    "experience": if saved_experience.is_empty() { default_experience.clone() } else { saved_experience },
                    "preferredTimeSlots": saved_slots,
                    "dietRestrictions": restrictions,
                });
                run_action(this, Route::Me, "profile-save", move |store| store.native_profile_save(patch), |_, _, cx| {
                    set_field(Route::Me, "profileOpen", false, cx);
                    for key in ["profileSex", "profileEquipment", "profileExperience", "profileSlots"] {
                        set_field(Route::Me, key, serde_json::Value::Null, cx);
                    }
                    reload_route(Route::Me, cx);
                }, cx);
            })))
            .child(Button::new("profile-close").ghost().label("关闭").on_click(cx.listener(move |_, _, _, cx| set_field(Route::Me, "profileOpen", false, cx)))))
        .into_any_element()
}

fn render_folder(
    app: &mut ReinApp,
    data: &serde_json::Value,
    window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let state = view(Route::MeFolder, cx);
    let group_key = state
        .get("group")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let group = [
        ("about", "关于你", &["用户记忆"][..]),
        ("health", "健康", &["体测", "运动", "方案"][..]),
        ("life", "生活", &["日程", "饮食"][..]),
        ("voice", "语音笔记", &["语音"][..]),
        ("notes", "笔记与文档", &["笔记", "文档", "未分类数据"][..]),
        ("corner", "Rein 的角落", &["记忆", "对话", "附件"][..]),
    ]
    .into_iter()
    .find(|(key, _, _)| *key == group_key);
    let Some((_, title, roots)) = group else {
        return v_flex()
            .gap_4()
            .child(ui::page_header(
                Route::MeFolder,
                "没有这个文件夹",
                palette,
                None,
                None,
            ))
            .child(ui::card(palette).child(ui::empty_state(
                IconName::Folder,
                "没有这个文件夹",
                "它可能已经被移走，或者链接不完整。",
                palette,
            )))
            .child(
                Button::new("folder-home")
                    .label("回到关于你")
                    .on_click(cx.listener(move |this, _, _, cx| go(Route::Me, this, cx))),
            )
            .into_any_element();
    };
    let path = state
        .get("path")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    let page_title = if path.is_empty() {
        title.to_string()
    } else {
        path.rsplit('/').next().unwrap_or(title).to_string()
    };
    let filter = view_string(Route::MeFolder, "filter", cx);
    let filter = if filter.is_empty() {
        "all".to_string()
    } else {
        filter
    };
    let manager_path = if path.is_empty() {
        roots[0].to_string()
    } else {
        path.to_string()
    };
    let listing = state.get("listing").cloned().unwrap_or_else(|| {
        if path.is_empty() {
            let mut entries = Vec::new();
            for root in roots {
                if let Some(listing) = data["folder"]["listings"].get(*root) {
                    if let Some(own) = listing.get("entries").and_then(serde_json::Value::as_array)
                    {
                        entries.extend(own.iter().cloned());
                    }
                }
            }
            serde_json::json!({"entries":entries,"truncated":false})
        } else {
            serde_json::json!({"entries":[],"truncated":false})
        }
    });
    let mut rows = array(&listing, "entries")
        .iter()
        .filter(|entry| {
            filter == "all"
                || (filter == "folder" && s(entry, "kind") == "folder")
                || (filter == "file" && s(entry, "kind") != "folder")
        })
        .cloned()
        .collect::<Vec<_>>();
    rows.sort_by(|a, b| {
        (s(a, "kind") != "folder")
            .cmp(&(s(b, "kind") != "folder"))
            .then_with(|| s(b, "updatedAt").cmp(&s(a, "updatedAt")))
    });
    let header = h_flex()
        .items_end()
        .justify_between()
        .gap_4()
        .child(
            v_flex()
                .gap_1()
                .child(heading(page_title, 28., palette))
                .child(muted(format!("{} 项", rows.len()), 14., palette)),
        )
        .child(
            h_flex()
                .gap_2()
                .child(
                    Button::new("folder-filter")
                        .ghost()
                        .icon(IconName::SlidersHorizontal)
                        .label("筛选")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(
                                Route::MeFolder,
                                "filterOpen",
                                !view_bool(Route::MeFolder, "filterOpen", cx),
                                cx,
                            );
                        })),
                )
                .child(
                    Button::new("folder-manager")
                        .ghost()
                        .icon(IconName::Ellipsis)
                        .label("文件管理器")
                        .on_click(cx.listener(move |this, _, _, cx| {
                            open_directory(this, manager_path.clone(), cx)
                        })),
                ),
        );
    let mut page = v_flex().gap_4().child(header);
    if view_bool(Route::MeFolder, "filterOpen", cx) {
        let mut filters = h_flex().gap_2();
        for (value, label) in [("all", "全部"), ("folder", "文件夹"), ("file", "文件")] {
            filters = filters.child(
                Button::new(format!("folder-filter-{value}"))
                    .ghost()
                    .small()
                    .label(label)
                    .selected(filter == value)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        set_field(Route::MeFolder, "filter", value, cx)
                    })),
            );
        }
        page = page.child(filters);
    }
    if group_key == "health" && path.is_empty() {
        page = page.child(
            ui::card(palette)
                .child(heading("身体数据与训练约束", 15., palette))
                .child(muted("体测、运动与方案都在这里。", 12., palette)),
        );
        for nested in ["体测", "运动", "方案"] {
            let nested = nested.to_string();
            let nested_label = nested.clone();
            page = page.child(
                Button::new(format!("nested-{nested}"))
                    .ghost()
                    .w_full()
                    .icon(IconName::Folder)
                    .label(nested_label)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let nested_for_action = nested.clone();
                        let nested_for_success = nested.clone();
                        run_action(
                            this,
                            Route::MeFolder,
                            "folder-list",
                            move |store| store.native_kb_list(&nested_for_action),
                            move |_, value, cx| {
                                update_view(
                                    Route::MeFolder,
                                    move |object| {
                                        object.insert("listing".into(), value);
                                        object.insert(
                                            "path".into(),
                                            serde_json::json!(nested_for_success),
                                        );
                                    },
                                    cx,
                                )
                            },
                            cx,
                        );
                    })),
            );
        }
    }
    if is_busy("folder-list", cx) {
        page = page.child(
            ui::card(palette)
                .child(heading("正在读取文件夹…", 16., palette))
                .child(Spinner::new().color(rgb(palette.primary).into())),
        );
    } else if rows.is_empty() {
        page = page.child(ui::card(palette).child(ui::empty_state(
            IconName::Folder,
            if path.is_empty() {
                "这里还没有内容"
            } else {
                "空文件夹"
            },
            "上传资料，或和 Rein 聊聊 —— 它会按内容归类到这里。",
            palette,
        )));
    }
    for entry in &rows {
        let entry_path = s(entry, "path");
        let entry_path_for_action = entry_path.clone();
        let folder = s(entry, "kind") == "folder";
        page = page.child(
            Button::new(format!("folder-entry-{entry_path}"))
                .ghost()
                .w_full()
                .icon(kind_icon(&s(entry, "kind")))
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading(s(entry, "name"), 14., palette))
                                .child(if b(entry, "system") {
                                    ui::badge(
                                        "只读",
                                        palette.surface_secondary,
                                        palette.muted_foreground,
                                    )
                                } else {
                                    div()
                                }),
                        )
                        .child(muted(
                            if folder {
                                format!("{} 项", n(entry, "childCount"))
                            } else {
                                format!(
                                    "{} · {}",
                                    source_label(&s(entry, "sourceType")),
                                    s(entry, "updatedAt").chars().take(10).collect::<String>()
                                )
                            },
                            12.,
                            palette,
                        )),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    if folder {
                        let entry_path_for_action = entry_path_for_action.clone();
                        let entry_path = entry_path.clone();
                        run_action(
                            this,
                            Route::MeFolder,
                            "folder-list",
                            move |store| store.native_kb_list(&entry_path_for_action),
                            |_, value, cx| {
                                update_view(
                                    Route::MeFolder,
                                    move |object| {
                                        object.insert("listing".into(), value);
                                        object.insert("path".into(), serde_json::json!(entry_path));
                                    },
                                    cx,
                                )
                            },
                            cx,
                        );
                    } else {
                        open_file_path(this, entry_path.clone(), cx);
                    }
                })),
        );
    }
    let _ = window;
    page.into_any_element()
}

fn render_program(
    app: &mut ReinApp,
    data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let back = Some(ui::back_button(app, cx));
    let mut page = v_flex().gap_4().child(ui::page_header(
        Route::MeProgram,
        "系统提示词、规范与自动生成的投影",
        palette,
        back,
        None,
    ));
    page = page.child(ui::card(palette).child(muted("这些是 Rein 根据你的数据自动生成的投影，以及系统自带的只读文件。AI 会查阅，你一般不需要修改；要改内容请回到对应页面。", 14., palette)));
    for root in array(&data["program"], "programRoots") {
        let name = s(root, "root");
        let count = array(&data["program"], "rootStats")
            .iter()
            .find(|row| s(row, "name") == name)
            .map(|row| n(row, "childCount"))
            .unwrap_or(0);
        page = page.child(
            Button::new(format!("program-{name}"))
                .ghost()
                .w_full()
                .icon(IconName::Database)
                .child(
                    v_flex()
                        .flex_1()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .child(heading(name.clone(), 14., palette))
                                .child(ui::badge(
                                    "只读",
                                    palette.surface_secondary,
                                    palette.muted_foreground,
                                )),
                        )
                        .child(muted(s(root, "hint"), 12., palette)),
                )
                .child(muted(format!("{count} 项"), 12., palette))
                .on_click(
                    cx.listener(move |this, _, _, cx| open_directory(this, name.clone(), cx)),
                ),
        );
    }
    page = page.child(
        Button::new("program-manager")
            .ghost()
            .w_full()
            .icon(IconName::FolderOpen)
            .label("打开完整文件管理器")
            .on_click(cx.listener(move |this, _, _, cx| go(Route::AiFiles, this, cx))),
    );
    page.into_any_element()
}

fn render_voice_layouts(
    app: &mut ReinApp,
    _data: &serde_json::Value,
    _window: &mut Window,
    cx: &mut Context<ReinApp>,
) -> AnyElement {
    let palette = app.palette;
    let active = view_i64(Route::VoiceLayouts, "active", cx).clamp(1, 10) as usize;
    let active = if active == 0 { 1 } else { active };
    let names = [
        "单栏时间轴",
        "双栏 · 转写 / 纪要",
        "气泡对话流",
        "段落卡片流",
        "时间尺",
        "说话人分栏",
        "概览仪表盘",
        "小地图导航",
        "波形 + 逐句",
        "杂志式",
    ];
    let ideas = [
        "时间在左、正文在右，最省认知的默认版",
        "左边流动的转写，右边同步长出的纪要",
        "按说话人左右分侧，读起来像聊天记录",
        "同一话题的句子收成一张卡，长会话可折",
        "左侧真实比例时间尺，正文按时间锚定",
        "一人一栏并行推进，适合对照发言",
        "顶部先给规模，再进正文",
        "长文右侧缩略导航，随时知道读到哪",
        "上半波形定位，下半句表精读",
        "大标题 + 多栏正文，像读一篇稿",
    ];
    let segments = voice_segments();
    let notes = voice_notes();
    let mut page = v_flex().gap_4().child(
        h_flex()
            .items_center()
            .justify_between()
            .gap_4()
            .child(heading("语音会话 · 版式对照", 18., palette))
            .child(muted("← → 切换 · 每种版式都有独立 URL", 11., palette)),
    );
    let mut pills = h_flex().flex_wrap().gap_2();
    for (index, name) in names.iter().enumerate() {
        pills = pills.child(
            Button::new(format!("voice-layout-{index}"))
                .ghost()
                .small()
                .label(format!("{:02} {name}", index + 1))
                .selected(active == index + 1)
                .on_click(cx.listener(move |this, _, _, cx| {
                    set_field(Route::VoiceLayouts, "active", index + 1, cx)
                })),
        );
    }
    page = page
        .child(pills)
        .child(muted(ideas[active - 1], 13., palette));
    let mut stage = ui::card(palette)
        .max_w(px(if [2, 6, 10].contains(&active) {
            880.
        } else {
            470.
        }))
        .child(heading("产品周会 · 语音纪要", 22., palette))
        .child(muted(
            "9月17日 周三 14:02 · 42 分 18 秒 · 14 句",
            12.,
            palette,
        ));
    match active {
        1 => {
            for segment in &segments {
                stage = stage.child(
                    h_flex()
                        .items_start()
                        .gap_3()
                        .child(muted(voice_time(segment.0), 11., palette))
                        .child(ui::badge(
                            voice_speaker(segment.1),
                            palette.surface_secondary,
                            palette.muted_foreground,
                        ))
                        .child(div().flex_1().text_size(px(14.)).child(segment.2)),
                );
            }
        }
        2 => {
            stage = stage.child(
                h_flex()
                    .gap_6()
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_3()
                            .child(heading("转写", 15., palette))
                            .children(segments.iter().map(|segment| {
                                h_flex()
                                    .items_start()
                                    .gap_2()
                                    .child(muted(voice_time(segment.0), 10., palette))
                                    .child(div().flex_1().text_size(px(13.)).child(segment.2))
                            })),
                    )
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_3()
                            .child(heading("同步纪要", 15., palette))
                            .children(notes.iter().map(|(kind, text)| {
                                ui::card(palette)
                                    .child(ui::badge(
                                        if *kind { "待办" } else { "结论" },
                                        palette.surface_secondary,
                                        palette.muted_foreground,
                                    ))
                                    .child(muted(*text, 12., palette))
                            })),
                    ),
            );
        }
        3 => {
            for segment in &segments {
                stage = stage.child(if segment.1 == 'A' {
                    h_flex().justify_end().child(
                        ui::card(palette)
                            .max_w(px(360.))
                            .child(muted("主讲", 11., palette))
                            .child(segment.2)
                            .child(muted(voice_time(segment.0), 10., palette)),
                    )
                } else {
                    h_flex().justify_start().child(
                        ui::card(palette)
                            .max_w(px(360.))
                            .child(muted("记录", 11., palette))
                            .child(segment.2)
                            .child(muted(voice_time(segment.0), 10., palette)),
                    )
                });
            }
        }
        4 => {
            for (index, chunk) in segments.chunks(3).enumerate() {
                stage = stage.child(
                    ui::card(palette)
                        .child(muted(
                            format!("{} · {}", voice_time(chunk[0].0), index + 1),
                            11.,
                            palette,
                        ))
                        .children(
                            chunk
                                .iter()
                                .map(|segment| div().text_size(px(14.)).child(segment.2)),
                        ),
                );
            }
        }
        5 => {
            for segment in &segments {
                stage = stage.child(
                    h_flex()
                        .items_center()
                        .gap_3()
                        .child(muted(voice_time(segment.0), 11., palette))
                        .child(div().w(px(if segment.1 == 'A' { 70. } else { 20. })))
                        .child(
                            ui::card(palette)
                                .flex_1()
                                .child(div().text_size(px(13.)).child(segment.2)),
                        ),
                );
            }
        }
        6 => {
            stage = stage.child(
                h_flex()
                    .gap_4()
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_3()
                            .child(heading("主讲", 15., palette))
                            .children(segments.iter().filter(|segment| segment.1 == 'A').map(
                                |segment| {
                                    ui::card(palette)
                                        .child(muted(voice_time(segment.0), 10., palette))
                                        .child(div().text_size(px(13.)).child(segment.2))
                                },
                            )),
                    )
                    .child(
                        v_flex()
                            .flex_1()
                            .gap_3()
                            .child(heading("记录", 15., palette))
                            .children(segments.iter().filter(|segment| segment.1 == 'B').map(
                                |segment| {
                                    ui::card(palette)
                                        .child(muted(voice_time(segment.0), 10., palette))
                                        .child(div().text_size(px(13.)).child(segment.2))
                                },
                            )),
                    ),
            );
        }
        7 => {
            stage = stage.child(
                h_flex()
                    .gap_6()
                    .child(metric_card("42 分 18 秒", "时长", palette))
                    .child(metric_card("14", "句", palette))
                    .child(metric_card("1860", "字", palette))
                    .child(metric_card("4", "纪要", palette)),
            );
            for segment in &segments {
                stage = stage.child(
                    h_flex()
                        .gap_3()
                        .child(muted(voice_time(segment.0), 11., palette))
                        .child(div().flex_1().text_size(px(13.)).child(segment.2)),
                );
            }
        }
        8 => {
            for (index, segment) in segments.iter().enumerate() {
                stage = stage.child(
                    Button::new(format!("voice-sentence-{index}"))
                        .ghost()
                        .w_full()
                        .label(format!("{} {}", voice_time(segment.0), segment.2))
                        .selected(view_i64(Route::VoiceLayouts, "readAt", cx) == index as i64)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_field(Route::VoiceLayouts, "readAt", index, cx)
                        })),
                );
            }
        }
        9 => {
            let mut wave = h_flex().items_center().gap_1().h(px(68.));
            for (index, segment) in segments.iter().enumerate() {
                for bar in 0..9 {
                    let height = 18
                        + ((segment
                            .2
                            .as_bytes()
                            .get((index + bar) % segment.2.len())
                            .copied()
                            .unwrap_or(0) as usize
                            * (bar + 3))
                            % 52);
                    wave = wave.child(
                        div()
                            .flex_1()
                            .h(relative(height as f32 / 100.0))
                            .rounded_full()
                            .bg(rgb(if index < 3 {
                                palette.primary
                            } else {
                                palette.border
                            })),
                    );
                }
            }
            stage = stage.child(wave).child(ui::badge(
                "已听 00:31",
                palette.primary,
                palette.primary_foreground,
            ));
            for segment in &segments {
                stage = stage.child(
                    h_flex()
                        .gap_3()
                        .child(muted(voice_time(segment.0), 11., palette))
                        .child(ui::badge(
                            voice_speaker(segment.1),
                            palette.surface_secondary,
                            palette.muted_foreground,
                        ))
                        .child(div().flex_1().text_size(px(13.)).child(segment.2)),
                );
            }
        }
        _ => {
            stage = stage.child(muted("会话记录", 11., palette)).child(heading(
                "产品周会 · 语音纪要",
                30.,
                palette,
            ));
            for segment in &segments {
                stage = stage.child(div().text_size(px(14.)).child(segment.2));
            }
            for (kind, text) in notes {
                stage = stage.child(
                    ui::card(palette)
                        .child(ui::badge(
                            if kind { "待办" } else { "结论" },
                            palette.surface_secondary,
                            palette.muted_foreground,
                        ))
                        .child(muted(text, 12., palette)),
                );
            }
        }
    }
    page.child(stage).into_any_element()
}

fn metric_card(value: &str, label: &str, palette: ReinPalette) -> AnyElement {
    ui::card(palette)
        .child(heading(value, 20., palette))
        .child(muted(label, 12., palette))
        .into_any_element()
}

fn voice_segments() -> [(i64, char, &'static str); 14] {
    [
        (
            0,
            'A',
            "今天先把上周的进度过一遍，然后重点聊一下下个版本的排期。",
        ),
        (
            12_000,
            'B',
            "好。上周我们把导入链路做完了，包含文件解析和去重，测下来三千条大概两分钟。",
        ),
        (31_000, 'A', "两分钟可以接受。去重是按什么维度？"),
        (38_000, 'B', "标题加时间，再加正文的前四十个字做指纹。"),
        (47_000, 'A', "嗯，那如果正文改了但标题没改呢？"),
        (
            55_000,
            'B',
            "会当成新条目。这个我们讨论过，先不做模糊匹配。",
        ),
        (66_000, 'A', "行，先这样。下一个是搜索。"),
        (74_000, 'B', "搜索现在只有关键词，分词还没接。"),
        (82_000, 'A', "分词优先级放到下个版本吧。"),
        (90_000, 'A', "排期的话，下个版本我想留出两周做性能。"),
        (101_000, 'B', "性能主要卡在哪？"),
        (106_000, 'A', "长列表渲染和首次加载的索引构建。"),
        (118_000, 'B', "明白，那我这周先把火焰图跑出来。"),
        (132_000, 'A', "好，那就这样，散会。"),
    ]
}

fn voice_notes() -> [(bool, &'static str); 4] {
    [
        (
            false,
            "导入链路完成：解析 + 去重（标题、时间、正文前 40 字做指纹），三千条约两分钟",
        ),
        (false, "正文改而标题未改会被判为新条目 —— 有意不做模糊匹配"),
        (true, "接入搜索分词（下个版本）"),
        (true, "产出长列表渲染与索引构建的火焰图"),
    ]
}

fn voice_time(ms: i64) -> String {
    format!("{:02}:{:02}", ms / 60_000, (ms % 60_000) / 1000)
}

fn voice_speaker(who: char) -> &'static str {
    if who == 'A' { "主讲" } else { "记录" }
}
