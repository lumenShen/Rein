// Apple iOS 27 UI Kit · Date and Time Pickers（触发胶囊与内联月历）。
// 1:1 对照 Sketch `Buttons/Date|Time`（36pt 全胶囊）与 `Date Picker Month`（40pt 抬头 + 38×38 圆格）。

import { Text, View, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import {
  WEEKDAY_LABELS,
  buildCalendarMonth,
  formatMonthHeading,
  parseDateKey,
  stepYearMonth,
  todayDateKey,
} from "./dateTimeModel.ts";

export interface Ios27DateTimeTriggerProps {
  readonly label: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly onPress?: () => void;
  readonly style?: ViewStyle;
}

/** 36pt 全胶囊日期/时间触发键（Sketch `Buttons/Date` & `Buttons/Time`）。 */
export function IosDateTimeTrigger(props: Ios27DateTimeTriggerProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  return (
    <View
      testID={props.testID}
      role="button"
      hitSlop={4}
      disabled={props.disabled === true}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ selected: props.selected === true, disabled: props.disabled === true }}
      focusVisibleStyle={focusRing()}
      onPress={props.disabled === true ? undefined : props.onPress}
      class="flex-row items-center justify-center"
      style={{
        height: IOS27_METRICS.dateTimeTriggerH,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: IOS27_METRICS.dateTimeTriggerH / 2,
        backgroundColor: k().fills.tertiary,
        opacity: props.disabled === true ? 0.5 : 1,
        ...pressStyle("button").transitionStyle,
        ...props.style,
      }}
      hoverStyle={props.disabled === true ? undefined : { backgroundColor: k().fills.secondary }}
      activeStyle={props.disabled === true ? undefined : pressStyle("button").activeStyle}
    >
      <Text
        style={{
          color: props.selected === true ? c().accentText : c().label1,
          fontSize: 16,
          fontWeight: props.selected === true ? "600" : "400",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export interface Ios27InlineCalendarProps {
  readonly value: string | null;
  readonly onChange: (dateKey: string) => void;
  readonly disabledMatcher?: (dateKey: string) => boolean;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

/** iOS 27 内联月历（40pt 抬头 + 13pt Bold 星期行 + 38×38pt 圆形日期格）。 */
export function IosInlineCalendar(props: Ios27InlineCalendarProps): JSX.Element {
  const c = () => palette();
  const today = todayDateKey();
  const parsedInit = parseDateKey(props.value ?? today) ?? parseDateKey(today)!;
  const cursor = signal({ year: parsedInit.year, month: parsedInit.month });

  const weeks = () =>
    buildCalendarMonth(
      cursor().year,
      cursor().month,
      props.value,
      today,
      props.disabledMatcher,
    );

  const step = (delta: number) => {
    cursor.update((cur) => stepYearMonth(cur.year, cur.month, delta));
  };

  return (
    <View testID={props.testID ?? "ios27-calendar"} class="flex-col" style={{ gap: 6, ...props.style }}>
      <View class="flex-row items-center justify-between" style={{ height: 40, paddingLeft: 4, paddingRight: 4 }}>
        <View class="flex-row items-center" style={{ gap: 4 }}>
          <Text style={{ color: c().label1, fontSize: 17, lineHeight: 22, fontWeight: "600" }}>
            {formatMonthHeading(cursor().year, cursor().month)}
          </Text>
          <Icon name="chevR" size={12} strokeWidth={2.4} color={c().accentText} />
        </View>
        <View class="flex-row items-center" style={{ gap: 16 }}>
          <View
            role="button"
            hitSlop={10}
            accessibilityLabel="上个月"
            focusVisibleStyle={focusRing()}
            onPress={() => step(-1)}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Icon name="chevL" size={16} strokeWidth={2.2} color={c().label1} />
          </View>
          <View
            role="button"
            hitSlop={10}
            accessibilityLabel="下个月"
            focusVisibleStyle={focusRing()}
            onPress={() => step(1)}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14 }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Icon name="chevR" size={16} strokeWidth={2.2} color={c().label1} />
          </View>
        </View>
      </View>

      <View class="flex-row items-center justify-between">
        <Each of={WEEKDAY_LABELS}>
          {(label) => (
            <View class="items-center justify-center" style={{ flex: 1, height: 20 }}>
              <Text style={{ color: c().label3, fontSize: 12, lineHeight: 18, fontWeight: "700" }}>
                {label()}
              </Text>
            </View>
          )}
        </Each>
      </View>

      <View class="flex-col" style={{ gap: 4 }}>
        <Each of={weeks()}>
          {(week) => (
            <View class="flex-row items-center justify-between">
              <Each of={week()}>
                {(cell) => {
                  const bg = () =>
                    cell().selected ? c().accent : cell().today ? c().accentSoft : "transparent";
                  const fg = () =>
                    cell().disabled
                      ? c().label3
                      : cell().selected
                        ? c().accentContrast
                        : cell().today
                          ? c().accentText
                          : cell().outside
                            ? c().label3
                            : c().label1;
                  return (
                    <View class="items-center justify-center" style={{ flex: 1 }}>
                      <View
                        role="button"
                        hitSlop={3}
                        disabled={cell().disabled}
                        accessibilityLabel={cell().dateKey}
                        accessibilityState={{ selected: cell().selected, disabled: cell().disabled }}
                        focusVisibleStyle={focusRing()}
                        onPress={cell().disabled ? undefined : () => props.onChange(cell().dateKey)}
                        class="items-center justify-center"
                        style={{
                          width: IOS27_METRICS.dateCellSize,
                          height: IOS27_METRICS.dateCellSize,
                          borderRadius: IOS27_METRICS.dateCellSize / 2,
                          backgroundColor: bg(),
                          opacity: cell().disabled ? 0.4 : 1,
                        }}
                        hoverStyle={cell().disabled || cell().selected ? undefined : { backgroundColor: c().fill3 }}
                      >
                        <Text
                          style={{
                            color: fg(),
                            fontSize: 18,
                            fontWeight: cell().selected ? "600" : cell().today ? "500" : "400",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {String(cell().day)}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}
