// 「放大到全屏」的起点：被点的那张课程卡片在窗口里的矩形。
//
// 壳在点下播放键的那一刻量一次（`measure()`），沉浸浮层再从同一个矩形长到全屏。
// 量不到就返回 `null`：浮层直接全屏出现，不假装做过过渡。

import type { ViewRef } from "nsh";

export interface SessionOrigin {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export async function measureOrigin(
  node: ViewRef | null | undefined,
): Promise<SessionOrigin | null> {
  if (node === null || node === undefined) {
    return null;
  }
  const measured = await node.measure();
  if (measured === null || measured.bounds.size.width <= 0) {
    return null;
  }
  return {
    x: measured.pagePosition.x,
    y: measured.pagePosition.y,
    width: measured.bounds.size.width,
    height: measured.bounds.size.height,
  };
}
