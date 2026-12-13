#!/usr/bin/env node
/**
 * EffiBuddy — 把动作库的演示媒体同步到壳里。
 *
 * 为什么单独一个脚本
 *   媒体（180×180 缩略图与动画 GIF）的版权属于 Gym visual，**不在** 数据集的 MIT 许可
 *   之内（见 `assets/exercises/NOTICE.txt`）。所以仓库只提交元数据与相对路径，
 *   媒体文件按需同步到本地、不进 git：
 *
 *     apps/nsh-shell/assets/exercises/images/<id>.jpg
 *     apps/nsh-shell/assets/exercises/videos/<id>.gif
 *
 *   壳里按 `asset:/assets/exercises/<相对路径>` 读取；文件在就显示，不在就留占位。
 *
 * 用法
 *   node scripts/sync-exercise-media.mjs --all              # 全部（约 131 MB）
 *   node scripts/sync-exercise-media.mjs --limit 40         # 前 40 个动作的图与 GIF
 *   node scripts/sync-exercise-media.mjs --ids 0025,0289    # 指定动作
 *   node scripts/sync-exercise-media.mjs --check            # 只检查缺多少，不下载
 *   node scripts/sync-exercise-media.mjs --input <dir>      # 从本地已有的数据集目录复制
 *                                                          #（<dir> 下有 videos/ 与 images/）
 *
 * 同步后必须保留署名：界面上每个留了媒体位的地方都写着
 *   © Gym visual — https://gymvisual.com/
 *
 * 同步时会把 GIF 的「运动帧」统一到 200 ms（定格帧不动）：上游每个循环里只有 1 秒在动
 * （10 帧 × 100 ms，一次下放 0.5 秒），另外 2 秒是定格——快到不真实。只改延时字段、不动
 * 像素，幂等。原理与实测数据见 `scripts/gif-timing.mjs`。
 *
 * 无第三方依赖，Node 18+。
 */

import { strict as assert } from 'node:assert';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { GIF_MOTION_FRAME_MS, normalizeGifTiming } from './gif-timing.mjs';

const REPO = 'hasaneyldrm/exercises-dataset';
const BRANCH = 'main';
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const SOURCE_FILE = path.join(ROOT, 'assets', 'exercises', 'exercises.json');
const DEST = path.join(ROOT, 'apps', 'nsh-shell', 'assets', 'exercises');

function parseArgs(argv) {
  const options = { all: false, check: false, limit: null, ids: null, input: null, concurrency: 8 };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--all') options.all = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--limit') options.limit = Number.parseInt(argv[++index] ?? '', 10);
    else if (arg === '--ids') options.ids = new Set((argv[++index] ?? '').split(',').map((id) => id.trim()).filter(Boolean));
    else if (arg === '--input') options.input = path.resolve(argv[++index] ?? '');
    else if (arg === '--concurrency') options.concurrency = Math.max(1, Number.parseInt(argv[++index] ?? '8', 10));
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg} (use --help)`);
  }
  return options;
}

function printHelp() {
  console.log(`用法：
  node scripts/sync-exercise-media.mjs --all             全部（约 131 MB）
  node scripts/sync-exercise-media.mjs --limit 40        前 40 个动作
  node scripts/sync-exercise-media.mjs --ids 0025,0289   指定动作
  node scripts/sync-exercise-media.mjs --check           只检查
  node scripts/sync-exercise-media.mjs --input <dir>     从本地数据集目录复制

媒体版权：© Gym visual — https://gymvisual.com/（不在 MIT 之内，见 assets/exercises/NOTICE.txt）`);
}

async function exists(file) {
  try {
    const info = await stat(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function encodePath(relative) {
  return relative.split('/').map(encodeURIComponent).join('/');
}

async function fetchTo(url, file, attempt = 0) {
  const response = await fetch(url);
  if (!response.ok) {
    if (response.status === 404) throw new Error(`404 ${url}`);
    if (attempt < 2) return fetchTo(url, file, attempt + 1);
    throw new Error(`${response.status} ${url}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes);
}

async function copyFromInput(input, relative, file) {
  const source = path.join(input, ...relative.split('/'));
  await mkdir(path.dirname(file), { recursive: true });
  await copyFile(source, file);
}

/**
 * 同步下来的 GIF 顺手把「运动帧」统一到 200 ms（定格帧不动）。
 *
 * 上游的节奏是：每个循环里只有 1 秒在动（10 帧 × 100 ms），另外 2 秒是定格——一次下放
 * 0.5 秒，快到不真实。写盘后把 < 500 ms 的帧抬到 200 ms，一次动作变 2 s、循环 ~4 s。
 * 只改延时字段、幂等，原理见 `scripts/gif-timing.mjs`。
 */
async function normalizeGifFile(file) {
  if (!file.toLowerCase().endsWith('.gif')) return 0;
  const patch = normalizeGifTiming(await readFile(file));
  if (!patch.ok || patch.changed === 0) return 0;
  await writeFile(file, patch.buffer);
  return patch.changed;
}

async function loadRecords(options) {
  const data = JSON.parse(await readFile(SOURCE_FILE, 'utf8'));
  assert.ok(Array.isArray(data) && data.length > 0, 'exercises.json 为空');
  let records = data;
  if (options.ids !== null) {
    records = records.filter((row) => options.ids.has(String(row.id)));
    const missing = [...options.ids].filter((id) => !data.some((row) => String(row.id) === id));
    assert.deepEqual(missing, [], `exercises.json 里没有这些 id：${missing.join(', ')}`);
  }
  if (options.limit !== null && Number.isFinite(options.limit)) {
    records = records.slice(0, options.limit);
  } else if (!options.all && options.ids === null) {
    throw new Error('要指定 --all / --limit / --ids 之一（或 --check）');
  }
  return records;
}

function targetsFor(record) {
  const media = [];
  if (typeof record.image === 'string' && record.image.length > 0) media.push(record.image);
  if (typeof record.gif === 'string' && record.gif.length > 0) media.push(record.gif);
  return media;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const data = JSON.parse(await readFile(SOURCE_FILE, 'utf8'));
  const all = data.flatMap((record) =>
    targetsFor(record).map((relative) => ({ id: String(record.id), relative })),
  );

  if (options.check) {
    let present = 0;
    const missing = [];
    for (const item of all) {
      if (await exists(path.join(DEST, ...item.relative.split('/')))) present += 1;
      else missing.push(item);
    }
    console.log(`媒体文件：${present}/${all.length} 已就位；缺 ${missing.length} 个。`);
    if (missing.length > 0) {
      console.log('先跑一次：node scripts/sync-exercise-media.mjs --all');
      process.exitCode = 1;
    }
    return;
  }

  const records = await loadRecords(options);
  const items = records.flatMap((record) =>
    targetsFor(record).map((relative) => ({ id: String(record.id), relative })),
  );
  console.log(
    `同步 ${records.length} 个动作的媒体（${items.length} 个文件）→ ${path.relative(ROOT, DEST)}`,
  );
  console.log('媒体版权：© Gym visual — https://gymvisual.com/');

  let done = 0;
  let skipped = 0;
  let failed = 0;
  let normalized = 0;
  const queue = [...items];

  const worker = async () => {
    for (;;) {
      const item = queue.shift();
      if (item === undefined) return;
      const file = path.join(DEST, ...item.relative.split('/'));
      try {
        if (await exists(file)) {
          skipped += 1;
        } else if (options.input !== null) {
          await copyFromInput(options.input, item.relative, file);
          normalized += await normalizeGifFile(file);
          done += 1;
        } else {
          await fetchTo(RAW_BASE + encodePath(item.relative), file);
          normalized += await normalizeGifFile(file);
          done += 1;
        }
        if ((done + skipped) % 40 === 0) {
          console.log(`  ${done + skipped}/${items.length}`);
        }
      } catch (error) {
        failed += 1;
        console.warn(`  跳过 ${item.id} ${item.relative}：${error.message}`);
      }
    }
  };

  await Promise.all(Array.from({ length: options.concurrency }, () => worker()));
  console.log(`完成：新写入 ${done}，已有 ${skipped}，失败 ${failed}。`);
  if (normalized > 0) {
    console.log(
      `其中 ${normalized} 个运动帧被抬到 ${GIF_MOTION_FRAME_MS} ms（定格帧不动），见 scripts/gif-timing.mjs。`,
    );
  } else if (done > 0) {
    console.log(`新写入的 GIF 已经是标准节奏（运动帧 ≥ ${GIF_MOTION_FRAME_MS} ms）。`);
  }
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
});
