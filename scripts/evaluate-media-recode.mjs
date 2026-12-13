#!/usr/bin/env node
/**
 * EffiBuddy — 评估「把 GIF 重编码成动画 WebP」能省多少体积。
 *
 * 用途：决定「全量离线」要不要换格式。GIF 是 87 调色板 + LZW，同样的动作演示动图
 * 用 WebP 通常能小一半以上；NSH 的 `<Image>` 会自动播放动画 GIF / WebP / APNG
 * （https://nsh.dev/docs/images-and-assets 「Animated images」），所以换了格式界面不用改。
 *
 * 做法：从 `videos/` 里等距抽 N 个样本，用 ffmpeg 的 `libwebp_anim` 转一遍，比字节数，
 * 再用中位比值推算全量。**不写回原目录**，只把结果和临时文件放在 `--out`（默认临时目录）。
 *
 * 用法
 *   node scripts/evaluate-media-recode.mjs                 # 抽 24 个，q=75
 *   node scripts/evaluate-media-recode.mjs --sample 48
 *   node scripts/evaluate-media-recode.mjs --quality 60 --keep
 *   node scripts/evaluate-media-recode.mjs --input apps/nsh-shell/assets/exercises/videos
 *
 * 前置：ffmpeg 在 PATH 里（`ffmpeg -encoders | grep libwebp_anim`）。
 *
 * 无第三方依赖（只用 child_process），Node 18+。
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_INPUT = path.join(ROOT, "apps", "nsh-shell", "assets", "exercises", "videos");

function parseArgs(argv) {
  const options = {
    sample: 24,
    quality: 75,
    input: DEFAULT_INPUT,
    out: null,
    keep: false,
    ffmpeg: process.env.FFMPEG ?? "ffmpeg",
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--sample") options.sample = Math.max(1, Number.parseInt(argv[++index] ?? "24", 10));
    else if (arg === "--quality") options.quality = Math.min(100, Math.max(0, Number.parseInt(argv[++index] ?? "75", 10)));
    else if (arg === "--input") options.input = path.resolve(argv[++index] ?? "");
    else if (arg === "--out") options.out = path.resolve(argv[++index] ?? "");
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--ffmpeg") options.ffmpeg = argv[++index] ?? "ffmpeg";
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${arg} (use --help)`);
  }
  return options;
}

function printHelp() {
  console.log(`用法：
  node scripts/evaluate-media-recode.mjs [--sample 24] [--quality 75] [--keep]
                                        [--input <videos 目录>] [--out <临时目录>] [--ffmpeg ffmpeg]

样本按目录顺序等距抽取；输出动画 WebP（libwebp_anim），只报告体积，不改原文件。`);
}

function human(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function hasEncoder(ffmpeg) {
  const result = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (result.error) return { ok: false, reason: `找不到 ${ffmpeg}：${result.error.message}` };
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (!text.includes("libwebp_anim")) {
    return { ok: false, reason: `${ffmpeg} 没有 libwebp_anim 编码器（需要带 WebP 动画支持的构建）` };
  }
  return { ok: true };
}

/** 等距抽样：覆盖整个目录，而不是只看前 N 个。 */
function sampleEvenly(files, count) {
  if (files.length <= count) return files.map((file, index) => ({ file, index }));
  const step = files.length / count;
  const picked = [];
  for (let i = 0; i < count; i += 1) {
    const index = Math.min(files.length - 1, Math.floor(i * step));
    picked.push({ file: files[index], index });
  }
  return picked;
}

function convert(ffmpeg, source, target, quality) {
  const args = [
    "-y",
    "-loglevel", "error",
    "-i", source,
    "-c:v", "libwebp_anim",
    "-lossless", "0",
    "-q:v", String(quality),
    "-loop", "0",
    "-an",
    target,
  ];
  const result = spawnSync(ffmpeg, args, { encoding: "utf8" });
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) throw new Error(`ffmpeg 失败（${path.basename(source)}）：${(result.stderr ?? "").trim()}`);
  return statSync(target).size;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!existsSync(options.input)) {
    throw new Error(`输入目录不存在：${options.input}（先跑 node scripts/sync-exercise-media.mjs --all）`);
  }
  const encoder = hasEncoder(options.ffmpeg);
  if (!encoder.ok) throw new Error(encoder.reason);

  const all = readdirSync(options.input)
    .filter((name) => name.toLowerCase().endsWith(".gif"))
    .sort();
  if (all.length === 0) throw new Error(`${options.input} 里没有 .gif`);
  const totalBytes = all.reduce((sum, name) => sum + statSync(path.join(options.input, name)).size, 0);

  const outDir = options.out ?? path.join(os.tmpdir(), "rein-media-recode");
  mkdirSync(outDir, { recursive: true });

  const picked = sampleEvenly(all, options.sample);
  console.log(`样本：${picked.length}/${all.length} 个 GIF（q=${options.quality}）`);
  console.log(`原目录合计：${human(totalBytes)}`);

  const rows = [];
  for (const { file } of picked) {
    const source = path.join(options.input, file);
    const before = statSync(source).size;
    const target = path.join(outDir, `${path.basename(file, ".gif")}.webp`);
    try {
      const after = convert(options.ffmpeg, source, target, options.quality);
      rows.push({ file, before, after });
      console.log(`  ${file}  ${human(before)} → ${human(after)}  (${(after / before * 100).toFixed(0)}%)`);
    } catch (error) {
      console.warn(`  跳过 ${file}：${error.message}`);
    }
  }

  if (rows.length === 0) throw new Error("没有一个样本转换成功");

  const ratio = rows.reduce((sum, row) => sum + row.after / row.before, 0) / rows.length;
  const beforeTotal = rows.reduce((sum, row) => sum + row.before, 0);
  const afterTotal = rows.reduce((sum, row) => sum + row.after, 0);
  const projected = Math.round(totalBytes * ratio);

  console.log("");
  console.log(`样本合计：${human(beforeTotal)} → ${human(afterTotal)}（${(afterTotal / beforeTotal * 100).toFixed(0)}%）`);
  console.log(`全量推算：${human(totalBytes)} → 约 ${human(projected)}（省 ${human(totalBytes - projected)}）`);

  if (!options.keep) {
    rmSync(outDir, { recursive: true, force: true });
  } else {
    console.log(`样本文件留在：${outDir}`);
  }
  console.log("注意：换格式后要同时改 `scripts/sync-exercise-media.mjs` 与动作库数据的 gif 字段；界面不用改。");
}

try {
  main();
} catch (error) {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
}
