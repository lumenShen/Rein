// 主页（主动首页框架 + 占位兜底）：
// - 集成 ElasticScrollView 下拉弹性滚、HintTitle（冷启动高光 + 下拉就绪交叉切换）、
//   IdleHintPhrase（2400ms 轮播引导短语）与 ScheduleWidgets（截止/逾期/提醒卡片）；
// - 顶部继续下拉达到阈值松手 → 进入「负一层」全部历史（上下楼系统）；
// - 从历史返回首页时按 `layerDirection` 播放同轴视差入场动画。

import { Text, View, signal } from "nsh";
import { ElasticScrollView } from "../components/ElasticScrollView";
import { LayerTransitionView } from "../components/LayerTransitionView";
import { Icon } from "../components/Icon";
import { HintTitle } from "../components/home/HintTitle";
import { IdleHintPhrase } from "../components/home/IdleHintPhrase";
import {
  ScheduleDeadlineWidget,
  ScheduleOverdueWidget,
  ScheduleReminderWidget,
} from "../components/home/ScheduleWidgets";
import type {
  ScheduleDeadlineProps,
  ScheduleOverdueProps,
  ScheduleReminderProps,
} from "../components/home/ScheduleWidgets";
import { METRICS, palette } from "../theme";

export interface HomePlaceholderProps {
  readonly narrow?: boolean;
  readonly deadlines?: readonly ScheduleDeadlineProps[];
  readonly overdues?: readonly ScheduleOverdueProps[];
  readonly reminders?: readonly ScheduleReminderProps[];
  readonly onPullOpenHistory?: () => void;
  /** 切层方向：从历史回到首页时为 `to_home`，用于同轴视差入场动画。 */
  readonly layerDirection?: "to_history" | "to_home" | null;
}

export function HomePlaceholder(props: HomePlaceholderProps) {
  const c = () => palette();
  const pullArmed = signal(false);

  const hasWidgets = () =>
    (props.deadlines?.length ?? 0) > 0 ||
    (props.overdues?.length ?? 0) > 0 ||
    (props.reminders?.length ?? 0) > 0;

  return (
    <LayerTransitionView
      direction={props.layerDirection ?? "to_home"}
      style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
    >
      <ElasticScrollView
        onPullStageChange={(stage) => pullArmed.set(stage === "armed")}
        onPullTopCommit={
          props.onPullOpenHistory !== undefined
            ? () => {
                pullArmed.set(false);
                props.onPullOpenHistory?.();
              }
            : undefined
        }
        style={{ flex: 1 }}
        contentStyle={{ paddingTop: 8, paddingBottom: 24, gap: 14 }}
      >
        <View
          class="flex-col"
          style={{
            alignItems: "center",
            gap: 10,
            paddingTop: props.narrow === true ? 28 : 36,
            paddingBottom: props.narrow === true ? 28 : 36,
            paddingLeft: METRICS.cardPadNarrow,
            paddingRight: METRICS.cardPadNarrow,
            borderRadius: METRICS.tabMainRadius,
            backgroundColor: c().fill2,
            boxShadow: `0 0 0 0.5px ${c().separator}`,
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              backgroundColor: c().fill3,
            }}
          >
            <Icon name="home" size={22} color={c().label2} />
          </View>
          <HintTitle
            title="下拉查看历史会话"
            armedTitle="松手查看历史会话"
            armed={pullArmed()}
            narrow={props.narrow}
          />
          <IdleHintPhrase />
          <If when={!hasWidgets()}>
            <Text style={{ color: c().label2, fontSize: 13, textAlign: "center" }}>
              占位页：导航位置先留在这里，内容还没做。
            </Text>
          </If>
        </View>

        <If when={(props.overdues?.length ?? 0) > 0}>
          <View class="flex-col" style={{ gap: 10 }}>
            {(props.overdues ?? []).map((item) => (
              <ScheduleOverdueWidget {...item} />
            ))}
          </View>
        </If>

        <If when={(props.reminders?.length ?? 0) > 0}>
          <View class="flex-col" style={{ gap: 10 }}>
            {(props.reminders ?? []).map((item) => (
              <ScheduleReminderWidget {...item} />
            ))}
          </View>
        </If>

        <If when={(props.deadlines?.length ?? 0) > 0}>
          <View class="flex-col" style={{ gap: 10 }}>
            {(props.deadlines ?? []).map((item) => (
              <ScheduleDeadlineWidget {...item} />
            ))}
          </View>
        </If>
      </ElasticScrollView>
    </LayerTransitionView>
  );
}
