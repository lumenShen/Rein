// 动作说明（长段中文步骤）的按需加载。
//
// 原来这些步骤和动作索引塞在同一个 820KB 模块字面量（`src/data/exercises.ts`）里，
// 冷启动就要把全部字符串解析并分配一遍；实际上只有打开「动作详情与描述」时才需要它们。
// 现在拆到 `src/data/exerciseInstructions.ts`：第一次打开详情时动态 import()，加载完成后
// 注入 `src/demo/session.ts` 的详情投影；启动期不解析这 480KB。

import { setExerciseInstructions } from "../demo/session";

let loading: Promise<void> | null = null;
let loaded = false;

/** 动作说明是否已经加载完成。 */
export function exerciseInstructionsLoaded(): boolean {
  return loaded;
}

/**
 * 按需加载动作说明。重复调用共享同一个进行中的加载；加载完成后调用 `onLoaded`
 * （用于递增界面里的版本信号，让详情里的 instructions 重新求值）。
 * 失败不会缓存成永久状态：下次打开详情还能重试。
 */
export function ensureExerciseInstructions(onLoaded?: () => void): void {
  if (loaded) {
    onLoaded?.();
    return;
  }
  if (loading === null) {
    loading = import("../data/exerciseInstructions")
      .then((module) => {
        setExerciseInstructions(module.EXERCISE_INSTRUCTIONS);
        loaded = true;
      })
      .catch((error: unknown) => {
        console.warn("动作说明加载失败（详情暂不显示动作步骤）：", error);
        loading = null;
      });
  }
  const current = loading;
  if (onLoaded !== undefined) {
    void current.then(() => {
      if (loaded) onLoaded();
    });
  }
}
