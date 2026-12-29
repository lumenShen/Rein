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
// 竖屏 / 窄窗口（宽度 < 640，或者窗口不够横）：单栏
//
//   顶栏      收起 · 正计时 · 结束
//   主内容    状态板 ⇄ 编辑页（左右滑动切换，分段按钮同步）
//   底部三层  ① 悬浮的当前组计时 ② 更多 · 跳过 · 完成（下一步）③ 状态板 / 编辑页
//
// 宽屏（手机横过来 · 平板 · 桌面）：左右分栏
//
//   左 信息区  收起 · 正计时 · 结束 / 动作与读数（状态板 ⇄ 编辑页）/ 分段
//   右 操控区  当前组计时 / 重量 · 次数 / 更多 · 跳过 · 下一步
//
// 分栏不是为了把竖屏掰弯：手机横过来时窗口只有 ~360–410pt 高，底部三层浮窗会压在
// 内容上，可读面积所剩无几。拆成两栏之后左栏只读、右栏只按，各自滚动，拇指永远在
// 「按」的那一边。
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
// 通过 `view()` 在属性表达式里读。分栏的整棵树由 `<If>` 的工厂函数创建一次
// （换布局才重来），里面每一块都只改绑定、不重建。

import {
  Scroll,
  Text,
  View,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  windowSize,
} from "nsh";
import type { ScrollRef, ViewStyle } from "nsh";
import { Icon } from "../components/Icon";
import { createPresence } from "../lib/motionRuntime";
import { focusRing, palette } from "../theme";
import { ios27 } from "../ui/ios27";
import { homeBarSlot, realTopInset, sideInsets, workoutTopInset } from "../lib/systemBars";
import { ensureExerciseInstructions } from "../lib/exerciseInstructions";
import { EditPane } from "./session/EditPane";
import { ExerciseLibraryView } from "./session/ExerciseLibraryView";
import type { ExerciseLibraryViewProps } from "./session/ExerciseLibraryView";
import { ExerciseDetailSheet } from "./session/ExerciseDetailView";
import { HeartRateSheet } from "./session/HeartRateView";
import { StatusControlPane, StatusInfoPane, StatusPane } from "./session/StatusPane";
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
  /** 动作库里按 id 取详情（卡片的「查看要点」） */
  readonly detailForId: (
    id: string,
  ) => Omit<ExerciseDetailViewProps, "narrow" | "open" | "onOpen" | "onClose" | "mediaReady">;
}

export interface SessionPageProps {
  /** 视图模型（壳里用 `computed` 提供）：只在属性表达式里读，不要展开成快照。 */
  readonly view: () => SessionView;
  /** 托举容器过渡期间由壳注入的入场不透明度（0..1）；平时不传或为 1。 */
  readonly opacity?: () => number;
}

const DOCK_PADDING = 12;
const DOCK_GAP = 10;
const STAGE_CHIP_H = 40;
const ACTION_ROW_H = 54;
const SEGMENT_H = 44;
const TOP_BAR_H = 52;
/** 底部三层浮窗的总高度。 */
const DOCK_HEIGHT = DOCK_PADDING * 2 + STAGE_CHIP_H + ACTION_ROW_H + SEGMENT_H + DOCK_GAP * 2;
/** 主内容要留出的底部空间：否则最后一张卡片会被浮窗压住。 */
const DOCK_RESERVE = DOCK_HEIGHT + 14;

/**
 * 分栏的断点：宽度够，而且**确实横过来了**。
 *
 * 640 是手机横屏的窄端：短边 320 的机器横过来也有 568，竖屏手机（–440）不会误判。
 * 1.15 的宽高比把方窗口排除在外——那样的窗口里两栏各占一半，谁也读不清。
 */
const SPLIT_MIN_WIDTH = 640;
const SPLIT_MIN_ASPECT = 1.15;
/** 操控区的宽度：跟着窗口走，但有上下限（太窄按不住，太宽是浪费）。 */
const CONTROL_MIN_W = 320;
const CONTROL_MAX_W = 420;
const CONTROL_RATIO = 0.42;
/** 分栏自己的行高与留白。 */
const SPLIT_HEAD_H = 44;
const SPLIT_PAD = 12;
const SPLIT_GAP = 8;
/** 左栏正文的最大宽度：桌面窗口再宽也不让一行字横着跑满整屏。 */
const SPLIT_MAX_CONTENT_W = 640;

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

  /**
   * 系统「减弱动态效果」（HIG《Adopting Liquid Glass》无障碍设置）：运动页的
   * 放大 / 缩小动画与分段滑动直接落位。读一次就定下本页挂载期间的策略——
   * 没人在训练进行中改这项系统开关。
   */
  const reduced = reduceMotion();
  /** 0 = 起点矩形，1 = 全屏。没有起点（深链 / 自选动作）时直接是全屏。 */
  const progress = createAnimatedValue(origin() === null || reduced ? 1 : 0);
  const closing = signal(false);
  const moreOpen = signal(false);
  // 「更多操作」菜单：从底部升起（`menu` 层），与 Tab Bar 的更多面板同一份节奏。
  const morePresence = createPresence({ open: () => moreOpen(), kind: "menu", anchor: "bottom" });
  /** 打开的抽屉：心率 / 动作详情 / 无。 */
  const sheet = signal<"heart" | "detail" | null>(null);
  /** 详情抽屉看的是哪个动作；null = 当前动作。 */
  const detailIndex = signal<number | null>(null);
  /** 详情抽屉看的是动作库里的哪一条（动作库视图打开的）；null = 不是从动作库来的。 */
  const detailId = signal<string | null>(null);
  /**
   * 动作说明（长段中文步骤）是按需加载的：第一次打开详情时才动态 import。
   * 加载完成后递增这个信号，让读取它的详情属性表达式（sheetDetail / statusDetail）重算。
   */
  const instructionsReady = signal(0);
  /** 训练中动作库是否盖在上面。 */
  const libraryOpen = signal(false);
  const pager = signal<ScrollRef | null>(null);
  /** 已经把主内容滑到哪一页：只在页码真的变了时才滑，不然每秒 tick 都会抢走手指。 */
  const scrolledPage = signal<"status" | "edit" | null>(null);

  /**
   * 左右分栏：手机横过来、平板与桌面窗口。
   *
   * `computed` 而不是直接读 `windowSize()`：尺寸每帧都在变，直接读会让订阅者
   * （也就是整棵分栏）每帧重建；包一层之后只有跨过断点才通知。
   */
  const wide = computed(() => {
    const { width, height } = windowSize();
    return width >= SPLIT_MIN_WIDTH && width >= height * SPLIT_MIN_ASPECT;
  });
  /** 操控区宽度（只在属性表达式里读：连续值不能进会重建子树的 getter）。 */
  const controlWidth = () =>
    Math.max(CONTROL_MIN_W, Math.min(CONTROL_MAX_W, size().width * CONTROL_RATIO));
  /** 训练中的页面：自选动作时整屏是动作库，训练中打开动作库也整页让位。 */
  const running = () => mode() !== "pick" && !libraryOpen();
  /** 单栏（竖屏 / 窄窗口）。 */
  const stacked = () => !wide();

  if (origin() !== null && !reduced) {
    void progress.timing(1, { duration: ZOOM_MS, easing: ZOOM_EASING });
  }

  // 分段按钮切换时把主内容滑到对应页。分栏里没有分页器（`pager()` 是 null），
  // 这时把记录清掉，等下次挂上分页器再对齐——否则横竖切换会停在错的那一页。
  effect(() => {
    const next = view().page;
    if (scrolledPage() === next) {
      return;
    }
    const node = pager();
    if (node === null) {
      scrolledPage.set(null);
      return;
    }
    scrolledPage.set(next);
    node.scrollTo({ x: next === "edit" ? size().width : 0, animated: !reduced });
  });

  const minimize = async () => {
    if (closing()) {
      return;
    }
    closing.set(true);
    if (origin() !== null && !reduced) {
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

  /** 收起：缩回起点卡片。 */
  const minimizeButton = () => (
    <View focusVisibleStyle={focusRing()}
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
  );

  /** 结束训练：红字，永远是右上角那一颗。 */
  const finishButton = () => (
    <View focusVisibleStyle={focusRing()}
      role="button"
      testID="dock-finish"
      accessibilityLabel="结束训练"
      onPress={() => view().onFinish?.()}
      style={capsule(narrow())}
    >
      <Text style={{ color: c().dangerText, fontSize: 12, fontWeight: "600" }}>结束</Text>
    </View>
  );

  /** 正计时：竖屏在顶栏正中（20pt），分栏里让给信息区的头（18pt）。 */
  const elapsedText = (fontSize: number) => (
    <Text
      accessibilityLabel={`已进行 ${view().elapsedLabel}`}
      style={{
        color: c().label1,
        fontSize,
        fontWeight: "600",
        fontVariant: ["tabular-nums"],
      }}
    >
      {view().elapsedLabel}
    </Text>
  );

  const topBar = () => (
    <View class="flex-row items-center" style={{ height: TOP_BAR_H, paddingLeft: 16, paddingRight: 16, gap: 10 }}>
      {minimizeButton()}
      <View style={{ flex: 1, alignItems: "center" }}>{elapsedText(20)}</View>
      {finishButton()}
    </View>
  );

  /**
   * 当前组计时：准备开做 → 第 n 个第 n 秒 → 请结束休息 → 休息。
   *
   * `compact` 是分栏里那一版：矮 4pt、字小一号，正好卡在操控区顶上。
   */
  const stageChip = (compact: boolean) => (
    <View
      class="flex-row items-center justify-center"
      accessibilityLabel={`${view().stage.title}，${view().stage.detail}`}
      style={[
        floating(),
        {
          alignSelf: "center",
          height: compact ? 36 : STAGE_CHIP_H,
          paddingLeft: compact ? 14 : 16,
          paddingRight: compact ? 14 : 16,
          borderRadius: compact ? 18 : 20,
          gap: 10,
        },
      ]}
    >
      <Text
        style={{
          color: view().stage.kind === "due" ? c().warningText : c().label1,
          fontSize: compact ? 13 : 14,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {view().stage.title}
      </Text>
      <If when={view().stage.detail.length > 0}>
        <View style={{ width: 1, height: 12, backgroundColor: c().separator }} />
        <Text style={{ color: c().label2, fontSize: compact ? 11 : 12, fontVariant: ["tabular-nums"] }}>
          {view().stage.detail}
        </Text>
      </If>
    </View>
  );

  /** 更多 · 跳过 · 下一步：竖屏浮在底部，宽屏压在操控区最下面。 */
  const actionRow = () => (
    <View class="flex-row items-center" style={{ gap: 10 }}>
      <View focusVisibleStyle={focusRing()}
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
        <View focusVisibleStyle={focusRing()}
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
      <View focusVisibleStyle={focusRing()}
        role="button"
        testID="dock-primary"
        accessibilityLabel={view().primaryLabel}
        onPress={() => view().onPrimary?.()}
        class="items-center justify-center"
        style={{
          flex: 1,
          height: ACTION_ROW_H,
          borderRadius: ACTION_ROW_H / 2,
          backgroundColor: c().label1,
        }}
      >
        <Text style={{ color: c().winBg, fontSize: 16, fontWeight: "600" }}>
          {view().primaryLabel}
        </Text>
      </View>
    </View>
  );

  /** 状态板 / 编辑页：竖屏是底部第三层，分栏里是信息区底下的一行。 */
  const pageSegment = () => (
    <View class="flex-row" style={[floating(), { height: SEGMENT_H, padding: 3, borderRadius: 22, gap: 3 }]}>
      <Each of={["status", "edit"] as const}>
        {(id) => (
          <View focusVisibleStyle={focusRing()}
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
  );

  const heartRate = (): HeartRateViewProps => ({
    ...view().heartRate,
    narrow: narrow(),
    open: sheet() === "heart",
    onOpen: () => sheet.set("heart"),
    onClose: closeSheet,
  });
  /**
   * 动作说明（长段中文步骤）是按需加载的：第一次打开详情时动态 import，加载完成后
   * 递增 instructionsReady 让详情重算。重复调用共享同一次加载。
   *
   * 不做定时预取：480KB 的说明表解析会在训练进行中造成主线程卡顿（实测会让紧接着的
   * 按压/拖拽丢帧甚至失灵）；只在用户真的点开详情时才加载。
   */
  const requestExerciseInstructions = () => {
    if (instructionsReady() > 0) return;
    ensureExerciseInstructions(() => instructionsReady.set(instructionsReady() + 1));
  };
  const openDetail = (index: number | null) => {
    requestExerciseInstructions();
    detailIndex.set(index);
    detailId.set(null);
    sheet.set("detail");
  };
  const openLibraryDetail = (id: string) => {
    requestExerciseInstructions();
    detailId.set(id);
    detailIndex.set(null);
    sheet.set("detail");
  };
  const closeSheet = () => {
    sheet.set(null);
    detailId.set(null);
  };
  /**
   * 动作详情卡（状态板那一格的属性）。
   *
   * 必须是**稳定引用**：属性表达式每次求值都会重新调用它，但函数本身的身份不能变——
   * 变一次，`ExerciseDetailCard` 就被当成新组件重建一次，卡片里的演示动画跟着从第一帧
   * 重来（这就是「状态板上的 GIF 播得特别快」的成因：它每秒回到开头）。
   */
  const statusDetail = (): ExerciseDetailViewProps => {
    // 读取加载版本：动作说明异步按需加载完成后，这份详情里的步骤要跟着刷新。
    void instructionsReady();
    return {
      ...view().detailContent(null),
      narrow: narrow(),
      mediaReady: view().library.mediaReady,
      open: sheet() === "detail",
      onOpen: () => openDetail(null),
      onClose: closeSheet,
    };
  };
  const status = (): StatusPaneProps => ({
    ...view().status,
    heartRate: heartRate(),
    detail: statusDetail,
  });
  const sheetDetail = (): ExerciseDetailViewProps => {
    // 同上：依赖 instructionsReady，按需加载完成后抽屉里的动作步骤立刻出现。
    void instructionsReady();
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
    const runningPick = mode() !== "pick";
    return {
      ...library,
      onOpenDetail: openLibraryDetail,
      onClose: () => {
        if (runningPick) {
          libraryOpen.set(false);
        } else {
          view().onMinimize?.();
        }
      },
      onPrimary: () => {
        if (runningPick) {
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
  /**
   * 竖屏（窄布局）动作库整屏时，动作库画布用的是 iOS 分组底色 `groupedPrimary`。
   * 外层根节点把同一底色铺到安全区（系统状态栏 / Windows 隐藏标题栏），否则那条
   * 安全区只会露出窗口白底，看起来像横在顶部的一条不沉浸的白带。
   */
  const librarySurface = () => stacked() && (mode() === "pick" || libraryOpen());

  // 编辑页右下角的加号：从动作库往这一场里补动作（单栏那一版）。
  const addButton = (
    <If when={mode() !== "pick" && view().page === "edit" && !libraryOpen()}>
      <View focusVisibleStyle={focusRing()}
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

  /**
   * 状态板：无局部状态，每秒的 tick 里可以重建（编辑页不行，见文件头）。
   *
   * 逐条属性传 getter 而不是 `{...status()}`：展开是快照，秒表、组进度会冻在第一次
   * 渲染的那一刻。`detail` 单独提成 `statusDetail`（稳定引用），这样即使这块每秒重建，
   * 动作详情卡拿到的属性访问器也是同一个——卡片里的演示动画不会因为父级重算而被打断。
   */
  const statusPane = () => (
    <StatusPane
      narrow={view().status.narrow}
      exerciseName={view().status.exerciseName}
      eyebrow={view().status.eyebrow}
      pills={view().status.pills}
      weight={view().status.weight}
      reps={view().status.reps}
      onAdjustWeight={view().status.onAdjustWeight}
      onAdjustReps={view().status.onAdjustReps}
      onSelectBasis={view().status.onSelectBasis}
      rest={view().status.rest}
      heartRate={status().heartRate}
      detail={statusDetail}
    />
  );

  /**
   * 分栏里的两块状态板：**逐个属性传 getter**。
   *
   * 不用 `{...status()}` 展开：展开是快照，卡片上的数字会冻住；而整块每帧重建又会把
   * 左栏的滚动位置顶回去。逐个属性是 getter，值跟着状态机走、子树不重建。
   */
  const statusInfo = () => (
    <StatusInfoPane
      narrow={narrow()}
      exerciseName={view().status.exerciseName}
      eyebrow={view().status.eyebrow}
      pills={view().status.pills}
      weight={view().status.weight}
      reps={view().status.reps}
      onAdjustWeight={view().status.onAdjustWeight}
      onAdjustReps={view().status.onAdjustReps}
      onSelectBasis={view().status.onSelectBasis}
      rest={status().rest}
      heartRate={status().heartRate}
      detail={status().detail}
    />
  );
  const statusControls = () => (
    <StatusControlPane
      narrow={narrow()}
      exerciseName={view().status.exerciseName}
      eyebrow={view().status.eyebrow}
      pills={view().status.pills}
      weight={view().status.weight}
      reps={view().status.reps}
      onAdjustWeight={view().status.onAdjustWeight}
      onAdjustReps={view().status.onAdjustReps}
      onSelectBasis={view().status.onSelectBasis}
      rest={status().rest}
      heartRate={status().heartRate}
      detail={status().detail}
    />
  );

  // 两个抽屉也只在组件体里创建一次。放在 getter 里的话，状态机每秒 tick 都会重建它们，
  // 里面的 GIF 每秒重新挂载一次——画面永远停在第一帧，看起来像「没动」。
  // `insetRight` 让分栏里的抽屉只盖住左栏信息区，右边的操控区仍然按得到。
  const sheetInsetRight = () => (wide() ? controlWidth() : 0);
  // 心率抽屉的数据全部走 `view().heartRate`：只传开关的话，抽屉里永远是
  // 「未接入 / 这个构建未接入蓝牙心率」，与桥接层在不在无关。
  const heartSheetTree = (
    <HeartRateSheet
      narrow={narrow()}
      open={sheet() === "heart"}
      onOpen={() => sheet.set("heart")}
      onClose={closeSheet}
      insetRight={sheetInsetRight()}
      samples={view().heartRate.samples}
      liveBpm={view().heartRate.liveBpm}
      state={view().heartRate.state}
      deviceName={view().heartRate.deviceName}
      message={view().heartRate.message}
      summary={view().heartRate.summary}
      maxHrBpm={view().heartRate.maxHrBpm}
      onConnect={view().heartRate.onConnect}
      onDisconnect={view().heartRate.onDisconnect}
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
      insetRight={sheetInsetRight()}
    />
  );

  // 主内容（单栏）：只创建一次。编辑页逐个属性传 getter，值会跟着状态机走，组件体不会重跑。
  const runTree = (
    <If when={mode() !== "pick"}>
      <Scroll
        ref={(node: ScrollRef | null) => pager.set(node)}
        horizontal
        // 这里原来用 pagingEnabled，真机上横向滑动每帧要 700ms 量级（重录两页绘制命令）。
        // 改成等间距吸附：落点一样是整页，但不走分页那套逐帧重录。
        snapToInterval={size().width}
        snapToAlignment="start"
        decelerationRate="fast"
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

  /**
   * 左右分栏（横屏 / 平板 / 桌面）。
   *
   * 左栏只读：动作与组进度、参考重量、心率、动作详情；底下是「状态板 / 编辑页」。
   * 右栏只按：当前组计时、重量、次数，最下面是更多 · 跳过 · 下一步。
   *
   * 整棵树由 `<If>` 的工厂创建一次：换布局（横竖切换）才会重来，每秒的 tick 只改
   * 绑定。两栏各自的滚动容器互不牵动，左栏读长文也不会把操控区顶走。
   */
  const splitTree = () => {
    // 编辑页有局部状态（展开的卡片、拖动、输入草稿）：只创建一次，逐个属性传 getter。
    const editTree = (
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
    );
    // 分栏里的加号：浮在信息区右下角、分段按钮之上。
    const addSplit = (
      <If when={view().page === "edit" && !libraryOpen()}>
        <View focusVisibleStyle={focusRing()}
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
              bottom: SEGMENT_H + 22,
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

    return (
      <View class="flex-row" style={{ flex: 1, minHeight: 0 }}>
        {/* ── 左：信息区 ─────────────────────────────────────────────── */}
        <View class="flex-col" style={{ flex: 1, minWidth: 0, position: "relative" }}>
          {/* 顶栏跟着信息区走：宽屏不再横贯整页，把高度全留给两栏。 */}
          <View
            class="flex-row items-center"
            style={{ height: SPLIT_HEAD_H, paddingLeft: 14, paddingRight: 14, gap: 10 }}
          >
            {minimizeButton()}
            <View style={{ flex: 1, alignItems: "center" }}>{elapsedText(18)}</View>
            {finishButton()}
          </View>

          {/*
            两页都挂着，靠外面这层 View 的 display 切换，而不是给 Scroll 自己设 display：
            Scroll 上带 display: flex 会让它的内容按 max-content 收窄（左栏的卡片只剩
            300 出头，右边空一大块）。展开的卡片、输入草稿因此不会因为切页被清掉。
          */}
          <View style={{ flex: 1, minHeight: 0 }}>
            <View
              class="flex-col"
              style={{ flex: 1, minHeight: 0, display: view().page === "status" ? "flex" : "none" }}
            >
              <Scroll
                class="flex-1"
                contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 16 }}
              >
                <View style={{ width: "100%", maxWidth: SPLIT_MAX_CONTENT_W, alignSelf: "center" }}>{statusInfo()}</View>
              </Scroll>
            </View>
            <View
              class="flex-col"
              style={{ flex: 1, minHeight: 0, display: view().page === "edit" ? "flex" : "none" }}
            >
              <Scroll
                class="flex-1"
                contentStyle={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8, paddingBottom: 84 }}
              >
                <View style={{ width: "100%", maxWidth: SPLIT_MAX_CONTENT_W, alignSelf: "center" }}>{editTree}</View>
              </Scroll>
            </View>
          </View>

          <View style={{ paddingLeft: 16, paddingRight: 16, paddingBottom: 10 }}>{pageSegment()}</View>
          {addSplit}
        </View>

        {/* 一条发丝线把「读」和「按」分开；分隔线本身不抢视线。 */}
        <View style={{ width: 1, backgroundColor: c().separator }} />

        {/* ── 右：操控区 ─────────────────────────────────────────────── */}
        <View
          class="flex-col"
          style={{
            width: controlWidth(),
            minHeight: 0,
            position: "relative",
            padding: SPLIT_PAD,
            gap: SPLIT_GAP,
            backgroundColor: c().fill2,
          }}
        >
          {stageChip(true)}
          <Scroll
            class="flex-1"
            scrollbar={false}
            style={{ minHeight: 0 }}
            contentStyle={{ flexGrow: 1, justifyContent: "center", gap: 10, paddingTop: 2, paddingBottom: 2 }}
          >
            {statusControls()}
          </Scroll>
          {actionRow()}
          {moreSheet("control")}
        </View>
      </View>
    );
  };
  const splitTreeIf = <If when={wide() && running()}>{splitTree()}</If>;

  /** 竖屏底部三层浮窗：① 当前组计时 ② 更多 · 跳过 · 下一步 ③ 状态板 / 编辑页。 */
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
      {stageChip(false)}
      {actionRow()}
      {pageSegment()}
    </View>
  );

  /**
   * 更多：按阶段禁用。
   *
   * 竖屏贴在底部浮窗上方（`dock`），宽屏挂在操控区里（`control`）——两处都要限高，
   * 否则横屏那 360pt 高放不下七项。列表本身可以滚。
   */
  const moreSheet = (placement: "dock" | "control") => (
    <If when={morePresence.mounted()}>
      <View
        class="flex-col"
        accessibilityLabel="更多操作"
        style={[
          floating(),
          placement === "dock"
            ? {
                position: "absolute",
                left: DOCK_PADDING,
                right: DOCK_PADDING,
                bottom: DOCK_HEIGHT + 8,
                zIndex: 6,
                padding: 6,
                borderRadius: 20,
                maxHeight: "70%",
              }
            : {
                position: "absolute",
                left: SPLIT_PAD,
                right: SPLIT_PAD,
                bottom: ACTION_ROW_H + SPLIT_PAD + 6,
                zIndex: 6,
                padding: 6,
                borderRadius: 20,
                maxHeight: "80%",
              },
          morePresence.panelStyle(),
        ]}
      >
        <Scroll
          scrollbar={false}
          style={{ flexShrink: 1, minHeight: 0 }}
          contentStyle={{ gap: 2 }}
        >
          <Each of={view().moreItems}>
            {(item) => (
              <View focusVisibleStyle={focusRing()}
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
                    color: item().danger === true ? c().dangerText : c().label1,
                    fontSize: 14,
                    fontWeight: "500",
                  }}
                >
                  {item().label}
                </Text>
              </View>
            )}
          </Each>
        </Scroll>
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
          backgroundColor: librarySurface() ? ios27().backgrounds.groupedPrimary : c().winBg,
          // 必须高于壳上所有浮层（工具栏行 5、AI 输入区/Tab 条 6、收纳面板 8）：
          // 否则虽然画在上面，命中测试还是被壳那几块绝对定位的浮层抢走，
          // 表现为「顶栏关闭键、底部开始训练」这类按钮点了没反应。
          zIndex: 20,
          overflow: "hidden",
          opacity: props.opacity?.() ?? 1,
        },
        zoomStyle(),
      ]}
    >
      {/*
        安全区盒子：这一层让出系统状态栏与手势条，并且是里面所有浮层
        （底部浮窗 / 动作库 / 抽屉）的定位参照。不能让在外层靠 padding 让位——
        绝对定位的子元素按父节点的 border box 定位，padding 对它们不生效，
        结果就是浮层直接压到状态栏和手势条上。
        外层的背景色照样铺到屏幕四边，沉浸不受影响。
      */}
      <View
        class="flex-col"
        style={{
          position: "absolute",
          // 横屏时挖孔在侧边：左右也要让位，否则按钮会落在挖孔带里。
          left: sideInsets().left,
          right: sideInsets().right,
          top: mode() === "pick" || libraryOpen() ? workoutTopInset() : realTopInset(),
          bottom: homeBarSlot(),
          overflow: "hidden",
        }}
      >
        {/* 单栏：竖屏 / 窄窗口 */}
        {stacked() && running() ? topBar() : null}
        {stacked() && running() ? runTree : null}
        {stacked() && running() ? dock() : null}
        {stacked() && running() ? moreSheet("dock") : null}
        {stacked() && running() ? addButton : null}
        {/* 左右分栏：横屏 / 平板 / 桌面 */}
        {splitTreeIf}
        {libraryTree}
        {heartSheetTree}
        {detailSheetTree}
      </View>
    </View>
  );
}
