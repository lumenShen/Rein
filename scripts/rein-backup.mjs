#!/usr/bin/env node
// 服务端数据备份。
//
// 为什么不用 `cp server.db`：
// SQLite 在 WAL 模式下，主库文件不包含最近提交但尚未 checkpoint 的事务，直接复制会得到
// 一个「看起来完整、实际缺最后一次写入」的库——而这类损坏不会在复制时报错，只会在恢复后
// 表现为「莫名其妙少了几条事件」。`sqlite3 .backup` 走 SQLite 的在线备份 API，能拿到一致性快照。
//
// 用法：
//   node scripts/rein-backup.mjs --db <server.db> --out <目录> [--devices <devices.json>]
// 输出：
//   <目录>/rein-backup-<UTC 时间戳>/{server.db, devices.json?, manifest.json}
//   manifest.json 含 sha256、字节数、integrity_check 结果与源路径。

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const EXIT_USAGE = 2;
const EXIT_SOURCE = 3;
const EXIT_INTEGRITY = 4;
const EXIT_WRITE = 5;

function fail(code, message) {
  process.stderr.write(`rein-backup: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { db: null, out: null, devices: null };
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
      case "--db":
        args.db = next();
        break;
      case "--out":
        args.out = next();
        break;
      case "--devices":
        args.devices = next();
        break;
      case "-h":
      case "--help":
        process.stdout.write(
          "用法: node scripts/rein-backup.mjs --db <server.db> --out <目录> [--devices <devices.json>]\n",
        );
        process.exit(0);
        break;
      default:
        fail(EXIT_USAGE, `未知参数 ${flag}`);
    }
  }
  if (!args.db) fail(EXIT_USAGE, "缺少 --db");
  if (!args.out) fail(EXIT_USAGE, "缺少 --out");
  return args;
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function runSqlite(dbPath, statement) {
  // 用 stdin 传 dot command：Windows 下 `sqlite3 db ".backup 'x'"` 的引号处理在两个 shell
  // 之间不一致，stdin 是唯一稳定的方式。
  return execFileSync("sqlite3", [dbPath], {
    input: `${statement}\n`,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

function utcStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "Z");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourceDb = resolve(args.db);
  if (!existsSync(sourceDb)) fail(EXIT_SOURCE, `源库不存在：${sourceDb}`);
  if (!statSync(sourceDb).isFile()) fail(EXIT_SOURCE, `源库不是文件：${sourceDb}`);

  // 先实跑 integrity_check：备份一个已经损坏的库只会把损坏也一起复制过去，
  // 而且会让「备份成功」变成误导。
  const integrity = runSqlite(sourceDb, "PRAGMA integrity_check;");
  if (integrity !== "ok") {
    fail(EXIT_INTEGRITY, `源库完整性检查失败：${integrity.split("\n")[0]}`);
  }

  const outDir = resolve(args.out);
  const target = join(outDir, `rein-backup-${utcStamp()}`);
  try {
    mkdirSync(target, { recursive: true });
  } catch (error) {
    fail(EXIT_WRITE, `无法创建备份目录 ${target}：${error.message}`);
  }

  const dbCopy = join(target, basename(sourceDb));
  try {
    runSqlite(sourceDb, `.backup '${dbCopy.replace(/'/g, "''")}'`);
  } catch (error) {
    fail(EXIT_WRITE, `在线备份失败：${error.message}`);
  }
  if (!existsSync(dbCopy)) fail(EXIT_WRITE, "在线备份未产生文件");

  // 备份出来的库也要检查：备份期间的写入或磁盘问题可能在副本上暴露。
  const copyIntegrity = runSqlite(dbCopy, "PRAGMA integrity_check;");
  if (copyIntegrity !== "ok") {
    fail(EXIT_INTEGRITY, `备份副本完整性检查失败：${copyIntegrity.split("\n")[0]}`);
  }

  const manifest = {
    format: 1,
    created_at: new Date().toISOString(),
    source_db: sourceDb,
    db: {
      file: basename(dbCopy),
      bytes: statSync(dbCopy).size,
      sha256: sha256File(dbCopy),
      integrity_check: copyIntegrity,
    },
    devices: null,
  };

  if (args.devices) {
    const devicesPath = resolve(args.devices);
    if (existsSync(devicesPath)) {
      const devicesCopy = join(target, basename(devicesPath));
      try {
        writeFileSync(devicesCopy, readFileSync(devicesPath));
      } catch (error) {
        fail(EXIT_WRITE, `复制设备文件失败：${error.message}`);
      }
      manifest.devices = {
        file: basename(devicesCopy),
        bytes: statSync(devicesCopy).size,
        sha256: sha256File(devicesCopy),
      };
    } else {
      // 明确记录「没备份到」，而不是让 manifest 里静默缺字段——恢复时才能提示「设备表需要重建」。
      manifest.devices = { missing: true, source: devicesPath };
    }
  }

  try {
    writeFileSync(join(target, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (error) {
    fail(EXIT_WRITE, `写入 manifest 失败：${error.message}`);
  }

  process.stdout.write(
    `${JSON.stringify({ ok: true, target, db_sha256: manifest.db.sha256, db_bytes: manifest.db.bytes, integrity: copyIntegrity })}\n`,
  );
}

main();
