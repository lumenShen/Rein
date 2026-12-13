// 日程详情面板的「消息插槽」验收：位置 / 重复 / 打卡 / 备注 / 附件 / 插件字段 / 绑定。
//
// 这些用例锁定的是「导入的日程也看得全、改得动」：
//
// - 插件投影（`sync_mode = shared`）的标题/时间/重复在壳里是只读的，但位置、备注、
//   打卡、附件仍然可写——否则「导入的课程不能记笔记」；
// - 打卡按钮只累加 `check_in.count`，不碰其它字段；
// - 用户自己的日程可以把「每周」换成具体星期几，写出去的 `recurrence` 用 ISO 星期，
//   并带上同一个 `series_id`。
//
// 锚点仍然按无障碍标签定时轴上的第一条，避免依赖演示数据里的具体标题。

import { open, expect, test } from "nsh/test";
import type { AccessibilityNode, App, StubRequest, StubResponse } from "nsh/test";

const TIMED_ITEM = /\d{2}:\d{2} 到 \d{2}:\d{2}，来源 /u;

interface Attachment {
  id: string;
  name: string;
  mime?: string | null;
  size_bytes?: number | null;
  uri: string;
}

interface Item {
  item_id: string;
  title: string;
  start_at_utc: number;
  end_at_utc: number;
  status: string;
  all_day: boolean;
  revision: number;
  source_plugin?: string | null;
  source_entity_id?: string | null;
  series_id?: string | null;
  action_route?: string | null;
  priority?: string | null;
  note?: string | null;
  location?: string | null;
  attachments?: Attachment[] | null;
  check_in?: { count: number; need: number; last_completed_at?: number | null } | null;
  detail?: {
    summary?: string | null;
    fields?: { key: string; label: string; value: string; tone?: string | null }[] | null;
    links?: { label: string; route: string }[] | null;
  } | null;
  recurrence?: { interval_weeks: number; weekdays: number[]; until?: number | null } | null;
  sync_mode?: string | null;
}

function at(hour: number, minute = 0): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).getTime();
}

/** 一条「从课表导入」的课程：带位置、周次插槽、打卡与附件。 */
function campusItem(): Item {
  return {
    item_id: "course-1",
    title: "程序设计基础",
    start_at_utc: at(14, 30),
    end_at_utc: at(16, 5),
    status: "confirmed",
    all_day: false,
    revision: 3,
    source_plugin: "v2.campus",
    source_entity_id: "v2:campus:42:7",
    series_id: "v2:campus:42",
    action_route: "/timetable/course/42",
    priority: "normal",
    note: "带讲义",
    location: "三教 304",
    attachments: [
      {
        id: "handout",
        name: "讲义.pdf",
        mime: "application/pdf",
        size_bytes: 2048,
        uri: "https://example.com/handout.pdf",
      },
    ],
    check_in: { count: 1, need: 3, last_completed_at: at(8, 12) },
    detail: {
      summary: "学期第 7 周",
      fields: [{ key: "teacher", label: "教师", value: "王老师" }],
      links: [{ label: "查看课程", route: "/timetable/course/42" }],
    },
  };
}

/** 用户自己建的日程：业务字段可改。 */
function manualItem(): Item {
  return {
    item_id: "manual-1",
    title: "晨会",
    start_at_utc: at(10),
    end_at_utc: at(11),
    status: "confirmed",
    all_day: false,
    revision: 1,
    source_plugin: "rein.manual",
    priority: "normal",
    note: null,
  };
}

/** 桩宿主：`items` 同时是读到的数据和写进去的目标。 */
function host(items: Item[]): Record<string, (request: StubRequest) => StubResponse> {
  return {
    "GET http://127.0.0.1:8080/v1/agenda": () => ({
      body: { items, cursor: 0, has_more: false },
    }),
    "POST http://127.0.0.1:8080/v1/agenda": (request) => {
      const input = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      const id = typeof input.item_id === "string" ? input.item_id : `created-${items.length + 1}`;
      const previous = items.find((candidate) => candidate.item_id === id);
      const next: Item = {
        ...(previous ?? {
          item_id: id,
          status: "confirmed",
          all_day: false,
          revision: 1,
        }),
        item_id: id,
        title: String(input.title ?? previous?.title ?? ""),
        start_at_utc: Number(input.start_at_utc ?? previous?.start_at_utc ?? 0),
        end_at_utc: Number(input.end_at_utc ?? previous?.end_at_utc ?? 0),
        all_day: input.all_day === true,
        revision: (previous?.revision ?? 0) + 1,
        source_plugin: (input.source_plugin as string | null) ?? previous?.source_plugin ?? null,
        source_entity_id:
          (input.source_entity_id as string | null) ?? previous?.source_entity_id ?? null,
        series_id: (input.series_id as string | null) ?? previous?.series_id ?? null,
        action_route: (input.action_route as string | null) ?? previous?.action_route ?? null,
        priority: (input.priority as string | null) ?? previous?.priority ?? null,
        note: (input.note as string | null) ?? null,
        location: (input.location as string | null) ?? null,
        attachments: (input.attachments as Attachment[] | undefined) ?? [],
        check_in:
          (input.check_in as Item["check_in"]) ??
          null,
        detail: (input.detail as Item["detail"]) ?? null,
        recurrence: (input.recurrence as Item["recurrence"]) ?? null,
        sync_mode: (input.sync_mode as string | null) ?? previous?.sync_mode ?? null,
      };
      const index = items.findIndex((candidate) => candidate.item_id === id);
      if (index >= 0) items[index] = next;
      else items.push(next);
      return { body: { item_id: id, revision: next.revision, seq: items.length } };
    },
    "DELETE http://127.0.0.1:8080/v1/agenda/*": (request) => {
      const id = decodeURIComponent(request.url.split("/v1/agenda/")[1] ?? "");
      const index = items.findIndex((candidate) => candidate.item_id === id);
      if (index >= 0) items.splice(index, 1);
      return { body: {} };
    },
  };
}

async function boot(items: Item[]): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: host(items),
  });
  await app.waitFor(items[0].title);
  await app.wait(800);
  return app;
}

function timedItemLabels(node: AccessibilityNode | null, found: string[] = []): string[] {
  if (node === null) return found;
  const label = node.label ?? "";
  if (TIMED_ITEM.test(label)) found.push(label);
  for (const child of node.children ?? []) timedItemLabels(child, found);
  return found;
}

/** 点开当天时间轴上的第一条。 */
async function openFirst(app: App): Promise<void> {
  const labels = timedItemLabels(app.accessibility());
  expect(labels.length > 0).toBe(true);
  await app.press(`label:${labels[0]}`);
  await app.waitFor("编辑");
}

test("导入的课程：位置 / 重复 / 打卡 / 备注 / 附件 / 插件字段 / 绑定都看得到", async () => {
  const items = [campusItem()];
  const app = await boot(items);
  await openFirst(app);

  const texts = app.texts();
  expect(texts).toContain("程序设计基础");
  // 插件插槽的一句话摘要。
  expect(texts).toContain("学期第 7 周");
  // 位置。
  expect(texts).toContain("三教 304");
  // 附件（带格式化后的大小）。
  expect(texts).toContain("讲义.pdf");
  expect(texts).toContain("2 KB");
  // 备注。
  expect(texts).toContain("带讲义");
  // 打卡进度。
  expect(texts).toContain("1/3");
  // 插件字段（壳不解释 key，只画 label/value）。
  expect(texts).toContain("王老师");
  // 绑定：来源插件与「可备注」模式。
  expect(texts).toContain("来源与绑定");
  expect(texts).toContain("v2.campus");
  // 视图里不该出现输入框。
  expect(app.shows("label:备注")).toBe(false);
});

test("导入的课程：打卡只累加次数，标题与时间不变", async () => {
  const items = [campusItem()];
  const app = await boot(items);
  await openFirst(app);

  await app.press("label:打卡");
  await app.waitFor("已打卡");
  await app.wait(400);

  expect(items[0].check_in?.count).toBe(2);
  // 其余字段原样保留。
  expect(items[0].check_in?.need).toBe(3);
  expect(items[0].title).toBe("程序设计基础");
  expect(items[0].location).toBe("三教 304");
  expect(items[0].attachments?.length).toBe(1);
});

test("导入的课程：标题/时间只读，位置与备注仍可改", async () => {
  const items = [campusItem()];
  const app = await boot(items);
  await openFirst(app);

  await app.press("编辑");
  await app.waitFor("保存");

  // 业务字段被锁：没有时间输入框，只有只读行与一句原因。
  expect(app.shows("label:开始时间")).toBe(false);
  expect(app.texts().some((text) => text.includes("由来源插件管理"))).toBe(true);

  // 注解字段可改。
  await app.clear("label:位置");
  await app.type("label:位置", "三教 501");
  await app.press("保存");
  await app.waitFor("已保存");
  await app.wait(500);

  expect(items[0].location).toBe("三教 501");
  expect(items[0].title).toBe("程序设计基础");
  expect(items[0].source_plugin).toBe("v2.campus");
  expect(items[0].series_id).toBe("v2:campus:42");
});

test("自定义日程：开启每周重复并选周三，写出 ISO 星期与系列标识", async () => {
  const items = [manualItem()];
  const app = await boot(items);
  await openFirst(app);

  await app.press("编辑");
  await app.waitFor("保存");

  await app.press("每周");
  await app.wait(200);
  // 2026-12-16 之类：先按当前日期选一个不是默认的星期，测试不应该依赖今天。
  await app.press("label:选择周三");
  await app.press("保存");
  await app.waitFor("已保存");
  await app.wait(500);

  const rule = items[0].recurrence;
  expect(rule !== null && rule !== undefined).toBe(true);
  expect(rule?.interval_weeks).toBe(1);
  expect(rule?.weekdays.includes(3)).toBe(true);
  expect(typeof items[0].series_id).toBe("string");
  expect((items[0].series_id ?? "").startsWith("series:")).toBe(true);
});

test("自定义日程：打卡开关与目标次数能存下来", async () => {
  const items = [manualItem()];
  const app = await boot(items);
  await openFirst(app);

  await app.press("编辑");
  await app.waitFor("保存");

  // 打开打卡，把目标从 1 调到 3。
  await app.press("label:打卡");
  await app.wait(150);
  await app.press("label:增加目标次数");
  await app.press("label:增加目标次数");
  await app.press("保存");
  await app.waitFor("已保存");
  await app.wait(500);

  expect(items[0].check_in?.count).toBe(0);
  expect(items[0].check_in?.need).toBe(3);
});
