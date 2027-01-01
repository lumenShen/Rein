// 日程详情面板的验收：点开先「看」，再「改」或「删」；新建走同一张表单。
//
// 只断言可见文本、无障碍树与发出去的请求体，不依赖截图。
// 宿主用 `network` 桩顶替：写入后壳会从服务端重读，桩里的数组就是「权威数据」。
//
// 锚点不能是某一条具体标题：演示数据按星期排（周四才有「数据结构」），按标题找的那一版
// 一周里有六天点不到东西。这里从无障碍树里取当天时间轴上的第一条——标签形如
// `标题 08:30 到 10:00，来源 课表`——再按标签点它。

import { open, expect, test } from "nsh/test";
import type { AccessibilityNode, App, StubRequest, StubResponse } from "nsh/test";

const TIMED_ITEM = /\d{2}:\d{2} 到 \d{2}:\d{2}，来源 /u;

interface Item {
  item_id: string;
  title: string;
  start_at_utc: number;
  end_at_utc: number;
  status: string;
  all_day: boolean;
  revision: number;
  source_plugin?: string | null;
  action_route?: string | null;
  priority?: string | null;
  note?: string | null;
}

function at(hour: number, minute = 0): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).getTime();
}

function item(id: string, title: string, startHour: number, endHour: number): Item {
  return {
    item_id: id,
    title,
    start_at_utc: at(startHour),
    end_at_utc: at(endHour),
    status: "confirmed",
    all_day: false,
    revision: 1,
    source_plugin: "rein.manual",
    priority: "normal",
    note: null,
  };
}

/** 桩宿主：`items` 是它的全部数据，壳读到的、写进去的、删掉的都在这里。 */
function host(items: Item[]): Record<string, (request: StubRequest) => StubResponse> {
  return {
    "GET http://127.0.0.1:8080/v1/agenda": () => ({
      body: { items, cursor: 0, has_more: false },
    }),
    "POST http://127.0.0.1:8080/v1/agenda": (request) => {
      const input = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      const id = typeof input.item_id === "string" ? input.item_id : `created-${items.length + 1}`;
      const next: Item = {
        item_id: id,
        title: String(input.title),
        start_at_utc: Number(input.start_at_utc),
        end_at_utc: Number(input.end_at_utc),
        status: String(input.status ?? "confirmed"),
        all_day: input.all_day === true,
        revision: 2,
        source_plugin: (input.source_plugin as string | null) ?? null,
        action_route: (input.action_route as string | null) ?? null,
        priority: (input.priority as string | null) ?? null,
        note: (input.note as string | null) ?? null,
      };
      const index = items.findIndex((candidate) => candidate.item_id === id);
      if (index >= 0) items[index] = next;
      else items.push(next);
      return { body: { item_id: id, revision: 2, seq: items.length } };
    },
    "DELETE http://127.0.0.1:8080/v1/agenda/*": (request) => {
      const id = decodeURIComponent(request.url.split("/v1/agenda/")[1] ?? "");
      const index = items.findIndex((candidate) => candidate.item_id === id);
      if (index >= 0) items.splice(index, 1);
      return { body: {} };
    },
  };
}

/**
 * 打开应用并等启动流程安静下来。
 *
 * 连上宿主之后还有几路请求（设备、专注记录、计划……）会各更新一次状态，页面子树
 * 在这些更新里会重建；落在重建期间的点击会被吞掉——面板像是「点了没反应」。
 */
async function boot(items: Item[], width: number, height: number): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width,
    height,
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

test("窄屏：点条目先看，点编辑再改，保存后列表更新", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 390, 844);

  const labels = timedItemLabels(app.accessibility());
  expect(labels.length > 0).toBe(true);

  await app.press(`label:${labels[0]}`);
  await app.waitFor("编辑");

  // 「看」的模式：标题、时间、三个动作都在，不夹带输入框。
  const view = app.texts();
  expect(view).toContain("晨会");
  expect(view).toContain("10:00–11:00");
  expect(view).toContain("标记完成");
  expect(view).toContain("删除日程");
  expect(app.shows("label:标题")).toBe(false);
  // 面板正文必须真的可见（曾因 auto 高度 Sheet 内 Scroll 收缩而只剩底部按钮）。
  const bindingCard = app.layout("text:来源与绑定");
  expect(bindingCard !== null && !bindingCard.clipped).toBe(true);

  // 面板停在半屏，三个动作在下半屏里、完整可见——拇指够得到，也没有被裁掉。
  const editButton = app.layout("text:编辑");
  expect(editButton !== null).toBe(true);
  expect(editButton?.y ?? 0).toBeGreaterThan(420);
  expect((editButton?.y ?? 0) + (editButton?.height ?? 0)).toBeLessThanOrEqual(844);

  await app.press("编辑");
  await app.waitFor("保存");

  // 进编辑就铺满：顶栏的「保存」在屏幕上方，日期与时间不用滚动就能看到。
  expect(app.layout("label:保存")?.y ?? 999).toBeLessThan(160);
  expect(app.shows("label:开始时间")).toBe(true);
  const dateField = app.layout("label:日程日期");
  expect(dateField !== null && !dateField.clipped).toBe(true);

  await app.clear("label:标题");
  await app.type("label:标题", "周会");
  await app.press("保存");
  await app.waitFor("已保存");

  expect(items.length).toBe(1);
  expect(items[0].title).toBe("周会");
  // 面板收起后，时间轴上是改完的标题。
  expect(app.texts()).toContain("周会");
});

test("窄屏：取消编辑回到查看，草稿不会留在面板里", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 390, 844);

  const labels = timedItemLabels(app.accessibility());
  await app.press(`label:${labels[0]}`);
  await app.waitFor("编辑");
  await app.press("编辑");
  await app.waitFor("保存");
  await app.clear("label:标题");
  await app.type("label:标题", "没保存的改动");
  await app.press("取消");
  await app.waitFor("删除日程");

  expect(app.texts()).toContain("晨会");
  expect(app.shows("没保存的改动")).toBe(false);
  // 取消不该写服务端。
  expect(items[0].title).toBe("晨会");

  // 再进编辑：标题回到保存值，而不是上次没保存的草稿。
  await app.press("编辑");
  await app.waitFor("保存");
  expect(app.value("label:标题")).toBe("晨会");
});

test("窄屏：删除要确认；确认后条目消失", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 390, 844);

  const labels = timedItemLabels(app.accessibility());
  await app.press(`label:${labels[0]}`);
  await app.waitFor("删除日程");

  // 第一次选「取消」：应用内 IosAlert 确认框弹出，取消后条目还在。
  await app.press("删除日程");
  await app.waitFor("text:删除这条日程？");
  await app.press("取消");
  await app.wait(300);
  expect(items.length).toBe(1);

  // 第二次选「删除」：服务端删掉，面板收起，时间轴上不再有它。
  await app.press("删除日程");
  await app.waitFor("text:删除这条日程？");
  await app.press("label:删除");
  await app.waitFor("已删除");
  expect(items.length).toBe(0);
  await app.wait(600);
  expect(app.shows("晨会")).toBe(false);
});

test("窄屏：点时间轴上的空白处，在那个时刻新建", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 390, 844);

  // 11:30：时间轴从 06:00 起、每小时 56pt，5.5 小时后就是 11:30（对齐到半小时）。
  // 取上半屏而不是 13:30：时间轴在悬浮底栏（日/周/月/四象限/浏览 + 今天）之下还延伸
  // 一段，压在底栏下面的那几点按下去命中的是底栏的键，不是时间轴。
  await app.press("id:agenda-timeline-grid", { position: { x: 40, y: 5 * 56 + 28 } });
  await app.waitFor("保存");
  expect(app.value("label:开始时间")).toBe("11:30");
  expect(app.value("label:结束时间")).toBe("12:30");

  await app.type("label:标题", "临时会");
  await app.press("保存");
  await app.waitFor("已新建日程");

  const created = items.find((candidate) => candidate.title === "临时会");
  expect(created?.start_at_utc).toBe(at(11, 30));
  expect(created?.end_at_utc).toBe(at(12, 30));
});

test("窄屏月历：选中没有安排的一天，可以直接在那天新建", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 390, 844);

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dayLabel = `${tomorrow.getMonth() + 1}月${tomorrow.getDate()}日`;

  await app.press("月");
  await app.wait(300);
  // 桩宿主只有今天一条，明天那格是空的。
  await app.press(`label:${dayLabel}，0 项`);
  // 选中日的议程在月历下面，先把内容滚上来——它原本压在底部悬浮行下面。
  await app.scroll(`label:${dayLabel}，0 项`, 260);
  await app.wait(200);
  await app.waitFor("在这天新建");
  await app.press("在这天新建");
  await app.waitFor("保存");

  // 面板已经带着这一天的日期打开，时间给了 9:00。
  expect(app.texts()).toContain(
    `${dayLabel} 周${"日一二三四五六"[tomorrow.getDay()]}`,
  );
  expect(app.value("label:开始时间")).toBe("09:00");

  await app.press("取消");
  await app.wait(300);
  expect(app.shows("label:标题")).toBe(false);
});

test("桌面：同一套面板，新建后出现在时间轴上", async () => {
  const items = [item("a", "晨会", 10, 11)];
  const app = await boot(items, 1200, 820);

  await app.press("新建日程");
  await app.waitFor("保存");
  await app.type("label:标题", "周会");
  await app.press("保存");
  await app.waitFor("已新建日程");

  const created = items.find((candidate) => candidate.title === "周会");
  expect(created !== undefined).toBe(true);
  // 默认落在下一个整点，时长一小时。
  expect((created?.start_at_utc ?? 0) % 3_600_000).toBe(0);
  expect((created?.end_at_utc ?? 0) - (created?.start_at_utc ?? 0)).toBe(3_600_000);
  expect(created?.source_plugin).toBe("rein.manual");
  expect(app.texts()).toContain("周会");
});
