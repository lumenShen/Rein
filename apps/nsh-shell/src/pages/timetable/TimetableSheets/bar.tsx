// 底部常驻确认区：无论内容滚到哪里，「登录并同步课表与考试」始终在可见底栏。

import { View } from "nsh";
import type { Signal } from "nsh";
import { homeBarSlot } from "../../../lib/systemBars";
import type { TimetableAccount } from "../../../lib/timetable";
import { palette } from "../../../theme";
import { AppleButton } from "../../../ui/controls";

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
        <AppleButton
          testID="timetable-login-submit"
          label={syncing() ? "正在登录并同步…" : "登录并同步课表与考试"}
          accessibilityLabel="登录并同步课表与考试"
          accessibilityState={{ disabled: !canSubmit() }}
          disabled={!canSubmit()}
          narrow={narrow()}
          tone="primary"
          size="large"
          fullWidth
          onPress={submit}
          style={{ height: 42, borderRadius: 10 }}
        />

        <If when={account() !== null}>
          <AppleButton
            label="返回当前账号"
            accessibilityLabel="返回已绑定账号视图"
            narrow={narrow()}
            tone="borderless"
            size="small"
            fullWidth
            onPress={() => switchingAccount.set(false)}
          />
        </If>
      </View>
    </If>
  );
}
