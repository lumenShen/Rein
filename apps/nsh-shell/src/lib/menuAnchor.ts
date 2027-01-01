// 浮层菜单的锚点几何：把「被点的按钮 / 被长按的消息」矩形换算成
// `IosMenu` 的 `anchorStyle`。纯函数，零 NSH 依赖，便于直接断言。
//
// 统一规则（所有触发式菜单共用）：
//   1. 横向按 `align` 对齐（`start` = 左边缘对齐触发键，`end` = 右边缘对齐），并夹在视口安全边距内；
//   2. 纵向默认贴在触发键下方，下方放不下且上方有空间时翻到上方；
//   3. 面板高度不超过视口 70%，与 `IosMenu` 默认 `maxHeight` 一致。

import { clamp } from "../ui/format.ts";

export interface MenuTriggerRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MenuAnchorOptions {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly menuWidth: number;
  /** 面板未测量前的估算高度（决定是否翻到上方）。默认 220。 */
  readonly estimatedHeight?: number;
  readonly align?: "start" | "end";
  readonly placement?: "auto" | "bottom" | "top";
  /**
   * 视口边缘留白，默认 8。
   */
  readonly margin?: number;
  /** 与触发键的间距，默认 6。 */
  readonly gap?: number;
}

export interface MenuAnchorPosition {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxHeight: number;
}

export const MENU_TRIGGER_GAP = 6;

/** 计算固定定位菜单的窗口坐标锚点（`position: fixed` 用）。 */
export function resolveMenuAnchor(
  rect: MenuTriggerRect,
  options: MenuAnchorOptions,
): MenuAnchorPosition {
  const margin = options.margin ?? 8;
  const gap = options.gap ?? MENU_TRIGGER_GAP;
  const viewportWidth = Math.max(1, options.viewportWidth);
  const viewportHeight = Math.max(1, options.viewportHeight);
  const maxWidth = Math.max(1, viewportWidth - margin * 2);
  const menuWidth = Math.min(Math.max(0, options.menuWidth), maxWidth);
  const rawLeft =
    options.align === "end"
      ? rect.x + rect.width - menuWidth
      : rect.x;
  const left = clamp(rawLeft, margin, viewportWidth - margin - menuWidth);

  const maxHeight = Math.max(
    96,
    Math.min(Math.round(viewportHeight * 0.7), viewportHeight - margin * 2),
  );
  const estimated = Math.min(Math.max(60, options.estimatedHeight ?? 220), maxHeight);

  const belowTop = rect.y + rect.height + gap;
  const aboveBottom = viewportHeight - rect.y + gap;
  const fitsBelow = belowTop + estimated <= viewportHeight - margin;
  const fitsAbove = rect.y - gap - estimated >= margin;
  const preferTop =
    options.placement === "top" ||
    (options.placement !== "bottom" && !fitsBelow && fitsAbove);

  if (preferTop) {
    return {
      left,
      bottom: Math.max(margin, Math.min(aboveBottom, viewportHeight - margin)),
      maxHeight,
    };
  }

  const top = clamp(
    belowTop,
    margin,
    Math.max(margin, viewportHeight - margin - estimated),
  );
  return { left, top, maxHeight };
}
