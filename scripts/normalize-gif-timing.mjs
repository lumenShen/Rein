#!/usr/bin/env node
/**
 * EffiBuddy — 把动作库 GIF 的「运动帧」统一到 200 ms（定格帧不动）。
 *
 * 为什么：官方 GIF 每个循环里真的在动的部分只有 1 秒（10 帧 × 100 ms），另外 2 秒是人不动
 * 的定格——一次下放 0.5 秒，俯卧撑 0.5 秒做完一次，快到不真实。把运动帧统一抬到 200 ms
 * 之后，一次动作 ~2 s、循环 ~4 s，是真人做组的速度；定格帧（≥500 ms）一个不动，因为那是
 * 停顿不是速度。原理、实测数据与「为什么不是播放器的问题」见 `scripts/gif-timing.mjs`。
 *
 * 只改延时字段，不重新编码：像素、帧数、调色板、循环次数全部原样，幂等（跑第二遍 0 改动）。
 *
 * 用法
 *   node scripts/normalize-gif-timing.mjs --check                只报告，不写文件
 *   node scripts/normalize-gif-timing.mjs --apply                就地归一化（幂等）
 *   node scripts/normalize-gif-timing.mjs --apply --motion-ms 150 换个标准（150 ms = 6.7 fps）
 *   node scripts/normalize-gif-timing.mjs --apply --input <目录>
 *
 * 媒体版权：© Gym visual — https://gymvisual.com/（不在 MIT 之内，见 assets/exercises/NOTICE.txt）
 *
 * 无第三方依赖，Node 18+。
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { GIF_HOLD_MIN_MS, GIF_MOTION_FRAME_MS, normalizeGifTiming } from "./gif-timing.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_INPUT = path.join(ROOT, "apps", "nsh-shell", "assets", "exercises", "videos");

function parseArgs(argv) {
  const options = {
    apply: false,
    check: false,
    input: DEFAULT_INPUT,
    motionMs: GIF_MOTION_FRAME_MS,
    holdMs: GIF_HOLD_MIN_MS,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") options.apply = true;
    else if (arg === "--check") options.check = true;
    else if (arg === "--input") options.input = path.resolve(argv[++index] ?? "");
    else if (arg === "--motion-ms") options.motionMs = Number.parseInt(argv[++index] ?? "", 10);
    else if (arg === "--hold-ms") options.holdMs = Number.parseInt(argv[++index] ?? "", 10);
    else if (arg === "--help" || arg === "-h") {
      console.log(helpText());
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg} (use --help)`);
    }
  }
  return options;
}

function helpText() {
  return `用法：
  node scripts/normalize-gif-timing.mjs --check                 只报告，不写文件
  node scripts/normalize-gif-timing.mjs --apply                 就地归一化（幂等）
  node scripts/normalize-gif-timing.mjs --apply --motion-ms 150 换个运动帧标准
  node scripts/normalize-gif-timing.mjs --apply --input <目录>

默认目录：apps/nsh-shell/assets/exercises/videos
运动帧标准：${GIF_MOTION_FRAME_MS} ms（低于这个的帧抬上来，只抬不降）
定格门槛：${GIF_HOLD_MIN_MS} ms（≥ 这个时长的帧视为停顿，原样保留）`;
}

function humanMs(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

function median(list) {
  if (list.length === 0) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** 归一化一个目录里的所有 GIF，返回统计。 */
function normalizeGifDirectory(dir, options) {
  const files = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".gif"));
  const result = {
    files: files.length,
    changedFiles: 0,
    changedFrames: 0,
    motionFrames: 0,
    holdFrames: 0,
    beforeMs: [],
    afterMs: [],
    skipped: [],
  };
  for (const name of files) {
    const file = path.join(dir, name);
    const before = readFileSync(file);
    const patch = normalizeGifTiming(before, {
      motionFrameMs: options.motionMs,
      holdMinMs: options.holdMs,
    });
    if (!patch.ok) {
      result.skipped.push(name);
      continue;
    }
    result.beforeMs.push(patch.beforeMs);
    result.afterMs.push(patch.afterMs);
    result.motionFrames += patch.motion;
    result.holdFrames += patch.holds;
    if (patch.changed === 0) {
      continue;
    }
    result.changedFiles += 1;
    result.changedFrames += patch.changed;
    if (options.apply) {
      writeFileSync(file, patch.buffer);
    }
  }
  return result;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!options.apply && !options.check) {
    throw new Error("要指定 --check 或 --apply 之一（或 --help）");
  }
  if (!Number.isFinite(options.motionMs) || options.motionMs <= 0) {
    throw new Error(`--motion-ms 必须是正数：${options.motionMs}`);
  }
  if (!Number.isFinite(options.holdMs) || options.holdMs <= options.motionMs) {
    throw new Error(`--hold-ms 必须大于 --motion-ms（${options.holdMs} <= ${options.motionMs}）`);
  }
  if (!existsSync(options.input)) {
    throw new Error(`目录不存在：${options.input}（先跑 node scripts/sync-exercise-media.mjs --all）`);
  }

  const bytes = readdirSync(options.input)
    .filter((name) => name.toLowerCase().endsWith(".gif"))
    .reduce((sum, name) => sum + statSync(path.join(options.input, name)).size, 0);
  console.log(
    `输入：${path.relative(ROOT, options.input) || options.input}（${Math.round(bytes / 1024 / 1024)} MB）`,
  );
  const result = normalizeGifDirectory(options.input, options);
  if (result.skipped.length > 0) {
    console.warn(
      `跳过（认不出的 GIF）：${result.skipped.slice(0, 5).join(", ")}${result.skipped.length > 5 ? " …" : ""}`,
    );
  }
  console.log(
    `GIF ${result.files} 个：运动帧 ${result.motionFrames} 个、定格帧 ${result.holdFrames} 个；` +
      `其中 ${result.changedFiles} 个文件需要抬高（共 ${result.changedFrames} 帧）。`,
  );
  console.log(
    `一个循环的中位时长：${humanMs(median(result.beforeMs))} → ${humanMs(median(result.afterMs))}` +
      `（运动帧标准 ${options.motionMs} ms，定格门槛 ${options.holdMs} ms）`,
  );
  if (options.apply) {
    console.log(`已就地写回 ${result.changedFiles} 个文件（像素与帧数未改，文件大小不变）。`);
  } else if (result.changedFiles > 0) {
    console.log("加 --apply 就地写回。");
  } else {
    console.log("已经都是标准节奏，没有改动。");
  }
}

try {
  main();
} catch (error) {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
}
