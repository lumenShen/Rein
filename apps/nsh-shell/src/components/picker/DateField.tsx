// 日期字段：一个「点开就是日历」的基础控件，值一律是本地日历的 `YYYY-MM-DD`。
//
// 统一委托至 Apple iOS 27 UI Kit：触发键沿用 36pt 玻璃胶囊，弹层使用
// `IosPopover`（fixed + 规范 gap 贴近触发键）+ `IosInlineCalendar`（40pt 抬头 +
// 38×38 圆格），不再保留 `nsh/base DatePicker` 的第二套弹层皮肤。
//
// 刻意**不做**「取消 / 确定」两步：本程序的日期字段都活在一张有自己「保存」的表单里，
// 再要一次「确定」只是多一次点击；选完那一天就落地并收起。

import { Text, View, signal, windowSize } from "nsh";
import type { JSX, ViewRef, ViewStyle } from "nsh";
import { Icon } from "../Icon";
import { focusRing, palette } from "../../theme";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import { resolveMenuAnchor } from "../../lib/menuAnchor";
import { IOS27_METRICS, IosInlineCalendar, IosPopover, ios27 } from "../../ui/ios27";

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

const DATE_POPUP_W = 320;

export function DateField(props: DateFieldProps): JSX.Element {
  const c = () => palette();
  const has = () => props.value !== null;
  const open = signal(false);
  const anchor = signal<ReturnType<typeof resolveMenuAnchor> | null>(null);
  let triggerRef: ViewRef | undefined;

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

  const openCalendar = () => {
    if (props.disabled === true) return;
    if (open()) {
      open.set(false);
      return;
    }
    const node = triggerRef;
    if (node === undefined) {
      open.set(true);
      return;
    }
    void measureMotionRect(node).then((rect) => {
      if (rect === null) {
        open.set(true);
        return;
      }
      const win = windowSize();
      anchor.set(
        resolveMenuAnchor(rect, {
          viewportWidth: win.width,
          viewportHeight: win.height,
          menuWidth: DATE_POPUP_W,
          estimatedHeight: 360,
          align: "start",
        }),
      );
      open.set(true);
    });
  };

  const label = () =>
    props.value === null
      ? (props.placeholder ?? "选择日期")
      : (props.format ?? dateKeyLabel)(props.value);

  return (
    <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
      <View
        ref={(node: ViewRef | null) => {
          triggerRef = node ?? undefined;
        }}
        role="button"
        hitSlop={4}
        disabled={props.disabled === true}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityState={{ expanded: open(), disabled: props.disabled === true }}
        focusVisibleStyle={focusRing()}
        onPress={openCalendar}
        style={triggerStyle()}
      >
        <Icon name="calendar" size={13} color={c().label2} />
        <Text
          style={{
            color: has() ? c().label1 : c().label3,
            fontSize: 15,
            fontWeight: has() ? "600" : "400",
            fontVariant: ["tabular-nums"],
          }}
        >
          {label()}
        </Text>
      </View>

      <If when={props.cleanable === true && has() && props.disabled !== true}>
        <View
          role="button"
          hitSlop={8}
          accessibilityLabel="清除日期"
          focusVisibleStyle={focusRing()}
          onPress={() => props.onChange(null)}
          class="items-center justify-center"
          style={{ minHeight: 32, paddingLeft: 4, paddingRight: 4 }}
          hoverStyle={{ opacity: 0.72 }}
        >
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "500" }}>清除</Text>
        </View>
      </If>

      <IosPopover
        fixed
        open={open() && anchor() !== null}
        arrow="none"
        width={DATE_POPUP_W}
        anchorStyle={anchor() ?? undefined}
        testID="date-field-popup"
        onClose={() => open.set(false)}
      >
        <View class="flex-col" style={{ padding: 12 }}>
          <IosInlineCalendar
            value={props.value}
            disabledMatcher={props.disabledMatcher}
            onChange={(dateKey) => {
              props.onChange(dateKey);
              open.set(false);
            }}
          />
        </View>
      </IosPopover>
    </View>
  );
}
