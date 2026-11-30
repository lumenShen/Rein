use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{App, px, rgb};

#[derive(Clone, Copy, Debug)]
pub struct ReinPalette {
    pub background: u32,
    pub surface: u32,
    pub surface_secondary: u32,
    pub surface_tertiary: u32,
    pub foreground: u32,
    pub muted_foreground: u32,
    pub subtle_foreground: u32,
    pub border: u32,
    pub border_alpha: f32,
    pub primary: u32,
    pub primary_foreground: u32,
    pub success: u32,
    pub warning: u32,
    pub danger: u32,
    pub nutrition: u32,
    pub sports: u32,
    pub campus: u32,
    pub ledger: u32,
}

pub const LIGHT: ReinPalette = ReinPalette {
    background: 0xf5f5f7,
    surface: 0xffffff,
    surface_secondary: 0xf2f2f4,
    surface_tertiary: 0xebebed,
    foreground: 0x1d1d1f,
    muted_foreground: 0x6e6e73,
    subtle_foreground: 0x86868b,
    border: 0x000000,
    border_alpha: 0.07,
    primary: 0x0062d6,
    primary_foreground: 0xffffff,
    success: 0x34c759,
    warning: 0xff9500,
    danger: 0xff3b30,
    nutrition: 0xf04452,
    sports: 0xe8590c,
    campus: 0x1c7ed6,
    ledger: 0xa16207,
};

pub const DARK: ReinPalette = ReinPalette {
    background: 0x000000,
    surface: 0x1c1c1e,
    surface_secondary: 0x2c2c2e,
    surface_tertiary: 0x3a3a3c,
    foreground: 0xf5f5f7,
    muted_foreground: 0x98989f,
    subtle_foreground: 0x79797f,
    border: 0xffffff,
    border_alpha: 0.08,
    primary: 0x0a84ff,
    primary_foreground: 0x0b0b0e,
    success: 0x30d158,
    warning: 0xffb340,
    danger: 0xff6961,
    nutrition: 0xff6b6b,
    sports: 0xff9f45,
    campus: 0x4dabf7,
    ledger: 0xffd43b,
};

pub fn palette(dark: bool) -> ReinPalette {
    if dark { DARK } else { LIGHT }
}

pub fn apply(dark: bool, cx: &mut App) {
    let mode = if dark {
        ThemeMode::Dark
    } else {
        ThemeMode::Light
    };
    Theme::change(mode, None, cx);
    let palette = palette(dark);
    Theme::update(cx, |theme| {
        let primary = rgb(palette.primary);
        let foreground = rgb(palette.foreground);
        let surface = rgb(palette.surface);
        let secondary = rgb(palette.surface_secondary);
        let border = rgb(palette.border).alpha(palette.border_alpha);
        theme.colors.background = rgb(palette.background).into();
        theme.colors.foreground = foreground.into();
        theme.colors.border = border.into();
        theme.colors.input = border.into();
        theme.colors.primary = primary.into();
        theme.colors.primary_foreground = rgb(palette.primary_foreground).into();
        theme.colors.button_primary = primary.into();
        theme.colors.button_primary_foreground = rgb(palette.primary_foreground).into();
        theme.colors.accent = primary.alpha(0.12).into();
        theme.colors.accent_foreground = primary.into();
        theme.colors.selection = primary.alpha(0.18).into();
        theme.colors.ring = primary.into();
        theme.colors.link = primary.into();
        theme.colors.muted = secondary.into();
        theme.colors.muted_foreground = rgb(palette.muted_foreground).into();
        theme.colors.secondary = secondary.into();
        theme.colors.secondary_foreground = foreground.into();
        theme.colors.button = secondary.into();
        theme.colors.button_foreground = foreground.into();
        theme.colors.popover = surface.into();
        theme.colors.popover_foreground = foreground.into();
        theme.colors.group_box = surface.into();
        theme.colors.group_box_foreground = foreground.into();
        theme.colors.list = surface.into();
        theme.colors.list_hover = secondary.into();
        theme.colors.list_active = primary.alpha(0.12).into();
        theme.colors.sidebar = surface.into();
        theme.colors.sidebar_foreground = foreground.into();
        theme.colors.sidebar_accent = primary.alpha(0.12).into();
        theme.colors.sidebar_accent_foreground = primary.into();
        theme.colors.success = rgb(palette.success).into();
        theme.colors.warning = rgb(palette.warning).into();
        theme.colors.danger = rgb(palette.danger).into();
        theme.radius = px(14.);
        theme.radius_lg = px(16.);
    });
}

#[cfg(test)]
fn luminance(color: u32) -> f32 {
    let channels = [
        ((color >> 16) & 0xff) as f32 / 255.0,
        ((color >> 8) & 0xff) as f32 / 255.0,
        (color & 0xff) as f32 / 255.0,
    ];
    channels
        .into_iter()
        .map(|value| {
            if value <= 0.04045 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        })
        .enumerate()
        .map(|(index, value)| value * [0.2126, 0.7152, 0.0722][index])
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primary_action_text_meets_aa_in_both_themes() {
        for palette in [LIGHT, DARK] {
            let foreground = luminance(palette.primary_foreground);
            let primary = luminance(palette.primary);
            let contrast = (foreground.max(primary) + 0.05) / (foreground.min(primary) + 0.05);
            assert!(contrast >= 4.5, "primary action contrast was {contrast:.2}");
        }
    }
}
