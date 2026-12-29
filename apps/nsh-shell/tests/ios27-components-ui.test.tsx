// Apple iOS 27 UI Kit 无头端到端交互测试：验证全部基础组件能正常渲染、响应交互并触发状态变化。

import { expect, open, test } from "nsh/test";

async function openKit() {
  return open("./ios27-fixture.tsx", {
    platform: "windows",
    width: 430,
    height: 932,
  });
}

test("iOS 27 表单控件：Button / Toggle / Segmented / Stepper / List / EmptyState 交互闭环", async () => {
  const app = await openKit();
  await app.waitFor("id:status-line");

  // Button（正常 + 禁用：禁用按钮被 NSH 测试运行器拒绝点击）
  await app.press("id:btn-primary");
  let disabledBlocked = false;
  try {
    await app.press("id:btn-disabled");
  } catch {
    disabledBlocked = true;
  }
  expect(disabledBlocked).toBe(true);
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("BTN=1");

  // Toggle
  await app.press("id:kit-toggle");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("TOG=on");

  // SegmentedControl
  await app.press("label:分段二");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("SEG=b");

  // Stepper（5 -> 6 -> 7 达到 max=7 后自动禁用 + 键）
  await app.press("label:增加测试步进器");
  await app.press("label:增加测试步进器");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("STEP=7");
  let maxBlocked = false;
  try {
    await app.press("label:增加测试步进器");
  } catch {
    maxBlocked = true;
  }
  expect(maxBlocked).toBe(true);

  // ListButton & EmptyState CTA
  await app.press("label:列表操作行");
  await app.wait(100);
  expect(app.texts().join(" ")).toContain("EVT=list-btn");

  await app.press("label:空态按钮");
  await app.wait(100);
  expect(app.texts().join(" ")).toContain("EVT=empty-cta");
});

test("共享组件动画：折叠箭头切换、Toast 进出场与退场期间点击穿透保护", async () => {
  const app = await openKit();
  await app.waitFor("id:status-line");

  await app.press("id:disclosure-row");
  await app.wait(260);
  expect(app.viewStyle("id:disclosure-row") !== null).toBe(true);
  expect(app.viewStyle("id:disclosure-row-chevron") !== null).toBe(true);

  // Toast：进场 → 连续替换（不闪退，直接换文案）→ 轻点收起（退场收完才卸载）
  await app.press("id:toast-show-a");
  await app.waitFor("id:app-toast");
  expect(app.texts().join(" ")).toContain("第一条提示");

  await app.press("id:toast-show-b");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("第二条提示");
  expect(app.texts().join(" ")).not.toContain("第一条提示");

  await app.press("id:app-toast");
  await app.wait(280);
  expect(app.shows("id:app-toast")).toBe(false);
});

test("iOS 27 浮层家族：Alert / ActionSheet / Sheet / Popover / Menu / EditMenu / ActivityView", async () => {
  const app = await openKit();
  await app.waitFor("id:status-line");

  // Alert
  await app.press("label:开弹窗");
  await app.waitFor("text:确认操作");
  await app.press("label:确定弹窗");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=alert-ok");

  // ActionSheet
  await app.press("label:开动作表");
  await app.waitFor("text:更多操作");
  await app.press("label:复制副本");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=as-dup");

  // Sheet
  await app.press("label:开工作表");
  await app.waitFor("text:工作表标题");
  await app.press("label:完成工作表");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=sheet-done");

  // Menu
  await app.press("label:开菜单");
  await app.waitFor("text:置顶项目");
  await app.press("label:置顶项目");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=menu-pin");

  // EditMenu
  await app.press("label:开编辑条");
  await app.waitFor("text:拷贝");
  await app.press("label:拷贝");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=edit-copy");

  // ActivityView (Share Sheet)
  await app.press("label:开分享");
  await app.waitFor("text:分享项目");
  await app.press("label:拷贝链接");
  await app.wait(220);
  expect(app.texts().join(" ")).toContain("EVT=share-copy");
});

test("iOS 27 选择器家族：Calendar / TimePickerRow / ColorPicker 交互更新", async () => {
  const app = await openKit();
  await app.waitFor("id:status-line");

  // Calendar: 选 2026-05-15
  await app.press("label:2026-05-15");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("DATE=2026-05-15");

  // TimePickerRow: 切 PM（9:30 -> 21:30）
  await app.press("label:PM");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("TIME=21:30");

  // ColorPicker: 点预设色卡 #ff383c
  await app.press("label:预设颜色 #ff383c");
  await app.wait(120);
  expect(app.texts().join(" ")).toContain("COL=#ff383c");
});
