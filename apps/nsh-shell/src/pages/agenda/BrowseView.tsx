// 浏览：以今天为锚点的连续日程流。
//
// 打开之后列表顶部第一个就是今天：往上滑是历史，往下滑是未来。日期序列一次给到
// 前后一年，但只有视口附近的行会被建出来（`List` 原生虚拟化 + 单元格复用）——
// 两年 × 每天若干条并不需要同时存在于视图树里。
//
// 右下角的时间跳转器按「周」前后跳：`<` / `>` 是上一周 / 下一周，`今天` 回到今天；
// 标签写出当前可见那一周的日期范围，跨月时才把第二个月的月份也写出来。

import { Text, View, computed, effect, reduceMotion, signal } from "nsh";
import type { ViewToken } from "nsh";
import { RubberBandList, type RubberBandListHandle } from "../../components/RubberBandList.tsx";
import { addDays, startOfWeek } from "../../agenda/model";
import { GlassCaptureStrip } from "../../components/GlassCaptureProvider";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import { focusRing, METRICS, palette, sourceColor, withAlpha } from "../../theme";
import { readableOn } from "../../lib/contrast";
import { glass } from "../../lib/glassRuntime";
import { MONO_FONT } from "./shared";
import type {
  AgendaBrowseDayView,
  AgendaBrowsePeriod,
  AgendaItemView,
} from "./types";

/** 窄屏浏览页右下角时间跳转器的独立共享背景采图分组（2 颗玻璃胶囊共用 1 次 0.25× 采图）。 */
const BROWSE_JUMPER_CAPTURE_GROUP = "agenda-browse-jumper";

export interface BrowseViewProps {
  readonly browse: AgendaBrowsePeriod;
  readonly narrow: boolean;
  /** 搜索词：只留下命中的日期（条目 / 日期 / 星期任一命中即可）。 */
  readonly query?: string;
  /** 右侧主视图正在看的那一天：在列表里高亮出来。 */
  readonly selectedDateKey?: string;
  /** 底部悬浮层盖住的高度：时间跳转器与列表尾部按它让位。 */
  readonly bottomInset?: number;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}

function dayTitle(dateKey: string): string {
  return `${Number(dateKey.slice(5, 7))}月${Number(dateKey.slice(8, 10))}日`;
}

/** 日期键 → 「2027年1月3日」：跨年的那一端要把年份写出来。 */
function yearTitle(dateKey: string): string {
  return `${dateKey.slice(0, 4)}年${dayTitle(dateKey)}`;
}

function dayMatches(day: AgendaBrowseDayView, needle: string): boolean {
  if (`${dayTitle(day.dateKey)}${day.caption}`.toLowerCase().includes(needle)) {
    return true;
  }
  return [...day.allDay, ...day.items].some((item) =>
    `${item.title}${item.sourceLabel}`.toLowerCase().includes(needle),
  );
}

/** 日程流里的一行：时间 · 来源色条 · 标题 · 来源。 */
function BrowseRow(props: {
  readonly item: () => AgendaItemView;
  readonly narrow: boolean;
  readonly onPress: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const item = () => props.item();
  const tint = () => sourceColor(item().sourceId, c());
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={`${item().title} ${item().startLabel} 到 ${item().endLabel}`}
      onPress={() => props.onPress(item().id, item().dateKey)}
      class="flex-row items-center"
      style={{
        gap: 6,
        paddingTop: props.narrow ? 7 : 5,
        paddingBottom: props.narrow ? 7 : 5,
        // 行首不再内缩：一天卡片里的日期头、时间、标题都从卡片自己的内边线（10）起排，
        // 否则同一张卡里「12月14日」与下面的时间会差 4px。
        paddingLeft: 0,
        paddingRight: 0,
        borderRadius: 8,
        minWidth: 0,
      }}
      hoverStyle={props.narrow ? undefined : { backgroundColor: c().fill3 }}
    >
      <Text
        style={{
          width: props.narrow ? 44 : 40,
          flexShrink: 0,
          color: c().label2,
          fontSize: props.narrow ? 11 : 10,
          fontVariant: ["tabular-nums"],
        }}
      >
        {item().allDay ? "全天" : item().startLabel}
      </Text>
      <View
        style={{
          width: 3,
          alignSelf: "stretch",
          flexShrink: 0,
          marginRight: 2,
          borderRadius: 2,
          backgroundColor: tint(),
        }}
      />
      <Text
        class="truncate"
        style={{ color: c().label1, fontSize: props.narrow ? 13.5 : 12.5, minWidth: 0, flexGrow: 1 }}
      >
        {item().title}
      </Text>
      <If when={item().status === "proposed"}>
        <View style={{ paddingLeft: 5, paddingRight: 5, borderRadius: 4, backgroundColor: tint() }}>
          <Text style={{ color: readableOn(tint()), fontSize: 9, fontWeight: 600 }}>建议</Text>
        </View>
      </If>
      <Text style={{ color: c().label2, fontSize: props.narrow ? 10.5 : 10, flexShrink: 0 }}>
        {item().sourceLabel}
      </Text>
    </View>
  );
}

/** 一天的卡片：日期头 + 条目；没有安排时留一行「没有安排」，日期链不断。 */
function DayCard(props: {
  readonly day: () => AgendaBrowseDayView;
  readonly narrow: boolean;
  readonly selected: boolean;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const day = () => props.day();
  const rows = computed(() => [...day().allDay, ...day().items]);
  return (
    <View
      class="flex-col"
      testID={`agenda-browse-day-${day().dateKey}`}
      style={{
        borderRadius: props.narrow ? 16 : 14,
        // 窄屏是玻璃卡（跟着档位走），宽屏是内容层的「纸」：不透明、无滤镜。
        ...(props.narrow ? glass("panel") : { backgroundColor: c().panelBg }),
        boxShadow: props.narrow ? c().hairlineShadow : `0 0 0 0.5px ${c().separator}`,
        overflow: "hidden",
      }}
    >
      <View
        class="flex-row items-baseline"
        style={{
          gap: 7,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: props.narrow ? 10 : 9,
          paddingBottom: props.narrow ? 7 : 6,
          borderBottomWidth: 1,
          borderBottomColor: c().separator,
          backgroundColor: props.selected
            ? c().accentSoft
            : day().today
              ? withAlpha(c().accent, 0.07)
              : c().fill1,
        }}
      >
        <Text
          style={{
            color: c().label1,
            fontSize: props.narrow ? 14 : 13,
            fontWeight: 600,
            fontVariant: ["tabular-nums"],
          }}
        >
          {dayTitle(day().dateKey)}
        </Text>
        <Text style={{ color: c().label2, fontSize: props.narrow ? 11.5 : 11 }}>
          {`${day().caption}${day().today ? " · 今天" : ""}`}
        </Text>
        <Text style={{ marginLeft: "auto", color: c().label2, fontSize: 10 }}>{`${day().count} 项`}</Text>
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={`打开 ${dayTitle(day().dateKey)}`}
          onPress={() => props.onOpenDay(day().dateKey)}
          style={{
            paddingLeft: 8,
            paddingRight: 8,
            paddingTop: 2,
            paddingBottom: 2,
            borderRadius: 10,
            backgroundColor: c().fill3,
          }}
          hoverStyle={{ backgroundColor: c().fill4 }}
        >
          <Text style={{ color: c().label1, fontSize: 10 }}>打开</Text>
        </View>
      </View>

      <View
        class="flex-col"
        style={{
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: props.narrow ? 6 : 5,
          paddingBottom: props.narrow ? 7 : 6,
        }}
      >
        {/* 用位置复用 `<Each>` 代替 `.map()`：RubberBandList 回收日期卡时就地复用已有行视图，
            不再每划过一天就销毁并重建上百个原生 View 与 StaticLayout。 */}
        <If
          when={rows().length > 0}
          else={
            <Text
              style={{
                color: c().label3,
                fontSize: props.narrow ? 12.5 : 12,
                paddingTop: 6,
                paddingBottom: 6,
                paddingLeft: 4,
              }}
            >
              没有安排
            </Text>
          }
        >
          <Each of={rows()}>
            {(item) => (
              <BrowseRow item={item} narrow={props.narrow} onPress={props.onSelectItem} />
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}

/** 跳转器里的圆形键（`<` / `>`）；窄屏给 40pt 的点击区，拇指要点得中。 */
function JumpKey(props: {
  readonly icon: "chevL" | "chevR";
  readonly label: string;
  readonly onPress: () => void;
  readonly size: number;
}) {
  const c = () => palette();
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      class="items-center justify-center"
      style={{ width: props.size, height: props.size, flexShrink: 0, borderRadius: props.size / 2 }}
      hoverStyle={{ backgroundColor: c().iosSel }}
    >
      <Icon
        name={props.icon}
        size={Math.round(props.size * 0.5)}
        color={c().label1}
        strokeWidth={2}
      />
    </View>
  );
}

/**
 * 时间跳转器：`< 12月13日~19日 >` + `今天`。
 *
 * 桌面端放在浏览标题那一行的最右边（不压列表）；窄屏绝对定位在右下角，尺寸整体放大
 * ——手机上 26pt 的键按不准，40pt 才是可点的下限。
 */
function JumperBody(props: {
  readonly label: string;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onToday: () => void;
  readonly narrow: boolean;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
}) {
  const c = () => palette();
  const height = (): number => (props.narrow ? 40 : 26);
  const fontSize = (): number => (props.narrow ? 13 : 11);
  return (
    <View testID="agenda-browse-jumper" class="flex-row items-center" style={{ gap: props.narrow ? 8 : 6 }}>
      <GlassSurface
        kind="bar"
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        class="flex-row items-center"
        role="group"
        accessibilityLabel="按周跳转"
        style={{
          height: height(),
          flexShrink: 0,
          gap: 2,
          paddingLeft: props.narrow ? 0 : 1,
          paddingRight: props.narrow ? 0 : 1,
          borderRadius: height() / 2,
        }}
      >
        <JumpKey icon="chevL" label="上一周" onPress={props.onPrev} size={height()} />
        <Text
          style={{
            color: c().label1,
            fontSize: fontSize(),
            fontFamily: MONO_FONT,
            fontVariant: ["tabular-nums"],
            paddingLeft: 2,
            paddingRight: 2,
          }}
        >
          {props.label}
        </Text>
        <JumpKey icon="chevR" label="下一周" onPress={props.onNext} size={height()} />
      </GlassSurface>

      <GlassSurface focusVisibleStyle={focusRing()}
        kind="bar"
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        role="button"
        accessibilityLabel="回到今天"
        onPress={props.onToday}
        class="items-center justify-center"
        style={{
          height: height(),
          flexShrink: 0,
          paddingLeft: props.narrow ? 16 : 8,
          paddingRight: props.narrow ? 16 : 8,
          borderRadius: height() / 2,
        }}
        hoverStyle={{ backgroundColor: c().iosSel }}
      >
        <Text style={{ color: c().iosAccent, fontSize: fontSize(), fontWeight: 600 }}>今天</Text>
      </GlassSurface>
    </View>
  );
}

/** 桌面左二栏要的浏览数据。传访问器而不是值：列只创建一次，值随状态更新。 */
export interface BrowsePaneSource {
  readonly browse: AgendaBrowsePeriod;
  readonly query?: string;
  readonly selectedDateKey: string;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}

/** 桌面左二栏：浏览列自带列背景与右分隔线，直接替掉原来的清单列。 */
export function BrowsePane(props: { readonly source: () => BrowsePaneSource }) {
  const c = () => palette();
  const s = () => props.source();
  return (
    <View
      class="flex-col"
      accessibilityLabel="浏览"
      style={{
        width: METRICS.listW,
        minHeight: 0,
        backgroundColor: c().listBg,
        borderRightWidth: 1,
        borderRightColor: c().separator,
      }}
    >
      <BrowseView
        browse={s().browse}
        query={s().query}
        selectedDateKey={s().selectedDateKey}
        onOpenDay={(dateKey) => s().onOpenDay(dateKey)}
        onSelectItem={(id, dateKey) => s().onSelectItem(id, dateKey)}
        narrow={false}
      />
    </View>
  );
}

export function BrowseView(props: BrowseViewProps) {
  const c = () => palette();
  const listRef = signal<RubberBandListHandle | null>(null);

  /**
   * 日期轴：只有日期字符串。
   *
   * 整段历史不预先展开成卡片——`dayOf` 只为视口附近的行调用，投影结果按日期缓存；
   * 滚过去的日子留在缓存里，回头再看不用重算。
   */
  const keys = computed<readonly string[]>(() => {
    const axis: string[] = [];
    const end = props.browse.endKey;
    for (let key = props.browse.startKey; key <= end; key = addDays(key, 1)) axis.push(key);
    return axis;
  });

  let cacheOwner: AgendaBrowsePeriod = props.browse;
  let cache = new Map<string, AgendaBrowseDayView>();
  const dayFor = (dateKey: string): AgendaBrowseDayView => {
    if (cacheOwner !== props.browse) {
      cacheOwner = props.browse;
      cache = new Map();
    }
    const hit = cache.get(dateKey);
    if (hit !== undefined) return hit;
    const day = props.browse.dayOf(dateKey);
    cache.set(dateKey, day);
    return day;
  };

  /** 搜索词命中哪些日期（只在有搜索词时扫一遍；其余时候直接就是日期轴）。 */
  const rows = computed<readonly string[]>(() => {
    const needle = (props.query ?? "").trim().toLowerCase();
    if (needle.length === 0) return keys();
    return keys().filter((dateKey) => dayMatches(dayFor(dateKey), needle));
  });

  const indexForDate = (dateKey: string): number => {
    const list = rows();
    if (list.length === 0) return 0;
    let low = 0;
    let high = list.length - 1;
    let found = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (list[middle] <= dateKey) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found;
  };

  const weekForIndex = (index: number): string => {
    const list = rows();
    if (list.length === 0) return startOfWeek(props.browse.dateKey, true);
    return startOfWeek(list[Math.min(Math.max(index, 0), list.length - 1)], true);
  };

  /**
   * 打开时的置顶行：今天（有搜索词时是第一个结果）。
   *
   * 只在挂载时读一次——之后滚动位置归列表自己管，选中条目、打开面板都不该把用户
   * 从历史里拽回今天。
   */
  const startIndex = (() => {
    if ((props.query ?? "").trim().length > 0) return 0;
    const index = props.browse.startKey <= props.browse.dateKey
      ? indexForDate(props.browse.dateKey)
      : 0;
    return Math.max(0, index);
  })();

  /**
   * 仅按「周起点」写信号，不按逐天 `topIndex` 写信号：
   * 跳转器只展示周范围，滚动跨天但未跨周时不触发任何 JS→原生文本重排与提交。
   */
  const activeWeekStart = signal<string>(weekForIndex(startIndex));
  const syncWeekForIndex = (index: number): void => {
    const next = weekForIndex(index);
    if (next !== activeWeekStart()) activeWeekStart.set(next);
  };

  /** 打开时把今天顶到视口顶端：需要的话补跳，最多三次。 */
  let alignTarget: number | null = startIndex;
  let alignTries = 0;

  /** `12月13日~19日`：同一月只写一次月份，跨月 / 跨年才把右边写全。 */
  const rangeLabel = (): string => {
    const startKey = activeWeekStart();
    const endKey = addDays(startKey, 6);
    const left = dayTitle(startKey);
    if (startKey.slice(0, 7) === endKey.slice(0, 7)) {
      return `${left}~${Number(endKey.slice(8, 10))}日`;
    }
    const right = endKey.slice(0, 4) === startKey.slice(0, 4) ? dayTitle(endKey) : yearTitle(endKey);
    return `${left}~${right}`;
  };

  const jumpTo = (dateKey: string): void => {
    if (rows().length === 0) return;
    const index = indexForDate(dateKey);
    alignTarget = null;
    syncWeekForIndex(index);
    // 减弱动态效果：跳转直接落位，不做长距离滚动动画。
    listRef()?.scrollToIndex({ index, viewPosition: 0, animated: !reduceMotion() });
  };
  const stepWeek = (direction: -1 | 1): void => jumpTo(addDays(activeWeekStart(), direction * 7));

  /**
   * 搜索词一变就回到结果顶部（清空则回到今天）。
   *
   * 列表不会因为 `each` 变了而自己重排滚动位置：不显式跳一下就会出现
   * 「搜到 3 条，但视口还停在一个空日期上」。
   */
  const searchKey = signal((props.query ?? "").trim());
  effect(() => {
    const key = (props.query ?? "").trim();
    if (key === searchKey()) return;
    searchKey.set(key);
    jumpTo(key.length === 0 ? props.browse.dateKey : rows()[0] ?? props.browse.dateKey);
  });

  /**
   * 视口里第一条可见行 = 跳转器说的「这一周」；打开时把今天顶到视口顶端的补跳也在这里。
   *
   * `initialScrollIndex` 用的是 `estimatedItemSize`：真实卡片一天好几条，比估算高，
   * 列表在不认识这段内容时会落得偏上几行。等旁边的行量出来再补跳一次，通常就中；
   * 用户一旦自己滚动或按了跳转器，就立刻收手（`alignTarget` 置空）。
   */
  const onViewable = (info: { viewableItems: ViewToken<string>[] }): void => {
    let first = Number.POSITIVE_INFINITY;
    for (const token of info.viewableItems) {
      if (token.isViewable && token.index < first) first = token.index;
    }
    if (first === Number.POSITIVE_INFINITY) return;
    syncWeekForIndex(first);

    const wanted = alignTarget;
    if (wanted === null) return;
    if (first === wanted || alignTries >= 3) {
      alignTarget = null;
      return;
    }
    alignTries += 1;
    // 先让原生列表把这一带的行量出来，再补一次；不做动画，免得来回晃。
    setTimeout(() => {
      listRef()?.scrollToIndex({ index: wanted, viewPosition: 0, animated: false });
    }, 80);
  };

  const inset = (): number => props.bottomInset ?? (props.narrow ? 16 : 12);

  return (
    <View class="flex-col" style={{ flexGrow: 1, minHeight: 0, position: "relative" }}>
      {props.narrow ? null : (
        <View
          class="flex-row items-center"
          style={{
            height: METRICS.headH,
            flexShrink: 0,
            gap: 8,
            paddingLeft: 12,
            paddingRight: 8,
            borderBottomWidth: 1,
            borderBottomColor: c().separator,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>浏览</Text>
          <View style={{ flexGrow: 1, minWidth: 0 }} />
          {/* 桌面端：跳转器在标题行右边，不压在列表上。 */}
          <JumperBody
            label={rangeLabel()}
            onPrev={() => stepWeek(-1)}
            onNext={() => stepWeek(1)}
            onToday={() => jumpTo(props.browse.dateKey)}
            narrow={false}
          />
        </View>
      )}

      <RubberBandList
        testID="agenda-browse-list"
        style={{ flexGrow: 1, minHeight: 0 }}
        contentStyle={{
          paddingLeft: props.narrow ? 12 : 10,
          paddingRight: props.narrow ? 12 : 10,
          paddingTop: props.narrow ? 4 : 8,
          // 尾部让出跳转器的高度：最后一天不该被它压住。
          paddingBottom: inset() + (props.narrow ? 64 : 52),
          gap: props.narrow ? 10 : 8,
        }}
        each={rows()}
        keyExtractor={(dateKey) => dateKey}
        estimatedItemSize={props.narrow ? 150 : 132}
        initialScrollIndex={startIndex}
        // 状态由内容与跳转器说话，不靠滚动条。
        scrollbar={false}
        viewabilityConfig={{ itemVisibleThreshold: 0.25 }}
        onViewableItemsChange={onViewable}
        scrollRef={(handle) => listRef.set(handle)}
      >
        {(dateKey) => (
          <DayCard
            day={() => dayFor(dateKey())}
            narrow={props.narrow}
            selected={props.selectedDateKey === dateKey()}
            onOpenDay={props.onOpenDay}
            onSelectItem={props.onSelectItem}
          />
        )}
      </RubberBandList>

      {/* Android 窄屏高画质：右下角「周范围 + 今天」2 颗液态玻璃胶囊共用 1 次 0.25× 背景采图。 */}
      <GlassCaptureStrip
        testID="agenda-browse-capture-jumper"
        enabled={props.narrow}
        captureGroup={BROWSE_JUMPER_CAPTURE_GROUP}
        style={{
          left: 0,
          right: 0,
          bottom: Math.max(0, inset() - 6),
          height: 52,
          zIndex: 6,
        }}
      />

      {props.narrow ? (
        <View
          style={{
            position: "absolute",
            right: 12,
            bottom: inset(),
            zIndex: 6,
            pointerEvents: "box-none",
          }}
        >
          {/* 窄屏：拇指够得到的右下角，40pt 键。 */}
          <JumperBody
            label={rangeLabel()}
            onPrev={() => stepWeek(-1)}
            onNext={() => stepWeek(1)}
            onToday={() => jumpTo(props.browse.dateKey)}
            narrow={true}
            sharedBackdrop={true}
            captureGroup={BROWSE_JUMPER_CAPTURE_GROUP}
          />
        </View>
      ) : null}
    </View>
  );
}
