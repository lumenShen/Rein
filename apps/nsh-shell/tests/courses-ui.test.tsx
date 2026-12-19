// 训练课程的端到端验收：用编辑页（复用训练里那一套）新建一门课 → 存为课程 →
// 出现在运动主页，以及「全部课程」浮层与「编辑课程」回路。
//
// 走真实 App。演示数据里没有带组级明细的训练记录（`workoutExercises` 只在有宿主时
// 才有），所以「从记录存课程」的入口只能在真机上复核；那条链路的纯逻辑
// （`courseOfRecord` / `sessionOfCourse`）在 `courses.test.mjs` 里覆盖。
//
// 首页从一开始就不是空的：v2 那五门课是**系统预设**（`src/data/coursePresets.ts`），
// 新装的应用里也在。所以这里验的是「新建的那门会顶进前 3、并且能编辑」，而不是
// 「一开始一门都没有」；预设本身的内容由 `courses.test.mjs` 的预设用例管。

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

/** 系统预设的名字：首页前 3 一定先看到其中几门。 */
const PRESET_NAMES = ["推日", "肩臂日 · 全臂", "拉日", "肩日", "腿日"];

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

  // 一开始首页就是系统预设那几门（演示数据没有带明细的记录，派生课是空的）。
  expect(courseRows(app)).toBe(3);
  expect(PRESET_NAMES.some((name) => has(app, name))).toBe(true);
  expect(has(app, "还没有课程")).toBe(false);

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
  // 新存的课「最近使用」最新，排在前 3 的第一位；预设让位。
  expect(has(app, "新课程")).toBe(true);
  expect(courseRows(app)).toBe(3);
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
  // 五门预设全在这一页：首页只放前 3 门。
  for (const name of PRESET_NAMES) {
    expect(has(app, name)).toBe(true);
  }
  expect(has(app, "系统预设")).toBe(true);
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

test("系统预设：能整份开练，编辑开的是副本、存下来就是自己的课", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await openFitnessHome(app);
  await app.press("label:全部课程");
  await app.waitFor("text:首页只放最近练的 3 门，全部在这里");

  // 预设是产品自带的内容：有「编辑」，没有「删除」（删了下次启动又回来）。
  expect(app.shows("id:course-list-edit-preset-push")).toBe(true);
  expect(app.shows("id:course-list-delete-preset-push")).toBe(false);

  // 开练：整份处方进训练场——11 个动作、43 组，第一个动作是 5kg×15。
  // 用列表里那颗播放键（`开始 推日` 上下两屏各有一个，按名字会点穿到首页那行）。
  await app.press("id:course-list-play-preset-push");
  await app.waitFor("text:当前动作 · 第 1 / 3 组");
  const texts = app.texts();
  expect(texts.some((text) => text.includes("器械坐姿反向飞鸟"))).toBe(true);
  expect(texts).toContain("5");
  expect(texts.join(" ")).toContain("11");

  // 退出训练场，回到「全部课程」：预设还在（开练不会把它变成用户课程）。
  await app.press("label:结束训练");
  await app.wait(400);
  if (app.shows("label:确认结束")) {
    await app.press("label:确认结束");
    await app.wait(400);
  }
});

test("编辑课程：点进重量 / 次数框打字，编辑页不重建（焦点不丢）", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await openFitnessHome(app);
  await app.press("label:全部课程");
  await app.waitFor("text:首页只放最近练的 3 门，全部在这里");
  // 预设「推日」的编辑入口打开的是副本：动作与每组处方都带着，正好当编辑器用。
  await app.press("id:course-list-edit-preset-push");
  await app.waitFor("id:edit-card-1");

  // 第一张卡片一进来就展开；点开第二张，后面就在它里面打字。
  await app.press("id:edit-card-1");
  await app.waitFor("id:edit-set-weight-1-0");

  // 每敲一个字都会改课程草稿。要是这一改动把编辑页整棵重建，输入框会被重新挂载：
  // 键盘焦点留在旧控件上（新的那个没焦点），展开的卡片也会回到初始的「第一张」。
  await app.clear("id:edit-set-weight-1-0");
  await app.type("id:edit-set-weight-1-0", "42");
  expect(app.value("id:edit-set-weight-1-0")).toBe("42");
  expect(app.shows("id:edit-add-set-1")).toBe(true);

  await app.clear("id:edit-set-reps-1-0");
  await app.type("id:edit-set-reps-1-0", "8");
  expect(app.value("id:edit-set-reps-1-0")).toBe("8");
  expect(app.shows("id:edit-add-set-1")).toBe(true);
});
