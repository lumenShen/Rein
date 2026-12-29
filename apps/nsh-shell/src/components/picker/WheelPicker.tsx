// 滚轮选择器：一列数字，中间那一行是当前值。**所有「选一个数」的地方都走它。**
//
// 为什么要有这一层（而不是每处各写一个）：
//
//   程序里「选一个数」出现过四种写法——`±` 按钮、数字键盘、手写步进器、纯文本输入框。
//   同一个概念四种手感，用户要学四遍；而滚轮只有一种手感：**上下拖，中间那行就是值**。
//   这一份实现把拖动、点选、鼠标滚轮与读屏都收在一起，调用方只给「有哪些值 + 现在是哪个」。
//
// 手势语义（和 iOS 的 `UIPickerView` 一致）：
//
//   1. **上下拖动**：位移除以行高就是「换几格」，松手时按位移 + 甩动的速度取整；
//   2. **点一行**：那一行滚到中间（鼠标、读屏、自动化测试都走这条路径）；
//   3. **鼠标滚轮**：一格一行（桌面没有手指，滚轮是那里的「拖」）。
//
// 三件事都在改同一个值，所以调用方只需要一个 `onChange(key, value)`。
//
// 视觉上「越远越淡」用主题的三级文字色而不是手写 alpha：深浅两套主题各自达标，
// 不会出现深色下第三行看不见的情况（`palette()` 的对比度由 `tests/palette-contrast.test.mjs` 守门）。

import { Easing, PanResponder, Text, View, createAnimatedValue, reduceMotion } from "nsh";
import type { JSX, ViewStyle } from "nsh";

import {
  WHEEL_OVERSCROLL_ROWS,
  WHEEL_ROW_PX,
  WHEEL_VISIBLE_ROWS,
  clampDragOffset,
  indexOfValue,
  settleIndex,
  wheelSteps,
} from "../../lib/wheelModel";
import { focusRing, palette } from "../../theme";
import { pad2 } from "../../ui/format";
import { IOS27_METRICS, ios27 } from "../../ui/ios27";

/** 一列：值域、当前值，以及它在读屏里叫什么。 */
export interface WheelColumn {
  /** 回调里的列标识（`"hour"` / `"minute"`），同一组里唯一。 */
  readonly key: string;
  /** 读屏用的列名（「小时」）。也用作行标签的前缀：「小时 09」。 */
  readonly label: string;
  /** 可选值，从小到大。循环列由 `wrap` 决定首尾是否相接。 */
  readonly options: readonly number[];
  /** 当前值；不在 `options` 里时取最接近的一个（脏数据不会让滚轮空转）。 */
  readonly value: number;
  /** 首尾是否相接（时 / 分），默认 `true`；`颗数` `间隔周数` 这类要传 `false`。 */
  readonly wrap?: boolean;
  /** 显示文案，默认两位补零（`pad2`）。 */
  readonly format?: (value: number) => string;
  /** 列宽；不给就按剩余宽度平分。 */
  readonly width?: ViewStyle["width"];
}

export interface WheelPickerProps {
  readonly columns: readonly WheelColumn[];
  readonly onChange: (key: string, value: number) => void;
  /** 行高，默认 40。视觉上的一行与「拖多远算一格」必须是同一个数。 */
  readonly rowPx?: number;
  /** 视口里显示几行（奇数），默认 5。 */
  readonly visibleRows?: number;
  readonly disabled?: boolean;
}

/** 三档文字：正中 / 邻行 / 远行。字号与颜色一起收，才不像「被打了码」。 */
interface RowTone {
  readonly color: string;
  readonly fontSize: number;
  readonly fontWeight: "600" | "500" | "400";
}

const SETTLE_MS = 160;

function toneFor(distance: number, colors: ReturnType<typeof palette>): RowTone {
  if (distance === 0) return { color: colors.label1, fontSize: 26, fontWeight: "600" };
  if (distance === 1) return { color: colors.label2, fontSize: 22, fontWeight: "500" };
  return { color: colors.label3, fontSize: 19, fontWeight: "400" };
}

interface ColumnProps {
  readonly column: WheelColumn;
  readonly rowPx: number;
  readonly visibleRows: number;
  readonly half: number;
  readonly disabled: boolean;
  readonly onChange: (key: string, value: number) => void;
}

/**
 * 一列滚轮。
 *
 * 布局是「居中常量 + 位移量」：行永远按 `-half..+half` 排好，中间那一行的位置是固定的，
 * 手指的位移只体现在 `offset` 上。换格时行内容整体挪一位、`offset` 里剩下的那点位移
 * 再回弹掉——两者相加等于手指走过的距离，所以松手时不跳。
 */
function WheelColumnView(props: ColumnProps): JSX.Element {
  const c = () => palette();
  const offset = createAnimatedValue(0);

  const options = () => props.column.options;
  const count = () => options().length;
  const wraps = () => props.column.wrap !== false;
  const index = () => indexOfValue(options(), props.column.value);
  const format = (value: number) => (props.column.format ?? pad2)(value);
  const height = () => props.rowPx * props.visibleRows;

  /** 落地一个新值。`steps = 0`（到头了、或值没变）时什么也不做。 */
  const commit = (steps: number) => {
    if (props.disabled || steps === 0 || count() === 0) return;
    const target = settleIndex(index() + steps, count(), wraps());
    const next = options()[target];
    if (next === undefined || next === props.column.value) return;
    props.onChange(props.column.key, next);
  };

  const settle = (dy: number, vy: number) => {
    const rowPx = props.rowPx;
    const steps = wheelSteps({
      dy,
      vy,
      index: index(),
      count: count(),
      wrap: wraps(),
      rowPx,
    });
    // 先在 `offset` 里留住「手指走过、但整行还没走完」的那一段，再回弹到 0：
    // 提交的一瞬间 `commit` 已经把行整体挪了 `steps` 行，两者相加正好等于 `dy`。
    offset.set(clampDragOffset(dy, rowPx) + steps * rowPx);
    commit(steps);
    if (reduceMotion()) {
      offset.set(0);
      return;
    }
    void offset.timing(0, { duration: SETTLE_MS, easing: Easing.out(Easing.cubic) });
  };

  const responder = PanResponder.create({
    // 点按要能落到「某一行」上，所以按下时不抢；明显是纵向拖动才接管。
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_event, gesture) =>
      !props.disabled && Math.abs(gesture.dy) > 6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
    onPanResponderGrant: () => offset.set(0),
    onPanResponderMove: (_event, gesture) => offset.set(clampDragOffset(gesture.dy, props.rowPx)),
    onPanResponderRelease: (_event, gesture) => settle(gesture.dy, gesture.vy),
    onPanResponderTerminate: () => settle(0, 0),
    // 手指还在列上时被别人抢走，等于拖到一半被弹回。
    onPanResponderTerminationRequest: () => false,
  });

  /** 鼠标滚轮：一格一行。触控板给的是 `points`，换算成行数再取整。 */
  const onWheel = (event: { delta: { y: number }; deltaMode: "points" | "lines" }) => {
    if (props.disabled) return;
    const notches = event.deltaMode === "lines" ? event.delta.y : event.delta.y / props.rowPx;
    const steps = Math.round(notches);
    // 与拖动同一个方向：向下滚 = 看后面的值 = 索引增大。
    commit(steps);
  };

  /** 读屏的「下一个 / 上一个」：不必一行一行去点，也不用真的拖。 */
  const onAccessibilityAction = (event: { actionName: string }) => {
    if (event.actionName === "increment") commit(1);
    else if (event.actionName === "decrement") commit(-1);
  };

  /**
   * 视口里的每一行：`k` 是相对正中的偏移（`-half..+half`），
   * `value === null` 表示「这里没有值」——有序列的两端之外留空位，
   * 滚轮的高度才不会跟着值跳。
   */
  const rowData = (): { readonly k: number; readonly value: number | null }[] => {
    const out: { readonly k: number; readonly value: number | null }[] = [];
    const from = -props.half - WHEEL_OVERSCROLL_ROWS;
    const to = props.half + WHEEL_OVERSCROLL_ROWS;
    for (let k = from; k <= to; k += 1) {
      const raw = index() + k;
      const outside = !wraps() && (raw < 0 || raw > count() - 1);
      const value =
        count() === 0 || outside ? null : (options()[settleIndex(raw, count(), wraps())] ?? null);
      out.push({ k, value });
    }
    return out;
  };

  /** 一行：空位、或一个可点的值。 */
  const renderRow = (k: number, value: number | null): JSX.Element => {
    if (value === null) {
      return <View style={{ height: props.rowPx }} />;
    }
    const tone = toneFor(Math.abs(k), c());
    const selected = value === props.column.value;
    return (
      <Text
        role="button"
        accessibilityLabel={`${props.column.label} ${format(value)}`}
        accessibilityState={{ selected, disabled: props.disabled }}
        focusVisibleStyle={focusRing()}
        hitSlop={2}
        onPress={props.disabled ? undefined : () => commit(k)}
        hoverStyle={props.disabled ? undefined : { opacity: 0.72 }}
        activeStyle={props.disabled ? undefined : { opacity: 0.5 }}
        style={{
          height: props.rowPx,
          lineHeight: props.rowPx,
          textAlign: "center",
          color: tone.color,
          fontSize: tone.fontSize,
          fontWeight: tone.fontWeight,
          opacity: props.disabled ? 0.4 : 1,
          fontVariant: ["tabular-nums"],
        }}
      >
        {format(value)}
      </Text>
    );
  };

  return (
    <View
      // 容器只说「这一列叫什么」；值由各行播报（行是按钮，读屏可以逐行念，也可以用下面的动作翻一格）。
      role="adjustable"
      accessibilityLabel={props.column.label}
      accessibilityValue={{ text: format(props.column.value) }}
      accessibilityActions={[
        { name: "increment", label: "下一个" },
        { name: "decrement", label: "上一个" },
      ]}
      onAccessibilityAction={onAccessibilityAction}
      onWheel={onWheel}
      {...responder.panHandlers}
      testID={`wheel-${props.column.key}`}
      style={{
        height: height(),
        width: props.column.width ?? undefined,
        flexGrow: props.column.width === undefined ? 1 : 0,
        flexBasis: props.column.width === undefined ? 0 : undefined,
        minWidth: 0,
        overflow: "hidden",
        position: "relative",
        opacity: props.disabled ? 0.6 : 1,
      }}
    >
      {/* 行条子：绝对定位在正中，位移只体现在 `translateY` 上。 */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          // 让 `k = 0` 那一行正好落在视口正中（条子从 `k = -half - 1` 开始画）。
          top: height() / 2 - props.rowPx / 2 - (props.half + WHEEL_OVERSCROLL_ROWS) * props.rowPx,
          transform: [{ translateY: offset }],
        }}
      >
        {/* `key="index"`：行按位置保留——滚动的是一整条带子，位置变了不该重建行。 */}
        <Each of={rowData()} key="index">
          {(row) => renderRow(row().k, row().value)}
        </Each>
      </View>
    </View>
  );
}

/**
 * 一组滚轮（一列或多列）。
 *
 * 多列之间不共用状态：每一列各自 `onChange(key, value)`，由调用方把值拼起来——
 * 「时 : 分」在业务上是两个数，只有调用方知道它们合起来是什么意思。
 */
export function WheelPicker(props: WheelPickerProps): JSX.Element {
  const rowPx = () => props.rowPx ?? WHEEL_ROW_PX;
  const visibleRows = () => {
    const raw = props.visibleRows ?? WHEEL_VISIBLE_ROWS;
    // 必须是奇数：正中才有「一行」，否则「当前值」会被劈成两行。
    return raw % 2 === 1 ? Math.max(3, raw) : Math.max(3, raw + 1);
  };
  const half = () => (visibleRows() - 1) / 2;
  const c = () => palette();

  return (
    <View
      class="flex-row items-center justify-center"
      style={{
        gap: 8,
        flexGrow: 1,
        minWidth: 0,
        position: "relative",
        height: rowPx() * visibleRows(),
      }}
    >
      {/* 高亮带横贯整组（「时 : 分」共用一条），对齐 iOS 27 Date/Time Wheel r=7 与 Fills/4 Quaternary。 */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: (rowPx() * (visibleRows() - 1)) / 2,
          height: rowPx(),
          borderRadius: IOS27_METRICS.dateWheelBarRadius,
          backgroundColor: ios27().fills.quaternary,
        }}
      />
      {/* 列按 `key` 保留：调用方每次渲染都会重建 `columns` 数组，
          但列组件里有自己的动画值，重建会把正在回弹的位移丢掉。 */}
      <Each of={props.columns} key={(column) => column.key}>
        {(column) => (
          <WheelColumnView
            column={column()}
            rowPx={rowPx()}
            visibleRows={visibleRows()}
            half={half()}
            disabled={props.disabled === true}
            onChange={props.onChange}
          />
        )}
      </Each>
    </View>
  );
}
