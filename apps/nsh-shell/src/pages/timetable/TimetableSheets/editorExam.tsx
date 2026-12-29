// 手动新增「考试」表单字段：名称 / 类型 / 日期 / 时间 / 地点 / 座位。

import { Text, View } from "nsh";
import type { Signal } from "nsh";
import { DateField } from "../../../components/picker";
import { palette } from "../../../theme";
import { AppleTextField, appleInputStyle } from "../../../ui/controls";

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
        <AppleTextField
          value={eName()}
          placeholder="例如：高等数学A1"
          accessibilityLabel="考试科目"
          narrow={narrow()}
          onChange={(value) => eName.set(value)}
        />
      </View>

      <View class="flex-row" style={{ gap: 8 }}>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>考试日期</Text>
          <DateField
            value={eDate() === "" ? null : eDate()}
            onChange={(next) => eDate.set(next ?? "")}
            accessibilityLabel="考试日期"
            placeholder="选择日期"
            style={{
              width: "100%",
              height: appleInputStyle(narrow()).height,
              backgroundColor: c().panelBg,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
            }}
          />
        </View>
        <View class="flex-col" style={{ width: 100, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>类型</Text>
          <AppleTextField
            value={eKind()}
            placeholder="期末"
            accessibilityLabel="考试类型"
            narrow={narrow()}
            onChange={(value) => eKind.set(value)}
          />
        </View>
      </View>

      <View class="flex-row" style={{ gap: 8 }}>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>开始时间</Text>
          <AppleTextField
            value={eStart()}
            placeholder="10:20"
            accessibilityLabel="考试开始时间"
            narrow={narrow()}
            mono
            onChange={(value) => eStart.set(value)}
          />
        </View>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>结束时间</Text>
          <AppleTextField
            value={eEnd()}
            placeholder="12:20"
            accessibilityLabel="考试结束时间"
            narrow={narrow()}
            mono
            onChange={(value) => eEnd.set(value)}
          />
        </View>
      </View>

      <View class="flex-row" style={{ gap: 8 }}>
        <View class="flex-col" style={{ flex: 1, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>考场教室</Text>
          <AppleTextField
            value={eRoom()}
            placeholder="如 11C309*"
            accessibilityLabel="考场教室"
            narrow={narrow()}
            onChange={(value) => eRoom.set(value)}
          />
        </View>
        <View class="flex-col" style={{ width: 100, gap: 4 }}>
          <Text style={{ color: c().label2, fontSize: 12 }}>座位号</Text>
          <AppleTextField
            value={eSeat()}
            placeholder="可选"
            accessibilityLabel="座位号"
            narrow={narrow()}
            mono
            onChange={(value) => eSeat.set(value)}
          />
        </View>
      </View>
    </View>
  );
}
