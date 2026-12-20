// 「到点」时刻选择：今天/明天 + 时:分 滚轮。
//
// 为什么不用系统 time picker：可选取值本身就是一条业务约束——**智能/到点都不能排到
// 太远的未来**。用平台原生控件就把值域交给了平台，而我们只允许「今天 / 明天」两天。
//
// 为什么不用「± 按钮 + 数字键盘」：那是「同一种选择」的第四种写法（前面已有 `±` 步进器、
// 数字输入框、`TimeField`）。滚轮把三者合一：拖一下就换，点一行就跳过去，读屏逐行念。
//
// 这里只产出 `{ day, hour, minute }`，不碰时区、不碰「现在」——时钟语义在调用方
// （`demo/plan.ts` 的 `untilToMs` / `untilFromMs`）。

import { Text, View } from "nsh";
import type { JSX } from "nsh";

import { optionRange } from "../../lib/wheelModel";
import { focusRing, palette } from "../../theme";
import { WheelPicker } from "./WheelPicker";
import type { WheelColumn } from "./WheelPicker";

/** 到点的目标时刻：`day` 0 = 今天、1 = 明天。 */
export interface UntilValue {
  readonly day: 0 | 1;
  readonly hour: number;
  readonly minute: number;
}

export interface TimeWheelProps {
  readonly value: UntilValue;
  /** 分钟步进（与旧版一致：5 分钟）。 */
  readonly minuteStep: number;
  readonly onChange: (next: UntilValue) => void;
  readonly disabled?: boolean;
}

const HOURS: readonly number[] = optionRange(0, 23);

/** 今天是「现在」，明天是「下一个日历日」——两天就是全部合法值。 */
const DAYS: readonly { readonly value: 0 | 1; readonly label: string }[] = [
  { value: 0, label: "今天" },
  { value: 1, label: "明天" },
];

export function TimeWheel(props: TimeWheelProps): JSX.Element {
  const c = () => palette();
  const value = () => props.value;

  // 分钟列跟着步进走：步进 5 就只有 0/5/…/55，滚轮里不会出现「差 2 分钟」的格子。
  const minutes = () => optionRange(0, 60 - props.minuteStep, props.minuteStep);

  const hourColumn = (): WheelColumn => ({
    key: "hour",
    label: "小时",
    options: HOURS,
    value: value().hour,
    width: 76,
  });

  const minuteColumn = (): WheelColumn => ({
    key: "minute",
    label: "分钟",
    options: minutes(),
    value: value().minute,
    width: 76,
  });

  const onColumn = (key: string, next: number) => {
    if (key === "hour") {
      props.onChange({ ...value(), hour: next });
      return;
    }
    props.onChange({ ...value(), minute: next });
  };

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      {/* 日：只有两天，用两个胶囊比滚轮更快，也让「不允许选更远」一目了然。 */}
      <View class="flex-row" style={{ gap: 6 }}>
        <Each of={DAYS} key={(day) => day.value}>
          {(day) => {
            const active = value().day === day().value;
            return (
              <Text
                role="button"
                accessibilityLabel={`日期：${day().label}`}
                accessibilityState={{ selected: active, disabled: props.disabled }}
                focusVisibleStyle={focusRing()}
                hitSlop={4}
                onPress={
                  props.disabled ? undefined : () => props.onChange({ ...value(), day: day().value })
                }
                style={{
                  flexGrow: 1,
                  flexBasis: 0,
                  paddingTop: 7,
                  paddingBottom: 7,
                  borderRadius: 999,
                  textAlign: "center",
                  fontSize: 12,
                  color: active ? c().accentContrast : c().label1,
                  backgroundColor: active ? c().accent : c().fill5,
                }}
              >
                {day().label}
              </Text>
            );
          }}
        </Each>
      </View>

      {/* 时 / 分两列共用一条高亮带，和设计稿一致：中间那行是一整个「时刻」。
          冒号不画——`01 00` 已经够了，读屏念的是「小时 01」「分钟 00」。 */}
      <WheelPicker
        columns={[hourColumn(), minuteColumn()]}
        onChange={onColumn}
        disabled={props.disabled}
      />

      {/* 一行说明为什么只有两天：约束写在界面上，用户才不用去猜。 */}
      <Text style={{ color: c().label3, fontSize: 10.5, lineHeight: 16 }}>
        {`只能选今天或明天 · 每 ${props.minuteStep} 分钟一格`}
      </Text>
    </View>
  );
}
