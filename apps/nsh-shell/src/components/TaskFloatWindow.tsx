// 沉浸任务返回悬浮窗：统一承载收起后的力量训练、户外跑步与跨页番茄钟。
//
// 纪律：只消费投影与上抛交互，不持有任何业务或计时状态；唯一局部状态是
// 多任务并行（如训练中同时开着番茄钟）时的当前展开项 `selectedId`。
// 视图模型以访问器 `view()` 传入，配合布尔 `computed`，每秒 tick 只更新属性，
// 不重建组件子树，也不会重置当前选中项。

import { Easing, Text, View, colorScheme, computed, createAnimatedValue, reduceMotion, signal } from "nsh";
import type { JSX } from "nsh";

import { GlassSurface } from "./GlassSurface";
import { Icon } from "./Icon";
import {
  resolveSelectedTask,
  type FloatingTaskId,
  type FloatingTaskSpec,
  type FloatingTaskTone,
} from "../lib/taskFloat";
import { focusRing, METRICS, palette, withAlpha } from "../theme";

export interface FloatingTaskItem extends FloatingTaskSpec {
  readonly onOpen: () => void;
  readonly onPrimary?: () => void;
  readonly onSecondary?: () => void;
}

export interface TaskFloatView {
  readonly narrow: boolean;
  readonly tasks: readonly FloatingTaskItem[];
}

export interface TaskFloatWindowProps {
  /** 由上层 `computed` 提供；只在属性表达式里读取，不要在组件体展开快照。 */
  readonly view: () => TaskFloatView;
}

const ENTER_MS = 200;
const ENTER_OFFSET_Y = 8;
const BADGE_SIZE = 34;
const ACTION_H = 30;
const DESKTOP_MIN_W = 320;
const DESKTOP_MAX_W = 460;

interface ToneColors {
  readonly fg: string;
  readonly soft: string;
  readonly ring: string;
}

function toneColorsOf(tone: FloatingTaskTone): ToneColors {
  const c = palette();
  const dark = colorScheme() === "dark";
  switch (tone) {
    case "fitness":
      return {
        fg: c.srcFitness,
        soft: c.successSoft,
        ring: withAlpha(c.srcFitness, dark ? 0.38 : 0.28),
      };
    case "rest":
      return {
        fg: c.accent,
        soft: c.accentSoft,
        ring: withAlpha(c.accent, dark ? 0.38 : 0.28),
      };
    case "paused":
      return {
        fg: c.warning,
        soft: c.warningSoft,
        ring: withAlpha(c.warning, dark ? 0.42 : 0.3),
      };
    case "focus":
      return {
        fg: c.srcFocus,
        soft: withAlpha(c.srcFocus, dark ? 0.22 : 0.14),
        ring: withAlpha(c.srcFocus, dark ? 0.4 : 0.28),
      };
  }
}

export function TaskFloatWindow(props: TaskFloatWindowProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.view().narrow;
  const selectedId = signal<FloatingTaskId | null>(null);

  const resolved = computed(() => resolveSelectedTask(props.view().tasks, selectedId()));
  const hasTasks = computed(() => resolved() !== null);
  const active = () => resolved()?.active;
  const secondaryTask = () => resolved()?.others[0];

  const hasProgress = computed(() => active()?.progress !== null && active()?.progress !== undefined);
  const hasPrimary = computed(() => active()?.primary !== null && active()?.primary !== undefined);
  const hasSecondary = computed(
    () => active()?.secondary !== null && active()?.secondary !== undefined,
  );
  const hasSwitcher = computed(() => secondaryTask() !== undefined);

  // HIG《Adopting Liquid Glass》：尊重系统的减弱动态效果。开启时不做上滑淡入，
  // 直接以终值出现（`reduceMotion()` 是 NSH 的响应式 accessor）。
  const reduced = reduceMotion();
  const enter = createAnimatedValue(reduced ? 1 : 0);
  if (!reduced) {
    void enter.timing(1, { duration: ENTER_MS, easing: Easing.out(Easing.cubic) });
  }

  const activeTone = () => toneColorsOf(active()?.tone ?? "fitness");
  const secondaryTone = () => toneColorsOf(secondaryTask()?.tone ?? "focus");

  return (
    <If when={hasTasks()}>
      <View
        testID="task-float"
        accessibilityLabel="进行中任务悬浮窗"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: METRICS.tabGap,
          width: narrow() ? "100%" : undefined,
          minWidth: narrow() ? 0 : DESKTOP_MIN_W,
          maxWidth: narrow() ? undefined : DESKTOP_MAX_W,
          opacity: enter,
          transform: [
            {
              translateY: enter.interpolate({
                inputRange: [0, 1],
                outputRange: [ENTER_OFFSET_Y, 0],
              }),
            },
          ],
          pointerEvents: "box-none",
        }}
      >
        <GlassSurface
          sharedBackdrop
          testID="task-float-card"
          kind="bar"
          tint={activeTone().fg}
          style={{
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0,
            height: METRICS.taskFloatH,
            borderRadius: METRICS.taskFloatRadius,
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 10,
            paddingRight: 8,
            gap: 8,
            overflow: "hidden",
            pointerEvents: "auto",
          }}
        >
          <If when={hasProgress()}>
            <View
              style={{
                position: "absolute",
                left: METRICS.taskFloatRadius,
                right: METRICS.taskFloatRadius,
                bottom: 2,
                height: 2,
                borderRadius: 1,
                backgroundColor: c().fill4,
                overflow: "hidden",
                pointerEvents: "none",
              }}
            >
              <View
                style={{
                  width: `${Math.round(Math.max(0, Math.min(1, active()?.progress ?? 0)) * 100)}%`,
                  height: 2,
                  borderRadius: 1,
                  backgroundColor: activeTone().fg,
                }}
              />
            </View>
          </If>

          {/* 信息区与右侧快捷按钮为兄弟节点，避免按压事件冒泡误打开全屏。 */}
          <View focusVisibleStyle={focusRing()}
            testID="task-float-open"
            role="button"
            accessibilityLabel={active()?.openLabel ?? "返回任务"}
            onPress={() => active()?.onOpen()}
            activeStyle={{ opacity: 0.72 }}
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              height: METRICS.taskFloatH,
              gap: 10,
            }}
          >
            <View
              style={{
                width: BADGE_SIZE,
                height: BADGE_SIZE,
                borderRadius: BADGE_SIZE / 2,
                backgroundColor: activeTone().soft,
                boxShadow: `0 0 0 0.5px ${activeTone().ring}`,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Icon
                name={active()?.icon ?? "dumbbell"}
                size={16}
                color={activeTone().fg}
                strokeWidth={1.9}
              />
              <View
                style={{
                  position: "absolute",
                  right: -1,
                  bottom: -1,
                  width: 9,
                  height: 9,
                  borderRadius: 4.5,
                  backgroundColor: activeTone().fg,
                  borderWidth: 1.5,
                  borderColor: c().glassSolid,
                }}
              />
            </View>

            <View
              style={{
                flexDirection: "column",
                justifyContent: "center",
                flexGrow: 1,
                flexShrink: 1,
                minWidth: 0,
                gap: 1,
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "baseline",
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <Text
                  class="truncate"
                  style={{
                    color: c().label1,
                    fontSize: 13,
                    fontWeight: "600",
                    flexShrink: 1,
                    minWidth: 0,
                  }}
                >
                  {active()?.title ?? ""}
                </Text>
                <Text
                  testID="task-float-reading"
                  style={{
                    color: active()?.tone === "paused" ? c().label2 : c().label1,
                    fontSize: 13,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    flexShrink: 0,
                  }}
                >
                  {active()?.reading ?? ""}
                </Text>
              </View>
              <Text
                class="truncate"
                style={{
                  color: c().label2,
                  fontSize: 11,
                  minWidth: 0,
                }}
              >
                {active()?.subtitle ?? ""}
              </Text>
            </View>
          </View>

          <If when={hasPrimary()}>
            <View focusVisibleStyle={focusRing()}
              testID="task-float-primary"
              role="button"
              accessibilityLabel={active()?.primary?.accessibilityLabel ?? ""}
              onPress={() => active()?.onPrimary?.()}
              hoverStyle={{ opacity: 0.88 }}
              activeStyle={{ opacity: 0.72 }}
              style={{
                height: ACTION_H,
                paddingLeft: 11,
                paddingRight: 11,
                borderRadius: ACTION_H / 2,
                backgroundColor: activeTone().soft,
                boxShadow: `0 0 0 0.5px ${activeTone().ring}`,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  color: c().label1,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {active()?.primary?.label ?? ""}
              </Text>
            </View>
          </If>

          <If when={hasSecondary()}>
            <View hitSlop={10} focusVisibleStyle={focusRing()}
              testID="task-float-secondary"
              role="button"
              accessibilityLabel={active()?.secondary?.accessibilityLabel ?? ""}
              onPress={() => active()?.onSecondary?.()}
              hoverStyle={{ backgroundColor: c().fill4 }}
              activeStyle={{ opacity: 0.72 }}
              style={{
                height: ACTION_H,
                paddingLeft: 10,
                paddingRight: 10,
                borderRadius: ACTION_H / 2,
                backgroundColor: c().fill3,
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <Text
                style={{
                  color: c().label2,
                  fontSize: 12,
                  fontWeight: "500",
                }}
              >
                {active()?.secondary?.label ?? ""}
              </Text>
            </View>
          </If>

          <View hitSlop={10} focusVisibleStyle={focusRing()}
            testID="task-float-return"
            role="button"
            accessibilityLabel="进入任务页"
            onPress={() => active()?.onOpen()}
            hoverStyle={{ backgroundColor: c().fill3 }}
            activeStyle={{ opacity: 0.65 }}
            style={{
              width: 24,
              height: ACTION_H,
              borderRadius: 12,
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Icon name="chevR" size={15} color={c().label3} strokeWidth={2} />
          </View>
        </GlassSurface>

        <If when={hasSwitcher()}>
          <GlassSurface sharedBackdrop focusVisibleStyle={focusRing()}
            testID={`task-float-switch-${secondaryTask()?.id ?? "other"}`}
            kind="key"
            tint={secondaryTone().fg}
            role="button"
            accessibilityLabel={`切换至 ${secondaryTask()?.title ?? ""} ${secondaryTask()?.reading ?? ""}`}
            onPress={() => {
              const other = secondaryTask();
              if (other !== undefined) selectedId.set(other.id);
            }}
            activeStyle={{ opacity: 0.78 }}
            style={{
              height: METRICS.taskFloatH,
              width: narrow() ? METRICS.taskFloatH : undefined,
              paddingLeft: narrow() ? 0 : 12,
              paddingRight: narrow() ? 0 : 14,
              borderRadius: METRICS.taskFloatRadius,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              flexShrink: 0,
              pointerEvents: "auto",
            }}
          >
            <Icon
              name={secondaryTask()?.icon ?? "timer"}
              size={17}
              color={secondaryTone().fg}
              strokeWidth={1.9}
            />
            <If when={!narrow()}>
              <Text
                style={{
                  color: c().label1,
                  fontSize: 12,
                  fontWeight: "600",
                  fontVariant: ["tabular-nums"],
                }}
              >
                {secondaryTask()?.reading ?? ""}
              </Text>
            </If>
            <View
              style={{
                position: "absolute",
                right: narrow() ? 10 : 6,
                top: narrow() ? 10 : 8,
                width: 7,
                height: 7,
                borderRadius: 3.5,
                backgroundColor: secondaryTone().fg,
              }}
            />
          </GlassSurface>
        </If>
      </View>
    </If>
  );
}
