// Apple HIG / Liquid Glass 落地守门（`docs/design/apple-hig-liquid-glass-review.md`）。
//
// 这些准则落在**运行时交互与布局**上，`node --test` 没有 NSH 运行时可跑，因此像
// `palette-contrast.test.mjs` 一样直接读源码守住关键结构：
//
// 1. **减弱动态效果**：六处自动动画（任务浮窗、抽屉、跑步抽屉、周期翻页、运动页
//    缩放与分页滚动、浏览列表跳转）必须读 `reduceMotion()`，否则系统开关形同虚设。
// 2. **顶部滚动边缘效果**：窄屏悬浮顶栏下沿必须有渐隐层，颜色取自画布顶色
//    `appBgStart`（且它必须等于 `appBg` 的顶端色标，换底色时一起改）。
// 3. **装饰图标不单独播报**：`Icon` 与状态栏图标的 Canvas 对无障碍树隐藏。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const SRC = resolve(import.meta.dirname, "../src");
const SOURCE_EXT = [".ts", ".tsx"];

function tryReadFile(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** 递归收集一个目录下的源码（按文件名排序，结果稳定）。 */
function listSource(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listSource(full, out);
    else if (SOURCE_EXT.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

/**
 * 一个模块可能的落地位置，按优先级排列。
 *
 * 拆分重构会把 `pages/SettingsPage.tsx` 变成 `pages/SettingsPage/index.tsx`，
 * 或者把 `components/ModelPickerSheet.tsx` 变成 `components/model-picker-sheet/*`。
 * 断言只关心「这个模块的源码里有没有某条规则」，不该因为搬了位置就失败，
 * 所以这里把三种形态都当成同一个模块来读：
 *   1. 精确文件；
 *   2. **同名目录**（文件名去掉扩展名，例：`pages/SettingsPage/`）；
 *   3. kebab 目录（例：`pages/settings-page/`）。
 */
function moduleCandidates(path) {
  const base = resolve(SRC, path);
  const dirPart = path.slice(0, path.length - path.replace(/^.*\//u, "").length);
  const file = path.slice(dirPart.length);
  const stem = file.replace(/\.(?:tsx?|mjs|js)$/u, "");
  const kebab = stem
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replace(/_/gu, "-")
    .toLowerCase();
  return [base, resolve(SRC, dirPart, stem), resolve(SRC, dirPart, kebab)];
}

/**
 * 读一个模块的**全部**源码。
 *
 * 文件存在则返回该文件；否则把同名/近名目录下所有源码拼起来。
 * 目录形态下拼的是「模块整体」，所以原来针对单文件的断言在拆分后依然成立。
 */
function read(path) {
  for (const candidate of moduleCandidates(path)) {
    const text = tryReadFile(candidate);
    if (text !== null) return text;
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      return listSource(candidate)
        .map((file) => readFileSync(file, "utf8"))
        .join("\n");
    }
  }
  throw new Error(`read("${path}") 找不到文件或模块目录（已尝试 ${moduleCandidates(path).length} 个位置）`);
}

/**
 * 读一组「同一能力的多个可能落点」的并集，读不到的跳过。
 *
 * 合并通用组件的过程中，某条规则会从 `pages/PluginsPage.tsx` 搬到
 * `ui/controls.tsx`。断言关心的是「这个能力被正确实现」，而不是「它恰好写在哪」，
 * 所以这里取并集：重构前后都能命中，测试无需跟着改。
 */
function readUnion(...paths) {
  return paths
    .flatMap((path) => {
      try {
        return [read(path)];
      } catch {
        return [];
      }
    })
    .join("\n");
}

/* ───────── 1. 减弱动态效果 ───────── */

const MOTION_FILES = [
  ["components/TaskFloatWindow.tsx", "任务悬浮窗的入场动画"],
  ["components/Drawer.tsx", "底部抽屉的滑出 / 回弹"],
  ["components/run/RunDrawer.tsx", "跑步多档位抽屉的吸附动画"],
  ["pages/agenda/Pager.tsx", "周期翻页的横移 / 回弹"],
  ["pages/SessionPage.tsx", "运动页的放大 / 收起与分页滚动"],
  ["pages/agenda/BrowseView.tsx", "浏览列表的跳转滚动"],
  ["components/run/RunMapLibre.tsx", "地图相机跟随 / 全览 / 缩放"],
];

for (const [path, what] of MOTION_FILES) {
  test(`${path}：${what}尊重系统减弱动态效果`, () => {
    const source = read(path);
    assert.match(
      source,
      /import\s*\{[^}]*\breduceMotion\b[^}]*\}\s*from\s*"nsh"/u,
      "需要从 nsh import reduceMotion",
    );
    assert.ok(source.includes("reduceMotion()"), "只 import 不读不会生效");
  });
}

/* ───────── 2. 顶部滚动边缘效果 ───────── */

test("theme：appBgStart 与 appBg 的顶端色标一致（浅 / 深）", () => {
  const theme = read("theme.ts");
  for (const mode of ["LIGHT", "DARK"]) {
    const start = theme.indexOf(`const ${mode}: Palette`);
    assert.notEqual(start, -1, `找不到 ${mode}`);
    const end = theme.indexOf("\n};", start);
    const block = theme.slice(start, end);
    const grad = /appBg:\s*"linear-gradient\([^"]*?,(#[0-9a-fA-F]{6})/u.exec(block);
    assert.ok(grad !== null, `${mode}.appBg 解析失败`);
    const token = /\bappBgStart:\s*"(#[0-9a-fA-F]{6})"/u.exec(block);
    assert.ok(token !== null, `${mode}.appBgStart 缺失`);
    assert.equal(token[1].toLowerCase(), grad[1].toLowerCase(), `${mode} 的顶部渐隐色与画布顶端不一致`);
  }
});

test("窄屏顶栏下有顶部滚动边缘渐隐层：主内容与列表屏共用同一份实现", () => {
  // 渐隐层跟着主内容列一起搬进了页面壳（`src/shell/PageShell.tsx`）。以前主内容列与
  // 窄屏列表屏各写一份，高度与取色容易走偏；现在只有一处实现，列表屏 import 同一个组件。
  const shellSource = read("shell/PageShell.tsx");
  const edgeStart = shellSource.indexOf("export function NarrowTopEdge()");
  assert.notEqual(edgeStart, -1, "缺少 NarrowTopEdge 组件（应在 src/shell/PageShell.tsx）");
  const edge = shellSource.slice(edgeStart, edgeStart + 700);
  assert.ok(edge.includes('testID="narrow-top-edge"'), "缺少顶部渐隐层");
  assert.ok(edge.includes("appBgStart"), "渐隐颜色应取画布顶色 appBgStart");
  assert.ok(edge.includes("METRICS.narrowHeadH"), "渐隐高度应覆盖悬浮顶栏");
  assert.match(edge, /zIndex:\s*4\b/u, "应在工具栏（zIndex 5）之下");

  // 主内容列：窄屏才挂载（宽屏标题栏在文档流里，不压内容）。
  assert.ok(shellSource.includes("{props.narrow ? <NarrowTopEdge /> : null}"), "主内容列只在窄屏挂载顶部渐隐");

  // 窄屏列表屏：import 同一份实现挂载（列表也从悬浮顶栏下滚过），不许再实现一份。
  const appSource = read("app.tsx");
  assert.ok(
    appSource.includes('import { NarrowTopEdge, PageShell } from "./shell/PageShell.tsx"'),
    "窄屏列表屏应复用页面壳的渐隐层",
  );
  assert.equal((appSource.match(/<NarrowTopEdge \/>/gu) ?? []).length, 1, "窄屏列表屏应挂载顶部渐隐");
  assert.equal(appSource.includes("function NarrowTopEdge()"), false, "不要再自己实现一份渐隐层");
});

/* ───────── 3. 装饰图标不单独播报 ───────── */

test("Icon：Canvas 对无障碍树隐藏，语义交给外层控件的 accessibilityLabel", () => {
  const source = read("components/Icon.tsx");
  assert.ok(source.includes("accessibilityElementsHidden"), "图标画布需隐藏");
  assert.ok(source.includes('importantForAccessibility="no-hide-descendants"'), "图标画布需隐藏后代");
});

test("状态栏装饰图标：Canvas 对无障碍树隐藏", () => {
  const source = read("app.tsx");
  const start = source.indexOf("function StatusIcons()");
  assert.notEqual(start, -1, "找不到 StatusIcons");
  const body = source.slice(start, start + 700);
  assert.ok(body.includes("accessibilityElementsHidden"), "状态栏图标需隐藏");
  assert.ok(body.includes('importantForAccessibility="no-hide-descendants"'), "状态栏图标需隐藏后代");
});

/* ───────── 4. 键盘焦点可见（HIG 无障碍） ───────── */

test("theme：导出 focusRing（outline 焦点环，不覆盖控件自身投影）", () => {
  const theme = read("theme.ts");
  assert.ok(theme.includes("export function focusRing"), "缺少 focusRing");
  const start = theme.indexOf("export function focusRing");
  const body = theme.slice(start, start + 400);
  assert.ok(body.includes("outlineWidth"), "焦点环要走 outlineWidth");
  assert.ok(body.includes("outlineColor"), "焦点环要有 outlineColor");
  assert.ok(body.includes("outlineOffset"), "焦点环要有 outlineOffset");
  assert.ok(!body.includes("boxShadow"), "焦点环不要用 boxShadow（会盖掉玻璃投影）");
});

test("核心可交互控件都接入了 focusVisibleStyle={focusRing()}", () => {
  const files = [
    ["components/Toolbar.tsx", "工具栏按钮 / 分段 / 关闭搜索"],
    ["components/TabBar.tsx", "Tab 键 / 主页键 / 更多面板行"],
    ["components/Rail.tsx", "侧栏折叠 / 导航项 / 账号行"],
    ["components/ListPane.tsx", "列表行"],
    ["components/Panels.tsx", "历史搜索行 / 关闭键"],
    ["components/AiDock.tsx", "输入条按钮 / 模型芯片 / 菜单行"],
  ];
  for (const [path, what] of files) {
    const source = read(path);
    assert.ok(source.includes("focusVisibleStyle={focusRing()}"), `${path}（${what}）缺少键盘焦点环`);
    assert.match(source, /import\s*\{[^}]*\bfocusRing\b[^}]*\}\s*from\s*"\.\.\/theme"/u, `${path} 需要从 theme import focusRing`);
  }
});

test("GlassSurface：透传 focusVisibleStyle 给底层 View", () => {
  const source = read("components/GlassSurface.tsx");
  assert.ok(source.includes('| "focusVisibleStyle"'), "GlassSurfaceProps 的 Pick 里要包含 focusVisibleStyle");
  assert.ok(source.includes("focusVisibleStyle={props.focusVisibleStyle}"), "GlassSurface 要向 View 转发 focusVisibleStyle");
});

/* ───────── 5. 第二轮逐页审查落地（HIG 材质 / 颜色 / 可读性） ───────── */

test("Sheet：所有弹层统一收口到 IosSheet / FloatingSheet，材质走统一 GlassSurface 令牌", () => {
  const theme = read("theme.ts");
  assert.ok(theme.includes("readonly sheetScrim: string"), "Palette 需要 sheetScrim 令牌");
  assert.match(theme, /sheetScrim:\s*"rgba\(0,0,0,0\.28\)"/u, "浅色 sheetScrim 应与旧值一致（0.28）");
  // 旧的 `nsh/base Sheet` 皮肤已清理：日程 / 课表 / 模型选择 / 跑步设置都委托 FloatingSheet → IosSheet。
  const floating = read("components/FloatingSheet.tsx");
  assert.ok(floating.includes("IosSheet"), "FloatingSheet 应委托 IosSheet");
  const sheet = read("ui/ios27/Sheet.tsx");
  assert.ok(sheet.includes("materials.sheetOverlay"), "IosSheet 的默认遮罩走 iOS 27 sheetOverlay 令牌");
  for (const path of [
    "pages/agenda/ItemSheet/index.tsx",
    "pages/timetable/TimetableSheets/detail.tsx",
    "pages/timetable/TimetableSheets/editor.tsx",
    "pages/timetable/TimetableSheets/login.tsx",
    "components/ModelPickerSheet.tsx",
  ]) {
    const source = read(path);
    assert.ok(source.includes("FloatingSheet"), `${path} 应委托 FloatingSheet`);
    assert.ok(!source.includes('from "nsh/base"'), `${path} 不应再直接使用 nsh/base 旧 Sheet`);
  }
  const tools = read("components/run/RunToolsSheet.tsx");
  assert.ok(tools.includes("IosSheet"), "RunToolsSheet 应委托 IosSheet");
  const library = read("pages/session/ExerciseLibraryView.tsx");
  assert.ok(library.includes("IosSheet"), "动作库已选抽屉应委托 IosSheet");
  for (const path of [
    "pages/agenda/ItemSheet/index.tsx",
    "components/ModelPickerSheet.tsx",
    "components/run/RunToolsSheet.tsx",
    "pages/session/ExerciseLibraryView.tsx",
  ]) {
    const source = read(path);
    assert.ok(!source.includes('"rgba(0,0,0,0.28)"'), `${path} 不应再硬编码 rgba(0,0,0,0.28)`);
  }
});

test("内容层材质兜底：AgendaPage 窄屏时间轴不再裸用 glassBg", () => {
  const source = read("pages/AgendaPage.tsx");
  assert.ok(!source.includes("c().glassBg"), "窄屏时间轴应走 glass(\"panel\")，低档自动退到不透明实底");
  assert.ok(source.includes('glass("panel")'), "应使用内容层标准材质 glass(\"panel\")");
});

test("ExamView：已结束考试不再整卡 opacity，改用填充底 + 文字层级", () => {
  const source = read("pages/timetable/ExamsView.tsx");
  assert.ok(!/opacity:\s*done\s*\?/u.test(source), "整卡降透明度会把正文压到 AA 以下");
  assert.ok(source.includes("done ? c().fill2 : c().panelBg"), "已结束态改用填充底色区分");
});

test("MonthView TrendLine：装饰折线 Canvas 对无障碍树隐藏", () => {
  const source = read("pages/agenda/MonthView.tsx");
  const body = source.slice(source.indexOf("function TrendLine"), source.indexOf("function TrendLine") + 1200);
  assert.ok(body.includes("accessibilityElementsHidden"), "TrendLine Canvas 需对无障碍树隐藏");
  assert.ok(body.includes('importantForAccessibility="no-hide-descendants"'), "TrendLine Canvas 需隐藏后代");
});

test("训练媒体上的文字有实底（不裸压照片 / 动画帧）", () => {
  const lib = read("pages/session/ExerciseLibraryView.tsx");
  const at = lib.indexOf("{item().prescription}");
  assert.notEqual(at, -1, "找不到处方标签");
  const context = lib.slice(Math.max(0, at - 700), at);
  assert.ok(context.includes("backgroundColor: c().glassSolid"), "处方标签应垫不透明标准材质底");
  assert.ok(context.includes("color: c().label1"), "处方标签文字应走主标签色");
  const media = read("pages/session/ExerciseMedia.tsx");
  const hintAt = media.indexOf("加载演示动画…");
  assert.notEqual(hintAt, -1, "找不到加载提示");
  const hint = media.slice(Math.max(0, hintAt - 500), hintAt);
  assert.ok(hint.includes("backgroundColor: c().glassSolid"), "加载提示应垫标准材质底");
});

test("RunDetail 全屏浮层让出安全区，汇总地图隐藏内置小控件", () => {
  const source = read("pages/RunDetail.tsx");
  assert.ok(source.includes("workoutTopInset()"), "顶栏要让出状态栏 / 标题栏安全区");
  assert.ok(source.includes("homeBarSlot()"), "底部要让出手势条");
  assert.ok(source.includes("sideInsets()"), "左右要让出横屏安全区");
  assert.ok(source.includes("hideControls"), "只读汇总地图不显示内置小控件");
});

test("RunMapLibre：地图相机动画遵守减弱动态效果", () => {
  const source = read("components/run/RunMapLibre.tsx");
  assert.ok(source.includes("reduceMotionFlag"), "WebView 侧需要减弱动态标志");
  assert.ok(source.includes('type: "motion"'), "组件需要把系统开关下发给地图 WebView");
  for (const duration of ["550", "500", "240"]) {
    assert.ok(
      source.includes(`reduceMotionFlag ? 0 : ${duration}`),
      `相机缓动 ${duration}ms 必须在减弱动态效果下归零`,
    );
  }
});

/* ───────── 6. 第四轮：页面级键盘焦点、AI 记忆、Sheet 把手、卡片度量 ───────── */

/** 返回到 JSX 开标签闭合 `>` 之后的位置（跳过字符串与 `{}` 表达式）。 */
function findTagEnd(source, from) {
  let i = from;
  let depth = 0;
  let quote = null;
  for (; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i);
      i = nl < 0 ? source.length : nl;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (ch === ">" && depth === 0) return i + 1;
  }
  return -1;
}

function listTsx(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "demo") listTsx(full, out);
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

test("src 下所有 role=\"button\" 的 View / GlassSurface 都带 focusVisibleStyle={focusRing()}", () => {
  const missing = [];
  for (const file of listTsx(SRC)) {
    const source = readFileSync(file, "utf8");
    if (!source.includes('role="button"')) continue;
    const re = /<(View|GlassSurface)\b/gu;
    let m;
    while ((m = re.exec(source))) {
      const nameEnd = m.index + 1 + m[1].length;
      const end = findTagEnd(source, nameEnd);
      if (end < 0) continue;
      const tag = source.slice(m.index, end);
      if (!/role="button"/u.test(tag)) continue;
      if (/focusVisibleStyle=/u.test(tag)) continue;
      const line = source.slice(0, m.index).split("\n").length;
      missing.push(`${relative(SRC, file)}:${line}`);
    }
  }
  assert.deepEqual(missing, [], `这些 role=button 控件键盘聚焦时看不到焦点环:\n${missing.join("\n")}`);
});

test("记忆页：小字不用 label4 当文字色；删除记忆键有标签与统一按钮", () => {
  // 记忆列表与删除键已从早期单页 AiPage 收敛到 AI 控制中心记忆页。
  const source = read("pages/AiSettingsPage/memory.tsx");
  assert.ok(!source.includes("c().label4"), "label4 是填充色（约 1.25:1），文字必须用 label3 / label2");
  assert.ok(source.includes("删除记忆 ${entry.content}") || source.includes("删除这条记忆"), "删除记忆键缺少无障碍名称");
  assert.ok(source.includes("IosButton"), "删除键统一委托 IosButton（含触控反馈与禁用态）");
  const aiSource = read("pages/AiPage.tsx");
  assert.ok(!aiSource.includes("c().label4"), "ChatPage 小字同样不使用 label4");
});

test("ModelPickerSheet：统一走 FloatingSheet（IosSheet）并让出手势条", () => {
  const source = read("components/ModelPickerSheet.tsx");
  assert.ok(source.includes("FloatingSheet"), "模型选择器应委托 FloatingSheet");
  const sheet = read("ui/ios27/Sheet.tsx");
  assert.ok(sheet.includes("homeBarSlot()"), "IosSheet 底部内缩统一让出手势条，调用方不再重复补");
  assert.ok(source.includes("hitSlop={8}"), "重试键 / 小键需要扩大命中区");
});

test("卡片内边距走 METRICS.cardPad / cardPadNarrow，不再各页写死 14 / 12", () => {
  // 卡片配方允许两种形态：仍内联在该页，或已上移到 `ui/surfaces.ts` 的 `cardStyle`。
  // 无论哪种形态，配方本体都必须走 METRICS 两档内边距、不得写死数字 padding；
  // 采用上移形态的页面必须 import 共享配方，不允许各写各的。
  const CONSUMERS = [
    "pages/SettingsPage.tsx",
    "pages/AiSettingsPage.tsx",
    "pages/PluginsPage.tsx",
    "pages/PluginSurfacePage.tsx",
    "pages/PluginErrorView.tsx",
  ];

  for (const path of CONSUMERS) {
    const own = read(path);
    const source = readUnion(path, "ui/surfaces.ts");
    const inline = own.includes("function cardStyle(narrow: boolean): ViewStyle {");
    const start = source.indexOf("function cardStyle(narrow: boolean): ViewStyle {");
    assert.notEqual(start, -1, `${path} 与 ui/surfaces.ts 里都找不到 cardStyle`);
    const closeAt = source.indexOf("\n}\n", start);
    const block = source.slice(start, closeAt < 0 ? source.length : closeAt + 3);
    assert.ok(block.includes("METRICS.cardPadNarrow"), `${path} 窄屏卡片内边距要走 METRICS.cardPadNarrow`);
    assert.ok(block.includes("METRICS.cardPad"), `${path} 桌面卡片内边距要走 METRICS.cardPad`);
    assert.ok(!/padding:\s*\d+,/u.test(block), `${path} 的 cardStyle 不应再写死数字内边距`);
    if (!inline) {
      assert.match(
        own,
        /import\s*\{[^}]*\bcardStyle\b[^}]*\}\s*from\s*"(?:\.\.\/)+ui\/surfaces"/u,
        `${path} 已不再内联 cardStyle，就必须 import ui/surfaces 的共享实现`,
      );
    }
  }
});

/* ───────── 7. 第五轮：语义色文字专用令牌（HIG 文本对比度） ───────── */

test("文字不再直接用填充 / 图标语义色（accent / danger / warning / success）", () => {
  // 填充与图标保留 vivid 原色；<Text> 的 color / 返回的 fg 一律走 *Text 令牌
  // （浅色原色压白底 / 自身 Soft 只有 2.06–4.25:1）。
  const offenders = [];
  const tokenRe = /\b(?:color|fg):\s*[^,}\n]*(?:c|palette)\(\)\.(accent|danger|warning|success)(?!Text|Contrast|Soft)\b/u;
  for (const file of listTsx(SRC)) {
    const source = readFileSync(file, "utf8");
    const lines = source.split("\n");
    lines.forEach((line, index) => {
      if (tokenRe.test(line)) {
        offenders.push(`${relative(SRC, file)}:${index + 1}: ${line.trim().slice(0, 100)}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `这些文字色仍在使用填充语义色:\n${offenders.join("\n")}`);
});

test("来源色等非语义填充上的文字走 readableOn（亮底深墨 / 暗底白）", () => {
  const files = [
    ["pages/agenda/shared.tsx", "ItemFlag"],
    ["pages/agenda/BrowseView.tsx", "建议徽标"],
    ["pages/agenda/WeekView.tsx", "建议徽标"],
    ["pages/FitnessHome.tsx", "继续训练胶囊"],
    ["pages/timetable/WeekGrid.tsx", "考试徽标"],
  ];
  for (const [path, what] of files) {
    const source = read(path);
    assert.ok(source.includes("readableOn("), `${path}（${what}）的文字色应走 readableOn`);
    assert.match(source, /import\s*\{[^}]*\breadableOn\b[^}]*\}\s*from\s*"(?:\.\.\/)+lib\/contrast"/u, `${path} 需要 import readableOn`);
  }
});

test("theme：对外暴露 *Text / *Contrast / onAccentMuted 令牌并配对", () => {
  const theme = read("theme.ts");
  for (const key of ["accentText", "dangerText", "warningText", "successText", "dangerContrast", "warningContrast", "successContrast"]) {
    assert.ok(theme.includes(`readonly ${key}: string`), `Palette 接口缺 ${key}`);
    const defs = theme.match(new RegExp(`\\b${key}:\\s*"#[0-9a-fA-F]{6}"`, "gu")) ?? [];
    assert.equal(defs.length, 2, `${key} 应同时定义在 LIGHT / DARK`);
  }
  // 蓝色实底改用压深后的 accent + 白字：深墨压亮蓝虽然公式能过线，人眼看上去发闷发糊。
  const accentWhites = theme.match(/accentContrast:\s*"#ffffff"/gu) ?? [];
  assert.equal(accentWhites.length, 2, "accentContrast 浅 / 深两套都应为白字");
  assert.ok(!theme.includes('accentContrast: "#05080d"'), "accentContrast 不应再是深墨字");
});

/* ───────── 8. 第六轮：触控目标扩命中区、渐变 / 区间条上的文字 ───────── */

test("品牌 / 头像渐变走 theme 令牌，不再硬编码浅天蓝渐变 + 白字", () => {
  const theme = read("theme.ts");
  for (const key of ["brandGrad", "avatarGrad", "onBrand"]) {
    assert.ok(theme.includes(`readonly ${key}: string`), `Palette 接口缺 ${key}`);
  }
  const rail = read("components/Rail.tsx");
  assert.ok(rail.includes("c().brandGrad"), "侧栏品牌块应走 c().brandGrad");
  assert.ok(rail.includes("c().avatarGrad"), "侧栏头像应走 c().avatarGrad");
  assert.ok(rail.includes("c().onBrand"), "渐变上的文字应用 c().onBrand");
  assert.ok(!rail.includes("linear-gradient(160deg,#"), "不应再硬编码渐变");
  assert.ok(!rail.includes('color: "#ffffff"'), "渐变上的白字应走 onBrand 令牌");
  const settings = read("pages/SettingsPage.tsx");
  assert.ok(settings.includes("c().avatarGrad"), "设置头像应走 c().avatarGrad");
  assert.ok(settings.includes("c().onBrand"), "设置头像文字应用 c().onBrand");
  assert.ok(!settings.includes("linear-gradient(155deg,#"), "不应再硬编码渐变");
});

test("心率区间条文字按底色取对比色（蓝底白字 / 其余亮色深墨）", () => {
  const source = read("components/HeartRateZoneBar.tsx");
  assert.ok(source.includes("color: readableOn(zoneColor(index(), c()))"), "区间名文字应按当段填充色走 readableOn");
  assert.match(source, /import\s*\{[^}]*\breadableOn\b[^}]*\}\s*from\s*"\.\.\/lib\/contrast"/u, "需要引入 readableOn");
  assert.ok(!source.includes('color: "#ffffff"'), "区间名不应写死白字");
  assert.ok(!source.includes("textShadow"), "对比色文字不需要补阴影");
});

test("窄屏小触控目标补 hitSlop 扩到 ~44pt 命中区", () => {
  const checks = [
    ["components/Panels.tsx", "搜索关闭 30→44", /hitSlop=\{7\}/u],
    ["shell/mobile/MobileNavBar.tsx", "关闭搜索升级为 44×44 原生液态玻璃圆键", /width:\s*MOBILE_NAV_KEY/u],
    ["components/TaskFloatWindow.tsx", "返回键 24→44", /hitSlop=\{10\}/u],
    ["components/ModelPickerSheet.tsx", "模型选择器委托 FloatingSheet（IosSheet）", /FloatingSheet/u],
    ["components/ModelPickerSheet.tsx", "重试键 28→44", /hitSlop=\{8\}/u],
    ["components/run/RunMapLibre.tsx", "跟随 / 全览 24→44", /hitSlop=\{10\}/u],
    ["pages/agenda/MonthView.tsx", "查看当天 24→44", /hitSlop=\{10\}/u],
    ["pages/agenda/PeriodSwitch.tsx", "底栏圆键 36→44", /hitSlop=\{4\}/u],
    ["pages/timetable/TimetableBottomBar.tsx", "底栏圆键 36→44", /hitSlop=\{4\}/u],
    ["ui/ios27/SheetChrome.tsx", "Sheet 关闭 34→44", /hitSlop=\{6\}/u],
    ["pages/session/EditPane.tsx", "齿轮 / 更多 28→44", /hitSlop=\{8\}/u],
    ["pages/RunPage.tsx", "地图关闭 40（独立玻璃圆键）+ hitSlop 2→44", /hitSlop=\{2\}/u],
  ];
  for (const [path, what, pattern] of checks) {
    const source = read(path);
    assert.match(source, pattern, `${path}（${what}）缺少对应 hitSlop`);
  }
  const files = listTsx(SRC);
  const literalHitSlops = files.reduce(
    (sum, file) => sum + (readFileSync(file, "utf8").match(/hitSlop=\{/gu)?.length ?? 0),
    0,
  );
  // 共享 Apple 交互原语内置自动 44pt hitSlop 扩展，调用它们无需在业务页重复抄写 hitSlop
  for (const primitive of [
    "ui/apple/Button.tsx",
    "ui/ios27/Button.tsx",
    "ui/ios27/Toggle.tsx",
    "ui/ios27/Stepper.tsx",
    "ui/macos27/SelectionControls.tsx",
  ]) {
    assert.match(read(primitive), /hitSlop=\{/u, `${primitive} 必须内置 44pt hitSlop 扩展`);
  }
  const applePrimitiveCalls = files.reduce(
    (sum, file) =>
      sum +
      (readFileSync(file, "utf8").match(
        /<(?:AppleButton|IosButton|AppleToggle|IosToggle|AppleStepper|IosStepper|MacCheckbox|MacRadioButton)\b/gu,
      )?.length ?? 0),
    0,
  );
  // 共享原语（IosButton / IosToggle 等）内置命中区扩展，旧的自绘 Sheet/Drawer 把手清理后
  // 显式 hitSlop 数量略有下降；守门关注「没有流失」而非历史峰值。
  assert.ok(literalHitSlops >= 90, `非共享控件的显式 hitSlop 覆盖不应流失（实际 ${literalHitSlops}）`);
  assert.ok(
    literalHitSlops + applePrimitiveCalls >= 200,
    `全 src 受 44pt 命中区保护的小目标（显式 hitSlop + 共享 Apple 原语）应 >= 200（实际 ${literalHitSlops} + ${applePrimitiveCalls}）`,
  );
});

/* ───────── 9. 第七轮：禁用 / 忙碌态语义、AiSettings 错误态 ───────── */

test("禁用 / 忙碌态有 disabled + accessibilityState，不只是清 onPress 或降透明度", () => {
  // 开关的 a11y 实现可能内联在插件页，或已上移到 `ui/controls.tsx` 的共享 Toggle。
  const plugins = readUnion("pages/PluginsPage.tsx", "ui/controls.tsx");
  assert.ok(plugins.includes("accessibilityState={{ checked: props.on, disabled: props.disabled === true }}"), "ToggleSwitch 需要 checked + disabled 状态");
  assert.ok(plugins.includes("disabled={props.disabled === true}"), "ToggleSwitch 需要 disabled");
  assert.ok(plugins.includes("accessibilityState={{ disabled: props.busy }}"), "授权 / 撤销按钮需要 disabled 状态");
  assert.ok(plugins.includes("disabled={props.busy}"), "授权 / 撤销按钮需要 disabled");
  const settings = read("pages/SettingsPage.tsx");
  assert.ok(settings.includes("accessibilityState={{ disabled: u().checking === true }}"), "检查更新需要 disabled 状态");
  assert.ok(settings.includes("disabled={u().checking === true}"), "检查更新需要 disabled");
  // 工具审批卡已抽至 components/chat/ApprovalCard.tsx，并委托 AppleButton 走统一对比度令牌。
  const ai = readUnion("pages/AiPage.tsx", "components/chat/ApprovalCard.tsx");
  assert.ok(ai.includes("accessibilityState={{ disabled: props.busy }}"), "审批胶囊需要 disabled 状态");
  assert.ok(ai.includes("disabled={props.busy}"), "审批胶囊需要 disabled");
  assert.ok(ai.includes("正在提交…"), "忙碌时审批区应有「正在提交…」文字");
  assert.ok(ai.includes('actionButton("同意这一次", "primary"'), "同意审批按钮应走 AppleButton primary 语义色");
  assert.ok(ai.includes('actionButton("拒绝", "danger"'), "拒绝审批按钮应走 AppleButton danger 语义色");
  const appleBtn = read("ui/apple/Button.tsx");
  assert.ok(appleBtn.includes("fg: c().accentContrast"), "AppleButton primary 文字应走 accentContrast");
  assert.ok(appleBtn.includes("fg: c().dangerText"), "AppleButton danger 文字应走 dangerText");
});

test("AiSettingsPage：错误 / 通知横幅在子视图判断之外，连接器错误带重试", () => {
  // 「横幅在子视图判断之外」是一条**位置**断言，只有在同一个组件文件里才有意义。
  // AiSettingsPage 已按分段拆成 ./AiSettingsPage/ 下的多个模块，这里读具体实现文件，
  // 不用目录聚合——聚合按文件名字母序拼接，顺序关系会失真。
  const source = read("pages/AiSettingsPage/providers.tsx");
  const errAt = source.indexOf("读取服务商配置失败");
  // 拆分后「列表 / 详情 / 编辑」是三个子组件，原来的
  // `<If when={subview() === "list"}>` 已经搬进 providerList.tsx。
  // 断言改成语义等价的形式：横幅必须出现在所有子视图调用之前。
  const listAt = source.indexOf("<ProviderListView");
  const detailAt = source.indexOf("<ProviderDetailView");
  assert.ok(listAt > 0 && detailAt > 0, "找不到列表 / 详情子视图");
  assert.ok(
    errAt < listAt && errAt < detailAt,
    "服务商错误 / 通知横幅必须在子视图之外，否则进入新建 / 编辑 / 详情后消失",
  );
  const connector = read("pages/AiSettingsPage/connectors.tsx");
  const connectorErrAt = connector.indexOf("读取连接器列表失败");
  assert.ok(connectorErrAt > 0, "连接器读取失败应有错误横幅文案");
  const connectorBlock = connector.slice(connectorErrAt, connectorErrAt + 900);
  assert.ok(connectorBlock.includes("onPress={props.onRefresh}"), "连接器错误横幅要带重试按钮");
  assert.ok(connectorBlock.includes("重试"), "连接器错误横幅要有「重试」文案");
});

/* ───────── 10. 第八轮：跑步抽屉 / 专注计划 Sheet / 地图浮键 ───────── */

test("RunToolsSheet：与其它底部抽屉同一套 Sheet 规范（委托 IosSheet / FloatingSheet）", () => {
  const source = read("components/run/RunToolsSheet.tsx");
  assert.ok(source.includes("IosSheet"), "需要委托 IosSheet");
  assert.ok(source.includes('placement="bottom"'), "宽窄屏都贴底（分栏训练底部抽屉）");
  assert.ok(source.includes('grabberTestID="run-tools-grabber"'), "要有顶层抓手");
  assert.ok(source.includes('closeTestID="run-tools-close"'), "关闭键走 IosSheet 统一 44pt 玻璃键");
  assert.ok(source.includes('closeLabel="关闭跑步设置"'), "关闭键需要有语义标签");
  assert.ok(!source.includes("borderBottomLeftRadius: props.narrow ? 0"), "不应再有贴底的直角分支");
});

test("FocusPlanSheet：委托 IosSheet 滚动与 84% 高度上限，选中态用 accentContrast", () => {
  const source = read("components/FocusPlanSheet.tsx");
  assert.match(source, /import\s*\{[^}]*\bScroll\b[^}]*\}\s*from\s*"nsh"/u, "需要引入 Scroll");
  assert.ok(source.includes("IosSheet"), "面板应委托 IosSheet");
  assert.ok(source.includes("popupStyle={{ maxHeight: \"84%\" }}"), "IosSheet 面板要有 84% 高度上限");
  assert.ok(source.includes("<Scroll"), "内容区要包一层 Scroll");
  assert.ok(!source.includes("maxHeight: 720"), "写死 720 在矮屏会被顶出视口");
  assert.ok(source.includes('closeLabel="关闭安排专注"'), "关闭键需要有语义标签");
  assert.ok(!source.includes("props.mode === mode() ? c().winBg"), "选中排法文字走 accentContrast 而不是白字");
  assert.ok(!source.includes("canStart() ? c().winBg"), "主按钮文字走 accentContrast");
});

test("RunPage：关闭键独立成玻璃圆键，同一玻璃胶囊不混放纯图标与文字；跟随激活不盖玻璃底", () => {
  const source = read("pages/RunPage.tsx");
  const closeAt = source.indexOf('testID="run-close"');
  assert.ok(closeAt > 0, "找不到 run-close");
  const closeBlock = source.slice(closeAt - 300, closeAt + 500);
  assert.ok(closeBlock.includes("width: 40, height: 40"), "关闭键独立 40pt 玻璃圆键（+ hitSlop 2）");
  const titleAt = source.indexOf("paddingLeft: 12", closeAt);
  assert.ok(titleAt > 0 && source.slice(closeAt, titleAt).includes("</View>"), "关闭键应在标题胶囊之外闭合");
  assert.ok(!source.includes("{ backgroundColor: c().accentSoft }"), "跟随激活不能再盖 floating() 的玻璃底");
  assert.ok(source.includes("accessibilityState={{"), "跟随键需要 selected 状态语义");
  assert.ok(source.includes("? c().accentText"), "跟随激活文字用 accentText");
});

test("TimeWheel：accent 实底上的选中文字走 accentContrast（压深蓝底上的白字）", () => {
  const source = read("components/picker/TimeWheel.tsx");
  assert.ok(!source.includes("color: c().winBg"), "今天/明天选中态不应直接用 winBg 顶替文字令牌");
  assert.ok(source.includes("? c().accentContrast"), "选中态文字走 accentContrast 白字");
  assert.ok(source.includes("? c().accent :"), "选中态底走 accent 实底");
});

/* ───────── 11. 第九轮：长按结束的无障碍路径、小字号、课程编辑滚动边缘 ───────── */

test("长按结束跑步：可取消、卸载清理、读屏有等价操作", () => {
  const source = read("pages/RunPage.tsx");
  assert.ok(source.includes("onTouchCancel={stop}"), "触摸被系统手势打断时必须取消长按");
  assert.ok(source.includes("effect(() => () => stop())"), "离开跑步页要清理 interval");
  assert.ok(source.includes('accessibilityActions={[{ name: "end", label: "直接结束跑步" }]}'), "读屏用户需要不等长按的等价操作");
  assert.ok(source.includes('onAccessibilityAction={(event) => {'), "需要处理辅助功能操作");
  assert.ok(source.includes("accessibilityHint="), "需要说明可用的辅助功能操作");
  assert.ok(!source.includes('backgroundColor: "rgba(255,255,255,0.22)"'), "进度遮罩应走 onAccentBadge 令牌");
  assert.ok(source.includes("backgroundColor: c().onAccentBadge"), "进度遮罩用 onAccentBadge");
});

test("网格 / 课表小字号抬到窄屏可读下限（不再 8 / 8.5 / 9 px 正文）", () => {
  for (const path of ["pages/agenda/MonthView.tsx", "pages/timetable/WeekGrid.tsx", "pages/timetable/TimetableListPane.tsx"]) {
    const source = read(path);
    assert.ok(!/fontSize:\s*(8|8\.5|9)(?![\d.])/u.test(source), `${path} 仍有 8–9px 字号`);
  }
  const month = read("pages/agenda/MonthView.tsx");
  assert.ok(month.includes("fontSize: 10.5"), "月视图次级文字至少 10.5");
  const week = read("pages/timetable/WeekGrid.tsx");
  assert.ok(week.includes("props.narrow ? 10 : 10.5"), "周课表时间至少 10");
});

test("课程编辑页：悬浮「＋ 添加动作」下方有本页滚动边缘渐隐", () => {
  const source = read("pages/course/CourseEditorPage.tsx");
  assert.ok(source.includes("height: 96"), "需要 96pt 高的底部渐隐带");
  assert.ok(source.includes('pointerEvents: "none"'), "渐隐层不能拦截点击");
  assert.ok(source.includes("withAlpha(c().winBg, 0)"), "渐隐要从透明过渡到页面底色");
  assert.ok(source.includes("zIndex: 5"), "渐隐层要低于按钮（zIndex 6）");
});

/* ───────── 12. 第十轮：地图底图 / 轨迹配色跟随调色板与明暗模式 ───────── */

test("纯文本按钮补足 ~44pt 命中区（专注计划 / 沉浸层 / 课程页）", () => {
  // 番茄钟标题栏动作已迁移到标准页面壳的 44pt 玻璃键，页面不再自绘标题与入口。
  const timerToolbar = read("shell/toolbars/timer.ts");
  assert.ok(timerToolbar.includes("关闭提示音") && timerToolbar.includes("进入专注模式"), "提示音 / 专注模式入口留在标准标题栏");
  const plan = read("components/FocusPlanSheet.tsx");
  assert.ok(plan.includes("width: 44") && plan.includes("height: 44"), "步进键 28→44");
  assert.ok(plan.includes("paddingTop: 11") && plan.includes("paddingTop: 12"), "排法药丸 / 快捷时长 / 关闭文字需要补高");
  const immersive = read("components/FocusImmersive.tsx");
  assert.ok((immersive.match(/paddingTop: 12/gu) ?? []).length >= 4, "暂停 / 结束 / 退出 / 强制模式四个文字键需要 44pt 命中区");
  const list = read("pages/course/CourseListPage.tsx");
  assert.ok((list.match(/paddingTop: 12/gu) ?? []).length >= 3, "编辑 / 删除 / 关闭文字动作需要补高");
  const editor = read("pages/course/CourseEditorPage.tsx");
  assert.ok(editor.includes("paddingTop: 12"), "取消文字键需要补高");
});

test("卡片圆角与 Sheet 宽度收敛到 METRICS（同一层级不再 14 / 16 / 400 / 420 混用）", () => {
  const theme = read("theme.ts");
  assert.ok(theme.includes("cardRadiusNarrow: 16"), "METRICS 需要窄屏卡片圆角 16");
  assert.ok(theme.includes("sheetWidth: 420"), "METRICS 需要桌面 Sheet 宽度 420");
  // 目录模块形态（ItemSheet / TimetableSheets）读取的是目录内全部源码。
  for (const [path, token] of [
    ["pages/AgendaPage.tsx", "METRICS.cardRadiusNarrow"],
    ["pages/agenda/WeekView.tsx", "METRICS.cardRadiusNarrow"],
    ["pages/agenda/MonthView.tsx", "METRICS.cardRadiusNarrow"],
    ["pages/TimetablePage.tsx", "METRICS.cardRadiusNarrow"],
    ["pages/TimetableSettingsPage.tsx", "METRICS.cardRadiusNarrow"],
    ["pages/agenda/ItemSheet/index.tsx", "METRICS.sheetWidth"],
    ["pages/timetable/TimetableSheets/detail.tsx", "METRICS.sheetWidth"],
    ["pages/timetable/TimetableSheets/editor.tsx", "METRICS.sheetWidth"],
    ["components/FocusPlanSheet.tsx", "METRICS.sheetWidth"],
    ["components/ModelPickerSheet.tsx", "METRICS.sheetWidth"],
  ]) {
    const source = read(path);
    assert.ok(source.includes(token), `${path} 应使用 ${token}`);
  }
  // 周条两份实现同高：容器上下内边距都 6
  for (const path of ["pages/AgendaPage.tsx", "pages/agenda/WeekView.tsx"]) {
    const source = read(path);
    const strip = /function (?:DayWeekStrip|WeekStrip)[\s\S]{0,600}?paddingTop: (\d+),\s*paddingBottom: (\d+),/u.exec(source);
    assert.ok(strip !== null, `${path} 找不到周条容器内边距`);
    assert.equal(strip[1], "5", `${path} 周条 paddingTop 应为 5`);
    assert.equal(strip[2], "6", `${path} 周条 paddingBottom 应为 6（两份实现必须一致）`);
  }
});

test("RunMapLibre：底图背景、轨迹、点位与明暗样式都走 palette / colorScheme", () => {
  const source = read("components/run/RunMapLibre.tsx");
  for (const literal of ["#0078f0", "#ffffff", "#eef1f4"]) {
    assert.ok(!source.includes(literal), `地图里不应再写死 ${literal}`);
  }
  assert.ok(source.includes("var RUN_THEME = __RUN_MAP_THEME_JSON__;"), "WebView 侧需要主题注入点");
  assert.ok(source.includes("background:__RUN_MAP_BG__;"), "瓦片加载前的底色也要注入");
  assert.ok(source.includes("style: RUN_THEME.style"), "底图样式要按明暗选择");
  for (const key of ["accent", "dotStroke"]) {
    assert.ok(source.includes(`RUN_THEME.${key}`), `轨迹 / 点位应读 RUN_THEME.${key}`);
  }
  assert.ok(source.includes("colorScheme() === \"dark\""), "暗色模式应切 OpenFreeMap dark 样式");
  assert.ok(source.includes("c().mapBg"), "页面底色应走 palette.mapBg");
  assert.ok(source.includes("html={mapHtml()}"), "WebView 应使用按调色板生成的 HTML");
  assert.match(source, /import\s*\{[^}]*\bcolorScheme\b[^}]*\}\s*from\s*"nsh"/u, "需要从 nsh 读 colorScheme");
});
