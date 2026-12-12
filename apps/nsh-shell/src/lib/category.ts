// 分类名的展示化。
//
// v2 的分类有时直接是 `v2://workout_plan/ppl-push` 这样的**路由**，因为迁移时把
// `action_route` 当作分类的来源。把路由原样摆在界面上，用户看到的是内部地址而不是
// 「这是什么」。
//
// 规则：
//   `v2://workout_plan/ppl-push` → `训练计划 / ppl-push`
//   `v2://category/study`        → `study`
//   `study`                      → `study`
//   空 / undefined               → `未分类`
//
// **只做展示，不改数据**：库里仍然存原值，换成别的标签不影响匹配。

/** 已知的路由段 → 中文名。没列到的不编，直接留原值。 */
const SEGMENT_LABELS: Readonly<Record<string, string>> = {
  workout_plan: "训练计划",
  workout_session: "训练",
  campus: "课程",
  todo: "待办",
  meal: "餐次",
  focus: "专注",
};

export function humanizeCategory(raw: string | undefined | null): string {
  if (raw === undefined || raw === null) {
    return "未分类";
  }
  const value = raw.trim();
  if (value.length === 0) {
    return "未分类";
  }
  if (!value.startsWith("v2://")) {
    return value;
  }
  const segments = value.slice("v2://".length).split("/").filter((part) => part.length > 0);
  if (segments.length === 0) {
    return value;
  }
  const [head, ...rest] = segments;
  // `v2://category/study`：`category` 只是个包装，剩下的才是分类本身。
  if (head === "category") {
    return rest.length === 0 ? value : rest.join("/");
  }
  const label = SEGMENT_LABELS[head] ?? head;
  return rest.length === 0 ? label : `${label} / ${rest.join("/")}`;
}
