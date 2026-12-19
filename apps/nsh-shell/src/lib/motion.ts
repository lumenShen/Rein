// 统一的动效语言（纯函数，不 import `nsh`）。
//
// ## 为什么单独成文件
//
// 壳里凡是「点一下按钮，冒出来一层东西」的地方——Tab Bar 的「更多」、AI 输入条的
// 附件菜单、历史搜索、详情浮层、模型选择 / 专注计划 / 跑步工具等 Sheet、确认框——
// 原来都是 `<If when={open}>` 直接挂载：**瞬间出现、瞬间消失**，既没有「从这里长出来」
// 的方向感，也没有收回的过程（`README.md` 的「动效」缺口记的就是这个）。
//
// 逐个组件各写一套 `createAnimatedValue` 的问题不是代码量，而是**它们会慢慢走散**：
// 菜单 200 ms、抽屉 260 ms、对话框 180 ms，配三种不同的曲线，同一台机器上点五个
// 按钮会看到五种节奏。这里把「时长 / 曲线 / 起始缩放 / 起始位移 / 不透明度爬升点 /
// 遮罩强度」收敛成一张表，组件只声明自己属于哪一类层（`LayerKind`），换动效时改
// 一处就全变。
//
// 纯函数的好处和 `glass.ts` 一样：能被 `node --test` 直接断言
// （`tests/motion.test.mjs`）——「收回比展开快」「菜单里 Opacity 先到位、几何后到位」
// 这类关系肉眼看不出对错，只能由测试守住。
//
// ## 三件事
//
// 1. **每一类层一条曲线**（`LAYER_MOTION`）。`menu` 是「从触发键长出来」：起始缩放
//    0.36、带一点回弹，对应视频里数字键盘从右下角一个 130×150 的小卡片长成整块的
//    过程；`popover` 收敛（0.86），`sheet` 从下方 32 pt 升起，`dialog` 从 0.9 弹到 1，
//    `overlay` 只淡入。
// 2. **进度 → 一帧**（`layerFrame`）。所有层共用一条 0..1 的进度：`0` 是「完全收起」，
//    `1` 是「完全展开」。展开和收回走同一条映射，所以中途反向时画面不会跳。
// 3. **缩放锚点**（`originFor` / `originForRects`）。`menu` 必须从触发键那个角长出来，
//    否则看着像「凭空出现在屏幕中间再缩回去」。已知触发键与面板的矩形时用
//    `originForRects` 算百分比；只知道触发键贴着哪条边时用 `originFor` 的语义值。
//
// ## 与「减弱动态效果」的关系
//
// 这里只给数值，不判断 `reduceMotion()`——那是运行时的事（`motionRuntime.ts`）。
// 开启减弱动态效果时层直接落到终值，不做位移与缩放，但**仍然**要有 0/1 两个状态，
// 所以本文件不提供「关掉动画」的分支。

/** 一类浮层的动效参数。 */
export interface LayerMotion {
  /** 展开时长（ms）。 */
  readonly enterMs: number;
  /** 收回时长（ms）：必须短于展开，收回拖沓会挡住下一次操作。 */
  readonly exitMs: number;
  /** 展开曲线（`cubic-bezier` 的四个控制点，NSH 的 `Easing` 直接吃这个元组）。 */
  readonly enterCurve: MotionCurve;
  /** 收回曲线。 */
  readonly exitCurve: MotionCurve;
  /** 收起时的缩放（1 = 不做缩放）。 */
  readonly scaleFrom: number;
  /** 收起时的位移（pt，向下为正；0 = 原地）。 */
  readonly shiftFrom: number;
  /**
   * 不透明度到达 1 的进度点（0..1）。
   *
   * 小于 1 的含义是「内容先到位、几何继续走」：菜单展开时前 30% 就已经看得清字，
   * 剩下的 70% 只是外框在长大。等于 1 时就是纯线性淡入（整屏覆盖层用）。
   */
  readonly opacityAt: number;
  /** 遮罩最终不透明度（乘在主题的 `sheetScrim` 上；0 = 不要遮罩）。 */
  readonly scrimAlpha: number;
  /** 遮罩淡入 / 淡出的时长（ms）。 */
  readonly scrimMs: number;
}

/** `cubic-bezier()` 的四个控制点。 */
export type MotionCurve = readonly [number, number, number, number];

/**
 * 浮层的五类。
 *
 * - `menu`：贴着触发键弹出、由触发点「长」出来（Tab Bar 更多、AI 附件菜单、数字键盘）；
 * - `popover`：悬浮气泡 / 小菜单，缩放更收敛，不抢内容；
 * - `sheet`：底部抽屉、侧板（详情、模型选择、专注计划、跑步工具）；
 * - `dialog`：居中的确认框 / 提示框（关闭守卫、更新提示）；
 * - `overlay`：整屏覆盖层（历史搜索），只淡入，不做几何变化。
 */
export type LayerKind = "menu" | "popover" | "sheet" | "dialog" | "overlay";

/**
 * 每类层的动效表。
 *
 * 曲线取的是「iOS 27 弹层」的手感：展开用强 ease-out（前快后慢，末段有一点过冲），
 * 收回用 ease-in（先慢后快，消失在最后一帧）。
 *
 * - `menu`：0.36 → 1，带 6% 过冲。视频里数字键盘从 130×150 长到 430×520，比例约
 *   0.3；再小就只剩一个点，再大就看不出「从按钮长出来」。
 * - `popover`：0.86 → 1。
 * - `sheet`：0.98 → 1 加 32 pt 上移；只缩放不位移会像「弹窗从地里冒出来」。
 * - `dialog`：0.9 → 1，无位移（居中弹窗位移会看着在飘）。
 * - `overlay`：1 → 1，纯淡入。
 */
export const LAYER_MOTION: Readonly<Record<LayerKind, LayerMotion>> = {
  menu: {
    enterMs: 300,
    exitMs: 170,
    enterCurve: [0.17, 1.06, 0.26, 1],
    exitCurve: [0.4, 0, 1, 1],
    scaleFrom: 0.36,
    shiftFrom: 0,
    opacityAt: 0.3,
    scrimAlpha: 0,
    scrimMs: 0,
  },
  popover: {
    enterMs: 240,
    exitMs: 150,
    enterCurve: [0.2, 0.94, 0.3, 1],
    exitCurve: [0.4, 0, 1, 1],
    scaleFrom: 0.86,
    shiftFrom: 4,
    opacityAt: 0.4,
    scrimAlpha: 0,
    scrimMs: 0,
  },
  sheet: {
    enterMs: 320,
    exitMs: 200,
    enterCurve: [0.22, 1, 0.32, 1],
    exitCurve: [0.4, 0, 1, 1],
    scaleFrom: 0.98,
    shiftFrom: 32,
    opacityAt: 0.55,
    scrimAlpha: 1,
    scrimMs: 220,
  },
  dialog: {
    enterMs: 220,
    exitMs: 150,
    enterCurve: [0.16, 0.92, 0.28, 1],
    exitCurve: [0.4, 0, 1, 1],
    scaleFrom: 0.9,
    shiftFrom: 0,
    opacityAt: 0.45,
    scrimAlpha: 1,
    scrimMs: 180,
  },
  overlay: {
    enterMs: 200,
    exitMs: 150,
    enterCurve: [0.33, 1, 0.68, 1],
    exitCurve: [0.32, 0, 0.67, 0],
    scaleFrom: 1,
    shiftFrom: 0,
    opacityAt: 1,
    scrimAlpha: 0,
    scrimMs: 0,
  },
};

/** 取某一类层的动效参数（认不出的类型退到 `popover`）。 */
export function layerMotion(kind: LayerKind | undefined): LayerMotion {
  if (kind === undefined) return LAYER_MOTION.popover;
  return LAYER_MOTION[kind] ?? LAYER_MOTION.popover;
}

/** 进度 → 一帧样式（数字，供纯函数测试与非反应式场合使用）。 */
export interface LayerFrame {
  readonly opacity: number;
  readonly scale: number;
  readonly translateY: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 不透明度爬升点的下限：0 会让 `progress = 0` 除零。 */
const MIN_OPACITY_RAMP = 0.001;

/**
 * 把 0..1 的进度换算成这一帧的不透明度 / 缩放 / 位移。
 *
 * `progress = 0` 时 `opacity = 0`（层不可见），`1` 时是终值。中间：
 * 不透明度在 `[0, opacityAt]` 内从 0 爬到 `opacityTo`，之后保持不变；缩放与位移
 * 线性走完。`opacityTo` 是「展开完也只要 96% 不透明」的整屏覆盖层用的。
 */
export function layerFrame(motion: LayerMotion, progress: number, opacityTo = 1): LayerFrame {
  const t = clamp01(progress);
  const target = clamp01(opacityTo);
  const rampEnd = Math.min(1, Math.max(MIN_OPACITY_RAMP, motion.opacityAt));
  const opacity = rampEnd >= 1 ? t * target : clamp01(t / rampEnd) * target;
  return {
    opacity,
    scale: lerp(motion.scaleFrom, 1, t),
    translateY: lerp(motion.shiftFrom, 0, t),
  };
}

/** 层从哪个角长出来。 */
export type LayerAnchor =
  | "center"
  | "top-left"
  | "top"
  | "top-right"
  | "right"
  | "bottom-right"
  | "bottom"
  | "bottom-left"
  | "left";

/** 语义锚点 → `transformOrigin`（百分比；与 `Rect` 无关时用）。 */
export function originFor(anchor: LayerAnchor | undefined): string {
  switch (anchor) {
    case "top-left":
      return "0% 0%";
    case "top":
      return "50% 0%";
    case "top-right":
      return "100% 0%";
    case "right":
      return "100% 50%";
    case "bottom-right":
      return "100% 100%";
    case "bottom":
      return "50% 100%";
    case "bottom-left":
      return "0% 100%";
    case "left":
      return "0% 50%";
    case "center":
    default:
      return "50% 50%";
  }
}

/** 一个矩形（pt）。 */
export interface MotionRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

// modularity-allow: 与 `ui/format.ts` 的 percent 不是同一件事——这里要把 `value`
// 换算成 `size` 的百分比数值（带分母），那边只是给百分比字面量做类型桥接。
function percent(value: number, size: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(size) || size <= 0) return 50;
  return Math.min(100, Math.max(0, (value / size) * 100));
}

/**
 * 触发键与面板都量到之后，算出真正的缩放锚点：触发键中心在面板里的百分比位置。
 *
 * 为什么不是直接用「右下角」：Tab Bar 的「更多」键与收纳面板底边对齐并不精确——
 * 面板的底边在 Tab Bar 之上 8 pt，右边缘与键的右边缘齐平，但键本身宽 54 pt。用
 * `originFor("bottom-right")` 是从面板的**角**长出来，用 `originForRects` 是从**键**
 * 长出来，后者才是「这个菜单是这颗按钮弹出的」。
 *
 * 触发键不在面板范围内时（例如面板比屏幕还高、被滚出去了）夹到 [0, 100]，
 * 保证 `transformOrigin` 合法。
 */
export function originForRects(anchor: MotionRect, panel: MotionRect): string {
  const centerX = anchor.x + anchor.width / 2 - panel.x;
  const centerY = anchor.y + anchor.height / 2 - panel.y;
  return `${round2(percent(centerX, panel.width))}% ${round2(percent(centerY, panel.height))}%`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 收回是否该被跳过：进度已经在 0 上（从未展开、或已经收完）。
 *
 * 运行时的收回分支用它避免「打开失败时也播一段收回」。
 */
export function isSettledClosed(progress: number): boolean {
  return clamp01(progress) <= 0.001;
}
