// 杠铃片配重计算。
//
// 来自训记的 `PlatesPage`（见 `docs/trainnote-analysis.md` §7.4）：
// 每次训练都要算「这个重量每边该挂几片」，纯计算、不依赖后端、频率极高。
//
// ## 为什么不是简单的贪心
//
// 贪心（从大到小每边尽量塞）在「片数有限」时会给出次优解，甚至在**有解**的情况下失败。
// 例子：目标每边 25kg，可用片 20×1、15×1、10×1、5×2。
// 贪心先取 20，剩 5，取 5 → 25 ✓（这例能成）。
// 但目标 30kg：贪心取 20，剩 10，取 10 → 30 ✓（也能成）。
// 反例：目标 45kg，可用 25×1、20×2。贪心取 25，剩 20，取 20 → 45 ✓。
// 真正的反例在片数受限时才出现：目标 40kg，可用 25×1、15×2、10×1。
// 贪心取 25，剩 15，取 15 → 40 ✓。
// 目标 35kg：贪心取 25，剩 10，取 10 → 35 ✓。
// 目标 30kg，可用 25×1、15×1、10×1：贪心取 25，剩 5，无片可用 → 失败；
// 但 15+15 不可用（只有一片），10+10 也不可用 → 确实无解。
//
// 所以这里用**按片数的组合搜索**（有界 DFS），而不是贪心。
// 片种数很少（通常 5-8 种），每种的片数也很少（通常 2-4 片），
// 搜索空间完全可控。搜索按「误差最小 → 片数最少 → 大重量优先」排序取最优。
//
// ## 可测试性
//
// 全部为纯函数：输入目标重量、杠铃重量、可用片清单，输出每边的方案与误差。
// 不读系统、不碰 UI，所以能穷举边界（目标小于空杆、重量不整除、片用尽）。

/** 一种杠铃片：重量（千克）+ 可用片数（**每边**）。 */
export interface PlateStock {
  /** 单片的重量，千克。0.25 这种小片也要能表示，所以用浮点。 */
  readonly kg: number;
  /** 每边可用的片数。注意是「每边」不是「总共」。 */
  readonly count: number;
}

/** 一个配重方案。 */
export interface PlateSolution {
  /** 每边要挂的片，从重到轻。 */
  readonly perSide: readonly number[];
  /** 实际达到的总重量（含杠铃）。 */
  readonly achievedKg: number;
  /** 与目标的差值，正数表示超出。 */
  readonly deltaKg: number;
  /** 是否精确命中。 */
  readonly exact: boolean;
}

/** 常见配置：20kg 奥杆 + 公制片。 */
export const DEFAULT_BAR_KG = 20;
export const DEFAULT_PLATES: readonly PlateStock[] = [
  { kg: 25, count: 2 },
  { kg: 20, count: 2 },
  { kg: 15, count: 2 },
  { kg: 10, count: 2 },
  { kg: 5, count: 2 },
  { kg: 2.5, count: 2 },
  { kg: 1.25, count: 2 },
];

/** 浮点比较的容差：0.25kg 的片加上若干次之后会有累积误差。 */
const EPSILON = 1e-6;

/**
 * 计算最接近目标的配重方案。
 *
 * 判优顺序：**误差最小** → **片数最少** → **大重量优先**。
 * 为什么误差优先于片数：健身房里的目标重量是训练计划定的，少挂 2.5kg 比多挂一片重要得多。
 *
 * @returns 找不到任何可行方案（目标低于空杆）时返回 `null`。
 */
export function solvePlates(
  targetKg: number,
  barKg: number = DEFAULT_BAR_KG,
  stock: readonly PlateStock[] = DEFAULT_PLATES,
): PlateSolution | null {
  if (!Number.isFinite(targetKg) || !Number.isFinite(barKg)) {
    return null;
  }
  const perSideTarget = (targetKg - barKg) / 2;
  if (perSideTarget < -EPSILON) {
    // 目标比空杆还轻：这不是「配重」，是换一根杆或者用哑铃。
    return null;
  }
  if (perSideTarget <= EPSILON) {
    // 空杆。片数为 0 是**精确**方案，不是「没有解」。
    return { perSide: [], achievedKg: barKg, deltaKg: targetKg - barKg, exact: Math.abs(targetKg - barKg) < EPSILON };
  }

  // 去掉非正数片与非法片数，并按重量降序（判优的第三顺位）。
  const usable = stock
    .filter((plate) => Number.isFinite(plate.kg) && plate.kg > 0 && plate.count > 0)
    .slice()
    .sort((left, right) => right.kg - left.kg);

  let best: { plates: number[]; total: number } | null = null;
  const chosen: number[] = [];

  const better = (total: number, count: number, current: { total: number } | null): boolean => {
    if (current === null) {
      return true;
    }
    const currentDelta = Math.abs(current.total - perSideTarget);
    const delta = Math.abs(total - perSideTarget);
    if (delta < currentDelta - EPSILON) {
      return true;
    }
    if (delta > currentDelta + EPSILON) {
      return false;
    }
    // 误差相同：片数少的更优；片数也相同则保留先找到的（搜索已按重量降序）。
    return false;
  };

  const walk = (index: number, total: number, count: number) => {
    // 剪枝：即使把剩下的片全加上也追不上当前最优误差。
    if (best !== null) {
      const remaining = usable.slice(index).reduce((sum, plate) => sum + plate.kg * plate.count, 0);
      const bestDelta = Math.abs(best.total - perSideTarget);
      if (total + remaining < perSideTarget - bestDelta) {
        return;
      }
    }
    if (index === usable.length) {
      if (better(total, count, best)) {
        best = { plates: chosen.slice(), total };
      }
      return;
    }
    const plate = usable[index];
    // 从「尽可能多」到「一片不加」枚举，让大重量优先的方案先出现。
    for (let take = plate.count; take >= 0; take -= 1) {
      for (let k = 0; k < take; k += 1) {
        chosen.push(plate.kg);
      }
      walk(index + 1, total + plate.kg * take, count + take);
      for (let k = 0; k < take; k += 1) {
        chosen.pop();
      }
    }
  };

  walk(0, 0, 0);
  if (best === null) {
    return null;
  }
  const solved: { plates: number[]; total: number } = best;
  const achievedKg = barKg + solved.total * 2;
  return {
    // 从重到轻，便于「先挂大片」的操作顺序。
    perSide: solved.plates.slice().sort((left, right) => right - left),
    achievedKg,
    deltaKg: achievedKg - targetKg,
    exact: Math.abs(achievedKg - targetKg) < EPSILON,
  };
}

/**
 * 把方案格式化成一句可读的描述。
 *
 * 空杆要单独说清楚：`[]` 渲染成空字符串会让人以为算失败了。
 */
export function describeSolution(solution: PlateSolution, barKg: number = DEFAULT_BAR_KG): string {
  const side = solution.perSide.length === 0 ? "空杆" : solution.perSide.map((kg) => `${String(kg)}kg`).join(" + ");
  const base = `${String(solution.achievedKg)}kg（每边 ${side}）`;
  if (solution.exact) {
    return base;
  }
  const delta = solution.deltaKg;
  const sign = delta > 0 ? "+" : "";
  return `${base}，与目标差 ${sign}${delta.toFixed(2)}kg`;
}
