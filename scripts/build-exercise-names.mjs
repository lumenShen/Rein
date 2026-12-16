#!/usr/bin/env node
/**
 * EffiBuddy — 把人工校订的中文动作名合并进壳的动作库。
 *
 * 输入
 *   assets/exercises/exercises.json   上游动作元数据（id / name_en / body_part / ...）
 *   assets/exercises/names-zh.json    人工校订的中文名 { "<id>": "<中文名>" }
 *
 * 输出
 *   apps/nsh-shell/src/data/exercises.ts
 *     - name      中文名（来自 names-zh.json）
 *     - name_en   上游英文原名（保留，供搜索与副标题使用）
 *     - part/target/equipment/secondary 原样保留
 *
 * 设计要点
 *   - 只覆盖 `name`，`name_en` 永远保存上游英文原名：脚本可以重复运行，
 *     不会出现「第二天把中文名当成英文原名」的二义性。
 *   - 写文件前做全量校验（id 集合、空值、前后空白、拉丁字母），任一失败即报错退出，
 *     不会写出半成品。
 *   - `--check` 只校验并比较，不落盘；适合放进 CI 防止手改生成物。
 *
 * 用法
 *   node scripts/build-exercise-names.mjs
 *   node scripts/build-exercise-names.mjs --check
 *
 * 无第三方依赖，Node 18+。
 */

import { strict as assert } from 'node:assert';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const SOURCE_FILE = path.join(ROOT, 'assets', 'exercises', 'exercises.json');
const NAMES_FILE = path.join(ROOT, 'assets', 'exercises', 'names-zh.json');
const OUT_FILE = path.join(ROOT, 'apps', 'nsh-shell', 'src', 'data', 'exercises.ts');
const OUT_INSTRUCTIONS_FILE = path.join(ROOT, 'apps', 'nsh-shell', 'src', 'data', 'exerciseInstructions.ts');

const EXPECTED_COUNT = 1324;

/**
 * 允许出现在中文名里的拉丁字母片段（约定俗成的器械 / 动作代号）。
 * EZ  = EZ 杠（曲杆）
 * V   = V 字两头起、V 杆、V 字坐
 * Y   = Y 字举
 * T   = T 字举、T 杆
 * W   = W 字推举
 * L   = L 字支撑、L 字引体
 * JM  = JM 卧推（以 JM Blakley 命名的窄距卧推，中文力量圈沿用）
 */
const ALLOWED_LATIN = ['JM', 'EZ', 'V', 'Y', 'T', 'W', 'L'];
const LATIN_RE = /[A-Za-z]/;

const HEADER = `// 动作库（生成文件，勿手改）。
//
// 数据来源：https://github.com/hasaneyldrm/exercises-dataset
//   - 动作元数据：MIT License, Copyright (c) 2026 Hasan Emir Yildirim
//   - 媒体（GIF/缩略图）：(c) Gym visual, https://gymvisual.com/ —— **本文件不含任何媒体**
//
// 由 scripts/build-exercise-names.mjs 生成：
//   name         中文名，来自人工校订的 assets/exercises/names-zh.json（1324/1324 全覆盖）
//   name_en      上游英文原名，保留给搜索与副标题
//   instructions 上游的中文动作说明（沉浸页的「动作详情与描述」）
//   gif          上游动画相对路径（videos/…）；**仓库里没有这些文件**，界面只能留位并标注版权
//   image        上游 180×180 缩略图相对路径（images/…）；同样不在仓库里
// 只抽取 id/name/name_en/body_part/target/equipment/secondary/gif/image。
// 长段动作说明拆到 exerciseInstructions.ts（启动期不解析该模块，见文件头注释）。

export interface LibraryExercise {
  readonly id: string;
  readonly name: string;
  readonly name_en: string;
  readonly part: string;
  readonly target: string;
  readonly equipment: string;
  readonly secondary: readonly string[];
  readonly gif: string;
  readonly image: string;
}

`;

const INSTRUCTIONS_HEADER = `// 动作说明（生成文件，勿手改）。
//
// 从动作库拆出来：启动时只需要 id/名称/部位/器械做索引与筛选，长段中文说明只在打开
// 「动作详情与描述」时才用到。原先把它们和索引塞在同一个 820KB 字面量里，冷启动要
// 解析并分配全部字符串；现在单独成模块，由界面在第一次打开详情时动态 import()。
//
// 数据来源：https://github.com/hasaneyldrm/exercises-dataset（MIT）。
// 由 scripts/build-exercise-names.mjs 生成：{ [动作 id]: 中文步骤[] }。

export const EXERCISE_INSTRUCTIONS: Readonly<Record<string, readonly string[]>> = `;

function parseArgs(argv) {
  const options = { check: false, help: false };
  for (const arg of argv) {
    if (arg === '--check') options.check = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg} (use --help)`);
  }
  return options;
}

function printHelp() {
  console.log(`用法：
  node scripts/build-exercise-names.mjs           合并中文名并写入 exercises.ts
  node scripts/build-exercise-names.mjs --check   只校验，不写文件（有差异时退出码 1）
  node scripts/build-exercise-names.mjs --help    显示帮助

输入：
  assets/exercises/exercises.json   上游动作元数据
  assets/exercises/names-zh.json    人工校订中文名 { id: 中文名 }`);
}

/** 从现有的 exercises.ts 里取回 EXERCISE_LIBRARY 字面量（保留已有字段与顺序）。 */
async function readExistingLibrary() {
  const text = await readFile(OUT_FILE, 'utf8');
  const anchor = text.indexOf('export const EXERCISE_LIBRARY');
  assert.ok(anchor >= 0, 'exercises.ts 缺少 EXERCISE_LIBRARY 定义');
  const assign = text.indexOf('=', anchor);
  const start = text.indexOf('[', assign);
  const end = text.lastIndexOf('];');
  assert.ok(assign >= 0 && start >= 0 && end > start, 'exercises.ts 里的 EXERCISE_LIBRARY 不是数组字面量');
  const literal = text.slice(start, end + 1);
  const library = JSON.parse(literal);
  assert.ok(Array.isArray(library), 'EXERCISE_LIBRARY 必须是数组');
  return library;
}

function stripAllowedLatin(value) {
  let rest = value;
  for (const token of ALLOWED_LATIN) rest = rest.split(token).join('');
  return rest;
}

function duplicateGroups(entries) {
  const byName = new Map();
  for (const entry of entries) {
    const list = byName.get(entry.name) ?? [];
    list.push(entry.id);
    byName.set(entry.name, list);
  }
  return [...byName.entries()].filter(([, ids]) => ids.length > 1);
}

function verify({ library, names, source }) {
  const sourceIds = new Set(source.map((row) => row.id));
  const libraryIds = new Set(library.map((row) => row.id));
  const nameIds = new Set(Object.keys(names));

  assert.equal(library.length, EXPECTED_COUNT, `动作库条数应为 ${EXPECTED_COUNT}，实际 ${library.length}`);
  assert.equal(source.length, EXPECTED_COUNT, `上游条数应为 ${EXPECTED_COUNT}，实际 ${source.length}`);
  assert.equal(nameIds.size, EXPECTED_COUNT, `names-zh.json 应有 ${EXPECTED_COUNT} 个 id，实际 ${nameIds.size}`);
  assert.equal(libraryIds.size, EXPECTED_COUNT, `动作库 id 应唯一，实际 ${libraryIds.size} 个`);
  assert.equal(sourceIds.size, EXPECTED_COUNT, `上游 id 应唯一，实际 ${sourceIds.size} 个`);

  for (const id of sourceIds) {
    assert.ok(nameIds.has(id), `names-zh.json 缺少 id ${id}`);
    assert.ok(libraryIds.has(id), `动作库缺少 id ${id}`);
  }
  for (const id of nameIds) assert.ok(sourceIds.has(id), `names-zh.json 出现未知 id ${id}`);

  const bad = [];
  for (const row of library) {
    const zh = names[row.id];
    assert.equal(typeof zh, 'string', `${row.id}: 中文名必须是字符串`);
    assert.ok(zh.length > 0, `${row.id}: 中文名不能为空`);
    assert.equal(zh, zh.trim(), `${row.id}: 中文名前后不能有空白`);
    assert.ok(!/\s/.test(zh), `${row.id}: 中文名不能含空白字符`);
    const rest = stripAllowedLatin(zh);
    if (LATIN_RE.test(rest)) bad.push(`${row.id} ${zh}`);
    assert.ok(row.name_en.length > 0, `${row.id}: name_en 不能为空`);
    assert.ok(!/[\u4e00-\u9fa5]/.test(row.name_en), `${row.id}: name_en 必须是英文原名（当前：${row.name_en}）`);
  }
  assert.deepEqual(bad, [], `以下中文名含未登记的拉丁字母：\n  ${bad.join('\n  ')}`);

  const duplicates = duplicateGroups(library);
  const stats = {
    total: library.length,
    latin: bad.length,
    duplicateGroups: duplicates.length,
    duplicateIds: duplicates.reduce((sum, [, ids]) => sum + ids.length, 0),
  };
  return { stats, duplicates };
}

function render(library) {
  return `${HEADER}\nexport const EXERCISE_LIBRARY: readonly LibraryExercise[] = ${JSON.stringify(library)};\n`;
}

function renderInstructions(byId) {
  return `${INSTRUCTIONS_HEADER}${JSON.stringify(byId)};\n`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const [sourceText, namesText, library] = await Promise.all([
    readFile(SOURCE_FILE, 'utf8'),
    readFile(NAMES_FILE, 'utf8'),
    readExistingLibrary(),
  ]);
  const source = JSON.parse(sourceText);
  const names = JSON.parse(namesText);

  // 把中文名并进动作库：英文原名一律以 name_en 为准（首次运行时来自 name）。
  const sourceById = new Map(source.map((row) => [row.id, row]));
  const instructionsById = {};
  const merged = library.map((row) => {
    const nameEn = typeof row.name_en === 'string' && row.name_en.length > 0 ? row.name_en : row.name;
    assert.ok(/^[a-z0-9]/i.test(nameEn), `${row.id}: 取不到英文原名`);
    const upstream = sourceById.get(row.id);
    assert.ok(upstream, `${row.id}: 上游 exercises.json 缺少这一条`);
    const instructions = Array.isArray(upstream.instructions_zh) ? upstream.instructions_zh : [];
    assert.ok(
      instructions.every((line) => typeof line === 'string' && line.length > 0),
      `${row.id}: instructions_zh 里有空行或非字符串`,
    );
    // 长段动作说明不进索引（启动期不解析）；单独成表，由界面按需 import()。
    instructionsById[row.id] = instructions;
    return {
      id: row.id,
      name: names[row.id],
      name_en: nameEn,
      part: row.part,
      target: row.target,
      equipment: row.equipment,
      secondary: row.secondary,
      gif: typeof upstream.gif === 'string' ? upstream.gif : '',
      image: typeof upstream.image === 'string' ? upstream.image : '',
    };
  });

  const { stats, duplicates } = verify({ library: merged, names, source });
  const output = render(merged);
  const instructionsOutput = renderInstructions(instructionsById);

  console.log('=== 校验 ===');
  console.log(`动作条数          : ${stats.total}`);
  console.log(`中文名覆盖        : ${Object.keys(names).length}/${stats.total}`);
  console.log(`id 集合           : 与上游 exercises.json 完全一致`);
  console.log(`空值/前后空白     : 0`);
  console.log(`非法拉丁字母      : ${stats.latin}（允许：${ALLOWED_LATIN.join(' / ')}）`);
  console.log(`重复中文名        : ${stats.duplicateGroups} 组，涉及 ${stats.duplicateIds} 个 id`);

  if (duplicates.length > 0) {
    console.log('\n=== 重复中文名（数据集同义动作 / 版本差异，非译错） ===');
    for (const [name, ids] of duplicates) {
      const labels = ids.map((id) => {
        const row = merged.find((entry) => entry.id === id);
        return `${id}(${row.name_en})`;
      });
      console.log(`- ${name} <= ${labels.join(' | ')}`);
    }
  }

  console.log('\n=== 抽样 20 条 ===');
  const step = Math.max(1, Math.floor(merged.length / 20));
  for (let i = 0, shown = 0; i < merged.length && shown < 20; i += step, shown += 1) {
    const row = merged[i];
    console.log(`${row.id}\t${row.name_en}\t${row.name}`);
  }

  if (options.check) {
    let stale = false;
    if ((await readFile(OUT_FILE, 'utf8')) !== output) {
      console.error('\n[check] exercises.ts 与生成结果不一致，请运行 node scripts/build-exercise-names.mjs');
      stale = true;
    }
    if ((await readFile(OUT_INSTRUCTIONS_FILE, 'utf8')) !== instructionsOutput) {
      console.error('\n[check] exerciseInstructions.ts 与生成结果不一致，请运行 node scripts/build-exercise-names.mjs');
      stale = true;
    }
    if (stale) {
      process.exitCode = 1;
      return;
    }
    console.log('\n[check] exercises.ts 与 exerciseInstructions.ts 已是最新。');
    return;
  }

  for (const [file, content] of [
    [OUT_FILE, output],
    [OUT_INSTRUCTIONS_FILE, instructionsOutput],
  ]) {
    const tempFile = `${file}.tmp`;
    await writeFile(tempFile, content, 'utf8');
    await rename(tempFile, file);
    // 重新读回磁盘，确认写出的就是刚刚校验过的那份文件。
    const onDisk = await readFile(file, 'utf8');
    assert.equal(onDisk, content, `写出的文件与内存内容不一致：${file}`);
  }
  const reParsed = await readExistingLibrary();
  assert.equal(reParsed.length, EXPECTED_COUNT, '写回后条数不符');
  assert.equal(reParsed[0].name, names[reParsed[0].id], '写回后第一条中文名不符');
  const writtenInstructions = await readFile(OUT_INSTRUCTIONS_FILE, 'utf8');
  const instructionsLiteral = writtenInstructions.slice(writtenInstructions.indexOf('= {') + 2).replace(/;\s*$/, '');
  assert.equal(Object.keys(JSON.parse(instructionsLiteral)).length, EXPECTED_COUNT, '写回后动作说明条数不符');
  console.log(`\n已写入 ${path.relative(ROOT, OUT_FILE).split(path.sep).join('/')}`);
  console.log(`已写入 ${path.relative(ROOT, OUT_INSTRUCTIONS_FILE).split(path.sep).join('/')}`);
}

main().catch((error) => {
  console.error(`\n[error] ${error.stack || error.message}`);
  process.exitCode = 1;
});
