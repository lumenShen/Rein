// 状态板：沉浸页的「此刻该干什么」。
//
// 只做展示与交互上抛：重量、次数、阶段流转都在 `src/lib/sessionMachine.ts`，
// 口径读法在 `src/lib/loadBasis.ts`，建议 / 上次 / 1RM 来自宿主。页面不自己算。
//
// ## 读的与按的
//
// 这一屏的内容分成两半：
//
//   - **读**：动作名与组进度、四个参考值（建议 / 上次 / 计划 / 1RM）、心率、动作详情；
//   - **按**：重量与次数两个步进（以及重量卡上的口径切换）。
//
// 竖屏（`StatusPane`）把它们叠成一页：这一屏的主角是「现在记多少」，参考值缩在重量
// 卡的分隔线以下。宽屏（横屏 / 平板 / 桌面）由 `SessionPage` 拆成左右两栏：
// `StatusInfoPane` 进左栏信息区，`StatusControlPane` 进右栏操控区——按的永远在右手
// 边、读的一直在另一边，中间不用来回找。
//
// 拆出来的每一块都是无状态的（没有局部信号），所以可以在 getter 里重建。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { GlassCaptureStrip } from "../../components/GlassCaptureProvider";
import { focusRing, palette } from "../../theme";
import { IosBadge, IosButton } from "../../ui/ios27";
import { card } from "./surface";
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

/** 组间休息时替换掉「重量 / 次数」两张卡的内容。 */
export interface RestCardView {
  /** 剩余休息秒数 */
  readonly left: number;
  /** `01:47` / `47`：剩余时间已经格式化好，卡片不再算一次 */
  readonly clock: string;
  /** 全部组都做完了（倒计时仍在走，但下面没有「下一组」） */
  readonly finished: boolean;
  /** 下一组的动作名（跨动作休息时与当前动作不同） */
  readonly nextExerciseName: string;
  /** `第 3 / 4 组`，完成后为空 */
  readonly nextSetLabel: string;
  /** 建议重量，已经带单位；null = 这类动作不记重量 */
  readonly nextWeight: string | null;
  /** `10 次` / `45 秒`，完成后为空 */
  readonly nextReps: string;
  /** `热身组` / `实做组`，完成后为空 */
  readonly nextKindLabel: string;
  /**
   * 为什么下一组是这个重量（`上一组 8 次很轻松 → 加一档`）。
   *
   * 只在自适应真的改过重量时才有值：没有变化时不该占一行。
   */
  readonly nextNote: string;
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
  /** 组间休息时非空：重量 / 次数两张卡换成倒计时 + 下一组建议 */
  readonly rest: RestCardView | null;
  readonly heartRate: HeartRateViewProps;
  /** 用 getter 传：每秒 tick 时不该让卡片的属性换成新对象，否则卡片里的 GIF 会被重挂载、
   *  播放从头开始（看起来「跳帧」或「忽快忽慢」）。 */
  readonly detail: () => ExerciseDetailViewProps;
}

/**
 * 步进按钮的尺码。
 *
 * `regular` 是竖屏那个 32pt 的小胶囊；`control` 给宽屏操控区：46pt 见方，拇指按得住，
 * 也撑得起「做组时盲按」这件事。
 */
type StepperScale = "regular" | "control";

/** 组进度的圆点：完成的加深、当前的翻成实心、没做的留浅灰。 */
function SetPills(props: { readonly pills: readonly SetPillView[] }) {
  const c = () => palette();
  return (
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
  );
}

export interface StatusHeadProps {
  readonly eyebrow: string;
  readonly exerciseName: string;
  readonly pills: readonly SetPillView[];
  /** 宽屏信息区：标题收一档，把高度让给下面的参考值与两张卡 */
  readonly compact?: boolean;
}

/** 动作名 + 组进度：这一屏最先要读到的两件事。 */
export function StatusHead(props: StatusHeadProps) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 4 }}>
      <Text style={{ color: c().label3, fontSize: 11 }}>{props.eyebrow}</Text>
      {/* 外面套一层撑满宽的 View：`Text` 自己吃 `width: "100%"` 不算数（真机 1220×2712 上
          名字仍在第四个字处换行），由容器把宽度让出来才生效。`letterSpacing: -0.5` 一并去掉，
          它会让 NSH 的中文断行测量偏窄，也是提前换行的一部分原因。 */}
      <View style={{ width: "100%" }}>
        <Text
          style={{
            color: c().label1,
            fontSize: props.compact === true ? 26 : 30,
            fontWeight: "700",
          }}
        >
          {props.exerciseName}
        </Text>
      </View>
      <SetPills pills={props.pills} />
    </View>
  );
}

let nextStepperCaptureId = 0;

function Stepper(props: {
  readonly label: string;
  readonly main: string;
  readonly unit: string;
  readonly stepLabel: string;
  readonly narrow: boolean;
  readonly scale: StepperScale;
  readonly onStep?: (direction: -1 | 1) => void;
}) {
  const c = () => palette();
  const big = () => props.scale === "control";
  const captureGroup = `session-stepper-${++nextStepperCaptureId}`;
  const btnStyle = (): ViewStyle =>
    big()
      ? { width: 46, height: 46, borderRadius: 23, paddingLeft: 0, paddingRight: 0 }
      : { width: 32, height: 32, borderRadius: 16, paddingLeft: 0, paddingRight: 0 };
  return (
    <View class="flex-row items-center" style={{ gap: 10, position: "relative" }}>
      <GlassCaptureStrip
        enabled={props.narrow}
        captureGroup={captureGroup}
        style={{ left: 0, right: 0, top: 0, bottom: 0 }}
      />
      <IosButton
        label="−"
        size={big() ? "large" : "small"}
        variant={props.narrow ? "glass" : "bordered"}
        sharedBackdrop={props.narrow}
        captureGroup={captureGroup}
        accessibilityLabel={`${props.label}减 ${props.stepLabel}`}
        onPress={() => props.onStep?.(-1)}
        style={btnStyle()}
      />
      <View class="flex-row items-baseline justify-center" style={{ flex: 1, gap: 4 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: big() ? 34 : 40,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {props.main}
        </Text>
        <Text style={{ color: c().label2, fontSize: 13 }}>{props.unit}</Text>
      </View>
      <IosButton
        label="＋"
        size={big() ? "large" : "small"}
        variant={props.narrow ? "glass" : "bordered"}
        sharedBackdrop={props.narrow}
        captureGroup={captureGroup}
        accessibilityLabel={`${props.label}加 ${props.stepLabel}`}
        onPress={() => props.onStep?.(1)}
        style={btnStyle()}
      />
    </View>
  );
}

export interface WeightCardProps {
  readonly narrow: boolean;
  readonly weight: WeightFieldView;
  readonly scale: StepperScale;
  /** 四个参考值并在这张卡下面（竖屏）；宽屏把它们交给左栏的「参考重量」 */
  readonly showReferences?: boolean;
  readonly onAdjustWeight?: (delta: number) => void;
  readonly onSelectBasis?: (id: string) => void;
}

/** 重量卡：这一屏的主角。数字最大，参考值缩在下面一行。 */
export function WeightCard(props: WeightCardProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  return (
    <View class="flex-col" style={[card(narrow()), { gap: props.scale === "control" ? 8 : 10 }]}>
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <Text style={{ color: c().label3, fontSize: 11 }}>重量</Text>
        <IosBadge label={props.weight.chip} variant="soft" tone="neutral" size="compact" />
        <View style={{ flex: 1 }} />
        {/* 语义偏好：单边重量 ⇄ 总重。换了口径数字会跟着换算，物理负荷不变。 */}
        <If when={props.weight.basisOptions.length > 1}>
          <View class="flex-row" style={{ gap: 4 }}>
            <Each of={props.weight.basisOptions}>
              {(option) => (
                <View hitSlop={10} focusVisibleStyle={focusRing()}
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
        main={props.weight.main}
        unit={props.weight.unit}
        stepLabel={String(props.weight.step)}
        narrow={narrow()}
        scale={props.scale}
        onStep={(direction) => props.onAdjustWeight?.(direction * props.weight.step)}
      />
      <Text style={{ color: c().label3, fontSize: 11 }}>{props.weight.sub}</Text>
      <If when={props.weight.pendingConfirm}>
        <Text style={{ color: c().warningText, fontSize: 11 }}>
          器械形态是推断的：这台机器是插片还是挂片？在上方切换口径。
        </Text>
      </If>

      {/* 参考值：建议 / 上次 / 计划 / 1RM。分隔线以下，视觉上不与「现在记多少」抢。 */}
      <If when={props.showReferences === true}>
        <View style={{ height: 1, backgroundColor: c().separator }} />
        <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <Each of={props.weight.references}>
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
      </If>
    </View>
  );
}

export interface RepsCardProps {
  readonly narrow: boolean;
  readonly reps: RepsFieldView;
  readonly scale: StepperScale;
  readonly onAdjustReps?: (delta: number) => void;
}

/** 次数（或时间）卡：第二主角，单独成块。 */
export function RepsCard(props: RepsCardProps) {
  const c = () => palette();
  return (
    <View class="flex-col" style={[card(props.narrow), { gap: props.scale === "control" ? 8 : 10 }]}>
      <Text style={{ color: c().label3, fontSize: 11 }}>{props.reps.label}</Text>
      <Stepper
        label={props.reps.label}
        main={props.reps.main}
        unit={props.reps.unit}
        stepLabel="1"
        narrow={props.narrow}
        scale={props.scale}
        onStep={(direction) => props.onAdjustReps?.(direction)}
      />
      <Text style={{ color: c().label3, fontSize: 11 }}>{props.reps.hint}</Text>
    </View>
  );
}

/** 组间休息：大号倒计时。休息结束机器自己进下一组，所以这里不需要按钮。 */
function RestCountdownCard(props: { readonly rest: RestCardView; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View
      testID="rest-card"
      class="flex-col items-center justify-center"
      style={[card(props.narrow), { gap: 4, paddingTop: 10, paddingBottom: 10 }]}
    >
      <Text style={{ color: c().label3, fontSize: 11 }}>组间休息</Text>
      <Text
        style={{
          color: c().label1,
          fontSize: 44,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.rest.clock}
      </Text>
      <Text style={{ color: c().label3, fontSize: 11 }}>
        {props.rest.finished ? "全部组已完成" : "休息结束自动进入下一组"}
      </Text>
    </View>
  );
}

/** 组间休息：下一组做什么、多重、几次。 */
function NextSetCard(props: { readonly rest: RestCardView; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View testID="rest-next-card" class="flex-col" style={[card(props.narrow), { gap: 6, paddingTop: 10, paddingBottom: 10 }]}>
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Text style={{ color: c().label3, fontSize: 11 }}>下一组</Text>
        <View style={{ flex: 1 }} />
        <If when={!props.rest.finished}>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            {props.rest.nextKindLabel} · {props.rest.nextSetLabel}
          </Text>
        </If>
      </View>

      <If
        when={!props.rest.finished}
        else={<Text style={{ color: c().label2, fontSize: 13 }}>这轮休息结束，这一场就练完了</Text>}
      >
        <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
          {props.rest.nextExerciseName}
        </Text>
        <View class="flex-row items-baseline" style={{ gap: 8 }}>
          <Text
            style={{
              color: c().label1,
              fontSize: 26,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {props.rest.nextWeight ?? "—"}
          </Text>
          <Text style={{ color: c().label2, fontSize: 14 }}>×</Text>
          <Text
            style={{
              color: c().label1,
              fontSize: 20,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {props.rest.nextReps}
          </Text>
        </View>
        <If when={props.rest.nextNote.length > 0}>
          <Text style={{ color: c().label3, fontSize: 11 }}>{props.rest.nextNote}</Text>
        </If>
      </If>
    </View>
  );
}

export interface ReferenceCardProps {
  readonly narrow: boolean;
  readonly references: readonly WeightReferenceView[];
}

/** 参考重量：宽屏信息区里单独一张卡（竖屏它们并进重量卡）。 */
export function ReferenceCard(props: ReferenceCardProps) {
  const c = () => palette();
  return (
    <View class="flex-col" style={[card(props.narrow), { gap: 8 }]}>
      <Text style={{ color: c().label3, fontSize: 11 }}>参考重量</Text>
      <View class="flex-row" style={{ gap: 12 }}>
        <Each of={props.references}>
          {(reference) => (
            <View class="flex-col" style={{ gap: 2, minWidth: 64, flex: 1 }}>
              <Text style={{ color: c().label3, fontSize: 10 }}>{reference().label}</Text>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 14,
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
  );
}

/** 不记重量的动作（有氧 / 拉伸）：重量卡换成一句话，不假装有数字。 */
function NoWeightCard(props: { readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View style={card(props.narrow)}>
      <Text style={{ color: c().label3, fontSize: 12 }}>这类动作不记重量。</Text>
    </View>
  );
}

/**
 * 心率与动作详情：两件「做组时想瞄一眼」的事，各占半行。
 *
 * 两张卡的属性逐个传 getter 而不是 `{...props.heartRate}`：展开传会把 `open`
 * 冻在创建那一刻，抽屉就永远打不开了。
 */
function SideCards(props: {
  readonly heartRate: HeartRateViewProps;
  /** 用 getter 传：每秒 tick 时不该让卡片的属性换成新对象，否则卡片里的 GIF 会被重挂载、
   *  播放从头开始（看起来「跳帧」或「忽快忽慢」）。 */
  readonly detail: () => ExerciseDetailViewProps;
}) {
  return (
    <View class="flex-row" style={{ gap: 10, alignItems: "stretch" }}>
      {/*
        逐个传 getter：展开 `{...props.heartRate}` 会把 `open` 冻在创建那一刻，
        抽屉就永远打不开了；只传四个开关则等于把数据全丢掉——心率卡会一直显示
        「未接入」，跟有没有蓝牙桥接层无关。
      */}
      <HeartRateCard
        narrow={props.heartRate.narrow}
        open={props.heartRate.open}
        onOpen={props.heartRate.onOpen}
        onClose={props.heartRate.onClose}
        samples={props.heartRate.samples}
        liveBpm={props.heartRate.liveBpm}
        state={props.heartRate.state}
        deviceName={props.heartRate.deviceName}
        message={props.heartRate.message}
        summary={props.heartRate.summary}
        maxHrBpm={props.heartRate.maxHrBpm}
        onConnect={props.heartRate.onConnect}
        onDisconnect={props.heartRate.onDisconnect}
      />
      <ExerciseDetailCard
        narrow={props.detail().narrow}
        open={props.detail().open}
        onOpen={props.detail().onOpen}
        onClose={props.detail().onClose}
        name={props.detail().name}
        nameEn={props.detail().nameEn}
        meta={props.detail().meta}
        target={props.detail().target}
        secondary={props.detail().secondary}
        instructions={props.detail().instructions}
        hasMedia={props.detail().hasMedia}
        gifUrl={props.detail().gifUrl}
        mediaReady={props.detail().mediaReady}
      />
    </View>
  );
}

/** 竖屏：读的与按的叠成一页（单栏沉浸页的状态板）。 */
export function StatusPane(props: StatusPaneProps) {
  // 组件体只跑一次：props 是 getter，读出来的值必须留在 getter 里，
  // 否则重量、组进度会冻在首次渲染的那一份上。
  const narrow = () => props.narrow;
  const weight = () => props.weight;

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <StatusHead eyebrow={props.eyebrow} exerciseName={props.exerciseName} pills={props.pills} />

      {/* 组间休息：两块读数让位给「倒计时 + 下一组建议」，不再让用户盯着上一组的重量。 */}
      <If when={props.rest !== null}>
        <RestCountdownCard rest={props.rest as RestCardView} narrow={narrow()} />
        <NextSetCard rest={props.rest as RestCardView} narrow={narrow()} />
      </If>

      <If when={props.rest === null}>
        <If when={weight() !== null} else={<NoWeightCard narrow={narrow()} />}>
          <WeightCard
            narrow={narrow()}
            weight={weight() as WeightFieldView}
            scale="regular"
            showReferences
            onAdjustWeight={props.onAdjustWeight}
            onSelectBasis={props.onSelectBasis}
          />
        </If>

        <RepsCard
          narrow={narrow()}
          reps={props.reps}
          scale="regular"
          onAdjustReps={props.onAdjustReps}
        />
      </If>

      <SideCards heartRate={props.heartRate} detail={props.detail} />
    </View>
  );
}

/** 宽屏左栏（信息区）：动作与这一场的读数，一个可以按的都没有。 */
export function StatusInfoPane(props: StatusPaneProps) {
  const narrow = () => props.narrow;
  const weight = () => props.weight;
  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <StatusHead
        eyebrow={props.eyebrow}
        exerciseName={props.exerciseName}
        pills={props.pills}
        compact
      />

      <If when={weight() !== null} else={<NoWeightCard narrow={narrow()} />}>
        <ReferenceCard narrow={narrow()} references={weight()?.references ?? []} />
      </If>

      <SideCards heartRate={props.heartRate} detail={props.detail} />
    </View>
  );
}

/** 宽屏右栏（操控区）：现在记多少。卡片本身不带参考值——那是左栏的事。 */
export function StatusControlPane(props: StatusPaneProps) {
  const narrow = () => props.narrow;
  const weight = () => props.weight;
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <If when={props.rest !== null}>
        <RestCountdownCard rest={props.rest as RestCardView} narrow={narrow()} />
        <NextSetCard rest={props.rest as RestCardView} narrow={narrow()} />
      </If>

      <If when={props.rest === null}>
        <If when={weight() !== null}>
          <WeightCard
            narrow={narrow()}
            weight={weight() as WeightFieldView}
            scale="control"
            onAdjustWeight={props.onAdjustWeight}
            onSelectBasis={props.onSelectBasis}
          />
        </If>
        <RepsCard
          narrow={narrow()}
          reps={props.reps}
          scale="control"
          onAdjustReps={props.onAdjustReps}
        />
      </If>
    </View>
  );
}
