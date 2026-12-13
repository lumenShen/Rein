// 动作演示媒体「能不能显示」的探针。
//
// 媒体有三种来源（见 `src/data/exerciseMedia.ts`）：包内资产、本地已同步资产（`asset:`），
// 或远程按需下载（NSH 的 `<Image>` 自带磁盘缓存，下载过一次之后离线也能复用）。三种都不
// 保证有——包内清单可能是空的，本地可能没同步，远程也可能连不上。所以界面在动手加载之前
// 先探几张（不同部位各一张），顺序是「先离线、再联网」：
//
//   - 包内清单非空 → 直接可用，不探；
//   - 本地动画能读到 → 走本地地址（**默认启用**：同步过媒体就不联网、不怕断网）；
//   - 本地读不到 → 远程缩略图；
//   - 全失败 → 一直占位 + 署名，**不发剩下的 1300 多次请求**。
//
// 只探一次，不重试：一次整批失败说明这个来源现在不可用（没网 / 服务端没放媒体），
// 让用户自己在详情里点「重试」比替他把 1324 个请求排进队列更诚实。

import { Image, signal } from "nsh";
import { EXERCISE_LIBRARY } from "../data/exercises";
import { BUNDLED_EXERCISE_MEDIA } from "../data/exerciseMediaBundled";
import type { ExerciseMediaSource } from "../data/exerciseMedia";
import {
  exerciseImageUrl,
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
 * 自建镜像 / 局域网服务器用它换掉默认的 raw 地址；写 `null` 表示只用包内 / 本地资产。
 * 没注入或没写这个键时保持默认值。
 */
export function configureExerciseMedia(): void {
  const injected = (globalThis as unknown as HostGlobal).__REIN_HOST__;
  if (injected !== undefined && Object.prototype.hasOwnProperty.call(injected, "mediaBaseUrl")) {
    setExerciseMediaBase(injected.mediaBaseUrl ?? null);
  }
}

let probed = false;

/** 探一组地址：任意一个能读到尺寸就算这个来源可用。 */
function anyMediaReadable(urls: readonly string[]): Promise<boolean> {
  if (urls.length === 0) {
    return Promise.resolve(false);
  }
  return Promise.allSettled(
    urls.map((url) => Promise.resolve().then(() => Image.getSize(url))),
  ).then((results) => results.some((result) => result.status === "fulfilled"));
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
 * 媒体来源探测，按「离线优先」的顺序：
 *
 *   1. 包内清单非空 → 直接算可用（媒体就在安装包里，`asset:` 读不到才是异常）；
 *   2. 本地资产：同步过的 `assets/exercises/` 用每部位一条**动画**试读，读到就用本地；
 *   3. 远程：每部位一条缩略图试读，成功才让 1300 多张卡片去加载。
 *
 * 本地排在远程前面是「默认启用」的含义：只要同步过一次媒体，`nsh run` 起来就是动画，
 * 不用等网络，也不怕断网。本地探针失败（打包后没有这些文件）就自动退回远程。
 */
async function probeMediaSource(): Promise<void> {
  // 包内清单非空时**不用探**：这一步省掉的是首屏最贵的一次等待——原来动作库要等三个
  // 网络往返（哪怕媒体是本地的）才肯把缩略图挂上去。
  if (BUNDLED_MEDIA_COUNT > 0) {
    setLocalExerciseMedia(false);
    exerciseMediaSource.set("bundled");
    exerciseMediaReady.set(true);
    return;
  }
  if (!localExerciseMediaAvailable()) {
    const localSamples = sampleMediaUrls((entry) => localAssetExerciseMediaUrl(entry.gif));
    if (await anyMediaReadable(localSamples)) {
      setLocalExerciseMedia(true);
      exerciseMediaSource.set("local");
      exerciseMediaReady.set(true);
      return;
    }
  }
  const remoteSamples: { url: string; source: ExerciseMediaSource }[] = [];
  const parts = new Set<string>();
  for (const entry of EXERCISE_LIBRARY) {
    if (parts.has(entry.part)) {
      continue;
    }
    const resolved = resolveExerciseMedia(entry.image);
    if (resolved === null) {
      continue;
    }
    parts.add(entry.part);
    remoteSamples.push(resolved);
    if (remoteSamples.length >= 3) {
      break;
    }
  }
  if (remoteSamples.length === 0) {
    return;
  }
  const results = await Promise.allSettled(
    remoteSamples.map((sample) => Promise.resolve().then(() => Image.getSize(sample.url))),
  );
  const index = results.findIndex((result) => result.status === "fulfilled");
  if (index >= 0) {
    exerciseMediaSource.set(remoteSamples[index]!.source);
    exerciseMediaReady.set(true);
  }
}

/** 探几张缩略图（不同部位各一张）：本地优先，失败再试远程。 */
export function probeExerciseMedia(): void {
  if (probed) {
    return;
  }
  probed = true;
  void probeMediaSource();
}

/** 单张缩略图的地址（列表用），没有媒体时 `null`。 */
export function exerciseThumbnailUrl(entry: { readonly image: string }): string | null {
  return exerciseImageUrl(entry);
}

/**
 * 预取一组媒体（详情/下一动作）：`Image.prefetch` 把字节读进内存并写进 NSH 的磁盘
 * 缓存，所以「点开动作详情」不再是「等 97 KB 的 GIF 下完」。失败静默——预取只是
 * 提前做，不该影响界面；真正显示时失败还有占位。
 *
 * 说明：**不需要应用自己写缓存文件**。NSH 的 `<Image>` 对 `http(s)` 图片自带磁盘缓存
 * （每应用 256 MiB、按 HTTP 缓存头复用、离线回退已有副本），而 fs 在 Android/iOS 上
 * 本来也写着不可用（`ERR_FEATURE_UNAVAILABLE_ON_PLATFORM`）。省流量的正确做法就是
 * 走这套缓存 + 提前预取，不是自己落盘一份。
 */
export function prefetchExerciseMedia(urls: readonly (string | null | undefined)[]): void {
  for (const url of urls) {
    if (url === null || url === undefined || url.length === 0) {
      continue;
    }
    void Image.prefetch(url).catch(() => undefined);
  }
}

/**
 * 重新探一次来源：用户点了占位上的「重试」，或者网络恢复了。
 *
 * 不复位 `exerciseMediaReady`——已经能显示的图不该闪回占位；只在这次探成功后保持/打开。
 */
export function retryExerciseMedia(): void {
  probed = false;
  probeExerciseMedia();
}
