// 到点选择器：今天/明天 + 时:分，可上下拖动，也可以点数字直接输入。
//
// 为什么不用系统 time picker：旧版的到点只能在「今天/明天 + 时/分滚轮」里选，范围明确
// （只有两天，不会滑到下周）。用平台原生控件就会把可选取值交给平台，而我们要在这里
// 表达一条业务约束：**智能/到点都不能排到太远的未来**。
//
// 三种改法，都指向同一个值：
// 1. **上下拖动**某一列：按行高换算成步数（`PanResponder` 的 `dy`）；
// 2. **点 − / +**：给鼠标与读屏用（拖动对它们不友好），也是自动化测试的唯一可靠路径；
// 3. **点数字**：那一列变成输入框，输入合法数字后点「确定」跳到该值。
//
// 时钟语义交给调用方：这里只产出 `{ day: 0 | 1, hour, minute }`，不碰时区、不碰「现在」。

import { PanResponder, Text, View } from "nsh";

import { palette } from "../theme";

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
  /** 正在编辑哪一列（`null` = 都没在编辑）。 */
  readonly editing: "hour" | "minute" | null;
  /** 输入框里的草稿文本。 */
  readonly draft: string;
  readonly onChange: (next: UntilValue) => void;
  readonly onEdit: (column: "hour" | "minute" | null) => void;
  /** 点一个数字键（0..9）。 */
  readonly onDigit: (digit: string) => void;
  /** 退格（删掉最后一位）。 */
  readonly onBackspace: () => void;
  readonly onCommit: () => void;
}

/** 拖动多少像素算一档。与视觉上的行高一致，手感才对。 */
const ROW_PX = 44;

/** 一列的可选范围：时 0..23、分按步进取整。 */
function clampHour(value: number): number {
  return ((value % 24) + 24) % 24;
}

function clampMinute(value: number, step: number): number {
  const steps = Math.round(60 / step);
  return (((Math.round(value / step) % steps) + steps) % steps) * step;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

interface ColumnProps {
  readonly label: string;
  readonly shown: number;
  readonly editing: boolean;
  readonly draft: string;
  readonly step: number;
  readonly onStep: (delta: number) => void;
  readonly onEdit: () => void;
  readonly onDigit: (digit: string) => void;
  readonly onBackspace: () => void;
  readonly onCommit: () => void;
}

/** 数字键盘的键位。 */
const DIGITS: readonly string[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];

/** 一列：拖动 / ± / 点数字输入。 */
function Column(props: ColumnProps) {
  const c = () => palette();

  // 松手时一次性结算：拖动过程中不逐帧回调，避免一列数字在指下乱跳。
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // 只在明显是纵向拖动时接管，否则横向滚动与点按都会被它吃掉。
    onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dy) > 6,
    onPanResponderRelease: (_event, gesture) => {
      const steps = Math.round(-gesture.dy / ROW_PX);
      if (steps !== 0) {
        props.onStep(steps);
      }
    },
  });

  const buttonStyle = () => ({
    color: c().label1,
    fontSize: 16,
    width: 28,
    height: 28,
    textAlign: "center" as const,
    borderRadius: 14,
    backgroundColor: c().fill5,
  });

  return (
    <View class="flex-col items-center" style={{ flexGrow: 1, flexBasis: 0, gap: 6 }}>
      <Text style={{ color: c().label2, fontSize: 11 }}>{props.label}</Text>

      <If when={props.editing}>
        <View class="flex-col items-center" style={{ gap: 6 }}>
          {/* 输入格：点数字键往里填，最多两位。 */}
          <Text
            accessibilityLabel={`输入${props.label}`}
            style={{
              width: 64,
              height: 34,
              lineHeight: 34,
              borderRadius: 8,
              textAlign: "center",
              fontSize: 18,
              color: props.draft.length === 0 ? c().label2 : c().label1,
              backgroundColor: c().fill5,
              fontVariant: ["tabular-nums"],
            }}
          >
            {props.draft.length === 0 ? "--" : props.draft}
          </Text>

          {/* 屏幕数字键盘：不弹系统键盘——底部抽屉里系统键盘会把整张表单顶出去，
              而这一列最多两位数，屏幕键盘更快也更可控。 */}
          <View class="flex-row" style={{ gap: 4 }}>
            <Each of={DIGITS}>
              {(digit) => (
                <Text
                  role="button"
                  accessibilityLabel={`数字${digit()}`}
                  onPress={() => props.onDigit(digit())}
                  style={{
                    width: 22,
                    height: 26,
                    lineHeight: 26,
                    borderRadius: 6,
                    textAlign: "center",
                    fontSize: 14,
                    color: c().label1,
                    backgroundColor: c().fill5,
                  }}
                >
                  {`${digit()}`}
                </Text>
              )}
            </Each>
          </View>

          <View class="flex-row" style={{ gap: 6 }}>
            <Text
              role="button"
              accessibilityLabel={`删一位${props.label}`}
              onPress={props.onBackspace}
              style={{
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 999,
                fontSize: 11,
                color: c().label1,
                backgroundColor: c().fill5,
              }}
            >
              退格
            </Text>
            <Text
              role="button"
              accessibilityLabel={`确定${props.label}`}
              onPress={props.onCommit}
              style={{
                paddingLeft: 12,
                paddingRight: 12,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 999,
                fontSize: 11,
                color: c().accentContrast,
                backgroundColor: c().accent,
              }}
            >
              确定
            </Text>
          </View>
        </View>
      </If>

      <If when={!props.editing}>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          <Text
            role="button"
            accessibilityLabel={`${props.label}减`}
            onPress={() => props.onStep(-1)}
            style={buttonStyle()}
          >
            −
          </Text>
          {/* 可点击的数字 + 纵向拖动区域：两种改法落在同一个元素上。 */}
          <View {...responder.panHandlers}>
            <Text
              role="button"
              accessibilityLabel={`编辑${props.label}`}
              onPress={props.onEdit}
              style={{
                color: c().label1,
                fontSize: 26,
                fontWeight: "500",
                fontVariant: ["tabular-nums"],
                minWidth: 40,
                textAlign: "center",
              }}
            >
              {pad2(props.shown)}
            </Text>
          </View>
          <Text
            role="button"
            accessibilityLabel={`${props.label}加`}
            onPress={() => props.onStep(1)}
            style={buttonStyle()}
          >
            +
          </Text>
        </View>
        <Text style={{ color: c().label2, fontSize: 10 }}>{`步进 ${props.step}`}</Text>
      </If>
    </View>
  );
}

export function TimeWheel(props: TimeWheelProps) {
  const c = () => palette();
  const value = () => props.value;

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      {/* 日：只有两天，用两个胶囊比滚轮更快，也让「不允许选更远」这件事一目了然。 */}
      <View class="flex-row" style={{ gap: 6 }}>
        <Each of={[0, 1] as const}>
          {(day) => (
            <Text
              role="button"
              accessibilityLabel={`日期：${day() === 0 ? "今天" : "明天"}`}
              onPress={() => props.onChange({ ...value(), day: day() })}
              style={{
                flexGrow: 1,
                flexBasis: 0,
                paddingTop: 7,
                paddingBottom: 7,
                borderRadius: 999,
                textAlign: "center",
                fontSize: 12,
                color: value().day === day() ? c().accentContrast : c().label1,
                backgroundColor: value().day === day() ? c().accent : c().fill5,
              }}
            >
              {day() === 0 ? "今天" : "明天"}
            </Text>
          )}
        </Each>
      </View>

      <View class="flex-row items-start" style={{ gap: 8 }}>
        <Column
          label="小时"
          shown={value().hour}
          editing={props.editing === "hour"}
          draft={props.draft}
          step={1}
          onStep={(delta) => props.onChange({ ...value(), hour: clampHour(value().hour + delta) })}
          onEdit={() => props.onEdit("hour")}
          onDigit={props.onDigit}
          onBackspace={props.onBackspace}
          onCommit={props.onCommit}
        />
        <Text style={{ color: c().label2, fontSize: 22, marginTop: 26 }}>:</Text>
        <Column
          label="分钟"
          shown={value().minute}
          editing={props.editing === "minute"}
          draft={props.draft}
          step={props.minuteStep}
          onStep={(delta) =>
            props.onChange({
              ...value(),
              minute: clampMinute(value().minute + delta * props.minuteStep, props.minuteStep),
            })
          }
          onEdit={() => props.onEdit("minute")}
          onDigit={props.onDigit}
          onBackspace={props.onBackspace}
          onCommit={props.onCommit}
        />
      </View>
    </View>
  );
}

/** 把输入框里的文本解析成合法的时 / 分；不合法返回 `null`。 */
export function parseWheelInput(column: "hour" | "minute", text: string, step: number): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || !/^\d{1,2}$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (column === "hour") {
    return value >= 0 && value <= 23 ? value : null;
  }
  // 分钟必须落在步进格子上（12 不是 5 的倍数，输入它会得到一个「差 2 分钟」的计划）。
  return value >= 0 && value < 60 && value % step === 0 ? value : null;
}
