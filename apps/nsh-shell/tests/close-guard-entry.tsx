// 关闭守卫弹窗的测试入口：静态锁 + 本地结果。
//
// 不测窗口 API（nsh test 里没有真实 closePress），只测弹窗版式与动作接线；
// 窗口拦截的真机行为在 Windows 上手测。

import { Text, View, mount, signal } from "nsh";

import { CloseGuardDialog } from "../src/components/CloseGuardDialog";
import type { CloseLock, StopResult } from "../src/lib/closeGuard";

function Harness() {
  const results = signal<readonly StopResult[]>([]);
  const opened = signal("");
  const locks: CloseLock[] = [
    {
      id: "run",
      title: "户外跑 · 5.23 km",
      detail: "正在记录 · 12:34 · GPS 良好",
      blocking: true,
      scope: "owned",
      stopAndSave: async () => undefined,
      open: () => undefined,
    },
    {
      id: "focus",
      title: "番茄钟 · 专注 18:42",
      detail: "手机已离线 · 最后同步 2 分钟前",
      blocking: true,
      scope: "custodial",
      stopAndSave: async () => undefined,
      open: () => undefined,
    },
  ];
  return (
    <View style={{ flex: 1 }}>
      <CloseGuardDialog
        locks={locks}
        mode="close"
        busyId={null}
        confirming={false}
        results={results()}
        errors={[]}
        onStop={(id) => results.set([...results(), { id, ok: true }])}
        onOpen={(id) => opened.set(id)}
        onConfirm={() => undefined}
        onForce={() => undefined}
        onDismiss={() => undefined}
      />
      <Text testID="opened" style={{ position: "absolute", left: 4, top: 4 }}>
        {opened()}
      </Text>
    </View>
  );
}

mount(Harness);
