// 分支 A：已绑定教务账号视图。
//
// 账号卡（学校 / 姓名 / 学号 / 教务地址 / 上次同步时间 / 统计）、
// 自动投影开关、立即同步、切换账号、退出登录（两步确认）。
//
// 从 `login.tsx` 拆出。**状态所有权不变**：`confirmLogout` / `clearDataOnLogout` /
// `switchingAccount` 仍由 `TimetableLoginSheet` 持有，这里只通过 props 读写，
// 这样底部常驻确认区与分支切换仍然共用同一份状态。

import { Text, View } from "nsh";
import { Icon } from "../../../components/Icon";
import type { SchoolSystemInfo, TimetableAccount, TimetableSyncSummary } from "../../../lib/timetable";
import { focusRing, palette } from "../../../theme";
import { TIMETABLE_MONO_FONT, formatSyncTime } from "../palette";
import { TimetableSwitch } from "./switch";

export interface BoundAccountViewProps {
  readonly account: () => TimetableAccount;
  readonly spec: () => SchoolSystemInfo | undefined;
  readonly summary: () => TimetableSyncSummary | null;
  readonly syncing: () => boolean;
  readonly autoProjectToAgenda: () => boolean;
  readonly confirmLogout: () => boolean;
  readonly clearDataOnLogout: () => boolean;
  readonly onToggleAutoProject: (next: boolean) => void;
  readonly onSyncExisting: () => void;
  readonly onSwitchAccount: () => void;
  readonly onLogout: (clearData: boolean) => void;
  readonly onConfirmLogout: (next: boolean) => void;
  readonly onClearDataOnLogout: (next: boolean) => void;
}

export function BoundAccountView(props: BoundAccountViewProps) {
  const c = () => palette();
  const acc = () => props.account();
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
                          {props.spec()?.shortName ?? acc().systemKind}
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

                      {props.summary() ? (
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
                            {`${props.summary()!.courseCount} 门课程`}
                          </Text>
                          <Text style={{ color: c().label1, fontSize: 12, fontWeight: 500 }}>
                            {`${props.summary()!.examCount} 场考试`}
                          </Text>
                          <Text style={{ color: c().label2, fontSize: 11.5 }}>
                            {`已投影 ${props.summary()!.agendaProjectedCount} 条日程`}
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
                        onPress={() => props.onSwitchAccount()}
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
                            checked={props.clearDataOnLogout}
                            accessibilityLabel="退出时同时清除已同步的课程与考试"
                            onChange={(checked) => props.onClearDataOnLogout(checked)}
                          />
                        </View>
                        <View hitSlop={6} focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={props.confirmLogout() ? "确认退出教务账号" : "退出教务账号"}
                          onPress={() => {
                            if (props.confirmLogout()) {
                              props.onConfirmLogout(false);
                              props.onLogout(props.clearDataOnLogout());
                            } else {
                              props.onConfirmLogout(true);
                            }
                          }}
                          class="flex-row items-center justify-center"
                          style={{
                            height: 32,
                            borderRadius: 8,
                            backgroundColor: props.confirmLogout() ? c().danger : c().dangerSoft,
                          }}
                        >
                          <Text
                            style={{
                              color: props.confirmLogout() ? c().dangerContrast : c().dangerText,
                              fontSize: 12.5,
                              fontWeight: 600,
                            }}
                          >
                            {props.confirmLogout() ? "再次点击确认退出" : "退出教务账号"}
                          </Text>
                        </View>
                      </View>
                    </View>
                  </View>
  );
}
