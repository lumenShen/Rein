#!/usr/bin/env node
/**
 * EffiBuddy — 生成「包内动作媒体」清单（`apps/nsh-shell/src/data/exerciseMediaBundled.ts`）。
 *
 * 为什么需要它
 *   `nsh package` 只打包**被 import 的**资产：`asset:/assets/exercises/…` 这种字符串路径
 *   在开发宿主里能读，打包后就没了（实测 APK 的 `assets/nsh/assets/` 只有 muscles SVG）。
 *   所以「离线全量」必须变成显式的静态 import 清单——2648 个文件一行一个 import，
 *   构建本身很快（实测 624 ms / 549 KB js），慢的是把这 139 MB 塞进安装包。
 *
 * 默认不给清单（空表）：媒体走远程按需下载，NSH 的 `<Image>` 自带磁盘缓存，看过的动作
 * 离线也能复用。清单只在「要做离线安装包」时才生成。
 *
 * 用法
 *   node scripts/build-exercise-media-bundle.mjs --clear           # 恢复空清单（默认）
 *   node scripts/build-exercise-media-bundle.mjs --images-only     # 只打缩略图（约 8.9 MB）
 *   node scripts/build-exercise-media-bundle.mjs --limit 200       # 前 200 个动作的图与动画
 *   node scripts/build-exercise-media-bundle.mjs --ids 0025,0289   # 指定动作
 *   node scripts/build-exercise-media-bundle.mjs --all             # 全量（约 139 MB）
 *   node scripts/build-exercise-media-bundle.mjs --check           # 只报告，不写文件
 *
 * 前置：`apps/nsh-shell/assets/exercises/{images,videos}` 已经有文件
 *       （`node scripts/sync-exercise-media.mjs --all`）。缺的文件跳过并计数。
 *
 * 媒体版权：© Gym visual — https://gymvisual.com/（不在 MIT 之内，见 assets/exercises/NOTICE.txt）。
 * 打进安装包等于随包再分发，**先确认你有权这样做**。
 *
 * 无第三方依赖，Node 18+。
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const SOURCE_FILE = path.join(ROOT, "assets", "exercises", "exercises.json");
const MEDIA_ROOT = path.join(ROOT, "apps", "nsh-shell", "assets", "exercises");
const OUT_FILE = path.join(ROOT, "apps", "nsh-shell", "src", "data", "exerciseMediaBundled.ts");
/** 清单里的 import 写相对 `src/data/` 的路径。 */
const IMPORT_PREFIX = "../../assets/exercises";

function parseArgs(argv) {
  const options = {
    all: false,
    clear: false,
    check: false,
    imagesOnly: false,
    limit: null,
    ids: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--all") options.all = true;
    else if (arg === "--clear") options.clear = true;
    else if (arg === "--check") options.check = true;
    else if (arg === "--images-only") options.imagesOnly = true;
    else if (arg === "--limit") options.limit = Number.parseInt(argv[++index] ?? "", 10);
    else if (arg === "--ids") {
      options.ids = new Set((argv[++index] ?? "").split(",").map((id) => id.trim()).filter(Boolean));
    } else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${arg} (use --help)`);
  }
  return options;
}

function printHelp() {
  console.log(`用法：
  node scripts/build-exercise-media-bundle.mjs --clear          清空清单（默认状态）
  node scripts/build-exercise-media-bundle.mjs --images-only    只打缩略图（约 8.9 MB）
  node scripts/build-exercise-media-bundle.mjs --limit 200      前 200 个动作
  node scripts/build-exercise-media-bundle.mjs --ids 0025,0289  指定动作
  node scripts/build-exercise-media-bundle.mjs --all            全量（约 139 MB）
  node scripts/build-exercise-media-bundle.mjs --check          只报告

生成 ${path.relative(ROOT, OUT_FILE)}

媒体版权：© Gym visual — https://gymvisual.com/（随包分发需单独授权，见 assets/exercises/NOTICE.txt）`);
}

/** 这条动作要打包的相对路径（`images/…`、`videos/…`）。 */
function targetsFor(record, imagesOnly) {
  const media = [];
  if (typeof record.image === "string" && record.image.length > 0) media.push(record.image);
  if (!imagesOnly && typeof record.gif === "string" && record.gif.length > 0) media.push(record.gif);
  return media;
}

function loadRecords(options) {
  const data = JSON.parse(readFileSync(SOURCE_FILE, "utf8"));
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error("exercises.json 为空");
  }
  let records = data;
  if (options.ids !== null) {
    records = records.filter((row) => options.ids.has(String(row.id)));
    const missing = [...options.ids].filter((id) => !data.some((row) => String(row.id) === id));
    if (missing.length > 0) {
      throw new Error(`exercises.json 里没有这些 id：${missing.join(", ")}`);
    }
  }
  if (options.limit !== null && Number.isFinite(options.limit)) {
    records = records.slice(0, options.limit);
  }
  return records;
}

/** 选择要打包的文件；不存在的记在 `missing` 里（不写进清单）。 */
function selectFiles(options) {
  const records = loadRecords(options);
  const chosen = [];
  const missing = [];
  const seen = new Set();
  for (const record of records) {
    for (const relative of targetsFor(record, options.imagesOnly)) {
      if (seen.has(relative)) continue;
      seen.add(relative);
      const file = path.join(MEDIA_ROOT, ...relative.split("/"));
      if (existsSync(file)) chosen.push({ relative, bytes: statSync(file).size });
      else missing.push(relative);
    }
  }
  return { chosen, missing, records: records.length };
}

function renderManifest(chosen, summary) {
  const lines = [];
  lines.push("// 包内动作媒体的清单 —— **由脚本生成，不要手改**。");
  lines.push("//");
  lines.push("// 生成器：`node scripts/build-exercise-media-bundle.mjs <模式>`");
  lines.push("//");
  lines.push("//   --all                 2648 个文件全进包（约 139 MB，桌面/内部分发用）");
  lines.push("//   --limit 200           前 200 个动作的图与动画");
  lines.push("//   --ids 0025,0289       指定动作");
  lines.push("//   --images-only         只打缩略图（约 8.9 MB，列表页离线可用）");
  lines.push("//   --clear               清空清单（默认状态：媒体全靠远程按需 + 磁盘缓存）");
  lines.push("//");
  lines.push("// 为什么是一份显式清单：`nsh package` 只打包**被 import 的**资产，");
  lines.push("// `asset:/assets/exercises/…` 这种字符串路径在打包后不存在");
  lines.push("// （见 `docs/design/workout-immersive.md` §5.2/§9）。键是上游数据集给的相对路径，");
  lines.push("// 值是静态 import 出来的 `ImageAsset`。");
  lines.push("//");
  lines.push(`// 本次生成：${summary} —— ${new Date().toISOString().slice(0, 10)}`);
  lines.push("// 媒体版权：© Gym visual — https://gymvisual.com/（随包分发需单独授权）");
  lines.push("");
  lines.push('import type { ImageAsset } from "nsh";');
  if (chosen.length > 0) {
    lines.push("");
    chosen.forEach((item, index) => {
      lines.push(`import a${index} from "${IMPORT_PREFIX}/${item.relative}";`);
    });
  }
  lines.push("");
  lines.push("export const BUNDLED_EXERCISE_MEDIA: Record<string, ImageAsset> = {");
  chosen.forEach((item, index) => {
    lines.push(`  "${item.relative}": a${index},`);
  });
  lines.push("};");
  lines.push("");
  return lines.join("\n");
}

function humanSize(bytes) {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  if (options.clear) {
    const manifest = renderManifest([], "空清单（媒体走远程按需 + 磁盘缓存）");
    writeFileSync(OUT_FILE, manifest, "utf8");
    console.log(`已清空清单 → ${path.relative(ROOT, OUT_FILE)}`);
    return;
  }

  const explicitMode = options.all || options.imagesOnly || options.limit !== null || options.ids !== null;
  if (!explicitMode && !options.check) {
    throw new Error("要指定 --all / --images-only / --limit / --ids 之一（或 --check / --clear）");
  }

  const { chosen, missing, records } = selectFiles(options);
  const bytes = chosen.reduce((sum, item) => sum + item.bytes, 0);
  const summary = `${records} 个动作 / ${chosen.length} 个文件 / ${humanSize(bytes)}`;

  if (options.check) {
    console.log(`可选媒体：${summary}`);
    if (missing.length > 0) {
      console.log(`磁盘上还缺 ${missing.length} 个文件：先跑 node scripts/sync-exercise-media.mjs --all`);
    }
    const current = existsSync(OUT_FILE) ? readFileSync(OUT_FILE, "utf8") : "";
    const bundled = (current.match(/^  "/gm) ?? []).length;
    console.log(`当前清单：${bundled} 个文件（${path.relative(ROOT, OUT_FILE)}）`);
    return;
  }

  if (chosen.length === 0) {
    throw new Error("没有选中任何文件：媒体目录是空的，先跑 sync-exercise-media.mjs");
  }

  writeFileSync(OUT_FILE, renderManifest(chosen, summary), "utf8");
  console.log(`已生成清单 → ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`  ${summary}`);
  if (missing.length > 0) {
    console.log(`  跳过 ${missing.length} 个磁盘上还没有的文件（先跑 sync-exercise-media.mjs --all）`);
  }
  console.log("媒体版权：© Gym visual — https://gymvisual.com/（随包分发需单独授权）");
  console.log(`下一步：cd apps/nsh-shell && nsh build        # 或 nsh package --target windows`);
}

try {
  main();
} catch (error) {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
}
