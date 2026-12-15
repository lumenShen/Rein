// 动作演示媒体「能不能显示」的探针。
//
// 媒体有三种来源（见 `src/data/exerciseMedia.ts`）：包内资产、本地已同步资产（`asset:`），
// 或远程按需下载（NSH 的 `<Image>` 自带磁盘缓存，下载过一次之后离线也能复用）。
//
// ## 为什么这里不再「等三张网络图都探完才放行」
//
// 旧实现要等 `Promise.allSettled` 三个远程请求全部结束，首屏在那之前只画占位。实测每个
// 请求 TTFB 0.5–1.7 s，三个叠起来就是一次可见的启动停顿。
//
// 现在按代价从低到高：
//
//   1. **包内清单非空** → 直接可用（字节就在安装包里），零请求；
//   2. **本地已同步** → 用本地 `asset:` 地址试读（一次读盘、无网络），读到就切本地；
//      本地是毫秒级的，仍然先于远程执行，保证「同步过一次媒体」时永远走本地；
//   3. **远程** → 有远程根就**立即**把 `exerciseMediaReady` 打开（乐观放行），再在后台
//      做一次健康检查：失败就关回去，让界面回到「占位 + 重试」；
//   4. **全失败** → 占位 + 署名，**不发剩下的 1300 多次请求**。
//
// 乐观放行的风险是「完全没网时会先挂一批失败请求」，所以远程地址统一走 jsDelivr 固定
// commit（`Cache-Control: immutable`，命中缓存时**零请求**），单张图失败还会逐张回退到
// raw 同 commit（`ExerciseMedia` 里的 `exerciseMediaFallbackUrl`）。

import { Image, signal } from "nsh";
import { EXERCISE_LIBRARY } from "../data/exercises";
import { BUNDLED_EXERCISE_MEDIA } from "../data/exerciseMediaBundled";
import type { ExerciseMediaSource } from "../data/exerciseMedia";
import {
  exerciseImageUrl,
  exerciseMediaBase,
  exerciseMediaFallbackUrl,
  localAssetExerciseMediaUrl,
  localExerciseMediaAvailable,
  resolveExerciseMedia,
  setExerciseMediaBase,
  setLocalExerciseMedia,
} from "../data/exerciseMedia";

/** 包内媒体清单的条数：>0 表示媒体随包发出，探测可以直接跳过网络。 */
const BUNDLED_MEDIA_COUNT = Object.keys(BUNDLED_EXERCISE_MEDIA).length;

/** 至少有一张演示媒体能加载（包内 / 本地 / 远程）。 */
export const exerciseMediaReady = signal(false);

/** 探到的媒体来源：`"none"` 表示还没探到（或全都失败）。 */
export const exerciseMediaSource = signal<ExerciseMediaSource | "none">("none");

interface HostGlobal {
  /** embedding 注入的宿主配置（见 `src/host/config.ts`）；只读媒体相关的键。 */
  __REIN_HOST__?: { mediaBaseUrl?: string | null };
}

/**
 * 应用启动时读一次 embedding 的媒体地址覆盖。
 *
 * 自建镜像 / 局域网服务器用它换掉默认的地址；写 `null` 表示只用包内 / 本地资产。
 * 没注入或没写这个键时保持默认值。
 */
export function configureExerciseMedia(): void {
  const injected = (globalThis as unknown as HostGlobal).__REIN_HOST__;
  if (injected !== undefined && Object.prototype.hasOwnProperty.call(injected, "mediaBaseUrl")) {
    setExerciseMediaBase(injected.mediaBaseUrl ?? null);
  }
}

let probed = false;
/** 探测是否在跑：并发调用只跑一轮。 */
let probing = false;

/** 探一张图：读到尺寸就算这个地址可用。 */
function mediaReadable(url: string): Promise<boolean> {
  return Promise.resolve()
    .then(() => Image.getSize(url))
    .then(
      () => true,
      () => false,
    );
}

/** 本地试读最多等这么久：读盘正常在毫秒级，等不到就当没有本地资产、直接走远程。 */
const LOCAL_PROBE_TIMEOUT_MS = 400;

/** 给一个探测加上限：超时按「不可用」处理，绝不让它永久挡住首屏。 */
function withProbeTimeout(probe: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  return Promise.race([
    probe,
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);
}

/** 每个部位取一条动作，用 `pick` 换出要探的地址（最多三条，一处一张）。 */
function sampleMediaUrls(pick: (entry: (typeof EXERCISE_LIBRARY)[number]) => string | null): string[] {
  const urls: string[] = [];
  const parts = new Set<string>();
  for (const entry of EXERCISE_LIBRARY) {
    if (parts.has(entry.part)) {
      continue;
    }
    const url = pick(entry);
    if (url === null) {
      continue;
    }
    parts.add(entry.part);
    urls.push(url);
    if (urls.length >= 3) {
      break;
    }
  }
  return urls;
}

/**
 * 本地资产探针：读到一条本地动画就切到本地地址。
 *
 * 只试一次（每部位一条，最多三条）：本地文件是同步脚本整批放的，要么都在、要么都不在。
 * `asset:` 是读盘，没有网络往返。
 */
async function probeLocalAssets(): Promise<boolean> {
  if (localExerciseMediaAvailable()) {
    return true;
  }
  const localSamples = sampleMediaUrls((entry) => localAssetExerciseMediaUrl(entry.gif));
  for (const url of localSamples) {
    if (await mediaReadable(url)) {
      setLocalExerciseMedia(true);
      exerciseMediaSource.set("local");
      return true;
    }
  }
  return false;
}

/**
 * 远程健康检查（后台跑，不阻塞首屏）。
 *
 * 只探一张缩略图：它通了就说明这个来源现在可用；主地址（jsDelivr）失败时试一次回退
 * （raw 同 commit），两边都失败才把 `exerciseMediaReady` 关回去，让界面回到
 * 「占位 + 重试」，而不是让 1300 多张卡片各自去撞失败。
 */
async function verifyRemoteSource(): Promise<void> {
  const first = EXERCISE_LIBRARY.find(
    (entry) => exerciseImageUrl(entry) !== null,
  );
  if (first === undefined) {
    return;
  }
  const resolved = resolveExerciseMedia(first.image);
  if (resolved === null || resolved.source !== "remote") {
    return;
  }
  if (await mediaReadable(resolved.url)) {
    return;
  }
  const fallback = exerciseMediaFallbackUrl(resolved.url);
  if (fallback !== null && (await mediaReadable(fallback))) {
    return;
  }
  // 健康检查失败：关回去。已经加载成功的图片不受影响（NSH 缓存按 URL 保留）。
  if (exerciseMediaSource() === "remote") {
    exerciseMediaReady.set(false);
    exerciseMediaSource.set("none");
  }
}

/**
 * 媒体来源探测。
 *
 * 包内 → 本地（读盘，最多等 `LOCAL_PROBE_TIMEOUT_MS`）→ 远程（乐观放行 + 后台健康检查）。
 */
async function probeMediaSource(): Promise<void> {
  if (BUNDLED_MEDIA_COUNT > 0) {
    setLocalExerciseMedia(false);
    exerciseMediaSource.set("bundled");
    exerciseMediaReady.set(true);
    return;
  }

  // 本地优先：先给读盘一次机会（有上限）。读到就全程离线，不再碰远程。
  if (await withProbeTimeout(probeLocalAssets(), LOCAL_PROBE_TIMEOUT_MS)) {
    exerciseMediaReady.set(true);
    return;
  }

  if (exerciseMediaBase() === null) {
    // 远程被 embedding 关掉了（`mediaBaseUrl: null`）：只剩本地，本地也没有就占位。
    exerciseMediaReady.set(false);
    return;
  }

  // 乐观放行：不等网络往返就把缩略图挂上去；失败由后台健康检查收回。
  exerciseMediaSource.set("remote");
  exerciseMediaReady.set(true);
  void verifyRemoteSource().catch(() => undefined);
}

/**
 * 探一次来源。
 *
 * 幂等：启动时调用一次；之后只有 `retryExerciseMedia()` 会让它再跑一轮。探测在后台
 * 进行，这个函数立即返回，调用方（`App.tsx` 的启动流程）不会被它挡住。
 */
export function probeExerciseMedia(): void {
  if (probed) {
    return;
  }
  probed = true;
  probing = true;
  void probeMediaSource()
    .catch(() => {
      // 探测失败不抛出：界面本来就有占位，用户可以点重试。
    })
    .finally(() => {
      probing = false;
    });
}

/** 单张缩略图的地址（列表用），没有媒体时 `null`。 */
export function exerciseThumbnailUrl(entry: { readonly image: string }): string | null {
  return exerciseImageUrl(entry);
}

/**
 * 预取一组媒体（详情/下一动作）：`Image.prefetch` 把字节读进内存并写进 NSH 的磁盘
 * 缓存，所以「点开动作详情」不再是「等 GIF 下完」。失败静默——预取只是提前做，
 * 不该影响界面；真正显示时失败还有占位。
 *
 * 主地址失败时顺手预取回退地址，下一张卡片用到它时不用再等一轮失败。
 *
 * 说明：**不需要应用自己写缓存文件**。NSH 的 `<Image>` 对 `http(s)` 图片自带磁盘缓存
 * （每应用 256 MiB、按 HTTP 缓存头复用、离线回退已有副本）。配合 jsDelivr 固定 commit 的
 * `immutable` 头，同一张图只下载一次；fs 在 Android/iOS 上本来也写着不可用
 * （`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`），自己落盘这条路不通。
 */
export function prefetchExerciseMedia(urls: readonly (string | null | undefined)[]): void {
  for (const url of urls) {
    if (url === null || url === undefined || url.length === 0) {
      continue;
    }
    void Image.prefetch(url).catch(() => {
      const fallback = exerciseMediaFallbackUrl(url);
      if (fallback !== null) {
        void Image.prefetch(fallback).catch(() => undefined);
      }
    });
  }
}

/**
 * 重新探一次来源：用户点了占位上的「重试」，或者网络恢复了。
 *
 * 不复位 `exerciseMediaReady`——已经能显示的图不该闪回占位；只在这次探成功后保持/打开。
 */
export function retryExerciseMedia(): void {
  if (probing) {
    return;
  }
  probed = false;
  probeExerciseMedia();
}
