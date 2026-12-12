//! 纯 Rust 的窗口放置模型：逻辑坐标、显示器标识与回收规则（规范 5.6）。
//!
//! 约束：
//! - 只保存**逻辑位置**与**显示器标识**，不保存或泄漏 `HWND`、`HMONITOR` 等原生句柄；
//! - 不把某个 DPI 下的物理像素直接用于另一显示器：跨屏恢复只按目标显示器的工作区
//!   重新居中，不做物理像素平移；
//! - 显示器消失或窗口完全离屏时回收到首选显示器并递增 `revision`，让上层知道当前
//!   放置已不是用户上次保存的值；
//! - 本模块是纯计算，**未调用 Win32、未真机验证**。真实显示器枚举与
//!   `SetWindowPos` 由 [`crate::host::DesktopHost`] 在 M0 验证后接入。

use rein_domain::ids::PluginId;
use serde::{Deserialize, Serialize};

use crate::error::WindowsError;

/// 新窗口默认宽度的下限（逻辑像素）。
const MIN_DEFAULT_WIDTH: u32 = 640;
/// 新窗口默认高度的下限（逻辑像素）。
const MIN_DEFAULT_HEIGHT: u32 = 480;

/// 屏幕或窗口的矩形（逻辑像素）。
///
/// 坐标允许为负（显示器可以排在主屏左侧或上方）；宽高必须大于 0 才视为有效，
/// 见 [`Rect::is_valid`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    /// 左上角横坐标（逻辑像素，可为负）。
    pub x: i32,
    /// 左上角纵坐标（逻辑像素，可为负）。
    pub y: i32,
    /// 宽度（逻辑像素）。
    pub width: u32,
    /// 高度（逻辑像素）。
    pub height: u32,
}

impl Rect {
    /// 宽高都大于 0 时返回 `true`。
    ///
    /// 宽高为 0 的放置没有可见区域，恢复时应拒绝而不是猜一个位置。
    #[must_use]
    pub const fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0
    }
}

/// 显示器信息（逻辑像素）。
///
/// `display_id` 是稳定的逻辑标识（Windows 适配层由设备名派生），不是 `HMONITOR`
/// 句柄；`scale_factor` 只用于 UI 提示与日志，恢复位置时不用它把物理像素换算到
/// 另一显示器。
#[derive(Debug, Clone, PartialEq)]
pub struct DisplayInfo {
    /// 显示器逻辑标识，例如 `\\.\DISPLAY1` 派生出的稳定字符串。
    pub display_id: String,
    /// 显示器完整边界（可能为负坐标）。
    pub bounds: Rect,
    /// 去掉任务栏等系统保留区域后的工作区。
    pub work_area: Rect,
    /// 该显示器的 DPI 缩放因子，例如 1.0、1.25、1.5。
    pub scale_factor: f32,
}

/// 窗口的呈现模式（规范 5.6）。
///
/// 桌面挂件（`desktop_widget`）是低层窗口；`wallpaper_layer` 需要 WorkerW 等原生
/// 桌面宿主，两者能力不同，不能混用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowMode {
    /// 普通应用窗口。
    Normal,
    /// 置顶/无边框的浮动窗口（如番茄钟）。
    Floating,
    /// 桌面挂件：低层窗口，不进入任务栏。
    DesktopWidget,
    /// 壁纸层：需要原生桌面宿主（WorkerW），当前未实现。
    WallpaperLayer,
}

impl WindowMode {
    /// 稳定的下划线小写标签，与 serde 的 `snake_case` 表示一致。
    ///
    /// 手写而不是复用 `Debug`：这个标签会进入日志、审计文本与无障碍描述，属于
    /// 测试会断言的对外输出，不能随派生格式变化而漂移。新增变体时这里会编译失败，
    /// 强制补上标签。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Normal => "normal",
            Self::Floating => "floating",
            Self::DesktopWidget => "desktop_widget",
            Self::WallpaperLayer => "wallpaper_layer",
        }
    }
}

/// 窗口放置配置，由 NSH 持久化（规范 5.6）。
///
/// `plugin_id` 标记插件私有窗口的归属，关闭插件时由 NSH 级联关闭，本 crate 不负责
/// 窗口生命周期。`revision` 在恢复逻辑改写放置时递增。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WindowPlacement {
    /// 窗口逻辑标识；骨架阶段不使用原生窗口句柄。
    pub window_id: String,
    /// 前端路由，例如 `/agenda`。
    pub route: String,
    /// 上次所在的显示器标识；`None` 表示尚未绑定显示器。
    pub display_id: Option<String>,
    /// 逻辑坐标与尺寸。
    pub bounds: Rect,
    /// 呈现模式。
    pub mode: WindowMode,
    /// 私有窗口所属插件；`None` 表示属于宿主。
    pub plugin_id: Option<PluginId>,
    /// 放置版本号；回收改写时递增。
    pub revision: u64,
}

/// 恢复窗口放置：优先保留原显示器，失效时回收到首选显示器。
///
/// 规则（规范 5.6）：
/// - `display_id` 对应的显示器仍存在，且 `bounds` 与它的 `work_area` 有交集：
///   原样返回，`revision` 不变；
/// - 显示器消失或窗口完全离屏：选择 `displays` 的第一个元素作为首选显示器（约定
///   由调用方按主显示器优先排序），把窗口按原宽高居中到它的 `work_area`，更新
///   `display_id` 并把 `revision` 加一；
/// - `displays` 为空返回 [`WindowsError::DisplayUnavailable`]；
/// - 保存的宽高为 0 返回 [`WindowsError::InvalidPlacement`]。
///
/// DPI：这里只做逻辑坐标计算，不使用 `scale_factor` 把一个显示器的物理像素套用到
/// 另一个显示器；真实 Win32 实现按 per-monitor DPI 重新布局。
pub fn recover_placement(
    placement: &WindowPlacement,
    displays: &[DisplayInfo],
) -> Result<WindowPlacement, WindowsError> {
    if !placement.bounds.is_valid() {
        return Err(WindowsError::InvalidPlacement(format!(
            "窗口 {} 的保存尺寸为 {}x{}，宽高必须大于 0",
            placement.window_id, placement.bounds.width, placement.bounds.height
        )));
    }

    let on_saved_display = placement
        .display_id
        .as_deref()
        .and_then(|id| displays.iter().find(|display| display.display_id == id));
    if let Some(display) = on_saved_display {
        if intersects(placement.bounds, display.work_area) {
            return Ok(placement.clone());
        }
    }

    let Some(preferred) = displays.first() else {
        return Err(WindowsError::DisplayUnavailable(format!(
            "窗口 {} 已离屏，且没有可回收的显示器",
            placement.window_id
        )));
    };

    let mut recovered = placement.clone();
    recovered.bounds = centered_bounds(
        preferred.work_area,
        placement.bounds.width,
        placement.bounds.height,
    );
    recovered.display_id = Some(preferred.display_id.clone());
    recovered.revision = placement.revision.saturating_add(1);
    Ok(recovered)
}

/// 为新窗口生成默认放置：首选显示器工作区居中，尺寸为工作区的一半（至少 640x480）。
///
/// `displays` 的第一个元素按约定是首选显示器；为空返回
/// [`WindowsError::DisplayUnavailable`]。骨架阶段没有原生窗口句柄，`window_id` 取
/// `route`；创建真实窗口后可由 NSH 改写为实例标识。`revision` 从 1 开始。
pub fn default_placement(
    route: &str,
    displays: &[DisplayInfo],
) -> Result<WindowPlacement, WindowsError> {
    let Some(preferred) = displays.first() else {
        return Err(WindowsError::DisplayUnavailable(format!(
            "路由 {route} 没有可用显示器"
        )));
    };

    let width = (preferred.work_area.width / 2).max(MIN_DEFAULT_WIDTH);
    let height = (preferred.work_area.height / 2).max(MIN_DEFAULT_HEIGHT);
    Ok(WindowPlacement {
        window_id: route.to_owned(),
        route: route.to_owned(),
        display_id: Some(preferred.display_id.clone()),
        bounds: centered_bounds(preferred.work_area, width, height),
        mode: WindowMode::Normal,
        plugin_id: None,
        revision: 1,
    })
}

/// 两个有效矩形是否有正面积交集；只接触边界不算可见。
///
/// 用 `i64` 计算右下角，避免极端坐标下的整数溢出。
fn intersects(a: Rect, b: Rect) -> bool {
    let a_right = i64::from(a.x) + i64::from(a.width);
    let a_bottom = i64::from(a.y) + i64::from(a.height);
    let b_right = i64::from(b.x) + i64::from(b.width);
    let b_bottom = i64::from(b.y) + i64::from(b.height);
    i64::from(a.x) < b_right
        && i64::from(b.x) < a_right
        && i64::from(a.y) < b_bottom
        && i64::from(b.y) < a_bottom
}

/// 在 `area` 内居中放置 `width`x`height` 的窗口。
///
/// 窗口大于工作区时仍保持原尺寸，居中后会越界；是否收缩由调用方（真实 Win32 层）
/// 决定，模型层不静默修改用户尺寸。
fn centered_bounds(area: Rect, width: u32, height: u32) -> Rect {
    let x = i64::from(area.x) + (i64::from(area.width) - i64::from(width)) / 2;
    let y = i64::from(area.y) + (i64::from(area.height) - i64::from(height)) / 2;
    Rect {
        x: i32::try_from(x).unwrap_or(area.x),
        y: i32::try_from(y).unwrap_or(area.y),
        width,
        height,
    }
}
