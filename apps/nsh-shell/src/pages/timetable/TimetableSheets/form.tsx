// 分支 B：账号密码登录表单（步骤 1 适配器 / 步骤 2 账号密码验证码 / 教务地址 / 选项）。
// 所有输入框、单选指示、密码显示切换与开关行均统一委托至 Apple Design 原语。

import { Image, Text, View } from "nsh";
import type { Signal } from "nsh";
import type { SchoolSystemInfo } from "../../../lib/timetable";
import { focusRing, palette } from "../../../theme";
import {
  AppleButton,
  AppleSwitchRow,
  AppleTextField,
  MacRadioIndicator,
} from "../../../ui/controls";

export interface LoginFormViewProps {
  readonly narrow: () => boolean;
  readonly showingLoginForm: () => boolean;
  readonly autoProjectToAgenda: () => boolean;
  readonly captchaDataUrl: () => string | null;
  readonly onRefreshCaptcha: (kind: string, baseUrl: string) => void;
  readonly onToggleAutoProject: (next: boolean) => void;
  readonly selectedKind: Signal<string>;
  readonly baseUrl: Signal<string>;
  readonly username: Signal<string>;
  readonly password: Signal<string>;
  readonly captcha: Signal<string>;
  readonly showPassword: Signal<boolean>;
  readonly rememberPassword: Signal<boolean>;
  readonly systems: () => readonly SchoolSystemInfo[];
  readonly activeSpec: () => SchoolSystemInfo | undefined;
  readonly canSubmit: () => boolean;
  readonly submit: () => void;
  readonly handleSelectSchool: (spec: SchoolSystemInfo) => void;
}

export function LoginFormView(props: LoginFormViewProps) {
  const c = () => palette();
  const {
    narrow,
    showingLoginForm,
    autoProjectToAgenda,
    captchaDataUrl,
    onRefreshCaptcha,
    onToggleAutoProject,
    selectedKind,
    baseUrl,
    username,
    password,
    captcha,
    showPassword,
    rememberPassword,
    systems,
    activeSpec,
    submit,
    handleSelectSchool,
  } = props;
  return (
    <If when={showingLoginForm()}>
      {() => (
        <View class="flex-col" style={{ gap: 12 }}>
          {/* 步骤 1：学校适配器选择 */}
          <View class="flex-col" style={{ gap: 6 }}>
            <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600 }}>
              1. 选择教务适配器
            </Text>
            <View class="flex-col" style={{ gap: 6 }}>
              <Each of={systems()} key={(spec) => spec.kind}>
                {(spec) => {
                  const active = () => spec().kind === selectedKind();
                  return (
                    <View
                      focusVisibleStyle={focusRing()}
                      role="radio"
                      accessibilityLabel={`选择 ${spec().name}`}
                      accessibilityState={{ checked: active(), selected: active() }}
                      onPress={() => handleSelectSchool(spec())}
                      class="flex-col"
                      style={{
                        gap: 2,
                        paddingLeft: 11,
                        paddingRight: 11,
                        paddingTop: 8,
                        paddingBottom: 8,
                        borderRadius: 10,
                        backgroundColor: active() ? c().accentSoft : c().panelBg,
                        boxShadow: active()
                          ? `0 0 0 1.5px ${c().accent}`
                          : `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                        <View class="flex-row items-center" style={{ gap: 7, flex: 1, minWidth: 0 }}>
                          <MacRadioIndicator checked={active()} size="regular" />
                          <Text
                            class="truncate"
                            style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}
                          >
                            {spec().shortName}
                          </Text>
                        </View>
                        <Text
                          style={{
                            color: active() ? c().accentText : c().label3,
                            fontSize: 10.5,
                            flexShrink: 0,
                          }}
                        >
                          {spec().supportsExams ? "课程 + 考试" : "仅课程"}
                        </Text>
                      </View>
                      <Text
                        class="truncate"
                        style={{ color: c().label2, fontSize: 11, paddingLeft: 23 }}
                      >
                        {spec().vendor}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* 步骤 2：教务账号与密码 */}
          <View class="flex-col" style={{ gap: 10 }}>
            <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600 }}>
              2. 输入教务账号与密码
            </Text>

            {/* 学号 */}
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>学号</Text>
              <AppleTextField
                testID="timetable-login-username"
                value={username()}
                placeholder="输入学号"
                accessibilityLabel="教务学号"
                narrow={narrow()}
                mono
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect={false}
                onChange={(value) => username.set(value)}
              />
            </View>

            {/* 密码（支持掩码切换，不做 trim） */}
            <View class="flex-col" style={{ gap: 4 }}>
              <View class="flex-row items-center justify-between">
                <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>密码</Text>
                <AppleButton
                  label={showPassword() ? "隐藏" : "显示"}
                  accessibilityLabel={showPassword() ? "隐藏密码" : "显示密码"}
                  narrow={narrow()}
                  tone="borderless"
                  size="small"
                  onPress={() => showPassword.update((v) => !v)}
                  style={{ height: 22, paddingLeft: 4, paddingRight: 4 }}
                />
              </View>
              <AppleTextField
                testID="timetable-login-password"
                value={password()}
                masked={!showPassword()}
                placeholder="输入教务登录密码"
                accessibilityLabel="教务密码"
                narrow={narrow()}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect={false}
                onChange={(value) => password.set(value)}
                onSubmit={submit}
              />
            </View>

            {/* 图形验证码 */}
            <If when={captchaDataUrl()}>
              {(src) => (
                <View class="flex-col" style={{ gap: 6 }}>
                  <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>
                    图形验证码
                  </Text>
                  <View class="flex-row items-center" style={{ gap: 8 }}>
                    <AppleTextField
                      grow
                      value={captcha()}
                      placeholder="输入右侧字符"
                      accessibilityLabel="图形验证码"
                      narrow={narrow()}
                      mono
                      autoCapitalize="none"
                      autoCorrect={false}
                      onChange={(value) => captcha.set(value)}
                      onSubmit={submit}
                    />
                    <View
                      focusVisibleStyle={focusRing()}
                      role="button"
                      accessibilityLabel="刷新验证码"
                      onPress={() => onRefreshCaptcha(selectedKind(), baseUrl())}
                      style={{
                        width: 96,
                        height: narrow() ? 40 : 32,
                        borderRadius: 8,
                        overflow: "hidden",
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <Image src={src()} style={{ width: 96, height: narrow() ? 40 : 32 }} />
                    </View>
                  </View>
                </View>
              )}
            </If>

            {/* 教务地址 */}
            <View class="flex-col" style={{ gap: 4 }}>
              <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>
                教务地址
              </Text>
              <AppleTextField
                value={baseUrl()}
                placeholder="https://bkjwtest.guet.edu.cn"
                accessibilityLabel="教务系统地址"
                narrow={narrow()}
                mono
                autoCapitalize="none"
                autoCorrect={false}
                onChange={(value) => baseUrl.set(value)}
              />
              {activeSpec()?.baseUrlHint ? (
                <Text style={{ color: c().label3, fontSize: 11 }}>
                  {activeSpec()!.baseUrlHint}
                </Text>
              ) : null}
            </View>
          </View>

          {/* 选项：自动投影 + 记住密码 */}
          <View
            class="flex-col"
            style={{
              gap: 10,
              padding: 12,
              borderRadius: 10,
              backgroundColor: c().panelBg,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          >
            <AppleSwitchRow
              label="自动保存并投影到日程"
              hint="同步成功后自动保存课程与考试并写入日程"
              checked={autoProjectToAgenda()}
              narrow={narrow()}
              onChange={onToggleAutoProject}
            />
            <View style={{ height: 0.5, backgroundColor: c().separator }} />
            <AppleSwitchRow
              label="本机记住密码"
              hint="仅存本机用于会话过期自动续登，密码直连学校教务"
              checked={rememberPassword()}
              narrow={narrow()}
              onChange={(checked) => rememberPassword.set(checked)}
            />
          </View>
        </View>
      )}
    </If>
  );
}
