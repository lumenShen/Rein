// 底部常驻确认区：无论内容滚到哪里，「登录并同步课表与考试」始终在可见底栏。
//
// 从 `login.tsx` 拆出。它依赖分支 B 的 `canSubmit()`（学号与密码都非空且不在同步中），
// 所以两个组件共用同一份 signal 所有权。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { homeBarSlot } from "../../../lib/systemBars";
import { focusRing, palette } from "../../../theme";
import type { TimetableAccount } from "../../../lib/timetable";

export interface LoginSubmitBarProps {
  readonly narrow: () => boolean;
  readonly syncing: () => boolean;
  readonly showingLoginForm: () => boolean;
  readonly account: () => TimetableAccount | null;
  readonly canSubmit: () => boolean;
  readonly submit: () => void;
  readonly switchingAccount: Signal<boolean>;
}

export function LoginSubmitBar(props: LoginSubmitBarProps) {
  const c = () => palette();
  const { narrow, syncing, showingLoginForm, account, canSubmit, submit, switchingAccount } = props;
  return (
        <If when={showingLoginForm()}>
          <View
            class="flex-col"
            style={{
              gap: 8,
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: narrow() ? homeBarSlot() + 12 : 16,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
              backgroundColor: c().panelBg,
              flexShrink: 0,
            }}
          >
            <View hitSlop={8} focusVisibleStyle={focusRing()}
              role="button"
              testID="timetable-login-submit"
              accessibilityLabel="登录并同步课表与考试"
              accessibilityState={{ disabled: !canSubmit() }}
              onPress={submit}
              class="flex-row items-center justify-center"
              style={{
                height: 42,
                borderRadius: 10,
                backgroundColor: canSubmit() ? c().accent : c().fill4,
              }}
            >
              <Text
                style={{
                  color: canSubmit() ? c().accentContrast : c().label3,
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                {syncing() ? "正在登录并同步…" : "登录并同步课表与考试"}
              </Text>
            </View>

            <If when={account() !== null}>
              <View hitSlop={8} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="返回已绑定账号视图"
                onPress={() => switchingAccount.set(false)}
                class="items-center justify-center"
                style={{ height: 28 }}
              >
                <Text style={{ color: c().label2, fontSize: 12.5 }}>返回当前账号</Text>
              </View>
            </If>
          </View>
        </If>
  );
}
