// 演示层与视图层共用的类型。
//
// 单独成文件的理由：这些类型被 demo 的四个页面投影、列表投影、检查器、
// 以及 `App.tsx` 同时引用。它们原来和 1940 行的实现混在一个文件里，
// 「哪些字段是数据、哪些是投影」只能靠读上下文分辨。
//
// 本文件只放类型，不放数据、不放函数——避免与 fixtures/state 形成循环依赖。

import type { AgendaPriority } from "../lib/agendaPriority";
import type { AgendaRecurrenceRule } from "../lib/agendaRecurrence";
import type { AgendaSyncMode } from "../lib/agendaBinding";
import type { RunSummary } from "../lib/run";
import type { ShellPane } from "../view";
import type {
  AgendaMonthMode,
  AgendaScale,
} from "../pages/agenda/types";
import type { AiMessageView } from "../lib/aiChatTypes";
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
      /** 负重读法（stack/side/total/hand/assist/band/bw） */
      readonly load_basis?: string | null;
      /** 这一组只覆盖一侧（单臂 / 单腿） */
      readonly unilateral?: boolean | null;
    }[];
  }[];
  /** 跑步摘要（没有轨迹点）；与 `workoutExercises` 互斥。 */
  readonly run?: RunSummary | null;
  /** 这条记录是不是跑步；用于入口与统计分流。 */
  readonly hasRun?: boolean;
  readonly conflict?: boolean;
  readonly route?: string;
  /* ───────── 详情插槽与来源绑定 ───────── */
  /** 自定义位置（教室、房间、线上会议名）。 */
  readonly location?: string;
  /** 重复规则原文；展示时由 `lib/agendaRecurrence.ts` 翻译成一句人话。 */
  readonly recurrence?: AgendaRecurrenceRule;
  /** 打卡：`done/need` 是用户行为，`lastAtMs` 用于「最近一次」。 */
  readonly checkIn?: DemoCheckIn;
  /** 附件元数据。 */
  readonly attachments?: readonly DemoAttachment[];
  /** 来源插件填写的详情插槽（壳不解释内容）。 */
  readonly detail?: DemoDetail;
  /** 生效的字段归属；缺省由 `lib/agendaBinding.ts` 按来源推导。 */
  readonly syncMode?: AgendaSyncMode;
  /** 投影键第二段（插件实体 ID）；「双向绑定」用的就是它。 */
  readonly entityId?: string;
  /** 系列标识：同一重复系列共享它。 */
  readonly seriesId?: string;
  /** 原始 IANA 时区。 */
  readonly timeZone?: string;
  /** 服务端 revision（用于显示「第几次修改」与乐观并发）。 */
  readonly revision?: number;
}

/** 打卡状态。`lastAtMs` 用毫秒，格式化交给展示层。 */
export interface DemoCheckIn {
  readonly done: number;
  readonly need: number;
  readonly lastAtMs?: number;
  /** 来源提供的连续天数；未知时省略。 */
  readonly streak?: number;
}

/** 附件元数据（内容不在日程里）。 */
export interface DemoAttachment {
  readonly id: string;
  readonly name: string;
  readonly uri: string;
  readonly mime?: string;
  readonly sizeBytes?: number;
}

/** 来源插件插槽。 */
export interface DemoDetail {
  readonly summary?: string;
  readonly fields?: readonly {
    readonly key: string;
    readonly label: string;
    readonly value: string;
    readonly tone?: string;
  }[];
  readonly links?: readonly { readonly label: string; readonly route: string }[];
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
  /** 连接配置里的设备 id（用于标出「本机」）。 */
  readonly deviceId?: string | null;
  /** 宿主是否已经成功连上：没连上时不能说「已登录」。 */
  readonly connected: boolean;
  /** 是否处于本机模式（离线完整可用）。 */
  readonly localMode?: boolean;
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

/** 执行中的计划：颗列表 + 当前第几颗（来自服务端文档，不是壳里排的预览）。 */
export interface DemoTimerPlan {
  readonly index: number;
  readonly rounds: readonly {
    readonly focusMs: number;
    readonly breakAfterMs: number | null;
    readonly longBreak: boolean;
  }[];
}

export interface DemoTimerState {
  readonly status: TimerStatus;
  // `count_up` = 正计时：没有终点，由用户收尾。
  // 这个模式在 `demo/timer.ts` 与 `demo.tsx` 里都有实现，类型里漏了会让两处
  // 比较变成"不可能成立"，等于把功能悄悄关掉。
  readonly mode: "focus" | "short_break" | "long_break" | "count_up";
  readonly cycle: number;
  readonly remainingMs: number;
  readonly endsAt: number | null;
  /** 正在执行的计划；没有计划为 `null` / 缺省。 */
  readonly plan?: DemoTimerPlan | null;
  /** 正计时已累计毫秒；其它模式为 `null` / 缺省。 */
  readonly elapsedMs?: number | null;
  /**
   * 取到这份读数时的**本机**时刻。
   *
   * 读数只在取快照时更新一次；要让它自己走，就必须知道「这个数是什么时候的」。
   * 用本机时刻而不是服务端时刻：差值只在本机内比较，天然不受两台机器的时钟偏差影响。
   */
  readonly syncedAtMs?: number;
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
  readonly query: string;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  readonly railCollapsed: boolean;
  readonly offline: boolean;
  readonly pending: number;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly selAgenda: string | null;
  readonly selAgendaDate: string | null;
  /** 放大到全屏的起点（被点的课程卡片矩形）；null = 直接全屏出现。 */
  readonly sessionOrigin: import("../pages/session/origin").SessionOrigin | null;
  /** 沉浸页主内容当前是哪一页。 */
  readonly sessionPage: "status" | "edit";
  /** 已选动作库条目的 id。 */
  readonly sessionChosen: readonly string[];
  /** 健身页的两种模式：主页（课程+热力图）/ 全部记录。 */
  readonly fitnessMode: "home" | "records";
  /** 健身历史统计（二级页 2）：当前视角与锚点日期。与日程的 dayOffset 分开，互不干扰。 */
  readonly fitnessStatsView: import("../pages/FitnessStats").FitnessStatsScale;
  readonly fitnessStatsDate: string;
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
      /** 本周目标区间：低于 MEV 算练少了，超过 MRV 算过量 */
      readonly mev: number | null;
      readonly mav: number | null;
      readonly mrv: number | null;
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
  /**
   * 当前打开的模型服务商（二级页 `ai-provider` 的路由参数）。
   * 空串表示没打开详情页。
   */
  readonly selAiProvider: string;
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
  /** AI 页左上角的「设置」入口打开的浮层 */
  readonly aiSettingsOpen: boolean;
  readonly highlightId: string | null;
  readonly theme: "light" | "dark" | "system";
  /**
   * 画面档位（低 / 中 / 高）。
   *
   * 客户端偏好而不是宿主事实：它只影响这台设备怎么画玻璃，不进任何业务流。
   * 启动时由 `glassRuntime` 的平台默认值与 `rein.glass.v1` 里存的值初始化，
   * 用户改一次就落盘一次（见设置页的「画面档位」）。
   */
  readonly glassQuality: import("../lib/glass").GlassQuality;
  /** 分辨率除数（1 / 2 / 4）。档位为「低」时不生效。 */
  readonly glassDivisor: import("../lib/glass").GlassDivisor;
}

export interface AccountFacts {
  readonly accountId: string | null;
  readonly connected: boolean;
  /** 真实设备数；null = 还没读到（不能写成 0 台）。 */
  readonly deviceCount: number | null;
  readonly devicesError: boolean;
  /** 当前连接的服务器名称（用于侧栏账号卡展示）。 */
  readonly serverName?: string;
  /** 是否本机模式（没有服务器）：账号卡要说「本机」，不能说「未连接宿主」当作故障。 */
  readonly localMode?: boolean;
}
