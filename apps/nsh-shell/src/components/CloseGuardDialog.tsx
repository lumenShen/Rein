// 关闭守卫弹窗（统一委托至 Apple iOS 27 `IosAlert` + `IosButton`）。
// 关闭弹窗盖住一切（zIndex 100），列出所有未结束的任务并提供逐项停止或全部关闭入口。

import { Text, View } from "nsh";

import { lockDetail, lockTitle, type CloseLock, type StopResult } from "../lib/closeGuard";
import { palette } from "../theme";
import { IosAlert, IosButton } from "../ui/ios27";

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
    <IosAlert
      open
      title={props.mode === "quit" ? "退出前还有任务未结束" : "有存在的任务未结束"}
      accessibilityLabel="有存在的任务未结束"
      message="停止并保存后才会退出；查看情况会回到对应界面，本次关闭取消。"
      maxWidth={520}
      zIndex={100}
      closeOnBackdrop={false}
      panelStyle={{ maxHeight: 640 }}
      actions={[]}
    >
      <View class="flex-col" style={{ gap: 10 }}>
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
                    borderRadius: 16,
                    backgroundColor: c().fill2,
                  }}
                >
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
                      {`${props.locks.indexOf(lock) + 1}. ${lockTitle(lock)}`}
                    </Text>
                    <View style={{ flex: 1 }} />
                    <If when={lock.scope === "custodial"}>
                      <Text style={{ color: c().warningText, fontSize: 10 }}>远端 · 代管</Text>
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
                    <IosButton
                      testID={`close-stop-${lock.id}`}
                      label={props.busyId === lock.id ? "正在保存…" : "停止并保存"}
                      accessibilityLabel={`停止并保存 ${lockTitle(lock)}`}
                      size="medium"
                      variant="borderedProminent"
                      grow
                      onPress={() => props.onStop(lock.id)}
                      style={{ opacity: props.busyId === lock.id || props.confirming ? 0.6 : 1 }}
                    />
                    <IosButton
                      testID={`close-open-${lock.id}`}
                      label="查看情况"
                      accessibilityLabel={`查看 ${lockTitle(lock)}`}
                      size="medium"
                      variant="bordered"
                      grow
                      onPress={() => props.onOpen(lock.id)}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
        </View>

        <If when={hasError()}>
          <View class="flex-col" style={{ gap: 4, padding: 10, borderRadius: 12, backgroundColor: c().fill2 }}>
            <Each of={props.errors}>{(message) => (
              <Text style={{ color: c().dangerText, fontSize: 10 }}>{message()}</Text>
            )}</Each>
            <Text style={{ color: c().label3, fontSize: 10 }}>
              可以重试；强制关闭可能丢失未保存的样本。
            </Text>
          </View>
        </If>

        <View class="flex-row items-center" style={{ gap: 10 }}>
          <IosButton
            label={props.confirming ? "正在停止并保存…" : props.mode === "quit" ? "退出程序" : "关闭程序"}
            accessibilityLabel="关闭程序"
            size="large"
            variant="bordered"
            grow
            onPress={() => props.onConfirm()}
            style={{ height: 44, borderRadius: 22, opacity: props.confirming ? 0.6 : 1 }}
          />
          <IosButton
            label="查看情况"
            accessibilityLabel="查看情况"
            size="large"
            variant="borderedProminent"
            role="destructive"
            grow
            onPress={() => {
              const target = first();
              if (target !== null) props.onOpen(target.id);
            }}
            style={{ height: 44, borderRadius: 22 }}
          />
        </View>

        <If when={hasError()}>
          <IosButton
            label="强制关闭（可能丢失未保存的样本）"
            accessibilityLabel="强制关闭"
            size="medium"
            variant="bordered"
            role="destructive"
            fullWidth
            onPress={() => props.onForce()}
          />
        </If>

        <If when={props.mode === "close" && props.onHideToTray !== undefined}>
          <IosButton
            label="隐藏到托盘，后台继续记录"
            accessibilityLabel="隐藏到托盘继续记录"
            size="medium"
            variant="bordered"
            fullWidth
            onPress={() => props.onHideToTray?.()}
          />
        </If>

        <IosButton
          label="取消，继续当前任务"
          accessibilityLabel="取消关闭"
          size="small"
          variant="borderless"
          fullWidth
          onPress={() => props.onDismiss()}
        />
      </View>
    </IosAlert>
  );
}
