// 容量口径：一组到底举起了多少公斤。
//
// 独立成模块（不 import 任何东西）的原因很实际：它要被单测直接导入，而
// `demo/collections.ts` 里有一堆相对导入，node 的 TS 加载器解析不了。
//
// 语义见 `tests/load-workload.test.mjs`：每只/每侧要乘 2（除非单侧记录），
// 助力与弹力带不计入，缺口径的老记录按总重兜底。

export interface WorkloadSet {
  readonly weight_kg?: number | null;
  readonly reps?: number | null;
  /** `stack` / `side` / `total` / `hand` / `assist` / `band` / `bw` */
  readonly load_basis?: string | null;
  /** 这一组只覆盖一侧（单臂 / 单腿） */
  readonly unilateral?: boolean | null;
}

/**
 * 一组举起的总重量（kg）。
 *
 * - `side` / `hand`：双侧 ×2，单侧 ×1
 * - `assist` / `band`：0（助力与弹力带没有可比的绝对负荷）
 * - 其余：原值
 * - 缺 `load_basis`：按总重（用户填数字时最直观的理解）
 */
export function setWorkload(set: WorkloadSet): number {
  const weight = set.weight_kg ?? 0;
  const reps = set.reps ?? 0;
  if (weight <= 0 || reps <= 0) {
    return 0;
  }
  const basis = set.load_basis ?? "total";
  if (basis === "assist" || basis === "band") {
    return 0;
  }
  const perSide = basis === "side" || basis === "hand";
  const factor = perSide && set.unilateral !== true ? 2 : 1;
  return weight * reps * factor;
}
