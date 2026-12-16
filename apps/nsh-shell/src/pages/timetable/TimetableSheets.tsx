// 课表浮层面板集合（复用 `nsh/base` `Sheet`：桌面右侧滑出，窄屏底部升起）：
// 1. `TimetableLoginSheet`  — 教务适配器选择、账号密码登录（支持掩码切换/验证码/记住密码/会话管理）；
// 2. `TimetableDetailSheet` — 课程详情与考试详情（含全部教务元数据与日程跳转）；
// 3. `TimetableEditorSheet` — 手动新增课程 / 考试表单。

import { Image, Scroll, Text, View, effect, signal } from "nsh";
import { Input, Sheet, Switch } from "nsh/base";
import { Icon } from "../../components/Icon";
import {
  DEFAULT_GUET_PERIODS,
  ISO_WEEKDAY_SHORT,
  examCountdown,
  listSchoolSystems,
  parseWeeksSpec,
  type IsoWeekday,
  type ManualCourseDraft,
  type ManualExamDraft,
  type SchoolSystemInfo,
  type TimetableAccount,
  type TimetableCourseSession,
  type TimetableExam,
  type TimetableSyncSummary,
} from "../../lib/timetable";
import { homeBarSlot } from "../../lib/systemBars";
import { focusRing, METRICS, inputThemeColors, palette, withAlpha } from "../../theme";
import { TIMETABLE_MONO_FONT, courseSwatch, formatSyncTime } from "./palette";

/* ───────────────────── 1. 教务登录与账号管理 Sheet ───────────────────── */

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
  /** 可选：从课表页点击某个适配器芯片进入时，预先选中该适配器并直接展开登录表单。 */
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

/** 底部 Sheet 顶部把手样式：`nsh/base` 的 `Sheet.grabber` 默认无尺寸无颜色，必须由应用显式给样式。 */
function sheetGrabberStyle() {
  const c = palette();
  return {
    width: 36,
    height: 5,
    borderRadius: 3,
    backgroundColor: c.sheetGrabber,
    alignSelf: "center" as const,
    marginTop: 8,
    marginBottom: 4,
  };
}

/** 统一开关控件：`nsh/base` 的 `Switch` 无默认外观，复用日程面板同款 44×26 胶囊样式。 */
function TimetableSwitch(props: {
  readonly checked: () => boolean;
  readonly accessibilityLabel: string;
  readonly onChange: (checked: boolean) => void;
}) {
  const c = () => palette();
  return (
    <Switch
      checked={props.checked()}
      accessibilityLabel={props.accessibilityLabel}
      onChange={({ checked }) => props.onChange(checked)}
      style={{
        width: 44,
        height: 26,
        padding: 2,
        borderRadius: 13,
        backgroundColor: c().fill5,
        flexShrink: 0,
      }}
      checkedStyle={{ backgroundColor: c().accent }}
      thumbStyle={{
        width: 22,
        height: 22,
        borderRadius: 11,
        backgroundColor: "#ffffff",
        transform: props.checked() ? "translateX(18px)" : "translateX(0px)",
      }}
    />
  );
}

function fieldInputStyle(narrow: boolean) {
  const c = palette();
  return {
    height: narrow ? 40 : 34,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: 8,
    backgroundColor: c.panelBg,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
    ...inputThemeColors("solid", narrow),
    fontSize: 13,
  } as const;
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

  // 仅在面板由关到开时初始化表单，避免用户输入地址或切换适配器时反复触发重置。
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
      // 窄屏底部抽屉必须指定 detents：否则 `Scroll(flex:1, minHeight:0)` 在自适应高度下会塌缩为 0，
      // 抽屉只剩一条标题栏卡在屏幕底部。登录表单需要输入与软键盘，直接展开到 `large`。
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
          <View hitSlop={8} focusVisibleStyle={focusRing()}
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
                <View
                  style={{
                    padding: 10,
                    borderRadius: 9,
                    backgroundColor: c().dangerSoft,
                  }}
                >
                  <Text style={{ color: c().dangerText, fontSize: 12 }}>{err()}</Text>
                </View>
              )}
            </If>

            {/* 同步进度提示 */}
            <If when={props.syncing() && props.progressLabel()}>
              {(label) => (
                <View
                  class="flex-row items-center"
                  style={{
                    gap: 8,
                    padding: 10,
                    borderRadius: 9,
                    backgroundColor: c().accentSoft,
                  }}
                >
                  <Icon name="sync" size={14} color={c().accent} />
                  <Text style={{ color: c().accentText, fontSize: 12, fontWeight: 500 }}>
                    {label()}
                  </Text>
                </View>
              )}
            </If>

            {/* 分支 A：已绑定账号视图 */}
            <If when={showingLoginForm() ? null : props.account()}>
              {(acc) => {
                const spec = () => systems().find((s) => s.kind === acc().systemKind);
                const summary = () => props.lastSyncSummary();
                return (
                  <View class="flex-col" style={{ gap: 12 }}>
                    <View
                      class="flex-col"
                      style={{
                        gap: 8,
                        padding: 14,
                        borderRadius: 12,
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>
                          {spec()?.shortName ?? acc().systemKind}
                        </Text>
                        <View
                          style={{
                            paddingLeft: 8,
                            paddingRight: 8,
                            paddingTop: 2,
                            paddingBottom: 2,
                            borderRadius: 999,
                            backgroundColor: c().successSoft,
                          }}
                        >
                          <Text style={{ color: c().successText, fontSize: 10.5, fontWeight: 600 }}>
                            已连接
                          </Text>
                        </View>
                      </View>

                      <Text style={{ color: c().label2, fontSize: 12.5 }}>
                        {[acc().studentName, acc().studentCode ?? acc().username]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>

                      {acc().department || acc().major || acc().adminclass ? (
                        <Text style={{ color: c().label2, fontSize: 12 }}>
                          {[acc().department, acc().major, acc().adminclass]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      ) : null}

                      <Text
                        style={{
                          color: c().label3,
                          fontSize: 11,
                          fontFamily: TIMETABLE_MONO_FONT,
                        }}
                      >
                        {`${acc().baseUrl} · ${formatSyncTime(acc().lastSyncedAt)}`}
                      </Text>

                      {summary() ? (
                        <View
                          class="flex-row items-center"
                          style={{
                            gap: 10,
                            paddingTop: 8,
                            marginTop: 2,
                            borderTopWidth: 0.5,
                            borderTopColor: c().separator,
                            flexWrap: "wrap",
                          }}
                        >
                          <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
                            {`${summary()!.courseCount} 门课程`}
                          </Text>
                          <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
                            {`${summary()!.examCount} 场考试`}
                          </Text>
                          <Text style={{ color: c().label2, fontSize: 11.5 }}>
                            {`已投影 ${summary()!.agendaProjectedCount} 条日程`}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    {/* 自动投影开关 */}
                    <View
                      class="flex-row items-center justify-between"
                      style={{
                        gap: 10,
                        padding: 12,
                        borderRadius: 10,
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>
                          同步后自动写入日程
                        </Text>
                        <Text style={{ color: c().label2, fontSize: 11 }}>
                          课程按教学周展开，考试标为高优先级提醒
                        </Text>
                      </View>
                      <TimetableSwitch
                        checked={props.autoProjectToAgenda}
                        accessibilityLabel="同步后自动写入日程"
                        onChange={props.onToggleAutoProject}
                      />
                    </View>

                    <View class="flex-col" style={{ gap: 8 }}>
                      <View hitSlop={3} focusVisibleStyle={focusRing()}
                        role="button"
                        testID="timetable-resync-btn"
                        accessibilityLabel="立即同步课程与考试"
                        onPress={props.syncing() ? undefined : props.onSyncExisting}
                        class="flex-row items-center justify-center"
                        style={{
                          height: 38,
                          gap: 6,
                          borderRadius: 9,
                          backgroundColor: c().accent,
                          opacity: props.syncing() ? 0.6 : 1,
                        }}
                      >
                        <Icon name="sync" size={14} color={c().accentContrast} />
                        <Text style={{ color: c().accentContrast, fontSize: 13.5, fontWeight: 600 }}>
                          {props.syncing() ? "正在同步…" : "立即同步课程与考试"}
                        </Text>
                      </View>

                      <View hitSlop={4} focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel="重新登录或切换教务账号"
                        onPress={() => switchingAccount.set(true)}
                        class="flex-row items-center justify-center"
                        style={{
                          height: 36,
                          borderRadius: 9,
                          backgroundColor: c().panelBg,
                          boxShadow: `0 0 0 0.5px ${c().separator}`,
                        }}
                      >
                        <Text style={{ color: c().label1, fontSize: 13 }}>切换账号 / 重新登录</Text>
                      </View>

                      {/* 退出登录（两步确认） */}
                      <View
                        class="flex-col"
                        style={{
                          gap: 8,
                          padding: 10,
                          borderRadius: 10,
                          backgroundColor: c().fill2,
                          marginTop: 4,
                        }}
                      >
                        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                          <Text style={{ color: c().label2, fontSize: 12, flex: 1, minWidth: 0 }}>
                            退出时同时清除已同步的课程与考试
                          </Text>
                          <TimetableSwitch
                            checked={clearDataOnLogout}
                            accessibilityLabel="退出时同时清除已同步的课程与考试"
                            onChange={(checked) => clearDataOnLogout.set(checked)}
                          />
                        </View>
                        <View hitSlop={6} focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={confirmLogout() ? "确认退出教务账号" : "退出教务账号"}
                          onPress={() => {
                            if (confirmLogout()) {
                              confirmLogout.set(false);
                              props.onLogout(clearDataOnLogout());
                            } else {
                              confirmLogout.set(true);
                            }
                          }}
                          class="flex-row items-center justify-center"
                          style={{
                            height: 32,
                            borderRadius: 8,
                            backgroundColor: confirmLogout() ? c().danger : c().dangerSoft,
                          }}
                        >
                          <Text
                            style={{
                              color: confirmLogout() ? c().dangerContrast : c().dangerText,
                              fontSize: 12.5,
                              fontWeight: 600,
                            }}
                          >
                            {confirmLogout() ? "再次点击确认退出" : "退出教务账号"}
                          </Text>
                        </View>
                      </View>
                    </View>
                  </View>
                );
              }}
            </If>

            {/* 分支 B：账号密码登录表单 */}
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
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                        style={fieldInputStyle(props.narrow())}
                      />
                    </View>

                    {/* 图形验证码（仅当教务要求时渐进展现） */}
                    <If when={props.captchaDataUrl()}>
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
                                style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                              />
                            </View>
                            <View focusVisibleStyle={focusRing()}
                              role="button"
                              accessibilityLabel="刷新验证码"
                              onPress={() => props.onRefreshCaptcha(selectedKind(), baseUrl())}
                              style={{
                                width: 96,
                                height: props.narrow() ? 40 : 34,
                                borderRadius: 8,
                                overflow: "hidden",
                                backgroundColor: c().panelBg,
                                boxShadow: `0 0 0 0.5px ${c().separator}`,
                              }}
                            >
                              <Image src={src()} style={{ width: 96, height: props.narrow() ? 40 : 34 }} />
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
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                        checked={props.autoProjectToAgenda}
                        accessibilityLabel="自动保存并投影到日程"
                        onChange={props.onToggleAutoProject}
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
          </View>
        </Scroll>

        {/* 底部常驻确认区：无论内容滚到哪里，「登录并同步课表与考试」始终在可见底栏 */}
        <If when={showingLoginForm()}>
          <View
            class="flex-col"
            style={{
              gap: 8,
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: props.narrow() ? homeBarSlot() + 12 : 16,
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
                {props.syncing() ? "正在登录并同步…" : "登录并同步课表与考试"}
              </Text>
            </View>

            <If when={props.account() !== null}>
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
      </View>
    </Sheet>
  );
}

/* ───────────────────── 2. 课程 / 考试详情 Sheet ───────────────────── */

export interface TimetableDetailSheetProps {
  readonly course: () => TimetableCourseSession | null;
  readonly exam: () => TimetableExam | null;
  readonly narrow: () => boolean;
  readonly today?: Date;
  readonly onClose: () => void;
  readonly onOpenAgenda: () => void;
  readonly onDeleteCourse: (courseId: string) => void;
  readonly onDeleteExam: (examId: string) => void;
}

function DetailRow(props: { readonly label: string; readonly value: string; readonly mono?: boolean }) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-start justify-between"
      style={{
        gap: 12,
        paddingTop: 8,
        paddingBottom: 8,
        borderBottomWidth: 0.5,
        borderBottomColor: c().separator,
      }}
    >
      <Text style={{ color: c().label2, fontSize: 12.5, flexShrink: 0 }}>{props.label}</Text>
      <Text
        style={{
          color: c().label1,
          fontSize: 12.5,
          fontWeight: 500,
          textAlign: "right",
          flex: 1,
          fontFamily: props.mono ? TIMETABLE_MONO_FONT : undefined,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

export function TimetableDetailSheet(props: TimetableDetailSheetProps) {
  const c = () => palette();
  const confirmDel = signal(false);
  const isOpen = () => props.course() !== null || props.exam() !== null;

  effect(() => {
    if (!isOpen()) confirmDel.set(false);
  });

  return (
    <Sheet
      open={isOpen()}
      side={props.narrow() ? "bottom" : "right"}
      detents={props.narrow() ? [{ fraction: 0.72 }, "large"] : undefined}
      closeOnSwipe={props.narrow()}
      grabber={props.narrow()}
      grabberStyle={props.narrow() ? sheetGrabberStyle() : undefined}
      footer={
        isOpen() ? (
          <View
            class="flex-row items-center"
            style={{
              gap: 8,
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: props.narrow() ? homeBarSlot() + 12 : 16,
              borderTopWidth: 0.5,
              borderTopColor: c().separator,
              backgroundColor: c().panelBg,
            }}
          >
            <View hitSlop={3} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={props.course() ? "在日程页查看课程" : "在日程页查看考试"}
              onPress={props.onOpenAgenda}
              class="flex-row items-center justify-center"
              style={{
                flex: 1,
                height: 38,
                borderRadius: 9,
                backgroundColor: c().accentSoft,
              }}
            >
              <Text style={{ color: c().accentText, fontSize: 13, fontWeight: 600 }}>
                在日程中查看 ↗
              </Text>
            </View>
            <If when={props.course()?.source === "manual" || props.exam()?.source === "manual"}>
              <View hitSlop={3} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={
                  props.course()
                    ? confirmDel()
                      ? "确认删除课程"
                      : "删除课程"
                    : confirmDel()
                      ? "确认删除考试"
                      : "删除考试"
                }
                onPress={() => {
                  if (confirmDel()) {
                    confirmDel.set(false);
                    const course = props.course();
                    const exam = props.exam();
                    if (course) props.onDeleteCourse(course.id);
                    else if (exam) props.onDeleteExam(exam.id);
                  } else {
                    confirmDel.set(true);
                  }
                }}
                class="flex-row items-center justify-center"
                style={{
                  height: 38,
                  paddingLeft: 14,
                  paddingRight: 14,
                  borderRadius: 9,
                  backgroundColor: confirmDel() ? c().danger : c().dangerSoft,
                }}
              >
                <Text
                  style={{
                    color: confirmDel() ? c().dangerContrast : c().dangerText,
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {confirmDel() ? "确认删除" : "删除"}
                </Text>
              </View>
            </If>
          </View>
        ) : undefined
      }
      accessibilityLabel={props.course() ? "课程详情" : "考试详情"}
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
        <If when={props.course()}>
          {(course) => {
            const swatch = () => courseSwatch(course().colorIndex);
            const venue = () =>
              [course().campus, course().building, course().room].filter(Boolean).join(" · ") || "地点待定";
            return (
              <View class="flex-col" style={{ flex: 1, minHeight: 0 }}>
                <View
                  class="flex-row items-start justify-between"
                  style={{
                    paddingLeft: 18,
                    paddingRight: 16,
                    paddingTop: props.narrow() ? 8 : 16,
                    paddingBottom: 12,
                    gap: 10,
                    borderBottomWidth: 0.5,
                    borderBottomColor: c().separator,
                    flexShrink: 0,
                  }}
                >
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View class="flex-row items-center" style={{ gap: 8 }}>
                      <View
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 5,
                          backgroundColor: swatch().stripe,
                          flexShrink: 0,
                        }}
                      />
                      <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                        {course().courseName}
                      </Text>
                    </View>
                    <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                      {course().credits !== undefined ? (
                        <View
                          style={{
                            paddingLeft: 7,
                            paddingRight: 7,
                            paddingTop: 1,
                            paddingBottom: 1,
                            borderRadius: 5,
                            backgroundColor: swatch().bg,
                          }}
                        >
                          <Text style={{ color: swatch().meta, fontSize: 11, fontWeight: 600 }}>
                            {`${course().credits} 学分`}
                          </Text>
                        </View>
                      ) : null}
                      {course().courseProperty ? (
                        <Text style={{ color: c().label2, fontSize: 11.5 }}>{course().courseProperty}</Text>
                      ) : null}
                      {course().examCategory ? (
                        <Text style={{ color: c().label2, fontSize: 11.5 }}>{course().examCategory}</Text>
                      ) : null}
                    </View>
                  </View>
                  <View hitSlop={8} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="关闭课程详情"
                    onPress={props.onClose}
                    class="items-center justify-center"
                    style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill3 }}
                  >
                    <Icon name="x" size={14} color={c().label2} />
                  </View>
                </View>

                <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
                  <View class="flex-col" style={{ padding: 16, gap: 12 }}>
                    <View
                      class="flex-col"
                      style={{
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 12,
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <DetailRow
                        label="时间"
                        value={`${ISO_WEEKDAY_SHORT[course().weekday]} 第 ${course().startUnit}–${course().endUnit} 节 · ${course().startTime}–${course().endTime}`}
                        mono
                      />
                      <DetailRow label="周次" value={`第 ${course().weeksStr} 周（共 ${course().weeks.length} 周）`} />
                      <DetailRow label="地点" value={venue()} />
                      <DetailRow
                        label="教师"
                        value={course().teachers.length > 0 ? course().teachers.join("、") : "—"}
                      />
                      {course().courseCode ? <DetailRow label="课程代码" value={course().courseCode!} mono /> : null}
                      {course().lessonCode ? <DetailRow label="课号" value={course().lessonCode!} mono /> : null}
                      {course().openDepartment ? <DetailRow label="开课院系" value={course().openDepartment!} /> : null}
                      {course().courseType ? <DetailRow label="课程类别" value={course().courseType!} /> : null}
                      {course().examType ? <DetailRow label="考试方式" value={course().examType!} /> : null}
                      {course().enrolled !== undefined && course().capacity !== undefined ? (
                        <DetailRow label="选课人数" value={`${course().enrolled} / ${course().capacity} 人`} mono />
                      ) : null}
                      {course().period?.total !== undefined ? (
                        <DetailRow label="总学时" value={`${course().period!.total} 学时`} mono />
                      ) : null}
                      {course().remark ? <DetailRow label="备注" value={course().remark!} /> : null}
                      <DetailRow label="来源" value={course().source === "synced" ? "教务同步" : "手动添加"} />
                    </View>
                  </View>
                </Scroll>
              </View>
            );
          }}
        </If>

        <If when={props.exam()}>
          {(exam) => {
            const cd = () => examCountdown(exam(), props.today);
            const tone = () =>
              cd().urgency === "urgent"
                ? c().danger
                : cd().urgency === "soon"
                  ? c().warning
                  : cd().urgency === "done"
                    ? c().label3
                    : c().accent;
            return (
              <View class="flex-col" style={{ flex: 1, minHeight: 0 }}>
                <View
                  class="flex-row items-start justify-between"
                  style={{
                    paddingLeft: 18,
                    paddingRight: 16,
                    paddingTop: props.narrow() ? 8 : 16,
                    paddingBottom: 12,
                    gap: 10,
                    borderBottomWidth: 0.5,
                    borderBottomColor: c().separator,
                    flexShrink: 0,
                  }}
                >
                  <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
                      {exam().courseName}
                    </Text>
                    <View class="flex-row items-center" style={{ gap: 6 }}>
                      <View
                        style={{
                          paddingLeft: 7,
                          paddingRight: 7,
                          paddingTop: 1,
                          paddingBottom: 1,
                          borderRadius: 5,
                          backgroundColor: withAlpha(tone(), 0.14),
                        }}
                      >
                        <Text style={{ color: tone(), fontSize: 11, fontWeight: 600 }}>
                          {`${exam().examKind} · ${cd().label}`}
                        </Text>
                      </View>
                    </View>
                  </View>
                  <View hitSlop={8} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel="关闭考试详情"
                    onPress={props.onClose}
                    class="items-center justify-center"
                    style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill3 }}
                  >
                    <Icon name="x" size={14} color={c().label2} />
                  </View>
                </View>

                <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
                  <View class="flex-col" style={{ padding: 16, gap: 12 }}>
                    <View
                      class="flex-col"
                      style={{
                        paddingLeft: 14,
                        paddingRight: 14,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderRadius: 12,
                        backgroundColor: c().panelBg,
                        boxShadow: `0 0 0 0.5px ${c().separator}`,
                      }}
                    >
                      <DetailRow label="考试日期" value={exam().date} mono />
                      <DetailRow label="考试时间" value={`${exam().startTime}–${exam().endTime}`} mono />
                      <DetailRow label="考试类型" value={exam().examKind} />
                      <DetailRow label="校区" value={exam().campus ?? "—"} />
                      <DetailRow label="教学楼" value={exam().building ?? "—"} />
                      <DetailRow label="考场教室" value={exam().room ?? "考场待定"} mono />
                      {exam().seatNo ? <DetailRow label="座位号" value={exam().seatNo!} mono /> : null}
                      <DetailRow label="状态" value={exam().status === "finished" ? "已结束" : "待考"} />
                      <DetailRow label="来源" value={exam().source === "synced" ? "教务同步" : "手动添加"} />
                    </View>
                  </View>
                </Scroll>
              </View>
            );
          }}
        </If>
      </View>
    </Sheet>
  );
}

/* ───────────────────── 3. 手动添加课程 / 考试 Sheet ───────────────────── */

export interface TimetableEditorSheetProps {
  readonly open: () => boolean;
  readonly initialMode: () => "course" | "exam";
  readonly narrow: () => boolean;
  readonly onClose: () => void;
  readonly onSaveCourse: (draft: ManualCourseDraft) => void;
  readonly onSaveExam: (draft: ManualExamDraft) => void;
}

export function TimetableEditorSheet(props: TimetableEditorSheetProps) {
  const c = () => palette();
  const mode = signal<"course" | "exam">("course");
  const formErr = signal<string | null>(null);

  // 课程草稿
  const cName = signal("");
  const cTeacher = signal("");
  const cRoom = signal("");
  const cWeekday = signal<IsoWeekday>(1);
  const cStartUnit = signal("1");
  const cEndUnit = signal("2");
  const cWeeks = signal("1-16");

  // 考试草稿
  const eName = signal("");
  const eKind = signal("期末");
  const eDate = signal(new Date().toISOString().slice(0, 10));
  const eStart = signal("09:00");
  const eEnd = signal("11:00");
  const eRoom = signal("");
  const eSeat = signal("");

  effect(() => {
    if (props.open()) {
      mode.set(props.initialMode());
      formErr.set(null);
    }
  });

  const handleSave = () => {
    formErr.set(null);
    if (mode() === "course") {
      if (!cName().trim()) {
        formErr.set("请填写课程名称");
        return;
      }
      const su = Math.max(1, Math.min(12, Number.parseInt(cStartUnit(), 10) || 1));
      const eu = Math.max(su, Math.min(12, Number.parseInt(cEndUnit(), 10) || su));
      const weeks = parseWeeksSpec(cWeeks());
      if (weeks.length === 0) {
        formErr.set("周次格式示例：1-16 或 1-8,10-16");
        return;
      }
      const startTime = DEFAULT_GUET_PERIODS.find((p) => p.unit === su)?.startTime ?? "08:25";
      const endTime = DEFAULT_GUET_PERIODS.find((p) => p.unit === eu)?.endTime ?? "10:00";
      props.onSaveCourse({
        courseName: cName().trim(),
        teachers: cTeacher()
          .split(/[,，、]/)
          .map((t) => t.trim())
          .filter(Boolean),
        room: cRoom().trim() || undefined,
        weekday: cWeekday(),
        startUnit: su,
        endUnit: eu,
        startTime,
        endTime,
        weeks,
      });
      cName.set("");
      cTeacher.set("");
      cRoom.set("");
      props.onClose();
      return;
    }

    if (!eName().trim()) {
      formErr.set("请填写考试科目");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(eDate().trim())) {
      formErr.set("考试日期请按 YYYY-MM-DD 格式填写");
      return;
    }
    props.onSaveExam({
      courseName: eName().trim(),
      examKind: eKind().trim() || "考试",
      date: eDate().trim(),
      startTime: eStart().trim() || "09:00",
      endTime: eEnd().trim() || "11:00",
      room: eRoom().trim() || undefined,
      seatNo: eSeat().trim() || undefined,
    });
    eName.set("");
    eRoom.set("");
    eSeat.set("");
    props.onClose();
  };

  return (
    <Sheet
      open={props.open()}
      side={props.narrow() ? "bottom" : "right"}
      detents={props.narrow() ? ["large"] : undefined}
      closeOnSwipe={props.narrow()}
      grabber={props.narrow()}
      grabberStyle={props.narrow() ? sheetGrabberStyle() : undefined}
      accessibilityLabel={mode() === "course" ? "添加课程" : "添加考试"}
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
          <Text style={{ color: c().label1, fontSize: 16, fontWeight: 600 }}>
            {mode() === "course" ? "添加课程" : "添加考试"}
          </Text>
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="关闭添加表单"
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c().fill3 }}
          >
            <Icon name="x" size={14} color={c().label2} />
          </View>
        </View>

        <Scroll class="flex-1" style={{ flex: 1, minHeight: 0 }}>
          <View class="flex-col" style={{ padding: 16, gap: 12 }}>
            {/* 模式切换 */}
            <View
              class="flex-row"
              style={{
                padding: 2,
                borderRadius: 8,
                backgroundColor: c().fill3,
                gap: 2,
              }}
            >
              {(
                [
                  { id: "course", label: "课程" },
                  { id: "exam", label: "考试" },
                ] as const
              ).map((tab) => {
                const active = mode() === tab.id;
                return (
                  <View hitSlop={8} focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`切换到添加${tab.label}`}
                    onPress={() => mode.set(tab.id)}
                    style={{
                      flex: 1,
                      height: 28,
                      borderRadius: 6,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: active ? c().ctlBg : "transparent",
                      boxShadow: active ? c().ctlShadow : undefined,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? c().label1 : c().label2,
                        fontSize: 12.5,
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {tab.label}
                    </Text>
                  </View>
                );
              })}
            </View>

            <If when={formErr()}>
              {(err) => (
                <View style={{ padding: 9, borderRadius: 8, backgroundColor: c().dangerSoft }}>
                  <Text style={{ color: c().dangerText, fontSize: 12 }}>{err()}</Text>
                </View>
              )}
            </If>

            <If when={mode() === "course"}>
              {() => (
                <View class="flex-col" style={{ gap: 10 }}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>课程名称</Text>
                    <Input
                      value={cName()}
                      placeholder="例如：数据结构"
                      accessibilityLabel="课程名称"
                      onChange={({ value }) => cName.set(value)}
                      style={fieldInputStyle(props.narrow())}
                    />
                  </View>

                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>星期</Text>
                    <View class="flex-row" style={{ gap: 4 }}>
                      {([1, 2, 3, 4, 5, 6, 7] as const).map((day) => {
                        const active = cWeekday() === day;
                        return (
                          <View hitSlop={7} focusVisibleStyle={focusRing()}
                            role="button"
                            accessibilityLabel={ISO_WEEKDAY_SHORT[day]}
                            onPress={() => cWeekday.set(day)}
                            style={{
                              flex: 1,
                              height: 30,
                              borderRadius: 7,
                              alignItems: "center",
                              justifyContent: "center",
                              backgroundColor: active ? c().accent : c().panelBg,
                              boxShadow: active ? undefined : `0 0 0 0.5px ${c().separator}`,
                            }}
                          >
                            <Text
                              style={{
                                color: active ? c().accentContrast : c().label1,
                                fontSize: 11.5,
                                fontWeight: active ? 600 : 400,
                              }}
                            >
                              {ISO_WEEKDAY_SHORT[day].slice(1)}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>开始节次</Text>
                      <Input
                        value={cStartUnit()}
                        placeholder="1"
                        accessibilityLabel="开始节次"
                        onChange={({ value }) => cStartUnit.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>结束节次</Text>
                      <Input
                        value={cEndUnit()}
                        placeholder="2"
                        accessibilityLabel="结束节次"
                        onChange={({ value }) => cEndUnit.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                  </View>

                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>教学周次</Text>
                    <Input
                      value={cWeeks()}
                      placeholder="1-16 或 1-8,10-16"
                      accessibilityLabel="教学周次"
                      onChange={({ value }) => cWeeks.set(value)}
                      style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                    />
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>教室</Text>
                      <Input
                        value={cRoom()}
                        placeholder="如 11B303*"
                        accessibilityLabel="上课教室"
                        onChange={({ value }) => cRoom.set(value)}
                        style={fieldInputStyle(props.narrow())}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>任课教师</Text>
                      <Input
                        value={cTeacher()}
                        placeholder="可选"
                        accessibilityLabel="任课教师"
                        onChange={({ value }) => cTeacher.set(value)}
                        style={fieldInputStyle(props.narrow())}
                      />
                    </View>
                  </View>
                </View>
              )}
            </If>

            <If when={mode() === "exam"}>
              {() => (
                <View class="flex-col" style={{ gap: 10 }}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>考试科目</Text>
                    <Input
                      value={eName()}
                      placeholder="例如：高等数学A1"
                      accessibilityLabel="考试科目"
                      onChange={({ value }) => eName.set(value)}
                      style={fieldInputStyle(props.narrow())}
                    />
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>考试日期</Text>
                      <Input
                        value={eDate()}
                        placeholder="2027-01-19"
                        accessibilityLabel="考试日期"
                        onChange={({ value }) => eDate.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                    <View class="flex-col" style={{ width: 100, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>类型</Text>
                      <Input
                        value={eKind()}
                        placeholder="期末"
                        accessibilityLabel="考试类型"
                        onChange={({ value }) => eKind.set(value)}
                        style={fieldInputStyle(props.narrow())}
                      />
                    </View>
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>开始时间</Text>
                      <Input
                        value={eStart()}
                        placeholder="10:20"
                        accessibilityLabel="考试开始时间"
                        onChange={({ value }) => eStart.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>结束时间</Text>
                      <Input
                        value={eEnd()}
                        placeholder="12:20"
                        accessibilityLabel="考试结束时间"
                        onChange={({ value }) => eEnd.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>考场教室</Text>
                      <Input
                        value={eRoom()}
                        placeholder="如 11C309*"
                        accessibilityLabel="考场教室"
                        onChange={({ value }) => eRoom.set(value)}
                        style={fieldInputStyle(props.narrow())}
                      />
                    </View>
                    <View class="flex-col" style={{ width: 100, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>座位号</Text>
                      <Input
                        value={eSeat()}
                        placeholder="可选"
                        accessibilityLabel="座位号"
                        onChange={({ value }) => eSeat.set(value)}
                        style={{ ...fieldInputStyle(props.narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                  </View>
                </View>
              )}
            </If>
          </View>
        </Scroll>

        <View
          style={{
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 10,
            paddingBottom: props.narrow() ? homeBarSlot() + 12 : 16,
            borderTopWidth: 0.5,
            borderTopColor: c().separator,
            backgroundColor: c().panelBg,
            flexShrink: 0,
          }}
        >
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={mode() === "course" ? "保存课程" : "保存考试"}
            onPress={handleSave}
            class="flex-row items-center justify-center"
            style={{
              height: 40,
              borderRadius: 10,
              backgroundColor: c().accent,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 13.5, fontWeight: 600 }}>
              {mode() === "course" ? "保存课程并同步日程" : "保存考试并同步日程"}
            </Text>
          </View>
        </View>
      </View>
    </Sheet>
  );
}
