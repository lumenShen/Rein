// 滚轮选择器（`components/picker/WheelPicker.tsx`）的纯数学。
//
// 为什么单独一层：滚轮的手感全在「拖了多远算几格」这一句话里，而这句话必须能被
// Node 断言（`npx nsh test` 之外还有 `tests/*.test.mjs` 直接跑纯函数）。所以这里
// 不 import `nsh`、不碰 React，只吃数字吐数字——和 `agenda/model.ts` 的分工一样。
//
// 坐标约定（和 `PanResponder` 的 `gestureState` 一致）：
//   手指往上拖 → `dy < 0` → 看到后面的值 → 索引 **增大**。
//   所以「换几格」= `-dy / 行高`，不是 `dy / 行高`。这个符号写反了，滚轮就会
//   反着滚，而反着滚的滚轮看起来像「卡住」——最难定位的一类 bug。

/** 一行的高度（pt）。拖动位移除以它就是「换了几格」。 */
export const WHEEL_ROW_PX = 40;

/** 视口里同时显示几行（奇数：正中那一行是选中的值）。 */
export const WHEEL_VISIBLE_ROWS = 5;

/**
 * 视口上下各多画几行：拖到一半时最上面/最下面不能露白。
 *
 * 也是「拖动位移最多走几行」——多画一行，就只允许拖一行。
 */
export const WHEEL_OVERSCROLL_ROWS = 1;

/**
 * 原地一甩的速度门槛（pt/s）：位移不足半行但甩得够快，就算翻一格。
 */
const FLICK_VY = 1200;

/**
 * 环形索引：`hour` / `minute` 这类循环列，`-1` 要落回 `count - 1`。
 *
 * 用两层取模而不是 `%` 一次，是因为 JS 的 `%` 对负数返回负数（`-1 % 24 === -1`），
 * 直接拿来当数组下标会读到 `undefined`。
 */
export function wrapIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index % count) + count) % count;
}

/** 有界索引：`颗数`、`间隔周数` 这类不可循环的列，两端就停在两端。 */
export function clampIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, index));
}

/** 按 `wrap` 把索引收进 `0..count-1`：循环列回绕，有序列夹住。 */
export function settleIndex(index: number, count: number, wrap: boolean): number {
  return wrap ? wrapIndex(index, count) : clampIndex(index, count);
}

/** 拖动时手指位移能走多远：超过一行就会露出空白，所以夹住。 */
export function clampDragOffset(dy: number, rowPx: number = WHEEL_ROW_PX): number {
  const limit = WHEEL_OVERSCROLL_ROWS * rowPx;
  return Math.max(-limit, Math.min(limit, dy));
}

export interface WheelStepsInput {
  /** 手指从按下到松手的总位移（pt，向下为正）。 */
  readonly dy: number;
  /** 松手时的纵向速度（pt/s，向下为正，`PanResponder` 的单位）。 */
  readonly vy: number;
  /** 当前索引。 */
  readonly index: number;
  /** 这一列有几个值。 */
  readonly count: number;
  /** 到两端是否回绕。 */
  readonly wrap: boolean;
  readonly rowPx?: number;
}

/**
 * 松手后要换几格：以**位移**为准，四舍五入成整行。
 *
 * 为什么不用「位移 + 速度预测」：这是个离散控件（一格一个值），按速度预测会让
 * 「手指明明只拖了一格，值却跳了三格」——手指和结果对不上，比「甩不远」难受得多。
 * 速度只在一种情况下参与：**原地一甩**（位移不到半行、但速度很快），这是触屏上
 * 「快速翻一格」的惯用手势，少了它滚轮会显得发木。
 *
 * 有序列把结果夹在两端，所以「到头了」表现为滚轮不动（而不是跳回另一头）。
 */
export function wheelSteps(input: WheelStepsInput): number {
  const rowPx = input.rowPx ?? WHEEL_ROW_PX;
  if (rowPx <= 0 || input.count <= 0) return 0;
  const raw = Math.round(-input.dy / rowPx);
  const steps = raw !== 0 ? raw : Math.abs(input.vy) >= FLICK_VY ? (input.vy < 0 ? 1 : -1) : 0;
  if (steps === 0) return 0;
  // 循环列：步数原样返回（`24` 步在 24 个值里就是「回到 0」，由调用方取模）。
  if (input.wrap) return steps;
  // 有序列：夹到两端之后**实际**走了几格。到头了就是 0，滚轮只回弹，不换值。
  const target = clampIndex(input.index + steps, input.count);
  return target - input.index;
}

/**
 * 一列可选值：`optionRange(0, 23)` → `0..23`（**含** `to`）。
 *
 * 包含右端点是刻意的：时 0..23、分 0..55（步进 5）这类「自然区间」写出来就是
 * `optionRange(0, 23)` / `optionRange(0, 55, 5)`，不用在调用处想 `to + 1`。
 */
export function optionRange(from: number, to: number, step: number = 1): readonly number[] {
  if (step <= 0 || to < from) return [];
  const out: number[] = [];
  for (let value = from; value <= to; value += step) {
    out.push(value);
  }
  return out;
}

/** 值在当前列里的索引；不在列里就取最近的（负数、脏数据都不会让滚轮空转）。 */
export function indexOfValue(options: readonly number[], value: number): number {
  if (options.length === 0) return 0;
  const exact = options.indexOf(value);
  if (exact >= 0) return exact;
  let best = 0;
  let bestGap = Number.POSITIVE_INFINITY;
  for (let index = 0; index < options.length; index += 1) {
    const gap = Math.abs(options[index] - value);
    if (gap < bestGap) {
      best = index;
      bestGap = gap;
    }
  }
  return best;
}
