// 一次性补丁：补回被整行替换吞掉的 `, async () => {`。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

for (const [path, line] of [
  [
    "apps/nsh-shell/tests/timer-plan-sheet.test.tsx",
    'test("本机模式读不到日程时给 4 颗兜底，不编截止时刻"',
  ],
  [
    "apps/nsh-shell/tests/timer-plan.test.tsx",
    'test("本机模式没有日程时，番茄钟页给 4 颗兜底而不编截止时刻"',
  ],
]) {
  const raw = readFileSync(path, "utf8");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const text = raw.replace(/\r\n/g, "\n");
  const next = text.replace(line, `${line}, async () => {`);
  if (next === text) throw new Error(`${path}: not patched`);
  writeFileSync(path, next.replace(/\n/g, eol));
  console.log(`patched ${path}`);
}
