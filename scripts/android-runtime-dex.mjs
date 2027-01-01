#!/usr/bin/env node
/**
 * Rebuild NSH's Android Java runtime (`classes.dex`) from the vendored Java sources and
 * write it into a packaged APK, then re-sign it.
 *
 * Why this exists: `nsh package` bundles its prebuilt `classes.dex`, so edits under
 * `vendor/nsh-platform-android/java/` otherwise never reach the APK (unlike Rust changes,
 * which are compiled into `libnsh.so`). This module compiles those exact Java sources with
 * `javac` + `d8` and swaps the single entry in-place at the archive level.
 *
 * Raw compressed bytes of untouched entries are copied verbatim (no decompression or
 * re-deflation), stored entries keep 4-byte / page alignment, old v1 JAR signature blocks are
 * removed, and `apksigner` re-signs v1/v2/v3 afterwards.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readEntries(buf) {
  const minEocd = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip archive (EOCD not found)");
  const count = buf.readUInt16LE(eocd + 10);
  const cenOffset = buf.readUInt32LE(eocd + 16);
  const out = [];
  let p = cenOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== CEN_SIG) throw new Error(`bad central header at ${p}`);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const localOffset = buf.readUInt32LE(p + 42);
    if (buf.readUInt32LE(localOffset) !== LOC_SIG) throw new Error(`bad local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compSize = buf.readUInt32LE(p + 20);
    out.push({
      name,
      rawCentral: Buffer.from(buf.subarray(p, p + 46)),
      versionNeeded: buf.readUInt16LE(p + 6),
      flag: buf.readUInt16LE(p + 8) & ~0x08,
      method: buf.readUInt16LE(p + 10),
      modTime: buf.readUInt16LE(p + 12),
      modDate: buf.readUInt16LE(p + 14),
      externalAttr: buf.readUInt32LE(p + 38),
      crc: buf.readUInt32LE(p + 16),
      compSize,
      uncompSize: buf.readUInt32LE(p + 24),
      rawData: buf.subarray(dataStart, dataStart + compSize),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One valid extra-field TLV (id 0xffff) whose total byte length aligns `dataOffset` to `align`. */
function alignmentExtra(baseDataOffset, align = 4) {
  let len = (align - (baseDataOffset % align)) % align;
  if (len < 4) len += align;
  const buf = Buffer.alloc(len);
  buf.writeUInt16LE(0xffff, 0);
  buf.writeUInt16LE(len - 4, 2);
  return buf;
}

/**
 * Replace `classes.dex` with `dexBytes` and strip old v1 signature files.
 * Returns a new unsigned APK buffer (re-sign afterwards with `apksigner`).
 */
export function replaceClassesDex(apkBuffer, dexBytes) {
  const kept = readEntries(apkBuffer).filter((e) => {
    if (e.name === "classes.dex") return false;
    if (/^META-INF\/[^/]+\.(SF|RSA|EC|DSA)$/i.test(e.name)) return false;
    if (e.name === "META-INF/MANIFEST.MF") return false;
    return true;
  });

  const chunks = [];
  let offset = 0;
  const pushLocal = (entry, data, crc, method, compSize, uncompSize) => {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const baseDataOffset = offset + 30 + nameBuf.length;
    const align = method === 0 ? (entry.name.endsWith(".so") ? 4096 : 4) : 1;
    const allExtra = align > 1 ? alignmentExtra(baseDataOffset, align) : Buffer.alloc(0);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(LOC_SIG, 0);
    loc.writeUInt16LE(entry.versionNeeded || 20, 4);
    loc.writeUInt16LE(entry.flag & 0x800, 6); // UTF-8 flag only
    loc.writeUInt16LE(method, 8);
    loc.writeUInt16LE(entry.modTime, 10);
    loc.writeUInt16LE(entry.modDate, 12);
    loc.writeUInt32LE(crc, 14);
    loc.writeUInt32LE(compSize, 18);
    loc.writeUInt32LE(uncompSize, 22);
    loc.writeUInt16LE(nameBuf.length, 26);
    loc.writeUInt16LE(allExtra.length, 28);
    chunks.push(loc, nameBuf, allExtra, data);

    const cen = Buffer.from(entry.rawCentral);
    cen.writeUInt32LE(CEN_SIG, 0);
    cen.writeUInt16LE(entry.flag & 0x800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(compSize, 20);
    cen.writeUInt32LE(uncompSize, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30); // no central extra (offsets/alignment change)
    cen.writeUInt16LE(0, 32); // no comment
    cen.writeUInt16LE(0, 34); // disk 0
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(entry.externalAttr, 38);
    cen.writeUInt32LE(offset, 42);
    const fullCen = Buffer.concat([cen, nameBuf]);
    offset += loc.length + nameBuf.length + allExtra.length + data.length;
    return fullCen;
  };

  const centrals = [];
  for (const e of kept) {
    const method = e.method;
    centrals.push(pushLocal(e, e.rawData, e.crc, method, e.compSize, e.uncompSize));
  }

  // Raw DEFLATE level 9 via node:zlib.
  const compressed = deflateRawSync(dexBytes, { level: 9 });
  const dexEntry = {
    name: "classes.dex",
    rawCentral: kept.length ? kept[0].rawCentral : makeTemplateCentral(),
    versionNeeded: 20,
    flag: 0x800,
    modTime: kept.length ? kept[0].modTime : 0x0021,
    modDate: kept.length ? kept[0].modDate : 0x0021,
    externalAttr: 0,
  };
  centrals.push(pushLocal(dexEntry, compressed, crc32(dexBytes), 8, compressed.length, dexBytes.length));

  const cenStart = offset;
  let cenSize = 0;
  for (const c of centrals) {
    chunks.push(c);
    cenSize += c.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(cenSize, 12);
  eocd.writeUInt32LE(cenStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
}

function makeTemplateCentral() {
  const b = Buffer.alloc(46);
  b.writeUInt32LE(CEN_SIG, 0);
  b.writeUInt16LE(20, 4);
  b.writeUInt16LE(20, 6);
  return b;
}

function findAndroidSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : null,
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(join(c, "build-tools"))) return c;
  }
  throw new Error("找不到 Android SDK：请设置 ANDROID_HOME");
}

function newestSubdirWith(base, names) {
  if (!existsSync(base)) return null;
  const dirs = readdirSync(base)
    .filter((d) => existsSync(join(base, d)) && names.every((n) => existsSync(join(base, d, n))))
    .sort()
    .reverse();
  return dirs.length ? join(base, dirs[0]) : null;
}

function run(bin, args, opts = {}) {
  const isWinBatch = process.platform === "win32" && /\.bat$/i.test(bin);
  const r = spawnSync(isWinBatch ? "cmd.exe" : bin, isWinBatch ? ["/c", bin, ...args] : args, {
    stdio: "pipe",
    encoding: "utf8",
    windowsHide: true,
    ...opts,
  });
  if (r.status !== 0) {
    const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().slice(-4000);
    throw new Error(`${bin} 失败 (exit ${r.status}):\n${tail}`);
  }
  return r.stdout || "";
}

/**
 * Compile vendored NSH Android Java sources to `classes.dex` and re-sign `apkPath`.
 * `props` = { storeFile, storePassword, keyAlias, keyPassword } (storeFile resolved to abs path).
 */
export function compileAndInjectAndroidRuntime({ apkPath, javaDir, root, props }) {
  const sdk = findAndroidSdk();
  const exeSuffix = process.platform === "win32" ? ".bat" : "";
  const buildTools = newestSubdirWith(join(sdk, "build-tools"), [`d8${exeSuffix}`, `apksigner${exeSuffix}`]);
  if (!buildTools) throw new Error("Android SDK build-tools 中找不到 d8 / apksigner");
  const platformDir = newestSubdirWith(join(sdk, "platforms"), ["android.jar"]);
  if (!platformDir) throw new Error("Android SDK platforms 中找不到 android.jar");
  const androidJar = join(platformDir, "android.jar");

  const javaBin = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin") : null;
  const javac = javaBin && existsSync(join(javaBin, process.platform === "win32" ? "javac.exe" : "javac"))
    ? join(javaBin, process.platform === "win32" ? "javac.exe" : "javac")
    : "javac";
  const jar = javaBin && existsSync(join(javaBin, process.platform === "win32" ? "jar.exe" : "jar"))
    ? join(javaBin, process.platform === "win32" ? "jar.exe" : "jar")
    : "jar";

  const tmp = mkdtempSync(join(tmpdir(), "rein-android-dex-"));
  try {
    const classesDir = join(tmp, "classes");
    const dexDir = join(tmp, "dex");
    mkdirSync(classesDir, { recursive: true });
    mkdirSync(dexDir, { recursive: true });
    const sourceFiles = readdirSync(javaDir)
      .filter((f) => f.endsWith(".java"))
      .map((f) => join(javaDir, f).replace(/\\/g, "/"))
      .sort();
    if (sourceFiles.length === 0) throw new Error(`vendored Java 目录为空：${javaDir}`);
    const argFile = join(tmp, "sources.txt");
    writeFileSync(argFile, sourceFiles.map((p) => `"${p}"`).join("\n"), "utf8");
    run(javac, ["-encoding", "UTF-8", "--release", "11", "-nowarn", "-cp", androidJar, "-d", classesDir, `@${argFile}`]);
    const jarPath = join(tmp, "runtime.jar");
    run(jar, ["cf", jarPath, "-C", classesDir, "."]);
    run(join(buildTools, `d8${exeSuffix}`), [
      "--release", "--lib", androidJar, "--min-api", "26", "--output", dexDir, jarPath,
    ]);
    const dexBytes = readFileSync(join(dexDir, "classes.dex"));

    const unsigned = replaceClassesDex(readFileSync(apkPath), dexBytes);
    writeFileSync(apkPath, unsigned);

    const apksigner = join(buildTools, `apksigner${exeSuffix}`);
    const keystore = resolve(root, props.storeFile);
    run(apksigner, [
      "sign",
      "--ks", keystore,
      "--ks-key-alias", props.keyAlias,
      "--ks-pass", `pass:${props.storePassword}`,
      "--key-pass", `pass:${props.keyPassword}`,
      "--v1-signing-enabled", "true",
      "--v2-signing-enabled", "true",
      "--v3-signing-enabled", "true",
      apkPath,
    ], { env: { ...process.env, PATH: (process.env.PATH || "") + (javaBin ? delimiter + javaBin : "") } });
    run(apksigner, ["verify", apkPath]);
    return { dexBytes: dexBytes.length, sourceCount: sourceFiles.length };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
