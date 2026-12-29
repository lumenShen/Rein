// 多级叠层 Sheet 深度管理（1:1 复刻自 AI-Bulter `ui/primitives/sheet.tsx`）。
//
// 纯逻辑模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// 当新 Sheet 叠在旧 Sheet 之上时，下层 Sheet 自动：
// - scale = max(0.84, 1 - depth * 0.065)
// - translateY = -depth * 11
// - borderRadius = depth > 0 ? 22 : 26
// - veilOpacity = min(0.28, depth * 0.14)
// - 退场延迟 45ms（让上层先撤开再回弹）。

export interface SheetDepthTransform {
  readonly depth: number;
  readonly scale: number;
  readonly translateY: number;
  readonly borderRadius: number;
  readonly veilOpacity: number;
  readonly exitDelayMs: number;
}

export const SHEET_STACK_CONSTANTS = {
  scaleStep: 0.065,
  minScale: 0.84,
  translateYStepPx: 11,
  topRadiusPx: 26,
  buriedRadiusPx: 22,
  veilStep: 0.14,
  maxVeil: 0.28,
  exitDelayMs: 45,
  glideEnterMs: 380,
  glideExitMs: 320,
  desktopEnterMs: 300,
  desktopExitMs: 220,
  glideBezier: [0.32, 0.72, 0, 1] as readonly [number, number, number, number],
  upwardRubberbandDim: 180,
  upwardRubberbandConst: 0.28,
  dismissProjectedPx: 110,
  dismissVelocityPxMs: 0.45,
} as const;

export function sheetTransformForDepth(depth: number): SheetDepthTransform {
  const d = Math.max(0, Math.floor(depth));
  return {
    depth: d,
    scale: Math.max(SHEET_STACK_CONSTANTS.minScale, 1 - d * SHEET_STACK_CONSTANTS.scaleStep),
    translateY: -d * SHEET_STACK_CONSTANTS.translateYStepPx,
    borderRadius: d > 0 ? SHEET_STACK_CONSTANTS.buriedRadiusPx : SHEET_STACK_CONSTANTS.topRadiusPx,
    veilOpacity: Math.min(SHEET_STACK_CONSTANTS.maxVeil, d * SHEET_STACK_CONSTANTS.veilStep),
    exitDelayMs: d > 0 ? SHEET_STACK_CONSTANTS.exitDelayMs : 0,
  };
}

export class SheetStack {
  private readonly ids: string[] = [];
  private readonly listeners = new Set<() => void>();

  push(id: string): void {
    if (this.ids.includes(id)) return;
    this.ids.push(id);
    this.notify();
  }

  remove(id: string): void {
    const idx = this.ids.indexOf(id);
    if (idx < 0) return;
    this.ids.splice(idx, 1);
    this.notify();
  }

  /** 返回该 Sheet 距栈顶的深度（0 = 最顶层；未入栈也返回 0）。 */
  depthOf(id: string): number {
    const idx = this.ids.indexOf(id);
    if (idx < 0) return 0;
    return this.ids.length - 1 - idx;
  }

  size(): number {
    return this.ids.length;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export const globalSheetStack = new SheetStack();
