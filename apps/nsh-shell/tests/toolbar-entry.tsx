import { mount, signal, Text, View, windowSize } from "nsh";
import { Toolbar } from "../src/components/Toolbar";
import type { ToolbarView } from "../src/view";

const search = { id: "search", icon: "search", ariaLabel: "搜索" } as const;
const add = { id: "add", icon: "plus", variant: "primary", ariaLabel: "新建" } as const;
const pages: Record<string, ToolbarView> = {
  日程: { title: "12月14日 周一", lead: [search], tools: [add] },
  主页: { title: "主页", lead: [], tools: [] },
  运动: { title: "运动", lead: [], tools: [{ id: "stats", icon: "chart", ariaLabel: "打开训练统计" }, add] },
  统计: { title: "历史统计", lead: [{ id: "back", icon: "chevL", variant: "back", label: "运动" }, search], tools: [] },
  搜索: { title: "", lead: [], tools: [], search: { open: true, value: "", placeholder: "搜索记录" } },
};

function Probe() {
  const page = signal("日程");
  return (
    <View style={{ width: "100%", height: 400, paddingTop: 100 }}>
      <Toolbar narrow availableWidth={windowSize().width} view={pages[page()]}
        onAction={(id) => page.set(id === "stats" ? "统计" : "搜索")}
        onSegment={() => {}} onSearchChange={() => {}} />
      <View role="button" accessibilityLabel="主页" onPress={() => page.set("主页")}><Text>主页</Text></View>
      <View role="button" accessibilityLabel="切到运动" onPress={() => page.set("运动")}><Text>运动</Text></View>
    </View>
  );
}

mount(Probe);
