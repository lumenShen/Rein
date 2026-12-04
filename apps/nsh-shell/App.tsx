// Rein 壳的 NSH 入口：声明窗口、持有演示状态、把交互接到壳的视图模型上。
// 真实实现里状态来自宿主（Rust 领域层 + Host API）；这里用 src/demo 的演示投影让壳跑起来。

import { effect, keymap, mount, setColorScheme, signal, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { AppShell } from "./src/app";
import type { ShellActions } from "./src/app";
import { RoutesView } from "./src/routes";
import { DemoPlaceholderPage } from "./src/pages/DemoPlaceholder";
import { NARROW_BREAK } from "./src/theme";
import * as demo from "./src/demo";
import type { DemoState } from "./src/demo";
import type { TimerCommand } from "./src/pages/TimerPage";
import type { ListRowView } from "./src/view";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function App() {
  const state = signal<DemoState>(demo.initialDemoState());
  const clock = signal(new Date());
  const narrow = () => windowSize().width <= NARROW_BREAK;
  const update = (next: (current: DemoState) => DemoState) => state.update(next);

  /* 番茄钟走时 + 状态栏时钟 */
  effect(() => {
    const id = setInterval(() => {
      clock.set(new Date());
      if (state().timer.status === "running") update(demo.demoTimerTick);
    }, 1000);
    return () => clearInterval(id);
  });

  effect(() => {
    setColorScheme(state().theme);
  });

  const navigate = (id: string) =>
    update((s) => ({
      ...s,
      page: id,
      pane: id === "ai" ? "content" : "list",
      query: "",
      moreOpen: false,
      mobileSearchOpen: false,
      aiHistOpen: false,
      inspectorOpen: false,
      aiSettingsOpen: false,
      selAgenda: null,
    }));

  const send = () => {
    const text = state().composer.trim();
    if (!text || state().aiStreaming) return;
    const now = new Date();
    const at = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    update((s) => ({
      ...s,
      composer: "",
      aiStreaming: true,
      page: "ai",
      pane: "content",
      moreOpen: false,
      messages: [
        ...s.messages,
        {
          id: `m${s.messages.length}`,
          role: "user" as const,
          text,
          timeLabel: at,
          dayLabel: demo.dayLabel(0),
        },
      ],
    }));
    setTimeout(() => {
      update((s) => ({
        ...s,
        aiStreaming: false,
        messages: [
          ...s.messages,
          {
            id: `m${s.messages.length}`,
            role: "assistant" as const,
            text: demo.DEMO_REPLIES[s.messages.length % demo.DEMO_REPLIES.length],
            timeLabel: at,
            dayLabel: demo.dayLabel(0),
          },
        ],
      }));
    }, 900);
  };

  /* 快捷键：Ctrl/⌘+B 折叠侧栏，Ctrl/⌘+1..7 切视图，Esc 依次收起浮层 */
  keymap.bind("mod+b", () => update((s) => ({ ...s, railCollapsed: !s.railCollapsed })));
  keymap.bind("escape", () =>
    update((s) =>
      s.moreOpen
        ? { ...s, moreOpen: false }
        : s.aiHistOpen
          ? { ...s, aiHistOpen: false }
          : s.inspectorOpen || s.aiSettingsOpen
            ? { ...s, inspectorOpen: false, aiSettingsOpen: false, selAgenda: null }
            : s,
    ),
  );
  for (let index = 1; index <= 7; index += 1) {
    keymap.bind(`mod+${index}`, () => {
      const item = demo.navItems(state())[index - 1];
      if (item) navigate(item.id);
    });
  }
  /* 演示：追加 / 撤掉演示标签，验证 Tab Bar 容量与收纳（5 / 6 / 7 个标签） */
  keymap.bind("mod+shift+t", () =>
    update((s) => ({ ...s, demoTabCount: (s.demoTabCount + 1) % 3, moreOpen: false })),
  );

  const actions: ShellActions = {
    onNavigate: navigate,
    onToggleRail: () => update((s) => ({ ...s, railCollapsed: !s.railCollapsed })),
    onToolbarAction: (id) => {
      if (id === "prevDay") {
        update((s) => ({ ...s, dayOffset: s.dayOffset - 1, selAgenda: null, inspectorOpen: false }));
      } else if (id === "today") {
        update((s) => ({ ...s, dayOffset: 0, selAgenda: null, inspectorOpen: false }));
      } else if (id === "nextDay") {
        update((s) => ({ ...s, dayOffset: s.dayOffset + 1, selAgenda: null, inspectorOpen: false }));
      } else if (id === "aiSettings") {
        update((s) => ({ ...s, aiSettingsOpen: !s.aiSettingsOpen, inspectorOpen: false }));
      } else if (id === "aiHistory") {
        update((s) => ({ ...s, aiHistOpen: !s.aiHistOpen }));
      } else if (id === "closeSearch") {
        update((s) => ({ ...s, mobileSearchOpen: false }));
      } else if (id === "backToList") {
        update((s) => ({ ...s, pane: "list" }));
      } else if (id.startsWith("timer:")) {
        update((s) => demo.demoTimerCommand(s, id.slice("timer:".length) as TimerCommand));
      }
    },
    onToolbarSegment: (id) => {
      if (id.startsWith("pluginFilter:")) {
        const filter = id.slice("pluginFilter:".length) as DemoState["pluginFilter"];
        update((s) => ({ ...s, pluginFilter: filter }));
      }
    },
    onSearchChange: (value) => update((s) => ({ ...s, query: value })),
    onListRow: (row: ListRowView) => {
      const page = state().page;
      if (page === "agenda") {
        update((s) => ({ ...s, selAgenda: row.id, inspectorOpen: true, aiSettingsOpen: false, pane: "content" }));
      } else if (page === "timer") {
        if (row.kind !== "preset") return;
        const preset = demo.DEMO_PRESETS.find((item) => item.id === row.id);
        update((s) => ({
          ...s,
          selTimer: row.id,
          pane: "content",
          timer: {
            ...s.timer,
            status: "idle",
            mode: "focus",
            cycle: 0,
            cfg: preset
              ? { focus: preset.focus, short: preset.short, long: preset.long, cycles: preset.cycles }
              : s.timer.cfg,
            remainingMs: (preset?.focus ?? s.timer.cfg.focus) * 60000,
          },
        }));
      } else if (page === "plugins") {
        update((s) => ({ ...s, selPlugin: row.id, pane: "content" }));
      } else if (page === "settings") {
        update((s) => ({ ...s, selSetting: row.id, pane: "content" }));
      }
    },
    onToggleMore: () => update((s) => ({ ...s, moreOpen: !s.moreOpen })),
    onToggleMobileSearch: () => update((s) => ({ ...s, mobileSearchOpen: !s.mobileSearchOpen })),
    onComposerChange: (value) => update((s) => ({ ...s, composer: value })),
    onComposerSubmit: send,
    onComposerFocus: () =>
      update((s) =>
        s.page === "ai"
          ? s
          : { ...s, page: "ai", pane: "content", query: "", moreOpen: false, aiHistOpen: false },
      ),
    onStopRun: () => update((s) => ({ ...s, aiStreaming: false })),
    onHistQueryChange: (query) => update((s) => ({ ...s, aiHistQuery: query })),
    onHistJump: (id) => update((s) => ({ ...s, aiHistOpen: false, highlightId: id })),
    onCloseHist: () => update((s) => ({ ...s, aiHistOpen: false })),
    onCloseInspector: () =>
      update((s) => ({ ...s, inspectorOpen: false, aiSettingsOpen: false, selAgenda: null })),
  };

  const pageProps = () => {
    const s = state();
    const isNarrow = narrow();
    return {
      agenda: {
        ...demo.demoAgendaProps(s, isNarrow),
        onSelectItem: (id: string) =>
          update((current) => ({
            ...current,
            selAgenda: id,
            inspectorOpen: true,
            aiSettingsOpen: false,
          })),
        onSelectDay: (id: string) =>
          update((current) => ({
            ...current,
            dayOffset: Number(id),
            selAgenda: null,
            inspectorOpen: false,
          })),
      },
      ai: demo.demoAiProps(s, isNarrow),
      timer: {
        ...demo.demoTimerProps(s),
        onCommand: (command: TimerCommand) => update((current) => demo.demoTimerCommand(current, command)),
      },
      plugins: {
        ...demo.demoPluginsProps(s),
        onToggleState: (pluginId: string, key: "enabled" | "entitled") =>
          update((current) => ({
            ...current,
            plugins: current.plugins.map((plugin) =>
              plugin.id === pluginId ? { ...plugin, [key]: !plugin[key] } : plugin,
            ),
          })),
        onHostApiCall: (id: string) => update((current) => demo.demoHostCall(current, id)),
      },
      settings: {
        ...demo.demoSettingsProps(s),
        onAction: () => undefined,
        onChoice: (_sectionTitle: string, id: string) =>
          update((current) => ({
            ...current,
            theme: id === "light" || id === "dark" ? id : "system",
          })),
      },
      pluginError: {
        pluginLabel: "未知路由",
        reason: `未注册的壳级路由：${s.page}`,
        retryable: false,
      },
    };
  };

  const children = () => {
    const page = state().page;
    const props = pageProps();
    if (
      page === "agenda" ||
      page === "ai" ||
      page === "timer" ||
      page === "plugins" ||
      page === "settings"
    ) {
      return <RoutesView route={page} {...props} />;
    }
    return <DemoPlaceholderPage label={demo.navLabel(state())} narrow={narrow()} />;
  };

  return (
    <Window
      id="main"
      title="Rein"
      defaultSize={{ width: 1280, height: 820 }}
      minSize={{ width: 720, height: 520 }}
      titleBar={{ style: "hidden", height: 52 }}
    >
      <AppShell
        page={state().page}
        pane={state().pane}
        railCollapsed={state().railCollapsed}
        statusTimeLabel={`${pad(clock().getHours())}:${pad(clock().getMinutes())}`}
        navGroups={demo.demoNavGroups(state())}
        account={demo.demoAccount()}
        sync={demo.demoSync(state())}
        offlineBanner={
          state().offline ? `离线：显示本地缓存，待同步 ${state().pending} 条` : undefined
        }
        searchQuery={state().query}
        mobileSearchOpen={state().mobileSearchOpen}
        moreOpen={state().moreOpen}
        toolbar={demo.demoToolbarInput(state(), narrow())}
        list={demo.demoList(state())}
        tabbar={demo.demoTabBar(state())}
        dock={demo.demoDock(state())}
        hist={demo.demoHist(state())}
        inspector={demo.demoInspector(state())}
        inspectorContent={demo.demoInspectorContent(state(), update)}
        actions={actions}
      >
        {children()}
      </AppShell>
    </Window>
  );
}

mount(App);
