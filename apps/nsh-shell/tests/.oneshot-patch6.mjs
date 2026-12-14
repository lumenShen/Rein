// 一次性补丁脚本 v6：运动统计用例改为自己种数据。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

const path = "apps/nsh-shell/tests/fitness-stats-ui.test.tsx";
const lines = readFileSync(path, "utf8").replace(/\r\n/g, "\n").split("\n");

// 两处 `network: {},` 各自的测试需要不同的种子；按测试标题向前找上下文。
function patchOpen(testTitleFragment, seedLines) {
  const openIndex = lines.findIndex(
    (line, index) =>
      line.includes('await open("../App.tsx"') &&
      lines.slice(Math.max(0, index - 14), index).join("\n").includes(testTitleFragment),
  );
  if (openIndex < 0) throw new Error(`open not found for ${testTitleFragment}`);
  // open( 的多行调用直到 `  });` 结束。
  let end = openIndex;
  while (!lines[end].startsWith("  });")) end += 1;
  const indent = "    ";
  const injected = [`${indent}storage: seedStorage([`, ...seedLines.map((line) => `${indent}  ${line}`), `${indent}]),`];
  lines.splice(end, 0, ...injected);
  console.log(`patched ${testTitleFragment} at ${openIndex}`);
}

patchOpen("搜索键进历史清单", ['workoutItem({ title: "长跑 · 6.20 km", startAt: todayAt(7), endAt: todayAt(8) }),']);
patchOpen("左栏历史列表", ['workoutItem({ title: "运动：下肢训练", startAt: todayAt(9), endAt: todayAt(10) }),']);

if (!lines.some((line) => line.includes('from "./local-seed"'))) {
  const importIndex = lines.findIndex((line) => line.startsWith("import { open, expect, test }"));
  if (importIndex < 0) throw new Error("import line not found");
  lines.splice(importIndex + 1, 0, "", 'import { seedStorage, todayAt, workoutItem } from "./local-seed";');
}

writeFileSync(path, lines.join("\n"));
console.log("done");
