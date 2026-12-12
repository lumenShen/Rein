// 日程优先级与分类的语义层。
//
// v2 的 `todos` 有 `priority`（0..3）与 `category`（文本），v3 的日程投影里两者都
// 没有对应字段——迁移后数据进了库却无处显示，用户会认为"没迁过来"。
//
// 这里只放**语义**（如何排序、如何映射到 v3 的 Palette 令牌），不放 JSX：
// 页面层决定显示成圆点、色条还是文字，本文件保证「同一个优先级在任何页面都是同一个意思」。

/** 优先级四档，顺序与 v2 的 `priority` 0..3 一致。 */
export type AgendaPriority = "low" | "normal" | "high" | "urgent";

/** v2 的整型优先级 → 语义值。越界一律夹到两端，不返回 undefined。 */
export function priorityFromV2(raw: number): AgendaPriority {
  if (!Number.isFinite(raw)) {
    return "normal";
  }
  if (raw <= 0) {
    return "low";
  }
  if (raw >= 3) {
    return "urgent";
  }
  return raw === 1 ? "normal" : "high";
}

/** 语义值 → 显示标签（中文）。 */
export const PRIORITY_LABEL: Record<AgendaPriority, string> = {
  low: "低",
  normal: "普通",
  high: "高",
  urgent: "紧急",
};

/** 排序权重：数字越大越靠前。 */
const PRIORITY_RANK: Record<AgendaPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
};

/**
 * 日期内的排序比较：先按优先级降序，再按开始时间升序。
 *
 * 为什么优先级排在时间前面：v2 的行为是「紧急事项顶到当天最上面」——
 * 用户打开日程第一眼要看到的是今天最要紧的事，而不是最早的事。
 */
export function compareAgendaItems(
  left: { readonly priority?: AgendaPriority; readonly start: number },
  right: { readonly priority?: AgendaPriority; readonly start: number },
): number {
  const delta = PRIORITY_RANK[right.priority ?? "normal"] - PRIORITY_RANK[left.priority ?? "normal"];
  if (delta !== 0) {
    return delta;
  }
  return left.start - right.start;
}

/**
 * 优先级 → v3 `Palette` 的语义令牌名。
 *
 * **返回令牌名而不是颜色值**：v3 的主题系统是唯一颜色来源（`theme.ts` 的 `Palette`），
 * 这里硬编码色值就等于引入第二套主题，深浅色切换时会立刻不一致。
 */
export function priorityToneKey(
  priority: AgendaPriority,
): "label1" | "label2" | "accent" | "danger" {
  switch (priority) {
    case "urgent":
      return "danger";
    case "high":
      return "accent";
    case "normal":
      return "label1";
    case "low":
    default:
      return "label2";
  }
}

/** 是否需要在列表上给出视觉标识（普通优先级不打扰用户）。 */
export function priorityNeedsMark(priority: AgendaPriority): boolean {
  return priority === "high" || priority === "urgent";
}
