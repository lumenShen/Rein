// iOS 27 UI Kit 运行时主题桥接：按 `colorScheme()` 返回对应明暗色套，
// 并结合应用 `palette()` 保持文字 WCAG AA 对比度门禁。

import { colorScheme } from "nsh";
import { palette, type Palette } from "../../theme";
import { ios27Tokens, type Ios27ColorSet } from "./tokens.ts";

export function isIos27Dark(): boolean {
  return colorScheme() === "dark";
}

export function ios27(): Ios27ColorSet {
  return ios27Tokens(isIos27Dark());
}

/** 保持全仓 AA 对比度门禁（`tests/palette-contrast.test.mjs`）的语义前景解析。 */
export function semanticButtonColors(
  c: Palette,
  variant: "bordered" | "borderedProminent" | "borderless" | "glass" | "glassProminent",
  role: "default" | "destructive",
  disabled: boolean,
): { readonly bg: string; readonly fg: string; readonly tint: string | null } {
  const k = ios27();
  if (disabled) {
    return {
      bg: variant === "borderless" || variant === "glass" || variant === "glassProminent"
        ? "transparent"
        : k.fills.quaternary,
      fg: c.label3,
      tint: null,
    };
  }
  const destructive = role === "destructive";
  if (variant === "borderedProminent") {
    return {
      bg: destructive ? c.danger : c.accent,
      fg: destructive ? c.dangerContrast : c.accentContrast,
      tint: null,
    };
  }
  if (variant === "bordered") {
    return {
      bg: destructive ? c.dangerSoft : k.fills.tertiary,
      fg: destructive ? c.dangerText : c.accentText,
      tint: null,
    };
  }
  if (variant === "borderless") {
    return {
      bg: "transparent",
      fg: destructive ? c.dangerText : c.accentText,
      tint: null,
    };
  }
  if (variant === "glassProminent") {
    return {
      bg: destructive ? c.danger : c.accent,
      fg: destructive ? c.dangerContrast : c.accentContrast,
      // 染色层跟实底同一档 accent（压深后的蓝）：白字 accentContrast 才能过 AA。
      tint: destructive ? c.danger : c.accent,
    };
  }
  // glass (default)
  return {
    bg: "transparent",
    fg: destructive ? c.dangerText : c.label1,
    tint: destructive ? c.danger : null,
  };
}
