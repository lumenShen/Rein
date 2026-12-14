// 崩溃边界测试入口：验证页面级错误被拦住后，可重试或回到首页恢复。
import { ErrorBoundary, Text, View, mount, signal } from "nsh";
import type { JSX } from "nsh";

import { AppCrashView } from "../src/components/AppErrorBoundary";

let shouldThrowOnce = false;

function OneShotCrash(): JSX.Element {
  if (shouldThrowOnce) {
    shouldThrowOnce = false;
    throw new Error("一次性渲染错误");
  }
  return <Text>一次性页面已恢复</Text>;
}

function AlwaysCrash(): JSX.Element {
  throw new Error("永久渲染错误：数据异常");
}

function Harness() {
  const mode = signal<"ok" | "oneshot" | "boom">("ok");
  const homeCount = signal(0);
  return (
    <View style={{ flex: 1, padding: 20, gap: 12 }}>
      <Text testID="home-count">{`home=${homeCount()}`}</Text>
      <Text testID="mode-label">{`mode=${mode()}`}</Text>
      <ErrorBoundary
        fallback={(error, reset) => (
          <AppCrashView
            error={error}
            narrow={false}
            onRetry={reset}
            onHome={() => {
              homeCount.update((value) => value + 1);
              mode.set("ok");
              reset();
            }}
          />
        )}
      >
        <View>
          {mode() === "ok" ? (
            <Text>正常内容</Text>
          ) : mode() === "oneshot" ? (
            <OneShotCrash />
          ) : (
            <AlwaysCrash />
          )}
        </View>
      </ErrorBoundary>

      <View
        role="button"
        testID="trigger-oneshot"
        accessibilityLabel="触发一次性崩溃"
        onPress={() => {
          shouldThrowOnce = true;
          mode.set("oneshot");
        }}
      >
        <Text>触发一次性崩溃</Text>
      </View>
      <View
        role="button"
        testID="trigger-boom"
        accessibilityLabel="触发永久崩溃"
        onPress={() => mode.set("boom")}
      >
        <Text>触发永久崩溃</Text>
      </View>
    </View>
  );
}

mount(Harness);
