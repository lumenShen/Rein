#!/usr/bin/env node
// 由 assets/icon/rein-icon.svg（满出血、无圆角的母版）生成：
//   assets/icon/layers/background.svg、content.svg      背景层 / 内容层
//   assets/icon/dist/rein-icon.<preset>.svg             各平台外形变体
//   assets/icon/dist/android-foreground.svg             Android 自适应图标前景（缩进安全区）
//   assets/icon/preview.layers.js                       预览页用的内联图层数据
//   apps/nsh-shell/assets/icon/icon-*.png               壳应用 nsh.json 实际引用的图标（--app）
// 用法：node scripts/build-icon.mjs [--radius=229] [--png] [--sizes=1024,256] [--app]
//   --radius 覆盖各预设的外圆角（内层同心圆角随之联动）
//   --png    把 dist 与 layers 里的 SVG 光栅化为 PNG
//   --app    生成壳应用图标；两者都需要本机装有 Chrome 或 Edge（无头截图，背景透明）

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const iconDir = join(root, "assets", "icon");
const distDir = join(iconDir, "dist");
const layerDir = join(iconDir, "layers");
const master = readFileSync(join(iconDir, "rein-icon.svg"), "utf8");

const CANVAS = 1024;
/**
 * Android 自适应图标：每层 108dp，遮罩内可见 72dp，画面须落在中心 66dp 的圆内
 * （约为层宽的 61%，1024 层即半径 312px）。内容最远端距中心 477px，故缩到 0.65。
 */
const ANDROID_SAFE_SCALE = 0.65;

/**
 * 平台预设。radius 为母版坐标系（1024）下的外圆角；smoothing 0 = 普通圆弧，1 = Apple 连续圆角。
 * inset 为画布四周留给投影的边距；contentScale 只缩放内容层；
 * contentRadius 覆盖「推导内层同心圆角」所用的外圆角（缺省等于 radius）。
 */
const PRESETS = {
  ios: { shape: "squircle", radius: 229, smoothing: 1 },
  macos: { shape: "squircle", radius: 229, smoothing: 1, inset: 100, shadow: true },
  windows: { shape: "squircle", radius: 184, smoothing: 1 },
  square: { shape: "none", radius: 0, smoothing: 0 },
  "android-circle": { shape: "circle", radius: 0, smoothing: 0, contentScale: ANDROID_SAFE_SCALE, contentRadius: 229 },
  "android-squircle": { shape: "squircle", radius: 328, smoothing: 1, contentScale: ANDROID_SAFE_SCALE, contentRadius: 229 },
};

const radiusOverride = Number(process.argv.find((a) => a.startsWith("--radius="))?.slice(9) ?? NaN);
if (Number.isFinite(radiusOverride)) {
  for (const preset of Object.values(PRESETS)) {
    if (preset.shape === "squircle" && !preset.contentRadius) preset.radius = radiusOverride;
  }
}

// ---------- 从母版取层 ----------

function sliceGroup(svg, id) {
  const start = svg.indexOf(`<g id="${id}"`);
  if (start < 0) throw new Error(`母版缺少分组 ${id}`);
  const tag = /<g\b|<\/g>/g;
  tag.lastIndex = start;
  let depth = 0;
  for (let m = tag.exec(svg); m; m = tag.exec(svg)) {
    if (m[0] === "</g>") {
      if (--depth === 0) return svg.slice(start, m.index + 4);
    } else depth++;
  }
  throw new Error(`分组 ${id} 未闭合`);
}

const defs = master.match(/<defs>[\s\S]*?<\/defs>/)[0];
const defsBody = defs.replace(/^<defs>/, "").replace(/<\/defs>$/, "");
const background = sliceGroup(master, "layer-background");
const content = sliceGroup(master, "layer-content");

// ---------- 外形路径 ----------

/**
 * Apple 连续圆角的一角，取自 docs/design/Apple iOS 27 UI Kit.sketch 的 App Icon 遮罩
 * （归一化到边长 1，标称圆角 0.2237）。走向为「沿上边向左 → 沿左边向下」，共 9 段三次贝塞尔。
 */
const APPLE_NOMINAL_RADIUS = 0.2237;
const APPLE_CORNER_START = [0.31675, 0];
const APPLE_CORNER = [
  [0.30462, 0, 0.2925, 0, 0.2805, 0.0001],
  [0.2703, 0.0001, 0.2601, 0.0002, 0.2499, 0.0005],
  [0.2276, 0.0008, 0.2054, 0.0028, 0.1834, 0.0064],
  [0.1614, 0.0101, 0.1401, 0.0172, 0.1202, 0.0272],
  [0.0802, 0.0476, 0.0476, 0.0802, 0.0272, 0.1201],
  [0.0172, 0.1401, 0.0101, 0.1614, 0.0064, 0.1834],
  [0.0028, 0.2054, 0.0008, 0.2276, 0.0005, 0.2499],
  [0.0003, 0.2601, 0.0001, 0.2702, 0.0001, 0.2805],
  [0, 0.2925, 0, 0.3046, 0, 0.31675],
];
/** Apple 连续圆角的起笔距离与标称圆角之比（用于限制圆角不超过边长的一半）。 */
const APPLE_INSET_RATIO = APPLE_CORNER_START[0] / APPLE_NOMINAL_RADIUS;

const CORNER_STEPS = 48;

function resample(points, count) {
  const length = [0];
  for (let i = 1; i < points.length; i++) {
    length.push(length[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const total = length.at(-1);
  const out = [];
  let seg = 1;
  for (let i = 0; i < count; i++) {
    const target = (total * i) / (count - 1);
    while (seg < points.length - 1 && length[seg] < target) seg++;
    const span = length[seg] - length[seg - 1] || 1;
    const t = (target - length[seg - 1]) / span;
    out.push([
      points[seg - 1][0] + (points[seg][0] - points[seg - 1][0]) * t,
      points[seg - 1][1] + (points[seg][1] - points[seg - 1][1]) * t,
    ]);
  }
  return out;
}

function appleCorner(radius) {
  const k = radius / APPLE_NOMINAL_RADIUS;
  const dense = [APPLE_CORNER_START];
  let from = APPLE_CORNER_START;
  for (const [c1x, c1y, c2x, c2y, px, py] of APPLE_CORNER) {
    for (let i = 1; i <= 12; i++) {
      const t = i / 12;
      const mt = 1 - t;
      dense.push([
        mt ** 3 * from[0] + 3 * mt ** 2 * t * c1x + 3 * mt * t ** 2 * c2x + t ** 3 * px,
        mt ** 3 * from[1] + 3 * mt ** 2 * t * c1y + 3 * mt * t ** 2 * c2y + t ** 3 * py,
      ]);
    }
    from = [px, py];
  }
  return resample(dense, CORNER_STEPS).reverse().map(([x, y]) => [x * k, y * k]);
}

function circularCorner(radius) {
  const points = [];
  for (let i = 0; i < CORNER_STEPS; i++) {
    const theta = Math.PI + (i / (CORNER_STEPS - 1)) * (Math.PI / 2);
    points.push([radius + radius * Math.cos(theta), radius + radius * Math.sin(theta)]);
  }
  return points;
}

/** 角局部坐标（原点为角点，x 右 y 下），走向为「沿左边向上 → 沿上边向右」。 */
function cornerCurve(radius, smoothing) {
  const arc = circularCorner(radius);
  const apple = appleCorner(radius);
  return arc.map(([x, y], i) => [x + (apple[i][0] - x) * smoothing, y + (apple[i][1] - y) * smoothing]);
}

function roundedRectPath({ x, y, w, h, radius, smoothing }) {
  const side = Math.min(w, h);
  const r = Math.max(0, Math.min(radius, side / 2 / (1 + (APPLE_INSET_RATIO - 1) * smoothing)));
  if (r === 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
  const curve = cornerCurve(r, smoothing);
  const fmt = (n) => Number(n.toFixed(2));
  const corners = [
    { map: ([lx, ly]) => [x + lx, y + ly], reverse: false },
    { map: ([lx, ly]) => [x + w - lx, y + ly], reverse: true },
    { map: ([lx, ly]) => [x + w - lx, y + h - ly], reverse: false },
    { map: ([lx, ly]) => [x + lx, y + h - ly], reverse: true },
  ];
  const pts = corners.flatMap(({ map, reverse }) => (reverse ? [...curve].reverse() : curve).map(map));
  return `M${pts.map(([px, py]) => `${fmt(px)} ${fmt(py)}`).join("L")}Z`;
}

function circlePath({ x, y, w, h }) {
  const r = Math.min(w, h) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  return `M${cx} ${cy - r}A${r} ${r} 0 1 1 ${cx} ${cy + r}A${r} ${r} 0 1 1 ${cx} ${cy - r}Z`;
}

function shapePath(preset) {
  const inset = preset.inset ?? 0;
  const side = CANVAS - inset * 2;
  const box = { x: inset, y: inset, w: side, h: side };
  if (preset.shape === "circle") return circlePath(box);
  return roundedRectPath({ ...box, radius: (preset.radius * side) / CANVAS, smoothing: preset.smoothing });
}

// ---------- 同心圆角 ----------

/** 把带 data-concentric 的矩形的圆角改写为「外圆角 − 内缩距离」。 */
function applyConcentric(svg, outerRadius) {
  return svg.replace(/<rect\b[^>]*data-concentric="(\d+)"[^>]*>/g, (tag, inset) =>
    tag.replace(/\srx="[^"]*"/, ` rx="${Math.max(0, outerRadius - Number(inset))}"`),
  );
}

// ---------- 组装 ----------

const svgOpen = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}" role="img" aria-label="Rein">`;
const edgeGradient = `<linearGradient id="rein-edge" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.6"/>
      <stop offset="0.45" stop-color="#ffffff" stop-opacity="0"/>
      <stop offset="0.55" stop-color="#5b4420" stop-opacity="0"/>
      <stop offset="1" stop-color="#5b4420" stop-opacity="0.22"/>
    </linearGradient>`;
const shadowFilter = `<filter id="rein-drop" x="-20%" y="-20%" width="140%" height="150%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="20"/>
      <feOffset dy="14"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.3"/></feComponentTransfer>
    </filter>`;

function centeredScale(scale) {
  return `translate(${CANVAS / 2} ${CANVAS / 2}) scale(${scale}) translate(${-CANVAS / 2} ${-CANVAS / 2})`;
}

function compose(preset) {
  const inset = preset.inset ?? 0;
  const path = preset.shape === "none" ? null : shapePath(preset);
  const bodyTransform = inset ? `translate(${inset} ${inset}) scale(${(CANVAS - inset * 2) / CANVAS})` : "";
  const contentTransform = preset.contentScale ? centeredScale(preset.contentScale) : "";
  const body = [
    bodyTransform ? `<g transform="${bodyTransform}">` : "",
    background,
    contentTransform ? `<g transform="${contentTransform}">` : "",
    applyConcentric(content, preset.contentRadius ?? preset.radius),
    contentTransform ? "</g>" : "",
    bodyTransform ? "</g>" : "",
  ].join("\n    ");

  const parts = [
    svgOpen,
    "  <title>Rein</title>",
    "  <defs>",
    `    ${defs}`,
    path ? `    <clipPath id="rein-shape"><path d="${path}"/></clipPath>` : "",
    preset.shadow ? `    ${shadowFilter}` : "",
    path ? `    ${edgeGradient}` : "",
    "  </defs>",
    preset.shadow ? `  <path d="${path}" fill="#000000" filter="url(#rein-drop)"/>` : "",
    path ? `  <g clip-path="url(#rein-shape)">` : "  <g>",
    `    ${body}`,
    "  </g>",
    path ? `  <path d="${path}" fill="none" stroke="url(#rein-edge)" stroke-width="4" clip-path="url(#rein-shape)"/>` : "",
    "</svg>",
  ];
  return parts.filter(Boolean).join("\n") + "\n";
}

function standaloneLayer(group) {
  return `${svgOpen}\n  <title>Rein</title>\n  ${defs}\n  ${group}\n</svg>\n`;
}

const androidForeground = `${svgOpen}\n  <title>Rein</title>\n  ${defs}\n  <g transform="${centeredScale(ANDROID_SAFE_SCALE)}">\n    ${applyConcentric(content, 229)}\n  </g>\n</svg>\n`;

/**
 * 壳应用直接消费的图标（apps/nsh-shell/nsh.json 的 icon 字段）。
 * iOS 与 Web 给满出血方图、由系统裁切（内层圆角仍按 229 的系统圆角同心）；
 * macOS 按 Apple 规范内缩 824 并带投影；Windows / Linux 平台不裁切，给预裁好的圆角图；
 * Android 给自适应图标的前景与背景两层。
 */
const FULL_BLEED = { shape: "none", radius: 0, smoothing: 0, contentRadius: 229 };
const APP_ICONS = [
  ["icon-ios", compose(FULL_BLEED)],
  ["icon-macos", compose(PRESETS.macos)],
  ["icon-windows", compose(PRESETS.windows)],
  ["icon-linux", compose(PRESETS.windows)],
  ["icon-web", compose(FULL_BLEED)],
  ["icon-android-foreground", androidForeground],
  ["icon-android-background", standaloneLayer(background)],
];

// ---------- 输出 ----------

mkdirSync(layerDir, { recursive: true });
mkdirSync(distDir, { recursive: true });
writeFileSync(join(layerDir, "background.svg"), standaloneLayer(background));
writeFileSync(join(layerDir, "content.svg"), standaloneLayer(content));
writeFileSync(join(distDir, "android-foreground.svg"), androidForeground);
writeFileSync(
  join(iconDir, "preview.layers.js"),
  `// 由 scripts/build-icon.mjs 生成，勿手改\nwindow.REIN_LAYERS = ${JSON.stringify({ defs: defsBody, background, content })};\n`,
);

const outputs = [];
for (const [name, preset] of Object.entries(PRESETS)) {
  const file = join(distDir, `rein-icon.${name}.svg`);
  writeFileSync(file, compose(preset));
  outputs.push(file);
}
outputs.push(
  join(layerDir, "background.svg"),
  join(layerDir, "content.svg"),
  join(distDir, "android-foreground.svg"),
  join(iconDir, "preview.layers.js"),
);

// ---------- 可选：PNG 光栅化 ----------

const args = process.argv.slice(2);

function findBrowser() {
  const browser = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  ].find((p) => p && existsSync(p));
  if (!browser) {
    console.error("未找到 Chrome / Edge，无法输出 PNG；设置 CHROME_PATH 后重试。");
    process.exit(1);
  }
  return browser;
}

function rasterize(browser, profile, svg, png, size) {
  const page = join(profile, `stage-${size}.html`);
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style><img src="${pathToFileURL(svg).href}">`,
  );
  const result = spawnSync(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      `--user-data-dir=${profile}`,
      "--default-background-color=00000000",
      "--force-device-scale-factor=1",
      `--window-size=${size},${size}`,
      `--screenshot=${png}`,
      pathToFileURL(page).href,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0 || !existsSync(png)) {
    console.error(`PNG 失败：${png}\n${result.stderr ?? ""}`);
    process.exit(1);
  }
}

if (args.includes("--png")) {
  const sizes = (args.find((a) => a.startsWith("--sizes=")) ?? "--sizes=1024").slice(8).split(",").map(Number);
  const browser = findBrowser();
  const profile = mkdtempSync(join(tmpdir(), "rein-icon-"));
  for (const svg of outputs) {
    for (const size of sizes) rasterize(browser, profile, svg, svg.replace(/\.svg$/, `.${size}.png`), size);
  }
}

// ---------- 可选：壳应用要用的图标（apps/nsh-shell/nsh.json 的 icon 字段） ----------

if (args.includes("--app")) {
  const appDir = join(root, "apps", "nsh-shell", "assets", "icon");
  mkdirSync(appDir, { recursive: true });
  const browser = findBrowser();
  const profile = mkdtempSync(join(tmpdir(), "rein-icon-app-"));
  for (const [name, svg] of APP_ICONS) {
    const source = join(profile, `${name}.svg`);
    writeFileSync(source, svg);
    rasterize(browser, profile, source, join(appDir, `${name}.png`), CANVAS);
  }
  console.log(`已写入壳应用图标：${APP_ICONS.map(([name]) => name + ".png").join(", ")} → apps/nsh-shell/assets/icon`);
}

console.log(`已生成 ${outputs.length} 个文件：${outputs.map((f) => f.replace(`${root}/`, "")).join(", ")}`);
