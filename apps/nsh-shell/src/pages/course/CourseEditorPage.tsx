// 课程编辑页：一门课的动作清单与每组处方。
//
// ## 复用，而不是另画一套
//
// 中间那张「动作卡片列表」就是训练浮层里的 `EditPane`（同一个组件、同一份视图模型
// 类型）：改名、改组数、点开改重量 / 次数、三点菜单标热身、长按拖动换位——用户练过
// 一场就认得这套操作。这里只多两样训练中不该有的东西：
//
//   - 卡片里的「移出课程」（训练中删动作会把记录弄乱，所以那边没有这颗）；
//   - 顶上一条「取消 / 保存」，而不是计时与结束。
//
// 挑动作复用 `ExerciseLibraryView`（动作库整屏），参数由 `buildLibraryProps` 给：
// 搜索、部位树、肌群、卡片全都在原来的实现里，这里不再重复一遍。
//
// ## 为什么视图模型是函数
//
// 与 `SessionPage` 同一条规矩：这棵树的元素只创建一次，属性表达式每次重新读
// `view()`。草稿改一个数字，只有对应的输入框与进度更新，`EditPane` 里展开的卡片、
// 拖动状态、输入框草稿不会被重建清掉（输入框一旦被重挂载，键盘焦点就没了——用户点进
// 重量 / 次数框打字，第一下就丢焦点，得再点一次）。
//
// 守住这一条要两件事：
//
//   - 会重跑的表达式里**不要创建子组件元素**。条件切换用 `<If>`，两棵树都在组件体里
//     建好；「开没开动作库」用 `computed` 收窄成布尔值，免得读草稿的每一次改动都去
//     重算条件；
//   - `<Each>` 必须给 `key`。视图模型每次都是新对象，`Each` 认对象身份，没 key 就会
//     把整行（连同输入框）当成新的重建一遍。

import { Text, View, computed } from "nsh";
import type { ViewStyle } from "nsh";
import { RubberBandScrollView } from "../../components/RubberBandScrollView.tsx";
import { focusRing, palette, withAlpha } from "../../theme";
import { ios27 } from "../../ui/ios27";
import { homeBarSlot, realTopInset, sideInsets, workoutTopInset } from "../../lib/systemBars";
import { EditPane } from "../session/EditPane";
import type { EditPaneProps } from "../session/EditPane";
import { ExerciseLibraryView } from "../session/ExerciseLibraryView";
import type { ExerciseLibraryViewProps } from "../session/ExerciseLibraryView";

export interface CourseEditorView {
  readonly narrow: boolean;
  /** 「新建课程」/「编辑课程」 */
  readonly heading: string;
  /** 直接给 `EditPane`：标题、统计、动作卡片、回调全在里面 */
  readonly edit: EditPaneProps;
  readonly libraryOpen: boolean;
  readonly library: () => ExerciseLibraryViewProps;
  /** 存得下去吗（空课程存了等于白点） */
  readonly canSave: boolean;
  readonly saveLabel: string;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly onOpenLibrary: () => void;
  readonly onCloseLibrary: () => void;
}

function chrome(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    paddingLeft: narrow ? 12 : 16,
    paddingRight: narrow ? 12 : 16,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: c.separator,
  };
}

export function CourseEditorPage(props: {
  readonly view: () => CourseEditorView;
  readonly opacity?: () => number;
  readonly clipPath?: () => string | undefined;
}) {
  const c = () => palette();
  const view = () => props.view();

  /**
   * 这一页的几块（顶栏、编辑树、动作库）都**只在组件体里创建一次**，条件切换交给
   * `<If>`。
   *
   * 不能写成 getter 里的 `view().libraryOpen ? libraryTree() : editorTree()`：一读
   * `view()` 就订阅了整份课程草稿（标题、每组的重量都在同一个 signal 里），于是每敲
   * 一个字都会重跑那条表达式、重新创建 `<EditPane>`，编辑页里的输入框被重挂载——
   * 用户点进重量 / 次数框打字，第一下就丢焦点。
   */
  const libraryOpen = computed(() => view().libraryOpen);

  /** 顶栏：取消 · 标题 · 保存。 */
  const topBar = (
    <View class="flex-row items-center" style={chrome(view().narrow)}>
      <View hitSlop={6} focusVisibleStyle={focusRing()}
        role="button"
        testID="course-editor-cancel"
        accessibilityLabel="取消课程编辑"
        onPress={() => view().onCancel()}
        style={{ paddingTop: 12, paddingBottom: 12, paddingRight: 10 }}
      >
        <Text style={{ color: c().label2, fontSize: 14 }}>取消</Text>
      </View>
      <View class="flex-col" style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
          {view().heading}
        </Text>
        <Text style={{ color: c().label3, fontSize: 11 }}>标题与每组处方都能直接改</Text>
      </View>
      <View hitSlop={6} focusVisibleStyle={focusRing()}
        role="button"
        testID="course-editor-save"
        accessibilityLabel={view().saveLabel}
        accessibilityState={{ disabled: !view().canSave }}
        disabled={!view().canSave}
        onPress={() => view().onSave()}
        style={{
          height: 32,
          paddingLeft: 14,
          paddingRight: 14,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: view().canSave ? c().label1 : c().fill3,
        }}
      >
        <Text
          style={{
            color: view().canSave ? c().winBg : c().label3,
            fontSize: 13,
            fontWeight: "600",
          }}
        >
          {view().saveLabel}
        </Text>
      </View>
    </View>
  );

  /** 底部：加动作（动作库是整屏的另一棵树，收起它才看得见这一颗）。 */
  const addButton = (
    <View focusVisibleStyle={focusRing()}
      role="button"
      testID="course-editor-add"
      accessibilityLabel="添加动作"
      onPress={() => view().onOpenLibrary()}
      class="items-center justify-center"
      style={{
        position: "absolute",
        right: 16,
        bottom: 16,
        height: 44,
        paddingLeft: 18,
        paddingRight: 18,
        borderRadius: 22,
        backgroundColor: c().label1,
        boxShadow: c().glassKeyShadow,
        zIndex: 6,
      }}
    >
      <Text style={{ color: c().winBg, fontSize: 14, fontWeight: "600" }}>＋ 添加动作</Text>
    </View>
  );

  const editorTree = (
    <View class="flex-col" style={{ flex: 1, minHeight: 0 }}>
      {topBar}
      <RubberBandScrollView class="flex-1" style={{ flex: 1, minHeight: 0 }}>
        {/* 宽屏上把内容收成一条（和训练浮层同一个阅读宽度）：一行的重量输入框拉满
            1600 像素时，眼睛要在两头来回跳。窄屏则铺满。 */}
        <View
          class="flex-col"
          style={{
            alignSelf: "center",
            width: "100%",
            maxWidth: view().narrow ? "100%" : 720,
            paddingBottom: 88,
          }}
        >
          <EditPane
            narrow={view().narrow}
            title={view().edit.title}
            stats={view().edit.stats}
            mediaReady={view().edit.mediaReady}
            exercises={view().edit.exercises}
            onTitleChange={view().edit.onTitleChange}
            onNoteChange={view().edit.onNoteChange}
            onWeightChange={view().edit.onWeightChange}
            onRepsChange={view().edit.onRepsChange}
            onSetKind={view().edit.onSetKind}
            onAddSet={view().edit.onAddSet}
            onMove={view().edit.onMove}
            onRemoveExercise={view().edit.onRemoveExercise}
            // 课程一进来就展开第一张卡片：这门课的组数是来改的，不是来看的。
            initialExpanded={0}
          />
        </View>
      </RubberBandScrollView>
      {/* 底部滚动边缘：内容从悬浮「＋ 添加动作」下方滚过时有渐隐，不与按钮文字直接叠在一起
          （HIG scroll edge effect）。层级低于按钮（按钮 zIndex 6）。 */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 96,
          zIndex: 5,
          pointerEvents: "none",
          backgroundImage: `linear-gradient(180deg, ${withAlpha(c().winBg, 0)} 0%, ${withAlpha(c().winBg, 0.92)} 62%, ${c().winBg} 100%)`,
        }}
      />
      {addButton}
    </View>
  );

  const libraryTree = (
    <ExerciseLibraryView view={() => ({ ...view().library(), onClose: view().onCloseLibrary })} />
  );
  // 竖屏动作库整屏：外层根节点铺动作库同一分组底色，顶部安全区跟着沉浸（不露白带）。
  const librarySurface = () => view().narrow && libraryOpen();

  return (
    <View
      testID="course-editor-page"
      class="flex-col"
      accessibilityLabel="课程编辑"
      style={{
        position: "fixed",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        backgroundColor: librarySurface() ? ios27().backgrounds.groupedPrimary : c().winBg,
        // 与训练浮层同层：盖住壳上的工具栏（5）与 AI / Tab 条（6）。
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
          top: view().libraryOpen ? workoutTopInset() : realTopInset(),
          bottom: homeBarSlot(),
          overflow: "hidden",
        }}
      >
        {/* 条件只切「挂哪一棵」：两棵都在组件体里建好了，切来切去不重建编辑页。 */}
        <If when={libraryOpen()}>{libraryTree}</If>
        <If when={!libraryOpen()}>{editorTree}</If>
      </View>
    </View>
  );
}
