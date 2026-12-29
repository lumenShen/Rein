// 日期字段：一个「点开就是日历」的基础控件，值一律是本地日历的 `YYYY-MM-DD`。
//
// 为什么要有这一层：`nsh/base` 已经有完整的 `DatePicker`（触发区 + 月历 + 上/下月 +
// 可选日期 + 清除），但程序里日期是**手写**的——左右箭头 ±1 天、`+28 天`、纯文本
// 输入「2027-01-19」。三种写法各自都没校验、都不能跳月，用户要改到下周得点七次。
//
// 这一层的职责只有三件：
//   1. 把 `DateKey`（`YYYY-MM-DD`）与 base 控件的字符串值对上，调用方不必碰 null/数组；
//   2. 统一外观（工具条里的胶囊、深浅主题、占位符）；
//   3. 把「哪些日子不能选」作为函数传下去，由 base 的 `disabledMatcher` 逐日询问。
//
// 刻意**不做**「取消 / 确定」两步：本程序的日期字段都活在一张有自己「保存」的表单里，
// 再要一次「确定」只是多一次点击；选完那一天就落地（base 的 popup 自己会收起）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { DatePicker } from "nsh/base";

import { Icon } from "../Icon";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS, ios27 } from "../../ui/ios27";

export interface DateFieldProps {
  /** 当前日期（本地日历 `YYYY-MM-DD`）；`null` = 没有值，显示占位符。 */
  readonly value: string | null;
  readonly onChange: (next: string | null) => void;
  /** 读屏念的名字（「日程日期」「考试日期」）。 */
  readonly accessibilityLabel: string;
  /** 没有值时显示的文字，默认「选择日期」。 */
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** 是否给一个清除键（`onChange(null)`）。有「截止日期」这类可清空的字段才需要。 */
  readonly cleanable?: boolean;
  /** 不能选的日子：`date` 是 `YYYY-MM-DD`，返回 `true` 就置灰。 */
  readonly disabledMatcher?: (date: string) => boolean;
  /** 触发区上的日期写法，默认 `2026/05/01`；日程这类看重星期的场合可以传「12月21日 周一」。 */
  readonly format?: (dateKey: string) => string;
  /** 触发区的外形，默认是 36pt 高的浅底胶囊（与表单里的其它控件同高）。 */
  readonly style?: ViewStyle;
}

/** `YYYY-MM-DD` → `2026/05/01`（与设计稿的日期写法一致，也避开 `-` 的负号感）。 */
export function dateKeyLabel(value: string): string {
  return value.replaceAll("-", "/");
}

export function DateField(props: DateFieldProps): JSX.Element {
  const c = () => palette();
  const has = () => props.value !== null;

  const triggerStyle = (): ViewStyle => ({
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: IOS27_METRICS.dateTimeTriggerH,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: IOS27_METRICS.dateTimeTriggerH / 2,
    backgroundColor: ios27().fills.tertiary,
    opacity: props.disabled === true ? 0.5 : 1,
    ...props.style,
  });

  return (
    <DatePicker
      value={props.value}
      // base 的日期就是 `YYYY-MM-DD`：与 `DateKey` 同一个格式，不做换算。
      onChange={(event) => props.onChange(typeof event.value === "string" ? event.value : null)}
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled === true}
      cleanable={props.cleanable === true}
      clearButtonAccessibilityLabel="清除日期"
      // 自己的清除键内容：base 默认画一个「×」，在深色底上太轻；写成字也更好被读到与点到。
      clearButton={
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "500" }}>{"清除"}</Text>
      }
      dateFormat="%Y/%m/%d"
      disabledMatcher={
        props.disabledMatcher === undefined ? undefined : (date: string) => props.disabledMatcher!(date)
      }
      previousAccessibilityLabel="上个月"
      nextAccessibilityLabel="下个月"
      trigger={
        <View focusVisibleStyle={focusRing()} style={triggerStyle()}>
          <Icon name="calendar" size={13} color={c().label2} />
          <Text
            style={{
              color: has() ? c().label1 : c().label3,
              fontSize: 15,
              fontWeight: has() ? "600" : "400",
              fontVariant: ["tabular-nums"],
            }}
          >
            {props.value === null
              ? (props.placeholder ?? "选择日期")
              : (props.format ?? dateKeyLabel)(props.value)}
          </Text>
        </View>
      }
    />
  );
}
