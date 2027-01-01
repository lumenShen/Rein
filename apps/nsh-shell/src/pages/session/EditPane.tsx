// 编辑页：这一场训练的计划与登记。
//
// 版式照用户给的截图：顶部统计 + 可改的标题 → 动作卡片 → 点开一张卡片后展开
// 「备注 / 每组一行 / 难度 / 新增一组」。长按卡片可以把它拎起来上下拖动改顺序。
//
// 页面只做展示与上抛：每组的重量、次数、热身标记、难度与排序都由
// `src/lib/sessionMachine.ts` 持有。

import { Input } from "nsh/base";
import { PanResponder, Text, View, createAnimatedValue, effect, signal, windowSize } from "nsh";
import type { ViewRef } from "nsh";
import { Icon } from "../../components/Icon";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import { resolveMenuAnchor } from "../../lib/menuAnchor";
import { focusRing, inputThemeColors, palette } from "../../theme";
import { AppleButton, appleInputStyle } from "../../ui/controls";
import { IosMenu } from "../../ui/ios27";
import { ExerciseMedia } from "./ExerciseMedia";
import { card } from "./surface";

export type EditSetState = "done" | "current" | "pending" | "skipped";
export type EditDifficulty = "easy" | "normal" | "hard";

export interface EditSetRowView {
  readonly index: number;
  readonly label: string;
  readonly kind: "warmup" | "work";
  /** 输入框里的文字（重量，按口径读） */
  readonly weight: string;
  /** 输入框里的文字（次数；计时组为空） */
  readonly reps: string;
  readonly state: EditSetState;
  /** `42 秒`；没做过为空串 */
  readonly durationLabel: string;
  readonly difficulty: EditDifficulty | null;
}

export interface EditExerciseView {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  /** `胸部 · 杠铃` */
  readonly meta: string;
  readonly setCount: number;
  /** 卡片右侧的两个数：`重量/次数` */
  readonly summary: string;
  readonly note: string;
  /** 动作库缩略图（`asset:` 地址）；null = 这条动作没有媒体 */
  readonly imageUrl: string | null;
  readonly sets: readonly EditSetRowView[];
  readonly canAddSet: boolean;
  /** 难度三选作用于哪一组（当前组；非当前动作取最后一组） */
  readonly difficultySetIndex: number;
  /** 这一张是不是正在做的动作 */
  readonly current: boolean;
}

/** 顶部的一个统计格：`1/8` + `组`。 */
export interface EditStatView {
  readonly label: string;
  readonly value: string;
}

export interface EditPaneProps {
  readonly narrow: boolean;
  readonly title: string;
  /** 这一场练了多少：组 / 动作 / 容量 */
  readonly stats: readonly EditStatView[];
  /** 动作库媒体是否随应用提供 */
  readonly mediaReady: boolean;
  readonly exercises: readonly EditExerciseView[];
  readonly onTitleChange?: (title: string) => void;
  readonly onNoteChange?: (exerciseIndex: number, note: string) => void;
  readonly onWeightChange?: (exerciseIndex: number, setIndex: number, text: string) => void;
  readonly onRepsChange?: (exerciseIndex: number, setIndex: number, text: string) => void;
  readonly onToggleDone?: (exerciseIndex: number, setIndex: number, done: boolean) => void;
  readonly onSetKind?: (exerciseIndex: number, setIndex: number, kind: "warmup" | "work") => void;
  readonly onDifficulty?: (
    exerciseIndex: number,
    setIndex: number,
    difficulty: EditDifficulty,
  ) => void;
  readonly onAddSet?: (exerciseIndex: number) => void;
  /**
   * 移出课程。只有课程编辑页传它：训练中删动作会把记录弄乱，所以训练时不给这个入口。
   */
  readonly onRemoveExercise?: (exerciseIndex: number) => void;
  /**
   * 一开始就展开哪张卡片（下标）。训练中默认都收起——练的时候只关心「正在做的那张」，
   * 课程编辑页则相反：一进来就该看见组数，才好改处方。
   */
  readonly initialExpanded?: number | null;
  readonly onMove?: (from: number, to: number) => void;
  /** 齿轮：打开这个动作的详情抽屉 */
  readonly onOpenDetail?: (exerciseIndex: number) => void;
}

const DIFFICULTY: readonly { readonly id: EditDifficulty; readonly label: string }[] = [
  { id: "easy", label: "简单" },
  { id: "normal", label: "正常" },
  { id: "hard", label: "困难" },
];

/** 卡片之间的间距：拖动换位时用它把位移折算成「移了几张」。 */
const CARD_GAP = 10;

/** 空串与非法输入都算「没填」。 */
function parseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const value = Number.parseFloat(trimmed);
  return Number.isFinite(value) ? value : null;
}

export function EditPane(props: EditPaneProps) {
  const c = () => palette();
  const narrow = () => props.narrow;

  /** 展开的卡片（下标）；一次只展开一张，和截图一致。 */
  const expanded = signal<number | null>(props.initialExpanded ?? null);
  /** 正在被拖动的卡片（下标）。 */
  const dragging = signal<number | null>(null);
  /** 拖动时卡片的高度（含间距）：把位移折算成移了几张。 */
  const rowHeight = signal(72);
  /** 组行右侧三点菜单打开的是哪一组（exerciseIndex + setIndex + 名称）。 */
  const menuTarget = signal<{
    readonly key: string;
    readonly exerciseIndex: number;
    readonly setIndex: number;
    readonly label: string;
  } | null>(null);
  /** 触发键换算出的固定定位菜单锚点。 */
  const menuAnchor = signal<ReturnType<typeof resolveMenuAnchor> | null>(null);
  /** 组行三点键的节点，用来在打开前量它的窗口矩形。 */
  const menuTriggers = new Map<string, ViewRef>();
  /**
   * 输入框的草稿：状态机每秒 tick 都会重画，直接把数字回填进输入框会把
   * 「12.」改写成「12」。所以打字期间以草稿为准，草稿与外部值不一致时才丢掉。
   */
  const drafts = signal<Readonly<Record<string, string>>>({});
  const dragY = createAnimatedValue(0);
  const cardRefs = new Map<number, ViewRef>();

  const menuWidth = () =>
    Math.min(narrow() ? 250 : 244, Math.max(180, windowSize().width - 16));

  const closeMenu = () => {
    menuTarget.set(null);
  };

  /** 打开某一组的三点菜单：先量触发键，再把菜单固定定位到它旁边。 */
  const openSetMenu = (exerciseIndex: number, setIndex: number, label: string) => {
    const key = `${exerciseIndex}:${setIndex}`;
    if (menuTarget()?.key === key) {
      closeMenu();
      return;
    }
    const trigger = menuTriggers.get(key);
    if (trigger === undefined) return;
    void measureMotionRect(trigger).then((rect) => {
      if (rect === null) return;
      const size = windowSize();
      menuAnchor.set(
        resolveMenuAnchor(rect, {
          viewportWidth: size.width,
          viewportHeight: size.height,
          menuWidth: menuWidth(),
          estimatedHeight: 120,
          align: "end",
        }),
      );
      menuTarget.set({ key, exerciseIndex, setIndex, label });
    });
  };

  effect(() => {
    const current = drafts();
    let changed = false;
    const next = { ...current };
    for (const exercise of props.exercises) {
      for (const set of exercise.sets) {
        for (const [field, incoming] of [
          ["weight", set.weight],
          ["reps", set.reps],
        ] as const) {
          const key = `${exercise.index}:${set.index}:${field}`;
          const draft = next[key];
          if (draft === undefined) {
            continue;
          }
          // 外部改了值（例如状态板的加减）：草稿作废，跟着新值走。
          if (parseNumber(draft) !== parseNumber(incoming)) {
            delete next[key];
            changed = true;
          }
        }
      }
    }
    if (changed) {
      drafts.set(next);
    }
  });

  const setDraft = (key: string, text: string) => {
    drafts.update((current) => ({ ...current, [key]: text }));
  };

  const clearDraft = (key: string) => {
    drafts.update((current) => {
      if (current[key] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const endDrag = (dy: number) => {
    const from = dragging();
    if (from === null) {
      return;
    }
    const steps = Math.round(dy / Math.max(1, rowHeight()));
    const to = Math.min(props.exercises.length - 1, Math.max(0, from + steps));
    dragY.set(0);
    dragging.set(null);
    if (to !== from) {
      props.onMove?.(from, to);
    }
  };

  // 只有长按拎起之后才接管触摸：平时纵向滑动仍然是列表在滚。
  // 捕获阶段也要答「是」：卡片嵌在滚动视图里，冒泡阶段轮不到它。
  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onStartShouldSetPanResponderCapture: () => false,
    onMoveShouldSetPanResponder: () => dragging() !== null,
    onMoveShouldSetPanResponderCapture: () => dragging() !== null,
    onPanResponderMove: (_event, gesture) => {
      dragY.set(gesture.dy);
    },
    onPanResponderRelease: (_event, gesture) => endDrag(gesture.dy),
    onPanResponderTerminate: () => endDrag(0),
    onPanResponderTerminationRequest: () => false,
  });

  const lift = (index: number) => {
    const node = cardRefs.get(index);
    expanded.set(null);
    closeMenu();
    // 先接管再量：手指马上就会动，等量完就抢不过外层的滚动视图了。
    dragging.set(index);
    if (node === undefined) {
      return;
    }
    void node.measure().then((measured) => {
      rowHeight.set((measured?.bounds.size.height ?? 62) + CARD_GAP);
    });
  };

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      {/* 统计 + 标题：这一场练了多少、练的是什么。 */}
      <View class="flex-col" style={[card(narrow()), { gap: 10 }]}>
        <View class="flex-row" style={{ gap: 8 }}>
          <Each of={props.stats} key={(stat) => stat.label}>
            {(stat) => (
              <View
                class="flex-col"
                accessibilityLabel={`${stat().label} ${stat().value}`}
                style={{ flex: 1, gap: 1 }}
              >
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 17,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {stat().value}
                </Text>
                <Text style={{ color: c().label3, fontSize: 11 }}>{stat().label}</Text>
              </View>
            )}
          </Each>
        </View>
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <Icon name="plus" size={14} color={c().label3} />
          <Input
            class="flex-1"
            style={{
              height: narrow() ? 40 : 34,
              fontSize: 18,
              fontWeight: "600",
              ...inputThemeColors("solid", narrow()),
              backgroundColor: "transparent",
            }}
            value={props.title}
            placeholder="点击输入训练标题"
            accessibilityLabel="训练标题"
            onChange={({ value }) => props.onTitleChange?.(value)}
          />
        </View>
      </View>

      {/* 每张卡片按动作 id 记忆：视图模型每次更新都是新对象，没有 key 的话
          `<Each>` 会按对象身份判断成「全新的一行」，把卡片连里面的输入框一起重建
          ——点进重量框打字，第一下就被重挂载，焦点跟着没。 */}
      <Each of={props.exercises} key={(exercise) => exercise.id}>
        {(exercise) => (
          <View
            {...pan.panHandlers}
            ref={(node: ViewRef | null) => {
              if (node === null) {
                cardRefs.delete(exercise().index);
              } else {
                cardRefs.set(exercise().index, node);
              }
            }}
            class="flex-col"
            style={[
              card(narrow()),
              {
                gap: 10,
                // 正在做的那一张：左边一条强调色，一眼找到「现在练的是哪个」。
                borderLeftWidth: exercise().current ? 3 : 0,
                borderLeftColor: exercise().current ? c().accent : "transparent",
                // 被拎起来的那张：跟着手指走、略微放大、压在其他卡片之上。
                transform:
                  dragging() === exercise().index
                    ? [{ translateY: dragY }, { scale: 1.02 }]
                    : [],
                zIndex: dragging() === exercise().index ? 4 : 0,
                boxShadow:
                  dragging() === exercise().index ? c().glassKeyShadow : undefined,
                backgroundColor:
                  dragging() === exercise().index ? c().glassBg : undefined,
              },
            ]}
          >
            {/* 卡片头：点一下展开 / 收起。 */}
            <View focusVisibleStyle={focusRing()}
              role="button"
              testID={`edit-card-${exercise().index}`}
              accessibilityLabel={`${exercise().name}，${exercise().setCount} 组，${
                expanded() === exercise().index ? "收起" : "展开"
              }`}
              onPress={() => {
                if (dragging() !== null) {
                  return;
                }
                closeMenu();
                expanded.set(
                  expanded() === exercise().index ? null : exercise().index,
                );
              }}
              onLongPress={() => lift(exercise().index)}
              class="flex-row items-center"
              style={{ gap: 12 }}
            >
              {/* 缩略图：动作库媒体随应用提供就显示，否则是与截图同尺寸的占位。 */}
              <View style={{ width: 44, height: 44, borderRadius: 12, overflow: "hidden" }}>
                <ExerciseMedia
                  testID={`edit-media-${exercise().index}`}
                  src={exercise().imageUrl}
                  ready={props.mediaReady}
                  height={44}
                />
              </View>
              <View class="flex-col" style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>
                  {exercise().name}
                </Text>
                <Text style={{ color: c().label3, fontSize: 11 }}>
                  {exercise().setCount} 组{exercise().current ? " · 进行中" : ""}
                </Text>
              </View>
              <Text
                style={{
                  color: c().label3,
                  fontSize: 12,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {exercise().summary}
              </Text>
              <View style={{ width: 1, height: 14, backgroundColor: c().separator }} />
              <View hitSlop={8} focusVisibleStyle={focusRing()}
                role="button"
                testID={`edit-detail-${exercise().index}`}
                accessibilityLabel={`${exercise().name} 的动作详情`}
                onPress={() => props.onOpenDetail?.(exercise().index)}
                class="items-center justify-center"
                style={{ width: 28, height: 28, borderRadius: 8 }}
                hoverStyle={{ backgroundColor: c().fill4 }}
              >
                <Icon name="gear" size={16} color={c().accent} />
              </View>
            </View>

            <If when={expanded() === exercise().index}>
              <View class="flex-col" style={{ gap: 10 }}>
                <Input
                  style={{
                    height: narrow() ? 40 : 34,
                    fontSize: 13,
                    ...inputThemeColors("solid", narrow()),
                    backgroundColor: "transparent",
                  }}
                  value={exercise().note}
                  placeholder="点击输入备注"
                  accessibilityLabel={`${exercise().name} 的备注`}
                  onChange={({ value }) => props.onNoteChange?.(exercise().index, value)}
                />

                {/* 组行按序号记忆：重量 / 次数每敲一个字都会产生新的视图模型对象，
                    没有 key 时 `<Each>` 会重建整行，输入框的焦点随之丢失。 */}
                <Each of={exercise().sets} key={(set) => set.index}>
                  {(set) => (
                    <View class="flex-col" style={{ gap: 6 }}>
                      <View class="flex-row items-center" style={{ gap: 8 }}>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: 34,
                            height: 34,
                            borderRadius: 10,
                            backgroundColor:
                              set().state === "current" ? c().label1 : c().fill3,
                          }}
                        >
                          <Text
                            style={{
                              color: set().state === "current" ? c().winBg : c().label1,
                              fontSize: 13,
                              fontWeight: "600",
                              fontVariant: ["tabular-nums"],
                            }}
                          >
                            {set().label}
                          </Text>
                        </View>
                        <Input
                          testID={`edit-set-weight-${exercise().index}-${set().index}`}
                          style={[appleInputStyle(narrow(), { variant: "filled" }), { flex: 1 }]}
                          keyboardType="decimal-pad"
                          value={
                            drafts()[`${exercise().index}:${set().index}:weight`] ??
                            set().weight
                          }
                          placeholder="kg"
                          accessibilityLabel={`第 ${set().label} 组重量`}
                          onChange={({ value }) => {
                            setDraft(`${exercise().index}:${set().index}:weight`, value);
                            props.onWeightChange?.(exercise().index, set().index, value);
                          }}
                          onSubmit={() =>
                            clearDraft(`${exercise().index}:${set().index}:weight`)
                          }
                        />
                        <Input
                          testID={`edit-set-reps-${exercise().index}-${set().index}`}
                          style={[appleInputStyle(narrow(), { variant: "filled" }), { flex: 1 }]}
                          keyboardType="number-pad"
                          value={
                            drafts()[`${exercise().index}:${set().index}:reps`] ??
                            set().reps
                          }
                          placeholder="次"
                          accessibilityLabel={`第 ${set().label} 组次数`}
                          onChange={({ value }) => {
                            setDraft(`${exercise().index}:${set().index}:reps`, value);
                            props.onRepsChange?.(exercise().index, set().index, value);
                          }}
                          onSubmit={() =>
                            clearDraft(`${exercise().index}:${set().index}:reps`)
                          }
                        />
                        {/* 课程编辑页没有「做没做」，这一颗不画：画出来就是点了没反应的死控件。 */}
                        <View hitSlop={5} focusVisibleStyle={focusRing()}
                          role="button"
                          accessibilityLabel={`第 ${set().label} 组${
                            set().state === "done" ? "取消完成" : "标记完成"
                          }`}
                          onPress={() =>
                            props.onToggleDone?.(
                              exercise().index,
                              set().index,
                              set().state !== "done",
                            )
                          }
                          class="items-center justify-center"
                          style={{
                            width: 34,
                            height: 34,
                            borderRadius: 10,
                            display: props.onToggleDone === undefined ? "none" : "flex",
                            backgroundColor:
                              set().state === "done" ? c().successSoft : c().fill3,
                          }}
                        >
                          <Icon
                            name="check"
                            size={16}
                            color={set().state === "done" ? c().success : c().label3}
                          />
                        </View>
                        <View
                          ref={(node: ViewRef | null) => {
                            const key = `${exercise().index}:${set().index}`;
                            if (node === null) menuTriggers.delete(key);
                            else menuTriggers.set(key, node);
                          }}
                          hitSlop={8}
                          focusVisibleStyle={focusRing()}
                          role="button"
                          testID={`edit-set-more-${exercise().index}-${set().index}`}
                          accessibilityLabel={`第 ${set().label} 组的更多操作`}
                          onPress={() =>
                            openSetMenu(exercise().index, set().index, set().label)
                          }
                          class="items-center justify-center"
                          style={{ width: 28, height: 28, borderRadius: 8 }}
                          hoverStyle={{ backgroundColor: c().fill4 }}
                        >
                          <Icon name="more" size={16} color={c().accent} strokeWidth={2.4} />
                        </View>
                      </View>

                      <View class="flex-row items-center" style={{ gap: 8, paddingLeft: 42 }}>
                        <If when={set().kind === "warmup"}>
                          <Text style={{ color: c().warningText, fontSize: 10 }}>热身组</Text>
                        </If>
                        <If when={set().state === "skipped"}>
                          <Text style={{ color: c().label3, fontSize: 10 }}>已跳过</Text>
                        </If>
                        <If when={set().durationLabel.length > 0}>
                          <Text style={{ color: c().label3, fontSize: 10 }}>
                            用时 {set().durationLabel}
                          </Text>
                        </If>
                      </View>
                    </View>
                  )}
                </Each>

                {/* 难度三选：作用于这一张卡片正在做的那一组。课程没有「本组感受」，直接不画。 */}
                <View
                  class="flex-row"
                  style={{
                    gap: 10,
                    paddingTop: 4,
                    display: props.onDifficulty === undefined ? "none" : "flex",
                  }}
                >
                  <Each of={DIFFICULTY}>
                    {(option) => (
                      <View hitSlop={13} focusVisibleStyle={focusRing()}
                        role="button"
                        accessibilityLabel={`本组难度：${option().label}`}
                        onPress={() =>
                          props.onDifficulty?.(
                            exercise().index,
                            exercise().difficultySetIndex,
                            option().id,
                          )
                        }
                        class="flex-col items-center"
                        style={{ flex: 1, gap: 4 }}
                      >
                        <Text
                          style={{
                            color:
                              option().id === "easy"
                                ? c().successText
                                : option().id === "normal"
                                  ? c().warningText
                                  : c().dangerText,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {option().label}
                        </Text>
                        <View
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 9,
                            borderWidth: 1.5,
                            borderColor:
                              option().id === "easy"
                                ? c().success
                                : option().id === "normal"
                                  ? c().warning
                                  : c().danger,
                            backgroundColor:
                              exercise().sets[exercise().difficultySetIndex]?.difficulty ===
                              option().id
                                ? c().fill4
                                : "transparent",
                          }}
                        />
                      </View>
                    )}
                  </Each>
                </View>

                <View
                  style={{ display: props.onRemoveExercise === undefined ? "none" : "flex" }}
                >
                  <AppleButton
                    testID={`edit-remove-exercise-${exercise().index}`}
                    label="移出课程"
                    accessibilityLabel={`把 ${exercise().name} 移出课程`}
                    narrow={narrow()}
                    tone="danger"
                    fullWidth
                    onPress={() => props.onRemoveExercise?.(exercise().index)}
                    style={{ height: 40, borderRadius: 12 }}
                  />
                </View>

                <AppleButton
                  testID={`edit-add-set-${exercise().index}`}
                  label="新增一组"
                  accessibilityLabel={`给 ${exercise().name} 新增一组`}
                  narrow={narrow()}
                  fullWidth
                  disabled={!exercise().canAddSet}
                  onPress={() => props.onAddSet?.(exercise().index)}
                  style={{ height: 40, borderRadius: 12 }}
                />
              </View>
            </If>
          </View>
        )}
      </Each>

      {/* 三点菜单：与 Tab Bar 更多面板共用同一份 iOS 27 `IosMenu`。 */}
      <IosMenu
        testID="edit-set-menu"
        fixed
        open={menuTarget() !== null && menuAnchor() !== null}
        density={narrow() ? "phone" : "desktop"}
        width={menuWidth()}
        anchorStyle={menuAnchor() ?? undefined}
        accessibilityLabel="组操作菜单"
        onClose={closeMenu}
        sections={[
          {
            items: [
              {
                id: "warmup",
                label: "标记为热身组",
                accessibilityLabel: menuTarget()
                  ? `把第 ${menuTarget()!.label} 组标记为热身组`
                  : "标记为热身组",
                testID: menuTarget()
                  ? `edit-kind-warmup-${menuTarget()!.exerciseIndex}-${menuTarget()!.setIndex}`
                  : undefined,
                onPress: () => {
                  const target = menuTarget();
                  closeMenu();
                  if (target) {
                    props.onSetKind?.(target.exerciseIndex, target.setIndex, "warmup");
                  }
                },
              },
              {
                id: "work",
                label: "标记为正式组",
                accessibilityLabel: menuTarget()
                  ? `把第 ${menuTarget()!.label} 组标记为正式组`
                  : "标记为正式组",
                testID: menuTarget()
                  ? `edit-kind-work-${menuTarget()!.exerciseIndex}-${menuTarget()!.setIndex}`
                  : undefined,
                onPress: () => {
                  const target = menuTarget();
                  closeMenu();
                  if (target) {
                    props.onSetKind?.(target.exerciseIndex, target.setIndex, "work");
                  }
                },
              },
            ],
          },
        ]}
      />
    </View>
  );
}
