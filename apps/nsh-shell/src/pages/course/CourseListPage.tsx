// 全部课程：首页只留最近三门，剩下的都在这一页。
//
// 一行一门课：名字 + 规模 + 最近使用；右侧三个动作——开练 / 编辑 / 删除。
// 删除是**两步**（点一次变「确认删除」，再点才删）：课程是用户手写的处方，
// 一步点错就没了，没有撤销的地方。

import { Text, View, signal } from "nsh";
import { Icon } from "../../components/Icon";
import { RubberBandScrollView } from "../../components/RubberBandScrollView.tsx";
import { focusRing, palette, withAlpha } from "../../theme";
import { homeBarSlot, realTopInset, sideInsets } from "../../lib/systemBars";

export interface CourseListRowView {
  readonly id: string;
  readonly name: string;
  /** `5 个动作 · 18 组 · 约 42 分钟` */
  readonly meta: string;
  /** `今天练过` / `还没练过` / `来自记录` / `系统预设` */
  readonly hint: string;
  /** 能打开编辑页（预设打开的是副本）；从历史派生的那条连入口都不给 */
  readonly editable: boolean;
  /** 能删。预设是产品自带的内容，删不掉——想改就另存一份自己的课 */
  readonly deletable: boolean;
  readonly playable: boolean;
}

export interface CourseListView {
  readonly narrow: boolean;
  readonly rows: readonly CourseListRowView[];
  readonly emptyHint: string;
  readonly onClose: () => void;
  readonly onCreate: () => void;
  readonly onPlay: (id: string) => void;
  readonly onEdit: (id: string) => void;
  readonly onDelete: (id: string) => void;
}

export function CourseListPage(props: {
  readonly view: () => CourseListView;
  readonly opacity?: () => number;
  readonly clipPath?: () => string | undefined;
}) {
  const c = () => palette();
  const view = () => props.view();
  /** 哪一行已经点了第一次「删除」。 */
  const confirming = signal<string | null>(null);

  const row = (item: CourseListRowView) => (
    <View
      class="flex-row items-center"
      style={{
        gap: 10,
        padding: 13,
        borderRadius: view().narrow ? 14 : 10,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
      }}
    >
      <View class="flex-col" style={{ flex: 1, gap: 3, minWidth: 0 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>{item.name}</Text>
        <Text style={{ color: c().label3, fontSize: 11 }}>{item.meta}</Text>
        <Text style={{ color: c().label3, fontSize: 10 }}>{item.hint}</Text>
      </View>
      {item.editable ? (
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID={`course-list-edit-${item.id}`}
          accessibilityLabel={`编辑课程 ${item.name}`}
          onPress={() => view().onEdit(item.id)}
          style={{ paddingTop: 12, paddingBottom: 12, paddingLeft: 6, paddingRight: 6 }}
        >
          <Text style={{ color: c().accentText, fontSize: 12 }}>编辑</Text>
        </View>
      ) : null}
      {item.deletable ? (
        <View focusVisibleStyle={focusRing()}
          role="button"
          testID={`course-list-delete-${item.id}`}
          accessibilityLabel={
            confirming() === item.id ? `确认删除课程 ${item.name}` : `删除课程 ${item.name}`
          }
          onPress={() => {
            if (confirming() === item.id) {
              confirming.set(null);
              view().onDelete(item.id);
              return;
            }
            confirming.set(item.id);
          }}
          style={{ paddingTop: 12, paddingBottom: 12, paddingLeft: 6, paddingRight: 6 }}
        >
          <Text
            style={{
              color: confirming() === item.id ? c().dangerText : c().label3,
              fontSize: 12,
            }}
          >
            {confirming() === item.id ? "确认删除" : "删除"}
          </Text>
        </View>
      ) : null}
      <View focusVisibleStyle={focusRing()}
        role="button"
        testID={`course-list-play-${item.id}`}
        accessibilityLabel={`开始课程 ${item.name}`}
        accessibilityState={{ disabled: !item.playable }}
        disabled={!item.playable}
        onPress={() => view().onPlay(item.id)}
        class="items-center justify-center"
        style={{
          width: view().narrow ? 42 : 38,
          height: view().narrow ? 42 : 38,
          borderRadius: 21,
          backgroundColor: item.playable ? c().accentSoft : c().fill3,
          boxShadow: item.playable ? `inset 0 0 0 0.5px ${withAlpha(c().accent, 0.22)}` : undefined,
          flexShrink: 0,
        }}
        hoverStyle={item.playable ? { backgroundColor: withAlpha(c().accent, 0.22) } : undefined}
      >
        <View style={{ marginLeft: 2 }}>
          <Icon
            name="play"
            size={15}
            color={item.playable ? c().accent : c().label3}
            strokeWidth={2}
          />
        </View>
      </View>
    </View>
  );

  return (
    <View
      testID="course-list-page"
      class="flex-col"
      accessibilityLabel="全部课程"
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        backgroundColor: c().winBg,
        zIndex: 20,
        overflow: "hidden",
        opacity: props.opacity?.() ?? 1,
        clipPath: props.clipPath?.() ?? "none",
      }}
    >
      <View
        class="flex-col"
        style={{
          position: "absolute",
          left: sideInsets().left,
          right: sideInsets().right,
          top: realTopInset(),
          bottom: homeBarSlot(),
          overflow: "hidden",
        }}
      >
        <View
          class="flex-row items-center"
          style={{
            paddingLeft: view().narrow ? 12 : 16,
            paddingRight: view().narrow ? 12 : 16,
            paddingTop: 8,
            paddingBottom: 8,
            gap: 8,
            borderBottomWidth: 0.5,
            borderBottomColor: c().separator,
          }}
        >
          <View class="flex-col" style={{ flex: 1 }}>
            <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>训练课程</Text>
            <Text style={{ color: c().label3, fontSize: 11 }}>
              首页只放最近练的 3 门，全部在这里
            </Text>
          </View>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            testID="course-list-create"
            accessibilityLabel="新建课程"
            onPress={() => view().onCreate()}
            style={{
              height: 30,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: 15,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c().fill3,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>＋ 新建</Text>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            testID="course-list-close"
            accessibilityLabel="关闭全部课程"
            onPress={() => view().onClose()}
            style={{ paddingTop: 12, paddingBottom: 12, paddingLeft: 6, paddingRight: 6 }}
          >
            <Text style={{ color: c().label2, fontSize: 13 }}>关闭</Text>
          </View>
        </View>

        <RubberBandScrollView class="flex-1" style={{ flex: 1, minHeight: 0 }}>
          <View class="flex-col" style={{ gap: 8, padding: 12 }}>
            {view().rows.length === 0 ? (
              <Text style={{ color: c().label2, fontSize: 13 }}>{view().emptyHint}</Text>
            ) : (
              view().rows.map((item) => row(item))
            )}
          </View>
        </RubberBandScrollView>
      </View>
    </View>
  );
}
