// 消息飞行矩形注册表（基于 `ViewRef.measure()` 的 `pagePosition`，与根级飞行层同一坐标系）。
import type { ViewRef } from "nsh";
import type { FlightPoint, FlightRect } from "./messageFlightMath.ts";

type ViewGetter = () => ViewRef | undefined | null;

export interface TargetMeasurement {
  readonly bubble: FlightRect | null;
  readonly attachments: readonly FlightRect[];
}

interface TargetEntry {
  bubble: ViewGetter;
  attachments: () => ViewGetter[];
  readonly enabled?: () => boolean;
}

const targets = new Map<string, TargetEntry>();
let composerSource: { text: ViewGetter; attachments: () => ViewGetter[] } | null = null;

export function registerComposerFlightSource(source: {
  text: ViewGetter;
  attachments: () => ViewGetter[];
}): void {
  composerSource = source;
}

export async function measureView(ref: ViewRef | undefined | null): Promise<FlightRect | null> {
  if (!ref) return null;
  try {
    const result = await ref.measure();
    if (!result) return null;
    return {
      left: result.pagePosition.x,
      top: result.pagePosition.y,
      width: result.bounds.size.width,
      height: result.bounds.size.height,
    };
  } catch {
    return null;
  }
}

/** 把输入框当前文字区域与附件瓦片区域同步/异步测量为飞行起点（text 左上角与附件框左上点）。 */
export async function measureComposerSource(): Promise<{
  text: FlightPoint | null;
  attachments: FlightPoint[];
  textRect: FlightRect | null;
}> {
  if (!composerSource) return { text: null, attachments: [], textRect: null };
  const textRect = await measureView(composerSource.text());
  if (textRect) lastTextRect = textRect;
  const attRects = (await Promise.all(composerSource.attachments().map((g) => measureView(g()))))
    .filter((r): r is FlightRect => r !== null && r.width > 0);
  return {
    text: textRect ? { x: textRect.left, y: textRect.top } : null,
    attachments: attRects.map((r) => ({ x: r.left, y: r.top })),
    textRect,
  };
}

export function registerFlightTarget(
  nodeId: string,
  entry: TargetEntry,
): () => void {
  targets.set(nodeId, entry);
  return () => {
    if (targets.get(nodeId) === entry) targets.delete(nodeId);
  };
}

export async function measureFlightTarget(nodeId: string): Promise<TargetMeasurement | null> {
  const entry = targets.get(nodeId);
  if (!entry) return null;
  if (entry.enabled && !entry.enabled()) return null;
  const bubble = await measureView(entry.bubble());
  const rects = (await Promise.all(entry.attachments().map((g) => measureView(g()))))
    .filter((r): r is FlightRect => r !== null && r.width > 0);
  return { bubble, attachments: rects };
}

let lastTextRect: FlightRect | null = null;
export function getLastComposerTextRect(): FlightRect | null {
  return lastTextRect;
}
