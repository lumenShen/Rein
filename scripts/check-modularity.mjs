#!/usr/bin/env node
// 模块化门禁：文件行数预算、样式配方唯一性、页面不持有业务态、
// import 无环、通用 helper 不重复造。
//
// 与 `check-layering.mjs` 同风格：只用 Node 内置模块，无第三方依赖，可在 CI 与本地直接跑。
//
// 用法：
//   node scripts/check-modularity.mjs                  # 只报「比基线更差」的违规
//   node scripts/check-modularity.mjs --strict         # 报全部违规（含基线内历史债）
//   node scripts/check-modularity.mjs --write-baseline # 用当前状态重写基线（慎用，只在有意收敛后）
//
// 通过输出 "modularity check passed (N files, M tracked violations)"；有新增违规时
// 输出 "MODULARITY VIOLATION: <rule> <file>:<line> <说明>" 并以 1 退出。
//
// 为什么是「基线 + 只降不升」而不是「一次清零」：这份代码有 13 处 cardStyle、
// 8202 行的 App.tsx 等历史债。硬清零只能靠一次性大重构（不可审查），
// 所以门禁守的是「不许变得更差」这条线：新代码一违规就红，历史债按阶段收敛。

import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(new URL(import.meta.url))), "..");
const SHELL = join(ROOT, "apps", "nsh-shell");
const SRC = join(SHELL, "src");
const BASELINE_PATH = join(ROOT, "scripts", "modularity-baseline.json");

const argv = new Set(process.argv.slice(2));
const STRICT = argv.has("--strict");
const WRITE_BASELINE = argv.has("--write-baseline");

/* ────────────────────────── 规则表 ────────────────────────── */

// R1：单文件行数预算。key 为相对仓库根的 POSIX 路径前缀，最长匹配优先。
const LINE_BUDGETS = [
  { prefix: "apps/nsh-shell/App.tsx", exact: true, limit: 150, why: "入口只做装配" },
  { prefix: "apps/nsh-shell/src/ui/", limit: 300, why: "UI 基座一个文件一件事" },
  { prefix: "apps/nsh-shell/src/pages/", limit: 400, why: "页面只做展示" },
  { prefix: "apps/nsh-shell/src/features/", limit: 400, why: "按域切面" },
  { prefix: "apps/nsh-shell/src/host/", limit: 600, why: "传输层按域拆" },
  { prefix: "apps/nsh-shell/src/app/", limit: 400, why: "装配层" },
  { prefix: "apps/nsh-shell/src/lib/", limit: 600, why: "纯函数算法" },
  { prefix: "apps/nsh-shell/src/components/", limit: 600, why: "壳级组件" },
  { prefix: "apps/nsh-shell/src/", limit: 700, why: "src 兜底预算" },
];

// R2：样式配方只许出现在 src/ui/** 与 src/theme.ts。
// 匹配「定义」而不是「使用」，所以 `card(narrow)` 调用不会被误判。
//
// `raw: true` 表示该规则要扫**未剥离字符串**的原文：`MONO_FONT` 的定义形态是
// `const X = "..."`，而剥离字符串后引号会变成空格，规则就永远命中不了。
// 用行首锚定（`^[ \t]*(export )?const`）替代注释排除——注释行以 `//` 开头，不会误命中。
const RECIPE_DEFINITIONS = [
  { name: "cardStyle", re: /\bfunction\s+cardStyle\s*\(/u },
  { name: "card", re: /\bfunction\s+card\s*\(/u },
  { name: "inputStyle", re: /\bfunction\s+inputStyle\s*\(/u },
  { name: "fieldInputStyle", re: /\bfunction\s+fieldInputStyle\s*\(/u },
  { name: "buttonStyle", re: /\bfunction\s+buttonStyle\s*\(/u },
  { name: "NoticeBanner", re: /\bfunction\s+NoticeBanner\s*\(/u },
  { name: "groupStyle", re: /\bfunction\s+groupStyle\s*\(/u },
  { name: "sheetGrabberStyle", re: /\bfunction\s+sheetGrabberStyle\s*\(/u },
  {
    name: "MONO_FONT 字面量",
    re: /^[ \t]*(?:export[ \t]+)?(?:const|let)[ \t]+[A-Z_]*MONO_FONT[ \t]*=/gmu,
    raw: true,
  },
  { name: "sheetSurface 副本", re: /\bfunction\s+sheetSurface\s*\(/u },
];

// R3：页面不得持有**跨组件共享的业务态**。
//
// 只禁模块级（顶层作用域）`signal(`：那是「这个页面独占的一份业务状态」。
// 组件体内的 `signal` 是局部 UI 态（`Pager` 的滑动宽度、`BrowseView` 的视口行号），
// 属于合法的展示职责，不在此列。
const PAGE_STATE_RE = /\bsignal\s*\(/u;

// R5：通用 helper 不得重复定义（应 import src/ui/format.ts）。
const DUPLICATE_HELPERS = [
  { name: "pad2", re: /\bfunction\s+pad2\s*\(/u },
  { name: "percent", re: /\bfunction\s+percent\s*\(/u },
  { name: "clamp", re: /\bfunction\s+clamp\s*\(/u },
  { name: "formatByteSize", re: /\bfunction\s+formatByteSize\s*\(/u },
  { name: "formatDuration", re: /\bfunction\s+formatDuration\s*\(/u },
];

const IGNORE_DIRS = new Set(["node_modules", ".nsh", "vendor", "prototype", "assets", "dist", "build"]);
const SOURCE_EXT = [".ts", ".tsx", ".mjs"];

/* ────────────────────────── 采集 ────────────────────────── */

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (SOURCE_EXT.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function toPosix(p) {
  return p.split(sep).join("/");
}

function readText(file) {
  return readFileSync(file, "utf8");
}

function countLines(text) {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  // 末尾换行不算多一行
  if (text.charCodeAt(text.length - 1) === 10) lines -= 1;
  return lines;
}

/**
 * 去掉注释与字符串，避免「注释里写了 cardStyle」被误判。
 *
 * **必须等量保留换行**：下游用 `lineOf(haystack, index)` 反推行号，如果剥注释时
 * 把换行一起吃掉，报出来的行号会比真实位置小，行内豁免（`hasAllowComment`）也会
 * 找不到对应的注释行。
 */
function stripForScan(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote !== null) {
      if (ch === "\\") {
        out += " ";
        i += 1;
        if (i < n) {
          out += text[i] === "\n" ? "\n" : " ";
          i += 1;
        }
        continue;
      }
      if (ch === quote) quote = null;
      out += ch === "\n" ? "\n" : " ";
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += " ";
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      // 跳到行尾（不含 \n），回调里由外层补一个换行，保证行数不变。
      if (nl < 0) {
        i = n;
        out += "\n";
        continue;
      }
      i = nl + 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      let newlines = 0;
      for (let j = i; j < stop; j += 1) {
        if (text.charCodeAt(j) === 10) newlines += 1;
      }
      out += "\n".repeat(newlines);
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 行内豁免：违规行（或紧邻上一行）含 `modularity-allow` 即跳过。
 *
 * 用于「同名但语义确实不同、合并会改行为」的少数几处。要求同时写清原因，
 * 让下一个人知道这是审过的决定而不是漏网：
 *
 * ```ts
 * // modularity-allow: 让 NaN 向上传播，上层容量校验依赖这个传播
 * function clamp(value: number, lo: number, hi: number): number {
 * ```
 */
const ALLOW_MARKER = "modularity-allow";

function hasAllowComment(rawText, line) {
  const lines = rawText.split("\n");
  // `line` 是 1-based，所以第 line 行是 lines[line-1]。向上最多看 4 行，
  // 足以覆盖「多行注释 + 紧邻的文档注释」这种写法。
  const from = Math.max(0, line - 4);
  const to = Math.min(lines.length - 1, line - 1);
  for (let i = from; i <= to; i += 1) {
    if (lines[i]?.includes(ALLOW_MARKER)) return true;
  }
  return false;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * 只剥离注释，**保留字符串内容**。
 *
 * 环检测必须用这个版本而不是 {@link stripForScan}：import 的路径本身就是字符串，
 * 剥离字符串会把 `from "./x"` 整个抹掉；而反过来不剥注释，注释里写的
 * ``// 保留同名导出，是为了让六处 `from "./shared"` …`` 会被当成一条真实依赖，
 * 直接造出一个 `shared.tsx -> shared.tsx` 的假自环。
 */
function stripComments(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote !== null) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? n : nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 只保留顶层作用域（花括号深度 0）的代码，其余替换成空白但保留换行，
 * 这样行号仍可回溯。用于「模块级」判定：组件体内的同名调用会被屏蔽。
 *
 * TS 的泛型尖括号与对象类型字面量也会被当成分组，但这只影响「顶层检测」
 * 的召回——`signal(` 不会出现在类型位置上，所以不会漏判。
 */
function topLevelSource(scanned) {
  let out = "";
  let depth = 0;
  for (let i = 0; i < scanned.length; i += 1) {
    const ch = scanned[i];
    if (ch === "{") {
      depth += 1;
      out += " ";
      continue;
    }
    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      out += " ";
      continue;
    }
    if (depth === 0) {
      out += ch;
    } else {
      out += ch === "\n" ? "\n" : " ";
    }
  }
  return out;
}

function budgetFor(rel) {
  let best = null;
  for (const rule of LINE_BUDGETS) {
    if (rule.exact) {
      if (rel === rule.prefix) return rule;
      continue;
    }
    if (rel.startsWith(rule.prefix)) {
      if (best === null || rule.prefix.length > best.prefix.length) best = rule;
    }
  }
  return best;
}

/* ────────────────────────── 检查 ────────────────────────── */

function collectViolations() {
  const violations = [];
  const files = walk(SRC);
  const appEntry = join(SHELL, "App.tsx");
  if (existsSync(appEntry)) files.push(appEntry);

  for (const file of files) {
    const rel = toPosix(relative(ROOT, file));
    const raw = readText(file);
    const scanned = stripForScan(raw);
    const lines = countLines(raw);

    // R1 行数预算
    const budget = budgetFor(rel);
    if (budget !== null && lines > budget.limit) {
      violations.push({
        rule: "R1-LINES",
        file: rel,
        line: budget.limit + 1,
        key: `R1-LINES:${rel}`,
        detail: `${lines} 行 > ${budget.limit}（${budget.why}）`,
      });
    }

    // R2 样式配方唯一
    const recipeAllowed = rel.includes("/src/ui/") || rel.endsWith("/src/theme.ts");
    if (!recipeAllowed) {
      for (const def of RECIPE_DEFINITIONS) {
        // `def.raw` 的规则要扫未剥离字符串的原文（见 RECIPE_DEFINITIONS 注释）。
        const haystack = def.raw === true ? raw : scanned;
        const m = def.re.exec(haystack);
        if (m === null) continue;
        def.re.lastIndex = 0;
        const at = lineOf(haystack, m.index);
        if (hasAllowComment(raw, at)) continue;
        violations.push({
          rule: "R2-RECIPE",
          file: rel,
          line: at,
          key: `R2-RECIPE:${rel}:${def.name}`,
          detail: `${def.name} 只允许定义在 src/ui/**（应改为 import）`,
        });
      }
    }

    // R3 页面不持有跨组件共享的业务态（只查模块级 signal）
    if (rel.includes("/src/pages/")) {
      const top = topLevelSource(scanned);
      const m = PAGE_STATE_RE.exec(top);
      if (m !== null) {
        violations.push({
          rule: "R3-PAGE-STATE",
          file: rel,
          line: lineOf(top, m.index),
          key: `R3-PAGE-STATE:${rel}`,
          detail: "模块级 signal 属业务态，应下沉到 src/features/**（组件体内局部 UI 态不受限）",
        });
      }
    }

    // R5 通用 helper 不重复造（`src/ui/format.ts` 自己是唯一定义点）
    if (!rel.includes("/src/ui/")) {
      for (const { name, re } of DUPLICATE_HELPERS) {
        const m = re.exec(scanned);
        if (m === null) continue;
        const at = lineOf(scanned, m.index);
        if (hasAllowComment(raw, at)) continue;
        violations.push({
          rule: "R5-DUPLICATE",
          file: rel,
          line: at,
          key: `R5-DUPLICATE:${rel}:${name}`,
          detail: `${name} 应复用 src/ui/format.ts`,
        });
      }
    }
  }

  violations.push(...collectImportCycles(files));
  return violations;
}

/** R4：import 图无环。只用相对路径 import，解析失败一律跳过。 */
function collectImportCycles(files) {
  const graph = new Map();
  const known = new Set(files.map((f) => toPosix(f)));

  for (const file of files) {
    const from = toPosix(file);
    // 用 stripComments 而不是原文：注释里的 `from "./x"` 不是依赖（见 stripComments 注释）。
    const raw = stripComments(readText(file));
    // **只看运行时依赖**：`import type` / `export type` 在编译后被整条擦除，
    // 不会产生真实的模块环。典型例子：http.ts 用 Object.assign 注入
    // ./http/methods/* 的实现，而各方法文件只 `import type { HttpHostApi }`
    // 拿 this 的类型——这是合法的单向运行时依赖，按文本图算就成了 15 个假环。
    const runtime = raw
      .replace(/^import\s+type\b[\s\S]*?;$/gmu, "")
      .replace(/^export\s+type\b[\s\S]*?;$/gmu, "");
    const dir = toPosix(dirname(file));
    const deps = [];
    const re = /\bfrom\s*"(\.[^"]*)"|^\s*import\s*"(\.[^"]*)"/gmu;
    let m;
    while ((m = re.exec(runtime)) !== null) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const base = toPosix(resolve(dir, spec));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
        if (known.has(candidate)) {
          deps.push(candidate);
          break;
        }
      }
    }
    graph.set(from, deps);
  }

  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  for (const node of graph.keys()) color.set(node, WHITE);
  const violations = [];
  const stack = [];

  const visit = (node) => {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const state = color.get(next) ?? WHITE;
      if (state === GRAY) {
        const at = stack.indexOf(next);
        const cycle = [...stack.slice(at), next].map((p) => relative(ROOT, p).split(sep).join("/"));
        violations.push({
          rule: "R4-CYCLE",
          file: cycle[0],
          line: 0,
          key: `R4-CYCLE:${cycle.slice(0, -1).sort().join("|")}`,
          detail: `import 环：${cycle.join(" -> ")}`,
        });
      } else if (state === WHITE && graph.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    color.set(node, BLACK);
  };

  for (const node of graph.keys()) {
    if ((color.get(node) ?? WHITE) === WHITE) visit(node);
  }
  return violations;
}

/* ────────────────────────── 主流程 ────────────────────────── */

const violations = collectViolations();
const currentKeys = new Set(violations.map((v) => v.key));

if (WRITE_BASELINE) {
  const payload = {
    $comment:
      "模块化门禁基线：这里的每条 key 都是已知历史债，只允许减少。reduction 后请重跑 --write-baseline。",
    violations: [...currentKeys].sort(),
  };
  writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`modularity baseline written: ${payload.violations.length} tracked violations`);
  process.exit(0);
}

let baselineKeys = new Set();
if (existsSync(BASELINE_PATH)) {
  try {
    const parsed = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
    baselineKeys = new Set(Array.isArray(parsed.violations) ? parsed.violations : []);
  } catch (error) {
    console.error(`MODULARITY BASELINE BROKEN: ${BASELINE_PATH}：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

const toReport = STRICT ? violations : violations.filter((v) => !baselineKeys.has(v.key));
const fileCount = walk(SRC).length;

if (toReport.length === 0) {
  const fixed = [...baselineKeys].filter((key) => !currentKeys.has(key)).length;
  console.log(
    `modularity check passed (${fileCount} files, ${baselineKeys.size} tracked violations${fixed > 0 ? `, ${fixed} 条可清理` : ""})`,
  );
  process.exit(0);
}

for (const v of toReport) {
  console.error(`MODULARITY VIOLATION: ${v.rule} ${v.file}:${v.line} ${v.detail}`);
}
console.error(
  `\n共 ${toReport.length} 条新增违规（基线内 ${baselineKeys.size} 条未计入）。` +
    `\n收敛后请重跑：node scripts/check-modularity.mjs --write-baseline`,
);
process.exit(1);
