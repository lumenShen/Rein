// 手动新增「课程」表单字段：名称 / 教师 / 地点 / 星期 / 节次 / 周次。
//
// 从 `editor.tsx` 拆出。signal 对象直接透传（`Signal<T>` 兼作访问器与可写量），
// 所有权留在 `TimetableEditorSheet`，保存时与「考试」表单共用同一个 submit 流程。
// 只负责字段；`<If when={mode() === "course"}>` 由父组件保留。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { Input } from "nsh/base";
import { ISO_WEEKDAY_SHORT, type IsoWeekday } from "../../../lib/timetable";
import { focusRing, palette } from "../../../theme";
import { TIMETABLE_MONO_FONT } from "../palette";
import { fieldInputStyle } from "./shared";

export interface CourseFieldsViewProps {
  readonly narrow: () => boolean;
  readonly cName: Signal<string>;
  readonly cTeacher: Signal<string>;
  readonly cRoom: Signal<string>;
  readonly cWeekday: Signal<IsoWeekday>;
  readonly cStartUnit: Signal<string>;
  readonly cEndUnit: Signal<string>;
  readonly cWeeks: Signal<string>;
}

export function CourseFieldsView(props: CourseFieldsViewProps) {
  const c = () => palette();
  const { narrow, cName, cTeacher, cRoom, cWeekday, cStartUnit, cEndUnit, cWeeks } = props;
  return (
                <View class="flex-col" style={{ gap: 10 }}>
                  <View class="flex-col" style={{ gap: 4 }}>
                    <Text style={{ color: c().label2, fontSize: 12 }}>课程名称</Text>
                    <Input
                      value={cName()}
                      placeholder="例如：数据结构"
                      accessibilityLabel="课程名称"
                      onChange={({ value }) => cName.set(value)}
                      style={fieldInputStyle(narrow())}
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
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>结束节次</Text>
                      <Input
                        value={cEndUnit()}
                        placeholder="2"
                        accessibilityLabel="结束节次"
                        onChange={({ value }) => cEndUnit.set(value)}
                        style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                      style={{ ...fieldInputStyle(narrow()), fontFamily: TIMETABLE_MONO_FONT }}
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
                        style={fieldInputStyle(narrow())}
                      />
                    </View>
                    <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: c().label2, fontSize: 12 }}>任课教师</Text>
                      <Input
                        value={cTeacher()}
                        placeholder="可选"
                        accessibilityLabel="任课教师"
                        onChange={({ value }) => cTeacher.set(value)}
                        style={fieldInputStyle(narrow())}
                      />
                    </View>
                  </View>
                </View>
  );
}
