#!/usr/bin/env node
// 分层依赖检查（对应规范 2.3「仓库与模块边界」）。
//
// 规则来源：
//   - crates/*/Cargo.toml 与 apps/*/Cargo.toml 的实际依赖是唯一事实来源；
//   - 允许表是评审过的边界，新增依赖必须先改本文件并说明理由；
//   - domain / protocol 永远不得依赖平台、网络、数据库或 UI 框架。
//
// 用法：node scripts/check-layering.mjs
// 通过输出 "layering check passed (N crates)"；违规输出
// "LAYERING VIOLATION: <crate> -> <dep> (<原因>)" 并以 1 退出。
//
// 说明：脚本无第三方依赖，只用 Node 内置模块，便于在 CI 与本地直接运行。

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// 允许表：crate -> { deps, dev }。
// deps 是 [dependencies] / [build-dependencies] / [target.*.dependencies] 的允许集合；
// dev 只额外放行 [dev-dependencies]（测试替身允许比生产依赖多一层）。
// 以实际 Cargo.toml 为准调整过：rein-client-core 需要 serde_json（序列化 outbox 载荷）。
const ALLOWED = {
  "rein-domain": {
    deps: ["serde", "serde_json", "thiserror", "uuid"],
    dev: [],
  },
  // 只依赖领域类型与错误；GPS/地图/平台能力都不在这里。
  "rein-run-engine": {
    deps: ["rein-domain", "thiserror"],
    dev: [],
  },
  // 手机 IMU 跑步算法（放置分类、步频 / 步幅、自动暂停、GPS/IMU 融合与跑姿代理）：
  // 纯算法、不碰 I/O，只依赖 serde 导出 / 导入状态（校准器与快照），测试用 serde_json。
  "run-motion": {
    deps: ["serde"],
    dev: ["serde_json"],
  },
  "rein-protocol": {
    deps: ["rein-domain", "serde", "serde_json", "thiserror"],
    dev: [],
  },
  "rein-storage": {
    deps: ["rein-domain", "rein-protocol", "serde", "serde_json", "thiserror"],
    dev: [],
  },
  "rein-storage-sqlite": {
    // tracing 只用于 v8 迁移的按行告警（坏 JSON 回填失败不能让整库升级失败）。
    deps: [
      "rein-domain",
      "rein-protocol",
      "rein-storage",
      "rusqlite",
      "serde_json",
      "thiserror",
      "tracing",
    ],
    dev: [],
  },
  "rein-client-core": {
    deps: [
      "rein-domain",
      "rein-protocol",
      "rein-storage",
      "serde_json",
      "thiserror",
      "tracing",
    ],
    dev: ["rein-storage-sqlite", "rein-server-core", "rein-server-sync"],
  },
  "rein-client-sync": {
    // 只做纯状态机与退避计算，不序列化载荷，因此不需要 serde_json。
    deps: ["rein-domain", "rein-protocol", "thiserror", "tracing"],
    dev: [],
  },
  "rein-plugin-host": {
    // `ed25519-dalek` 用来验证插件包的签名。这是唯一的非哈希密码学依赖，
    // 加在这里是有意的：完整性校验（sha2）挡不住「有人换掉整个包并重算哈希」，
    // 只有签名能证明包确实来自某个持有私钥的发布者。
    deps: ["rein-domain", "ed25519-dalek", "serde", "serde_json", "sha2", "thiserror"],
    dev: [],
  },
  "rein-agent-core": {
    deps: ["rein-domain", "serde", "serde_json", "sha2", "thiserror"],
    dev: [],
  },
  // 模型接入层：只依赖"智能体的端口"，不依赖存储/协议/服务端。
  // 它必须能被服务端替换掉（换成其它供应商或本地模型），所以不能反过来依赖服务端。
  "rein-model-openai": {
    deps: ["rein-agent-core", "rein-domain", "serde", "serde_json", "thiserror", "ureq"],
    dev: [],
  },
  "rein-server-core": {
    deps: [
      "rein-domain",
      "rein-protocol",
      "serde_json",
      "sha2",
      "thiserror",
      "tracing",
    ],
    dev: [],
  },
  "rein-server-sync": {
    deps: [
      "rein-domain",
      "rein-protocol",
      "rein-server-core",
      "serde_json",
      "thiserror",
      "tracing",
    ],
    dev: [],
  },
  "rein-server-store": {
    deps: [
      "rein-domain",
      "rein-protocol",
      "rein-server-core",
      "rusqlite",
      "serde_json",
      "thiserror",
      "tracing",
    ],
    dev: [],
  },
  "rein-windows-integration": {
    deps: ["rein-domain", "serde", "thiserror"],
    dev: [],
  },
  "rein-identity": {
    deps: ["rein-domain", "serde", "serde_json", "sha2", "thiserror"],
    dev: [],
  },
  "rein-training-score": {
    // v2 练够分 / 重量推荐的纯函数移植：不读库、不碰平台，只依赖 serde
    // （输出结构可序列化给 IPC；输入仍是调用方构造的结构体切片）。
    deps: ["serde"],
    dev: [],
  },
  "rein-v2-import": {
    // 离线迁移工具：只读 v2 的 SQLite、把计划写进 v3。它依赖 v3 的存储，但**没有任何
    // crate 依赖它**——依赖方向终止于它，所以删掉本 crate 不影响任何其它 crate。
    // 写入走 `rein-server-store` 的公开端口（`Sequencer` / `EventSink`）；这两个 trait 在
    // rein-server-core、事件信封在 rein-protocol，Rust 要求直接依赖才能 `use`。
    deps: [
      "rein-domain",
      "rein-protocol",
      "rein-server-core",
      "rein-server-store",
      "rusqlite",
      "serde",
      "serde_json",
      "time",
      "thiserror",
      // v2 把聊天截图以 base64 存进消息行。迁移时要把它解码成文件——手写解码器
      // 容易在填充位与非法字符上出错。纯工具 crate，没有传递依赖。
      "base64",
    ],
    dev: [],
  },
  "rein-server": {
    deps: [
      "rein-agent-core",
      // Run 的模型来源：配置了远端模型就用它，否则回显。
      "rein-model-openai",
      // 插件包的安装、完整性与路径校验都在 rein-plugin-host：服务端只管归属与路由，
      // 自己再写一份解包逻辑必然会与插件宿主漂移（这是评审过的边界放宽）。
      "rein-plugin-host",
      "rein-domain",
      "rein-identity",
      "rein-protocol",
      "rein-server-core",
      "rein-server-sync",
      "rein-server-store",
      // 日程读路径要顺带给「这次训练值多少分」——评分是纯计算，
      // 放在壳里就得把整套肌群/组数表再实现一遍，两边会漂移。
      "rein-training-score",
      "axum",
      "serde_json",
      "tokio",
      "tower",
      "tower-http",
      "http-body-util",
      "tracing",
      "tracing-subscriber",
      // 路由体直接 Deserialize 请求载荷；不需要为它单独造一层 DTO 模块。
      "serde",
      // 本地记忆向量模型（multilingual-e5-small ONNX CPU）、离线 zip 导入与模型文件下载，
      // 严格收口在服务端应用层，不进入 domain / protocol / agent-core。
      "fastembed",
      "ureq",
      "zip",
    ],
    dev: ["http-body-util", "serde_json", "tokio", "tower"],
  },
};

// domain / protocol 的硬禁令：字符串匹配，覆盖 windows-sys、android-activity、
// nsh-*、sqlx、rusqlite 等具体包名。任何放宽都必须先改 ADR 与 CI。
const PURE_CRATES = new Set(["rein-domain", "rein-protocol"]);
const FORBIDDEN_SUBSTRINGS = [
  "axum",
  "tokio",
  "rusqlite",
  "sqlx",
  "windows",
  "android",
  "nsh",
];

const DEP_SECTION =
  /^(?:target\..+\.)?(dependencies|dev-dependencies|build-dependencies)(?:\.([A-Za-z0-9_-]+))?$/;
const KEY_LINE = /^([A-Za-z0-9_-]+|"[^"]+")\s*=/;
// `serde.workspace = true` 是依赖的 dotted key，第一段才是依赖名。
const DOTTED_KEY_LINE = /^([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_-]+)*\s*=/;

/** 统计一行里未闭合的 `{` 数量（忽略字符串内的花括号）。 */
function braceDelta(line) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") depth -= 1;
  }
  return depth;
}

/** 去掉 TOML 行内注释，保留字符串内的 `#`。 */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") return line.slice(0, i);
  }
  return line;
}

/** 解析一个 Cargo.toml，返回 { name, deps, devDeps }。 */
function parseCargoToml(path) {
  const text = readFileSync(path, "utf8");
  let section = null; // { kind: "package" | "deps", bucket?: "deps" | "dev" }
  let subTable = false;
  // 多行 inline table（`foo = {` 换行写属性）里的 key 不是依赖名。
  let inlineDepth = 0;
  let name = null;
  const deps = new Set();
  const devDeps = new Set();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (line === "") continue;

    if (inlineDepth > 0) {
      inlineDepth += braceDelta(line);
      if (inlineDepth < 0) inlineDepth = 0;
      continue;
    }
    if (line.startsWith("[") && line.endsWith("]")) {
      const header = line.slice(1, -1).trim();
      if (header === "package") {
        section = { kind: "package" };
        subTable = false;
      } else if (header.startsWith("package.")) {
        // [package.metadata] 等：只允许 name 出现在 [package]，这里忽略。
        section = { kind: "other" };
        subTable = false;
      } else {
        const match = DEP_SECTION.exec(header);
        if (match) {
          const bucket = match[1] === "dev-dependencies" ? "dev" : "deps";
          section = { kind: "deps", bucket };
          // [dependencies.foo] 是依赖本身的属性表，里面的 key 不是依赖名。
          subTable = Boolean(match[2]);
          if (subTable && bucket === "deps") deps.add(match[2]);
          if (subTable && bucket === "dev") devDeps.add(match[2]);
        } else {
          section = { kind: "other" };
          subTable = false;
        }
      }
      continue;
    }

    if (!section) continue;
    if (section.kind === "package") {
      const match = KEY_LINE.exec(line);
      if (match && match[1].replaceAll('"', "") === "name") {
        const value = line.slice(line.indexOf("=") + 1).trim();
        name = value.replace(/^["']|["']$/g, "");
      }
      continue;
    }
    if (section.kind !== "deps" || subTable) continue;

    const match = DOTTED_KEY_LINE.exec(line);
    if (!match) continue;
    const key = match[1].replaceAll('"', "");
    if (section.bucket === "dev") devDeps.add(key);
    else deps.add(key);
    const delta = braceDelta(line);
    if (delta > 0) inlineDepth = delta;
  }

  return { name, deps, devDeps };
}

function findCargoFiles(base) {
  const out = [];
  let entries;
  try {
    entries = readdirSync(base);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const dir = join(base, entry);
    if (!statSync(dir).isDirectory()) continue;
    const manifest = join(dir, "Cargo.toml");
    try {
      if (statSync(manifest).isFile()) out.push(manifest);
    } catch {
      // 没有 Cargo.toml 的目录（android-host、nsh-shell 等）直接跳过。
    }
  }
  return out;
}

/** 邻接表上的 DFS 依赖环检测，返回第一条环路径或 null。 */
function findCycle(nodes, edges) {
  const state = new Map(); // 0 未访问 / 1 访问中 / 2 完成
  const stack = [];

  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      const status = state.get(next) ?? 0;
      if (status === 1) {
        const start = stack.indexOf(next);
        return [...stack.slice(start), next];
      }
      if (status === 0) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };

  for (const node of nodes) {
    if ((state.get(node) ?? 0) === 0) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
  }
  return null;
}

function main() {
  const manifests = [
    ...findCargoFiles(join(ROOT, "crates")),
    ...findCargoFiles(join(ROOT, "apps")),
  ];
  const packages = new Map(); // package name -> { file, deps, devDeps }
  const violations = [];

  for (const file of manifests) {
    const parsed = parseCargoToml(file);
    if (!parsed.name) {
      violations.push(`未找到 package.name：${relative(ROOT, file)}`);
      continue;
    }
    packages.set(parsed.name, { file, ...parsed });
  }

  const workspaceCrates = new Set(packages.keys());

  for (const [crate, info] of packages) {
    const allowed = ALLOWED[crate];
    if (!allowed) {
      violations.push(
        `LAYERING VIOLATION: ${crate} -> (crate) (未在允许表中登记，先评审依赖并更新 scripts/check-layering.mjs)`,
      );
      continue;
    }
    const allowedDeps = new Set(allowed.deps);
    const allowedDev = new Set([...allowed.deps, ...allowed.dev]);

    for (const dep of info.deps) {
      if (!allowedDeps.has(dep)) {
        violations.push(
          `LAYERING VIOLATION: ${crate} -> ${dep} (不在 ${crate} 的允许依赖表)`,
        );
      }
      if (PURE_CRATES.has(crate)) {
        const lowered = dep.toLowerCase();
        const banned = FORBIDDEN_SUBSTRINGS.find((word) => lowered.includes(word));
        if (banned) {
          violations.push(
            `LAYERING VIOLATION: ${crate} -> ${dep} (纯领域/协议层禁止依赖平台、网络或数据库框架：${banned})`,
          );
        }
      }
    }

    for (const dep of info.devDeps) {
      if (!allowedDev.has(dep)) {
        violations.push(
          `LAYERING VIOLATION: ${crate} -> ${dep} (不在 ${crate} 的允许 dev 依赖表)`,
        );
      }
      if (PURE_CRATES.has(crate)) {
        const lowered = dep.toLowerCase();
        const banned = FORBIDDEN_SUBSTRINGS.find((word) => lowered.includes(word));
        if (banned) {
          violations.push(
            `LAYERING VIOLATION: ${crate} -> ${dep} (纯领域/协议层禁止依赖平台、网络或数据库框架：${banned})`,
          );
        }
      }
    }

    // 内部 crate 依赖必须是工作区成员，拼写错误不能静默变成“第三方依赖”。
    for (const dep of [...info.deps, ...info.devDeps]) {
      if (dep.startsWith("rein-") && !workspaceCrates.has(dep)) {
        violations.push(
          `LAYERING VIOLATION: ${crate} -> ${dep} (引用了不存在的内部 crate)`,
        );
      }
    }
  }

  // 实际依赖图上的环。
  const edges = new Map();
  for (const [crate, info] of packages) {
    edges.set(
      crate,
      [...new Set([...info.deps, ...info.devDeps])].filter((dep) =>
        workspaceCrates.has(dep),
      ),
    );
  }
  const actualCycle = findCycle([...packages.keys()], edges);
  if (actualCycle) {
    violations.push(
      `LAYERING VIOLATION: ${actualCycle.join(" -> ")} (crates 之间存在依赖环)`,
    );
  }

  // 允许表本身也必须是 DAG：否则“允许但不可实现”的边界迟早被绕过。
  const allowEdges = new Map();
  for (const [crate, allowed] of Object.entries(ALLOWED)) {
    allowEdges.set(
      crate,
      [...new Set([...allowed.deps, ...allowed.dev])].filter((dep) =>
        workspaceCrates.has(dep),
      ),
    );
  }
  const allowCycle = findCycle([...packages.keys()], allowEdges);
  if (allowCycle) {
    violations.push(
      `LAYERING VIOLATION: ${allowCycle.join(" -> ")} (允许表内部存在依赖环)`,
    );
  }

  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    process.exit(1);
  }
  console.log(`layering check passed (${packages.size} crates)`);
}

main();
