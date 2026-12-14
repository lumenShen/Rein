// 一次性补丁脚本：把 UI 用例改成「自己种数据」，不再依赖演示条目。
// 用完即删（不留在仓库里）。
import { readFileSync, writeFileSync } from "node:fs";

function patch(path, edits) {
  let text = readFileSync(path, "utf8");
  for (const edit of edits) {
    const at = text.indexOf(edit.marker);
    if (at < 0) throw new Error(`${path}: marker not found: ${edit.marker}`);
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const lineEnd = text.indexOf("\n", at);
    const current = text.slice(lineStart, lineEnd);
    if (current !== edit.expect) {
      throw new Error(`${path}: unexpected line: ${JSON.stringify(current)}`);
    }
    text = text.slice(0, lineStart) + edit.replacement.join("\n") + text.slice(lineEnd);
  }
  writeFileSync(path, text);
  console.log(`patched ${path}`);
}

patch("apps/nsh-shell/tests/agenda-narrow-views.test.tsx", [
  {
    marker: '  await app.press("运动");',
    expect: '  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });',
    replacement: [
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
  },
  {
    marker: '  await app.press("label:搜索");',
    expect: '  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });',
    replacement: [
      '  const app = await open("../App.tsx", {',
      '    platform: "windows",',
      "    width: 390,",
      "    height: 844,",
      "    storage: seedStorage([",
      '      { title: "英语听力", start_at_utc: todayAt(8), end_at_utc: todayAt(9) },',
      "    ]),",
      "  });",
    ],
  },
]);

patch("apps/nsh-shell/tests/fitness-stats-ui.test.tsx", [
  {
    marker: '  await app.type("label:搜索统计", "长跑");',
    expect: "  await app.press(\"label:历史统计\");",
    replacement: [
      '  await app.press("label:历史统计");',
    ],
  },
]);
