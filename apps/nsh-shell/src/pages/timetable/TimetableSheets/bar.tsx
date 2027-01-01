// 底部常驻确认区：无论内容滚到哪里，「登录并同步课表与考试」始终在可见底栏。

import type { Signal } from "nsh";
import type { TimetableAccount } from "../../../lib/timetable";
import { AppleButton } from "../../../ui/controls";
import { SheetFooter } from "../../../ui/ios27";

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
  const { narrow, syncing, showingLoginForm, account, canSubmit, submit, switchingAccount } = props;
  return (
    <If when={showingLoginForm()}>
      <SheetFooter narrow={narrow()} gap={8}>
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
      </SheetFooter>
    </If>
  );
}
