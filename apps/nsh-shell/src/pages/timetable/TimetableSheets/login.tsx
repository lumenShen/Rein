// 教务登录与账号管理浮层：适配器选择、账号密码登录（掩码切换 / 验证码 / 记住密码）、
// 已绑定账号的同步与退出、同步进度与错误横幅。

import { Scroll, Text, View, effect, signal } from "nsh";
import { Sheet } from "nsh/base";
import { Icon } from "../../../components/Icon";
import {
  listSchoolSystems,
  type SchoolSystemInfo,
  type TimetableAccount,
  type TimetableSyncSummary,
} from "../../../lib/timetable";
import { homeBarSlot } from "../../../lib/systemBars";
import { focusRing, METRICS, palette } from "../../../theme";
import { AppleNoticeBanner } from "../../../ui/controls";
import { sheetGrabberStyle } from "../../../ui/surfaces";
import { BoundAccountView } from "./bound";
import { LoginFormView } from "./form";
import { LoginSubmitBar } from "./bar";

export interface TimetableLoginSubmitPayload {
  readonly systemKind: string;
  readonly baseUrl: string;
  readonly username: string;
  readonly password: string;
  readonly captcha: string;
  readonly rememberPassword: boolean;
  readonly autoProjectToAgenda: boolean;
}

export interface TimetableLoginSheetProps {
  readonly open: () => boolean;
  readonly narrow: () => boolean;
  readonly initialSystemKind?: () => string | null;
  readonly account: () => TimetableAccount | null;
  readonly autoProjectToAgenda: () => boolean;
  readonly lastSyncSummary: () => TimetableSyncSummary | null;
  readonly syncing: () => boolean;
  readonly progressLabel: () => string | null;
  readonly error: () => string | null;
  readonly captchaDataUrl: () => string | null;
  readonly onClose: () => void;
  readonly onSubmitLogin: (payload: TimetableLoginSubmitPayload) => void;
  readonly onRefreshCaptcha: (systemKind: string, baseUrl: string) => void;
  readonly onSyncExisting: () => void;
  readonly onToggleAutoProject: (enabled: boolean) => void;
  readonly onLogout: (clearSyncedData: boolean) => void;
}

export function TimetableLoginSheet(props: TimetableLoginSheetProps) {
  const c = () => palette();
  const systems = (): readonly SchoolSystemInfo[] => listSchoolSystems();
  const defaultSystem = () => systems()[0];

  const switchingAccount = signal(false);
  const selectedKind = signal(defaultSystem()?.kind ?? "guet-supwisdom-eams5");
  const baseUrl = signal(defaultSystem()?.defaultBaseUrl ?? "https://bkjwtest.guet.edu.cn");
  const username = signal("");
  const password = signal("");
  const captcha = signal("");
  const showPassword = signal(false);
  const rememberPassword = signal(false);
  const confirmLogout = signal(false);
  const clearDataOnLogout = signal(false);

  let wasOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (!isOpen) {
      wasOpen = false;
      confirmLogout.set(false);
      return;
    }
    if (wasOpen) return;
    wasOpen = true;

    const preferredKind = props.initialSystemKind?.() ?? null;
    const preferredSpec = preferredKind
      ? systems().find((s) => s.kind === preferredKind)
      : undefined;
    const acc = props.account();

    if (preferredSpec) {
      selectedKind.set(preferredSpec.kind);
      baseUrl.set(preferredSpec.defaultBaseUrl);
      if (acc && acc.systemKind === preferredSpec.kind) {
        username.set(acc.username);
        rememberPassword.set(acc.rememberPassword);
      }
      switchingAccount.set(true);
    } else if (acc) {
      selectedKind.set(acc.systemKind);
      baseUrl.set(acc.baseUrl);
      username.set(acc.username);
      rememberPassword.set(acc.rememberPassword);
      switchingAccount.set(false);
    } else {
      const def = defaultSystem();
      if (def) {
        selectedKind.set(def.kind);
        baseUrl.set(def.defaultBaseUrl);
      }
      switchingAccount.set(true);
    }
    captcha.set("");
  });

  const activeSpec = () =>
    systems().find((s) => s.kind === selectedKind()) ?? defaultSystem();

  const showingLoginForm = () => props.account() === null || switchingAccount();

  const handleSelectSchool = (spec: SchoolSystemInfo) => {
    selectedKind.set(spec.kind);
    baseUrl.set(spec.defaultBaseUrl);
  };

  const canSubmit = () =>
    !props.syncing() && username().trim().length > 0 && password().length > 0;

  const submit = () => {
    if (!canSubmit()) return;
    props.onSubmitLogin({
      systemKind: selectedKind(),
      baseUrl: baseUrl().trim() || activeSpec()?.defaultBaseUrl || "",
      username: username().trim(),
      // 密码严禁 trim：桂电口令可能以句点或空格结尾
      password: password(),
      captcha: captcha().trim(),
      rememberPassword: rememberPassword(),
      autoProjectToAgenda: props.autoProjectToAgenda(),
    });
  };

  return (
    <Sheet
      open={props.open()}
      side={props.narrow() ? "bottom" : "right"}
      detents={props.narrow() ? ["large"] : undefined}
      closeOnSwipe={props.narrow()}
      grabber={props.narrow()}
      grabberStyle={props.narrow() ? sheetGrabberStyle() : undefined}
      accessibilityLabel={showingLoginForm() ? "教务系统登录" : "教务账号与同步"}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      popupStyle={{
        backgroundColor: c().sheetBg,
        ...(props.narrow()
          ? {
              borderTopLeftRadius: METRICS.sheetRadius,
              borderTopRightRadius: METRICS.sheetRadius,
            }
          : { width: METRICS.sheetWidth }),
      }}
      backdropStyle={{ backgroundColor: c().sheetScrim }}
    >
      <View
        class="flex-col"
        style={{
          flex: 1,
          minHeight: 0,
          paddingTop: props.narrow() ? 0 : 52,
        }}
      >
        {/* 头部 */}
        <View
          class="flex-row items-center justify-between"
          style={{
            paddingLeft: 18,
            paddingRight: 16,
            paddingTop: props.narrow() ? 8 : 16,
            paddingBottom: 12,
            borderBottomWidth: 0.5,
            borderBottomColor: c().separator,
            flexShrink: 0,
          }}
        >
          <View class="flex-col" style={{ gap: 2, flex: 1, minWidth: 0 }}>
            <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
              {showingLoginForm() ? "教务系统登录" : "教务账号与同步"}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11.5 }}>
              {showingLoginForm()
                ? "先选择教务适配器，再输入账号密码并确认登录"
                : "自动同步本学期课程与考试，并保存至本地与日程"}
            </Text>
          </View>
          <View
            hitSlop={8}
            focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="关闭教务面板"
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill3, flexShrink: 0 }}
          >
            <Icon name="x" size={14} color={c().label2} />
          </View>
        </View>

        <Scroll
          class="flex-1"
          style={{ flex: 1, minHeight: 0 }}
          contentStyle={{
            padding: 16,
            paddingBottom: showingLoginForm() ? 16 : props.narrow() ? homeBarSlot() + 16 : 20,
            gap: 14,
          }}
        >
          <View class="flex-col" style={{ gap: 14 }}>
            {/* 错误横幅 */}
            <If when={props.error()}>
              {(err) => (
                <AppleNoticeBanner tone="danger" text={err()} narrow={props.narrow()} />
              )}
            </If>

            {/* 同步进度提示 */}
            <If when={props.syncing() ? props.progressLabel() : null}>
              {(label) => (
                <AppleNoticeBanner tone="info" text={label()} narrow={props.narrow()} />
              )}
            </If>

            {/* 分支 A：已绑定账号视图 */}
            <If when={showingLoginForm() ? null : props.account()}>
              {(acc) => (
                <BoundAccountView
                  narrow={props.narrow}
                  account={acc}
                  spec={() => systems().find((s) => s.kind === acc().systemKind)}
                  summary={props.lastSyncSummary}
                  syncing={props.syncing}
                  autoProjectToAgenda={props.autoProjectToAgenda}
                  confirmLogout={confirmLogout}
                  clearDataOnLogout={clearDataOnLogout}
                  onToggleAutoProject={props.onToggleAutoProject}
                  onSyncExisting={props.onSyncExisting}
                  onSwitchAccount={() => switchingAccount.set(true)}
                  onLogout={props.onLogout}
                  onConfirmLogout={(next) => confirmLogout.set(next)}
                  onClearDataOnLogout={(next) => clearDataOnLogout.set(next)}
                />
              )}
            </If>

            {/* 分支 B：账号密码登录表单 */}
            <LoginFormView
              narrow={props.narrow}
              showingLoginForm={showingLoginForm}
              autoProjectToAgenda={props.autoProjectToAgenda}
              captchaDataUrl={props.captchaDataUrl}
              onRefreshCaptcha={props.onRefreshCaptcha}
              onToggleAutoProject={props.onToggleAutoProject}
              selectedKind={selectedKind}
              baseUrl={baseUrl}
              username={username}
              password={password}
              captcha={captcha}
              showPassword={showPassword}
              rememberPassword={rememberPassword}
              systems={systems}
              activeSpec={activeSpec}
              canSubmit={canSubmit}
              submit={submit}
              handleSelectSchool={handleSelectSchool}
            />
          </View>
        </Scroll>

        <LoginSubmitBar
          narrow={props.narrow}
          syncing={props.syncing}
          showingLoginForm={showingLoginForm}
          account={props.account}
          canSubmit={canSubmit}
          submit={submit}
          switchingAccount={switchingAccount}
        />
      </View>
    </Sheet>
  );
}
