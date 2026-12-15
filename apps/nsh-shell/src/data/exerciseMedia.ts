// 动作演示媒体的地址换算（纯函数，不依赖 NSH，方便在 node 里测）。
//
// 上游数据集只给**相对路径**（`videos/0001-2gPfomN.gif`、`images/0001-2gPfomN.jpg`），
// 媒体文件本身不随仓库提交：版权属于 Gym visual，不在 MIT 之内（见
// `assets/exercises/NOTICE.txt`）。所以这里只负责「给得出地址就显示」，来源按优先级分三层：
//
//   1. **包内资产**：`assets/exercises/<相对路径>` 被 `exerciseMediaBundled.ts` 静态
//      import 过，构建时随包发出 → `asset:/assets/exercises/…`。全离线安装包走这条
//      （生成方式见 `scripts/build-exercise-media-bundle.mjs`）。
//   2. **本地资产**（默认启用）：同步脚本把媒体放进 `assets/exercises/`，但**没有**进包内
//      清单（清单默认是空表）。开发宿主与手工组装的包仍能按 `asset:/assets/exercises/…`
//      读到这些文件，所以只要探针在小样上读到了，就优先走本地：离线、零网络、立刻出动画。
//      打包后这些文件不随包发出（`nsh package` 只带被 import 的资产），探针失败即退回远程。
//   3. **远程按需**：jsDelivr 固定 commit 地址 → `https://cdn.jsdelivr.net/gh/…@<sha>`，
//      同一 commit 的上游 raw 地址作为回退。NSH 的 `<Image>` 自带磁盘缓存（每个应用
//      256 MiB、按 HTTP 缓存头复用，见 https://nsh.dev/docs/images-and-assets ），所以
//      「下载过一次，之后离线也能看」不需要应用自己写缓存代码。
//
//      为什么不再用 `raw.githubusercontent.com/.../main`：raw 的响应头是
//      `Cache-Control: max-age=300`，NSH 的缓存严格按头走——启动 5 分钟之后每张图都要重新
//      发一次条件请求（实测 TTFB 0.5–1.7 s），1324 张图叠起来就是「每次启动都要等很久」。
//      固定 commit 的 jsDelivr 返回 `Cache-Control: public, max-age=31536000, immutable`，
//      下载一次一年内不再发请求；固定 commit 也保证上游改 `main` 不会让缓存失效。
//      地址可以被 embedding 覆盖成自建镜像：`__REIN_HOST__.mediaBaseUrl`
//      （见 `src/lib/exerciseMedia.ts`）。
//   4. **没有**：三层都给不出地址时返回 `null`，界面画占位 + 署名，不发任何请求。
//
// 关键点：`asset:` 地址只在开发宿主里「文件在就能读」，打包后只有被 import 的文件才
// 存在（`docs/design/workout-immersive.md` §5.2/§9）。所以「有没有打包」不能靠猜：包内
// 走 `exerciseMediaBundled.ts` 这份显式清单（生成的，不是手写的），本地资产走探针实测
// （`setLocalExerciseMedia`，见 `src/lib/exerciseMedia.ts`），两者都失败才退回远程。

import { BUNDLED_EXERCISE_MEDIA } from "./exerciseMediaBundled";

/** 包内媒体在应用里的根目录（对应 `assets/exercises/`）。 */
export const EXERCISE_MEDIA_ROOT = "asset:/assets/exercises";

/** 演示媒体的版权标注：只要界面上留了位就必须署名。 */
export const EXERCISE_MEDIA_ATTRIBUTION = "© Gym visual — https://gymvisual.com/";

/**
 * 媒体数据集的固定 commit。
 *
 * 取的是上游**唯一一次媒体提交**（`6990c56`，2026-07-08 导入 1324 条动作与全部 2648 个媒体
 * 文件）。此后上游只改过 `data/exercises.json` 的多语言说明与 README，媒体一个字节都没动
 * （逐文件比对过 sha），所以固定在这里与 `main` 的内容等价，但缓存可以 immutable。
 *
 * 换数据集版本时**同时**改这里和 `assets/exercises/exercises.json`：媒体路径里的 id-hash
 * 与 `media_id` 都来自同一份上游快照，只换一边会出现 404。
 */
export const EXERCISE_MEDIA_COMMIT = "6990c56f86b72c3535b539ddfec7c51a245101c6";

/**
 * 远程媒体的默认根地址。
 *
 * jsDelivr 固定 commit：响应 `Cache-Control: public, max-age=31536000, immutable`，
 * NSH 的图片磁盘缓存按头复用，**同一张图只下载一次**（这就是「下载过一次就本地落盘」的
 * 实现——比应用自己写一遍缓存更可靠，因为缓存还在 NDK/系统侧）。不选 raw 的 `main`：
 * raw 只有 `max-age=300`，5 分钟后每张图都要重新校验，首屏直接卡在网络往返上。
 *
 * 要改成自建镜像或 CDN 时用 `setExerciseMediaBase()`（`src/lib/exerciseMedia.ts` 从
 * `__REIN_HOST__.mediaBaseUrl` 读）。
 */
export const EXERCISE_MEDIA_REMOTE_BASE = `https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@${EXERCISE_MEDIA_COMMIT}`;

/**
 * 远程媒体的回退根地址：同一 commit 的上游 raw。
 *
 * 只在 jsDelivr 不可用（国内网络、CDN 故障、404）时逐张退回。它也固定 commit，
 * 所以响应内容与主地址完全一致，不会出现「主地址一版、回退另一版」。
 */
export const EXERCISE_MEDIA_REMOTE_FALLBACK = `https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/${EXERCISE_MEDIA_COMMIT}`;

/** 媒体的来源：包内资产、包外本地资产（已同步但没进清单），还是远程按需。 */
export type ExerciseMediaSource = "bundled" | "local" | "remote";

/** 一条媒体解析结果。 */
export interface ResolvedExerciseMedia {
  readonly url: string;
  readonly source: ExerciseMediaSource;
}

let remoteBase: string | null = EXERCISE_MEDIA_REMOTE_BASE;

/**
 * 远程回退根：主地址（jsDelivr）失败时逐张退回这里。
 *
 * 只有在用户没有用 `setExerciseMediaBase()` 覆盖主地址时才生效——自建镜像的部署者自己
 * 决定回退，不该被塞回上游 raw。
 */
let remoteFallback: string | null = EXERCISE_MEDIA_REMOTE_FALLBACK;

/**
 * 本地资产（`assets/exercises/` 里已同步的文件）是否可用。
 *
 * 默认 **关闭**：这份媒体不进 git（© Gym visual），打包时也不随包发出，所以「文件在不在」
 * 只能实测——由 `src/lib/exerciseMedia.ts` 的探针在小样上读一次后再打开
 * （`setLocalExerciseMedia(true)`）。打开后地址优先用 `asset:`：离线、零网络、点开就是
 * 动画，而不是先等一次网络往返。
 *
 * 默认关闭也是为了让纯函数（node 测试、没有宿主环境的调用方）保持原来的解析结果。
 */
let localAssets = false;

/** 打开 / 关掉本地资产来源。探针成功（文件确实在）时由 `src/lib/exerciseMedia.ts` 调用。 */
export function setLocalExerciseMedia(available: boolean): void {
  localAssets = available;
}

/** 当前是否在用本地资产（`asset:/assets/exercises/…`）。 */
export function localExerciseMediaAvailable(): boolean {
  return localAssets;
}

/**
 * 相对路径 → 本地资产地址（不看开关，给探针用）。
 *
 * 探针要能在「还没打开本地资产」的时候先试一次这张图读不读得到，所以这里不做开关判断。
 */
export function localAssetExerciseMediaUrl(path: string): string | null {
  const normalized = normalizeExerciseMediaPath(path);
  return normalized === null ? null : `${EXERCISE_MEDIA_ROOT}/${normalized}`;
}

/**
 * 换远程媒体根（`null` = 关掉远程来源：只用包内 / 本地资产，不发任何网络请求）。
 *
 * 换根同时**关掉回退**：自建镜像的部署者既然指定了主地址，就不该再有第二个地址被
 * 悄悄请求。要恢复默认（jsDelivr + raw 回退）时传 `EXERCISE_MEDIA_REMOTE_BASE`。
 *
 * 只影响之后解析的地址：已经在显示的图片由 NSH 自己的缓存负责，不会被打断。
 */
export function setExerciseMediaBase(base: string | null): void {
  const trimmed = base?.trim() ?? "";
  remoteBase = trimmed.length === 0 ? null : trimmed.replace(/\/+$/, "");
  remoteFallback = remoteBase === EXERCISE_MEDIA_REMOTE_BASE ? EXERCISE_MEDIA_REMOTE_FALLBACK : null;
}

/** 当前的远程媒体根（`null` = 关掉了远程来源）。 */
export function exerciseMediaBase(): string | null {
  return remoteBase;
}

/** 当前的远程回退根（`null` = 没有回退：自建镜像或已关掉远程）。 */
export function exerciseMediaFallbackBase(): string | null {
  return remoteFallback;
}

/**
 * 相对路径归一化：上游写 `videos/…`，偶尔带前导斜杠或空白。
 *
 * 返回 `null` 表示这条动作没有媒体（空路径）。
 */
export function normalizeExerciseMediaPath(path: string): string | null {
  const trimmed = path.trim().replace(/^\/+/, "");
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * 相对路径 → 实际地址，附带来源。
 *
 * 顺序：包内清单（离线可靠）→ 本地资产（已同步、探针实测可读）→ 远程根（按需下载）；
 * 都没有就是 `null`。
 */
export function resolveExerciseMedia(path: string): ResolvedExerciseMedia | null {
  const normalized = normalizeExerciseMediaPath(path);
  if (normalized === null) {
    return null;
  }
  const bundled = BUNDLED_EXERCISE_MEDIA[normalized];
  if (bundled !== undefined) {
    return { url: bundled.url, source: "bundled" };
  }
  if (localAssets) {
    return { url: `${EXERCISE_MEDIA_ROOT}/${normalized}`, source: "local" };
  }
  if (remoteBase !== null) {
    return { url: `${remoteBase}/${normalized}`, source: "remote" };
  }
  return null;
}

/** 相对路径 → 地址；`null` = 这条动作没有可用的媒体。 */
export function exerciseMediaUrl(path: string): string | null {
  return resolveExerciseMedia(path)?.url ?? null;
}

/**
 * 一条**已解析**的媒体地址失败时该退到哪；`null` = 没有回退。
 *
 * 只有主地址是默认 jsDelivr 根时才回退到 raw 同 commit：
 *
 *   - 包内 `asset:` / 本地 `asset:` 不回退——它们要么在、要么整批不在，退回网络会掩盖
 *     「同步脚本没跑」这件事；
 *   - 自定义镜像（`setExerciseMediaBase` 换过根）不回退——部署者自己决定回退，不该被
 *     悄悄请求上游；
 *   - 回退地址本身（已经是 raw）不再回退，避免循环。
 */
export function exerciseMediaFallbackUrl(url: string): string | null {
  if (remoteBase === null || remoteFallback === null) {
    return null;
  }
  if (remoteBase !== EXERCISE_MEDIA_REMOTE_BASE || !url.startsWith(`${remoteBase}/`)) {
    return null;
  }
  const path = url.slice(remoteBase.length + 1);
  return path.length === 0 ? null : `${remoteFallback}/${path}`;
}

/** 动画（GIF）的地址。 */
export function exerciseGifUrl(entry: { readonly gif: string }): string | null {
  return exerciseMediaUrl(entry.gif);
}

/** 动画（GIF）失败时的回退地址；`null` = 没有回退。 */
export function exerciseGifFallbackUrl(entry: { readonly gif: string }): string | null {
  const url = exerciseGifUrl(entry);
  return url === null ? null : exerciseMediaFallbackUrl(url);
}

/** 180×180 缩略图：列表里用它，动画留给详情。 */
export function exerciseImageUrl(entry: { readonly image: string }): string | null {
  return exerciseMediaUrl(entry.image);
}

/** 180×180 缩略图失败时的回退地址；`null` = 没有回退。 */
export function exerciseImageFallbackUrl(entry: { readonly image: string }): string | null {
  const url = exerciseImageUrl(entry);
  return url === null ? null : exerciseMediaFallbackUrl(url);
}
