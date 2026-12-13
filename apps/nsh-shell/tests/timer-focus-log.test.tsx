// 番茄钟「今日记录」的来源验收。
//
// 之前这一栏渲染的是 `demo.tsx` 里的种子（「算法作业（专注块）」等），用户从没做过那些
// 专注，却会以为自己以前的记录丢了。这些用例锁定两件事：
//
// 1. 没有真实记录时显示「今天还没有专注记录」，**不是**演示数据；
// 2. 服务端日程里的 `rein.focus` 条目才会被投影成记录（今天 + 时间/分钟数正确）。

import { open, expect, test } from "nsh/test";

import type { AgendaItemDto } from "../src/host/http";
import { NO_FOCUS_HINT, toFocusRecords } from "../src/demo";

function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

function item(overrides: Partial<AgendaItemDto>): AgendaItemDto {
  return {
    item_id: "ent_focus_1",
    title: "专注 25 分钟",
    start_at_utc: at(2026, 12, 10, 9),
    end_at_utc: at(2026, 12, 10, 9, 25),
    status: "confirmed",
    all_day: false,
    revision: 1,
    source_plugin: "rein.focus",
    action_route: null,
    ...overrides,
  };
}

const NOW = new Date(2026, 11, 10, 12, 0, 0);

test("番茄钟：没有真实专注时显示空提示，而不是演示数据", async () => {
  // `network: {}`：所有请求都失败，用例因此与「本机是否恰好起着一个 rein-server」无关。
  // 否则在一个连着真实账号的开发机上跑测试，会把「有记录」误判成失败。
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });

  // 初始页是日程；切到番茄钟（左侧导航与 Tab Bar 都有同名项，按标签点第一处即可）。
  await app.press("番茄钟");
  await app.wait(300);

  const texts = app.texts();
  expect(texts).toContain(NO_FOCUS_HINT);
  // 桌面端左二栏现在是「安排专注」面板，记录只出现在主内容的「今日记录」里——
  // 那条列表头（「今日 N 轮」）随列表屏一起下线了，这里断言的是**空态本身**。
  // 空态只有一句：没有记录时不显示「今日专注」这张账卡（0 段 0 分钟的卡片是噪音）。
  expect(texts.filter((text) => text === NO_FOCUS_HINT).length).toBe(1);
  expect(texts).not.toContain("今日专注");
  // 演示种子必须已经删掉：这些字符串来自旧的 `state.timerLog`，用户从未做过这些专注。
  expect(texts.some((text) => text.includes("算法作业（专注块）"))).toBe(false);
  expect(texts.some((text) => text.includes("英语口语"))).toBe(false);
});

test("专注记录：只取今天的 rein.focus 条目，时间与分钟数来自真实起止", () => {
  const records = toFocusRecords(
    [
      item({}),
      // 中止的那一条：标题带「（中止）」，时长为实际 elapsed。
      item({
        item_id: "ent_focus_2",
        title: "专注 3 分钟（中止）",
        start_at_utc: at(2026, 12, 10, 8, 30),
        end_at_utc: at(2026, 12, 10, 8, 33),
      }),
      // 昨天的：不算「今日」。
      item({
        item_id: "ent_focus_yesterday",
        start_at_utc: at(2026, 12, 9, 23, 0),
        end_at_utc: at(2026, 12, 9, 23, 25),
      }),
      // 被取消的专注：日程页也把它藏起来，番茄钟的「今日 N 轮」不得算进去。
      item({
        item_id: "ent_focus_cancelled",
        status: "cancelled",
        start_at_utc: at(2026, 12, 10, 7),
        end_at_utc: at(2026, 12, 10, 7, 25),
      }),
      // 别的来源：不是专注记录（课表不能冒充「今日 N 轮」）。
      item({
        item_id: "ent_timetable",
        title: "数据结构",
        source_plugin: "rein.timetable",
        start_at_utc: at(2026, 12, 10, 10),
        end_at_utc: at(2026, 12, 10, 11),
      }),
    ],
    NOW,
  );

  expect(records.length).toBe(2);
  // 最新的在最上面。
  expect(records[0].id).toBe("ent_focus_1");
  expect(records[0].at).toBe("09:00");
  expect(records[0].minutes).toBe(25);
  expect(records[0].aborted).toBe(false);
  expect(records[1].title).toBe("专注 3 分钟（中止）");
  expect(records[1].minutes).toBe(3);
  expect(records[1].aborted).toBe(true);
});
