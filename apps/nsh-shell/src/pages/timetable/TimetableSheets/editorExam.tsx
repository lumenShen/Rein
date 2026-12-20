// 手动新增「考试」表单字段：名称 / 类型 / 日期 / 时间 / 地点 / 座位。
//
// 从 `editor.tsx` 拆出。signal 对象直接透传，所有权留在 `TimetableEditorSheet`。
// 只负责字段；`<If when={mode() === "exam"}>` 由父组件保留。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { Input } from "nsh/base";
import type { IsoWeekday } from "../../../lib/timetable";
import { DateField } from "../../../components/picker";
import { focusRing, palette } from "../../../theme";
import { TIMETABLE_MONO_FONT } from "../palette";
import { fieldInputStyle } from "./shared";

export interface ExamFieldsViewProps {
  readonly narrow: () => boolean;
  readonly eName: Signal<string>;
  readonly eKind: Signal<string>;
  readonly eDate: Signal<string>;
  readonly eStart: Signal<string>;
  readonly eEnd: Signal<string>;
  readonly eRoom: Signal<string>;
  readonly eSeat: Signal<string>;
}

export function ExamFieldsView(props: ExamFieldsViewProps) {
  const c = () => palette();
  const { narrow, eName, eKind, eDate, eStart, eEnd, eRoom, eSeat } = props;
  return (
                <View class="flex-col" style={{ gap: 10 }}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>考试科目</Text>
                    <Input
                      value={eName()}
                      placeholder="例如：高等数学A1"
                      accessibilityLabel="考试科目"
                      onChange={({ value }) => eName.set(value)}
                      style={fieldInputStyle(narrow())}
                    />
                  </View>

                  <View class="flex-row" style={{ gap: 8 }}>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>考试日期</Text>
                      {/* 日历而不是文本框：手打「2027-01-19」既容易错位，也没法跳月。 */}
                      <DateField
                        value={eDate() === "" ? null : eDate()}
                        onChange={(next) => eDate.set(next ?? "")}
                        accessibilityLabel="考试日期"
                        placeholder="选择日期"
                        style={{
                          width: "100%",
                          height: fieldInputStyle(narrow()).height,
                          backgroundColor: c().panelBg,
                          boxShadow: `0 0 0 0.5px ${c().separator}`,
                        }}
                      />
                    </View>
                    <View class="flex-col" style={{ width: 100, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>类型</Text>
                      <Input
                        value={eKind()}
                        placeholder="期末"
                        accessibilityLabel="考试类型"
                        onChange={({ value }) => eKind.set(value)}
                        style={fieldInputStyle(narrow())}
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
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>结束时间</Text>
                      <Input
                        value={eEnd()}
                        placeholder="12:20"
                        accessibilityLabel="考试结束时间"
                        onChange={({ value }) => eEnd.set(value)}
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                        style={fieldInputStyle(narrow())}
                      />
                    </View>
                    <View class="flex-col" style={{ width: 100, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>座位号</Text>
                      <Input
                        value={eSeat()}
                        placeholder="可选"
                        accessibilityLabel="座位号"
                        onChange={({ value }) => eSeat.set(value)}
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                  </View>
                </View>
  );
}
