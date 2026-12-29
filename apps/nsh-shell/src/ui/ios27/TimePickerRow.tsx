// Apple iOS 27 UI Kit · Date and Time Pickers（时间行与紧凑玻璃卡片）。
// 1:1 对照 Sketch `Time Picker`（52pt、67×34 胶囊时间 + 100×36 AM/PM）与 `Compact Picker`（320pt r=13）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { IosSegmentedControl } from "./SegmentedControl";
import { IosInlineCalendar } from "./DateTimePicker";
import { formatTimeDisplay } from "./dateTimeModel.ts";

export interface Ios27TimePickerRowProps {
  readonly hour: number;
  readonly minute: number;
  readonly use12h?: boolean;
  readonly label?: string;
  readonly onChange: (next: { readonly hour: number; readonly minute: number }) => void;
  readonly style?: ViewStyle;
}

/** iOS 27 52pt 时间行（左标签 + 67×34 胶囊时间 + 100×36 AM/PM 分段）。 */
export function IosTimePickerRow(props: Ios27TimePickerRowProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const formatted = () => formatTimeDisplay(props.hour, props.minute, props.use12h === true);

  const togglePeriod = (nextPeriod: string) => {
    const isPm = nextPeriod === "PM";
    const curPm = props.hour >= 12;
    if (isPm === curPm) return;
    const nextHour = isPm ? (props.hour % 12) + 12 : props.hour % 12;
    props.onChange({ hour: nextHour, minute: props.minute });
  };

  const stepMinute = (delta: number) => {
    const total = ((props.hour * 60 + props.minute + delta) % 1440 + 1440) % 1440;
    props.onChange({ hour: Math.floor(total / 60), minute: total % 60 });
  };

  return (
    <View
      class="flex-row items-center justify-between"
      style={{
        height: IOS27_METRICS.listRowH,
        borderTopWidth: 0.5,
        borderTopColor: k().separators.opaque,
        gap: 10,
        ...props.style,
      }}
    >
      <Text style={{ color: c().label1, fontSize: 17, lineHeight: 22 }}>
        {props.label ?? "时间"}
      </Text>

      <View class="flex-row items-center" style={{ gap: 8 }}>
        <View
          role="button"
          hitSlop={5}
          accessibilityLabel="调整时间"
          focusVisibleStyle={focusRing()}
          onPress={() => stepMinute(5)}
          class="items-center justify-center"
          style={{
            minWidth: 67,
            height: 34,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: 17,
            backgroundColor: k().fills.tertiary,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 17, fontVariant: ["tabular-nums"] }}>
            {formatted().text}
          </Text>
        </View>

        <If when={props.use12h === true}>
          <IosSegmentedControl
            size="small"
            accessibilityLabel="上午或下午"
            items={[
              { id: "AM", label: "AM" },
              { id: "PM", label: "PM" },
            ]}
            activeId={formatted().period}
            onChange={togglePeriod}
            style={{ width: 100 }}
          />
        </If>
      </View>
    </View>
  );
}

export interface Ios27CompactDateTimePickerProps {
  readonly date: string | null;
  readonly hour?: number;
  readonly minute?: number;
  readonly showTime?: boolean;
  readonly use12h?: boolean;
  readonly disabledMatcher?: (dateKey: string) => boolean;
  readonly onDateChange: (dateKey: string) => void;
  readonly onTimeChange?: (next: { readonly hour: number; readonly minute: number }) => void;
  readonly style?: ViewStyle;
}

/** 320pt（r=13）液态玻璃紧凑日期时间选择器卡片。 */
export function IosCompactDateTimePicker(props: Ios27CompactDateTimePickerProps): JSX.Element {
  return (
    <GlassSurface
      kind="sheet"
      lightGroup="modal"
      class="flex-col"
      style={{
        width: IOS27_METRICS.dateCompactW,
        borderRadius: IOS27_METRICS.dateCompactRadius,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 6,
        paddingBottom: 6,
        gap: 6,
        ...props.style,
      }}
    >
      <IosInlineCalendar
        value={props.date}
        disabledMatcher={props.disabledMatcher}
        onChange={props.onDateChange}
      />
      <If when={props.showTime === true && props.onTimeChange !== undefined}>
        <IosTimePickerRow
          hour={props.hour ?? 9}
          minute={props.minute ?? 0}
          use12h={props.use12h}
          onChange={(next) => props.onTimeChange?.(next)}
        />
      </If>
    </GlassSurface>
  );
}
