// 只画动作库卡片的试验入口，给 `library-grid-ui.test.tsx` 量列数用。
//
// 为什么不走 App.tsx：那条路要过整棵壳与宿主。这里直接喂一份 12 张卡的样本
// （两个器械分组），窗口里只有动作库本身，量出来的就是卡片区的真实布局。

import { Window } from "nsh/desktop";
import { mount } from "nsh";
import { ExerciseLibraryView } from "../src/pages/session/ExerciseLibraryView";
import type {
  ExerciseLibraryViewProps,
  LibraryCardView,
  LibrarySectionView,
} from "../src/pages/session/ExerciseLibraryView";

function card(index: number): LibraryCardView {
  return {
    id: `c${index}`,
    name: `动作 ${index}`,
    nameEn: `exercise ${index}`,
    meta: "胸部 · 哑铃",
    prescription: "4 组",
    imageUrl: null,
    gifUrl: null,
    chosen: false,
    locked: false,
    lockedLabel: "已经在训练里",
  };
}

function section(id: string, title: string, from: number, count: number): LibrarySectionView {
  return {
    id,
    title,
    items: Array.from({ length: count }, (_, index) => card(from + index)),
  };
}

const SECTIONS: readonly LibrarySectionView[] = [
  section("dumbbell", "哑铃", 0, 7),
  section("machine", "器械", 7, 5),
];

const PROPS: ExerciseLibraryViewProps = {
  title: "自选动作",
  query: "",
  parts: [
    { id: "chest", label: "胸部", count: 12, muscles: [{ id: null, label: "全部", count: 12 }] },
    { id: "back", label: "背部", count: 0, muscles: [] },
  ],
  partId: "chest",
  muscleId: null,
  countLabel: "胸部 · 12 个动作",
  selected: [],
  sections: SECTIONS,
  emptyHint: "没有匹配的动作",
  mediaReady: false,
  summaryLabel: "已选 0 个动作",
  primaryLabel: "开始训练",
  primaryDisabled: true,
};

mount(() => (
  <Window id="main" title="动作库">
    <ExerciseLibraryView view={() => PROPS} />
  </Window>
));
