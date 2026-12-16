// 关闭守卫弹窗：按用户给的版式列出所有未结束的任务。
//
//  有存在的任务未结束：
//  1. 户外跑 · 5.23 km
//     正在记录 · 12:34 · GPS 良好
//          [停止并保存]   [查看情况]
//          [关闭程序]（灰）      [查看情况]（红/白字）
//
// 只用原生 View/Text，不依赖 Sheet（关闭弹窗必须盖住一切，包括抽屉）。

import { Text, View } from "nsh";

import { lockDetail, lockTitle, type CloseLock, type StopResult } from "../lib/closeGuard";
import { focusRing, palette } from "../theme";

export interface CloseGuardDialogProps {
  readonly locks: readonly CloseLock[];
  readonly mode: "close" | "quit";
  /** 正在停止的那一项；null 表示空闲。 */
  readonly busyId: string | null;
  /** 全部停止进行中（底部按钮）。 */
  readonly confirming: boolean;
  readonly results: readonly StopResult[];
  readonly errors: readonly string[];
  readonly onStop: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onConfirm: () => void;
  readonly onForce: () => void;
  readonly onDismiss: () => void;
  /** 桌面端隐藏到系统托盘继续记录（不退出进程）；可选。 */
  readonly onHideToTray?: () => void;
}

function resultOf(results: readonly StopResult[], id: string): StopResult | null {
  return results.find((result) => result.id === id) ?? null;
}

export function CloseGuardDialog(props: CloseGuardDialogProps) {
  const c = () => palette();
  const first = () => props.locks[0] ?? null;
  const hasError = () => props.errors.length > 0 || props.results.some((r) => !r.ok);

  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 100,
        backgroundColor: "rgba(0,0,0,0.34)",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <View
        role="dialog"
        accessibilityLabel="有存在的任务未结束"
        class="flex-col"
        style={{
          width: "100%",
          maxWidth: 520,
          maxHeight: 640,
          borderRadius: 18,
          padding: 16,
          gap: 12,
          backgroundColor: c().sheetBg,
          boxShadow: c().sheetShadow,
        }}
      >
        <View class="flex-col" style={{ gap: 2 }}>
          <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>
            {props.mode === "quit" ? "退出前还有任务未结束" : "有存在的任务未结束"}
          </Text>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            停止并保存后才会退出；查看情况会回到对应界面，本次关闭取消。
          </Text>
        </View>

        <View class="flex-col" style={{ gap: 10, maxHeight: 420 }}>
          <Each of={props.locks}>
            {(item) => {
              const lock = item();
              const result = resultOf(props.results, lock.id);
              return (
                <View
                  class="flex-col"
                  style={{
                    gap: 6,
                    padding: 12,
                    borderRadius: 10,
                    backgroundColor: c().fill2,
                  }}
                >
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      {`${props.locks.indexOf(lock) + 1}. ${lockTitle(lock)}`}
                    </Text>
                    <View style={{ flex: 1 }} />
                    <If when={lock.scope === "custodial"}>
                      <Text style={{ color: c().warningText, fontSize: 9 }}>远端 · 代管</Text>
                    </If>
                    <If when={result !== null && result.ok}>
                      <Text style={{ color: c().successText, fontSize: 10 }}>已停止</Text>
                    </If>
                  </View>
                  <If when={lockDetail(lock).length > 0}>
                    <Text style={{ color: c().label2, fontSize: 11 }}>{lockDetail(lock)}</Text>
                  </If>
                  <If when={result?.ok === false}>
                    <Text style={{ color: c().dangerText, fontSize: 10 }}>{result?.error}</Text>
                  </If>
                  <View class="flex-row" style={{ gap: 8 }}>
                    <View hitSlop={5} focusVisibleStyle={focusRing()}
                      role="button"
                      testID={`close-stop-${lock.id}`}
                      accessibilityLabel={`停止并保存 ${lockTitle(lock)}`}
                      onPress={() => props.onStop(lock.id)}
                      class="items-center justify-center"
                      style={{
                        flex: 1,
                        height: 34,
                        borderRadius: 8,
                        backgroundColor: c().accent,
                        opacity: props.busyId === lock.id || props.confirming ? 0.6 : 1,
                      }}
                    >
                      <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: "600" }}>
                        {props.busyId === lock.id ? "正在保存…" : "停止并保存"}
                      </Text>
                    </View>
                    <View hitSlop={5} focusVisibleStyle={focusRing()}
                      role="button"
                      testID={`close-open-${lock.id}`}
                      accessibilityLabel={`查看 ${lockTitle(lock)}`}
                      onPress={() => props.onOpen(lock.id)}
                      class="items-center justify-center"
                      style={{
                        flex: 1,
                        height: 34,
                        borderRadius: 8,
                        backgroundColor: c().fill4,
                      }}
                    >
                      <Text style={{ color: c().label1, fontSize: 12 }}>查看情况</Text>
                    </View>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>

        <If when={hasError()}>
          <View class="flex-col" style={{ gap: 4, padding: 10, borderRadius: 8, backgroundColor: c().fill2 }}>
            <Each of={props.errors}>{(message) => (
              <Text style={{ color: c().dangerText, fontSize: 10 }}>{message()}</Text>
            )}</Each>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              可以重试；强制关闭可能丢失未保存的样本。
            </Text>
          </View>
        </If>

        <View class="flex-row items-center" style={{ gap: 10 }}>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="关闭程序"
            onPress={() => props.onConfirm()}
            class="items-center justify-center"
            style={{
              flex: 1,
              height: 40,
              borderRadius: 9,
              backgroundColor: c().fill4,
              opacity: props.confirming ? 0.6 : 1,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600" }}>
              {props.confirming ? "正在停止并保存…" : props.mode === "quit" ? "退出程序" : "关闭程序"}
            </Text>
          </View>
          <View hitSlop={6} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="查看情况"
            onPress={() => {
              const target = first();
              if (target !== null) props.onOpen(target.id);
            }}
            class="items-center justify-center"
            style={{ flex: 1, height: 40, borderRadius: 9, backgroundColor: c().danger }}
          >
            <Text style={{ color: c().dangerContrast, fontSize: 13, fontWeight: "600" }}>查看情况</Text>
          </View>
        </View>

        <If when={hasError()}>
          <View hitSlop={6} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="强制关闭"
            onPress={() => props.onForce()}
            class="items-center justify-center"
            style={{ height: 32, borderRadius: 8, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().dangerText, fontSize: 11, fontWeight: "600" }}>
              强制关闭（可能丢失未保存的样本）
            </Text>
          </View>
        </If>

        <If when={props.mode === "close" && props.onHideToTray !== undefined}>
          <View hitSlop={5} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="隐藏到托盘继续记录"
            onPress={() => props.onHideToTray?.()}
            class="items-center justify-center"
            style={{ height: 34, borderRadius: 8, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
              隐藏到托盘，后台继续记录
            </Text>
          </View>
        </If>

        <View hitSlop={9} focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="取消关闭"
          onPress={() => props.onDismiss()}
          class="items-center justify-center"
          style={{ height: 26 }}
        >
          <Text style={{ color: c().label3, fontSize: 10 }}>取消，继续当前任务</Text>
        </View>
      </View>
    </View>
  );
}
