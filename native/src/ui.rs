use gpui_base::{box_shadow, h_flex, v_flex};
use gpui_component::{
    Icon, Sizable as _,
    alert::{Alert, AlertVariant},
    button::{Button, ButtonVariants as _},
    empty::{Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyMediaVariant, EmptyTitle},
    kbd::Kbd,
    label::Label,
    progress::{Progress, ProgressCircle},
    separator::Separator,
    tag::Tag,
};
use gpui_kit::{
    AnyElement, Context, Div, ElementId, Hsla, IntoElement, Keystroke, ParentElement as _,
    Styled as _, div, px, relative, rgb,
};
use rein_lib::native::Todo;

use crate::route::Route;
use crate::theme::ReinPalette;

pub fn card(palette: ReinPalette) -> Div {
    let shadow = box_shadow(
        0.,
        2.,
        10.,
        0.,
        rgb(0x000000)
            .alpha(if palette.background == 0xf5f5f7 {
                0.04
            } else {
                0.22
            })
            .into(),
    );
    v_flex()
        .gap_4()
        .p_5()
        .rounded(px(16.))
        .border_1()
        .border_color(rgb(palette.border).alpha(palette.border_alpha))
        .bg(rgb(palette.surface))
        .shadow(vec![shadow])
}

pub fn section_card(title: &str, palette: ReinPalette) -> Div {
    card(palette).child(
        h_flex().items_center().justify_between().child(
            Label::new(title.to_string())
                .id(format!("section-card-title-{title}"))
                .font_weight(gpui_kit::FontWeight::SEMIBOLD)
                .text_size(px(15.)),
        ),
    )
}

pub fn page_header(
    route: Route,
    subtitle: &str,
    palette: ReinPalette,
    lead: Option<AnyElement>,
    action: Option<AnyElement>,
) -> Div {
    let mut header = h_flex().items_center().gap_3().pb_3();
    if let Some(lead) = lead {
        header = header.child(lead);
    }
    if route != Route::Ai {
        let mut title_col = v_flex().flex_1().min_w_0().gap_1().child(
            div()
                .font_weight(gpui_kit::FontWeight::BOLD)
                .text_size(px(26.))
                .text_color(rgb(palette.foreground))
                .child(route.title()),
        );
        if !subtitle.trim().is_empty() {
            title_col = title_col.child(
                div()
                    .text_size(px(13.))
                    .text_color(rgb(palette.muted_foreground))
                    .child(subtitle.to_string()),
            );
        }
        header = header.child(title_col);
    } else {
        header = header.child(div().flex_1());
    }
    if let Some(action) = action {
        header = header.child(action);
    }
    header
}

pub fn back_button(
    _app: &mut crate::app::ReinApp,
    cx: &mut Context<crate::app::ReinApp>,
) -> AnyElement {
    Button::new("page-back")
        .ghost()
        .small()
        .icon(gpui_kit::assets::IconName::ChevronLeft)
        .tooltip("返回 (Alt+←)")
        .accessibility_label("返回")
        .on_click(cx.listener(|app, _, _, cx| app.back(cx)))
        .into_any_element()
}

pub fn metric(
    label: &str,
    value: impl Into<String>,
    unit: &str,
    color: u32,
    palette: ReinPalette,
) -> Div {
    v_flex()
        .flex_1()
        .min_w_0()
        .gap_1()
        .child(
            div()
                .text_size(px(12.))
                .text_color(rgb(palette.muted_foreground))
                .child(label.to_string()),
        )
        .child(
            h_flex()
                .items_baseline()
                .gap_1()
                .child(
                    div()
                        .text_size(px(24.))
                        .font_weight(gpui_kit::FontWeight::BOLD)
                        .text_color(rgb(color))
                        .child(value.into()),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(rgb(palette.subtle_foreground))
                        .child(unit.to_string()),
                ),
        )
}

pub fn progress(ratio: f32, color: u32, palette: ReinPalette) -> Div {
    div()
        .w_full()
        .h(px(6.))
        .rounded_full()
        .bg(rgb(palette.surface_tertiary))
        .child(
            div()
                .h_full()
                .w(relative(ratio.clamp(0.0, 1.0)))
                .rounded_full()
                .bg(rgb(color)),
        )
}

/// Animated linear progress bar powered by `gpui-component::progress::Progress`
/// and `gpui-base::transition`.
pub fn progress_animated(id: impl Into<ElementId>, ratio: f32, color: u32) -> Progress {
    Progress::new(id)
        .small()
        .color(Hsla::from(rgb(color)))
        .value((ratio * 100.0).clamp(0.0, 100.0))
}

/// Concentric Apple-style Activity Rings built with `gpui-component::progress::ProgressCircle`.
/// `rings` is ordered outer -> middle -> inner as `(ratio_0_to_1, rgb_color)`.
pub fn activity_rings(
    id_prefix: &'static str,
    rings: [(f32, u32); 3],
    size: f32,
) -> Div {
    let outer = size;
    let step = (size * 0.23).round();
    let middle = (outer - step).max(20.0);
    let inner = (middle - step).max(12.0);
    let specs = [
        (0, outer, 0.0, rings[0]),
        (1, middle, (outer - middle) / 2.0, rings[1]),
        (2, inner, (outer - inner) / 2.0, rings[2]),
    ];
    let mut container = div().w(px(outer)).h(px(outer)).relative().flex_none();
    for (idx, ring_size, inset, (ratio, color)) in specs {
        container = container.child(
            div()
                .absolute()
                .top(px(inset))
                .left(px(inset))
                .w(px(ring_size))
                .h(px(ring_size))
                .child(
                    ProgressCircle::new((id_prefix, idx as usize))
                        .with_size(px(ring_size))
                        .color(Hsla::from(rgb(color)))
                        .value((ratio * 100.0).clamp(0.0, 100.0)),
                ),
        );
    }
    container
}

pub fn empty_state(
    icon: gpui_kit::assets::IconName,
    title: &str,
    hint: &str,
    palette: ReinPalette,
) -> Div {
    div().w_full().child(
        Empty::new().py_6().header(
            EmptyHeader::new()
                .media(
                    EmptyMedia::new()
                        .with_variant(EmptyMediaVariant::Icon)
                        .child(Icon::new(icon).text_color(rgb(palette.primary))),
                )
                .title(EmptyTitle::new().child(title.to_string()))
                .description(EmptyDescription::new().child(hint.to_string())),
        ),
    )
}

pub fn settings_row(
    title: &str,
    subtitle: &str,
    icon: gpui_kit::assets::IconName,
    palette: ReinPalette,
) -> Div {
    h_flex()
        .w_full()
        .items_center()
        .gap_3()
        .px_3()
        .py_2()
        .child(
            div()
                .w(px(34.))
                .h(px(34.))
                .rounded(px(10.))
                .bg(rgb(palette.surface_secondary))
                .text_color(rgb(palette.primary))
                .flex()
                .items_center()
                .justify_center()
                .flex_none()
                .child(Icon::new(icon).small()),
        )
        .child(
            v_flex()
                .flex_1()
                .min_w_0()
                .gap_0p5()
                .child(
                    div()
                        .text_size(px(14.))
                        .font_weight(gpui_kit::FontWeight::MEDIUM)
                        .text_color(rgb(palette.foreground))
                        .child(title.to_string()),
                )
                .child(
                    div()
                        .text_size(px(12.))
                        .text_color(rgb(palette.muted_foreground))
                        .child(subtitle.to_string()),
                ),
        )
        .child(
            Icon::new(gpui_kit::assets::IconName::ChevronRight)
                .small()
                .text_color(rgb(palette.subtle_foreground)),
        )
}

pub fn group_title(title: &str, palette: ReinPalette) -> Div {
    div()
        .px_1()
        .pb_1()
        .text_size(px(12.))
        .font_weight(gpui_kit::FontWeight::SEMIBOLD)
        .text_color(rgb(palette.muted_foreground))
        .child(title.to_string())
}

pub fn divider(_palette: ReinPalette) -> Div {
    div().w_full().child(Separator::horizontal())
}

pub fn badge(text: impl Into<String>, background: u32, foreground: u32) -> Div {
    let bg: Hsla = rgb(background).alpha(0.14).into();
    let fg: Hsla = rgb(foreground).into();
    let border: Hsla = rgb(background).alpha(0.22).into();
    h_flex().flex_none().child(
        Tag::custom(bg, fg, border)
            .small()
            .rounded_full()
            .child(text.into()),
    )
}

#[allow(dead_code)]
pub fn alert_banner(
    id: impl Into<ElementId>,
    title: impl Into<gpui_kit::SharedString>,
    message: impl Into<String>,
    variant: AlertVariant,
) -> Alert {
    Alert::new(id, message.into())
        .with_variant(variant)
        .title(title)
}

pub fn kbd_hint(keystroke: &'static str) -> Option<Kbd> {
    Keystroke::parse(keystroke).ok().map(Kbd::new)
}

pub fn format_date(date: &str) -> String {
    chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map(|date| date.format("%Y年%m月%d日").to_string())
        .unwrap_or_else(|_| date.to_string())
}

pub fn format_cents(value: i64) -> String {
    let sign = if value < 0 { "-" } else { "" };
    let value = value.abs();
    let integer = value / 100;
    let fraction = value % 100;
    if fraction == 0 {
        format!("{sign}{integer}")
    } else if fraction % 10 == 0 {
        format!("{sign}{integer}.{}", fraction / 10)
    } else {
        format!("{sign}{integer}.{fraction:02}")
    }
}

#[allow(dead_code)]
pub fn status_color(status: &str, palette: ReinPalette) -> u32 {
    match status {
        "done" => palette.success,
        "doing" => palette.primary,
        _ => palette.muted_foreground,
    }
}

pub fn todo_time(todo: &Todo) -> Option<String> {
    todo.start_min
        .map(|minutes| format!("{:02}:{:02}", minutes / 60, minutes % 60))
}
