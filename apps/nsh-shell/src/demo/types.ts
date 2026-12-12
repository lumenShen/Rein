// 演示层与视图层共用的类型。
//
// 单独成文件的理由：这些类型被 demo 的四个页面投影、列表投影、检查器、
// 以及 `App.tsx` 同时引用。它们原来和 1940 行的实现混在一个文件里，
// 「哪些字段是数据、哪些是投影」只能靠读上下文分辨。
//
// 本文件只放类型，不放数据、不放函数——避免与 fixtures/state 形成循环依赖。

import type { AgendaPriority } from "../lib/agendaPriority";
import type { ShellPane } from "../view";
import type {
  AgendaBrowseLayout,
  AgendaMonthMode,
  AgendaScale,
} from "../pages/agenda/types";
import type { AiMessageView } from "../pages/AiPage";
import type { ShellNavItem } from "../nav";
import type { DeviceDto } from "../host/http";
import type { TimerStatus } from "../pages/TimerPage";


export type DemoItemKind = "event" | "occurrence" | "reminder";

/**
 * 条目状态。
 *
 * `completed` 与 `cancelled` 必须分开：「做完了」和「不做了」对用户是
 * 相反的两件事。v2 的 `done` 曾被迫压成 `cancelled`（见
 * `docs/v2-migration-analysis.md` §2.4），2026-12-11 起 v3 有了 `completed`。
 */
export type DemoItemStatus = "confirmed" | "proposed" | "in_progress" | "completed";

export type DemoQuadrant = 1 | 2 | 3 | 4;

export interface DemoItem {
  readonly id: string;
  /** 相对今天的日偏移；重复事项用 dows / daily / workday，发生时忽略 day。 */
  readonly day: number;
  readonly start: number;
  readonly end: number;
  readonly title: string;
  readonly source: string;
  readonly kind: DemoItemKind;
  readonly status: DemoItemStatus;
  readonly dows?: readonly number[];
  readonly daily?: boolean;
  readonly workday?: boolean;
  readonly allDay?: boolean;
  readonly need?: number;
  readonly done?: number;
  readonly quadrant?: DemoQuadrant;
  /**
   * 优先级。来自服务端投影的 `priority`，也用于 v2 迁入的条目的排序与标识。
   * 缺省按 `normal` 处理（见 `src/lib/agendaPriority.ts`）。
   */
  readonly priority?: AgendaPriority;
  /** 分类。v2 迁入的条目形如 `v2://category/work`；服务端对应字段是 `action_route`。 */
  readonly category?: string;
  /** 备注正文。来自 v2 的 todos.notes；与空串同义。 */
  readonly note?: string;
  /** 关联的另一条日程的实体 ID（专注块 → 它服务的待办）。 */
  readonly relatedItemId?: string;
  /** 这条日程是否带训练明细（有才能「照着再练一遍」）。 */
  readonly hasWorkout?: boolean;
  /** 三重得分（派生值）：总分与短板，用于在卡片上给一个可比较的数字。 */
  readonly score?: {
    /** 各评估组的组数（用于课程卡片的「胸 · 肩 · 三头」） */
    readonly groups?: readonly { readonly label: string; readonly sets: number }[];
    readonly total: number;
    readonly weakest: string | null;
    readonly muscle: number;
    readonly exercise: number;
    readonly equipment: number;
  };
  /** 训练明细：动作 → 组。用于从一条记录直接开练。 */
  readonly workoutExercises?: readonly {
    readonly name: string;
    readonly sets: readonly {
      readonly weight_kg: number | null;
      readonly reps: number | null;
      readonly warmup: boolean;
    }[];
  }[];
  readonly conflict?: boolean;
  readonly route?: string;
}

export interface DemoPreset {
  readonly id: string;
  readonly name: string;
  readonly focus: number;
  readonly short: number;
  readonly long: number;
  readonly cycles: number;
  readonly note: string;
}

export interface DemoSetting {
  readonly id: string;
  readonly label: string;
  readonly icon: ShellNavItem["icon"];
  readonly note: string;
}

export interface SettingsHostFacts {
  /** 连接配置里的账号 id（insecure-dev 的 `x-rein-account`）；ticket 模式为 null。 */
  readonly accountId: string | null;
  /** 宿主是否已经成功连上：没连上时不能说「已登录」。 */
  readonly connected: boolean;
  /** `GET /v1/devices` 的结果；null = 还没读到。 */
  readonly devices: readonly DeviceDto[] | null;
  /** 设备列表读取失败：界面显示「无法读取」，不能退化成「暂无设备」。 */
  readonly devicesError: boolean;
  /** 同步游标；null = 还没读到。 */
  readonly sync: SettingsSyncFacts | null;
  /** 同步状态整体读取失败（三条流都没拿到值）。 */
  readonly syncError: boolean;
}

export interface SettingsSyncFacts {
  /** `GET /v1/agenda` 的 `cursor`（服务端保证是流高水位）。 */
  readonly agendaCursor: number | null;
  /** 最近一条会话的 id；没有会话时为 null。 */
  readonly conversationId: string | null;
  /** 会话列表本身读取失败（与「没有会话」不同）。 */
  readonly conversationsFailed: boolean;
  /** 最近会话的消息流 cursor；读完分页后等于高水位。 */
  readonly conversationCursor: number | null;
  /** false 表示 `conversationCursor` 只是下界（消息超过单次读取上限）。 */
  readonly conversationCursorExact: boolean;
  /** `GET /v1/timer` 的 `revision`。 */
  readonly timerRevision: number | null;
}

export interface DemoPlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  installed: boolean;
  enabled: boolean;
  entitled: boolean;
  supported: boolean;
  readonly caps: readonly string[];
  readonly granted: readonly string[];
}

export interface DemoTimerState {
  readonly status: TimerStatus;
  readonly mode: "focus" | "short_break" | "long_break";
  readonly cycle: number;
  readonly remainingMs: number;
  readonly endsAt: number | null;
  readonly cfg: { readonly focus: number; readonly short: number; readonly long: number; readonly cycles: number };
}

export interface DemoFocusRecord {
  /** 日程条目 ID（`ent_...`），用作列表行的稳定 key。 */
  readonly id: string;
  /** 该段开始的本地时间 `HH:mm`。 */
  readonly at: string;
  /** 服务端写的标题（`专注 25 分钟` / `专注 3 分钟（中止）`）。 */
  readonly title: string;
  /** 实际分钟数（由真实的起止算出，与服务端标题里的数字同源）。 */
  readonly minutes: number;
  /** 中途跳过（标题带「（中止）」）。 */
  readonly aborted: boolean;
}

export interface DemoState {
  readonly page: string;
  readonly pane: ShellPane;
  readonly dayOffset: number;
  readonly agendaView: AgendaScale;
  readonly agendaMonthMode: AgendaMonthMode;
  readonly agendaBrowseLayout: AgendaBrowseLayout;
  readonly query: string;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  readonly railCollapsed: boolean;
  readonly offline: boolean;
  readonly pending: number;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly selAgenda: string | null;
  readonly selAgendaDate: string | null;
  /** 详情面板里正在编辑的标题草稿（与条目解耦，避免每敲一个字就写服务端）。 */
  readonly inspectorTitle: string;
  /**
   * 备注草稿。
   *
   * 与 `inspectorTitle` 同一套约定：草稿在本地，按保存才发请求。
   * 日程写入要 revision+1，输入过程中的每个中间态都不该产生一个版本。
   */
  readonly inspectorNote: string;
  /** 放大到全屏的起点（被点的课程卡片矩形）；null = 直接全屏出现。 */
  readonly sessionOrigin: import("../pages/session/origin").SessionOrigin | null;
  /** 沉浸页主内容当前是哪一页。 */
  readonly sessionPage: "status" | "edit";
  /** 已选动作库条目的 id。 */
  readonly sessionChosen: readonly string[];
  /** 健身页的两种模式：主页（课程+热力图）/ 全部记录。 */
  readonly fitnessMode: "home" | "records";
  /** 肌肉热力图（服务端算的周容量，壳只画）。 */
  readonly heatmap: {
    readonly average: number;
    readonly summary: string;
    readonly groups: readonly {
      readonly key: string;
      readonly label: string;
      readonly score: number;
      readonly level: number;
      readonly band: string;
      readonly sets: number;
    }[];
  } | null;
  /** 当前动作的重量建议（服务端算，壳只显示）。 */
  readonly sessionAdvice: import("./session").SessionAdviceView | null;
  /**
   * 「删除账号数据」的第一次点击。
   *
   * 删除不可逆，所以做成两段式：第一次点只把按钮文案变成「再点一次确认」，
   * 第二次才真的发请求。不用输入框是因为设置页的操作区没有输入位置，
   * 而弹窗在当前组件集里需要额外一层。
   */
  readonly pendingWipe: boolean;
  readonly selTimer: string;
  readonly selPlugin: string;
  readonly selSetting: string;
  readonly items: readonly DemoItem[];
  readonly timer: DemoTimerState;
  readonly aiHistOpen: boolean;
  readonly aiHistQuery: string;
  readonly aiStreaming: boolean;
  readonly aiMemory: boolean;
  readonly aiResume: boolean;
  readonly aiNotify: boolean;
  readonly messages: readonly AiMessageView[];
  readonly composer: string;
  /** 追加的演示标签数量（0 / 1 / 2），用来验证 Tab Bar 容量与收纳 */
  readonly demoTabCount: number;
  readonly plugins: readonly DemoPlugin[];
  readonly hostLog: string;
  readonly inspectorOpen: boolean;
  /** AI 页左上角的「设置」入口打开的浮层 */
  readonly aiSettingsOpen: boolean;
  readonly highlightId: string | null;
  readonly theme: "light" | "dark" | "system";
}

export interface AccountFacts {
  readonly accountId: string | null;
  readonly connected: boolean;
  /** 真实设备数；null = 还没读到（不能写成 0 台）。 */
  readonly deviceCount: number | null;
  readonly devicesError: boolean;
}
