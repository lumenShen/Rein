// 把纯 TS 订阅源桥接成 NSH 信号版本号：组件函数内调用一次即可在任意 JSX 读取处订阅。
import { cleanup, effect, signal } from "nsh";

export function useRuntimeTick(
  subscribe: (listener: () => void) => () => void,
): () => number {
  const version = signal(0);
  effect(() => {
    const unsubscribe = subscribe(() => version.update((v) => v + 1));
    cleanup(unsubscribe);
  });
  return () => version();
}
