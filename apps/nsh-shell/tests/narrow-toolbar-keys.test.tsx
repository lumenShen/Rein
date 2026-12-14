// 窄屏顶栏键的全局尺寸：所有页面的动作键都是 38×38 圆键（METRICS.narrowKey）。
//
// 这条约束以前只在课表页成立（同步 + 新建两颗 48pt 键把标题挤没，才单独开了小灶）。
// 现在它是顶栏的全局规则：日程、运动、AI、课表以及二级页返回胶囊都取 38（返回胶囊
// 只有高度是 38，宽度随文案），图标 17。桌面端不受影响，仍由 tbBtnH/tbIcon 决定。
//
// 用 layout() 量真实几何而不是读常量：尺寸写错在常量里不会暴露，只有布局会。
// 按钮按 testID（tb-<id>）定位，避免「课表」这类同时是底栏页名的文案撞名。

import { open, expect, test } from "nsh/test";

const KEY = 38;
const TOLERANCE = 0.5;

function expectRoundKey(app: { layout(query: string): { width: number; height: number } | null }, id: string): void {
  const box = app.layout(`id:tb-${id}`);
  expect(box === null).toBe(false);
  expect(box!.height <= KEY + TOLERANCE).toBe(true);
  expect(box!.width <= KEY + TOLERANCE).toBe(true);
  // 不能缩成一颗点：图标 17 + 左右各 10 内边距 → 撑到 minWidth 38。
  expect(box!.width >= KEY - TOLERANCE).toBe(true);
}

for (const width of [320, 390]) {
  test(`窄屏 ${width}：日程 / 运动 / AI / 课表的顶栏动作键都是 ${KEY}×${KEY}`, async () => {
    const app = await open("../App.tsx", { platform: "ios", width, height: 844, network: {} });
    await app.wait(400);

    // 日程（默认页）：左侧搜索、右侧新建。
    await app.waitFor("新建日程");
    expectRoundKey(app, "toggleMobileSearch");
    expectRoundKey(app, "newAgenda");

    // 运动：历史统计 + 快速开始。
    await app.press("运动");
    await app.waitFor("打开训练统计");
    expectRoundKey(app, "fitness:stats");
    expectRoundKey(app, "fitness:start");

    // AI：历史记录搜索。
    await app.press("AI");
    await app.waitFor("历史记录搜索");
    expectRoundKey(app, "aiHistory");

    // 课表（窄屏在「更多」里）：齿轮 +（未登录时）登录 + 新建。
    await app.press("更多");
    await app.waitFor("课表");
    await app.press("课表");
    await app.waitFor("导入学期课表与考试安排");
    expectRoundKey(app, "timetable:settings");
    expectRoundKey(app, "timetable:login");
    expectRoundKey(app, "timetable:add");
  });

  test(`窄屏 ${width}：二级页的返回胶囊也是 38 高（整行只有一种高度）`, async () => {
    const app = await open("../App.tsx", { platform: "ios", width, height: 844, network: {} });
    await app.wait(400);

    await app.press("更多");
    await app.waitFor("课表");
    await app.press("课表");
    await app.waitFor("导入学期课表与考试安排");
    await app.press("label:课表设置");
    await app.wait(400);

    // 返回胶囊：高 38，宽度随文案（「课表」两个字）但不超过 38 + 两个字的余量（BACK_LABEL_SPACE = 32）。
    const back = app.layout("id:tb-backToList");
    expect(back === null).toBe(false);
    expect(back!.height <= KEY + TOLERANCE).toBe(true);
    expect(back!.width <= KEY + 32 + TOLERANCE).toBe(true);
    expect(back!.width >= KEY - TOLERANCE).toBe(true);
  });
}
