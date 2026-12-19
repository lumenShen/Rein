// 分支 B：账号密码登录表单（步骤 1 适配器 / 步骤 2 账号密码验证码 / 教务地址 / 选项）。
//
// 从 `login.tsx` 拆出。**signal 对象直接透传**：`Signal<T>` 同时是访问器与
// 可写量（`signal()` / `.set()`），所以这里不需要把读写拆成两套 props，
// JSX 与逻辑一行未改，只是把所有权留在了 `TimetableLoginSheet`——
// 底部确认区的 `canSubmit()` 依赖同一个 `username` / `password`。

import { Image, Text, View } from "nsh";
import type { Signal } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../../components/Icon";
import type { SchoolSystemInfo } from "../../../lib/timetable";
import { focusRing, palette } from "../../../theme";
import { TIMETABLE_MONO_FONT } from "../palette";
import { fieldInputStyle } from "./shared";
import { TimetableSwitch } from "./switch";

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
    canSubmit,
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
                            <View focusVisibleStyle={focusRing()}
                              role="button"
                              accessibilityLabel={`选择 ${spec().name}`}
                              accessibilityState={{ selected: active() }}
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
                                <View class="flex-row items-center" style={{ gap: 6, flex: 1, minWidth: 0 }}>
                                  <View
                                    class="items-center justify-center"
                                    style={{
                                      width: 15,
                                      height: 15,
                                      borderRadius: 8,
                                      backgroundColor: active() ? c().accent : "transparent",
                                      boxShadow: active()
                                        ? undefined
                                        : `0 0 0 1px ${c().separator}`,
                                      flexShrink: 0,
                                    }}
                                  >
                                    <If when={active()}>
                                      <Icon name="check" size={9} color={c().accentContrast} />
                                    </If>
                                  </View>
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
                                style={{ color: c().label2, fontSize: 11, paddingLeft: 21 }}
                              >
                                {spec().vendor}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>

                  {/* 步骤 2：教务账号与密码（紧接在适配器之后，窄屏无需滚动即可直接看到输入框） */}
                  <View class="flex-col" style={{ gap: 10 }}>
                    <Text style={{ color: c().label2, fontSize: 12, fontWeight: 600 }}>
                      2. 输入教务账号与密码
                    </Text>

                    {/* 学号 */}
                    <View class="flex-col" style={{ gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>学号</Text>
                      <Input
                        testID="timetable-login-username"
                        value={username()}
                        placeholder="输入学号"
                        accessibilityLabel="教务学号"
                        autoComplete="username"
                        autoCapitalize="none"
                        autoCorrect={false}
                        onChange={({ value }) => username.set(value)}
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>

                    {/* 密码（支持掩码切换，不做 trim） */}
                    <View class="flex-col" style={{ gap: 4 }}>
                      <View class="flex-row items-center justify-between">
                        <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>密码</Text>
                        <View focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={showPassword() ? "隐藏密码" : "显示密码"}
                          onPress={() => showPassword.update((v) => !v)}
                        >
                          <Text style={{ color: c().accentText, fontSize: 11.5 }}>
                            {showPassword() ? "隐藏" : "显示"}
                          </Text>
                        </View>
                      </View>
                      <Input
                        testID="timetable-login-password"
                        value={password()}
                        masked={!showPassword()}
                        placeholder="输入教务登录密码"
                        accessibilityLabel="教务密码"
                        autoComplete="current-password"
                        autoCapitalize="none"
                        autoCorrect={false}
                        onChange={({ value }) => password.set(value)}
                        onSubmit={submit}
                        style={fieldInputStyle(narrow())}
                      />
                    </View>

                    {/* 图形验证码（仅当教务要求时渐进展现） */}
                    <If when={captchaDataUrl()}>
                      {(src) => (
                        <View class="flex-col" style={{ gap: 6 }}>
                          <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500 }}>
                            图形验证码
                          </Text>
                          <View class="flex-row items-center" style={{ gap: 8 }}>
                            <View style={{ flex: 1 }}>
                              <Input
                                value={captcha()}
                                placeholder="输入右侧字符"
                                accessibilityLabel="图形验证码"
                                autoCapitalize="none"
                                autoCorrect={false}
                                onChange={({ value }) => captcha.set(value)}
                                onSubmit={submit}
                                style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                              />
                            </View>
                            <View focusVisibleStyle={focusRing()}
                              role="button"
                              accessibilityLabel="刷新验证码"
                              onPress={() => onRefreshCaptcha(selectedKind(), baseUrl())}
                              style={{
                                width: 96,
                                height: narrow() ? 40 : 34,
                                borderRadius: 8,
                                overflow: "hidden",
                                backgroundColor: c().panelBg,
                                boxShadow: `0 0 0 0.5px ${c().separator}`,
                              }}
                            >
                              <Image src={src()} style={{ width: 96, height: narrow() ? 40 : 34 }} />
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
                      <Input
                        value={baseUrl()}
                        placeholder="https://bkjwtest.guet.edu.cn"
                        accessibilityLabel="教务系统地址"
                        autoCapitalize="none"
                        autoCorrect={false}
                        onChange={({ value }) => baseUrl.set(value)}
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: 500 }}>
                          自动保存并投影到日程
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 11 }}>
                          同步成功后自动保存课程与考试并写入日程
                        </Text>
                      </View>
                      <TimetableSwitch
                        checked={autoProjectToAgenda}
                        accessibilityLabel="自动保存并投影到日程"
                        onChange={onToggleAutoProject}
                      />
                    </View>

                    <View style={{ height: 0.5, backgroundColor: c().separator }} />

                    <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: 500 }}>
                          本机记住密码
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 11 }}>
                          仅存本机用于会话过期自动续登，密码直连学校教务
                        </Text>
                      </View>
                      <TimetableSwitch
                        checked={rememberPassword}
                        accessibilityLabel="本机记住密码"
                        onChange={(checked) => rememberPassword.set(checked)}
                      />
                    </View>
                  </View>
                </View>
              )}
            </If>
  );
}
