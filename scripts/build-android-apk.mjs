#!/usr/bin/env node
// 构建签名的 Android APK（Rein v3）。
//
// 这是唯一受支持的打包入口：包名、签名、ABI 都在这里定，别在命令行里临时拼。
// 签名材料不进 git：`secrets/android/keystore.properties`（见
// docs/android-build.md「签名」一节的新建步骤）。
//
//   node scripts/build-android-apk.mjs                      # 默认 arm64-v8a（真机）
//   node scripts/build-android-apk.mjs --abi x86_64          # 模拟器
//   node scripts/build-android-apk.mjs --abi arm64-v8a,x86_64
//   node scripts/build-android-apk.mjs --out dist/android    # 输出目录
//   node scripts/build-android-apk.mjs -- --run --device emulator-5554   # 余下参数原样交给 nsh
//
// 退出码即 nsh 的退出码；构建失败不会留下「旧 APK 冒充新构建」的错觉——
// 每次都会先打印输出文件的路径、字节数与 SHA-256。

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileAndInjectAndroidRuntime } from "./android-runtime-dex.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = join(root, "apps", "nsh-shell");
const propertiesFile = join(root, "secrets", "android", "keystore.properties");
const javaRuntimeDir = join(appDir, "vendor", "nsh-platform-android", "java", "com", "longbridge", "nsh");

/** 包名固定：换包名等于换应用身份，老版本的升级安装与数据继承全部作废。 */
const DEFAULT_PACKAGE_ID = "com.gozaoo.rein.v3";

function fail(message) {
  console.error(`error ${message}`);
  process.exit(1);
}

function readProperties(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const at = trimmed.indexOf("=");
    if (at < 0) continue;
    out[trimmed.slice(0, at).trim()] = trimmed.slice(at + 1).trim();
  }
  return out;
}

// ---- 参数 ----
const args = process.argv.slice(2);
const separator = args.indexOf("--");
const own = separator < 0 ? args : args.slice(0, separator);
const passthrough = separator < 0 ? [] : args.slice(separator + 1);

let abi = "arm64-v8a";
let outDir = join(root, "dist", "android");
let packageId = DEFAULT_PACKAGE_ID;
let rebuildRuntimeDex = true;
for (let i = 0; i < own.length; i += 1) {
  const arg = own[i];
  if (arg === "--abi") abi = own[++i] ?? fail("--abi 需要一个值");
  else if (arg === "--out") outDir = resolve(own[++i] ?? fail("--out 需要一个值"));
  else if (arg === "--id") packageId = own[++i] ?? fail("--id 需要一个值");
  else if (arg === "--no-runtime-dex") rebuildRuntimeDex = false;
  else if (arg === "-h" || arg === "--help") {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 17).join("\n"));
    process.exit(0);
  } else fail(`未知参数 ${arg}`);
}

if (!existsSync(propertiesFile)) {
  fail(`${propertiesFile} 不存在：先按 docs/android-build.md 的「签名」一节新建密钥库与属性文件`);
}
const props = readProperties(propertiesFile);
for (const key of ["storeFile", "storePassword", "keyAlias", "keyPassword"]) {
  if (!props[key]) fail(`${propertiesFile} 缺少 ${key}`);
}
const keystore = resolve(root, props.storeFile);
if (!existsSync(keystore)) fail(`密钥库不存在：${keystore}`);

// ---- 打包 ----
const nsh = ["package", "--target", "android", "--id", packageId, "--abi", abi, "--out", outDir,
  "--keystore", keystore, "--key-alias", props.keyAlias, "--keystore-password", props.storePassword,
  ...passthrough];
console.log(`$ nsh ${nsh.join(" ").replace(props.storePassword, "***")}`);

const child = spawnSync(process.platform === "win32" ? "nsh.exe" : "nsh", nsh, {
  cwd: appDir,
  stdio: "inherit",
  env: { ...process.env, NSH_KEYSTORE_PASSWORD: props.storePassword },
});
if (child.error) fail(`无法运行 nsh：${child.error.message}（确认 nsh 在 PATH 里）`);
if (child.status !== 0) process.exit(child.status ?? 1);

// ---- 重编 vendored Java 运行时（nsh package 自带预编译 classes.dex）并重签名 ----
const apk = readdirSync(outDir).filter((name) => name.endsWith(".apk"));
if (apk.length === 0) fail(`${outDir} 里没有 .apk`);
for (const name of apk) {
  const file = join(outDir, name);
  if (rebuildRuntimeDex) {
    try {
      const info = compileAndInjectAndroidRuntime({
        apkPath: file,
        javaDir: javaRuntimeDir,
        root,
        props,
      });
      console.log(`已重编 Java 运行时并注入 classes.dex（${info.sourceCount} 个源文件，dex ${info.dexBytes} B）`);
    } catch (err) {
      fail(`重编 Android Java 运行时失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const bytes = statSync(file).size;
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex");
  console.log(`\n${file}`);
  console.log(`  ${packageId}  ${(bytes / 1024 / 1024).toFixed(1)} MB  abi=${abi}`);
  console.log(`  sha256 ${sha256}`);
}
