// 动作演示媒体「在不在」的探针。
//
// 媒体文件不在仓库里（版权属于 Gym visual），按需用 `scripts/sync-exercise-media.mjs`
// 同步。整批都没同步时，界面不该为几十张卡片各发一次 404：这里先探几张，探到任意一张
// 才让卡片与详情去加载；探不到就一直是占位 + 署名。
//
// 只探一次，不重试：同步媒体是用户在有网络时主动做的，应用运行中不会凭空多出文件。

import { Image, signal } from "nsh";
import { EXERCISE_LIBRARY } from "../data/exercises";
import { exerciseImageUrl } from "../data/exerciseMedia";

/** 媒体是否已随应用提供（至少一张能加载）。 */
export const exerciseMediaReady = signal(false);

let probed = false;

/** 探几张缩略图（不同部位各一张）：任意一张成功就打开 `exerciseMediaReady`。 */
export function probeExerciseMedia(): void {
  if (probed) {
    return;
  }
  probed = true;
  const samples: string[] = [];
  const parts = new Set<string>();
  for (const entry of EXERCISE_LIBRARY) {
    if (parts.has(entry.part)) {
      continue;
    }
    const url = exerciseImageUrl(entry);
    if (url === null) {
      continue;
    }
    parts.add(entry.part);
    samples.push(url);
    if (samples.length >= 3) {
      break;
    }
  }
  if (samples.length === 0) {
    return;
  }
  void Promise.allSettled(samples.map((url) => Image.getSize(url))).then((results) => {
    if (results.some((result) => result.status === "fulfilled")) {
      exerciseMediaReady.set(true);
    }
  });
}
