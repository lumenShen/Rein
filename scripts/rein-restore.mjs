#!/usr/bin/env node
// 服务端数据恢复。
//
// 三条不可省略的检查，任何一条失败都必须中止：
// 1. manifest 的 sha256 与实际文件一致——否则备份在传输/存储中被改动，恢复了也是错的；
// 2. `PRAGMA integrity_check` 为 ok——sha256 只能证明「字节没变」，不能证明「这是合法的 SQLite 库」；
// 3. 目标路径若已存在且非空，必须显式 `--force`——恢复是破坏性操作，不能默认覆盖正在运行的库。
//
// 用法：
//   node scripts/rein-restore.mjs --from <备份目录> --db <目标 server.db> [--devices <目标 devices.json>] [--force]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const EXIT_USAGE = 2;
const EXIT_MANIFEST = 3;
const EXIT_CHECKSUM = 4;
const EXIT_INTEGRITY = 5;
const EXIT_TARGET = 6;

function fail(code, message) {
  process.stderr.write(`rein-restore: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { from: null, db: null, devices: null, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        fail(EXIT_USAGE, `${flag} 需要一个值`);
      }
      i += 1;
      return value;
    };
    switch (flag) {
      case "--from":
        args.from = next();
        break;
      case "--db":
        args.db = next();
        break;
      case "--devices":
        args.devices = next();
        break;
      case "--force":
        args.force = true;
        break;
      default:
        fail(EXIT_USAGE, `未知参数 ${flag}`);
    }
  }
  if (!args.from) fail(EXIT_USAGE, "缺少 --from");
  if (!args.db) fail(EXIT_USAGE, "缺少 --db");
  return args;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const fromDir = resolve(args.from);
  const manifestPath = join(fromDir, "manifest.json");
  if (!existsSync(manifestPath)) fail(EXIT_MANIFEST, `备份目录里没有 manifest.json：${fromDir}`);

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(EXIT_MANIFEST, `manifest.json 无法解析：${error.message}`);
  }
  if (manifest?.format !== 1) fail(EXIT_MANIFEST, `不支持的备份格式：${manifest?.format}`);
  const dbMeta = manifest?.db;
  if (!dbMeta?.file || !dbMeta?.sha256) fail(EXIT_MANIFEST, "manifest 缺少 db.file / db.sha256");

  const sourceDb = join(fromDir, dbMeta.file);
  if (!existsSync(sourceDb)) fail(EXIT_CHECKSUM, `备份库文件不存在：${sourceDb}`);

  const actualHash = sha256File(sourceDb);
  if (actualHash !== dbMeta.sha256) {
    fail(EXIT_CHECKSUM, `sha256 不匹配（manifest ${dbMeta.sha256.slice(0, 16)}…，实际 ${actualHash.slice(0, 16)}…）`);
  }

  // 字节一致不等于结构合法：一个被截断的库哈希也会对，但 integrity_check 会报损坏。
  const integrity = execFileSync("sqlite3", [sourceDb], {
    input: "PRAGMA integrity_check;\n",
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
  if (integrity !== "ok") fail(EXIT_INTEGRITY, `备份库完整性检查失败：${integrity.split("\n")[0]}`);

  const targetDb = resolve(args.db);
  if (existsSync(targetDb) && statSync(targetDb).size > 0 && !args.force) {
    fail(EXIT_TARGET, `目标库已存在且非空：${targetDb}（确认要覆盖请加 --force）`);
  }

  try {
    copyFileSync(sourceDb, targetDb);
  } catch (error) {
    fail(EXIT_TARGET, `写入目标库失败：${error.message}`);
  }

  const restoreIntegrity = execFileSync("sqlite3", [targetDb], {
    input: "PRAGMA integrity_check;\n",
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
  if (restoreIntegrity !== "ok") {
    fail(EXIT_INTEGRITY, `恢复后的库完整性检查失败：${restoreIntegrity.split("\n")[0]}`);
  }

  const report = { ok: true, db: targetDb, db_sha256: actualHash, integrity: restoreIntegrity, devices: null };

  if (args.devices && manifest?.devices) {
    if (manifest.devices.missing) {
      report.devices = { restored: false, reason: "备份时设备文件不存在，需要重新配对设备" };
    } else {
      const sourceDevices = join(fromDir, manifest.devices.file);
      if (!existsSync(sourceDevices)) {
        report.devices = { restored: false, reason: "manifest 声明了设备文件但备份里没有" };
      } else {
        const devicesHash = sha256File(sourceDevices);
        if (devicesHash !== manifest.devices.sha256) {
          fail(EXIT_CHECKSUM, "设备文件 sha256 不匹配");
        }
        const targetDevices = resolve(args.devices);
        try {
          copyFileSync(sourceDevices, targetDevices);
        } catch (error) {
          fail(EXIT_TARGET, `写入设备文件失败：${error.message}`);
        }
        report.devices = { restored: true, path: targetDevices, sha256: devicesHash };
      }
    }
  }

  process.stdout.write(`${JSON.stringify(report)}\n`);
}

main();
