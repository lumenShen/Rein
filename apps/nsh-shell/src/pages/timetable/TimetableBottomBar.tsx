// 课表页的底部悬浮行（窄屏）：周次步进 + 视图切换。
//
// 为什么放在底部：翻周与切视图是课表页最高频的两个动作，放页面顶部时拇指够不到。
// 为什么是这个形状：与日程「浏览」页的底部条同一套材质与几何——一颗玻璃胶囊装
// `‹ 第 15/19 周 ›`（点中间那颗数字回本周，等于日程条的「今天」），右边一颗玻璃
// 分段装三个视图。两颗粒子都用同一套 `glass("bar")`，两条底栏挨着放不会像两套控件。
//
// 视图只在「周课表」下有周次可翻：考试与全部课程是清单，翻周键整颗收起，
// 而不是留一颗点了没反应的按钮。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { GlassSurface } from "../../components/GlassSurface";
import { focusRing, palette } from "../../theme";
import { TIMETABLE_TAB_ITEMS, type TimetableTab } from "./palette";

export interface TimetableBottomBarProps {
  readonly tab: TimetableTab;
  readonly week: number;
  readonly totalWeeks: number;
  readonly currentWeek: number | null;
  /** 待考考试数：有考试时在「考试」分段上给一个数字，免得切过去才发现是空的。 */
  readonly examCount: number;
  readonly onTabChange: (tab: TimetableTab) => void;
  readonly onPrevWeek: () => void;
  readonly onNextWeek: () => void;
  readonly onCurrentWeek: () => void;
}

/** 只带图标的小圆键（与日程底部条同尺寸）。 */
function RoundKey(props: {
  readonly icon: "chevL" | "chevR";
  readonly label: string;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View hitSlop={4} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{ width: 36, height: 36, flexShrink: 0, borderRadius: 18 }}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      <Icon name={props.icon} size={16} color={c().label1} strokeWidth={1.9} />
    </View>
  );
}

/** 周次胶囊：图标圆键 / 周次（点它回本周）/ 图标圆键。 */
function WeekStepper(props: TimetableBottomBarProps) {
  const c = () => palette();
  const isCurrent = () => props.currentWeek !== null && props.currentWeek === props.week;
  return (
    <GlassSurface
      sharedBackdrop
      kind="bar"
      class="flex-row items-center"
      role="group"
      accessibilityLabel="周次"
      style={{
        height: 44,
        flexShrink: 0,
        padding: 4,
        gap: 2,
        borderRadius: 22,
      }}
    >
      <RoundKey icon="chevL" label="上一周" onPress={props.onPrevWeek} />
      <View hitSlop={4} focusVisibleStyle={focusRing()}
        role="button"
        accessibilityLabel={isCurrent() ? `第 ${props.week} 周（本周）` : `第 ${props.week} 周，点按回到本周`}
        onPress={props.onCurrentWeek}
        class="items-center justify-center"
        style={{ height: 36, paddingLeft: 8, paddingRight: 8, borderRadius: 18 }}
        hoverStyle={{ backgroundColor: c().iosSel }}
      >
        <Text
          style={{
            color: isCurrent() ? c().iosAccent : c().label1,
            fontSize: 12.5,
            fontWeight: 600,
            fontVariant: ["tabular-nums"],
          }}
        >
          {`第 ${props.week}/${props.totalWeeks} 周`}
        </Text>
      </View>
      <RoundKey icon="chevR" label="下一周" onPress={props.onNextWeek} />
    </GlassSurface>
  );
}

/** 视图分段：周课表 / 考试 / 课程。选中态用与 Tab Bar 同一套选中底。 */
function ViewSegments(props: TimetableBottomBarProps) {
  const c = () => palette();
  return (
    <GlassSurface
      sharedBackdrop
      kind="bar"
      class="flex-row items-center"
      role="group"
      accessibilityLabel="课表视图"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        height: 44,
        padding: 4,
        gap: 2,
        borderRadius: 22,
      }}
    >
      <Each of={TIMETABLE_TAB_ITEMS}>
        {(item) => (
          <View hitSlop={4} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={item().label}
            accessibilityState={{ pressed: props.tab === item().id }}
            onPress={() => props.onTabChange(item().id)}
            class="items-center justify-center"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              minWidth: 0,
              height: 36,
              borderRadius: 18,
              backgroundColor: props.tab === item().id ? c().iosSel : "transparent",
            }}
            hoverStyle={{ backgroundColor: props.tab === item().id ? c().iosSel : c().fill4 }}
          >
            <Text
              style={{
                color: props.tab === item().id ? c().label1 : c().label2,
                fontSize: item().shortLabel.length > 2 ? 12 : 13,
                fontWeight: props.tab === item().id ? 600 : 400,
                numberOfLines: 1,
              }}
            >
              {item().id === "exams" && props.examCount > 0
                ? `${item().shortLabel} ${props.examCount}`
                : item().shortLabel}
            </Text>
          </View>
        )}
      </Each>
    </GlassSurface>
  );
}

export function TimetableBottomBar(props: TimetableBottomBarProps) {
  return (
    <View class="flex-row items-center" style={{ gap: 8, pointerEvents: "auto" }}>
      {props.tab === "week" ? <WeekStepper {...props} /> : null}
      <ViewSegments {...props} />
    </View>
  );
}
