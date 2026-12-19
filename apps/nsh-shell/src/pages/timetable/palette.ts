// 课表专属视觉辅助：8 组浅/深色 WCAG AA 课程语义色、时间格式化与共用排版常量。
//
// 严格遵守 Rein v3 设计系统（`src/theme.ts`）：
// - 所有颜色读取均通过函数按当前 `colorScheme()` 实时求值，保证浅/深色切换零残留；
// - 每组课程色提供高饱和描边/色条（`stripe`）、柔和底色（`bg`）、选中底色（`bgSelected`）、
//   发丝边框（`border`）与在浅/深底上均过 AA 对比度的次级文字色（`meta`）。

import { colorScheme } from "nsh";
import { withAlpha } from "../../theme";

/**
 * 课表页的等宽字体栈：与 `ui/surfaces` 的 `MONO_FONT` 是同一个字面量，
 * 这里只是保留课表内部沿用的导出名。
 */
export { MONO_FONT as TIMETABLE_MONO_FONT } from "../../ui/surfaces";

export type TimetableTab = "week" | "exams" | "courses";

export const TIMETABLE_TAB_ITEMS: readonly {
  readonly id: TimetableTab;
  readonly label: string;
  /** 窄屏分段里的短名（完整名称在无障碍名与桌面工具栏里用）。 */
  readonly shortLabel: string;
}[] = [
  { id: "week", label: "周课表", shortLabel: "周课表" },
  { id: "exams", label: "考试", shortLabel: "考试" },
  { id: "courses", label: "全部课程", shortLabel: "课程" },
];

export interface CourseSwatch {
  readonly stripe: string;
  readonly bg: string;
  readonly bgHover: string;
  readonly bgSelected: string;
  readonly border: string;
  readonly meta: string;
}

// 8 组克制而易区分的学术色板（浅色/深色各自调校，避免荧光刺眼与灰糊）
const LIGHT_BASES = [
  { stripe: "#0078f0", meta: "#0054ad" }, // 海蓝
  { stripe: "#0d9488", meta: "#0f6e66" }, // 青碧
  { stripe: "#6155f5", meta: "#4338ca" }, // 靛紫
  { stripe: "#d97706", meta: "#92400e" }, // 琥珀
  { stripe: "#16a34a", meta: "#166534" }, // 松绿
  { stripe: "#e11d48", meta: "#9f1239" }, // 绯红
  { stripe: "#0284c7", meta: "#075985" }, // 天青
  { stripe: "#9333ea", meta: "#6b21a8" }, // 丁香
] as const;

const DARK_BASES = [
  { stripe: "#38a3ff", meta: "#93cfff" },
  { stripe: "#2dd4bf", meta: "#99f6e4" },
  { stripe: "#8b80ff", meta: "#c4bfff" },
  { stripe: "#fbbf24", meta: "#fde68a" },
  { stripe: "#4ade80", meta: "#bbf7d0" },
  { stripe: "#fb7185", meta: "#fecdd3" },
  { stripe: "#38bdf8", meta: "#bae6fd" },
  { stripe: "#c084fc", meta: "#e9d5ff" },
] as const;

export function courseSwatch(colorIndex: number): CourseSwatch {
  const dark = colorScheme() === "dark";
  const table = dark ? DARK_BASES : LIGHT_BASES;
  const idx = ((colorIndex % table.length) + table.length) % table.length;
  const entry = table[idx];
  return {
    stripe: entry.stripe,
    bg: withAlpha(entry.stripe, dark ? 0.19 : 0.11),
    bgHover: withAlpha(entry.stripe, dark ? 0.27 : 0.17),
    bgSelected: withAlpha(entry.stripe, dark ? 0.30 : 0.21),
    border: withAlpha(entry.stripe, dark ? 0.38 : 0.28),
    meta: entry.meta,
  };
}

/** 将同步时间戳格式化为简洁中文说明（刚刚 / N 分钟前 / 今天 HH:mm / MM-DD HH:mm）。 */
export function formatSyncTime(tsMs: number | null | undefined, nowMs = Date.now()): string {
  if (!tsMs || !Number.isFinite(tsMs)) return "尚未同步";
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return "刚刚同步";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前同步`;
  const d = new Date(tsMs);
  const now = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hh}:${mm}`;
  }
  const mon = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${mon}-${day} ${hh}:${mm}`;
}

/** `YYYY-MM-DD` → `12月17日` 简短日期。 */
export function formatShortCnDate(ymd: string): string {
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  const m = Number.parseInt(parts[1], 10);
  const d = Number.parseInt(parts[2], 10);
  if (!Number.isFinite(m) || !Number.isFinite(d)) return ymd;
  return `${m}月${d}日`;
}
