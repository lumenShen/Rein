// 手动新增「课程」表单字段：名称 / 教师 / 地点 / 星期 / 节次 / 周次。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { ISO_WEEKDAY_SHORT, type IsoWeekday } from "../../../lib/timetable";
import { palette } from "../../../theme";
import { AppleButton, AppleTextField } from "../../../ui/controls";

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
        <AppleTextField
          value={cName()}
          placeholder="例如：数据结构"
          accessibilityLabel="课程名称"
          narrow={narrow()}
          onChange={(value) => cName.set(value)}
        />
      </View>

      <View class="flex-col" style={{ gap: 4 }}>
        <Text style={{ color: c().label2, fontSize: 12 }}>星期</Text>
        <View class="flex-row" style={{ gap: 4 }}>
          {([1, 2, 3, 4, 5, 6, 7] as const).map((day) => {
            const active = cWeekday() === day;
            return (
              <AppleButton
                label={ISO_WEEKDAY_SHORT[day].slice(1)}
                accessibilityLabel={ISO_WEEKDAY_SHORT[day]}
                narrow={narrow()}
                size="small"
                tone={active ? "primary" : "default"}
                selected={active}
                grow
                onPress={() => cWeekday.set(day)}
                style={{ paddingLeft: 0, paddingRight: 0 }}
              />
            );
          })}
        </View>
      </View>

      <View class="flex-row" style={{ gap: 8 }}>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>开始节次</Text>
          <AppleTextField
            value={cStartUnit()}
            placeholder="1"
            accessibilityLabel="开始节次"
            narrow={narrow()}
            mono
            onChange={(value) => cStartUnit.set(value)}
          />
        </View>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>结束节次</Text>
          <AppleTextField
            value={cEndUnit()}
            placeholder="2"
            accessibilityLabel="结束节次"
            narrow={narrow()}
            mono
            onChange={(value) => cEndUnit.set(value)}
          />
        </View>
      </View>

      <View class="flex-col" style={{ gap: 4 }}>
        <Text style={{ color: c().label2, fontSize: 12 }}>教学周次</Text>
        <AppleTextField
          value={cWeeks()}
          placeholder="1-16 或 1-8,10-16"
          accessibilityLabel="教学周次"
          narrow={narrow()}
          mono
          onChange={(value) => cWeeks.set(value)}
        />
      </View>

      <View class="flex-row" style={{ gap: 8 }}>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>教室</Text>
          <AppleTextField
            value={cRoom()}
            placeholder="如 11B303*"
            accessibilityLabel="上课教室"
            narrow={narrow()}
            onChange={(value) => cRoom.set(value)}
          />
        </View>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>任课教师</Text>
          <AppleTextField
            value={cTeacher()}
            placeholder="可选"
            accessibilityLabel="任课教师"
            narrow={narrow()}
            onChange={(value) => cTeacher.set(value)}
          />
        </View>
      </View>
    </View>
  );
}
