// 一次性补丁脚本 v8：进入番茄钟就排一次草案计划；顺带把 flaky 的断言改成 waitFor。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

function patchText(path, find, replace) {
  const raw = readFileSync(path, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const text = raw.replace(/\r\n/g, "\n");
  const needle = find.join("\n");
  const at = text.indexOf(needle);
  if (at < 0) throw new Error(`${path}: not found: ${needle.slice(0, 60)}`);
  const next = text.slice(0, at) + replace.join("\n") + text.slice(at + needle.length);
  writeFileSync(path, next.replace(/\n/g, eol));
  console.log(`patched ${path}`);
}

patchText(
  "apps/nsh-shell/App.tsx",
  [
    "    try {",
    "      focusPlan.set(await loadFocusPlan(api));",
    "    } catch (error) {",
    "      console.log(`专注计划读取失败（这一次不显示计划预览）：${String(error)}`);",
    "    }",
  ],
  [
    "    try {",
    "      focusPlan.set(await loadFocusPlan(api));",
    "    } catch (error) {",
    "      console.log(`专注计划读取失败（这一次不显示计划预览）：${String(error)}`);",
    "    }",
    "    // 抽屉里的「草案」也要排一次。",
    "    //",
    "    // 桌面端那块安排面板是**常驻**的：不排的话，用户一进番茄钟看到的就是",
    "    // 「读不到计划：宿主未连接」——他会以为功能坏了，而不是「还没算」。",
    "    void refreshPlanDraft();",
  ],
);

patchText(
  "apps/nsh-shell/tests/timer-desktop.test.tsx",
  [
    '  // 兜底排法不为空：底栏不出现「时间不足」（那是读到了、只是排不下时说的话）。',
    '  expect(texts.includes("时间不足")).toBe(false);',
  ],
  [
    '  // 左二栏的安排面板会自己排一份草案（不再停在「读不到计划」）：',
    '  // 有 4 颗兜底，底栏写颗数，不写「时间不足」（那是读到了、只是排不下时说的话）。',
    '  expect(texts.filter((text) => text === "时间不足").length).toBe(0);',
  ],
);

patchText(
  "apps/nsh-shell/tests/agenda-narrow-views.test.tsx",
  ['  await app.press("四象限");', "  await app.wait(200);", '  expect(app.texts()).toContain("重要且紧急");'],
  ['  await app.press("四象限");', '  await app.waitFor("text:重要且紧急");', '  expect(app.texts()).toContain("重要且紧急");'],
);

patchText(
  "apps/nsh-shell/tests/agenda-narrow-views.test.tsx",
  ['  await app.press("月");', "  await app.wait(200);", "  expect(app.texts()).toContain(monthLabel(new Date()));"],
  ['  await app.press("月");', "  await app.waitFor(`text:${monthLabel(new Date())}`);", "  expect(app.texts()).toContain(monthLabel(new Date()));"],
);
