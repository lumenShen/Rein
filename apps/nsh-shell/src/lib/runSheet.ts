// 多档位可拖动底部抽屉的纯物理计算：不 import `nsh`，可用 `node --test` 直测。
//
// 遵循 Apple Fluid Interfaces 的三个核心机制：
// 1. 三档停靠点（expanded / medium / peek），以 translateY 表示相对展开态的下移量；
// 2. 越界橡皮筋阻尼（rubberband），手指拖过顶部/底部边界时柔和抵抗而非硬截断；
// 3. 动量投影（project），松手时按速度投射最终落点，再吸附到最近档位。

export type SheetDetent = "peek" | "medium" | "expanded";

export interface SheetGeometry {
  /** 抽屉容器本身的高度（expanded 时的高度，pt）。 */
  readonly sheetHeight: number;
  /** 各档位对应的 translateY（0 = 完全展开；越大 = 越收起）。 */
  readonly offsets: Readonly<Record<SheetDetent, number>>;
}

/**
 * 按视口高度计算三档高度与 translateY 偏移：
 * - expanded: 84% 视口高（最大 760pt），translateY = 0
 * - medium:   50% 视口高（最小 340pt，最大 460pt）
 * - peek:     27% 视口高（最小 208pt，最大 256pt）
 */
export function computeSheetGeometry(viewportHeight: number): SheetGeometry {
  const vh = Math.max(480, viewportHeight);
  const sheetHeight = Math.round(Math.min(760, Math.max(420, vh * 0.84)));
  const mediumVisible = Math.round(Math.min(sheetHeight - 80, Math.max(320, Math.min(450, vh * 0.50))));
  const peekVisible = Math.round(Math.min(mediumVisible - 60, Math.max(204, Math.min(248, vh * 0.27))));
  return {
    sheetHeight,
    offsets: {
      expanded: 0,
      medium: Math.max(0, sheetHeight - mediumVisible),
      peek: Math.max(0, sheetHeight - peekVisible),
    },
  };
}

/** Apple 橡皮筋公式：越界时递减跟手。 */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  const dim = Math.max(1, dimension);
  return (overshoot * dim * constant) / (dim + constant * Math.abs(overshoot));
}

/** 把拖动过程中的裸 translateY 夹在 [min, max] 并在越界处施加橡皮筋阻尼。 */
export function applyRubberband(
  rawY: number,
  minY: number,
  maxY: number,
  dimension: number,
): number {
  if (rawY < minY) {
    return minY + rubberband(rawY - minY, dimension);
  }
  if (rawY > maxY) {
    return maxY + rubberband(rawY - maxY, dimension);
  }
  return rawY;
}

/**
 * Apple 动量投影：由松手瞬间速度（pt/ms）预测惯性滑行距离。
 * `decelerationRate = 0.992` 给抽屉比普通列表更干脆的甩动手感。
 */
export function projectOffset(velocityPtPerMs: number, decelerationRate = 0.992): number {
  const velocityPerSec = velocityPtPerMs * 1_000;
  return ((velocityPerSec / 1_000) * decelerationRate) / (1 - decelerationRate);
}

/** 松手后仍构成「甩动」的速度阈值（pt/ms = 250 pt/s）；低于它只按松手位置吸附。 */
export const SNAP_FLING_VELOCITY_PT_PER_MS = 0.25;

function nearestDetent(
  y: number,
  offsets: Readonly<Record<SheetDetent, number>>,
): SheetDetent {
  const candidates: readonly SheetDetent[] = ["expanded", "medium", "peek"];
  let best: SheetDetent = "medium";
  let bestDist = Infinity;
  for (const detent of candidates) {
    const dist = Math.abs(y - offsets[detent]);
    if (dist < bestDist) {
      bestDist = dist;
      best = detent;
    }
  }
  return best;
}

/**
 * 根据松手时的最终 y 与速度，选出目标吸附档位。
 *
 * 默认按松手位置离哪个档位最近就吸附到哪个；只有速度达到甩动阈值时才用
 * 动量投影覆盖，并且只允许沿速度方向换到更近速度侧的档位（避免很小的
 * 残余 vy 把刚拖到目标档位附近的抽屉甩去另一档）。
 */
export function resolveSnapDetent(
  currentY: number,
  velocityPtPerMs: number,
  offsets: Readonly<Record<SheetDetent, number>>,
): SheetDetent {
  const releaseNearest = nearestDetent(currentY, offsets);
  if (!Number.isFinite(velocityPtPerMs) || Math.abs(velocityPtPerMs) < SNAP_FLING_VELOCITY_PT_PER_MS) {
    return releaseNearest;
  }
  const projected = currentY + projectOffset(velocityPtPerMs);
  const projectedNearest = nearestDetent(projected, offsets);
  const moveY = offsets[projectedNearest] - offsets[releaseNearest];
  // 速度向下（translateY 增大）只能去更收起的档位；向上只能去更展开的档位。
  const sameDirection =
    velocityPtPerMs < 0 ? moveY < 0 : moveY > 0;
  return sameDirection ? projectedNearest : releaseNearest;
}

/** 点击把手时循环切换档位：peek → medium → expanded → peek。 */
export function nextDetent(current: SheetDetent): SheetDetent {
  if (current === "peek") return "medium";
  if (current === "medium") return "expanded";
  return "peek";
}
