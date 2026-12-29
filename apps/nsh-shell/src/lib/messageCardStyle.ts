// AI 消息卡片统一视觉规范（1:1 复刻自 AI-Bulter `features/chat/message_card_style.ts`）。
//
// 六种卡片变体共享 20pt 大圆角、16×12 内边距、28×28 圆角 9pt 图标块与 12pt 内嵌行规范。

import type { ViewStyle } from "nsh";
import type { Palette } from "../theme";

export type MessageCardVariant =
  | "content"
  | "feature"
  | "approval"
  | "record"
  | "suggestion"
  | "muted";

export const MESSAGE_CARD_METRICS = {
  radius: 20,
  paddingX: 16,
  paddingY: 12,
  iconTileSize: 28,
  iconTileRadius: 9,
  nestedRowRadius: 12,
  nestedRowPaddingX: 12,
  nestedRowPaddingY: 8,
  dateBadgeSize: 40,
  dateBadgeRadius: 11,
} as const;

export function messageCardStyle(
  variant: MessageCardVariant,
  c: Palette,
): ViewStyle {
  const base: ViewStyle = {
    borderRadius: MESSAGE_CARD_METRICS.radius,
    paddingLeft: MESSAGE_CARD_METRICS.paddingX,
    paddingRight: MESSAGE_CARD_METRICS.paddingX,
    paddingTop: MESSAGE_CARD_METRICS.paddingY,
    paddingBottom: MESSAGE_CARD_METRICS.paddingY,
  };

  switch (variant) {
    case "suggestion":
      return {
        ...base,
        backgroundColor: c.fill2,
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: c.separator,
      };
    case "muted":
      return {
        ...base,
        backgroundColor: c.fill2,
      };
    case "approval":
      return {
        ...base,
        backgroundColor: c.sheetBg,
        boxShadow: c.ctlShadow,
        borderWidth: 1,
        borderColor: c.warningSoft,
      };
    case "record":
    case "feature":
    case "content":
    default:
      return {
        ...base,
        backgroundColor: c.sheetBg,
        boxShadow: c.ctlShadow,
      };
  }
}

export function cardIconTileStyle(
  tone: "accent" | "warning" | "danger" | "success",
  c: Palette,
): ViewStyle {
  const bg =
    tone === "danger"
      ? c.dangerSoft
      : tone === "warning"
        ? c.warningSoft
        : tone === "success"
          ? c.successSoft
          : c.accentSoft;
  return {
    width: MESSAGE_CARD_METRICS.iconTileSize,
    height: MESSAGE_CARD_METRICS.iconTileSize,
    borderRadius: MESSAGE_CARD_METRICS.iconTileRadius,
    backgroundColor: bg,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  };
}

export function cardNestedRowStyle(c: Palette): ViewStyle {
  return {
    borderRadius: MESSAGE_CARD_METRICS.nestedRowRadius,
    backgroundColor: c.fill2,
    paddingLeft: MESSAGE_CARD_METRICS.nestedRowPaddingX,
    paddingRight: MESSAGE_CARD_METRICS.nestedRowPaddingX,
    paddingTop: MESSAGE_CARD_METRICS.nestedRowPaddingY,
    paddingBottom: MESSAGE_CARD_METRICS.nestedRowPaddingY,
  };
}
