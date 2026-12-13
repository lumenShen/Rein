// 动作库：选动作的那一屏。
//
// 版式照用户给的参考图：顶栏（关闭 · 搜索 · 标题）→ 左侧「部位 → 肌群」折叠树 +
// 右侧内容（页签 · 计数 · 已选块 · 按器械分组的卡片）→ 底部主按钮。
//
// 左栏为什么是树而不是「部位横排 + 当前部位的肌群」：那样默认落在胸部时，左栏只看得见
// 胸大肌与前锯肌，其余 17 个肌群要先把横排往右滑才看得到，像「数据缺了一大半」。
// 现在部位是文件夹（带条数），点开才列出该部位下的肌群，一屏能扫到 10 个部位。
//
// 与参考图的两处有意不同：
//   - 页签是「全部动作 / 已选」，不是「精选动作 / 常用动作」：v3 没有动作级的使用
//     记录，编一个「精选」出来只是把排序偏好伪装成数据。
//   - 没有「临时超级组」：超级组是另一套训练结构，这一轮没有做。
//
// 页面只做展示与上抛：筛选、分组、搜索都在 `src/data/exerciseLibrary.ts`，
// 视图模型由 `src/demo/session.ts` 投出来。组件体只跑一次，所有数据通过 `view()`
// 在属性表达式里读（原因见 `docs/design/workout-immersive.md` §7.1）。
//
// 交互（2026-12 那轮）：
//   - **整张卡都是「看要点」**（`library-points-<id>`），只有右下角的加号例外；加号的
//     视觉还是 30pt 的圆，按压区放大到 44pt。
//   - **动画只在视口里播**：`List` 的 `onViewableItemsChange` 报上来的行才把 GIF 挂上
//     去（其余显示 180×180 的静帧），并顺手预取，见 §5.2 与 `docs/performance.md` §14。

import { Input } from "nsh/base";
import { List, Scroll, Text, View, computed, effect, signal } from "nsh";
import type { TextStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { prefetchExerciseMedia } from "../../lib/exerciseMedia";
import { palette } from "../../theme";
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
}

export interface LibrarySectionView {
  readonly id: string;
  readonly title: string;
  /** 每行两张卡片 */
  readonly rows: readonly (readonly LibraryCardView[])[];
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

export interface LibraryTabView {
  readonly id: "all" | "chosen";
  readonly label: string;
  readonly count: number;
}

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
  readonly tabs: readonly LibraryTabView[];
  readonly tabId: "all" | "chosen";
  readonly onSelectTab?: (id: "all" | "chosen") => void;
  /** `胸部 · 5 个动作` */
  readonly countLabel: string;
  /** 已选块（只在「全部动作」页签下画） */
  readonly featuredTitle: string;
  readonly featured: readonly (readonly LibraryCardView[])[];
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

/** 卡片区的一行：器械分组标题，或一行两张卡片。 */
type LibraryRow =
  | { readonly kind: "section"; readonly id: string; readonly title: string }
  | { readonly kind: "cards"; readonly id: string; readonly items: readonly LibraryCardView[] };

/**
 * 把「按器械分组的卡片」拍平成列表项。
 *
 * `List` 是原生虚拟化 + 单元格复用：只有视口附近的几行存在。分组标题也作为一项，
 * 用 `stickyHeaderIndices` 粘在顶上——这样 163 张卡片不再一次性参与布局。
 */
function flattenSections(sections: readonly LibrarySectionView[]): LibraryRow[] {
  const rows: LibraryRow[] = [];
  for (const section of sections) {
    rows.push({ kind: "section", id: `s:${section.id}`, title: section.title });
    section.rows.forEach((items, index) => {
      rows.push({ kind: "cards", id: `c:${section.id}:${index}`, items });
    });
  }
  return rows;
}

const SIDEBAR_W = 112;
const MEDIA_H = 108;
/** 加号的按压区（pt）：视觉是 30pt 的圆，命中区大一圈。 */
const ADD_HIT = 44;
const ADD_DOT = 30;
/** 收藏块里那条横条的加号：同样放大一圈。 */
const FEATURED_ADD_HIT = 40;
const FEATURED_ADD_DOT = 28;

function searchInputStyle(): TextStyle {
  const c = palette();
  return {
    height: 36,
    fontSize: 14,
    color: c.label1,
    backgroundColor: "transparent",
  };
}

interface CardProps {
  readonly item: LibraryCardView;
  readonly mediaReady: boolean;
  /** 这一行在视口里：动画才挂上去播（懒加载，见文件头） */
  readonly animate: boolean;
  readonly context?: "session" | "course";
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

/**
 * 网格里的一张卡片：媒体 + 名称 + 「查看要点」+ 加号。
 *
 * **整张卡都是「看要点」的按钮**（`library-points-<id>`）：缩略图、名字、那句「查看要点」
 * 都是同一件事，只有右下角那个加号例外——它是「选中 / 取消选中」。之前把「查看」做成
 * 一条小胶囊、加号做成 30pt 的小圆，用户点卡片中间（最常见的动作）时什么都不发生，
 * 只能去戳那条窄胶囊。
 */
function Card(props: CardProps) {
  const c = () => palette();
  const item = () => props.item;
  return (
    <View
      role="button"
      testID={`library-points-${item().id}`}
      accessibilityLabel={`查看 ${item().name} 的要点`}
      accessibilityHint="打开动作讲解"
      onPress={() => props.onOpenDetail?.(item().id)}
      class="flex-col"
      activeStyle={{ opacity: 0.72 }}
      style={{
        borderRadius: 14,
        backgroundColor: c().winBg,
        // 卡片本身不裁剪、不投影：`overflow: hidden` 会为每张卡多一层合成层，
        // boxShadow 每帧都要重画；真机上这两个加起来就吃掉几毫秒（见 docs/performance.md）。
        // 圆角靠子元素自己的半径——媒体块自己在上面裁一次就够了。
        borderWidth: 0.5,
        borderColor: c().separator,
      }}
    >
      <View
        style={{
          height: MEDIA_H,
          borderTopLeftRadius: 14,
          borderTopRightRadius: 14,
          overflow: "hidden",
        }}
      >
        <ExerciseMedia
          src={item().gifUrl}
          poster={item().imageUrl}
          play={props.animate}
          ready={props.mediaReady}
          height={MEDIA_H}
        />
        <Text
          style={{
            position: "absolute",
            right: 8,
            top: 6,
            color: c().label3,
            fontSize: 11,
          }}
        >
          {item().prescription}
        </Text>
      </View>

      <View class="flex-col" style={{ padding: 10, gap: 8 }}>
        <View class="flex-col" style={{ gap: 1 }}>
          <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
            {item().name}
          </Text>
          {/* 库里 49 组中文名重复（103 条），只给中文名分不出谁是谁；英文原名是上游唯一的。 */}
          <If when={item().nameEn.length > 0}>
            <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 11 }}>
              {item().nameEn}
            </Text>
          </If>
        </View>
        <View class="flex-row items-center" style={{ gap: 6 }}>
          {/* 这句话只是说明「点这张卡会发生什么」：整张卡都是它的按钮，它自己不收按压。 */}
          <View
            class="items-center justify-center"
            style={{ flex: 1, height: 34, borderRadius: 9, backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label2, fontSize: 12 }}>查看要点</Text>
          </View>
          {/*
            加号：视觉还是 30pt 的圆，但外面套一层 44pt 的按压区。
            原来按钮本身就是那个 30pt 的圆，拇指按不中就成了「点下去没反应」——这是
            列表里最高频的一个动作，命中区必须比图形大一圈。
          */}
          <View
            role="button"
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
                backgroundColor: item().chosen ? c().accent : c().fill3,
                opacity: item().locked ? 0.45 : 1,
              }}
            >
              <Icon
                name={item().chosen ? "check" : "plus"}
                size={14}
                color={item().chosen ? c().accentContrast : c().label1}
                strokeWidth={2.2}
              />
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

interface FeaturedProps {
  readonly item: LibraryCardView;
  readonly mediaReady: boolean;
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

/** 已选块里的一条：横向的「缩略图 + 名称 + 器械」+ 加号。整条也是「看要点」。 */
function FeaturedItem(props: FeaturedProps) {
  const c = () => palette();
  const item = () => props.item;
  return (
    <View
      role="button"
      testID={`library-featured-open-${item().id}`}
      accessibilityLabel={`查看 ${item().name} 的要点`}
      onPress={() => props.onOpenDetail?.(item().id)}
      class="flex-row items-center"
      activeStyle={{ opacity: 0.72 }}
      style={{ flex: 1, gap: 8, minWidth: 0 }}
    >
      <View style={{ width: 56, height: 56, borderRadius: 10, overflow: "hidden" }}>
        <ExerciseMedia src={item().imageUrl} ready={props.mediaReady} height={56} />
      </View>
      <View class="flex-col" style={{ flex: 1, gap: 2, minWidth: 0 }}>
        <Text class="line-clamp-1" style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>
          {item().name}
        </Text>
        <Text class="line-clamp-1" style={{ color: c().label3, fontSize: 11 }}>
          {item().meta}
        </Text>
      </View>
      {/* 与卡片上的加号同一套：28pt 的圆，外面 40pt 的按压区。 */}
      <View
        role="button"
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
            backgroundColor: item().chosen ? c().accent : c().fill3,
            opacity: item().locked ? 0.45 : 1,
          }}
        >
          <Icon
            name={item().chosen ? "check" : "plus"}
            size={13}
            color={item().chosen ? c().accentContrast : c().label1}
            strokeWidth={2.2}
          />
        </View>
      </View>
    </View>
  );
}

export function ExerciseLibraryView(props: ExerciseLibraryViewComponentProps) {
  const c = () => palette();
  const v = () => props.view();

  // 左栏是折叠树："部位 → 肌群"。展开状态是纯界面状态，不进 DemoState——
  // 关掉动作库再打开，用户展开过哪几个部位应该还在。
  const openParts = signal<readonly string[]>([props.view().partId]);
  effect(() => {
    const selected = v().partId;
    if (!openParts().includes(selected)) {
      openParts.set([...openParts(), selected]);
    }
  });
  const isPartOpen = (id: string): boolean => openParts().includes(id);
  /** 点部位 = 展开并切到它；再点一次收起（内容仍是它，不强制换选中项）。 */
  const togglePart = (id: string): void => {
    if (isPartOpen(id)) {
      openParts.set(openParts().filter((item) => item !== id));
      return;
    }
    openParts.set([...openParts(), id]);
    if (id !== v().partId) {
      v().onSelectPart?.(id);
    }
  };
  /** 子项："全部" + 这个部位下的肌群。 */
  const muscleRows = (part: LibraryPartView): readonly LibraryMuscleView[] => [
    { id: null, label: "全部", count: part.count },
    ...part.muscles,
  ];

  // 内容列必须直接写在返回树里：包成 getter 的话，状态机每秒 tick 都会重建这个 Scroll，
  // 滚动位置会被重置。
  // 卡片区是 `List`：原生虚拟化 + 单元格复用，只有视口附近的几行存在。之前是
  // `Scroll` + `Each(sections)`，163 张卡片每帧都要整份布局，真机上滚动只有 ~31 fps
  // （见 `docs/performance.md`「动作库滚动」）。分组标题作为列表项 + 粘顶。
  //
  // `computed` 而不是普通函数：拍平与「哪些行是分组标题」原来各算一遍、而且每被属性
  // 表达式读一次就重算一次。163 张卡按筛选变化重排一次就够，滚动时不该再算。
  const rows = computed<readonly LibraryRow[]>(() => flattenSections(v().sections));
  const sticky = computed<number[]>(() => {
    const indices: number[] = [];
    rows().forEach((row, index) => {
      if (row.kind === "section") {
        indices.push(index);
      }
    });
    return indices;
  });

  /**
   * 视口里的行（`List` 原生算，`onViewableItemsChange` 报上来）。
   *
   * 只有在这一组里的卡片才把 GIF 挂上去解码/播放——屏幕外的行虽然被回收了，紧挨视口
   * 的那几行还在，一次滚过去几十个 GIF 同时解码会把 8 ms 的帧预算吃穿。加上
   * `minimumViewTime` 之后，快速滑动过程中的行不算「看得见」，落定才开播。
   */
  const visibleRows = signal<readonly string[]>([]);
  const isVisible = (id: string): boolean => visibleRows().includes(id);
  const onViewable = (info: {
    viewableItems: { key: string; isViewable: boolean }[];
  }): void => {
    const next = info.viewableItems.filter((token) => token.isViewable).map((token) => token.key);
    const current = visibleRows();
    if (next.length === current.length && next.every((key, index) => key === current[index])) {
      return;
    }
    visibleRows.set(next);
    // 顺手把这些行的动画预取进 NSH 的图片缓存：用户停下来的时候 byte 已经在本地，
    // 「看得见」与「动起来」之间不再有一次往返。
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

  const libraryHeader = (
    <View class="flex-col">
      {/* 页签 */}
      <View class="flex-row items-center" style={{ gap: 20, height: 44 }}>
        <Each of={v().tabs}>
          {(tab) => (
            <View
              role="button"
              testID={`library-tab-${tab().id}`}
              accessibilityLabel={`${tab().label}（${tab().count}）`}
              onPress={() => v().onSelectTab?.(tab().id)}
              class="items-center justify-center"
              style={{
                height: 44,
                borderBottomWidth: 2,
                borderBottomColor: tab().id === v().tabId ? c().accent : "transparent",
              }}
            >
              <Text
                style={{
                  color: tab().id === v().tabId ? c().label1 : c().label3,
                  fontSize: 15,
                  fontWeight: tab().id === v().tabId ? "600" : "400",
                }}
              >
                {tab().label}
              </Text>
            </View>
          )}
        </Each>
      </View>

      <Text style={{ color: c().label3, fontSize: 12, paddingTop: 6, paddingBottom: 10 }}>
        {v().countLabel}
      </Text>

      {/* 已选块：这一场已经有哪些动作，一眼看到。 */}
      <If when={v().tabId === "all" && v().featured.length > 0}>
        <View
          class="flex-col"
          style={{
            gap: 10,
            padding: 12,
            marginBottom: 16,
            borderRadius: 14,
            backgroundColor: c().winBg,
            boxShadow: c().hairlineShadow,
          }}
        >
          <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
            {v().featuredTitle}
          </Text>
          <Each of={v().featured}>
            {(row) => (
              <View class="flex-row items-center" style={{ gap: 12 }}>
                <Each of={row()}>
                  {(item) => (
                    <FeaturedItem
                      item={item()}
                      mediaReady={v().mediaReady}
                      onToggle={v().onToggle}
                      onOpenDetail={v().onOpenDetail}
                    />
                  )}
                </Each>
                {/* 奇数个时补一个占位，保证两列对齐。 */}
                <If when={row().length === 1}>
                  <View style={{ flex: 1 }} />
                </If>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );

  const content = (
    <List
      testID="library-list"
      style={{ flex: 1 }}
      contentStyle={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 96 }}
      each={rows()}
      keyExtractor={(row) => row.id}
      stickyHeaderIndices={sticky()}
      estimatedItemSize={220}
      // 「看得见」的判定：露出两成且停住 120 ms 才算。滑动过程中不开播，指头抬起才动。
      viewabilityConfig={{ itemVisibleThreshold: 0.2, minimumViewTime: 120 }}
      onViewableItemsChange={onViewable}
      header={libraryHeader}
      empty={
        <Text style={{ color: c().label2, fontSize: 13, paddingTop: 24, textAlign: "center" }}>
          {v().emptyHint}
        </Text>
      }
    >
      {(row) => (
        <If
          when={row().kind === "section"}
          else={
            <View class="flex-row items-start" style={{ gap: 10, paddingBottom: 10 }}>
              <Each of={(row() as Extract<LibraryRow, { kind: "cards" }>).items}>
                {(item) => (
                  <View style={{ flex: 1 }}>
                    <Card
                      item={item()}
                      mediaReady={v().mediaReady}
                      animate={isVisible(row().id)}
                      onToggle={v().onToggle}
                      onOpenDetail={v().onOpenDetail}
                    />
                  </View>
                )}
              </Each>
              <If when={(row() as Extract<LibraryRow, { kind: "cards" }>).items.length === 1}>
                <View style={{ flex: 1 }} />
              </If>
            </View>
          }
        >
          <View
            class="flex-col justify-center"
            style={{
              height: 40,
              paddingBottom: 8,
              backgroundColor: c().winBg,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>
              {(row() as Extract<LibraryRow, { kind: "section" }>).title}
            </Text>
          </View>
        </If>
      )}
    </List>
  );

  return (
    <View
      class="flex-col"
      accessibilityLabel="动作库"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 7,
        backgroundColor: c().winBg,
      }}
    >
      {/* 顶栏：关闭 · 搜索 · 标题 */}
      <View class="flex-row items-center" style={{ height: 56, paddingLeft: 12, paddingRight: 16, gap: 10 }}>
        <View
          role="button"
          testID="library-close"
          accessibilityLabel="关闭动作库"
          onPress={() => v().onClose?.()}
          class="items-center justify-center"
          style={{ width: 32, height: 32, borderRadius: 16 }}
        >
          <Icon name="x" size={18} color={c().label1} strokeWidth={2} />
        </View>
        <View
          class="flex-row items-center"
          style={{
            flex: 1,
            height: 36,
            gap: 8,
            paddingLeft: 12,
            paddingRight: 12,
            borderRadius: 18,
            backgroundColor: c().fill3,
          }}
        >
          <Icon name="search" size={14} color={c().label2} />
          <Input
            class="flex-1"
            style={searchInputStyle()}
            value={v().query}
            placeholder="输入动作名字搜索"
            accessibilityLabel="搜索动作"
            onChange={({ value }) => v().onQueryChange?.(value)}
          />
        </View>
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>{v().title}</Text>
      </View>

      <View class="flex-row" style={{ flex: 1, minHeight: 0 }}>
        {/* 部位 → 肌群 折叠树：部位是文件夹（带条数），点开列出该部位下的肌群 */}
        <Scroll
          scrollbar={false}
          style={{ width: SIDEBAR_W }}
          contentStyle={{ paddingTop: 4, paddingBottom: 24, gap: 1, paddingLeft: 4, paddingRight: 4 }}
        >
          <Each of={v().parts}>
            {(part) => (
              <View class="flex-col">
                <View
                  role="button"
                  testID={`library-part-${part().id}`}
                  accessibilityLabel={`部位 ${part().label}（${part().count}）`}
                  onPress={() => togglePart(part().id)}
                  class="flex-row items-center"
                  style={{
                    height: 38,
                    gap: 4,
                    paddingLeft: 6,
                    paddingRight: 6,
                    borderRadius: 10,
                    backgroundColor: part().id === v().partId ? c().winBg : "transparent",
                    boxShadow: part().id === v().partId ? c().hairlineShadow : undefined,
                  }}
                >
                  <Icon
                    name={isPartOpen(part().id) ? "chevD" : "chevR"}
                    size={10}
                    color={c().label2}
                  />
                  <Text
                    class="line-clamp-1"
                    style={{
                      flex: 1,
                      color: part().id === v().partId ? c().label1 : c().label2,
                      fontSize: 14,
                      fontWeight: part().id === v().partId ? "600" : "400",
                    }}
                  >
                    {part().label}
                  </Text>
                  <Text style={{ color: c().label4, fontSize: 10 }}>{String(part().count)}</Text>
                </View>
                <If when={isPartOpen(part().id)}>
                  <View class="flex-col" style={{ gap: 1, paddingBottom: 4 }}>
                    <Each of={muscleRows(part())}>
                      {(muscle) => (
                        <View
                          role="button"
                          testID={`library-muscle-${muscle().id ?? "all"}`}
                          accessibilityLabel={`肌群 ${muscle().label}（${muscle().count}）`}
                          onPress={() => {
                            if (part().id !== v().partId) {
                              v().onSelectPart?.(part().id);
                            }
                            v().onSelectMuscle?.(muscle().id);
                          }}
                          class="flex-row items-center"
                          style={{
                            height: 32,
                            gap: 4,
                            marginLeft: 12,
                            paddingLeft: 8,
                            paddingRight: 6,
                            borderRadius: 8,
                            backgroundColor:
                              part().id === v().partId && muscle().id === v().muscleId
                                ? c().fill4
                                : "transparent",
                          }}
                        >
                          <Text
                            class="line-clamp-1"
                            style={{
                              flex: 1,
                              color:
                                part().id === v().partId && muscle().id === v().muscleId
                                  ? c().label1
                                  : c().label3,
                              fontSize: 12,
                              fontWeight:
                                part().id === v().partId && muscle().id === v().muscleId ? "600" : "400",
                            }}
                          >
                            {muscle().label}
                          </Text>
                          <Text style={{ color: c().label4, fontSize: 9 }}>{String(muscle().count)}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            )}
          </Each>
        </Scroll>

        {content}
      </View>

      {/* 底栏：已选计数 + 主按钮 */}
      <View
        class="flex-row items-center"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 64,
          gap: 12,
          paddingLeft: 16,
          paddingRight: 16,
          backgroundColor: c().winBg,
          borderTopWidth: 1,
          borderTopColor: c().separator,
        }}
      >
        <Text style={{ flex: 1, color: c().label2, fontSize: 13 }}>{v().summaryLabel}</Text>
        <View
          role="button"
          testID="library-primary"
          accessibilityLabel={v().primaryLabel}
          disabled={v().primaryDisabled}
          onPress={() => v().onPrimary?.()}
          class="items-center justify-center"
          style={{
            minWidth: 132,
            height: 44,
            paddingLeft: 20,
            paddingRight: 20,
            borderRadius: 22,
            backgroundColor: v().primaryDisabled ? c().fill4 : c().accent,
          }}
        >
          <Text
            style={{
              color: v().primaryDisabled ? c().label3 : c().accentContrast,
              fontSize: 15,
              fontWeight: "600",
            }}
          >
            {v().primaryLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}
