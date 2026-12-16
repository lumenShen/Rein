// 崩溃恢复视图：配合 NSH 的 `ErrorBoundary` 使用。
//
// 注意：`ErrorBoundary` 的直接 children 表达式只求值一次，所以调用方必须把
// 动态内容放在它下面的内置 `View` 里（见 App.tsx 与 tests/error-boundary-entry.tsx），
// 这样页面切换与信号更新仍然响应式，同时错误会被边界接住。
//
// 两级使用：
// - 根级（App.tsx 的 Window 内）：壳本身出错时兜底；
// - 页面级（AppShell 的 children 出口）：单个页面崩溃时，导航、底栏与其他页面仍然可用。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, palette } from "../theme";

export interface AppCrashViewProps {
  readonly error: unknown;
  readonly narrow?: boolean;
  readonly onRetry?: () => void;
  readonly onHome?: () => void;
}

const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';
const MAX_ERROR_CHARS = 400;

/**
 * 把任意抛出值整理成可显示的两行摘要。
 *
 * `error` 可能是 Error、字符串、对象，甚至是循环引用对象（JSON.stringify 会再抛）。
 * 崩溃视图本身绝不能再因为格式化错误而崩掉。
 */
export function describeError(error: unknown): { name: string; message: string } {
  let name = "Error";
  let message = "";
  if (error instanceof Error) {
    name = error.name || "Error";
    message = error.message || name;
  } else if (typeof error === "string") {
    message = error;
  } else {
    try {
      message = JSON.stringify(error) ?? String(error);
    } catch {
      message = String(error);
    }
  }
  if (typeof message !== "string" || message.length === 0) {
    message = "未知错误";
  }
  if (message.length > MAX_ERROR_CHARS) {
    message = `${message.slice(0, MAX_ERROR_CHARS)}…`;
  }
  return { name: typeof name === "string" && name.length > 0 ? name : "Error", message };
}

function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

function buttonStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    height: narrow ? 44 : 32,
    paddingLeft: narrow ? 16 : 14,
    paddingRight: narrow ? 16 : 14,
    borderRadius: narrow ? 22 : METRICS.radiusCtl,
    backgroundColor: c.ctlBg,
    boxShadow: c.ctlShadow,
  };
}

/** 崩溃恢复视图：只依赖最基础的 View/Text，避免自己再次抛错。 */
export function AppCrashView(props: AppCrashViewProps) {
  const narrow = () => props.narrow === true;
  const detail = () => {
    const info = describeError(props.error);
    return `${info.name}: ${info.message}`;
  };
  return (
    <View
      class="flex-col"
      role="alert"
      accessibilityLabel="页面出错"
      style={{ width: "100%", maxWidth: 880, alignSelf: "center", gap: narrow() ? 12 : 14 }}
    >
      <View class="flex-col" style={{ gap: 4 }}>
        <Text
          style={{
            color: palette().label1,
            fontSize: narrow() ? 20 : 18,
            fontWeight: 600,
          }}
        >
          出了点问题
        </Text>
        <Text style={{ color: palette().label2, fontSize: 12 }}>
          {props.onHome
            ? "这个页面刚才出错了，其他功能没有受影响。可以重试，或回到首页继续使用。"
            : "应用刚才出错了。其余数据仍在本机，可以重试恢复。"}
        </Text>
      </View>

      <View style={cardStyle(narrow())}>
        <View
          style={{
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 8,
            backgroundColor: palette().fill3,
          }}
        >
          <Text style={{ color: palette().label1, fontSize: 11, fontFamily: MONO_FONT }}>
            {detail()}
          </Text>
        </View>

        <View class="flex-row items-center" style={{ flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          {props.onRetry ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              testID="crash-retry"
              accessibilityLabel="重试"
              onPress={() => props.onRetry?.()}
              class="flex-row items-center justify-center"
              style={buttonStyle(narrow())}
              hoverStyle={{ backgroundColor: palette().fill2 }}
            >
              <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 12 }}>重试</Text>
            </View>
          ) : null}
          {props.onHome ? (
            <View focusVisibleStyle={focusRing()}
              role="button"
              testID="crash-home"
              accessibilityLabel="回到首页"
              onPress={() => props.onHome?.()}
              class="flex-row items-center justify-center"
              style={buttonStyle(narrow())}
              hoverStyle={{ backgroundColor: palette().fill2 }}
            >
              <Text style={{ color: palette().label1, fontSize: narrow() ? 15 : 12 }}>回到首页</Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}
