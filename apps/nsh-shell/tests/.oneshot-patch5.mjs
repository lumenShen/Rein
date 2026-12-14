// 一次性补丁脚本 v5：先归一化换行，再按行替换。用完即删。
import { readFileSync, writeFileSync } from "node:fs";

const path = "apps/nsh-shell/tests/agenda-narrow-views.test.tsx";
const raw = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const lines = raw.split("\n");
const openLine = '  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });';

const seeds = {
  "切走再回日程": [
    "  // 壳不再用演示数据兜底：没有条目时四象限显示的是空态，",
    "  // 所以「有数据时视角长什么样」必须自己种一条日程。",
    '  const app = await open("../App.tsx", {',
    '    platform: "windows",',
    "    width: 390,",
    "    height: 844,",
    "    storage: seedStorage([",
    '      { title: "写方案", start_at_utc: todayAt(9), end_at_utc: todayAt(10), priority: "urgent" },',
    "    ]),",
    "  });",
  ],
  "搜索键进清单屏": [
    '  const app = await open("../App.tsx", {',
    '    platform: "windows",',
    "    width: 390,",
    "    height: 844,",
    "    storage: seedStorage([",
    '      { title: "英语听力", start_at_utc: todayAt(8), end_at_utc: todayAt(9) },',
    "    ]),",
    "  });",
  ],
};

let patched = 0;
for (let index = lines.length - 1; index >= 0; index -= 1) {
  if (lines[index] !== openLine) continue;
  const context = lines.slice(Math.max(0, index - 4), index).join("\n");
  const key = Object.keys(seeds).find((name) => context.includes(name));
  if (key === undefined) continue;
  lines.splice(index, 1, ...seeds[key]);
  patched += 1;
}

if (!lines.some((line) => line.includes('from "./local-seed"'))) {
  const importIndex = lines.findIndex((line) => line.startsWith("import { open, expect, test }"));
  if (importIndex < 0) throw new Error("import line not found");
  lines.splice(importIndex + 1, 0, "", 'import { seedStorage, todayAt } from "./local-seed";');
}

writeFileSync(path, lines.join("\n"));
console.log(JSON.stringify({ patched }));
