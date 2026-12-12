// 状态板：沉浸页的「此刻该干什么」。
//
// 只做展示与交互上抛：重量、次数、阶段流转都在 `src/lib/sessionMachine.ts`，
// 口径读法在 `src/lib/loadBasis.ts`，建议 / 上次 / 1RM 来自宿主。页面不自己算。

import { Text, View } from "nsh";
import { Icon } from "../../components/Icon";
import { palette } from "../../theme";
import { card, capsule } from "./surface";
import { ExerciseDetailCard } from "./ExerciseDetailView";
import { HeartRateCard } from "./HeartRateView";
import type { ExerciseDetailViewProps } from "./ExerciseDetailView";
import type { HeartRateViewProps } from "./HeartRateView";

/** 组进度的一格。 */
export interface SetPillView {
  readonly label: string;
  readonly state: "done" | "current" | "pending" | "skipped";
  readonly warmup: boolean;
}

export interface WeightReferenceView {
  readonly label: string;
  readonly value: string;
}

export interface BasisOptionView {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
}

export interface WeightFieldView {
  /** 主数字（操作数优先：每侧 / 每只 / 含杠） */
  readonly main: string;
  readonly unit: string;
  /** 读法徽标 */
  readonly chip: string;
  /** 灰字副标：合计 / 含杠 / 片组合 */
  readonly sub: string;
  /** 加减一档的步进（kg） */
  readonly step: number;
  /** 语义偏好：单边重量 ⇄ 总重；只有一个选项时不画切换 */
  readonly basisOptions: readonly BasisOptionView[];
  /** 建议重量 / 上次重量 / 计划重量 / 个人 1RM */
  readonly references: readonly WeightReferenceView[];
  /** 口径是推断值、还没被用户确认 */
  readonly pendingConfirm: boolean;
}

export interface RepsFieldView {
  readonly label: string;
  readonly main: string;
  readonly unit: string;
  readonly hint: string;
}

export interface StatusPaneProps {
  readonly narrow: boolean;
  readonly exerciseName: string;
  /** `当前动作 · 第 2 / 4 组` */
  readonly eyebrow: string;
  readonly pills: readonly SetPillView[];
  /** null = 这类动作不记重量（有氧 / 拉伸），不画重量输入 */
  readonly weight: WeightFieldView | null;
  readonly reps: RepsFieldView;
  readonly onAdjustWeight?: (delta: number) => void;
  readonly onAdjustReps?: (delta: number) => void;
  readonly onSelectBasis?: (id: string) => void;
  readonly heartRate: HeartRateViewProps;
  readonly detail: ExerciseDetailViewProps;
}

function Stepper(props: {
  readonly label: string;
  readonly main: string;
  readonly unit: string;
  readonly stepLabel: string;
  readonly narrow: boolean;
  readonly onStep?: (direction: -1 | 1) => void;
}) {
  const c = () => palette();
  return (
    <View class="flex-row items-center" style={{ gap: 12 }}>
      <View
        role="button"
        accessibilityLabel={`${props.label}减 ${props.stepLabel}`}
        onPress={() => props.onStep?.(-1)}
        style={capsule(props.narrow)}
      >
        <Text style={{ color: c().label1, fontSize: 16 }}>−</Text>
      </View>
      <View class="flex-row items-baseline justify-center" style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: 40,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {props.main}
        </Text>
        <Text style={{ color: c().label2, fontSize: 13 }}>{props.unit}</Text>
      </View>
      <View
        role="button"
        accessibilityLabel={`${props.label}加 ${props.stepLabel}`}
        onPress={() => props.onStep?.(1)}
        style={capsule(props.narrow)}
      >
        <Text style={{ color: c().label1, fontSize: 16 }}>＋</Text>
      </View>
    </View>
  );
}

export function StatusPane(props: StatusPaneProps) {
  const c = () => palette();
  // 组件体只跑一次：props 是 getter，读出来的值必须留在 getter 里，
  // 否则重量、组进度会冻在首次渲染的那一份上。
  const narrow = () => props.narrow;
  const weight = () => props.weight;

  // 同样：两张卡片的 props 要在 getter 里展开，改动作时才会跟着换。
  const heartCard = () => <HeartRateCard {...props.heartRate} />;
  const detailCard = () => <ExerciseDetailCard {...props.detail} />;

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 动作名 + 组进度：这一屏最先要读到的两件事。 */}
      <View class="flex-col" style={{ gap: 4 }}>
        <Text style={{ color: c().label3, fontSize: 11 }}>{props.eyebrow}</Text>
        <Text
          style={{
            color: c().label1,
            fontSize: 30,
            fontWeight: "700",
            letterSpacing: -0.5,
          }}
        >
          {props.exerciseName}
        </Text>
        <View class="flex-row items-center" style={{ gap: 6, paddingTop: 4 }}>
          <Each of={props.pills}>
            {(pill) => (
              <View
                class="items-center justify-center"
                accessibilityLabel={`第 ${pill().label} 组${pill().warmup ? "（热身）" : ""}`}
                style={{
                  height: 22,
                  minWidth: 22,
                  paddingLeft: 6,
                  paddingRight: 6,
                  borderRadius: 11,
                  backgroundColor:
                    pill().state === "current"
                      ? c().label1
                      : pill().state === "done"
                        ? c().fill5
                        : c().fill3,
                }}
              >
                <Text
                  style={{
                    color: pill().state === "current" ? c().winBg : c().label2,
                    fontSize: 11,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {pill().warmup ? `热${pill().label}` : pill().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </View>

      {/* 重量卡：这一屏的主角。数字最大，参考值缩在下面一行。 */}
      <If
        when={weight() !== null}
        else={
          <View style={card(narrow())}>
            <Text style={{ color: c().label3, fontSize: 12 }}>这类动作不记重量。</Text>
          </View>
        }
      >
        <View class="flex-col" style={[card(narrow()), { gap: 10 }]}>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>重量</Text>
            <View
              style={{
                height: 20,
                paddingLeft: 8,
                paddingRight: 8,
                borderRadius: 10,
                justifyContent: "center",
                backgroundColor: c().fill3,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 11, fontWeight: "600" }}>
                {weight()?.chip ?? ""}
              </Text>
            </View>
            <View style={{ flex: 1 }} />
            {/* 语义偏好：单边重量 ⇄ 总重。换了口径数字会跟着换算，物理负荷不变。 */}
            <If when={(weight()?.basisOptions.length ?? 0) > 1}>
              <View class="flex-row" style={{ gap: 4 }}>
                <Each of={weight()?.basisOptions ?? []}>
                  {(option) => (
                    <View
                      role="button"
                      accessibilityLabel={`按${option().label}记录重量`}
                      onPress={() => props.onSelectBasis?.(option().id)}
                      class="items-center justify-center"
                      style={{
                        height: 24,
                        paddingLeft: 10,
                        paddingRight: 10,
                        borderRadius: 12,
                        backgroundColor: option().active ? c().label1 : c().fill3,
                      }}
                    >
                      <Text
                        style={{
                          color: option().active ? c().winBg : c().label2,
                          fontSize: 11,
                          fontWeight: "600",
                        }}
                      >
                        {option().label}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>

          <Stepper
            label="重量"
            main={weight()?.main ?? "—"}
            unit={weight()?.unit ?? ""}
            stepLabel={String(weight()?.step ?? 2.5)}
            narrow={narrow()}
            onStep={(direction) => props.onAdjustWeight?.(direction * (weight()?.step ?? 2.5))}
          />
          <Text style={{ color: c().label3, fontSize: 11 }}>{weight()?.sub ?? ""}</Text>
          <If when={weight()?.pendingConfirm === true}>
            <Text style={{ color: c().warning, fontSize: 11 }}>
              器械形态是推断的：这台机器是插片还是挂片？在上方切换口径。
            </Text>
          </If>

          {/* 参考值：建议 / 上次 / 计划 / 1RM。分隔线以下，视觉上不与「现在记多少」抢。 */}
          <View style={{ height: 1, backgroundColor: c().separator }} />
          <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Each of={weight()?.references ?? []}>
              {(reference) => (
                <View class="flex-col" style={{ gap: 1, minWidth: 72, flex: 1 }}>
                  <Text style={{ color: c().label3, fontSize: 10 }}>{reference().label}</Text>
                  <Text
                    style={{
                      color: c().label2,
                      fontSize: 13,
                      fontWeight: "600",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {reference().value}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>

      {/* 次数（或时间）卡：第二主角，单独成块。 */}
      <View class="flex-col" style={[card(narrow()), { gap: 10 }]}>
        <Text style={{ color: c().label3, fontSize: 11 }}>{props.reps.label}</Text>
        <Stepper
          label={props.reps.label}
          main={props.reps.main}
          unit={props.reps.unit}
          stepLabel="1"
          narrow={narrow()}
          onStep={(direction) => props.onAdjustReps?.(direction)}
        />
        <Text style={{ color: c().label3, fontSize: 11 }}>{props.reps.hint}</Text>
      </View>

      {/* 心率与动作详情同一行：两件「做组时想瞄一眼」的事，各占半行。 */}
      <View class="flex-row" style={{ gap: 10, alignItems: "stretch" }}>
        {heartCard()}
        {detailCard()}
      </View>
    </View>
  );
}
