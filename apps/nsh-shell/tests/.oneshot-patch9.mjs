// 一次性补丁脚本 v9：宽屏统计用例按内容区断言（左二栏在本版是日程浏览面板）。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

const path = "apps/nsh-shell/tests/fitness-stats-ui.test.tsx";
const raw = readFileSync(path, "utf8");
const eol = raw.includes("\r\n") ? "\r\n" : "\n";
let text = raw.replace(/\r\n/g, "\n");

const find = [
  "  // 左二栏是全部训练（按时间倒序），不是另一份「本周」摘要。",
  "  const texts = app.texts();",
  '  expect(texts).toContain("按时间倒序");',
  '  expect(texts).toContain("运动：下肢训练");',
].join("\n");
const replace = [
  "  // 内容区的训练记录列表：真实数据只有一条，标题就是日程条目的标题。",
  "  const texts = app.texts();",
  '  expect(texts).toContain("训练记录");',
  '  expect(texts).toContain("运动：下肢训练");',
].join("\n");

if (!text.includes(find)) throw new Error("pattern not found");
text = text.replace(find, replace);
writeFileSync(path, text.replace(/\n/g, eol));
console.log("patched");
