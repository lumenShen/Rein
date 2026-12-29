// 主动日程卡片族（移植自 AI-Bulter Proactive Home Schedule Widgets）：
// - `ScheduleDeadlineWidget`：截止日期卡片（rounded 20、子任务进度条、44pt 胶囊 CTA）
// - `ScheduleOverdueWidget`：逾期提醒卡片（danger 视觉强调 + 快速处理胶囊）
// - `ScheduleReminderWidget`：定时提醒卡片（到期时触发高对比反转态）

import { Text, View } from "nsh";
import { Icon } from "../Icon";
import { focusRing, palette } from "../../theme";
import {
  MESSAGE_CARD_METRICS,
  cardIconTileStyle,
  messageCardStyle,
} from "../../lib/messageCardStyle";

export interface ScheduleDeadlineProps {
  readonly title: string;
  readonly dueLabel: string;
  readonly completedSubtasks: number;
  readonly totalSubtasks: number;
  readonly ctaLabel?: string;
  readonly onPressCta?: () => void;
}

export function ScheduleDeadlineWidget(props: ScheduleDeadlineProps) {
  const c = () => palette();
  const ratio = () => {
    if (props.totalSubtasks <= 0) return 0;
    return Math.max(0, Math.min(1, props.completedSubtasks / props.totalSubtasks));
  };

  return (
    <View
      testID="schedule-deadline-widget"
      class="flex-col"
      style={{
        ...messageCardStyle("feature", c()),
        gap: 12,
      }}
    >
      <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
        <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
          <View style={cardIconTileStyle("accent", c())}>
            <Icon name="calendar" size={15} color={c().accent} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              {props.title}
            </Text>
            <Text style={{ color: c().label2, fontSize: 12 }}>{props.dueLabel}</Text>
          </View>
        </View>
        <If when={props.totalSubtasks > 0}>
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: 500, flexShrink: 0 }}>
            {`${props.completedSubtasks}/${props.totalSubtasks}`}
          </Text>
        </If>
      </View>

      {/* 子任务进度条 */}
      <If when={props.totalSubtasks > 0}>
        <View
          style={{
            height: 6,
            borderRadius: 3,
            backgroundColor: c().fill3,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: 6,
              borderRadius: 3,
              width: `${Math.round(ratio() * 100)}%`,
              backgroundColor: c().accent,
            }}
          />
        </View>
      </If>

      {/* 44pt 胶囊 CTA */}
      <If when={props.onPressCta !== undefined}>
        <View
          role="button"
          accessibilityLabel={props.ctaLabel ?? "继续推进"}
          onPress={props.onPressCta}
          class="items-center justify-center"
          style={{
            height: 44,
            borderRadius: 22,
            backgroundColor: c().accent,
          }}
          focusVisibleStyle={focusRing()}
          activeStyle={{ transform: [{ scale: 0.97 }] }}
        >
          <Text style={{ color: c().accentContrast, fontSize: 14, fontWeight: 600 }}>
            {props.ctaLabel ?? "继续推进"}
          </Text>
        </View>
      </If>
    </View>
  );
}

export interface ScheduleOverdueProps {
  readonly title: string;
  readonly overdueLabel: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

export function ScheduleOverdueWidget(props: ScheduleOverdueProps) {
  const c = () => palette();

  return (
    <View
      testID="schedule-overdue-widget"
      class="flex-row items-center justify-between"
      style={{
        borderRadius: MESSAGE_CARD_METRICS.radius,
        padding: 14,
        gap: 12,
        backgroundColor: c().dangerSoft,
        boxShadow: `0 0 0 0.5px ${c().danger}`,
      }}
    >
      <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
        <View
          class="items-center justify-center"
          style={{
            width: MESSAGE_CARD_METRICS.iconTileSize,
            height: MESSAGE_CARD_METRICS.iconTileSize,
            borderRadius: MESSAGE_CARD_METRICS.iconTileRadius,
            backgroundColor: c().danger,
            flexShrink: 0,
          }}
        >
          <Icon name="timer" size={14} color={c().dangerContrast} />
        </View>
        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text class="truncate" style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {props.title}
          </Text>
          <Text style={{ color: c().dangerText, fontSize: 12, fontWeight: 500 }}>
            {props.overdueLabel}
          </Text>
        </View>
      </View>

      <If when={props.onAction !== undefined}>
        <View
          role="button"
          accessibilityLabel={props.actionLabel ?? "立即处理"}
          onPress={props.onAction}
          class="items-center justify-center"
          style={{
            height: 36,
            paddingLeft: 14,
            paddingRight: 14,
            borderRadius: 18,
            backgroundColor: c().danger,
            flexShrink: 0,
          }}
          focusVisibleStyle={focusRing()}
          activeStyle={{ transform: [{ scale: 0.96 }] }}
        >
          <Text style={{ color: c().accentContrast, fontSize: 12.5, fontWeight: 600 }}>
            {props.actionLabel ?? "立即处理"}
          </Text>
        </View>
      </If>
    </View>
  );
}

export interface ScheduleReminderProps {
  readonly title: string;
  readonly timeLabel: string;
  /** 到期时触发高对比反色态。 */
  readonly isDue?: boolean;
  readonly onDismiss?: () => void;
}

export function ScheduleReminderWidget(props: ScheduleReminderProps) {
  const c = () => palette();
  const isDue = () => props.isDue === true;

  return (
    <View
      testID="schedule-reminder-widget"
      class="flex-row items-center justify-between"
      style={{
        borderRadius: MESSAGE_CARD_METRICS.radius,
        padding: 14,
        gap: 12,
        backgroundColor: isDue() ? c().accent : c().fill2,
        boxShadow: isDue() ? undefined : `0 0 0 0.5px ${c().separator}`,
      }}
    >
      <View class="flex-row items-center" style={{ gap: 10, flex: 1, minWidth: 0 }}>
        <View
          class="items-center justify-center"
          style={{
            width: MESSAGE_CARD_METRICS.iconTileSize,
            height: MESSAGE_CARD_METRICS.iconTileSize,
            borderRadius: MESSAGE_CARD_METRICS.iconTileRadius,
            // 到期卡是蓝底：图标块改成白底蓝图标，白图标压白 22% 底对比不够。
            backgroundColor: isDue() ? c().onBrand : c().accentSoft,
            flexShrink: 0,
          }}
        >
          <Icon
            name="spark"
            size={14}
            color={c().accent}
          />
        </View>
        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text
            class="truncate"
            style={{
              color: isDue() ? c().accentContrast : c().label1,
              fontSize: 14,
              fontWeight: 600,
            }}
          >
            {props.title}
          </Text>
          <Text
            style={{
              color: isDue() ? c().onAccentMuted : c().label2,
              fontSize: 12,
            }}
          >
            {props.timeLabel}
          </Text>
        </View>
      </View>

      <If when={props.onDismiss !== undefined}>
        <View
          role="button"
          accessibilityLabel="知道了"
          onPress={props.onDismiss}
          class="items-center justify-center"
          style={{
            height: 32,
            paddingLeft: 12,
            paddingRight: 12,
            borderRadius: 16,
            // 蓝底上白字用细描边胶囊，半透明白底会把白字对比度压到 AA 以下。
            borderWidth: isDue() ? 0.5 : 0,
            borderColor: isDue() ? c().onAccentBadge : undefined,
            backgroundColor: isDue() ? "transparent" : c().fill3,
            flexShrink: 0,
          }}
          focusVisibleStyle={focusRing()}
          activeStyle={{ transform: [{ scale: 0.96 }] }}
        >
          <Text
            style={{
              color: isDue() ? c().accentContrast : c().label1,
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            知道了
          </Text>
        </View>
      </If>
    </View>
  );
}
