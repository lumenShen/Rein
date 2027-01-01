// 动作库：选动作的那一屏。
//
// 视觉与版式对照 `docs/design/Apple macOS 27 UI Kit.sketch`（宽屏）与
// `docs/design/Apple iOS 27 UI Kit.sketch`（窄屏）自适应：
//   - **宽屏（≥720pt）· macOS Unified Toolbar + Source List**：统一工具栏（高 52、
//     右侧 260pt 搜索框 + 左侧关闭与窗口标题）→ 216pt Source List 侧栏（材质底、
//     r=8 中性选中填充、32pt 行高、蓝色/中性层级）+ 白色内容画布（sticky 分组头 +
//     带发丝描边与轻环境影的卡片网格）→ 底部材质操作条（已选胶囊 + Prominent 胶囊主键）。
//   - **窄屏（<720pt）· iOS 27 Sheet 导航**：圆形灰底关闭键 + 居中 17pt Semibold 标题 +
//     整宽填充胶囊搜索栏 → 104pt 折叠树 + iOS grouped 灰底卡片流 → 底部同高 48pt 胶囊操作区。
//
// 左栏仍是「部位 → 肌群」折叠树（`library-tree.test.tsx` 锁住：一屏扫到 10 个部位，
// 点开部位才展开细分肌群，再点收起）。
//
// 页面只做展示与上抛：筛选、分组、搜索都在 `src/data/exerciseLibrary.ts`，
// 视图模型由 `src/demo/session.ts` 投出来。组件体只跑一次，所有数据通过 `view()`
// 在属性表达式里读（原因见 `docs/design/workout-immersive.md` §7.1）。
//
// 交互与性能契约：
//   - **整张卡都是「看要点」**（`library-points-<id>`），只有右下角的加号例外；
//     加号视觉圆点 28–30pt，外层命中框放大并配 `hitSlop`。
//   - **动画只在视口里播**：`List` 的 `onViewableItemsChange` 报上来的行才把 GIF 挂上
//     去（其余显示静帧），并顺手预取，见 §5.2 与 `docs/performance.md` §14。
//   - **列数跟着实际可用宽度走**（`columns()`）：卡片 `maxWidth: CARD_MAX_W`，窗口越宽
//     列数从 2 增到 5 封顶；宽屏再富余就整体居中，不把卡片拉成空盒子。

import { List, Scroll, Text, View, cleanup, computed, effect, reduceMotion, signal, windowSize } from "nsh";
import type { ListRef, ViewStyle } from "nsh";
import { GlassCaptureStrip } from "../../components/GlassCaptureProvider";
import { GlassSurface } from "../../components/GlassSurface";
import { GradualBlur } from "../../components/GradualBlur";
import { Icon } from "../../components/Icon";
import { PillTrack } from "../../components/PillTrack";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { prefetchExerciseMedia } from "../../lib/exerciseMedia";
import { useOverlayGlassCapture } from "../../lib/glassCapture";
import { cardOutline, focusRing, palette } from "../../theme";
import {
  IOS27_METRICS,
  IosEmptyState,
  IosScrollEdgeEffect,
  IosSearchField,
  IosSheet,
  ios27,
  isIos27Dark,
} from "../../ui/ios27";
import { ExerciseMedia } from "./ExerciseMedia";

export interface LibraryCardView {
  readonly id: string;
  readonly name: string;
  readonly nameEn: string;
  /** `胸部 · 杠铃` */
  readonly meta: string;
  /** 加进来之后会有几组（`4 组`） */
  readonly prescription: string;
  /** 180×180 的静帧：列表先显示它（便宜，铺满整张卡） */
  readonly imageUrl: string | null;
  /** 演示动画；null = 这条动作没有动画，卡片就一直是静帧 */
  readonly gifUrl: string | null;
  readonly chosen: boolean;
  /** 已经在这一场里：不能再加（练到一半删动作会把记录弄乱） */
  readonly locked: boolean;
  /** 加号的无障碍说明里那句「已经在这一场里 / 已经在这门课里」 */
  readonly lockedLabel: string;
  /**
   * 这次搜索是靠口语别名命中的（「面拉」→「绳索站姿后束划船」）。
   *
   * 只有官方名里搜不到、但别名命中时才非空：卡片副标题会显示一行
   * 「别名：面拉」，否则用户会以为结果是乱的。
   */
  readonly matchedAlias?: string | null;
}

export interface LibrarySectionView {
  readonly id: string;
  readonly title: string;
  /**
   * 这个器械下的全部卡片（按上游顺序）。
   *
   * 数据层不再切分栏：一行放几张由视图按可用宽度算（`columns()`）——桌面窗口可以拉得很宽，
   * 固定两张会把每张卡拉成一米长的空盒子。卡片有 `max-width`，宽到一定程度就自动变 3、4、5 张。
   */
  readonly items: readonly LibraryCardView[];
}

export interface LibraryPartView {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  /** 这个部位下的细分肌群（多到少）；展开时画成子项。 */
  readonly muscles: readonly LibraryMuscleView[];
}

export interface LibraryMuscleView {
  /** null = 这个部位的全部 */
  readonly id: string | null;
  readonly label: string;
  readonly count: number;
}

type SelectedItem = Pick<LibraryCardView, "id" | "name" | "meta" | "imageUrl" | "locked" | "lockedLabel"> & {
  readonly custom?: boolean;
};

export interface ExerciseLibraryViewProps {
  readonly title: string;
  /** `course` = 课程草稿里挑动作：措辞说「这门课」，不说「这一场」。缺省按训练算。 */
  readonly context?: "session" | "course";
  readonly query: string;
  readonly onQueryChange?: (query: string) => void;
  readonly parts: readonly LibraryPartView[];
  readonly partId: string;
  readonly onSelectPart?: (id: string) => void;
  readonly muscleId: string | null;
  readonly onSelectMuscle?: (id: string | null) => void;
  /** `胸部 · 5 个动作` */
  readonly countLabel: string;
  readonly selected: readonly SelectedItem[];
  readonly sections: readonly LibrarySectionView[];
  readonly emptyHint: string;
  readonly mediaReady: boolean;
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
  readonly onClose?: () => void;
  readonly summaryLabel: string;
  readonly primaryLabel: string;
  readonly primaryDisabled: boolean;
  readonly onPrimary?: () => void;
}

export interface ExerciseLibraryViewComponentProps {
  /** 视图模型（`computed`）：只在属性表达式里读，不要展开成快照。 */
  readonly view: () => ExerciseLibraryViewProps;
}

/** 卡片区的一行：器械分组标题，或一行最多 `columns` 张卡片。两行都记着所属器械分组。 */
type LibraryRow =
  | { readonly kind: "section"; readonly id: string; readonly sectionId: string; readonly title: string }
  | { readonly kind: "cards"; readonly id: string; readonly sectionId: string; readonly items: readonly LibraryCardView[] };

/**
 * 把「按器械分组的卡片」拍平成列表项，每 `columns` 张一行。
 *
 * `List` 是原生虚拟化 + 单元格复用：只有视口附近的几行存在。分组标题也作为一项，
 * 用 `stickyHeaderIndices` 粘在顶上——这样 163 张卡片不再一次性参与布局。
 */
function flattenSections(sections: readonly LibrarySectionView[], columns: number): LibraryRow[] {
  const rows: LibraryRow[] = [];
  const per = Math.max(1, Math.floor(columns));
  for (const section of sections) {
    rows.push({ kind: "section", id: `s:${section.id}`, sectionId: section.id, title: section.title });
    for (let index = 0; index < section.items.length; index += per) {
      rows.push({
        kind: "cards",
        id: `c:${section.id}:${index}`,
        sectionId: section.id,
        items: section.items.slice(index, index + per),
      });
    }
  }
  return rows;
}

/** macOS Source List 宽度与 iOS 紧凑树宽度。 */
const SIDEBAR_W_WIDE = 216;
const SIDEBAR_W_NARROW = 104;
/** 窗口小于该宽度走 iOS 紧凑布局。 */
const COMPACT_BREAK = 720;
/**
 * 窄屏顶部悬浮导航带总高（HIG：工具栏控制项浮在内容上方，内容从下方滚过）：
 * 6（上留白）+ 52（玻璃搜索胶囊，关闭圆键 44 在行内垂直居中）= 58。
 * 搜索栏底边与 `stickyHeaderOffset` 完全对齐，避免搜索框和粘顶分组标题之间出现
 * 细缝把渐进模糊顶掉。
 */
const NARROW_TOP_H = 58;
const NARROW_SEARCH_TOP = 6;
const NARROW_SEARCH_H = NARROW_TOP_H - NARROW_SEARCH_TOP;
/** 宽屏统一工具栏高度（macOS 27 Unified Toolbar 52pt）。 */
const WIDE_TOOLBAR_H = 52;
/** 列表里的器械分组标题行高（粘顶时也按这一高度铺渐进模糊背景）。 */
const SECTION_HEADER_H = 38;
/** 窄屏底部要让出的内容内边距：主操作悬浮条 + 右下角器械分组跳转条都在玻璃上，最后一行要能滚到它们上方。 */
const BOTTOM_CLEAR_NARROW = 132;
/** 宽屏右下角器械分组跳转条要让出的底部内边距。 */
const BOTTOM_CLEAR_WIDE = 88;
/** 动作库整屏浮层的共享背景采图分组（与 AppShell 隔离，避免互相串帧）。 */
const LIBRARY_CAPTURE_GROUP = "exercise-library";
/** 窄屏底部采图高度：有跳转条时覆盖 10..58 + 68..112（留 12pt 余量），无跳转条时只覆盖底条 10..58。 */
const NARROW_BOTTOM_CAPTURE_WITH_JUMP_H = 124;
const NARROW_BOTTOM_CAPTURE_BAR_ONLY_H = 72;

/**
 * 右下角「器械分组」跳转页签：把动作库的 28 种器械收敛成 6 个可识别的粗分组，
 * 这样任何筛选结果下页签都不会超过 6 个、稳稳放进右下角一颗玻璃胶囊里。
 * 没有出现的分组不渲染；点页签跳到该组第一个分组标题，滚动时由滚动位置反推激活项。
 */
interface JumpGroupDef {
  readonly id: string;
  readonly label: string;
  readonly equipment: readonly string[];
}

const JUMP_GROUP_DEFS: readonly JumpGroupDef[] = [
  { id: "bodyweight", label: "自重", equipment: ["body weight"] },
  { id: "dumbbell", label: "哑铃", equipment: ["dumbbell"] },
  {
    id: "barbell",
    label: "杠铃",
    equipment: ["barbell", "ez barbell", "olympic barbell", "trap bar"],
  },
  { id: "cable", label: "绳索", equipment: ["cable", "rope"] },
  {
    id: "machine",
    label: "器械",
    equipment: ["leverage machine", "smith machine", "hammer", "assisted", "weighted", "sled machine", "machine"],
  },
];
const OTHER_JUMP_GROUP = { id: "other", label: "其他" } as const;

/** 器械分组 id（`equipment`）→ 右下角跳转页签 id。 */
function jumpGroupIdFor(sectionId: string): string {
  for (const group of JUMP_GROUP_DEFS) {
    if (group.equipment.includes(sectionId)) {
      return group.id;
    }
  }
  return OTHER_JUMP_GROUP.id;
}

interface JumpTab {
  readonly id: string;
  readonly label: string;
  /** 该组第一个分组标题在 `List` 行里的下标（点页签跳到这里）。 */
  readonly firstRowIndex: number;
}
/**
 * 卡片的 max-width（pt）。超过它就**多塞一张**，而不是把卡片横向拉长。
 * 300pt 在 1200 宽窗口（216 侧栏 + 32 内边距）下仍恰好放 4 列，2560 下 5 列居中。
 */
const CARD_MAX_W = 300;
/** 一行最多几张：再宽也不超过 5 张，否则卡片小到看不清缩略图。 */
const MAX_COLUMNS = 5;
/** 一行最少几张：窄屏（手机）保持两张。 */
const MIN_COLUMNS = 2;
/** 卡片之间的间距（pt）。 */
const CARD_GAP = 10;
/** 卡片圆角：与 iOS 27 内嵌分组卡片的连续圆角一致。 */
const CARD_RADIUS = 14;
/** 加号 / 取消加号的按压框与视觉圆点尺寸。 */
const ADD_HIT = 40;
const ADD_DOT = 28;
const FEATURED_ADD_HIT = 40;
const FEATURED_ADD_DOT = 28;

interface CardProps {
  readonly item: LibraryCardView;
  readonly mediaReady: boolean;
  /** 这一行在视口里：动画才挂上去播（懒加载，见文件头） */
  readonly animate: boolean;
  readonly mediaH: number;
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

/**
 * 网格里的一张动作卡：媒体 + 名称 + 轻量「查看要点 ›」提示 + 圆形加减键。
 *
 * **整张卡都是「看要点」的按钮**（`library-points-<id>`），只有右下角的加号例外——
 * 它是「选中 / 取消选中」。选中态用整卡 accent 描边 + 实底圆勾反馈，不再靠底部灰横条。
 */
function Card(props: CardProps) {
  const c = () => palette();
  const k = () => ios27();
  const item = () => props.item;
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      testID={`library-points-${item().id}`}
      accessibilityLabel={`查看 ${item().name} 的要点`}
      accessibilityHint="打开动作讲解"
      onPress={() => props.onOpenDetail?.(item().id)}
      class="flex-col"
      activeStyle={{ opacity: 0.78 }}
      style={{
        borderRadius: CARD_RADIUS,
        // 选中描边用恒定 borderWidth 切换颜色，选中/取消时内部文字不抖动重排。
        borderWidth: 1.5,
        borderColor: item().chosen ? c().accent : "transparent",
        backgroundColor: isIos27Dark()
          ? k().backgrounds.groupedTertiary
          : k().backgrounds.groupedSecondary,
        // 浅色：0.5px 发丝 + 极轻环境影；深色：发丝描边（见 `cardOutline()`）。
        boxShadow: cardOutline(),
      }}
    >
      <View
        style={{
          height: props.mediaH,
          margin: 6,
          marginBottom: 0,
          borderRadius: 10,
          overflow: "hidden",
          // 静帧是 180×180 不透明白底 JPG：`onBrand` 纯白让 `contain` 两侧边与画面融为一体。
          backgroundColor: c().onBrand,
        }}
      >
        <ExerciseMedia
          src={item().gifUrl}
          poster={item().imageUrl}
          play={props.animate}
          ready={props.mediaReady}
          height={props.mediaH}
          surfaceColor={c().onBrand}
        />
        {/* 压在高对比训练媒体上的标签必须有实底：裸 label3 字在亮 / 绿色帧上读不清。 */}
        <View
          style={{
            position: "absolute",
            right: 7,
            top: 6,
            paddingLeft: 7,
            paddingRight: 7,
            paddingTop: 1,
            paddingBottom: 2,
            borderRadius: 7,
            backgroundColor: c().glassSolid,
            boxShadow: c().hairlineShadow,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 10.5, fontWeight: "500" }}>{item().prescription}</Text>
        </View>
      </View>

      <View class="flex-col" style={{ paddingLeft: 10, paddingRight: 6, paddingTop: 8, paddingBottom: 4, gap: 4 }}>
        <View class="flex-col" style={{ gap: 1, minHeight: 34, paddingRight: 4 }}>
          <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 14, lineHeight: 19, fontWeight: "600" }}>
            {item().name}
          </Text>
          {/* 库里 49 组中文名重复（103 条），英文原名是上游唯一区分；没英文名时给部位·器械。 */}
          <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 10.5, lineHeight: 14 }}>
            {item().nameEn.length > 0 ? item().nameEn : item().meta}
          </Text>
          {/* 靠口语别名搜到的：说明为什么它在结果里。 */}
          <If when={(item().matchedAlias ?? "").length > 0}>
            <Text class="line-clamp-1" style={{ color: c().accentText, fontSize: 11 }}>
              {`别名：${item().matchedAlias ?? ""}`}
            </Text>
          </If>
        </View>

        <View class="flex-row items-center justify-between" style={{ height: ADD_HIT }}>
          {/* 轻量文字提示替代原来的灰底横条：整张卡可点，这里只是 affordance。 */}
          <View class="flex-row items-center" style={{ gap: 2, paddingLeft: 1 }}>
            <Text style={{ color: c().label3, fontSize: 11 }}>查看要点</Text>
            <Icon name="chevR" size={10} color={c().label3} />
          </View>

          <View focusVisibleStyle={focusRing()}
            role="button"
            hitSlop={5}
            testID={`library-add-${item().id}`}
            accessibilityLabel={
              item().locked
                ? item().lockedLabel
                : item().chosen
                  ? `取消选择 ${item().name}`
                  : `添加 ${item().name}`
            }
            disabled={item().locked}
            onPress={() => props.onToggle?.(item().id)}
            class="items-center justify-center"
            style={{ width: ADD_HIT, height: ADD_HIT }}
          >
            <View
              class="items-center justify-center"
              style={{
                width: ADD_DOT,
                height: ADD_DOT,
                borderRadius: ADD_DOT / 2,
                // 未选：iOS 经典的浅灰圆底 + 蓝加号；已选：accent 实底 + 对勾。
                backgroundColor: item().chosen ? c().accent : k().fills.tertiary,
                opacity: item().locked ? 0.45 : 1,
              }}
            >
              <Icon
                name={item().chosen ? "check" : "plus"}
                size={14}
                color={item().chosen ? c().accentContrast : c().accentText}
                strokeWidth={2.2}
              />
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

interface SelectedRowProps {
  readonly item: SelectedItem;
  readonly mediaReady: boolean;
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

function SelectedRow(props: SelectedRowProps) {
  const c = () => palette();
  const k = () => ios27();
  const item = () => props.item;
  return (
    <View
      class="flex-row items-center"
      style={{
        gap: 8,
        minWidth: 0,
        paddingLeft: 8,
        paddingRight: 4,
        paddingTop: 8,
        paddingBottom: 8,
        borderRadius: 14,
        backgroundColor: isIos27Dark()
          ? k().backgrounds.groupedTertiary
          : k().backgrounds.groupedSecondary,
        boxShadow: cardOutline(),
      }}
    >
      <View focusVisibleStyle={focusRing()}
        role="button"
        testID={`library-featured-open-${item().id}`}
        accessibilityLabel={item().name}
        disabled={!props.onOpenDetail || item().custom}
        onPress={() => props.onOpenDetail?.(item().id)}
        class="flex-row items-center"
        style={{ flex: 1, gap: 12, minWidth: 0 }}
      >
        <View style={{ width: 52, height: 52, borderRadius: 10, overflow: "hidden" }}>
          <ExerciseMedia src={item().imageUrl} ready={props.mediaReady} height={52} />
        </View>
        <View class="flex-col" style={{ flex: 1, gap: 3, minWidth: 0 }}>
          <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 15, lineHeight: 20, fontWeight: "600" }}>
            {item().name}
          </Text>
          <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 12 }}>
            {item().meta}
          </Text>
        </View>
      </View>
      <View focusVisibleStyle={focusRing()}
        role="button"
        hitSlop={4}
        testID={`library-featured-${item().id}`}
        accessibilityLabel={
          item().locked ? item().lockedLabel : `取消选择 ${item().name}`
        }
        disabled={item().locked}
        onPress={() => props.onToggle?.(item().id)}
        class="items-center justify-center"
        style={{ width: FEATURED_ADD_HIT, height: FEATURED_ADD_HIT }}
      >
        <View
          class="items-center justify-center"
          style={{
            width: FEATURED_ADD_DOT,
            height: FEATURED_ADD_DOT,
            borderRadius: FEATURED_ADD_DOT / 2,
            backgroundColor: c().accent,
            opacity: item().locked ? 0.45 : 1,
          }}
        >
          <Icon
            name="check"
            size={13}
            color={c().accentContrast}
            strokeWidth={2.2}
          />
        </View>
      </View>
    </View>
  );
}

interface GlassProminentButtonProps {
  readonly testID: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress?: () => void;
  readonly style?: ViewStyle;
}

/**
 * iOS 27 染色液态玻璃胶囊主键：1:1 沿用主页面 `ProminentNavKey` 的「玻璃底 + 内嵌染色层」结构。
 * 启用时用压深后的 accent 蓝染色玻璃 + 白色 `accentContrast` + 高光边（白字在蓝底上
 * ≥ 4.5:1，也比以前的深墨压亮蓝清晰得多）；禁用时是中性半透明玻璃底（`fills.secondary`
 * 叠在 `GlassSurface` 的模糊 / 折射上），不是纯透明无底也不是不透明实底。
 */
function GlassProminentButton(props: GlassProminentButtonProps) {
  const c = () => palette();
  const k = () => ios27();
  const disabled = () => props.disabled;
  return (
    <GlassSurface
      kind="bar"
      sharedBackdrop
      captureGroup={LIBRARY_CAPTURE_GROUP}
      lightGroup="modal"
      emitLight={!disabled()}
      lightIntensity={0.95}
      lightRimRadius={180}
      role="button"
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: disabled() }}
      disabled={disabled()}
      onPress={disabled() ? undefined : props.onPress}
      class="items-center justify-center"
      style={{
        height: 48,
        borderRadius: 24,
        paddingLeft: 22,
        paddingRight: 22,
        flexShrink: 0,
        ...props.style,
      }}
      focusVisibleStyle={focusRing()}
      hoverStyle={disabled() ? undefined : { opacity: 0.92 }}
      activeStyle={disabled() ? undefined : { transform: [{ scale: 0.97 }] }}
    >
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          borderRadius: 24,
          backgroundColor: disabled() ? k().fills.secondary : c().accent,
          opacity: disabled() ? 1 : 0.92,
          boxShadow: disabled()
            ? isIos27Dark()
              ? "inset 0 1px 0 rgba(255,255,255,0.12)"
              : "inset 0 1px 0 rgba(255,255,255,0.42)"
            : isIos27Dark()
              ? "inset 0 1px 0 rgba(255,255,255,0.28), 0 4px 12px rgba(0,0,0,0.28)"
              : "inset 0 1px 0 rgba(255,255,255,0.36), 0 4px 12px rgba(0,72,160,0.24)",
          pointerEvents: "none",
        }}
      />
      <Text
        style={{
          color: disabled() ? c().label3 : c().accentContrast,
          fontSize: 17,
          lineHeight: 22,
          fontWeight: "600",
        }}
      >
        {props.label}
      </Text>
    </GlassSurface>
  );
}

interface LibraryJumpBarProps {
  readonly narrow: boolean;
  readonly items: readonly JumpTab[];
  readonly activeId: string;
  readonly width: number;
  readonly onSelect: (id: string) => void;
}

/**
 * 右下角悬浮玻璃器械分组跳转页签：PillTrack 物理胶囊；点页签跳到分组，
 * 滚动时由视口位置反推激活分组，胶囊自动弹性滑动过去。
 * 窄屏挂在动作库根节点、位于 `library-capture-bottom` 之上并走 `sharedBackdrop`；
 * 宽屏挂在居中网格列内，保持桌面超宽屏右对齐到卡片列。
 */
function LibraryJumpBar(props: LibraryJumpBarProps) {
  const c = () => palette();
  const k = () => ios27();
  return (
    <View
      style={{
        position: "absolute",
        right: props.narrow ? 8 : 16,
        bottom: props.narrow ? 68 : 16,
        zIndex: 9,
      }}
    >
      <PillTrack
        testID="library-jump"
        items={props.items}
        activeId={props.activeId}
        onSelect={props.onSelect}
        variant="glass"
        sharedBackdrop={props.narrow}
        captureGroup={props.narrow ? LIBRARY_CAPTURE_GROUP : undefined}
        lightGroup="modal"
        padding={3}
        borderRadius={22}
        style={{
          width: props.width,
          height: 44,
          borderRadius: 22,
          flexGrow: 0,
          flexShrink: 0,
        }}
        renderItem={(tab, active) => (
          <View
            role="button"
            testID={`library-jump-${tab().id}`}
            accessibilityLabel={`跳到${tab().label}`}
            accessibilityState={{ selected: active() }}
            focusVisibleStyle={focusRing()}
            onPress={() => props.onSelect(tab().id)}
            class="items-center justify-center"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              minWidth: 0,
              height: 38,
              borderRadius: 19,
              paddingLeft: 4,
              paddingRight: 4,
              ...pressStyle("segment").transitionStyle,
            }}
            hoverStyle={{ opacity: 0.85 }}
            activeStyle={pressStyle("segment").activeStyle}
          >
            <Text
              class="truncate"
              style={{
                color: active() ? c().accentText : k().labels.glassPrimary,
                fontSize: 13,
                lineHeight: 18,
                letterSpacing: -0.2,
                fontWeight: active() ? "600" : "500",
              }}
            >
              {tab().label}
            </Text>
          </View>
        )}
      />
    </View>
  );
}

export function ExerciseLibraryView(props: ExerciseLibraryViewComponentProps) {
  // 动作库是盖满全屏的不透明浮层：挂载期间挂起底下的 AppShell 共享采图 provider，
  // 避免隐藏页每帧白拍背景；自身卸载时自动恢复壳层采图。
  useOverlayGlassCapture();

  const c = () => palette();
  const k = () => ios27();
  const v = () => props.view();

  // 宽 / 窄判定跟根容器量到的宽度走（动作库是整屏浮层，根宽即窗口可用宽）。
  const rootW = signal(windowSize().width);
  const narrow = computed(() => rootW() < COMPACT_BREAK);
  const sidebarW = computed(() => (narrow() ? SIDEBAR_W_NARROW : SIDEBAR_W_WIDE));
  const listPad = computed(() => (narrow() ? 12 : 16));

  // 左栏是折叠树："全部 + 部位 → 肌群"。展开状态是纯界面状态，不进 DemoState——
  // 关掉动作库再打开，用户展开过哪几个部位应该还在。
  const initialPart = props.view().parts.find((item) => item.id === props.view().partId);
  const openParts = signal<readonly string[]>(
    (initialPart?.muscles.length ?? 0) > 0 ? [props.view().partId] : [],
  );
  effect(() => {
    const selected = v().partId;
    const selectedPart = v().parts.find((item) => item.id === selected);
    if ((selectedPart?.muscles.length ?? 0) === 0) return;
    if (!openParts().includes(selected)) {
      openParts.set([...openParts(), selected]);
    }
  });
  const isPartOpen = (id: string): boolean => openParts().includes(id);
  const isExpandablePart = (id: string): boolean =>
    (v().parts.find((item) => item.id === id)?.muscles.length ?? 0) > 0;
  /** 点部位 = 展开并切到它；再点一次收起（内容仍是它，不强制换选中项）。 */
  const togglePart = (id: string): void => {
    const expandable = isExpandablePart(id);
    if (expandable && isPartOpen(id)) {
      openParts.set(openParts().filter((item) => item !== id));
      return;
    }
    if (expandable) {
      openParts.set([...openParts(), id]);
    }
    if (id !== v().partId) {
      // 搜索是跨部位的结果：点部位时先退出搜索，免得仍停在「全部」上看起来没反应。
      if (v().query.trim().length > 0) {
        v().onQueryChange?.("");
      }
      v().onSelectPart?.(id);
    }
  };
  /** 子项："全部" + 这个部位下的肌群。 */
  const muscleRows = (part: LibraryPartView): readonly LibraryMuscleView[] => [
    { id: null, label: "全部", count: part.count },
    ...part.muscles,
  ];

  /**
   * 卡片区的可用宽度（pt）：列表外层的 `onLayout` 量出来的（已含左右内边距）。
   */
  const areaW = signal(0);
  const availableW = (): number => areaW() - listPad() * 2;
  const columns = computed<number>(() => {
    const available = availableW();
    if (available <= 0) {
      return MIN_COLUMNS;
    }
    // `+CARD_GAP`：n 列之间只有 n-1 道缝，按 n 道算偏保守，正好让卡片略小于上限。
    const fit = Math.ceil((available + CARD_GAP) / (CARD_MAX_W + CARD_GAP));
    return Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, fit));
  });
  const cardW = computed<number>(() => {
    const available = availableW();
    if (available <= 0) {
      return CARD_MAX_W;
    }
    const share = (available - (columns() - 1) * CARD_GAP) / columns();
    return Math.max(1, Math.min(CARD_MAX_W, Math.floor(share)));
  });
  /** 媒体区高度随卡宽微调：窄屏不压成高瘦海报，宽屏不拉成矮横条。 */
  const mediaH = computed(() => Math.round(Math.min(168, Math.max(92, cardW() * 0.76))));

  /**
   * 卡片区的最大宽度（pt）：`MAX_COLUMNS` 张 `CARD_MAX_W` 的卡 + 缝 + 宽屏左右内边距。
   * 窗口比这更宽时，这一块整体居中。
   */
  const GRID_MAX_W = MAX_COLUMNS * CARD_MAX_W + (MAX_COLUMNS - 1) * CARD_GAP + 16 * 2;

  // 内容列直接写在返回树里（不包 getter），避免状态机每秒 tick 重建 `List` 丢失滚动位置。
  const rows = computed<readonly LibraryRow[]>(() => flattenSections(v().sections, columns()));
  const sticky = computed<number[]>(() => {
    // 窄屏也能粘顶：`List` 配 `stickyHeaderOffset = NARROW_TOP_H`，分组标题停在悬浮搜索栏下方。
    const indices: number[] = [];
    rows().forEach((row, index) => {
      if (row.kind === "section") {
        indices.push(index);
      }
    });
    return indices;
  });

  /**
   * 右下角器械分组跳转页签：只列当前结果里实际出现的粗分组（最多 6 个）。
   * 记下每组第一个分组标题对应的 `List` 行号，点击时 `scrollToIndex` 直接跳过去。
   */
  const jumpTabs = computed<readonly JumpTab[]>(() => {
    const rowIndexBySection = new Map<string, number>();
    rows().forEach((row, index) => {
      if (!rowIndexBySection.has(row.sectionId)) {
        rowIndexBySection.set(row.sectionId, index);
      }
    });
    const firstRowByGroup = new Map<string, number>();
    for (const section of v().sections) {
      const groupId = jumpGroupIdFor(section.id);
      if (firstRowByGroup.has(groupId)) continue;
      const rowIndex = rowIndexBySection.get(section.id);
      if (rowIndex !== undefined) {
        firstRowByGroup.set(groupId, rowIndex);
      }
    }
    const defs = [
      ...JUMP_GROUP_DEFS.map((group) => ({ id: group.id, label: group.label })),
      OTHER_JUMP_GROUP,
    ];
    return defs
      .filter((def) => firstRowByGroup.has(def.id))
      .map((def) => ({
        id: def.id,
        label: def.label,
        firstRowIndex: firstRowByGroup.get(def.id) ?? 0,
      }));
  });

  const jumpBarW = computed<number>(() => {
    const count = jumpTabs().length;
    if (narrow()) {
      const maxW = Math.max(120, rootW() - sidebarW() - 16);
      return Math.min(count * 50 + 8, maxW);
    }
    return count * 58 + 8;
  });

  const activeJump = signal("");
  const jumpingTo = signal<string | null>(null);
  const listRef = signal<ListRef | null>(null);
  let jumpTimer: ReturnType<typeof setTimeout> | null = null;
  const clearJumpTimer = (): void => {
    if (jumpTimer !== null) {
      clearTimeout(jumpTimer);
      jumpTimer = null;
    }
  };
  cleanup(clearJumpTimer);

  /** 某个器械分组成为当前分组 → 激活对应胶囊页签（PillTrack 自动弹过去）。 */
  const syncJumpGroup = (sectionId: string): void => {
    const groupId = jumpGroupIdFor(sectionId);
    if (jumpTabs().some((tab) => tab.id === groupId) && activeJump() !== groupId) {
      activeJump.set(groupId);
    }
  };

  const endJumpLock = (): void => {
    if (jumpingTo() === null) return;
    clearJumpTimer();
    jumpingTo.set(null);
  };

  const jumpToGroup = (id: string): void => {
    const target = jumpTabs().find((tab) => tab.id === id);
    if (target === undefined) return;
    activeJump.set(id);
    jumpingTo.set(id);
    clearJumpTimer();
    listRef()?.scrollToIndex({
      index: target.firstRowIndex,
      viewPosition: 0,
      // 窄屏列表从悬浮导航带下面滚过：目标分组标题停在顶部玻璃搜索栏下方。
      viewOffset: narrow() ? NARROW_TOP_H : 0,
      animated: !reduceMotion(),
    });
    // 动画期间暂时不接管激活页签（否则会逐组闪过去）；滚动结束由 `onScrollEnd` 解锁，
    // 这里留定时兜底（某些平台程序化滚动不发结束事件）。
    jumpTimer = setTimeout(() => {
      jumpTimer = null;
      if (jumpingTo() === id) {
        jumpingTo.set(null);
      }
    }, reduceMotion() ? 80 : 800);
  };

  /**
   * 结果集（部位 / 肌群 / 搜索 / 数据）一变，列表回到顶部 → 激活页签立即回到
   * 「列表第一个分组」对应的页签（不是页签阵列的第一个：胸部第一组是哑铃，页签第一个是自重）。
   * 同时释放可能还在等待的跳转锁。仅列数变化不算换结果集。
   */
  let lastSectionsKey = "";
  effect(() => {
    const tabs = jumpTabs();
    if (tabs.length === 0) return;
    const sections = v().sections;
    const key = sections
      .map((section) => `${section.id}:${section.items.length}:${section.items[0]?.id ?? ""}`)
      .join("|");
    const firstSection = sections[0];
    const firstGroup = firstSection === undefined ? tabs[0].id : jumpGroupIdFor(firstSection.id);
    const firstTab = tabs.some((tab) => tab.id === firstGroup) ? firstGroup : tabs[0].id;
    if (key !== lastSectionsKey) {
      lastSectionsKey = key;
      if (jumpingTo() !== null) {
        clearJumpTimer();
        jumpingTo.set(null);
      }
      activeJump.set(firstTab);
      return;
    }
    if (!tabs.some((tab) => tab.id === activeJump())) {
      activeJump.set(firstTab);
    }
  });

  const canvasBg = () => (narrow() ? k().backgrounds.groupedPrimary : c().winBg);

  /**
   * 视口里的行（`List` 原生算，`onViewableItemsChange` 报上来）。
   * 只有在这一组里的卡片才把 GIF 挂上去解码/播放，并顺手预取。
   */
  const visibleRows = signal<readonly string[]>([]);
  const isVisible = (id: string): boolean => visibleRows().includes(id);
  const onViewable = (info: {
    viewableItems: { key: string; index?: number; isViewable: boolean }[];
  }): void => {
    // scroll-spy：落定后根据可见行反推当前器械分组，驱动胶囊自动滑动。
    // 不能直接取「最靠上的可见行」：窄屏跳转会留出顶部导航带高度（`NARROW_TOP_H`），
    // 视口最上面那一条仍是上一分组的尾巴；因此优先认「紧邻顶部（index <= 最上行 + 1）的
    // 分组标题行」，没有这样的标题行时才回落到最上可见行所属的分组。
    if (jumpingTo() === null) {
      const list = rows();
      if (list.length > 0) {
        let topIndex = Number.POSITIVE_INFINITY;
        for (const token of info.viewableItems) {
          if (token.isViewable && typeof token.index === "number" && token.index < topIndex) {
            topIndex = token.index;
          }
        }
        if (topIndex !== Number.POSITIVE_INFINITY) {
          let nearHeader = -1;
          for (const token of info.viewableItems) {
            if (!token.isViewable || typeof token.index !== "number") continue;
            if (token.index > topIndex + 1) continue;
            const row = list[token.index];
            if (row !== undefined && row.kind === "section" && token.index > nearHeader) {
              nearHeader = token.index;
            }
          }
          const chosen = list[nearHeader >= 0 ? nearHeader : Math.min(topIndex, list.length - 1)];
          if (chosen !== undefined) {
            syncJumpGroup(chosen.sectionId);
          }
        }
      }
    }
    const next = info.viewableItems.filter((token) => token.isViewable).map((token) => token.key);
    const current = visibleRows();
    if (next.length === current.length && next.every((key, index) => key === current[index])) {
      return;
    }
    visibleRows.set(next);
    const urls: string[] = [];
    for (const row of rows()) {
      if (row.kind === "cards" && next.includes(row.id)) {
        for (const item of row.items) {
          if (item.gifUrl !== null) {
            urls.push(item.gifUrl);
          }
        }
      }
    }
    prefetchExerciseMedia(urls);
  };

  const previewOpen = signal(false);
  const closePreview = () => previewOpen.set(false);

  /**
   * 窄屏顶部 44pt 液态玻璃关闭圆键（对齐主页面 `MobileNavBar.SingleNavKey`）。
   * 宽屏工具栏按钮见下方 `wideCloseButton`（macOS 工具栏项不带边框）。
   */
  const closeKey = (
    <GlassSurface
      kind="key"
      sharedBackdrop
      captureGroup={LIBRARY_CAPTURE_GROUP}
      emitLight
      lightIntensity={0.85}
      lightRimRadius={180}
      lightGroup="modal"
      role="button"
      testID="library-close"
      accessibilityLabel="关闭动作库"
      onPress={() => v().onClose?.()}
      class="items-center justify-center"
      style={{ width: 44, height: 44, borderRadius: 22, flexShrink: 0 }}
      focusVisibleStyle={focusRing()}
      hoverStyle={{ backgroundColor: c().iosSel }}
      activeStyle={{ transform: [{ scale: 0.93 }] }}
    >
      <Icon name="x" size={17} color={k().labels.glassPrimary} strokeWidth={2} />
    </GlassSurface>
  );

  const wideCloseButton = (
    <View
      role="button"
      testID="library-close"
      accessibilityLabel="关闭动作库"
      onPress={() => v().onClose?.()}
      class="items-center justify-center"
      style={{ width: 30, height: 30, borderRadius: 6, flexShrink: 0 }}
      hoverStyle={{ backgroundColor: c().fill4 }}
      activeStyle={{ backgroundColor: c().fill5 }}
      focusVisibleStyle={focusRing()}
    >
      <Icon name="x" size={15} color={c().label1} strokeWidth={1.8} />
    </View>
  );

  // 当前范围计数标题：滚在列表头里。宽屏作固定 Large Title；窄屏上方带 13pt 视图名小标题，
  // 随列表滑到悬浮导航带下被渐进模糊。
  const scopeHeader = (
    <View
      class="flex-col"
      style={{
        paddingTop: narrow() ? NARROW_TOP_H + 2 : 14,
        paddingBottom: narrow() ? 8 : 10,
        gap: 1,
      }}
    >
      <If when={narrow()}>
        <Text
          class="line-clamp-1"
          style={{ color: c().label2, fontSize: 13, lineHeight: 17, fontWeight: "600" }}
        >
          {v().title}
        </Text>
      </If>
      <Text
        class="line-clamp-1"
        style={{
          color: c().label1,
          fontSize: 20,
          lineHeight: 26,
          fontWeight: "700",
        }}
      >
        {v().countLabel}
      </Text>
    </View>
  );

  const content = (
    <View
      class="flex-col"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: canvasBg(),
        // 宽屏：工具栏悬浮在顶部，内容列从工具栏下方起排（侧栏则从玻璃工具栏下面滚过）；
        // 窄屏：列表从根顶端起排，由列表头 paddingTop 让出悬浮导航带，滚动时内容穿过玻璃键下方。
        paddingTop: narrow() ? 0 : WIDE_TOOLBAR_H,
        boxSizing: "border-box",
      }}
    >
      <View class="flex-col" style={{ flex: 1, minHeight: 0, alignItems: "center" }}>
        <View
          style={{ flex: 1, width: "100%", maxWidth: GRID_MAX_W, position: "relative" }}
          onLayout={(event) => {
            const next = event.bounds.size.width;
            if (Math.abs(next - areaW()) > 0.5) {
              areaW.set(next);
            }
          }}
        >
          <List
            testID="library-list"
            ref={(node: ListRef | null) => listRef.set(node)}
            style={{ flex: 1 }}
            contentStyle={{
              paddingLeft: listPad(),
              paddingRight: listPad(),
              paddingBottom: narrow() ? BOTTOM_CLEAR_NARROW : BOTTOM_CLEAR_WIDE,
            }}
            each={rows()}
            keyExtractor={(row) => row.id}
            stickyHeaderIndices={sticky()}
            // 窄屏列表从悬浮导航带下面滚过：粘顶分组标题让出导航带高度，停在玻璃搜索栏下方。
            stickyHeaderOffset={narrow() ? NARROW_TOP_H : 0}
            estimatedItemSize={230}
            // 「看得见」的判定：露出两成且停住 120 ms 才算。滑动过程中不开播，指头抬起才动。
            viewabilityConfig={{ itemVisibleThreshold: 0.2, minimumViewTime: 120 }}
            onViewableItemsChange={onViewable}
            onScrollEnd={endJumpLock}
            onScrollDragStart={endJumpLock}
            header={scopeHeader}
            empty={
              <IosEmptyState
                title={v().emptyHint}
                variant="symbolInCircle"
                icon="search"
                density="inline"
                style={{ paddingTop: 32 }}
              />
            }
          >
            {(row) => (
              <If
                when={row().kind === "section"}
                else={
                  <View class="flex-row items-start" style={{ gap: CARD_GAP, paddingBottom: CARD_GAP }}>
                    <Each
                      of={(row() as Extract<LibraryRow, { kind: "cards" }>).items}
                      key={(item) => item.id}
                    >
                      {(item) => (
                        <View style={{ flex: 1, minWidth: 0, maxWidth: cardW() }}>
                          <Card
                            item={item()}
                            mediaReady={v().mediaReady}
                            animate={isVisible(row().id)}
                            mediaH={mediaH()}
                            onToggle={v().onToggle}
                            onOpenDetail={v().onOpenDetail}
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                }
              >
                <View
                  testID={`library-section-${(row() as Extract<LibraryRow, { kind: "section" }>).sectionId}`}
                  class="flex-row items-center"
                  style={{
                    height: SECTION_HEADER_H,
                    paddingTop: 4,
                  }}
                >
                  {/* 粘顶分组标题不铺实底：用标准渐进模糊 + 柔边渐隐托住标题，滚动内容从下面
                      穿过时平滑虚化，不再出现一条不透明实底的硬带。 */}
                  <View
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: 0,
                      bottom: 0,
                      zIndex: 0,
                      pointerEvents: "none",
                    }}
                  >
                    <IosScrollEdgeEffect
                      edge="top"
                      mode="soft"
                      height={SECTION_HEADER_H}
                      baseColor={canvasBg()}
                      zIndex={0}
                    />
                    <GradualBlur
                      position="top"
                      height={SECTION_HEADER_H}
                      strength={1.35}
                      divCount={5}
                      curve="ease-out"
                      zIndex={1}
                    />
                  </View>
                  <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600", zIndex: 2 }}>
                    {(row() as Extract<LibraryRow, { kind: "section" }>).title}
                  </Text>
                </View>
              </If>
            )}
          </List>

          {/* 宽屏右下角悬浮玻璃器械分组跳转页签留在居中网格列内；窄屏改挂在根节点以位于底部采图 provider 之上。 */}
          <If when={!narrow() && jumpTabs().length > 1}>
            <LibraryJumpBar
              narrow={false}
              items={jumpTabs()}
              activeId={activeJump()}
              width={jumpBarW()}
              onSelect={jumpToGroup}
            />
          </If>
        </View>
      </View>
    </View>
  );

  const sidebar = (
    <View
      class="flex-col"
      style={{
        width: sidebarW(),
        backgroundColor: narrow() ? k().backgrounds.groupedPrimary : c().sidebarBg,
        borderRightWidth: 0.5,
        borderRightColor: c().separator,
      }}
    >
      <Scroll
        scrollbar={false}
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{
          // 整栏从根顶端起排，滚到头才会穿过悬浮导航/工具栏下方的玻璃；头部的「部位」随滚动淡出。
          paddingTop: narrow() ? NARROW_TOP_H + 2 : WIDE_TOOLBAR_H + 6,
          paddingBottom: narrow() ? BOTTOM_CLEAR_NARROW : 24,
          gap: 2,
          paddingLeft: narrow() ? 6 : 10,
          paddingRight: narrow() ? 6 : 10,
        }}
      >
        {/* macOS Source List 小节头 / iOS 分组小标题；留出栏宽对齐线。 */}
        <View
          style={{
            paddingLeft: narrow() ? 8 : 8,
            paddingRight: 8,
            paddingTop: 4,
            paddingBottom: 2,
          }}
        >
          <Text style={{ color: k().labels.secondary, fontSize: 11, fontWeight: "600" }}>部位</Text>
        </View>
        <Each of={v().parts} key={(part) => part.id}>
          {(part) => {
            const expandable = () => part().muscles.length > 0;
            return (
            <View class="flex-col">
              <View hitSlop={2} focusVisibleStyle={focusRing()}
                role="button"
                testID={`library-part-${part().id}`}
                accessibilityLabel={`部位 ${part().label}（${part().count}）`}
                accessibilityState={{
                  selected: part().id === v().partId,
                  expanded: expandable() ? isPartOpen(part().id) : undefined,
                }}
                onPress={() => togglePart(part().id)}
                class="flex-row items-center"
                hoverStyle={{ backgroundColor: c().fill3 }}
                style={{
                  height: narrow() ? 34 : 32,
                  gap: 4,
                  paddingLeft: 5,
                  paddingRight: 8,
                  borderRadius: 8,
                  // macOS Source List 选中：中性灰 r=8 填充，不叠白卡投影。
                  backgroundColor: part().id === v().partId ? c().fillSel : "transparent",
                }}
              >
                <View style={{ width: 12, alignItems: "center" }}>
                  <If when={expandable()}>
                    <Icon
                      name={isPartOpen(part().id) ? "chevD" : "chevR"}
                      size={10}
                      color={c().label3}
                    />
                  </If>
                </View>
                <Text
                  class="line-clamp-1"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: c().label1,
                    fontSize: 13,
                    fontWeight: part().id === v().partId ? "600" : "400",
                  }}
                >
                  {part().label}
                </Text>
                <Text style={{ color: c().label3, fontSize: 11 }}>{String(part().count)}</Text>
              </View>
              <If when={expandable() && isPartOpen(part().id)}>
                <View class="flex-col" style={{ gap: 2, marginTop: 2, marginBottom: 4 }}>
                  <Each of={muscleRows(part())} key={(muscle) => muscle.id ?? "all"}>
                    {(muscle) => {
                      const active = () =>
                        part().id === v().partId && muscle().id === v().muscleId;
                      // 「全部」只加粗不再铺第二层灰底，避免与父部位叠成两条灰块。
                      const solid = () => active() && muscle().id !== null;
                      return (
                      <View hitSlop={4} focusVisibleStyle={focusRing()}
                        role="button"
                        testID={`library-muscle-${muscle().id ?? "all"}`}
                        accessibilityLabel={`肌群 ${muscle().label}（${muscle().count}）`}
                        accessibilityState={{ selected: active() }}
                        onPress={() => {
                          if (v().query.trim().length > 0) {
                            v().onQueryChange?.("");
                          }
                          if (part().id !== v().partId) {
                            v().onSelectPart?.(part().id);
                          }
                          v().onSelectMuscle?.(muscle().id);
                        }}
                        class="flex-row items-center"
                        hoverStyle={{ backgroundColor: c().fill3 }}
                        style={{
                          height: narrow() ? 30 : 28,
                          gap: 4,
                          marginLeft: narrow() ? 8 : 22,
                          paddingLeft: narrow() ? 9 : 10,
                          paddingRight: 7,
                          borderRadius: 8,
                          backgroundColor: solid() ? c().fillSel : "transparent",
                        }}
                      >
                        <Text
                          class="line-clamp-1"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            color: active() ? c().label1 : c().label2,
                            fontSize: 12,
                            fontWeight: active() ? "600" : "400",
                          }}
                        >
                          {muscle().label}
                        </Text>
                        <Text style={{ color: c().label3, fontSize: 10.5 }}>{String(muscle().count)}</Text>
                      </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
            );
          }}
        </Each>
      </Scroll>
    </View>
  );

  /**
   * 窄屏底部动作工具栏（HIG《Tab bars》明确 tab bar 只做导航；这里是作用在当前视图上的
   * 动作，应按 toolbars 做）：两颗独立的液态玻璃控件悬浮在滚动内容上方——
   *   - 已选摘要胶囊（中性玻璃，打开已选抽屉）；
   *   - 主操作（`.prominent` 染色玻璃，唯一的主焦点）。
   * 两组之间留白，内容从两颗玻璃控件下面滚过并透出模糊。
   */
  const narrowBottomBar = (
    <View
      class="flex-row items-center"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 10,
        zIndex: 8,
        gap: 10,
        paddingLeft: 12,
        paddingRight: 12,
        pointerEvents: "none",
      }}
    >
      <GlassSurface
        kind="bar"
        sharedBackdrop
        captureGroup={LIBRARY_CAPTURE_GROUP}
        lightGroup="modal"
        role="button"
        testID="library-preview"
        accessibilityLabel={`${v().summaryLabel}，查看已选动作`}
        onPress={() => previewOpen.set(true)}
        class="flex-row items-center"
        style={{
          height: 48,
          borderRadius: 24,
          gap: 6,
          paddingLeft: 14,
          paddingRight: 12,
          flexShrink: 1,
          minWidth: 0,
          pointerEvents: "auto",
        }}
        focusVisibleStyle={focusRing()}
        hoverStyle={{ backgroundColor: c().iosSel }}
        activeStyle={{ transform: [{ scale: 0.97 }] }}
      >
        <Icon name="layers" size={15} color={k().labels.glassPrimary} />
        <Text
          class="line-clamp-1"
          style={{ color: k().labels.glassPrimary, fontSize: 14, fontWeight: "600" }}
        >
          {v().summaryLabel}
        </Text>
        <Icon name="chevU" size={11} color={k().labels.glassPrimary} />
      </GlassSurface>

      <View style={{ flex: 1 }} />

      <GlassProminentButton
        testID="library-primary"
        label={v().primaryLabel}
        disabled={v().primaryDisabled}
        onPress={() => v().onPrimary?.()}
        style={{ pointerEvents: "auto" }}
      />
    </View>
  );

  /**
   * 窄屏顶部滚动边缘渐隐（zIndex 5）：排在顶部共用采图提供者（zIndex 6）之下，
   * 让悬浮玻璃关闭键与搜索栏采到「滚动内容 + 柔边渐隐底色」；GradualBlur 自身会被
   * `Backdrop.java` 跳过（`onlyBlurs`），与主页面 `PageShell.NarrowTopEdge` 架构一致。
   */
  const narrowTopEdge = (
    <View
      testID="library-top-edge"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        height: NARROW_TOP_H,
        zIndex: 5,
        pointerEvents: "none",
      }}
    >
      <IosScrollEdgeEffect
        edge="top"
        mode="soft"
        height={NARROW_TOP_H}
        baseColor={canvasBg()}
        zIndex={0}
      />
      <GradualBlur
        position="top"
        height={NARROW_TOP_H - 4}
        strength={1.2}
        divCount={5}
        curve="ease-out"
        zIndex={1}
      />
    </View>
  );

  /**
   * 窄屏顶部悬浮导航控件（iOS 27 Liquid Glass，zIndex 6）：
   *   - 左侧 44×44 液态玻璃关闭圆键，右侧紧邻一颗 52pt 液态玻璃搜索胶囊；
   *   - DOM 排在 `library-capture-top` 之后，两颗玻璃控件共用顶栏一次背景采图。
   */
  const narrowTopControls = (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        height: NARROW_TOP_H,
        zIndex: 6,
        pointerEvents: "none",
      }}
    >
      <View
        class="flex-row items-center"
        style={{
          height: NARROW_SEARCH_H,
          marginTop: NARROW_SEARCH_TOP,
          paddingLeft: 12,
          paddingRight: 12,
          gap: 8,
        }}
      >
        <View style={{ width: 44, flexShrink: 0, pointerEvents: "auto" }}>{closeKey}</View>
        <View style={{ flex: 1, minWidth: 0, pointerEvents: "auto" }}>
          <IosSearchField
            testID="library-search"
            variant="glass"
            sharedBackdrop
            captureGroup={LIBRARY_CAPTURE_GROUP}
            height={NARROW_SEARCH_H}
            value={v().query}
            placeholder="输入动作名字搜索"
            accessibilityLabel="搜索动作"
            onChange={(value) => v().onQueryChange?.(value)}
            style={{ width: "100%" }}
          />
        </View>
      </View>
    </View>
  );

  /**
   * 宽屏统一工具栏（macOS 27 Unified Toolbar + Liquid Glass，高 52）：
   *   - leading：无边框关闭键 + 视图标题（macOS 工具栏项不带边框，与壳工具栏一致）；
   *   - trailing：已选摘要按钮 + 搜索框 + 唯一 `.prominent` 主操作。
   * 动作都在顶部工具栏，不再在底部重复一条大横条（HIG macOS：工具栏位于窗口顶部）。
   */
  const wideToolbar = (
    <GlassSurface
      kind="bar"
      sharedBackdrop
      captureGroup={LIBRARY_CAPTURE_GROUP}
      class="flex-row items-center"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        height: WIDE_TOOLBAR_H,
        zIndex: 6,
        borderRadius: 0,
        paddingLeft: 14,
        paddingRight: 12,
        gap: 8,
      }}
    >
      {wideCloseButton}
      <Text
        class="line-clamp-1"
        style={{ color: c().label1, fontSize: 15, fontWeight: "600", flexShrink: 1 }}
      >
        {v().title}
      </Text>

      <View style={{ flex: 1, minWidth: 8 }} />

      <View
        role="button"
        testID="library-preview"
        accessibilityLabel={`${v().summaryLabel}，查看已选动作`}
        onPress={() => previewOpen.set(true)}
        class="flex-row items-center"
        style={{
          height: 30,
          borderRadius: 6,
          gap: 5,
          paddingLeft: 8,
          paddingRight: 8,
          flexShrink: 0,
        }}
        hoverStyle={{ backgroundColor: c().fill4 }}
        activeStyle={{ backgroundColor: c().fill5 }}
        focusVisibleStyle={focusRing()}
      >
        <Icon name="layers" size={14} color={c().label1} />
        <Text style={{ color: c().label1, fontSize: 12, fontWeight: "500" }}>
          {v().summaryLabel}
        </Text>
        <Icon name="chevU" size={10} color={c().label2} />
      </View>

      <IosSearchField
        variant="filled"
        height={30}
        value={v().query}
        placeholder="输入动作名字搜索"
        accessibilityLabel="搜索动作"
        onChange={(value) => v().onQueryChange?.(value)}
        style={{ width: rootW() >= 1080 ? 240 : 160, flexShrink: 1, minWidth: 96 }}
      />

      <View
        role="button"
        testID="library-primary"
        accessibilityLabel={v().primaryLabel}
        accessibilityState={{ disabled: v().primaryDisabled }}
        disabled={v().primaryDisabled}
        onPress={() => v().onPrimary?.()}
        class="items-center justify-center"
        style={{
          height: 30,
          minWidth: 84,
          borderRadius: 8,
          paddingLeft: 12,
          paddingRight: 12,
          // 禁用态用中性半透明玻璃填充（工具栏本身是玻璃面），不是裸透明。
          backgroundColor: v().primaryDisabled ? k().fills.secondary : c().accent,
          flexShrink: 0,
        }}
        hoverStyle={v().primaryDisabled ? undefined : { filter: "brightness(0.9)" }}
        activeStyle={v().primaryDisabled ? undefined : { opacity: 0.86 }}
        focusVisibleStyle={focusRing()}
      >
        <Text
          style={{
            color: v().primaryDisabled ? c().label3 : c().accentContrast,
            fontSize: 13,
            fontWeight: "600",
          }}
        >
          {v().primaryLabel}
        </Text>
      </View>
    </GlassSurface>
  );

  return (
    <View
      class="flex-col"
      accessibilityLabel="动作库"
      onLayout={(event) => {
        const next = event.bounds.size.width;
        if (next > 0 && Math.abs(next - rootW()) > 0.5) {
          rootW.set(next);
        }
      }}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 7,
        backgroundColor: canvasBg(),
      }}
    >
      {/* 主体撑满整屏：窄屏内容从悬浮顶栏/底栏下面穿过；宽屏侧栏也从玻璃工具栏下面穿过。 */}
      <View class="flex-row" style={{ flex: 1, minHeight: 0 }}>
        {sidebar}
        {content}
      </View>

      {narrow() ? narrowTopEdge : null}

      {/*
        Android 窄屏：顶部共用采图提供者（DOM 与 zIndex 都在内容与渐隐之后、顶部玻璃控件之前），
        让关闭键与搜索框（以及 720–820pt 宽工具栏）共用一次背景采图（docs/performance.md §17）。
      */}
      <GlassCaptureStrip
        testID="library-capture-top"
        captureGroup={LIBRARY_CAPTURE_GROUP}
        style={{
          top: 0,
          left: 0,
          right: 0,
          height: (narrow() ? NARROW_TOP_H : WIDE_TOOLBAR_H) + 8,
          zIndex: 6,
        }}
      />

      {narrow() ? narrowTopControls : null}
      {narrow() ? null : wideToolbar}

      {/*
        Android 窄屏：底部共用采图提供者（位于底部操作条与右下角器械分组跳转条之前），
        让「已选动作胶囊 / 主操作按钮 / 器械分组跳转胶囊」3 颗玻璃控件共用一次背景采图。
      */}
      <GlassCaptureStrip
        testID="library-capture-bottom"
        enabled={narrow()}
        captureGroup={LIBRARY_CAPTURE_GROUP}
        style={{
          left: 0,
          right: 0,
          bottom: 0,
          height:
            jumpTabs().length > 1
              ? NARROW_BOTTOM_CAPTURE_WITH_JUMP_H
              : NARROW_BOTTOM_CAPTURE_BAR_ONLY_H,
          zIndex: 8,
        }}
      />

      {narrow() ? narrowBottomBar : null}
      <If when={narrow() && jumpTabs().length > 1}>
        <LibraryJumpBar
          narrow
          items={jumpTabs()}
          activeId={activeJump()}
          width={jumpBarW()}
          onSelect={jumpToGroup}
        />
      </If>

      <IosSheet
        open={previewOpen()}
        narrow={narrow()}
        placement="bottom"
        respectSafeArea={false}
        desktopMaxWidth={560}
        popupStyle={{ maxHeight: "80%" }}
        title={`已选动作（${v().selected.length}）`}
        closeTestID="library-preview-close"
        closeLabel="关闭已选动作"
        accessibilityLabel="已选动作"
        onClose={closePreview}
      >
        <Scroll
          style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}
          contentStyle={{ gap: 8, paddingLeft: 16, paddingRight: 16, paddingBottom: 16 }}
        >
          <If when={v().selected.length === 0}>
            <Text style={{ color: c().label3, fontSize: 14, paddingTop: 8, paddingBottom: 12, textAlign: "center" }}>
              还没选动作，点卡片上的加号添加。
            </Text>
          </If>
          <Each of={v().selected} key={(item) => item.id}>
            {(item) => (
              <SelectedRow
                item={item()}
                mediaReady={v().mediaReady}
                onToggle={v().onToggle}
                onOpenDetail={v().onOpenDetail}
              />
            )}
          </Each>
        </Scroll>
      </IosSheet>
    </View>
  );
}
