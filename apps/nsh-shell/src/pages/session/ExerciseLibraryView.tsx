// 动作库：选动作的那一屏。
//
// 版式照用户给的参考图：顶栏（关闭 · 搜索 · 标题）→ 部位横排 → 左侧肌群侧栏 +
// 右侧内容（页签 · 计数 · 已选块 · 按器械分组的卡片）→ 底部主按钮。
//
// 与参考图的两处有意不同：
//   - 页签是「全部动作 / 已选」，不是「精选动作 / 常用动作」：v3 没有动作级的使用
//     记录，编一个「精选」出来只是把排序偏好伪装成数据。
//   - 没有「临时超级组」：超级组是另一套训练结构，这一轮没有做。
//
// 页面只做展示与上抛：筛选、分组、搜索都在 `src/data/exerciseLibrary.ts`，
// 视图模型由 `src/demo/session.ts` 投出来。组件体只跑一次，所有数据通过 `view()`
// 在属性表达式里读（原因见 `docs/design/workout-immersive.md` §7.1）。

import { Input } from "nsh/base";
import { Scroll, Text, View } from "nsh";
import type { TextStyle, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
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
  /** 动作库里有说明：卡片上标「讲解」 */
  readonly hasInstructions: boolean;
  readonly imageUrl: string | null;
  readonly chosen: boolean;
  /** 已经在这一场里：不能再加（练到一半删动作会把记录弄乱） */
  readonly locked: boolean;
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
  readonly query: string;
  readonly onQueryChange?: (query: string) => void;
  readonly parts: readonly LibraryPartView[];
  readonly partId: string;
  readonly onSelectPart?: (id: string) => void;
  readonly muscles: readonly LibraryMuscleView[];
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

const SIDEBAR_W = 92;
const MEDIA_H = 108;

function chipStyle(active: boolean): ViewStyle {
  const c = palette();
  return {
    height: 32,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: 8,
    justifyContent: "center",
    // 选中项靠左边那条强调色竖条 + 加粗，不靠整块底色（参考图的做法）。
    borderLeftWidth: 3,
    borderLeftColor: active ? c.accent : "transparent",
  };
}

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
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

/** 网格里的一张卡片：媒体 + 名称 + 「查看动作要点」+ 加号。 */
function Card(props: CardProps) {
  const c = () => palette();
  const item = () => props.item;
  return (
    <View
      class="flex-col"
      style={{
        borderRadius: 14,
        backgroundColor: c().winBg,
        boxShadow: c().hairlineShadow,
        overflow: "hidden",
      }}
    >
      <View style={{ height: MEDIA_H }}>
        <ExerciseMedia src={item().imageUrl} ready={props.mediaReady} height={MEDIA_H} />
        <If when={item().hasInstructions}>
          <View
            class="items-center justify-center"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              height: 22,
              paddingLeft: 8,
              paddingRight: 8,
              borderBottomRightRadius: 10,
              backgroundColor: c().accent,
            }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 11, fontWeight: "600" }}>讲解</Text>
          </View>
        </If>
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
        <View class="flex-row items-center" style={{ gap: 8 }}>
          <View
            role="button"
            testID={`library-points-${item().id}`}
            accessibilityLabel={`查看 ${item().name} 的动作要点`}
            onPress={() => props.onOpenDetail?.(item().id)}
            class="items-center justify-center"
            style={{
              flex: 1,
              height: 30,
              borderRadius: 8,
              backgroundColor: c().fill3,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12 }}>查看动作要点</Text>
          </View>
          <View
            role="button"
            testID={`library-add-${item().id}`}
            accessibilityLabel={
              item().locked
                ? `${item().name} 已经在这一场里`
                : item().chosen
                  ? `取消选择 ${item().name}`
                  : `添加 ${item().name}`
            }
            disabled={item().locked}
            onPress={() => props.onToggle?.(item().id)}
            class="items-center justify-center"
            style={{
              width: 30,
              height: 30,
              borderRadius: 15,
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
  );
}

interface FeaturedProps {
  readonly item: LibraryCardView;
  readonly mediaReady: boolean;
  readonly onToggle?: (id: string) => void;
  readonly onOpenDetail?: (id: string) => void;
}

/** 已选块里的一条：横向的「缩略图 + 名称 + 器械」+ 加号。 */
function FeaturedItem(props: FeaturedProps) {
  const c = () => palette();
  const item = () => props.item;
  return (
    <View
      class="flex-row items-center"
      style={{ flex: 1, gap: 8, minWidth: 0 }}
    >
      <View
        role="button"
        testID={`library-featured-open-${item().id}`}
        accessibilityLabel={`查看 ${item().name} 的动作要点`}
        onPress={() => props.onOpenDetail?.(item().id)}
        style={{ width: 56, height: 56, borderRadius: 10, overflow: "hidden" }}
      >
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
      <View
        role="button"
        testID={`library-featured-${item().id}`}
        accessibilityLabel={
          item().locked ? `${item().name} 已经在这一场里` : `取消选择 ${item().name}`
        }
        disabled={item().locked}
        onPress={() => props.onToggle?.(item().id)}
        class="items-center justify-center"
        style={{
          width: 28,
          height: 28,
          borderRadius: 14,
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
  );
}

export function ExerciseLibraryView(props: ExerciseLibraryViewComponentProps) {
  const c = () => palette();
  const v = () => props.view();

  // 内容列必须直接写在返回树里：包成 getter 的话，状态机每秒 tick 都会重建这个 Scroll，
  // 滚动位置会被重置。
  const content = (
    <Scroll class="flex-1" contentStyle={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 96 }}>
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

      {/* 按器械分组的卡片。 */}
      <Each of={v().sections}>
        {(section) => (
          <View class="flex-col" style={{ gap: 10, paddingBottom: 18 }}>
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "600" }}>
              {section().title}
            </Text>
            <Each of={section().rows}>
              {(row) => (
                <View class="flex-row items-start" style={{ gap: 10 }}>
                  <Each of={row()}>
                    {(item) => (
                      <View style={{ flex: 1 }}>
                        <Card
                          item={item()}
                          mediaReady={v().mediaReady}
                          onToggle={v().onToggle}
                          onOpenDetail={v().onOpenDetail}
                        />
                      </View>
                    )}
                  </Each>
                  <If when={row().length === 1}>
                    <View style={{ flex: 1 }} />
                  </If>
                </View>
              )}
            </Each>
          </View>
        )}
      </Each>

      <If when={v().sections.length === 0}>
        <Text style={{ color: c().label2, fontSize: 13, paddingTop: 24, textAlign: "center" }}>
          {v().emptyHint}
        </Text>
      </If>
    </Scroll>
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

      {/* 部位横排 */}
      <Scroll
        horizontal
        scrollbar={false}
        style={{ height: 44 }}
        contentStyle={{ paddingLeft: 8, paddingRight: 12, gap: 4, alignItems: "center" }}
      >
        <Each of={v().parts}>
          {(part) => (
            <View
              role="button"
              testID={`library-part-${part().id}`}
              accessibilityLabel={`部位 ${part().label}（${part().count}）`}
              onPress={() => v().onSelectPart?.(part().id)}
              style={chipStyle(part().id === v().partId)}
            >
              <Text
                style={{
                  color: part().id === v().partId ? c().label1 : c().label2,
                  fontSize: 14,
                  fontWeight: part().id === v().partId ? "600" : "400",
                }}
              >
                {part().label}
              </Text>
            </View>
          )}
        </Each>
      </Scroll>

      <View class="flex-row" style={{ flex: 1, minHeight: 0 }}>
        {/* 肌群侧栏 */}
        <Scroll
          scrollbar={false}
          style={{ width: SIDEBAR_W }}
          contentStyle={{ paddingTop: 4, paddingBottom: 24, gap: 2 }}
        >
          <Each of={v().muscles}>
            {(muscle) => (
              <View
                role="button"
                testID={`library-muscle-${muscle().id ?? "all"}`}
                accessibilityLabel={`肌群 ${muscle().label}（${muscle().count}）`}
                onPress={() => v().onSelectMuscle?.(muscle().id)}
                class="justify-center"
                style={{
                  height: 44,
                  marginLeft: 6,
                  marginRight: 6,
                  paddingLeft: 10,
                  paddingRight: 6,
                  borderRadius: 10,
                  backgroundColor: muscle().id === v().muscleId ? c().winBg : "transparent",
                  boxShadow: muscle().id === v().muscleId ? c().hairlineShadow : undefined,
                }}
              >
                <Text
                  class="line-clamp-1"
                  style={{
                    color: muscle().id === v().muscleId ? c().label1 : c().label3,
                    fontSize: 14,
                    fontWeight: muscle().id === v().muscleId ? "600" : "400",
                  }}
                >
                  {muscle().label}
                </Text>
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
