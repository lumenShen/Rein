// 课表设置二级页的窄屏验收：齿轮进得去、时间校准改得动、返回回得来。
//
// 这一页是这次改动的核心之一：手机端原先既没有个人信息卡的去处，也没有退出登录的入口。
// 只断言可见文本与无障碍名，不依赖截图；数据层（夹范围、投影偏移）由
// `tests/timetable.test.mjs` 覆盖。

import { open, expect, test } from "nsh/test";

function has(app: { texts(): string[] }, needle: string): boolean {
  return app.texts().some((text) => text.includes(needle));
}

test("窄屏课表：齿轮进入课表设置，时间校准生效并可返回", async () => {
  const app = await open("../App.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(400);

  // 窄屏底栏只放四个一级页 + 更多；课表在「更多」里（既有行为，这里不改）。
  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // 课表页顶栏左侧是齿轮：个人摘要卡已经搬去设置页，页面上不再有学校 / 姓名那一行。
  expect(app.shows("label:课表设置")).toBe(true);

  await app.press("label:课表设置");
  await app.wait(300);
  // 标题与分区都在。
  expect(has(app, "教务账号")).toBe(true);
  expect(has(app, "时间校准")).toBe(true);
  expect(has(app, "启动时自动同步")).toBe(true);

  // 默认不校准；点 +5 之后文案变成「推迟 5 分钟」，再点 −5 回到未校准。
  expect(has(app, "未校准")).toBe(true);
  await app.press("label:+5");
  await app.wait(300);
  expect(has(app, "推迟 5 分钟")).toBe(true);
  // 设置落盘：时间校准要跟着文档一起持久化，否则重启就丢。
  const savedDoc = JSON.parse(app.storage()["rein.timetable.v1"] ?? "{}");
  expect(savedDoc.settings?.timeOffsetMin).toBe(5);

  await app.press("label:−5");
  await app.wait(200);
  expect(has(app, "未校准")).toBe(true);

  // 这一页是整页表单：不该落进「还没有列表投影」的占位屏，也不该出现恢复入口（没有隐藏条目）。
  expect(has(app, "还没有列表投影")).toBe(false);
  expect(has(app, "已从日程移除")).toBe(false);
});

test("窄屏课表：周次与视图切换在底部悬浮行（同日程浏览条），翻周与切视图都生效", async () => {
  const app = await open("../App.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(400);

  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // 底部悬浮行：周次胶囊（‹ 第 1/18 周 ›）+ 三视图分段，与日程浏览条同款。
  // 页面上不再有自己的控制条——周次现在只出现在这一行里。
  expect(has(app, "第 1/18 周")).toBe(true);
  expect(app.shows("label:上一周")).toBe(true);
  expect(app.shows("label:下一周")).toBe(true);
  expect(app.shows("label:周课表")).toBe(true);

  await app.press("label:下一周");
  await app.wait(300);
  expect(has(app, "第 2/18 周")).toBe(true);
  // 点周次胶囊中间那颗数字 = 回本周（对应日程条的「今天」）。
  await app.press("label:第 2 周，点按回到本周");
  await app.wait(300);
  expect(has(app, "第 1/18 周")).toBe(true);

  // 切到考试与全部课程：清单视图出现，周次胶囊整颗收起（清单没有「上一周」可翻）。
  await app.press("label:考试");
  await app.wait(300);
  expect(has(app, "暂无考试安排")).toBe(true);
  expect(app.shows("label:下一周")).toBe(false);
  expect(has(app, "第 1/18 周")).toBe(false);

  await app.press("label:全部课程");
  await app.wait(300);
  expect(has(app, "当前学期还没有保存的课程")).toBe(true);

  await app.press("label:周课表");
  await app.wait(300);
  expect(app.shows("label:下一周")).toBe(true);
});

test("窄屏课表：顶栏动作键收成紧凑圆键，底部悬浮行不与底栏相撞也不溢出", async () => {
  const WIDTH = 390;
  const app = await open("../App.tsx", {
    platform: "ios",
    width: WIDTH,
    height: 844,
    network: {},
  });
  await app.wait(400);
  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // iOS 27 顶栏：左侧/右侧中性键合入 44pt 水平玻璃胶囊（内槽 36×36），主操作「添加」为 44×44 Prominent 蓝玻璃圆键。
  for (const label of ["课表设置", "教务登录", "添加课程或考试"]) {
    const box = app.layout(`label:${label}`);
    expect(box === null).toBe(false);
    expect(box!.width <= 44.5).toBe(true);
    expect(box!.height <= 44.5).toBe(true);
  }

  // 底部悬浮行：周次胶囊与视图分段并排，互不重叠，且整行落在窗口内、在底栏之上。
  const stepper = app.layout("label:周次");
  const segments = app.layout("label:课表视图");
  const tabbar = app.layout("id:tabbar");
  expect(stepper === null).toBe(false);
  expect(segments === null).toBe(false);
  expect(tabbar === null).toBe(false);
  expect(stepper!.x + stepper!.width <= segments!.x + 1).toBe(true);
  expect(segments!.x + segments!.width <= WIDTH - 8).toBe(true);
  expect(stepper!.x >= 8).toBe(true);
  expect(segments!.y + segments!.height <= tabbar!.y).toBe(true);
  // 三个视图分段都不用挤成两行：宽度够放下「周课表」。
  const weekTab = app.layout("label:周课表");
  expect(weekTab!.width >= 40).toBe(true);
});
