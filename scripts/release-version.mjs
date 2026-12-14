#!/usr/bin/env node
// Rein 版本号一致性校验、一键升版与 GitHub Actions 自动发版监听脚本。
//
// 权威版本来源：根目录 `Cargo.toml` 的 `[workspace.package].version`。
// 同步校验文件：
//   - `Cargo.toml` (`[workspace.package].version`)
//   - `crates/model-openai/Cargo.toml`（若显式声明了 version）
//   - `apps/nsh-shell/nsh.json` (`version`)
//   - `apps/nsh-shell/package.json` (`version`)
//   - `apps/nsh-shell/src/lib/appVersion.ts` (`APP_VERSION`)
//
// 用法：
//   node scripts/release-version.mjs --check               # 校验各处版本号一致且合法
//   node scripts/release-version.mjs --bump 0.2.0          # 同步更新各处版本号并递增 nsh build
//   node scripts/release-version.mjs --detect-ci           # GitHub Actions 版本监听与发版判定

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FILES = {
  rootCargo: join(ROOT, "Cargo.toml"),
  modelOpenAiCargo: join(ROOT, "crates", "model-openai", "Cargo.toml"),
  nshJson: join(ROOT, "apps", "nsh-shell", "nsh.json"),
  nshPkgJson: join(ROOT, "apps", "nsh-shell", "package.json"),
  appVersionTs: join(ROOT, "apps", "nsh-shell", "src", "lib", "appVersion.ts"),
};

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const ZERO_SHA = /^0+$/;

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

function stripLeadingV(raw) {
  return String(raw ?? "").trim().replace(/^v/i, "");
}

function parseSemver(version) {
  const m = SEMVER_RE.exec(version);
  if (!m) return null;
  return {
    raw: version,
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

/** 标准 SemVer 比较：a > b 返回 1，a < b 返回 -1，相等返回 0。 */
function compareSemver(aStr, bStr) {
  const a = parseSemver(aStr);
  const b = parseSemver(bStr);
  if (!a || !b) {
    fail(`无法比较非法版本号：${aStr} vs ${bStr}`);
  }
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

/** 从 Cargo.toml 文本里解析指定 section（如 `[workspace.package]`）下的 version 字段。 */
function extractTomlSectionVersion(text, sectionHeader) {
  const lines = text.split(/\r?\n/);
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inSection = trimmed === sectionHeader;
      continue;
    }
    if (!inSection || trimmed.startsWith("#")) continue;
    const m = /^version\s*=\s*"([^"]+)"/.exec(trimmed);
    if (m) return m[1];
  }
  return null;
}

function replaceTomlSectionVersion(text, sectionHeader, nextVersion) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let inSection = false;
  let replaced = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inSection = trimmed === sectionHeader;
      return line;
    }
    if (inSection && !replaced && /^version\s*=\s*"[^"]+"/.test(trimmed)) {
      replaced = true;
      return line.replace(/version\s*=\s*"[^"]+"/, `version = "${nextVersion}"`);
    }
    return line;
  });
  if (!replaced) {
    fail(`未在 ${sectionHeader} 找到 version 字段`);
  }
  return out.join(eol);
}

function readWorkspaceVersions() {
  const rootCargoText = readFileSync(FILES.rootCargo, "utf8");
  const rootVersion = extractTomlSectionVersion(rootCargoText, "[workspace.package]");
  if (!rootVersion) {
    fail("根目录 Cargo.toml 缺少 [workspace.package].version");
  }

  const nshJson = JSON.parse(readFileSync(FILES.nshJson, "utf8"));
  const nshPkg = JSON.parse(readFileSync(FILES.nshPkgJson, "utf8"));

  const items = [
    { label: "Cargo.toml ([workspace.package])", version: rootVersion },
    { label: "apps/nsh-shell/nsh.json", version: nshJson.version },
    { label: "apps/nsh-shell/package.json", version: nshPkg.version },
  ];

  if (existsSync(FILES.modelOpenAiCargo)) {
    const modelText = readFileSync(FILES.modelOpenAiCargo, "utf8");
    const explicit = extractTomlSectionVersion(modelText, "[package]");
    if (explicit) {
      items.push({ label: "crates/model-openai/Cargo.toml", version: explicit });
    }
  }

  if (existsSync(FILES.appVersionTs)) {
    const tsText = readFileSync(FILES.appVersionTs, "utf8");
    const m = /export\s+const\s+APP_VERSION\s*=\s*"([^"]+)"/.exec(tsText);
    items.push({ label: "apps/nsh-shell/src/lib/appVersion.ts", version: m ? m[1] : null });
  }

  return { rootVersion, items };
}

function runCheck() {
  const { rootVersion, items } = readWorkspaceVersions();
  if (!parseSemver(rootVersion)) {
    fail(`根 Cargo.toml 版本号不是合法 SemVer：${rootVersion}`);
  }
  const mismatches = items.filter((item) => item.version !== rootVersion);
  if (mismatches.length > 0) {
    console.error("版本号不一致（以根 Cargo.toml 为准）：");
    for (const item of items) {
      const mark = item.version === rootVersion ? "OK " : "DIFF";
      console.error(`  [${mark}] ${item.label}: ${item.version ?? "<missing>"}`);
    }
    console.error(`\n可运行以下命令一键对齐：node scripts/release-version.mjs --bump ${rootVersion}`);
    process.exit(1);
  }
  console.log(`version check passed (${rootVersion}, ${items.length} files aligned)`);
  return rootVersion;
}

function runBump(rawNext) {
  const next = stripLeadingV(rawNext);
  if (!parseSemver(next)) {
    fail(`非法版本号：${rawNext}（示例：0.1.1 或 0.2.0-alpha.1）`);
  }

  const rootCargoText = readFileSync(FILES.rootCargo, "utf8");
  writeFileSync(
    FILES.rootCargo,
    replaceTomlSectionVersion(rootCargoText, "[workspace.package]", next),
    "utf8",
  );

  if (existsSync(FILES.modelOpenAiCargo)) {
    const modelText = readFileSync(FILES.modelOpenAiCargo, "utf8");
    if (extractTomlSectionVersion(modelText, "[package]")) {
      writeFileSync(
        FILES.modelOpenAiCargo,
        replaceTomlSectionVersion(modelText, "[package]", next),
        "utf8",
      );
    }
  }

  const nshRaw = readFileSync(FILES.nshJson, "utf8");
  const nshEol = nshRaw.includes("\r\n") ? "\r\n" : "\n";
  const nshObj = JSON.parse(nshRaw);
  const prevBuild = Number.isInteger(nshObj.build) ? nshObj.build : 0;
  nshObj.version = next;
  nshObj.build = prevBuild + 1;
  writeFileSync(FILES.nshJson, JSON.stringify(nshObj, null, 2).replace(/\n/g, nshEol) + nshEol, "utf8");

  const pkgRaw = readFileSync(FILES.nshPkgJson, "utf8");
  const pkgEol = pkgRaw.includes("\r\n") ? "\r\n" : "\n";
  const pkgObj = JSON.parse(pkgRaw);
  pkgObj.version = next;
  writeFileSync(FILES.nshPkgJson, JSON.stringify(pkgObj, null, 2).replace(/\n/g, pkgEol) + pkgEol, "utf8");

  if (existsSync(FILES.appVersionTs)) {
    const tsRaw = readFileSync(FILES.appVersionTs, "utf8");
    const replacedTs = tsRaw.replace(
      /export\s+const\s+APP_VERSION\s*=\s*"[^"]+"/,
      `export const APP_VERSION = "${next}"`,
    );
    if (replacedTs === tsRaw && !tsRaw.includes(`APP_VERSION = "${next}"`)) {
      fail("未在 apps/nsh-shell/src/lib/appVersion.ts 找到 APP_VERSION 声明");
    }
    writeFileSync(FILES.appVersionTs, replacedTs, "utf8");
  }

  console.log(`已同步更新版本号 -> ${next}（nsh.json build: ${prevBuild} -> ${nshObj.build}）`);
  console.log(`下一步：git add Cargo.toml crates/model-openai/Cargo.toml apps/nsh-shell/nsh.json apps/nsh-shell/package.json apps/nsh-shell/src/lib/appVersion.ts`);
  console.log(`        git commit -m "chore(release): v${next}" && git push origin main`);
}

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (err) {
    if (allowFail) return null;
    fail(`git ${args.join(" ")} 执行失败：${err.stderr || err.message}`);
  }
}

function listSemverTags() {
  const raw = git(["tag", "-l", "v*"], { allowFail: true }) ?? "";
  return raw
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((tag) => ({ tag, version: stripLeadingV(tag) }))
    .filter((entry) => parseSemver(entry.version) !== null);
}

function readPreviousCargoVersion(beforeSha) {
  if (!beforeSha || ZERO_SHA.test(beforeSha)) return null;
  const prevText = git(["show", `${beforeSha}:Cargo.toml`], { allowFail: true });
  if (!prevText) return null;
  return extractTomlSectionVersion(prevText, "[workspace.package]");
}

function resolvePrerelease(version, inputPref) {
  if (inputPref === "true") return true;
  if (inputPref === "false") return false;
  return version.includes("-");
}

function emitOutputs(outputs) {
  const outFile = process.env.GITHUB_OUTPUT;
  for (const [key, val] of Object.entries(outputs)) {
    const str = String(val);
    console.log(`${key}=${str}`);
    if (outFile) {
      appendFileSync(outFile, `${key}=${str}\n`, "utf8");
    }
  }
}

function runDetectCi() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const ref = process.env.GITHUB_REF ?? "";
  const beforeSha = process.env.GITHUB_BEFORE ?? "";
  const inputVersion = stripLeadingV(process.env.INPUT_VERSION ?? "");
  const inputPrerelease = (process.env.INPUT_PRERELEASE ?? "auto").trim();

  const workspaceVersion = runCheck();
  const existingTags = listSemverTags();
  const tagSet = new Set(existingTags.map((t) => t.tag));

  let shouldRelease = false;
  let version = workspaceVersion;
  let createTag = false;
  let reason = "";

  if (eventName === "workflow_dispatch") {
    version = inputVersion || workspaceVersion;
    if (!parseSemver(version)) {
      fail(`手动输入的版本号不合法：${version}`);
    }
    const tag = `v${version}`;
    shouldRelease = true;
    createTag = !tagSet.has(tag);
    reason = `手动触发 workflow_dispatch（目标版本 ${tag}）`;
  } else if (ref.startsWith("refs/tags/v")) {
    const tag = ref.slice("refs/tags/".length);
    version = stripLeadingV(tag);
    if (!parseSemver(version)) {
      fail(`Tag ${tag} 不是合法 SemVer（需为 vX.Y.Z 或 vX.Y.Z-alpha.1）`);
    }
    if (version !== workspaceVersion) {
      fail(`Tag ${tag} 与仓库版本号 ${workspaceVersion} 不一致，拒绝发版`);
    }
    shouldRelease = true;
    createTag = false;
    reason = `推送版本 Tag ${tag}`;
  } else {
    // 主分支 push：自动监听版本号升级
    const tag = `v${workspaceVersion}`;
    if (tagSet.has(tag)) {
      shouldRelease = false;
      reason = `Tag ${tag} 已存在，本次推送无需重复发版`;
    } else if (existingTags.length === 0) {
      const prevVersion = readPreviousCargoVersion(beforeSha);
      if (prevVersion && prevVersion !== workspaceVersion) {
        shouldRelease = true;
        createTag = true;
        reason = `检测到版本号升级（${prevVersion} -> ${workspaceVersion}），准备首次发版 ${tag}`;
      } else {
        shouldRelease = false;
        reason = `仓库尚无 v* Tag 且本次推送未变更版本号（当前 ${workspaceVersion}）；如需首次发版请升级版本号或手动触发 workflow_dispatch`;
      }
    } else {
      const sorted = [...existingTags].sort((a, b) => compareSemver(a.version, b.version));
      const highest = sorted[sorted.length - 1];
      if (compareSemver(workspaceVersion, highest.version) > 0) {
        shouldRelease = true;
        createTag = true;
        reason = `检测到新版本 ${workspaceVersion} > 最新 Tag ${highest.tag}，自动触发发版 ${tag}`;
      } else {
        shouldRelease = false;
        reason = `当前版本 ${workspaceVersion} 不高于最新 Tag ${highest.tag}，跳过发版`;
      }
    }
  }

  const tag = `v${version}`;
  const prerelease = resolvePrerelease(version, inputPrerelease);

  emitOutputs({
    should_release: shouldRelease,
    version,
    tag,
    create_tag: createTag,
    prerelease,
    reason,
  });
}

// ---- CLI 入口 ----
const args = process.argv.slice(2);
if (args.includes("--check")) {
  runCheck();
} else if (args.includes("--detect-ci")) {
  runDetectCi();
} else if (args.includes("--bump")) {
  const idx = args.indexOf("--bump");
  const next = args[idx + 1];
  if (!next) fail("--bump 需要传入新版本号，例如：node scripts/release-version.mjs --bump 0.1.1");
  runBump(next);
} else {
  console.log(`用法：
  node scripts/release-version.mjs --check          校验工作区各处版本号一致
  node scripts/release-version.mjs --bump <ver>     一键升级版本号并递增 nsh.json build
  node scripts/release-version.mjs --detect-ci      GitHub Actions 自动版本监听与发版判定`);
}
