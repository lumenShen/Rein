// 训练课程的端到端验收：用编辑页（复用训练里那一套）新建一门课 → 存为课程 →
// 出现在运动主页，以及「全部课程」浮层与「编辑课程」回路。
//
// 走真实 App。演示数据里没有带组级明细的训练记录（`workoutExercises` 只在有宿主时
// 才有），所以「从记录存课程」的入口只能在真机上复核；那条链路的纯逻辑
// （`courseOfRecord` / `sessionOfCourse`）在 `courses.test.mjs` 里覆盖。

import { open, expect, test } from "nsh/test";

function has(app: { texts(): string[] }, needle: string): boolean {
  return app.texts().some((text) => text.includes(needle));
}

/** 打开运动（运动）主页：壳上的标签在「运动 / 运动」之间改过一次，两种都认。 */
async function openFitnessHome(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  try {
    await app.press("运动");
  } catch {
    await app.press("运动");
  }
  await app.waitFor("text:训练课程");
}

/** 首页「训练课程」里的行数：每行都有「N 个动作」这一枚小胶囊。 */
function courseRows(app: { texts(): string[] }): number {
  // 每行课程都有「N 个动作」这一枚小胶囊；用后缀判断，不跟空格和正则较劲。
  return app.texts().filter(
    (text) => text.endsWith("个动作") && text.trim().length <= 8,
  ).length;
}

/** 新建一门只有一个动作的课，停在主页。 */
async function createCourse(app: Awaited<ReturnType<typeof open>>): Promise<void> {
  await app.press("label:新建课程");
  await app.waitFor("text:新建课程");
  await app.press("id:course-editor-add");
  await app.waitFor("id:library-list");
  await app.press("label:添加 深度俯卧撑");
  await app.press("id:library-primary");
  await app.wait(200);
  await app.press("id:course-editor-save");
  await app.wait(300);
  await app.waitFor("text:训练课程");
}

test("新建课程：编辑页加动作 → 存为课程 → 首页多出一门", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await openFitnessHome(app);

  // 演示数据没有带明细的记录 → 一开始一门课都没有，空态给的是「新建 / 存为课程」。
  expect(courseRows(app)).toBe(0);
  expect(has(app, "还没有课程")).toBe(true);

  await app.press("label:新建课程");
  await app.waitFor("text:新建课程");
  // 空课程存不了：保存键在，但是灰的（有名字 + 至少一个动作才亮）。
  expect(app.shows("id:course-editor-save")).toBe(true);

  await app.press("id:course-editor-add");
  await app.waitFor("id:library-close");
  expect((app.layout("id:library-close")?.y ?? 0) >= 52).toBe(true);
  await app.press("id:library-close");
  await app.waitFor("id:course-editor-add");

  // 加一个动作：动作库整屏（训练里那一屏，同一个组件）。
  await app.press("id:course-editor-add");
  await app.waitFor("id:library-list");
  await app.press("label:添加 深度俯卧撑");
  await app.press("id:library-primary");
  await app.wait(200);
  await app.press("id:course-editor-save");
  await app.wait(300);

  await app.waitFor("text:训练课程");
  expect(has(app, "新课程")).toBe(true);
  expect(courseRows(app)).toBe(1);
  // 空态文案被真实课程顶掉了。
  expect(has(app, "还没有课程")).toBe(false);
});

test("全部课程：入口能开、能关，新建也在里面", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await openFitnessHome(app);

  await app.press("label:全部课程");
  // 列表页的标题是「训练课程」，副标题解释首页为什么只放三门。
  await app.waitFor("text:首页只放最近练的 3 门，全部在这里");
  // 顶部那句解释了首页为什么只有三门。
  expect(has(app, "首页只放最近练的 3 门")).toBe(true);
  expect(app.shows("id:course-list-create")).toBe(true);
  expect(app.shows("id:course-list-close")).toBe(true);

  await app.press("id:course-list-close");
  await app.wait(200);
  expect(has(app, "首页只放最近练的 3 门")).toBe(false);
  expect(has(app, "训练课程")).toBe(true);
});

test("编辑课程：自己存的课能再打开编辑页，动作跟着回来", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await openFitnessHome(app);
  await createCourse(app);

  // 自己存的课程才有「编辑」入口（从记录派生的那条只读）。
  await app.press("label:编辑课程 新课程");
  await app.waitFor("text:编辑课程");
  // 动作卡片跟着回来了：课程 → 编辑页的转换没丢东西。
  expect(has(app, "深度俯卧撑")).toBe(true);
  expect(has(app, "个动作")).toBe(true);

  await app.press("id:course-editor-cancel");
  await app.wait(200);
  expect(has(app, "训练课程")).toBe(true);
});

test("全部记录：二级页真的打得开（不再落到演示占位页）", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1000,
    height: 820,
    network: {},
  });
  await openFitnessHome(app);

  await app.press("label:全部记录");
  await app.wait(400);
  // 「存为课程」这颗按钮长在记录详情卡上，记录页必须是真页面——之前 pageProps 里有
  // fitness-all，但 children() 漏了这一页，点进去只会看到「演示标签」占位。
  expect(has(app, "演示标签")).toBe(false);
  expect(has(app, "全部记录") || has(app, "历史统计")).toBe(true);
});
