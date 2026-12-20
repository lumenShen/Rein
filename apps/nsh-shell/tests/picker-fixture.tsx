// 基础选择器的验收夹具：一处挂上滚轮与日期字段，测试直接驱动它们。
//
// 为什么不用 `App.tsx`：`App.tsx` 要连宿主、要有数据才画得出「安排专注」抽屉；
// 而这两个控件本身跟业务无关（给一组值、拿回一个值）。夹具把它们单独摆出来，
// 断言就只关于控件：点一行是否换值、拖一格是否换一格、日历选中是否回报日期。

import { mount, signal, Text, View } from "nsh";

import { DateField, TimeWheel } from "../src/components/picker";
import { WheelPicker } from "../src/components/picker/WheelPicker";
import type { UntilValue } from "../src/components/picker";
import { pad2 } from "../src/ui/format";

function App() {
  const until = signal<UntilValue>({ day: 0, hour: 9, minute: 40 });
  const date = signal<string | null>("2026-05-01");
  const steps = signal<number>(3);
  const clears = signal<string | null>("2026-05-01");

  return (
    <View style={{ paddingTop: 16, paddingLeft: 16, paddingRight: 16, gap: 12 }}>
      <TimeWheel
        value={until()}
        minuteStep={5}
        onChange={(next) => until.set(next)}
      />
      <Text>{`UNTIL ${until().day === 0 ? "今天" : "明天"} ${pad2(until().hour)}:${pad2(until().minute)}`}</Text>

      <DateField
        value={date()}
        onChange={(next) => date.set(next)}
        accessibilityLabel="日程日期"
      />
      <Text>{`DATE ${date() ?? "null"}`}</Text>

      {/* 有序列不该回绕：1..4 里 `-1` 停在 1，`+1` 停在 4。 */}
      <WheelPicker
        columns={[
          { key: "count", label: "颗数", options: [1, 2, 3, 4], value: steps(), wrap: false },
        ]}
        onChange={(_key, next) => steps.set(next)}
      />
      <Text>{`COUNT ${steps()}`}</Text>

      <DateField
        value={clears()}
        onChange={(next) => clears.set(next)}
        accessibilityLabel="截止日期"
        cleanable
      />
      <Text>{`CLEAR ${clears() ?? "null"}`}</Text>
    </View>
  );
}

mount(App);
