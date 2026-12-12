// 训练沉浸模式（全屏浮层）。
//
// ## 体感
//
// 点「开始运动」之后，被点的那张课程卡片**放大到全屏**：壳先量出它的位置与圆角，
// 这层浮窗再从同一个矩形长到整个窗口；收起时反向缩回去。v2 的
// `system/sessionImmersive.ts` 是同一套做法（浮窗 rect ⇄ 全屏的连续形变）。
//
// ## 结构
//
//   顶栏      收起 · 正计时 · 结束
//   主内容    状态板 ⇄ 编辑页（左右滑动切换，分段按钮同步）
//   底部三层  ① 悬浮的当前组计时 ② 更多 · 跳过 · 完成（下一步）③ 状态板 / 编辑页
//
// 页面只做展示与上抛：阶段流转、每组登记、口径换算都在 `src/lib/sessionMachine.ts`
// 与 `src/lib/loadBasis.ts`，建议 / 上次 / 1RM 来自宿主。
//
// ## 为什么不展开 `{...view()}`
//
// NSH 的组件体**只跑一次**，属性表达式是 getter。状态机每秒 tick 一次，所以：
//
//   - 在会重跑的 getter 里创建子组件元素 = 子组件体重跑 = 它身上的局部信号
//     （展开的卡片、打开的抽屉、拖动中的卡片）被清掉；
//   - 在组件体里直接展开 `{...obj}` = 把值冻在首次渲染那一刻，之后再不更新。
//
// 因此：本页只创建一次，带状态的子组件（编辑页）逐个属性传 getter，其余数据一律
// 通过 `view()` 在属性表达式里读。

import { Scroll, Text, View, createAnimatedValue, effect, signal, windowSize } from "nsh";
import type { ScrollRef, ViewStyle } from "nsh";
import { Icon } from "../components/Icon";
import { palette } from "../theme";
import { homeBarSlot, realTopInset } from "../lib/systemBars";
import { EditPane } from "./session/EditPane";
import { ExerciseLibraryView } from "./session/ExerciseLibraryView";
import type { ExerciseLibraryViewProps } from "./session/ExerciseLibraryView";
import { ExerciseDetailSheet } from "./session/ExerciseDetailView";
import { HeartRateSheet } from "./session/HeartRateView";
import { StatusPane } from "./session/StatusPane";
import { capsule, floating } from "./session/surface";
import type { EditPaneProps } from "./session/EditPane";
import type { ExerciseDetailViewProps } from "./session/ExerciseDetailView";
import type { HeartRateViewProps } from "./session/HeartRateView";
import type { StatusPaneProps } from "./session/StatusPane";
import type { StageView } from "../lib/sessionMachine";

/** 放大到全屏的起点：被点的那张课程卡片的矩形（窗口坐标）。 */
export interface SessionOrigin {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MoreItemView {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

/** 视图模型：`src/demo/session.ts` 从状态机 + 动作库 + 宿主建议投出来的纯展示数据。 */
export interface SessionView {
  readonly mode: "pick" | "run";
  readonly narrow: boolean;
  readonly origin: SessionOrigin | null;
  /** 正计时（`mm:ss`） */
  readonly elapsedLabel: string;
  readonly onMinimize?: () => void;
  readonly onFinish?: () => void;
  /** 当前主内容页 */
  readonly page: "status" | "edit";
  readonly onPageChange?: (page: "status" | "edit") => void;
  /** 状态板内容（心率与动作详情两张卡由本页注入开关） */
  readonly status: Omit<StatusPaneProps, "heartRate" | "detail">;
  readonly edit: EditPaneProps;
  /** 倒数第三层：当前组的计时 */
  readonly stage: StageView;
  /** 倒数第二层：语义上的「下一步」 */
  readonly primaryLabel: string;
  readonly skipLabel: string | null;
  readonly onPrimary?: () => void;
  readonly onSkip?: () => void;
  readonly moreItems: readonly MoreItemView[];
  readonly onMore?: (id: string) => void;
  /**
   * 动作详情抽屉的内容（开关由本页注入）。
   *
   * `index = null` 是状态板那张卡（当前动作）；编辑页的齿轮传它自己的下标。
   */
  readonly detailContent: (
    index: number | null,
  ) => Omit<ExerciseDetailViewProps, "narrow" | "open" | "onOpen" | "onClose" | "mediaReady">;
  /** 心率抽屉的内容（开关由本页注入） */
  readonly heartRate: Omit<HeartRateViewProps, "narrow" | "open" | "onOpen" | "onClose">;
  /** 动作库视图（自选动作时它就是整屏；训练中由编辑页右下角的加号打开） */
  readonly library: ExerciseLibraryViewProps;
  /** 动作库里按 id 取详情（卡片的「查看动作要点」） */
  readonly detailForId: (
    id: string,
  ) => Omit<ExerciseDetailViewProps, "narrow" | "open" | "onOpen" | "onClose" | "mediaReady">;
}

export interface SessionPageProps {
  /** 视图模型（壳里用 `computed` 提供）：只在属性表达式里读，不要展开成快照。 */
  readonly view: () => SessionView;
}

const DOCK_PADDING = 12;
const DOCK_GAP = 10;
const STAGE_CHIP_H = 40;
const ACTION_ROW_H = 54;
const SEGMENT_H = 44;
/** 底部三层浮窗的总高度。 */
const DOCK_HEIGHT = DOCK_PADDING * 2 + STAGE_CHIP_H + ACTION_ROW_H + SEGMENT_H + DOCK_GAP * 2;
/** 主内容要留出的底部空间：否则最后一张卡片会被浮窗压住。 */
const DOCK_RESERVE = DOCK_HEIGHT + 14;

/** 放大的时长与曲线：iOS 抽屉的曲线，够短、收得住。 */
const ZOOM_MS = 420;
const ZOOM_EASING: [number, number, number, number] = [0.32, 0.72, 0, 1];

export function SessionPage(props: SessionPageProps) {
  const c = () => palette();
  const view = () => props.view();
  const narrow = () => view().narrow;
  const size = () => windowSize();
  const origin = () => view().origin;
  const mode = () => view().mode;

  /** 0 = 起点矩形，1 = 全屏。没有起点（深链 / 自选动作）时直接是全屏。 */
  const progress = createAnimatedValue(origin() === null ? 1 : 0);
  const closing = signal(false);
  const moreOpen = signal(false);
  /** 打开的抽屉：心率 / 动作详情 / 无。 */
  const sheet = signal<"heart" | "detail" | null>(null);
  /** 详情抽屉看的是哪个动作；null = 当前动作。 */
  const detailIndex = signal<number | null>(null);
  /** 详情抽屉看的是动作库里的哪一条（动作库视图打开的）；null = 不是从动作库来的。 */
  const detailId = signal<string | null>(null);
  /** 训练中动作库是否盖在上面。 */
  const libraryOpen = signal(false);
  const pager = signal<ScrollRef | null>(null);
  /** 已经把主内容滑到哪一页：只在页码真的变了时才滑，不然每秒 tick 都会抢走手指。 */
  const scrolledPage = signal<"status" | "edit" | null>(null);

  if (origin() !== null) {
    void progress.timing(1, { duration: ZOOM_MS, easing: ZOOM_EASING });
  }

  // 分段按钮切换时把主内容滑到对应页。
  effect(() => {
    const next = view().page;
    if (scrolledPage() === next) {
      return;
    }
    scrolledPage.set(next);
    pager()?.scrollTo({ x: next === "edit" ? size().width : 0, animated: true });
  });

  const minimize = async () => {
    if (closing()) {
      return;
    }
    closing.set(true);
    if (origin() !== null) {
      await progress.timing(0, { duration: ZOOM_MS, easing: ZOOM_EASING });
    }
    view().onMinimize?.();
  };

  const zoomStyle = (): ViewStyle => {
    const from = origin();
    if (from === null) {
      return {};
    }
    const width = Math.max(1, size().width);
    const height = Math.max(1, size().height);
    return {
      transformOrigin: "0 0",
      transform: [
        { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [from.x, 0] }) },
        { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [from.y, 0] }) },
        { scaleX: progress.interpolate({ inputRange: [0, 1], outputRange: [from.width / width, 1] }) },
        { scaleY: progress.interpolate({ inputRange: [0, 1], outputRange: [from.height / height, 1] }) },
      ],
      // 内容跟着放大淡入：缩到卡片大小的时候里面还是整页文字，淡一点更像「长出来」。
      opacity: progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.3, 0.9, 1] }),
    };
  };

  const topBar = () => (
    <View
      class="flex-row items-center"
      style={{ height: 52, paddingLeft: 16, paddingRight: 16, gap: 10 }}
    >
      <View
        role="button"
        testID="dock-minimize"
        accessibilityLabel="收起运动模式"
        onPress={() => void minimize()}
        class="flex-row items-center"
        style={[capsule(narrow()), { gap: 4 }]}
      >
        <Icon name="chevD" size={14} color={c().label1} />
        <Text style={{ color: c().label1, fontSize: 12 }}>收起</Text>
      </View>
      <View style={{ flex: 1, alignItems: "center" }}>
        <Text
          accessibilityLabel={`已进行 ${view().elapsedLabel}`}
          style={{
            color: c().label1,
            fontSize: 20,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {view().elapsedLabel}
        </Text>
      </View>
      <View
        role="button"
        testID="dock-finish"
        accessibilityLabel="结束训练"
        onPress={() => view().onFinish?.()}
        style={capsule(narrow())}
      >
        <Text style={{ color: c().danger, fontSize: 12, fontWeight: "600" }}>结束</Text>
      </View>
    </View>
  );

  const heartRate = (): HeartRateViewProps => ({
    ...view().heartRate,
    narrow: narrow(),
    open: sheet() === "heart",
    onOpen: () => sheet.set("heart"),
    onClose: closeSheet,
  });
  const openDetail = (index: number | null) => {
    detailIndex.set(index);
    detailId.set(null);
    sheet.set("detail");
  };
  const openLibraryDetail = (id: string) => {
    detailId.set(id);
    detailIndex.set(null);
    sheet.set("detail");
  };
  const closeSheet = () => {
    sheet.set(null);
    detailId.set(null);
  };
  const status = (): StatusPaneProps => ({
    ...view().status,
    heartRate: heartRate(),
    detail: {
      ...view().detailContent(null),
      narrow: narrow(),
      mediaReady: view().library.mediaReady,
      open: sheet() === "detail",
      onOpen: () => openDetail(null),
      onClose: closeSheet,
    },
  });
  const sheetDetail = (): ExerciseDetailViewProps => {
    const id = detailId();
    return {
      ...(id === null ? view().detailContent(detailIndex()) : view().detailForId(id)),
      narrow: narrow(),
      mediaReady: view().library.mediaReady,
      open: sheet() === "detail",
      onOpen: () => (id === null ? openDetail(detailIndex()) : openLibraryDetail(id)),
      onClose: closeSheet,
    };
  };
  const edit = (): EditPaneProps => ({
    ...view().edit,
    onOpenDetail: (index) => openDetail(index),
  });

  // 动作库：自选动作时它就是整屏，训练中由编辑页右下角的加号盖在上面。
  // 只创建一次（搜索框不能被每秒的 tick 重建）；关闭与主按钮在这里收口，
  // 因为「训练中关掉动作库」是这一页自己的状态。
  const libraryView = (): ExerciseLibraryViewProps => {
    const library = view().library;
    const running = mode() !== "pick";
    return {
      ...library,
      onOpenDetail: openLibraryDetail,
      onClose: () => {
        if (running) {
          libraryOpen.set(false);
        } else {
          view().onMinimize?.();
        }
      },
      onPrimary: () => {
        if (running) {
          libraryOpen.set(false);
        }
        library.onPrimary?.();
      },
    };
  };
  const libraryTree = (
    <If when={mode() === "pick" || libraryOpen()}>
      <ExerciseLibraryView view={libraryView} />
    </If>
  );

  // 编辑页右下角的加号：从动作库往这一场里补动作。
  const addButton = (
    <If when={mode() !== "pick" && view().page === "edit" && !libraryOpen()}>
      <View
        role="button"
        testID="edit-open-library"
        accessibilityLabel="从动作库添加动作"
        onPress={() => libraryOpen.set(true)}
        class="items-center justify-center"
        style={[
          floating(),
          {
            position: "absolute",
            right: 16,
            bottom: DOCK_HEIGHT + 14,
            width: 52,
            height: 52,
            borderRadius: 26,
            zIndex: 5,
          },
        ]}
      >
        <Icon name="plus" size={22} color={c().label1} strokeWidth={2.2} />
      </View>
    </If>
  );

  /** 状态板没有局部状态，可以在 getter 里重建；编辑页不行（见文件头）。 */
  const statusPane = () => <StatusPane {...status()} />;

  // 两个抽屉也只在组件体里创建一次。放在 getter 里的话，状态机每秒 tick 都会重建它们，
  // 里面的 GIF 每秒重新挂载一次——画面永远停在第一帧，看起来像「没动」。
  const heartSheetTree = (
    <HeartRateSheet
      narrow={narrow()}
      open={sheet() === "heart"}
      onOpen={() => sheet.set("heart")}
      onClose={closeSheet}
    />
  );
  const detailView = () => sheetDetail();
  const detailSheetTree = (
    <ExerciseDetailSheet
      narrow={detailView().narrow}
      open={detailView().open}
      onOpen={detailView().onOpen}
      onClose={detailView().onClose}
      name={detailView().name}
      nameEn={detailView().nameEn}
      meta={detailView().meta}
      target={detailView().target}
      secondary={detailView().secondary}
      instructions={detailView().instructions}
      hasMedia={detailView().hasMedia}
      gifUrl={detailView().gifUrl}
      mediaReady={detailView().mediaReady}
    />
  );

  // 主内容：只创建一次。编辑页逐个属性传 getter，值会跟着状态机走，组件体不会重跑。
  const runTree = (
    <If when={mode() !== "pick"}>
      <Scroll
        ref={(node: ScrollRef | null) => pager.set(node)}
        horizontal
        pagingEnabled
        bounces={false}
        scrollbar={false}
        class="flex-1"
        onScrollEnd={({ offset }) => {
          const next = offset.x > size().width / 2 ? "edit" : "status";
          if (next !== view().page) {
            view().onPageChange?.(next);
          }
        }}
      >
        <Scroll
          style={{ width: size().width }}
          contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: DOCK_RESERVE }}
        >
          {statusPane()}
        </Scroll>
        <Scroll
          style={{ width: size().width }}
          contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: DOCK_RESERVE }}
        >
          <EditPane
            narrow={edit().narrow}
            title={edit().title}
            stats={edit().stats}
            mediaReady={edit().mediaReady}
            exercises={edit().exercises}
            onTitleChange={edit().onTitleChange}
            onNoteChange={edit().onNoteChange}
            onWeightChange={edit().onWeightChange}
            onRepsChange={edit().onRepsChange}
            onToggleDone={edit().onToggleDone}
            onSetKind={edit().onSetKind}
            onDifficulty={edit().onDifficulty}
            onAddSet={edit().onAddSet}
            onMove={edit().onMove}
            onOpenDetail={edit().onOpenDetail}
          />
        </Scroll>
      </Scroll>
    </If>
  );

  const dock = () => (
    <View
      class="flex-col"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        padding: DOCK_PADDING,
        gap: DOCK_GAP,
        pointerEvents: "box-none",
      }}
    >
      {/* ① 悬浮的当前组计时：准备开做 → 第 n 个第 n 秒 → 请结束休息。 */}
      <View
        class="flex-row items-center justify-center"
        accessibilityLabel={`${view().stage.title}，${view().stage.detail}`}
        style={[
          floating(),
          {
            alignSelf: "center",
            height: 40,
            paddingLeft: 16,
            paddingRight: 16,
            borderRadius: 20,
            gap: 10,
          },
        ]}
      >
        <Text
          style={{
            color: view().stage.kind === "due" ? c().warning : c().label1,
            fontSize: 14,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {view().stage.title}
        </Text>
        <If when={view().stage.detail.length > 0}>
          <View style={{ width: 1, height: 12, backgroundColor: c().separator }} />
          <Text style={{ color: c().label2, fontSize: 12, fontVariant: ["tabular-nums"] }}>
            {view().stage.detail}
          </Text>
        </If>
      </View>

      {/* ② 更多 · 跳过 · 完成（下一步）。 */}
      <View class="flex-row items-center" style={{ gap: 10 }}>
        <View
          role="button"
          testID="dock-more"
          accessibilityLabel="更多操作"
          onPress={() => moreOpen.set(!moreOpen())}
          class="items-center justify-center"
          style={[floating(), { width: 54, height: 54, borderRadius: 27 }]}
        >
          <Icon name="more" size={18} color={c().label1} strokeWidth={2.4} />
        </View>
        <If when={view().skipLabel !== null}>
          <View
            role="button"
            testID="dock-skip"
            accessibilityLabel={view().skipLabel ?? "跳过"}
            onPress={() => view().onSkip?.()}
            class="items-center justify-center"
            style={[floating(), { height: 54, paddingLeft: 20, paddingRight: 20, borderRadius: 27 }]}
          >
            <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
              {view().skipLabel}
            </Text>
          </View>
        </If>
        <View
          role="button"
          testID="dock-primary"
          accessibilityLabel={view().primaryLabel}
          onPress={() => view().onPrimary?.()}
          class="items-center justify-center"
          style={{
            flex: 1,
            height: 54,
            borderRadius: 27,
            backgroundColor: c().label1,
          }}
        >
          <Text style={{ color: c().winBg, fontSize: 16, fontWeight: "600" }}>
            {view().primaryLabel}
          </Text>
        </View>
      </View>

      {/* ③ 状态板 / 编辑页。 */}
      <View
        class="flex-row"
        style={[floating(), { height: 44, padding: 3, borderRadius: 22, gap: 3 }]}
      >
        <Each of={["status", "edit"] as const}>
          {(id) => (
            <View
              role="button"
              testID={id() === "status" ? "dock-page-status" : "dock-page-edit"}
              accessibilityLabel={id() === "status" ? "状态板" : "编辑页"}
              onPress={() => view().onPageChange?.(id())}
              class="items-center justify-center"
              style={{
                flex: 1,
                borderRadius: 19,
                backgroundColor: view().page === id() ? c().label1 : "transparent",
              }}
            >
              <Text
                style={{
                  color: view().page === id() ? c().winBg : c().label2,
                  fontSize: 13,
                  fontWeight: "600",
                }}
              >
                {id() === "status" ? "状态板" : "编辑页"}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </View>
  );

  const moreSheet = () => (
    <If when={moreOpen()}>
      <View
        class="flex-col"
        accessibilityLabel="更多操作"
        style={[
          floating(),
          {
            position: "absolute",
            left: DOCK_PADDING,
            right: DOCK_PADDING,
            bottom: DOCK_HEIGHT + 8,
            zIndex: 6,
            gap: 2,
            padding: 6,
            borderRadius: 20,
          },
        ]}
      >
        <Each of={view().moreItems}>
          {(item) => (
            <View
              role="button"
              accessibilityLabel={item().label}
              disabled={item().disabled === true}
              onPress={() => {
                moreOpen.set(false);
                view().onMore?.(item().id);
              }}
              class="flex-row items-center"
              style={{
                height: 44,
                paddingLeft: 14,
                paddingRight: 14,
                borderRadius: 14,
                opacity: item().disabled === true ? 0.4 : 1,
              }}
              hoverStyle={{ backgroundColor: c().fill4 }}
            >
              <Text
                style={{
                  color: item().danger === true ? c().danger : c().label1,
                  fontSize: 14,
                  fontWeight: "500",
                }}
              >
                {item().label}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );

  return (
    <View
      class="flex-col"
      accessibilityLabel="训练沉浸模式"
      style={[
        {
          position: "fixed",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          backgroundColor: c().winBg,
          // 这一页铺满整个窗口（沉浸），但内容要让出系统状态栏与手势条：
          // 背景色画在 border box 上，照样铺到屏幕四边。
          paddingTop: realTopInset(),
          paddingBottom: homeBarSlot(),
          overflow: "hidden",
        },
        zoomStyle(),
      ]}
    >
      {mode() === "pick" || libraryOpen() ? null : topBar()}
      {mode() === "pick" || libraryOpen() ? null : runTree}
      {mode() === "pick" || libraryOpen() ? null : dock()}
      {mode() === "pick" || libraryOpen() ? null : moreSheet()}
      {mode() === "pick" || libraryOpen() ? null : addButton}
      {libraryTree}
      {heartSheetTree}
      {detailSheetTree}
    </View>
  );
}
