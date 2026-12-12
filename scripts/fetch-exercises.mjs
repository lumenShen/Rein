#!/usr/bin/env node
/**
 * EffiBuddy — build assets/exercises/exercises.json from the public
 * "exercises-dataset" repository.
 *
 * Data source
 *   Repository : https://github.com/hasaneyldrm/exercises-dataset
 *   Upstream   : data/exercises.json  (JSON array, 1,324 records)
 *   Structure  : data/exercises.json + data/exercises.schema.json,
 *                images/ (180x180 thumbnails), videos/ (animated GIFs)
 *   Docs       : https://github.com/hasaneyldrm/exercises-dataset#data-schema
 *
 * What this script downloads
 *   ONLY the metadata JSON. It never downloads GIFs, JPEGs or any other
 *   binary media. Media paths from the upstream record (`gif_url`, `image`)
 *   are kept as relative path strings (e.g. "videos/0001-2gPfomN.gif") so a
 *   client can fetch them later from the upstream repository if it has the
 *   right to do so.
 *
 * License of the DATA (names, categories, body parts, equipment, targets,
 * muscle groups, instructions and their translations)
 *   MIT License — Copyright (c) 2026 Hasan Emir Yıldırım
 *   https://github.com/hasaneyldrm/exercises-dataset/blob/main/LICENSE
 *   The MIT copyright notice and permission notice are reproduced in
 *   assets/exercises/NOTICE.txt, which this script writes next to the JSON.
 *
 * License of the MEDIA (thumbnails and animation GIFs) — NOT MIT
 *   The media is © Gym visual — https://gymvisual.com/
 *   It is redistributed upstream with the rights holder's written permission
 *   and is governed by Gym visual's Terms & Conditions of Use:
 *   https://gymvisual.com/content/3-terms-and-conditions-of-use
 *   Every use of the referenced media must retain the attribution
 *   "© Gym visual — https://gymvisual.com/" and respect the 180x180 limit.
 *   This repository only stores relative media paths, never the media
 *   itself; cloning the upstream repo is not a media license.
 *
 * Usage
 *   node scripts/fetch-exercises.mjs
 *   node scripts/fetch-exercises.mjs --input path/to/exercises.json
 *   GITHUB_TOKEN=... node scripts/fetch-exercises.mjs   # avoids API rate limits
 *
 * No third-party dependencies; requires Node 18+ (global fetch).
 */

import { strict as assert } from 'node:assert';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO = 'hasaneyldrm/exercises-dataset';
const BRANCH = 'main';
const DEFAULT_DATA_PATH = 'data/exercises.json';
const RAW_BASE = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/`;
const API_TREE = `https://api.github.com/repos/${REPO}/git/trees/${BRANCH}?recursive=1`;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const OUT_DIR = path.join(ROOT, 'assets', 'exercises');
const OUT_FILE = path.join(OUT_DIR, 'exercises.json');
const NOTICE_FILE = path.join(OUT_DIR, 'NOTICE.txt');
const MAX_BYTES = 3 * 1024 * 1024; // hard budget for the generated asset

const MEDIA_ATTRIBUTION = '© Gym visual — https://gymvisual.com/';
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

const REQUIRED_FIELDS = [
  'id',
  'name_zh',
  'name_en',
  'body_part',
  'target',
  'secondary',
  'equipment',
  'instructions_zh',
  'gif',
];

const OPTIONAL_FIELDS = ['image', 'muscle_group', 'attribution'];

const MIT_TEXT = `MIT License

Copyright (c) 2026 Hasan Emir Yıldırım

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation and data files (the "Software"),
to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function parseArgs(argv) {
  const options = { input: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--input') {
      const value = argv[i + 1];
      if (!value) throw new Error('--input requires a file path');
      options.input = path.resolve(process.cwd(), value);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg} (use --help)`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/fetch-exercises.mjs [--input <exercises.json>]

Downloads metadata from ${REPO} (never GIF/images), normalizes it and writes:
  assets/exercises/exercises.json
  assets/exercises/NOTICE.txt

Options:
  --input <file>  Normalize a local copy of the upstream data/exercises.json
                  instead of downloading it (useful offline / in CI).
  -h, --help      Show this help.

Environment:
  GITHUB_TOKEN    Optional token used only for GitHub API discovery.`);
}

function authHeaders() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchWithRetry(url, { accept = 'application/json', timeoutMs = 120_000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          Accept: accept,
          'User-Agent': 'effibuddy-exercises-fetcher',
          ...authHeaders(),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const body = (await response.text()).slice(0, 300).replace(/\s+/g, ' ');
        throw new Error(`HTTP ${response.status} ${response.statusText} for ${url} :: ${body}`);
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      }
    }
  }
  throw lastError;
}

async function fetchJson(url) {
  const response = await fetchWithRetry(url);
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Upstream response is not valid JSON (${url}): ${error.message}`);
  }
}

/**
 * Discover the real metadata path through the GitHub tree API. If the API is
 * rate-limited/unavailable, fall back to the documented default path. The
 * fallback is still verified by the normal HTTP status check on download.
 */
async function discoverDataPath() {
  try {
    const tree = await fetchJson(API_TREE);
    assert.ok(Array.isArray(tree.tree), 'unexpected GitHub tree response');
    const jsonBlobs = tree.tree.filter(
      (entry) =>
        entry.type === 'blob' &&
        /\.json$/i.test(entry.path) &&
        !/schema|package|tsconfig|lock/i.test(entry.path),
    );
    const exact = jsonBlobs.find((entry) => entry.path === DEFAULT_DATA_PATH);
    const chosen =
      exact ??
      jsonBlobs
        .filter((entry) => /(^|\/)exercises[^/]*\.json$/i.test(entry.path))
        .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];

    if (chosen) {
      console.log(`[source] discovered ${chosen.path} (${chosen.size ?? '?'} bytes) via GitHub API`);
      return chosen.path;
    }
    console.warn('[source] GitHub tree contained no exercise JSON; using default path');
  } catch (error) {
    console.warn(`[source] GitHub API discovery failed (${error.message.split('\n')[0]}); using default path`);
  }
  return DEFAULT_DATA_PATH;
}

async function loadSource(inputPath) {
  if (inputPath) {
    console.log(`[source] local file ${inputPath}`);
    const text = await readFile(inputPath, 'utf8');
    return { raw: JSON.parse(text), path: inputPath, bytes: Buffer.byteLength(text) };
  }

  const dataPath = await discoverDataPath();
  const url = RAW_BASE + dataPath.split('/').map(encodeURIComponent).join('/');
  console.log(`[source] downloading metadata only: ${url}`);
  const response = await fetchWithRetry(url, { accept: 'application/json' });
  const text = await response.text();
  console.log(`[source] downloaded ${Buffer.byteLength(text)} bytes (no media binaries)`);
  return { raw: JSON.parse(text), path: dataPath, bytes: Buffer.byteLength(text) };
}

function asString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function asStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim());
}

function firstString(...values) {
  for (const value of values) {
    const text = asString(value);
    if (text !== null) return text;
  }
  return null;
}

function pickNames(raw) {
  const zh = firstString(raw?.name_zh, raw?.names?.zh, raw?.name?.zh);
  const en = firstString(raw?.name_en, raw?.names?.en, raw?.name?.en, raw?.name);
  const nameEn = en ?? zh;
  const nameZh = zh ?? nameEn;
  assert.ok(nameEn, 'record has no usable name');
  return { nameZh, nameEn };
}

function pickSteps(raw) {
  const steps = asStringArray(raw?.instruction_steps?.zh);
  if (steps.length > 0) return steps;

  const text = asString(raw?.instructions?.zh);
  if (!text) return [];
  // Do not invent step boundaries: only split on explicit line breaks.
  return text
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function relativeMediaPath(value, kind) {
  const text = asString(value);
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null; // URL, not a repo-relative path
  if (/^[\\/]/.test(text) || /^[a-z]:[\\/]/i.test(text)) return null; // absolute path
  const normalized = text.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.split('/').includes('..')) return null;
  if (kind === 'gif' && !/\.gif$/i.test(normalized)) return null;
  if (kind === 'image' && !/\.(jpe?g|png|webp)$/i.test(normalized)) return null;
  return normalized;
}

function normalizeRecord(raw, index) {
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw), `record #${index} is not an object`);
  const { nameZh, nameEn } = pickNames(raw);
  return {
    id: asString(raw.id),
    name_zh: nameZh,
    name_en: nameEn,
    body_part: firstString(raw.body_part, raw.category),
    target: firstString(raw.target),
    secondary: asStringArray(raw.secondary_muscles ?? raw.secondary),
    equipment: firstString(raw.equipment),
    instructions_zh: pickSteps(raw),
    gif: relativeMediaPath(raw.gif_url ?? raw.gif, 'gif'),
    image: relativeMediaPath(raw.image, 'image'),
    muscle_group: firstString(raw.muscle_group),
    attribution: firstString(raw.attribution) ?? MEDIA_ATTRIBUTION,
  };
}

function stripOptionalFields(record) {
  const copy = { ...record };
  for (const field of OPTIONAL_FIELDS) delete copy[field];
  return copy;
}

function validateRecords(records) {
  assert.ok(Array.isArray(records), 'top-level JSON must be an array');
  assert.ok(records.length > 0, 'dataset is empty');

  const ids = new Set();
  let chineseNames = 0;
  let chineseInstructions = 0;
  let gifCount = 0;

  records.forEach((record, index) => {
    const label = `record #${index} (${record?.id ?? 'no id'})`;
    for (const field of REQUIRED_FIELDS) {
      assert.ok(Object.hasOwn(record, field), `${label}: missing required field "${field}"`);
    }
    assert.ok(typeof record.id === 'string' && /^\d{4}$/.test(record.id), `${label}: id must be 4 digits`);
    assert.ok(!ids.has(record.id), `${label}: duplicate id ${record.id}`);
    ids.add(record.id);

    assert.ok(typeof record.name_en === 'string' && record.name_en.length > 0, `${label}: empty name_en`);
    assert.ok(typeof record.name_zh === 'string' && record.name_zh.length > 0, `${label}: empty name_zh`);
    assert.ok(record.body_part === null || typeof record.body_part === 'string', `${label}: bad body_part`);
    assert.ok(record.target === null || typeof record.target === 'string', `${label}: bad target`);
    assert.ok(Array.isArray(record.secondary), `${label}: secondary must be an array`);
    assert.ok(record.secondary.every((item) => typeof item === 'string'), `${label}: secondary must be strings`);
    assert.ok(record.equipment === null || typeof record.equipment === 'string', `${label}: bad equipment`);
    assert.ok(Array.isArray(record.instructions_zh), `${label}: instructions_zh must be an array`);
    assert.ok(
      record.instructions_zh.every((step) => typeof step === 'string' && step.length > 0),
      `${label}: instructions_zh must be non-empty strings`,
    );
    assert.ok(record.gif === null || typeof record.gif === 'string', `${label}: bad gif`);
    if (typeof record.gif === 'string') {
      assert.ok(/^videos\/.+\.gif$/i.test(record.gif), `${label}: gif must be a relative videos/*.gif path`);
      assert.ok(!/^[a-z]+:|^[\\/]/.test(record.gif), `${label}: gif must not be an absolute/remote path`);
    }
    if (record.image !== null && record.image !== undefined) {
      assert.equal(typeof record.image, 'string', `${label}: bad image path`);
    }

    if (CJK_RE.test(record.name_zh)) chineseNames += 1;
    if (record.instructions_zh.some((step) => CJK_RE.test(step))) chineseInstructions += 1;
    if (record.gif !== null) gifCount += 1;
  });

  return { count: records.length, uniqueIds: ids.size, chineseNames, chineseInstructions, gifCount };
}

function distribution(records, field) {
  const counts = new Map();
  for (const record of records) {
    const key = record[field] ?? '(null)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function formatBytes(bytes) {
  return `${bytes} bytes (${(bytes / 1024 / 1024).toFixed(2)} MiB)`;
}

function buildNotice(sourcePath, count) {
  return `EffiBuddy exercise metadata asset
=================================

Source repository : https://github.com/${REPO}
Upstream file     : ${sourcePath}
Generator         : scripts/fetch-exercises.mjs
Records           : ${count}
Media binaries    : none downloaded or stored (relative paths only)

DATA LICENSE — MIT
------------------
The exercise data (names, categories, body parts, equipment, targets, muscle
groups, instructions and translations) is released under the MIT License:

${MIT_TEXT}

MEDIA EXCEPTION — NOT COVERED BY MIT
------------------------------------
The upstream repository also distributes 180x180 thumbnails (images/) and
animation GIFs (videos/). That media is © Gym visual — https://gymvisual.com/
and is NOT covered by the MIT license above. It is included upstream with the
rights holder's written permission and is governed by Gym visual's Terms &
Conditions of Use:
  https://gymvisual.com/content/3-terms-and-conditions-of-use

This asset contains no media binaries, only relative media paths. Any use of
the referenced media must retain the attribution
  © Gym visual — https://gymvisual.com/
and respect Gym visual's terms. Cloning the upstream repository does not grant
a media license.
`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const source = await loadSource(options.input);
  assert.ok(Array.isArray(source.raw), 'upstream exercises JSON must be an array');
  console.log(`[source] upstream records: ${source.raw.length} (${formatBytes(source.bytes)})`);

  let records = source.raw.map(normalizeRecord);

  let serialized = JSON.stringify(records, null, 2) + '\n';
  if (Buffer.byteLength(serialized) > MAX_BYTES) {
    console.warn('[budget] over 3 MiB, dropping optional fields: ' + OPTIONAL_FIELDS.join(', '));
    records = records.map(stripOptionalFields);
    serialized = JSON.stringify(records, null, 2) + '\n';
  }
  if (Buffer.byteLength(serialized) > MAX_BYTES) {
    console.warn('[budget] still over 3 MiB, writing compact JSON');
    serialized = JSON.stringify(records) + '\n';
  }
  assert.ok(
    Buffer.byteLength(serialized) <= MAX_BYTES,
    `generated asset is ${formatBytes(Buffer.byteLength(serialized))}, budget is ${formatBytes(MAX_BYTES)}`,
  );

  const stats = validateRecords(records);
  assert.equal(stats.uniqueIds, stats.count, 'ids must be unique');

  await mkdir(OUT_DIR, { recursive: true });
  const tempFile = `${OUT_FILE}.tmp`;
  await writeFile(tempFile, serialized, 'utf8');
  await rename(tempFile, OUT_FILE);
  const noticeSourcePath = path.isAbsolute(source.path) ? DEFAULT_DATA_PATH : source.path;
  await writeFile(NOTICE_FILE, buildNotice(noticeSourcePath, records.length), 'utf8');

  // Re-read from disk: proves the asset we ship is valid JSON and matches.
  const onDiskText = await readFile(OUT_FILE, 'utf8');
  const onDisk = JSON.parse(onDiskText);
  assert.equal(onDisk.length, records.length, 'written asset length mismatch');
  validateRecords(onDisk);

  const mediaFiles = (await readdir(OUT_DIR, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /\.(gif|jpe?g|png|webp|mp4|mov)$/i.test(entry.name),
  );
  assert.equal(mediaFiles.length, 0, 'output directory must not contain media binaries');
  const fileSize = (await stat(OUT_FILE)).size;

  console.log('\n=== Verification ===');
  console.log(`Records           : ${stats.count}`);
  console.log(`Unique ids        : ${stats.uniqueIds}`);
  console.log(`File              : ${path.relative(ROOT, OUT_FILE)}`);
  console.log(`File size         : ${formatBytes(fileSize)} (budget ${formatBytes(MAX_BYTES)})`);
  console.log(
    `Chinese names     : ${stats.chineseNames}/${stats.count} (${((stats.chineseNames / stats.count) * 100).toFixed(1)}%)`,
  );
  console.log(
    `Chinese steps     : ${stats.chineseInstructions}/${stats.count} (${((stats.chineseInstructions / stats.count) * 100).toFixed(1)}%)`,
  );
  console.log(`Relative GIF paths: ${stats.gifCount}/${stats.count}`);
  console.log(`JSON parse        : OK (re-read from disk)`);
  console.log('Body parts        : ' + distribution(records, 'body_part').map(([k, v]) => `${k}=${v}`).join(', '));
  console.log(
    `Equipments        : ${distribution(records, 'equipment').length} distinct values, top 5 ` +
      distribution(records, 'equipment')
        .slice(0, 5)
        .map(([k, v]) => `${k}=${v}`)
        .join(', '),
  );
  console.log(`Notice            : ${path.relative(ROOT, NOTICE_FILE)}`);

  console.log('\n=== Samples ===');
  const sampleIndexes = [...new Set([0, Math.floor(records.length / 2), records.length - 1])];
  for (const index of sampleIndexes) {
    console.log(`\n--- record #${index + 1} / ${records.length} ---`);
    console.log(JSON.stringify(records[index], null, 2));
  }
}

main().catch((error) => {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
});
