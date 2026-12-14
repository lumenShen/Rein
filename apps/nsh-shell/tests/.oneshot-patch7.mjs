// 一次性补丁脚本 v7：番茄钟用例改成「本机模式也读得到计划」。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

function patchFile(path, edits) {
  const raw = readFileSync(path, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  let lines = raw.replace(/\r\n/g, "\n").split("\n");
  for (const edit of edits) {
    const index = lines.findIndex((line) => line.includes(edit.find));
    if (index < 0) throw new Error(`${path}: line not found: ${edit.find}`);
    lines.splice(index, 1, ...edit.replace);
  }
  writeFileSync(path, lines.join(eol));
  console.log(`patched ${path}`);
}

patchFile("apps/nsh-shell/tests/timer-desktop.test.tsx", [
  {
    find: 'expect(texts).toContain("专注 · 第 1 轮");',
    replace: [
      '  // 本机模式下计划是读得到的（本机日程 + 4 颗兜底），所以环内说明给的是颗数，',
      '  // 而不是「计划没读到」时的中性文案。',
      '  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);',
    ],
  },
  {
    find: 'expect(texts.filter((text) => text === "时间不足").length).toBe(1);',
    replace: [
      '  // 兜底排法不为空：底栏不出现「时间不足」（那是读到了、只是排不下时说的话）。',
      '  expect(texts.includes("时间不足")).toBe(false);',
    ],
  },
]);

patchFile("apps/nsh-shell/tests/timer-mobile.test.tsx", [
  {
    find: '// 计划没读到（网络不可达）时退回中性的「模式 · 第 N 轮」，不编一个「共 4 颗」。',
    replace: [
      "  // 本机模式没有日程时，计划是 4 颗兜底——这是读到了计划，不是「读不到」。",
      "  // 环内说明因此报颗数，并说清它来自智能排程，而不是只报模式名。",
    ],
  },
  {
    find: 'expect(texts).toContain("专注 · 第 1 轮");',
    replace: [
      '  expect(texts.some((text) => text.includes("智能安排"))).toBe(true);',
      '  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);',
    ],
  },
  {
    find: 'expect(texts.some((text) => text.includes("智能安排"))).toBe(false);',
    replace: ['  expect(texts.some((text) => text.includes("时间不足"))).toBe(false);'],
  },
]);

patchFile("apps/nsh-shell/tests/timer-plan-sheet.test.tsx", [
  {
    find: 'test("宿主不可达时明说读不到，底栏写「时间不足」"',
    replace: ['test("本机模式读不到日程时给 4 颗兜底，不编截止时刻"'],
  },
  {
    find: 'expect(texts.some((text) => text.includes("读不到计划：宿主未连接"))).toBe(true);',
    replace: [
      '  // 本机模式永远有一个权威日程源（本机库），所以不存在「读不到计划」：',
      '  // 没有可排的安排时给 4 颗兜底，而不是把用户晾在「时间不足」上。',
      '  expect(texts.some((text) => text.includes("读不到计划"))).toBe(false);',
    ],
  },
  {
    find: 'expect(texts).toContain("时间不足");',
    replace: ['  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);'],
  },
  {
    find: 'expect(texts).toContain("至少留 10 分钟");',
    replace: ['  // 兜底排法没有截止时刻：不显示「预计 … 结束」，也不编一条「至少留 10 分钟」。'],
  },
  {
    find: 'expect(texts.some((text) => text.includes("预计结束"))).toBe(true);',
    replace: ['  expect(texts.some((text) => text.includes("预计") && text.includes("结束"))).toBe(false);'],
  },
  {
    find: 'expect(texts.some((text) => text.includes("共 ") && text.includes("颗"))).toBe(false);',
    replace: [
      '  // 只出现一处「共 4 颗」（左栏底栏），不能既在底栏又在主内容各算一遍。',
      '  expect(texts.filter((text) => text.includes("共 4 颗")).length).toBe(1);',
    ],
  },
]);

patchFile("apps/nsh-shell/tests/timer-plan.test.tsx", [
  {
    find: 'test("没有读到计划时，番茄钟页不画计划条也不编数字"',
    replace: ['test("本机模式没有日程时，番茄钟页给 4 颗兜底而不编截止时刻"'],
  },
  {
    find: '// 计划根本没读到（`plan` 为 null，不是「读到了但排不出来」）：整块不渲染，',
    replace: [
      "  // 本机模式永远读得到计划（本机库就是权威）：没有可排的安排时给 4 颗兜底。",
      "  // 兜底不等于「编数字」——它明说着 4 颗、没有截止时刻。",
    ],
  },
  {
    find: 'expect(texts.some((text) => text.includes("时间不足"))).toBe(false);',
    replace: [
      '  expect(texts.some((text) => text.includes("智能安排"))).toBe(true);',
      '  expect(texts.some((text) => text.includes("4 颗"))).toBe(true);',
    ],
  },
]);
