// 托举容器「裁切遮罩」纯数学：把目标内容裁到容器当前的圆角矩形内。
//
// 为什么用原生 `clipPath: inset(... round ...)` 而不是给内容套一个逐帧改宽高的
// `overflow: hidden` 盒子：
// - 改内容盒子的 left/top/width/height 会让整页每帧重新排版（文字重排、输入焦点/滚动抖动）；
// - NSH 的 `clipPath` 是纯绘制/命中裁切（不参与布局），文档明确支持 `inset()` 逐帧变形，
//   且「只有形状内部才画、才接收点击」。内容本身保持不透明——从容器里「露出来」而不是
//   整屏淡入，避免全屏透明度闪烁的割裂感。
//
// 纯模块：不 import `nsh`，由 `node --test` 直接断言。

import { clamp } from "./format.ts";
import type { MotionRect } from "./containerMotionTokens.ts";

/** 内容元素自身的矩形（与 `MotionRect` 同构；独立命名便于调用方区分参照物）。 */
export type ClipBox = MotionRect;

export interface ContainerClipInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** 容器矩形相对内容盒子的裁切内缩（四边均夹到 `[0, 盒子尺寸]`，容器在外时整边裁掉）。 */
export function containerClipInsets(container: MotionRect, box: ClipBox): ContainerClipInsets {
  const width = Math.max(0, box.width);
  const height = Math.max(0, box.height);
  return {
    left: clamp(container.x - box.x, 0, width),
    right: clamp(box.x + width - (container.x + container.width), 0, width),
    top: clamp(container.y - box.y, 0, height),
    bottom: clamp(box.y + height - (container.y + container.height), 0, height),
  };
}

/**
 * 生成内容裁切图形；完全露出（四边内缩都 ≈0）或输入非法时返回 `undefined`（调用方写 `"none"`）。
 * 圆角夹到当前可见区域的短边一半，避免小裁切阶段圆角越界。
 */
export function containerClipPath(
  container: MotionRect,
  box: ClipBox,
  radius: number,
): string | undefined {
  if (!(box.width > 0) || !(box.height > 0)) return undefined;
  if (
    !Number.isFinite(container.x) ||
    !Number.isFinite(container.y) ||
    !Number.isFinite(container.width) ||
    !Number.isFinite(container.height)
  ) {
    return undefined;
  }
  const insets = containerClipInsets(container, box);
  if (insets.top < 0.01 && insets.right < 0.01 && insets.bottom < 0.01 && insets.left < 0.01) {
    return undefined;
  }
  const visibleW = Math.max(0, box.width - insets.left - insets.right);
  const visibleH = Math.max(0, box.height - insets.top - insets.bottom);
  const safeRadius = Number.isFinite(radius) ? Math.max(0, radius) : 0;
  const r = Math.min(safeRadius, Math.min(visibleW, visibleH) / 2);
  const n = (v: number): number => Number(v.toFixed(2));
  return `inset(${n(insets.top)}px ${n(insets.right)}px ${n(insets.bottom)}px ${n(insets.left)}px round ${n(r)}px)`;
}
