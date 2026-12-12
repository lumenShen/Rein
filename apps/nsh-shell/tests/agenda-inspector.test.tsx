// 日程详情面板的操作入口：删除与整体平移。
//
// 这两个按钮是「端点 → UI 入口」的最后一步，之前没有任何自动化覆盖。
// 只断言可见文本，不依赖截图。
//
// 锚点不能是某一条具体标题：演示数据按星期排（周四才有「数据结构」），按标题找的那一版
// 一周里有六天点不到东西。这里从无障碍树里取当天时间轴上的第一条——标签形如
// `标题 08:30 到 10:00，来源 课表`——再按标签点它。

import { open, expect, test } from "nsh/test";
import type { AccessibilityNode } from "nsh/test";

// `src/demo.tsx` 里详情面板的「状态」行只可能渲染这四个值之一。
const STATUS_VALUES = ["confirmed", "进行中", "已完成", "proposed（AI 建议，待确认）"];

const TIMED_ITEM = /\d{2}:\d{2} 到 \d{2}:\d{2}，来源 /u;

function timedItemLabels(node: AccessibilityNode | null, found: string[] = []): string[] {
  if (node === null) return found;
  const label = node.label ?? "";
  if (TIMED_ITEM.test(label)) found.push(label);
  for (const child of node.children ?? []) timedItemLabels(child, found);
  return found;
}

test("点开任意日程条目后，详情面板提供删除与延后入口", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 1200, height: 820 });

  const labels = timedItemLabels(app.accessibility());
  expect(labels.length > 0).toBe(true);

  await app.press(`label:${labels[0]}`);
  await app.waitFor("删除");

  const texts = app.texts();
  expect(texts).toContain("删除");
  expect(texts).toContain("延后 1 小时");
  expect(texts).toContain("状态");
  expect(STATUS_VALUES.some((status) => texts.includes(status))).toBe(true);
});
