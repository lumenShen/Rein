// Rein 壳的 NSH 入口：声明窗口、持有演示状态、把交互接到壳的视图模型上。
// 真实实现里状态来自宿主（Rust 领域层 + Host API）；这里用 src/demo 的演示投影让壳跑起来。

import { View, computed, effect, keymap, mount, setColorScheme, signal, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { BodyHeatmap } from "./src/components/BodyHeatmap";
import { AppShell } from "./src/app";
import type { ShellActions } from "./src/app";
import { RoutesView } from "./src/routes";
import { PeriodSwitch } from "./src/pages/agenda/PeriodSwitch";
import { DemoPlaceholderPage } from "./src/pages/DemoPlaceholder";
import { createRouter } from "./src/router";
import {
  detailPath,
  pageForRoute,
  rootPath,
  routeHasDetail,
} from "./src/routeTable";
import type { ShellRouteLocation } from "./src/routeTable";
import { NARROW_BREAK, METRICS } from "./src/theme";
import * as demo from "./src/demo";
import { SOURCE_LABEL } from "./src/theme";
import {
  DEFAULT_REP_SECONDS,
  DEFAULT_REST_SECONDS,
  createSession,
  currentExercise,
  defaultSet,
  sessionReducer,
  sessionStats,
} from "./src/lib/sessionMachine";
import type {
  SessionAction,
  SessionExercise,
  SessionState,
} from "./src/lib/sessionMachine";
import { SessionPage } from "./src/pages/SessionPage";
import {
  buildLibraryProps,
  buildSessionProps,
  sessionExerciseFromLibrary,
  sessionExercisesFromLibrary,
} from "./src/demo/session";
import type { SessionLibraryInput } from "./src/demo/session";
import { exerciseMediaReady, probeExerciseMedia } from "./src/lib/exerciseMedia";
import type { SessionOrigin } from "./src/pages/session/origin";
import { EXERCISE_LIBRARY } from "./src/data/exercises";
import type { DemoItem, DemoPlugin, DemoState, SettingsSyncFacts } from "./src/demo";
import type { TimerCommand, TimerPlanView } from "./src/pages/TimerPage";
import { toAgendaRows } from "./src/host/agendaSource";
import { createHostApi } from "./src/host/config";
import type { ConversationRow, DeviceDto, HttpHostApi } from "./src/host/http";
import type { AgendaBrowseLayout, AgendaMonthMode, AgendaScale } from "./src/pages/AgendaPage";
import type { ListRowView } from "./src/view";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 把毫秒时间戳格式化成 `HH:mm`（AI 气泡的时间标签）。 */
function formatClock(atMs: number): string {
  const date = new Date(atMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// AI 页共用一个会话：每次发消息都新建会话会把上下文拆散，用户看到的是互不相干的两条对话。
// 这里用模块级缓存，第一次发消息时创建，之后复用。
let aiConversation: string | null = null;
const ensureAiConversation = async (api: HttpHostApi): Promise<string> => {
  if (aiConversation) {
    return aiConversation;
  }
  aiConversation = await api.createConversation("AI 对话");
  return aiConversation;
};

// 模块级：`App()` 会被反复调用，连接只做一次。
let hostBootstrapped = false;

/**
 * 连接配置里的账号 id（只读配置，不发请求）。
 *
 * `insecure-dev` 下来自 `x-rein-account`；`ticket` 模式下壳不解码票据，因此是 `null`，
 * 界面显示「账号未知」——不编一个账号出来。
 */
let configuredAccount: string | null | undefined;
function configuredAccountId(): string | null {
  if (configuredAccount === undefined) {
    const api = createHostApi();
    configuredAccount = api === null ? null : api.boundAccountId;
  }
  return configuredAccount;
}

/**
 * 读取会话流的高水位。
 *
 * `GET .../messages` 返回的 `cursor` 是「本页最后一条事件的 seq」，只有把分页读完
 * （`has_more === false`）它才等于流高水位。最多读 10 页：读不完时 `exact: false`，
 * 界面显示 `≥n`（真实的下界，不是精确值），而不是把某一页的游标冒充高水位。
 */
async function readConversationCursor(
  api: HttpHostApi,
  conversationId: string,
): Promise<{ value: number; exact: boolean }> {
  let cursor = 0;
  for (let page = 0; page < 10; page += 1) {
    const result = await api.listMessages(conversationId, cursor, 500);
    cursor = result.cursor;
    if (!result.has_more) {
      return { value: cursor, exact: true };
    }
  }
  return { value: cursor, exact: false };
}

/**
 * 由开场时刻生成一个稳定的 op_id（`op_<uuid>` 形状）。
 *
 * 用开场时刻而不是纯随机：同一场训练重复点「结束」会拿到同一个键，服务端按幂等去重。
 * 形状必须合法——服务端对 `idempotency-key` 做格式校验，`session-123` 会被直接拒绝，
 * 而那个失败在界面上是**看不出来的**（只有一条 console.warn）。
 */
function sessionOpId(startedAt: number): string {
  const hex4 = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  const stamp = startedAt.toString(16).padStart(12, "0");
  const body = `${stamp}${hex4()}`.slice(0, 16);
  return `op_${body.slice(0, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}-${hex4()}-${hex4()}${hex4()}${hex4()}`;
}

function App() {
  const state = signal<DemoState>(demo.initialDemoState());

  // 沉浸模式的状态机单独放一个 signal：它每秒 tick 一次，放进 DemoState 会让整份
  // 演示状态每秒钟被复制一遍。浮层的显隐、放大起点与当前页留在 DemoState 里。
  const sessionMachine = signal<SessionState | null>(null);
  // 浮层挂不挂着单独一个信号：`sessionOverlay()` 只读它，训练中每秒 tick 不会让浮层
  // 重建——重建会重跑 `SessionPage` 的组件体，展开的卡片、打开的抽屉都会被清掉。
  const sessionMounted = signal(false);
  // 动作库视图的筛选状态：单独一个 signal，和状态机一样不塞进 DemoState。
  const sessionLibrary = signal<{
    query: string;
    part: string;
    muscle: string | null;
    tab: "all" | "chosen";
  }>({ query: "", part: "chest", muscle: null, tab: "all" });
  probeExerciseMedia();
  // 真实日程单独放一个 signal：在异步回调里改 `DemoState` 不会触发重绘，
  // 而这个 signal 在渲染时被读取，更新它就会重跑读取它的表达式。
  const plugins = signal<readonly DemoPlugin[]>([]);
  const agendaItems = signal<readonly demo.DemoItem[] | null>(null);
  // 与 `agendaItems` 同理：异步回调里改 `DemoState` 不触发重绘，所以 AI 消息单独放一个 signal。
  const aiMessages = signal<readonly DemoState["messages"][number][] | null>(null);
  // 番茄钟的权威状态在服务端（`ends_at_server_ms` 由服务端算），本地只是投影。
  const timerSnapshot = signal<demo.DemoTimerState | null>(null);
  // 番茄钟「今日记录」的唯一来源：日程流里 `rein.focus` 的条目（服务端在专注结束时写）。
  //
  // 与 `agendaItems` 分开：日程页在真实数据为空时保留演示布局（那是另一件事），而番茄钟
  // 必须显示「今天还没有专注记录」——把「没有记录」渲染成演示数据会让用户以为记录丢了。
  const focusRecords = signal<readonly demo.DemoFocusRecord[]>([]);
  /**
   * 「安排专注」的计划预览（`GET /v1/timer/plan`）。
   *
   * `null` = 还没读到：此时计时页不画计划条，也不编一个「共 4 颗」——排程要读服务端的
   * 日程与当前时刻，本地估出来的数字与真跑起来不一致时，用户会以为计划坏了。
   */
  const focusPlan = signal<TimerPlanView | null>(null);
  // 会话列表：壳没有独立的侧栏，顶部 chips 用它渲染。
  const aiConversations = signal<readonly ConversationRow[]>([]);
  // 设置页的真实数据：设备列表与三条流的游标。
  // 三者都用 `null` 表示「还没读到」，而不是拿空数组 / 0 兜底：
  // 「0 台设备」「0 条事件」都是具体断言，读不到不是 0。
  const settingsDevices = signal<readonly DeviceDto[] | null>(null);
  const settingsDevicesError = signal(false);
  const settingsSync = signal<SettingsSyncFacts | null>(null);
  const settingsSyncError = signal(false);
  const router = createRouter("/agenda");
  const historyVersion = signal(0);
  const clock = signal(new Date());
  // 断点走 `computed`：窗口尺寸每帧都变，但这两个值只在跨过阈值时才变。直接读
  // `windowSize()` 会让 `pageProps()` / `children()` 每帧重跑，整棵页面子树被重建。
  const narrow = computed(() => windowSize().width <= NARROW_BREAK);
  /** 桌面内容列偏窄时，把五个视角从工具栏挪到页面内。 */
  const agendaCompact = computed(() => {
    if (narrow()) return false;
    const rail = state().railCollapsed ? METRICS.railCollapsedW : METRICS.railW;
    return windowSize().width - rail - METRICS.listW < 760;
  });
  const update = (next: (current: DemoState) => DemoState) => state.update(next);

  /**
   * 读取设置页要显示的真实数据：设备列表 + 三条流的游标。
   *
   * 只在「连上宿主」与「打开设置页」时各读一次，不轮询：这些值没有实时性要求，
   * 用户下次打开设置页就会重读。
   */
  const refreshSettings = async () => {
    const api = createHostApi();
    if (!api) {
      settingsDevices.set(null);
      settingsDevicesError.set(true);
      settingsSync.set(null);
      settingsSyncError.set(true);
      return;
    }

    // 设备列表：失败必须与「空列表」分开——空列表是「这个账号还没有配对过设备」，
    // 读取失败是「不知道有没有」。后者不能显示成前者。
    try {
      const list = await api.listDevices();
      settingsDevices.set(list.devices);
      settingsDevicesError.set(false);
    } catch (error) {
      settingsDevices.set(null);
      settingsDevicesError.set(true);
      console.log(`读取设备列表失败：${String(error)}`);
    }

    // 三条流各自独立读取：某一条读不到只把该行置为未知（界面显示 —），
    // 不把其它行一起抹成 0，也不把「读不到」说成 0。
    const agendaCursor = await api
      .listAgenda()
      .then((snapshot) => snapshot.cursor)
      .catch(() => null);
    const conversations = await api
      .listConversations(20)
      .then((list) => list.conversations)
      .catch(() => null);
    const latest = conversations?.[0] ?? null;
    let conversationCursor: number | null = null;
    let conversationCursorExact = true;
    if (latest) {
      try {
        const page = await readConversationCursor(api, latest.conversation_id);
        conversationCursor = page.value;
        conversationCursorExact = page.exact;
      } catch {
        // 会话存在但读不到游标：这一行显示 —，不影响另外两行。
        conversationCursor = null;
      }
    }
    const timerRevision = await api
      .getTimer()
      .then((snapshot) => snapshot.revision)
      .catch(() => null);
    settingsSync.set({
      agendaCursor,
      conversationId: latest?.conversation_id ?? null,
      conversationsFailed: conversations === null,
      conversationCursor,
      conversationCursorExact,
      timerRevision,
    });
    // 三行全部没读到才算整体失败；只要有一行有值，界面就该显示那一行。
    settingsSyncError.set(agendaCursor === null && conversations === null && timerRevision === null);
  };

  /**
   * 读今天的专注记录（服务端日程里 `source_plugin = rein.focus` 的条目）。
   *
   * 时间窗口按**本地**日期算：服务端按 UTC 毫秒返回与窗口相交的条目，跨天的再多由
   * `toFocusRecords` 按本地日期筛一次。窗口只是缩小传输量，不是「今天」的判定者。
   */
  const loadFocusRecords = async (api: HttpHostApi) => {
    const now = new Date();
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const snapshot = await api.listAgenda(dayStart, dayStart + 86_400_000);
    return demo.toFocusRecords(snapshot.items, now);
  };

  /**
   * 读一份「安排专注」的预览。
   *
   * 排程由服务端算（`rein_domain::focus`）：它要读**服务端的**日程与当前时刻，壳只做
   * 「毫秒 → 一句话」的投影。读失败就把预览清空，而不是留着上一次的数字——那会让用户
   * 对着一个早已过期的计划按开始。
   */
  const loadFocusPlan = async (api: HttpHostApi): Promise<TimerPlanView | null> => {
    const dto = await api.getTimerPlan("mode=smart");
    return demo.toFocusPlanView(dto);
  };

  // 启动时尝试连一次宿主，把日程换成真实投影。
  //
  // 三条约束：
  // - 只尝试一次：每次渲染都发请求会把服务端打满；
  // - 失败静默保留演示数据：`nsh test` 的宿主没有网络栈，壳必须仍然可渲染；
  // - 真实数据为空时不替换：空数组会让日程页变成空白，而演示数据至少能说明布局。
  const hostConnected = signal(false);
  const connectHost = () => {
    if (hostBootstrapped) {
      return;
    }
    hostBootstrapped = true;
    const api = createHostApi();
    if (!api) {
      return;
    }
    void (async () => {
      try {
        // 启动竞态：窗口创建与宿主 HTTP 就绪不是同一时刻。只试一次的话，
        // 第一次请求失败就永久停在演示数据上（`hostBootstrapped` 只跑一次）。
        // 真实 516 条的库上就是这么撞上的：服务端在跑，界面却是「喝水 8 杯」。
        let rows: Awaited<ReturnType<typeof fetchAllAgendaRows>> = [];
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            rows = await fetchAllAgendaRows(api);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }
        if (lastError !== null) {
          throw lastError;
        }
        if (rows.length > 0) {
          setAgendaRows(rows);
        }
        hostConnected.set(true);
        // 热力图要等日程到位才有历史可算。失败了不影响主流程（下次进健身页再试）。
        void loadHeatmap();
        // 记录读失败不影响「已连接」：番茄钟页显示空态即可，绝不能退回演示数据。
        try {
          focusRecords.set(await loadFocusRecords(api));
        } catch {
          console.log("专注记录读取失败：今天按「没有记录」显示");
        }
        // 计划预览同理：读不到就不显示计划条，不拿本地时钟估一个数字出来。
        try {
          focusPlan.set(await loadFocusPlan(api));
        } catch {
          console.log("专注计划读取失败：这一次不显示计划预览");
        }
        // 侧栏底部的「已登录 · N 台设备」在用户打开设置页之前就要显示，
        // 所以连上之后就顺手读一次设置页的数据（只读一次，不轮询）。
        void refreshSettings();
        // 顺手恢复最近的对话历史。
        //
        // 没有独立的会话列表界面，所以这里取最近一条会话把消息读回来：
        // 否则每次启动 AI 页都是空的，用户会以为之前的对话丢了。
        // 会话列表本身的 UI 仍缺（见 docs/verification 第 14 节）。
        try {
          const list = await api.listConversations(20);
          aiConversations.set(list.conversations);
          const latest = list.conversations[0];
          if (latest) {
            aiConversation = latest.conversation_id;
            const page = await api.listMessages(latest.conversation_id, 0, 200);
            if (page.messages.length > 0) {
              aiMessages.set(page.messages.map(toAiMessage));
            }
          }
        } catch {
          // 历史恢复失败不算「宿主未连接」：日程已经读到了，AI 历史是加分项。
        }
      } catch {
        // 保留演示数据；连接状态留在 hostLog 里供排查。
        // 诊断信息走 console：它在窗口里不可见，但 `nsh run -v` 能在 dev 日志里看到。
        console.log(`宿主未连接：${api === null ? "配置非法" : "请求失败"}`);
      }
    })();
  };

  // 直接在函数体调用，靠模块级 `hostBootstrapped` 保证只发一次。
  //
  // 不用 `effect(() => connectHost())`：`effect` 的依赖是它内部读取的 signal，
  // 而 `connectHost` 不读任何 signal，依赖为空时这个 effect 不会运行（实测：一次
  // 请求都没发出去）。结果保存到 `agendaItems` 这个 signal 里，它在渲染时被读取，
  // 更新它就会触发重绘——这比改 `DemoState` 可靠，后者在异步回调里不触发重绘。
  connectHost();

  const applyRoute = (location: ShellRouteLocation) => {
    update((s) => {
      const page = pageForRoute(location);
      const next: DemoState = {
        ...s,
        page,
        // 手机上「健身/营养」直接落到内容页（概览 + 最近训练 + 播放键），
        // 而不是先给一屏 41 条记录——那正是用户说过不想要的样子。
        // 窄屏想翻全部记录仍可从顶部入口进列表。
        pane:
          page === "ai" ||
          page === "not-found" ||
          routeHasDetail(location) ||
          // 手机上「日程」必须直接落到视角页（日 / 周 / 月 / 四象限 / 浏览 + 前后翻页 + 今天）。
          // 落到列表屏会让这五个视角与日期导航整体消失——用户看到的是「只有今天的一张清单」，
          // 切一次标签就再也回不来。清单屏在窄屏日程里只作为「搜索」的结果屏存在。
          (narrow() && (page === "agenda" || page === "fitness" || page === "nutrition"))
            ? "content"
            : "list",
        query: "",
        moreOpen: false,
        mobileSearchOpen: false,
        aiHistOpen: false,
        aiHistQuery: "",
        inspectorOpen: false,
        aiSettingsOpen: false,
        selAgenda: null,
        selAgendaDate: null,
        highlightId: null,
      };
      if (location.name === "agenda-item") {
        const itemId = location.params.itemId;
        return s.items.some((item) => item.id === itemId)
          ? { ...next, selAgenda: itemId, selAgendaDate: null, inspectorOpen: true }
          : { ...next, page: "not-found" };
      }
      if (location.name === "timer-preset") {
        const preset = demo.DEMO_PRESETS.find((item) => item.id === location.params.presetId);
        if (!preset) return { ...next, page: "not-found" };
        return {
          ...next,
          selTimer: preset.id,
          timer: {
            ...s.timer,
            status: "idle",
            mode: "focus",
            cycle: 0,
            endsAt: null,
            cfg: {
              focus: preset.focus,
              short: preset.short,
              long: preset.long,
              cycles: preset.cycles,
            },
            remainingMs: preset.focus * 60000,
          },
        };
      }
      if (location.name === "plugin") {
        const pluginId = location.params.pluginId;
        return s.plugins.some((plugin) => plugin.id === pluginId)
          ? { ...next, selPlugin: pluginId }
          : { ...next, page: "not-found" };
      }
      if (location.name === "setting") {
        const sectionId = location.params.sectionId;
        return demo.DEMO_SETTINGS.some((section) => section.id === sectionId)
          ? { ...next, selSetting: sectionId }
          : { ...next, page: "not-found" };
      }
      return next;
    });
  };

  router.subscribe((location) => {
    historyVersion.update((version) => version + 1);
    applyRoute(location);
    // 设置页每次打开都重读一次设备与游标：这些值只在设置页被看见，没必要轮询；
    // 但复用上一次的数字会让用户以为设备/游标没变过。
    if (location.name === "settings") {
      void refreshSettings();
    }
  });

  /* 番茄钟走时 + 状态栏时钟 */
  effect(() => {
    const id = setInterval(() => {
      clock.set(new Date());
      if (state().timer.status === "running") update(demo.demoTimerTick);
      // 收起时计时照走：浮层藏起来了，训练并没有停。
      if (sessionMachine() !== null) dispatchSession({ type: "tick", seconds: 1 });
    }, 1000);
    return () => clearInterval(id);
  });

  effect(() => {
    setColorScheme(state().theme);
  });

  const navigate = (id: string) => {
    if (state().page === id) {
      if (id === "ai") {
        update((s) => ({ ...s, pane: "content", moreOpen: false }));
      } else if (narrow() && id === "agenda") {
        // 窄屏日程的根屏是视角页：再点一次标签只收起浮层与搜索，
        // 不能像其它页那样退回列表屏（那正是「没有周 / 月」的那个状态）。
        if (routeHasDetail(router.current)) router.replace(rootPath(id));
        else {
          update((s) => ({
            ...s,
            pane: "content",
            moreOpen: false,
            mobileSearchOpen: false,
          }));
        }
      } else if (narrow() && state().pane === "content") {
        if (routeHasDetail(router.current)) router.replace(rootPath(id));
        else update((s) => ({ ...s, pane: "list", moreOpen: false }));
      } else {
        update((s) => ({ ...s, moreOpen: false }));
      }
      return;
    }
    router.push(rootPath(id));
  };

  const backToList = () => {
    const page = state().page;
    const previous = router.entries[router.index - 1];
    if (previous && pageForRoute(previous) === page && !routeHasDetail(previous)) router.back();
    else router.replace(rootPath(page));
  };

  // AI 回复现在来自服务端的 Run，而不是 900ms 后的一句演示文案。
  //
  // 轮询而不是推送：NSH 只有 `fetch`，没有 WebSocket。`getRun` 的 `status` 由整条流
  // 推导，所以即使某一页全是 delta 也能正确判断是否已经结束。
  const pollRun = async (api: HttpHostApi, runId: string): Promise<string> => {
    let cursor = 0;
    let text = "";
    for (let round = 0; round < 60; round += 1) {
      const page = await api.getRun(runId, cursor);
      cursor = page.cursor;
      for (const event of page.events) {
        if (event.kind !== "run.delta") {
          continue;
        }
        // 服务端的 delta 载荷字段是 `text`（见 server-core::run 的 `run.delta`）。
        // 同时接受 `text_append` 是为了兼容未来可能的重命名，而不是猜。
        const payload = event.payload as
          | { text?: unknown; text_append?: unknown }
          | null;
        const chunk = payload?.text_append ?? payload?.text;
        if (typeof chunk === "string") {
          text += chunk;
        }
      }
      if (page.status !== "running") {
        return text;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    // 到上限仍 running：把已经收到的内容交给用户，并说明它可能不完整。
    return text.length > 0 ? `${text}

（回复尚未结束）` : "";
  };

  const send = async () => {
    const text = state().composer.trim();
    if (!text || state().aiStreaming) {
      return;
    }
    const now = new Date();
    const at = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const base = aiMessages() ?? state().messages;
    const dayLabel = demo.dayLabel(0);
    aiMessages.set([
      ...base,
      { id: `m${base.length}`, role: "user", text, timeLabel: at, dayLabel },
    ]);
    update((s) => ({
      ...s,
      composer: "",
      aiStreaming: true,
      page: "ai",
      pane: "content",
      moreOpen: false,
    }));

    const api = createHostApi();
    if (!api) {
      update((s) => ({ ...s, aiStreaming: false }));
      return;
    }
    try {
      const conversationId = await ensureAiConversation(api);
      const created = await api.createRun(conversationId, text);
      const reply = await pollRun(api, created.run_id);
      const current = aiMessages() ?? base;
      aiMessages.set([
        ...current,
        {
          id: `m${current.length}`,
          role: "assistant",
          text: reply.length > 0 ? reply : "（服务端没有返回内容）",
          timeLabel: at,
          dayLabel,
        },
      ]);
    } catch (error) {
      const current = aiMessages() ?? base;
      aiMessages.set([
        ...current,
        {
          id: `m${current.length}`,
          role: "assistant",
          text: `（请求失败：${String(error)}）`,
          timeLabel: at,
          dayLabel,
        },
      ]);
    } finally {
      update((s) => ({ ...s, aiStreaming: false }));
    }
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
            ? { ...s, inspectorOpen: false, aiSettingsOpen: false, selAgenda: null, selAgendaDate: null }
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

  // 「新建日程」：在当前时间的下一个整点建一条一小时的日程并写进服务端。
  //
  // 为什么先不去做完整表单：写路径最需要先验证的是「壳 -> 服务端 -> 权威回读」这条链路，
  // 而表单的字段校验、时间选择器、重复规则各是一次独立工作。这里给出最小可用的写入，
  // 用户能看到一条真实日程出现在列表里，再逐步把这个入口换成正式表单。
  const createAgendaItem = async () => {
    const api = createHostApi();
    if (!api) {
      console.log("新建日程失败：宿主配置非法");
      return;
    }
    const now = new Date();
    const start = new Date(now.getTime());
    start.setHours(now.getHours() + 1, 0, 0, 0);
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    try {
      await api.saveAgendaItem({
        title: "新日程",
        start_at_utc: start.getTime(),
        end_at_utc: end.getTime(),
        status: "confirmed",
        // 显式标注来源：服务端缺省是 `rein.timetable`（课表），
        // 不传的话用户手动建的日程会显示成"来源 课表"，与事实不符。
        source_plugin: "rein.manual",
      });
      const rows = await fetchAllAgendaRows(api);
      setAgendaRows(rows);
      // 跳到新日程所在的那一天。
      //
      // 不这么做的话，深夜里点「新建日程」会把它放在次日 00:00，而界面仍停在今天，
      // 用户看到「0 项」以为自己点失败了。这不是数据问题，是反馈问题。
      const created = rows.find((row) => row.title === "新日程");
      if (created) {
        update((current) => ({ ...current, dayOffset: created.day }));
      }
    } catch (error) {
      // 失败时不清空列表：用户至少还能看到上一次成功读到的数据。
      console.log(`新建日程失败：${String(error)}`);
    }
  };

  const toDemoTimer = (snap: {
    status: string;
    mode: string;
    cycle_index: number;
    remaining_ms: number | null;
    ends_at_server_ms: number | null;
    config: { focus_ms: number; short_break_ms: number; long_break_ms: number; cycles_before_long_break: number };
  }): demo.DemoTimerState => ({
    status: snap.status as demo.DemoTimerState["status"],
    mode: snap.mode as demo.DemoTimerState["mode"],
    cycle: snap.cycle_index,
    // 服务端在 idle 时没有 remaining：退回该模式的完整时长，避免显示 0。
    remainingMs: snap.remaining_ms ?? snap.config.focus_ms,
    endsAt: snap.ends_at_server_ms,
    cfg: {
      focus: Math.round(snap.config.focus_ms / 60000),
      short: Math.round(snap.config.short_break_ms / 60000),
      long: Math.round(snap.config.long_break_ms / 60000),
      cycles: snap.config.cycles_before_long_break,
    },
  });

  const refreshTimer = async (api: HttpHostApi) => {
    const snapshot = await api.getTimer();
    timerSnapshot.set(toDemoTimer(snapshot));
  };

  // 番茄钟命令发给服务端，再用返回的权威状态覆盖本地。
  //
  // 不先本地乐观更新：`start` 的 `ends_at` 必须由服务端算，否则本机时钟偏差会让
  // 倒计时在另一台设备上对不上。代价是点下去到界面变化之间有一次往返。
  const runTimerCommand = async (command: TimerCommand) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    try {
      timerSnapshot.set(toDemoTimer(await api.getTimer()));
    } catch {
      return;
    }
    try {
      await api.sendTimerCommand(command);
      await refreshTimer(api);
      // 结束一个专注段时服务端会向日程流写一条 `rein.focus` 记录：立刻读回来，
      // 否则用户要等下一次启动才看见「今日记录」变了（或被误以为没记录）。
      try {
        focusRecords.set(await loadFocusRecords(api));
        // 阶段切换会改配置/轮次/擅长，计划条必须跟着重算：否则用户刚跑完一颗，
        // 下面还写着「共 4 颗」的旧计划。
        focusPlan.set(await loadFocusPlan(api));
        const rows = await fetchAllAgendaRows(api);
        if (rows.length > 0) {
          setAgendaRows(rows);
        }
      } catch {
        // 记录刷新失败只影响历史展示：番茄钟状态已经用服务端快照覆盖过了。
      }
    } catch (error) {
      console.log(`番茄钟命令失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
    }
  };

  const removeAgendaItem = async (itemId: string) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    try {
      await api.deleteAgendaItem(itemId);
      setAgendaRows(await fetchAllAgendaRows(api));
      // 关掉详情：条目已经不存在了，留着一个指向已删除对象的浮层只会让人以为删失败了。
      update((current) => ({ ...current, inspectorOpen: false, selAgenda: null }));
    } catch (error) {
      console.log(`删除日程失败：${String(error)}`);
    }
  };

  // 整体平移一条日程。
  //
  // 用「同一 item_id 再 POST」实现更新：服务端会把它当作 upsert 并 revision+1，
  // 不需要单独的 PATCH 端点。这里的 `day`/`start` 是壳的本地投影（相对今天的偏移 +
  // 当天分钟数），必须先转成 UTC 毫秒再发出去。
  const shiftAgendaItem = async (itemId: string, deltaMinutes: number) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    const rows = agendaItems() ?? state().items;
    const row = rows.find((candidate) => candidate.id === itemId);
    if (!row) {
      return;
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = todayStart + row.day * 86_400_000;
    const shift = deltaMinutes * 60_000;
    try {
      await api.saveAgendaItem({
        item_id: itemId,
        title: row.title,
        start_at_utc: dayStart + row.start * 60_000 + shift,
        end_at_utc: dayStart + row.end * 60_000 + shift,
        status: row.status,
        // 更新是整体替换：不带这两项就会把备注清空、把来源改成缺省的「课表」。
        note: row.note ?? null,
        source_plugin: row.source,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
    } catch (error) {
      console.log(`调整日程失败：${String(error)}`);
    }
  };

  const toAiMessage = (message: {
    message_id: string;
    role: string;
    text: string;
    created_at: number;
  }): DemoState["messages"][number] => ({
    id: message.message_id,
    role: message.role === "assistant" ? "assistant" : "user",
    text: message.text,
    timeLabel: formatClock(message.created_at),
    dayLabel: demo.dayLabel(0),
  });

  const switchConversation = async (conversationId: string) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    aiConversation = conversationId;
    try {
      const page = await api.listMessages(conversationId, 0, 200);
      aiMessages.set(page.messages.map(toAiMessage));
    } catch (error) {
      console.log(`切换会话失败：${String(error)}`);
    }
  };

  const renameAgendaItem = async (itemId: string, title: string) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    const rows = agendaItems() ?? state().items;
    const row = rows.find((candidate) => candidate.id === itemId);
    if (!row) {
      return;
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = todayStart + row.day * 86_400_000;
    try {
      await api.saveAgendaItem({
        item_id: itemId,
        title,
        status: row.status,
        start_at_utc: dayStart + row.start * 60_000,
        end_at_utc: dayStart + row.end * 60_000,
        // 同上：不带就会丢备注与来源。
        note: row.note ?? null,
        source_plugin: row.source,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
    } catch (error) {
      console.log(`修改标题失败：${String(error)}`);
    }
  };

  /** 保存备注。空串写成 `null`，让「没有备注」只有一种表示。 */
  const saveAgendaNote = async (itemId: string, note: string) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    const rows = agendaItems() ?? state().items;
    const row = rows.find((candidate) => candidate.id === itemId);
    if (!row) {
      return;
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = todayStart + row.day * 86_400_000;
    try {
      await api.saveAgendaItem({
        item_id: itemId,
        title: row.title,
        status: row.status,
        start_at_utc: dayStart + row.start * 60_000,
        end_at_utc: dayStart + row.end * 60_000,
        note: note.length > 0 ? note : null,
        source_plugin: row.source,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
    } catch (error) {
      console.log(`保存备注失败：${String(error)}`);
    }
  };

  // ---- 沉浸模式 ----
  //
  // 浮层（`SessionPage`）盖在壳之上：点播放键时从被点的那张卡片长到全屏，收起时缩回去。
  // 这里只管状态与宿主往返；展示字段由 `src/demo/session.ts` 投影。

  const openSession = () => {
    sessionMachine.set(null);
    sessionMounted.set(true);
    update((current) => ({
      ...current,
      sessionOrigin: null,
      sessionPage: "status",
      sessionChosen: [],
    }));
    sessionLibrary.set({ query: "", part: "chest", muscle: null, tab: "all" });
  };

  /**
   * 从一条历史训练直接开练（健身页卡片右侧的播放键）。
   *
   * 明细来自迁移时写入的 `workout.exercises`。没有明细就**不开一场空训练**——
   * 那比按钮不可用更糟：用户以为数据丢了。
   *
   * `origin` 是被点的那张卡片的矩形：浮层从它长到全屏。
   */
  const startSessionFromItem = (id: string, origin: SessionOrigin | null) => {
    const item = (agendaItems() ?? []).find((row) => row.id === id);
    const detail = item?.workoutExercises ?? [];
    if (detail.length === 0) {
      return;
    }
    const exercises: SessionExercise[] = detail.map((exercise) => {
      // 动作名对得上动作库才拿得到器械、口径与说明；自建动作对不上就留空。
      const entry = EXERCISE_LIBRARY.find(
        (candidate) => candidate.name === exercise.name || candidate.name_en === exercise.name,
      );
      const sets = exercise.sets.map((set) =>
        defaultSet({
          kind: set.warmup ? ("warmup" as const) : ("work" as const),
          weightKg: set.weight_kg ?? null,
          // 历史里的重量就是这一场的计划值：状态板要同时显示「计划」与「实际」。
          plannedWeightKg: set.weight_kg ?? null,
          reps: set.reps ?? null,
          restSec: DEFAULT_REST_SECONDS,
        }),
      );
      return {
        id: entry?.id ?? `${id}:${exercise.name}`,
        name: exercise.name,
        equipment: entry?.equipment ?? "",
        note: "",
        repSec: DEFAULT_REP_SECONDS,
        sets: sets.length === 0 ? [defaultSet()] : sets,
      };
    });
    sessionMachine.set(createSession(exercises, { title: item?.title ?? "训练" }));
    sessionMounted.set(true);
    // 开练后动作库的筛选从头来：上一场的搜索词留在输入框里只会让人以为搜不到东西。
    sessionLibrary.set({ query: "", part: "chest", muscle: null, tab: "all" });
    update((current) => ({
      ...current,
      sessionOrigin: origin,
      sessionPage: "status",
    }));
    void loadAdvice(exercises[0]?.name ?? "");
  };

  /**
   * 动作库里的加号。
   *
   * 自选动作时是「选中 / 取消选中」；训练中直接往这一场里追加——已经在这场里的
   * 动作不再重复加（练到一半删动作会把记录弄乱，所以只加不删）。
   */
  const toggleLibraryExercise = (id: string) => {
    const machine = sessionMachine();
    if (machine === null || machine.phase === "done") {
      update((current) => ({
        ...current,
        sessionChosen: current.sessionChosen.includes(id)
          ? current.sessionChosen.filter((item) => item !== id)
          : [...current.sessionChosen, id],
      }));
      return;
    }
    if (machine.exercises.some((exercise) => exercise.id === id)) {
      return;
    }
    const exercise = sessionExerciseFromLibrary(id);
    if (exercise === null) {
      return;
    }
    dispatchSession({ type: "addExercise", exercise });
  };

  const startSession = () => {
    sessionMachine.set(
      createSession(sessionExercisesFromLibrary(state().sessionChosen), { title: "自选训练" }),
    );
    sessionLibrary.set({ query: "", part: "chest", muscle: null, tab: "all" });
    update((current) => ({
      ...current,
      sessionOrigin: null,
      sessionPage: "status",
    }));
    sessionMounted.set(true);
    const first = sessionMachine()?.exercises[0]?.name;
    if (first !== undefined) {
      void loadAdvice(first);
    }
  };

  /** 收起：只把浮层藏起来，状态机继续走（健身页的恢复胶囊能回到场上）。 */
  const leaveSession = () => {
    sessionMounted.set(false);
  };

  /**
   * 取肌肉热力图（10 个评估组的周容量）。
   *
   * 和重量建议同一个端点：壳把历史送来，服务端跑「练够分」并给出 5 档热力。
   * 不带动作清单（`exercises: []`）——热力图是整个身体的状态，不是某一场课的。
   *
   * 用函数声明而不是 const：启动流程比这里早，靠提升才能调用。
   */
  async function loadHeatmap() {
    const api = createHostApi();
    if (api === null) {
      return;
    }
    try {
      const response = await api.requestAdvice({ exercises: [], history: buildHistory() });
      const heat = response.heatmap;
      const groups = heat?.groups;
      if (heat === undefined || groups === undefined) {
        return;
      }
      update((current) => ({
        ...current,
        heatmap: {
          average: heat.average ?? 0,
          summary: heat.summary ?? "",
          groups: groups.map((group) => ({
            key: group.key ?? "",
            label: group.label ?? "",
            score: group.score ?? 0,
            level: group.level ?? 0,
            band: group.band ?? "",
            sets: group.sets ?? 0,
          })),
        },
      }));
    } catch (error) {
      console.warn("肌肉热力图获取失败：", error);
    }
  }

  const buildHistory = () => {
    const history: {
      date: string;
      name: string;
      weight_kg: number | null;
      reps: number | null;
      workout_id: number;
    }[] = [];
    let workoutId = 0;
    for (const item of agendaItems() ?? []) {
      if (item.workoutExercises === undefined) {
        continue;
      }
      workoutId += 1;
      const date = demo.dateKeyForOffset(item.day);
      for (const exercise of item.workoutExercises) {
        for (const set of exercise.sets) {
          history.push({
            date,
            name: exercise.name,
            weight_kg: set.weight_kg,
            reps: set.reps,
            workout_id: workoutId,
          });
        }
      }
    }
    return history;
  };

  /** 取某个动作的重量建议（服务端算，壳只显示）。 */
  const loadAdvice = async (name: string) => {
    const api = createHostApi();
    if (api === null || name.length === 0) {
      return;
    }
    if (state().sessionAdvice?.name === name) {
      return;
    }
    try {
      const response = await api.requestAdvice({ exercises: [name], history: buildHistory() });
      const first = response.per_exercise?.[0];
      if (first === undefined) {
        return;
      }
      update((current) => ({
        ...current,
        sessionAdvice: {
          name,
          suggestedWeight: first.suggested_weight ?? null,
          suggestedReps: first.suggested_reps ?? null,
          lastWeight: first.last_weight ?? null,
          lastReps: first.last_reps ?? null,
          lastDate: first.last_date ?? null,
          baselineE1rm: first.baseline_e1rm ?? null,
          note: (first.rationale ?? [])[0] ?? "",
        },
      }));
    } catch (error) {
      console.warn("重量建议获取失败：", error);
    }
  };

  /**
   * 结束训练并落库。
   *
   * **不新建存储**：日程条目本来就带 `workout` 明细，健身页也是从它读的。
   * 存成一条日程，练完立刻能在「最近训练」里看到，和迁移来的历史训练是同一形状。
   *
   * 一组都没完成的训练不存——空训练只会污染历史。
   */
  const saveSession = async (machine: SessionState) => {
    const doneSets = machine.exercises.flatMap((exercise) =>
      exercise.sets.filter((set) => set.done && !set.skipped),
    );
    if (doneSets.length === 0) {
      return;
    }
    const api = createHostApi();
    if (api === null) {
      return;
    }

    // 按动作分组，保持计划里的顺序；只存**做完的**组：跳过的组不该出现在历史里。
    const exercises = machine.exercises
      .map((exercise) => ({
        name: exercise.name,
        sets: exercise.sets
          .filter((set) => set.done && !set.skipped)
          .map((set) => ({
            weight_kg: set.weightKg,
            reps: set.reps,
            warmup: set.kind === "warmup",
          })),
      }))
      .filter((exercise) => exercise.sets.length > 0);

    const first = machine.exercises[0]?.name ?? "训练";
    // 用**实际练过的**动作数，不是计划里的动作数：计划 9 个只做了 1 个，
    // 标题写「等 9 个动作」会让历史记录说谎。
    const generated = exercises.length <= 1 ? first : `${first} 等 ${exercises.length} 个动作`;
    // 编辑页改过标题就尊重用户的写法；留空才退回生成的那句。
    const title = machine.title.trim().length > 0 ? machine.title.trim() : generated;
    const endedAt = Date.now();
    try {
      await api.saveAgendaItem(
        {
          title,
          status: "completed",
          priority: "normal",
          all_day: false,
          start_at_utc: machine.startedAt,
          end_at_utc: Math.max(endedAt, machine.startedAt + 60_000),
          source_plugin: "rein.fitness",
          source_entity_id: `app:session:${machine.startedAt}`,
          workout: { exercises },
        },
        // 幂等键绑定开场时刻：重复点「结束」不会写出两条训练。
        // **必须是 `op_<uuid>`**：服务端会按格式拒绝其它形状（PROTOCOL_INVALID_FRAME），
        // 而且这个错误只出现在控制台，界面看不出失败。
        sessionOpId(machine.startedAt),
      );
      setAgendaRows(await fetchAllAgendaRows(api));
      // 刚练完，热力图必须立刻变——否则用户看到的是上一次的状态。
      void loadHeatmap();
    } catch (error) {
      console.warn("训练保存失败：", error);
    }
  };

  /** 结束当前训练：清本地状态 + 回健身页 + 落库。 */
  const finishSessionAndSave = () => {
    const machine = sessionMachine();
    if (machine === null) {
      return;
    }
    // 先把本地收干净：保存失败也不能让用户卡在「已结束」的浮层里。
    sessionMachine.set(null);
    sessionMounted.set(false);
    update((current) => ({ ...current, sessionOrigin: null }));
    navigate("fitness");
    void saveSession(machine);
  };

  const dispatchSession = (action: SessionAction) => {
    const current = sessionMachine();
    if (current === null) {
      return;
    }
    const next = sessionReducer(current, action);
    if (next.phase === "done" && current.phase !== "done") {
      const anyDone = next.exercises.some((exercise) =>
        exercise.sets.some((set) => set.done),
      );
      if (anyDone) {
        // **做完最后一组就保存**：这一步不做的话，用户练完整场直接回到选动作页，
        // 数据一句不留。保存后回健身页，新记录就在「最近训练」最上面。
        sessionMachine.set(null);
        sessionMounted.set(false);
        update((saved) => ({ ...saved, sessionOrigin: null }));
        navigate("fitness");
        void saveSession(next);
        return;
      }
    }
    sessionMachine.set(next);
    const before = currentExercise(current)?.name;
    const after = currentExercise(next)?.name;
    if (after !== undefined && after !== before) {
      void loadAdvice(after);
    }
  };

  /** 收起后健身页上的恢复胶囊：一行说清「哪一场、做到哪」。 */
  const sessionResume = () => {
    const machine = sessionMachine();
    if (machine === null || sessionMounted()) {
      return null;
    }
    const stats = sessionStats(machine);
    return { name: machine.title, progress: `${stats.doneSets}/${stats.totalSets} 组` };
  };

  const resumeSession = () => {
    sessionMounted.set(true);
  };

  /**
   * 切换「完成 / 未完成」。
   *
   * v3 在 2026-12-11 之前没有「已完成」状态，v2 里勾掉的待办只能显示成
   * 「已取消」——用户看到做完的事被取消。现在领域层有 `AgendaStatus::Completed`，
   * 这里把它暴露成一个可点的操作。
   */
  const toggleAgendaDone = async (itemId: string) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    const rows = agendaItems() ?? state().items;
    const row = rows.find((candidate) => candidate.id === itemId);
    if (!row) {
      return;
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = todayStart + row.day * 86_400_000;
    const nextStatus = row.status === "completed" ? "confirmed" : "completed";
    try {
      await api.saveAgendaItem({
        item_id: itemId,
        title: row.title,
        status: nextStatus,
        start_at_utc: dayStart + row.start * 60_000,
        end_at_utc: dayStart + row.end * 60_000,
        note: row.note ?? null,
        source_plugin: row.source,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
    } catch (error) {
      console.log(`切换完成状态失败：${String(error)}`);
    }
  };

  // 导出本账号数据。
  //
  // 文件落在「应用数据目录」——`fs/promises` 的默认写根，不需要额外 capability。
  // 单文件上限 8 MiB：超过时 writeFile 会抛 RangeError，这里把错误原样报给用户，
  // 而不是截断后假装成功（半份备份比失败更糟）。
  const exportData = async () => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    try {
      const text = await api.exportAccount();
      const { writeFile } = await import("fs/promises");
      await writeFile("rein-export.ndjson", text);
      // `DemoState` 没有能显示结果的字段，所以只写日志——不要为了一句提示
      // 凭空造一个没人读的状态，那会让「有反馈」看起来成立而实际没有。
      console.log(`导出成功：rein-export.ndjson（${text.length} 字节）`);
    } catch (error) {
      console.log(`导出失败：${String(error)}`);
    }
  };

  // 删除本账号的全部业务数据。不可逆，所以走两段式确认（见 `DemoState::pendingWipe`）。
  const deleteAccountData = async () => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    try {
      const result = await api.deleteAccount();
      console.log(
        `账号数据已删除：events=${String(result.events)} conversations=${String(result.conversations)}`,
      );
      setAgendaRows([]);
      aiMessages.set([]);
      aiConversations.set([]);
      aiConversation = null;
      update((current) => ({ ...current, pendingWipe: false, inspectorOpen: false, selAgenda: null }));
    } catch (error) {
      console.log(`删除账号失败：${String(error)}`);
      update((current) => ({ ...current, pendingWipe: false }));
    }
  };


  /**
   * 从真实日程行聚合出「来源插件」。
   *
   * 服务端没有插件注册表，所以能观测到的只有：**哪些 source_plugin 产出过条目**、
   * 各自多少条、用过哪些 action_route。四态里的「已启用 / 已授权 / 当前端受支持」
   * 无从判断，界面因此只显示「产生过条目」一项——宁可少说，不要编一个
   * 看起来完整的安装状态（`docs/verification/2026-12-11-ui-audit.md` 记录了这个教训）。
   */
  const derivePlugins = (rows: readonly DemoItem[]): readonly DemoPlugin[] => {
    const bySource = new Map<string, { count: number; routes: Set<string> }>();
    for (const row of rows) {
      const entry = bySource.get(row.source) ?? { count: 0, routes: new Set<string>() };
      entry.count += 1;
      if (row.route !== undefined && row.route.length > 0) {
        // 只留前两段，`v2://category/work` → `v2://category`，避免把每个具体值都列成能力。
        entry.routes.add(row.route.split("/").slice(0, 3).join("/"));
      }
      bySource.set(row.source, entry);
    }
    return [...bySource.entries()]
      .sort((left, right) => right[1].count - left[1].count)
      .map(([id, entry]) => ({
        id,
        name: SOURCE_LABEL[id] ?? id,
        version: "—",
        installed: true,
        enabled: true,
        entitled: true,
        supported: true,
        caps: [...entry.routes].sort(),
        granted: [...entry.routes].sort(),
      }));
  };

  /** 日程行的唯一写入口：顺带刷新来源插件列表，避免两处数据漂移。 */
  const setAgendaRows = (rows: readonly DemoItem[]) => {
    agendaItems.set(rows);
    plugins.set(derivePlugins(rows));
  };

  /**
   * 分页拉全部日程。
   *
   * 服务端默认每页 200 条（上限 500），只拉第一页会让较早的日期在界面上永远
   * 看不到——真实 516 条的库上验证过：翻到有数据的日期显示「0 项」。
   *
   * 抽成一个函数而不是在四处各写一遍：写操作后的刷新（改名、切状态、存备注、
   * 延后）都必须拉全，漏掉任何一处就会把「刚改完的条目在列表里消失」这种
   * 更离谱的问题带回来。
   */
  const fetchAllAgendaRows = async (api: NonNullable<ReturnType<typeof createHostApi>>) => {
    const all: Awaited<ReturnType<typeof api.listAgenda>>["items"] = [];
    let offset = 0;
    // 上限只是防御：正常情况下 `has_more` 会在几页内变 false。
    for (let page = 0; page < 100; page += 1) {
      const snapshot = await api.listAgenda(undefined, undefined, offset);
      all.push(...snapshot.items);
      if (!snapshot.has_more || snapshot.items.length === 0) {
        break;
      }
      offset += snapshot.items.length;
    }
    return toAgendaRows(all, new Date());
  };

  const actions: ShellActions = {
    onNavigate: navigate,
    onToggleRail: () => update((s) => ({ ...s, railCollapsed: !s.railCollapsed })),
    onToolbarAction: (id) => {
      if (id === "newAgenda") {
        void createAgendaItem();
      } else if (id === "historyBack") {
        router.back();
      } else if (id === "historyForward") {
        router.forward();
      } else if (id === "prevPeriod") {
        update((s) => ({
          ...s,
          dayOffset: demo.stepAgendaOffset(s.agendaView, s.dayOffset, -1),
          selAgenda: null,
          selAgendaDate: null,
          inspectorOpen: false,
        }));
      } else if (id === "today") {
        update((s) => ({
          ...s,
          dayOffset: 0,
          selAgenda: null,
          selAgendaDate: null,
          inspectorOpen: false,
        }));
      } else if (id === "nextPeriod") {
        update((s) => ({
          ...s,
          dayOffset: demo.stepAgendaOffset(s.agendaView, s.dayOffset, 1),
          selAgenda: null,
          selAgendaDate: null,
          inspectorOpen: false,
        }));
      } else if (id === "aiSettings") {
        update((s) => ({ ...s, aiSettingsOpen: !s.aiSettingsOpen, inspectorOpen: false }));
      } else if (id === "aiHistory") {
        update((s) => ({ ...s, aiHistOpen: !s.aiHistOpen }));
      } else if (id === "closeSearch") {
        update((s) => ({
          ...s,
          mobileSearchOpen: false,
          query: "",
          // 窄屏日程的清单屏只因搜索而存在：关掉搜索就回到视角页。
          pane: narrow() && s.page === "agenda" ? "content" : s.pane,
        }));
      } else if (id === "backToList") {
        backToList();
      } else if (id.startsWith("timer:")) {
        void runTimerCommand(id.slice("timer:".length) as TimerCommand);
      }
    },
    onToolbarSegment: (id) => {
      if (id.startsWith("scale:")) {
        const view = id.slice("scale:".length) as AgendaScale;
        update((s) => ({
          ...s,
          agendaView: view,
          selAgenda: null,
          selAgendaDate: null,
          inspectorOpen: false,
        }));
      } else if (id.startsWith("pluginFilter:")) {
        const filter = id.slice("pluginFilter:".length) as DemoState["pluginFilter"];
        update((s) => ({ ...s, pluginFilter: filter }));
      }
    },
    onSearchChange: (value) => update((s) => ({ ...s, query: value })),
    onListRow: (row: ListRowView) => {
      const page = state().page;
      if (page === "agenda") {
        update((s) => ({
          ...s,
          selAgenda: row.id,
          selAgendaDate: demo.dateKeyForOffset(s.dayOffset),
          inspectorOpen: true,
          aiSettingsOpen: false,
          pane: "content",
        }));
      } else if (page === "fitness" && row.id === "__all_records") {
      navigate("fitness-all");
    } else if (page === "fitness" || page === "nutrition") {
        // 选中项在页面顶部展开成详情卡，不打开侧边详情面板：
        // 那套面板是日程的行内编辑器（改名/改时间），在这里出现会让人以为
        // 训练记录能被就地编辑。
        update((s) => ({ ...s, selAgenda: row.id, pane: "content" }));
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
    onToggleMobileSearch: () =>
      update((s) => {
        const next = !s.mobileSearchOpen;
        // 窄屏日程：搜索只对清单屏生效（视角页的周期投影不吃 query），所以开搜索要落到
        // 清单屏、关搜索回到视角页——否则搜索条是个点了没反应的死控件。
        if (narrow() && s.page === "agenda") {
          return { ...s, mobileSearchOpen: next, pane: next ? "list" : "content", moreOpen: false };
        }
        return { ...s, mobileSearchOpen: next };
      }),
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
      update((s) => ({ ...s, inspectorOpen: false, aiSettingsOpen: false, selAgenda: null, selAgendaDate: null })),
  };

  const pageProps = () => {
    const s = state();
    const isNarrow = narrow();
    return {
      agenda: {
        ...demo.demoAgendaProps(
          agendaItems() ? { ...s, items: agendaItems() ?? s.items } : s,
          isNarrow,
          agendaCompact(),
        ),
        onSelectItem: (id: string, dateKey: string) => {
          // 顺手把标题草稿初始化成当前标题，用户点开就能直接改。
          const current = (agendaItems() ?? state().items).find(
            (candidate) => candidate.id === id,
          );
          update((prev) => ({
            ...prev,
            selAgenda: id,
            selAgendaDate: dateKey,
            inspectorOpen: true,
            aiSettingsOpen: false,
            inspectorTitle: current?.title ?? "",
          }));
        },
        onSelectDay: (dateKey: string) =>
          update((current) => ({
            ...current,
            dayOffset: demo.offsetForKey(dateKey),
            selAgenda: null,
            selAgendaDate: null,
            inspectorOpen: false,
          })),
        onOpenDay: (dateKey: string) =>
          update((current) => ({
            ...current,
            agendaView: "day",
            dayOffset: demo.offsetForKey(dateKey),
            selAgenda: null,
            selAgendaDate: null,
            inspectorOpen: false,
          })),
        onStep: (direction: -1 | 1) =>
          update((current) => ({
            ...current,
            dayOffset: demo.stepAgendaOffset(current.agendaView, current.dayOffset, direction),
            selAgenda: null,
            selAgendaDate: null,
            inspectorOpen: false,
          })),
        onViewChange: (view: AgendaScale) =>
          update((current) => ({
            ...current,
            agendaView: view,
            selAgenda: null,
            selAgendaDate: null,
            inspectorOpen: false,
          })),
        onMonthModeChange: (mode: AgendaMonthMode) =>
          update((current) => ({ ...current, agendaMonthMode: mode })),
        onBrowseLayoutChange: (layout: AgendaBrowseLayout) =>
          update((current) => ({ ...current, agendaBrowseLayout: layout })),
        onToday: () =>
          update((current) => ({
            ...current,
            dayOffset: 0,
            selAgenda: null,
            selAgendaDate: null,
            inspectorOpen: false,
          })),
      },
      ai: {
        ...demo.demoAiProps(
          aiMessages() ? { ...s, messages: aiMessages() ?? s.messages } : s,
          isNarrow,
        ),
        // 会话切换条：只显示最近 6 个，再多就挤占消息区。
        conversations: aiConversations()
          .slice(0, 6)
          .map((row) => ({
            id: row.conversation_id,
            title: row.title ?? "未命名会话",
            active: row.conversation_id === aiConversation,
          })),
        onSelectConversation: (conversationId: string) => void switchConversation(conversationId),
      },
      timer: {
        ...demo.demoTimerProps(
          timerSnapshot() ? { ...s, timer: timerSnapshot() ?? s.timer } : s,
          focusRecords(),
        ),
        // 计划预览由服务端排（见 `loadFocusPlan`）；`null` 时不画计划条。
        plan: focusPlan(),
        onCommand: (command: TimerCommand) => void runTimerCommand(command),
      },
      // 插件页只显示可观测的事实（哪些 source_plugin 产出过条目）。
      // `onToggleState` / `onHostApiCall` 已移除：服务端没有可写的插件状态、
      // 也没有可调用的 host API，保留它们只会给出「点了没反应」的按钮。
      plugins: demo.demoPluginsProps({
        ...s,
        // 实时条目：`state().items` 是演示种子，用它算出来的「使用情况」全是假的
        // （健身会显示 2 条，实际有 117 条）。
        items: agendaItems() ?? s.items,
        plugins: plugins(),
      }),
      "fitness-all": {
        ...demo.demoCollectionProps(
          agendaItems() ?? s.items,
          demo.FITNESS_CONFIG,
          s.selAgenda ?? undefined,
          narrow(),
        ),
        onPlay: startSessionFromItem,
        resume: sessionResume(),
        onResume: resumeSession,
      },
      fitness: {
        // 桌面端热力图在左二栏，主页面不再重复画一份；窄屏才落回主页。
        ...demo.fitnessHomeProps(
          agendaItems() ?? s.items,
          narrow() ? s.heatmap : null,
          narrow(),
        ),
        onQuickAction: (id: string) => {
          if (id === "records") {
            navigate("fitness-all");
            return;
          }
          openSession();
        },
        onPlay: startSessionFromItem,
        onAllCourses: () => navigate("fitness-all"),
        resume: sessionResume(),
        onResume: resumeSession,
      },
      nutrition: demo.demoCollectionProps(
        agendaItems() ?? s.items,
        demo.NUTRITION_CONFIG,
        s.selAgenda ?? undefined,
        narrow(),
      ),
      settings: {
        ...demo.demoSettingsProps(s, {
          accountId: configuredAccountId(),
          connected: hostConnected(),
          devices: settingsDevices(),
          devicesError: settingsDevicesError(),
          sync: settingsSync(),
          syncError: settingsSyncError(),
        }),
        onAction: (id: string) => {
          if (id === "settings-retry") {
            void refreshSettings();
            return;
          }
          if (id === "export") {
            void exportData();
          }
          if (id === "wipe") {
            if (!state().pendingWipe) {
              update((current) => ({ ...current, pendingWipe: true }));
              return;
            }
            void deleteAccountData();
          }
        },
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

  /**
   * 动作库的输入。
   *
   * 状态机每秒 tick 一次，但动作库这一屏只在筛选或已选变化时才需要重画：所以先算一个
   * key，key 没变就原样返回上一份。否则每秒都会重建一遍列表（图片重新解码、滚动跳动）。
   */
  const sessionLibraryKey = computed(() => {
    const machine = sessionMachine();
    const running = machine !== null && machine.phase !== "done";
    const ids = running ? machine.exercises.map((exercise) => exercise.id) : state().sessionChosen;
    const library = sessionLibrary();
    return JSON.stringify([
      library.query,
      library.part,
      library.muscle,
      library.tab,
      ids,
      running,
      exerciseMediaReady(),
    ]);
  });
  const sessionLibraryInput = computed<{
    key: string;
    view: ReturnType<typeof buildLibraryProps>;
  }>((previous) => {
    const key = sessionLibraryKey();
    if (previous !== undefined && previous.key === key) {
      return previous;
    }
    const machine = sessionMachine();
    const running = machine !== null && machine.phase !== "done";
    const library = sessionLibrary();
    return {
      key,
      view: buildLibraryProps({
        query: library.query,
        part: library.part,
        muscle: library.muscle,
        tab: library.tab,
        chosenIds: running ? machine.exercises.map((exercise) => exercise.id) : state().sessionChosen,
        locked: running,
        mediaReady: exerciseMediaReady(),
        onQueryChange: (query) => sessionLibrary.update((current) => ({ ...current, query })),
        onSelectPart: (part) =>
          sessionLibrary.update((current) => ({ ...current, part, muscle: null })),
        onSelectMuscle: (muscle) => sessionLibrary.update((current) => ({ ...current, muscle })),
        onSelectTab: (tab) => sessionLibrary.update((current) => ({ ...current, tab })),
        onToggle: toggleLibraryExercise,
        // 训练中这个按钮只是「关掉动作库」（`SessionPage` 自己收口），自选时才是开练。
        onPrimary: () => {
          if (!running) {
            startSession();
          }
        },
      }),
    };
  });

  /**
   * 沉浸浮层的视图模型。
   *
   * `computed`：依赖（状态机、页码、建议、已选动作）变了才重算，读它的属性表达式
   * 拿到的是新值，而 `SessionPage` 这棵树的元素只创建一次——局部状态（展开的卡片、
   * 打开的抽屉、拖动中的卡片）才不会被每秒的 tick 清掉。
   */
  const sessionView = computed(() =>
    buildSessionProps({
      machine: sessionMachine(),
      narrow: narrow(),
      page: state().sessionPage,
      origin: state().sessionOrigin,
      advice: state().sessionAdvice,
      library: sessionLibraryInput().view,
      dispatch: dispatchSession,
      onMinimize: leaveSession,
      onFinish: finishSessionAndSave,
      onPageChange: (page) => update((current) => ({ ...current, sessionPage: page })),
    }),
  );

  /** 沉浸浮层：盖在壳之上；自选动作与训练中走同一个容器。 */
  const sessionOverlay = () =>
    sessionMounted() ? <SessionPage view={sessionView} /> : null;

  const children = () => {
    const page = state().page;
    const props = pageProps();
    if (
      page === "agenda" ||
      page === "fitness" ||
      page === "nutrition" ||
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
      minSize={{ width: 360, height: 520 }}
      titleBar={{ style: "hidden", height: 52 }}
    >
      <View class="flex-1 flex-col">
      <AppShell
        page={state().page}
        pane={state().pane}
        railCollapsed={state().railCollapsed}
        statusTimeLabel={`${pad(clock().getHours())}:${pad(clock().getMinutes())}`}
        navGroups={demo.demoNavGroups(state())}
        account={demo.demoAccount({
          accountId: configuredAccountId(),
          connected: hostConnected(),
          deviceCount: settingsDevices()?.length ?? null,
          devicesError: settingsDevicesError(),
        })}
        sync={demo.demoSync(hostConnected())}
        offlineBanner={
          state().offline ? `离线：显示本地缓存，待同步 ${state().pending} 条` : undefined
        }
        searchQuery={state().query}
        mobileSearchOpen={state().mobileSearchOpen}
        moreOpen={state().moreOpen}
        toolbar={demo.demoToolbarInput(state(), narrow(), agendaCompact())}
        list={demo.demoList(
          {
            ...state(),
            items: agendaItems() ?? state().items,
            // 插件列表与日程来自同一份真实数据：`derivePlugins` 只从
            // `source_plugin` 聚合，两处用同一份，避免左栏与详情不一致。
            plugins: plugins(),
          },
          focusRecords(),
        )}
        listHeader={(() => {
          // 桌面端的左二栏显示肌肉热力图（用户要求）；窄屏时它落到主页面里。
          const heat = state().heatmap;
          if (state().page !== "fitness" || narrow() || heat === null) {
            return undefined;
          }
          return (
            <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 8, paddingBottom: 4 }}>
              <BodyHeatmap
                groups={heat.groups}
                average={heat.average}
                summary={heat.summary}
                narrow
              />
            </View>
          );
        })()}
        tabbar={demo.demoTabBar(state())}
        dock={demo.demoDock(state())}
        hist={demo.demoHist(state())}
        // 与 `list` / `periods` / `sections` 一样，必须传**带真实 items** 的 state：
        // `demoInspector` 从 `state.items` 里按 id 找条目，传原始 state 就永远找不到，
        // 表现为「点条目没反应」。
        inspector={demo.demoInspector(
          agendaItems() ? { ...state(), items: agendaItems() ?? state().items } : state(),
        )}
        inspectorContent={demo.demoInspectorContent(
          agendaItems() ? { ...state(), items: agendaItems() ?? state().items } : state(),
          update,
          removeAgendaItem,
          shiftAgendaItem,
          renameAgendaItem,
          toggleAgendaDone,
          saveAgendaNote,
        )}
        bottomBar={(() => {
          // 窄屏日程：视角切换与前后翻页放在底部悬浮行（Tab Bar 之上），拇指够得到。
          // 清单屏（搜索）、详情浮层、收纳面板打开时都不显示——那三种状态下底部已经被占满。
          if (
            !narrow() ||
            state().page !== "agenda" ||
            state().pane !== "content" ||
            state().mobileSearchOpen ||
            state().inspectorOpen ||
            state().moreOpen ||
            sessionMounted()
          ) {
            return undefined;
          }
          const agenda = pageProps().agenda;
          return (
            <PeriodSwitch
              variant="floating"
              view={agenda.view}
              onViewChange={agenda.onViewChange}
              onPrev={() => agenda.onStep(-1)}
              onNext={() => agenda.onStep(1)}
              onToday={agenda.onToday}
            />
          );
        })()}
        actions={actions}
      >
        {children()}
      </AppShell>
      {sessionOverlay()}
      </View>
    </Window>
  );
}

mount(App);
