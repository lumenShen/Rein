// Rein 壳的 NSH 入口：声明窗口、持有演示状态、把交互接到壳的视图模型上。
// 真实实现里状态来自宿主（Rust 领域层 + Host API）；这里用 src/demo 的演示投影让壳跑起来。

// 启动埋点放第一个 import：它先于所有其它模块求值，`module-eval-done` 才涵盖全部模块初始化。
import { bootPerf } from "./src/lib/bootPerf";
import { ErrorBoundary, Notifications, Picker, Storage, Text, View, computed, effect, keymap, mount, openUrl, reduceMotion, setColorScheme, signal, windowSize } from "nsh";
import type { ViewRef } from "nsh";
import { Window } from "nsh/desktop";
import { AlertDialog } from "./src/components/AlertDialog";
import { AppShell } from "./src/app";
import { AGENDA_PERIOD_ITEMS } from "./src/pages/agenda/PeriodSwitch";

import {
  TaskFloatWindow,
  type FloatingTaskItem,
  type TaskFloatView,
} from "./src/components/TaskFloatWindow";
import {
  FLOAT_STACK_GAP,
  floatingTaskOrder,
  focusTaskSpec,
  runTaskSpec,
  workoutTaskSpec,
} from "./src/lib/taskFloat";
import { FocusImmersive } from "./src/components/FocusImmersive";
import { FocusPlanSheet } from "./src/components/FocusPlanSheet";
import type { FocusPlanMode } from "./src/components/FocusPlanSheet";
import { FocusConfirmDialog } from "./src/components/FocusConfirmDialog";
import { countUpReading } from "./src/components/RhythmRail";
import { playHaptic, playRunSound } from "./src/lib/runAudio";
import { UpdateDialog } from "./src/components/UpdateDialog";
import { ToastOverlay, toastDurationMs, type ToastMessage, type ToastTone } from "./src/components/Toast";
import { AppCrashView } from "./src/components/AppErrorBoundary";
import { BootSplash } from "./src/components/BootSplash";
import { createUpdateWatcher, type UpdateWatcherSnapshot } from "./src/lib/appUpdate";
import { reconnectDelayMs } from "./src/lib/reconnect";
import {
  ensureNotificationPermission,
  notifyPhaseDone,
  phaseNotice,
} from "./src/notify";
import type { ShellActions } from "./src/app";
import { RoutesView } from "./src/routes";
import type { RoutesViewProps, ShellRouteId } from "./src/routes";
import type { BottomBarModel } from "./src/shell/bottomBar";
import { FITNESS_STATS_SCALES } from "./src/pages/FitnessStats";
import { FitnessSidebarSummary } from "./src/pages/FitnessHome";
import { DemoPlaceholderPage } from "./src/pages/DemoPlaceholder";
import { PluginSurfacePage } from "./src/pages/PluginSurfacePage";
import type { PluginNotice } from "./src/pages/PluginsPage";
import {
  defaultManagedPlugins,
  filterAgendaItemsByPlugins,
  pageIdForPluginRoute,
  sanitizeManagedPlugin,
  sanitizeManagedPlugins,
  type ManagedPlugin,
} from "./src/lib/plugins";
import { createRouter } from "./src/router";
import {
  createPageStack,
  planShellBack,
  syncPageStack,
  type PageStack,
} from "./src/shell/pageStack";
import {
  hideSyncWhenCramped,
  initialPaneFor,
  renderModeFor,
  resolveShell,
  searchDrivesPane,
} from "./src/shell/registry";
import {
  detailPath,
  pageForRoute,
  parseRoute,
  rootPath,
  routeHasDetail,
} from "./src/routeTable";
import type { ShellRouteLocation } from "./src/routeTable";
import { hasListPane, leftPaneFor } from "./src/leftPanes";
import type { ShellLeftPaneKind } from "./src/leftPanes";
import { NARROW_BREAK, METRICS, palette } from "./src/theme";
import { divisorFromChoiceId, qualityFromChoiceId } from "./src/lib/glass";
import {
  applyGlassPreferences,
  glassDivisor,
  glassQuality,
  loadGlassPreferences,
} from "./src/lib/glassRuntime";
import * as demo from "./src/demo";
import { SOURCE_LABEL } from "./src/theme";
import { parseDateKey } from "./src/agenda/model";
import { homeBarSlot, keyboardLift, statusBarSlot, WINDOW_TITLE_HEIGHT } from "./src/lib/systemBars";
import {
  annotationsEditable,
  businessEditable,
  effectiveSyncMode,
} from "./src/lib/agendaBinding";
import {
  NO_RECURRENCE,
  dateKeyOfMs,
  draftToRule,
  ruleToDraft,
} from "./src/lib/agendaRecurrence";
import { AgendaItemSheet } from "./src/pages/agenda/ItemSheet";
import type { AgendaSheetDraft } from "./src/pages/agenda/types";
import {
  DEFAULT_REP_SECONDS,
  DEFAULT_REST_SECONDS,
  MAX_SETS_PER_EXERCISE,
  createSession,
  applyAdviceWeight,
  currentExercise,
  defaultSet,
  loadSetupFor,
  primaryAction,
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
  cueForTransition,
  hapticForTransition,
  type SessionCueView,
} from "./src/lib/sessionCue";
import { HeartRateRecorder } from "./src/lib/heartRateRecorder";
import {
  resolveMaxHr,
  type HeartRateSample,
  type HeartRateSummary,
} from "./src/lib/heartRate";
import process from "process";
import { Application, Tray } from "nsh/desktop";
import type { WindowRef } from "nsh/desktop";
import { closeGuard } from "./src/lib/closeGuard";
import type { CloseLock, StopResult } from "./src/lib/closeGuard";
import { SESSION_HEARTBEAT_MS, syncCustodialLocks } from "./src/lib/remoteSessions";
import { CloseGuardDialog } from "./src/components/CloseGuardDialog";
import { heartRateBridge, type BleHeartRateBridge } from "./src/host/ble";
import { installNativeBleBridge, nativeBleError } from "./src/host/bleNative";
import { RunPage } from "./src/pages/RunPage";
import type { RunPhase } from "./src/pages/RunPage";
import { RunDetail } from "./src/pages/RunDetail";
import { RunMapLibre, resetRunMap } from "./src/components/run/RunMapLibre";
import type { RunMapApi, RunMapLocation } from "./src/components/run/RunMapLibre";
import {
  formatKm,
  formatRunTime,
  runPayloadFromSummary,
  runSummaryFromWire,
  runTrackPoints,
  type RunGoalConfig,
  type RunPoint,
  type RunSummary,
} from "./src/lib/run";
import {
  BridgeRunSource,
  ReplayRunSource,
  demoRunTrack,
  type RunSource,
} from "./src/lib/runSession";
import {
  RUN_AUTO_PAUSE_DEFAULT,
  RUN_AUTO_PAUSE_STORAGE_KEY,
  parseRunAutoPause,
  serializeRunAutoPause,
} from "./src/lib/runPrefs";
import {
  FOCUS_FORCED_MODE_STORAGE_KEY,
  parseFocusForcedMode,
  serializeFocusForcedMode,
} from "./src/lib/focusPrefs";
import { gpsLabel, runBridge, toRunPoint, type RunMotionDto } from "./src/host/run";
import { installNativeRunBridge } from "./src/host/runNative";
import {
  buildLibraryProps,
  buildSessionProps,
  pendingEditRows,
  sessionExerciseFromLibrary,
  sessionExercisesFromLibrary,
} from "./src/demo/session";
import type { SessionLibraryInput } from "./src/demo/session";
import { configureExerciseMedia, exerciseMediaReady, probeExerciseMedia } from "./src/lib/exerciseMedia";
import type { SessionOrigin } from "./src/pages/session/origin";
import { EXERCISE_LIBRARY } from "./src/data/exercises";
import type { DemoItem, DemoPlugin, DemoState, SettingsSyncFacts } from "./src/demo";
import type { TimerCommand, TimerPlanView } from "./src/pages/TimerPage";
import { toAgendaRows } from "./src/host/agendaSource";
import {
  createHostApi,
  hasInjectedHostConfig,
  resolveHostConfig,
  setActiveHostConfig,
} from "./src/host/config";
import {
  SERVER_PROFILES_STORAGE_KEY,
  activeServerProfile,
  defaultServerProfilesState,
  parseServerProfiles,
  profileToHostConfig,
  removeServerProfile,
  serializeServerProfiles,
  upsertServerProfile,
  validateProfileDraft,
  type ServerProfileDraft,
  type ServerProfilesState,
} from "./src/host/serverProfiles";
import { HttpHostApi } from "./src/host/http";
import { ResilientHostApi } from "./src/host/resilient";
import type { HostApi } from "./src/host/api";
import {
  activateServerHost,
  buildHttpHostApi,
  installLocalStorage,
  isServerBackend,
  localHostApi,
  localStoreInstance,
} from "./src/host/config";
import { pendingSummary, syncWithServer } from "./src/host/sync";
import type {
  ConversationRow,
  DeviceDto,
  MessageDto,
  MessagePartDto,
  ServerProbeResult,
} from "./src/host/http";
import type { SettingsNotice } from "./src/pages/SettingsPage";
import type {
  AiComposerAttachmentKind,
  AiComposerAttachmentView,
  AiDockModelView,
  HistHitView,
  PastedFileLike,
  ShellPageId,
} from "./src/view";
import type { AiAttachment, AiMessageView, AiPart } from "./src/lib/aiChatTypes";
import { composerAttachmentToConversation, MAX_ATTACHMENT_COUNT } from "./src/lib/attachmentDisplay";
import { flight_attachment_kind } from "./src/lib/messageFlightMath";
import {
  cancel_message_flight,
  setMessageFlightReducedMotionResolver,
  start_message_flight,
} from "./src/lib/messageFlight";
import { measureComposerSource } from "./src/lib/flightRegistry";
import { STORAGE_KEY_NEW_SESSION_MODEL } from "./src/lib/modelSelectorModel";
import { rememberModelEffort } from "./src/components/chat/modelSelectorPrefs";
import {
  configureChatRuntime,
  getChatRuntime,
  type RuntimeApiLike,
} from "./src/lib/chatRuntime";
import type { ChatModelSelection, ConversationAttachment } from "./src/lib/chatDomain";
import { MessageFlightLayer } from "./src/components/chat/MessageFlightLayer";
import { BranchTreeDialog } from "./src/components/chat/BranchTreeDialog";
import { activeModelPair, formatTokenCount } from "./src/lib/aiModel";
import {
  modelSettingsFromProvider,
  normalizeModelSetting,
  providerConfigsFromResponse,
  serializeModelListFromSettings,
  type ModelSetting,
} from "./src/lib/modelConfig.ts";
import { toChatProcessSettings } from "./src/lib/processSettings.ts";
import { ModelPickerSheet } from "./src/components/ModelPickerSheet";
import type { AiSettingsTab, ProviderFormDraft } from "./src/pages/AiSettingsPage";
import type {
  ApprovalRequestView,
  ChatProcessSettingsView,
  ConnectorsResponse,
  InstallPluginRequestDto,
  MemoriesResponse,
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  ProfileResponse,
  ProvidersResponse,
  ReflectResponse,
  StandingApprovalsResponse,
} from "./src/host/http";
import { subscribeRun } from "./src/host/ws";
import { BrowsePane } from "./src/pages/agenda/BrowseView";
import type { BrowsePaneSource } from "./src/pages/agenda/BrowseView";
import type { AgendaMonthMode, AgendaScale } from "./src/pages/AgendaPage";
import type { ListRowView } from "./src/view";
import {
  HOME_COURSE_LIMIT,
  addCourseExercise,
  courseOfDraft,
  courseOfRecord,
  courseStats,
  courseUsable,
  draftAddSet,
  draftMove,
  draftSetKind,
  draftSetReps,
  draftSetWeight,
  newCourseId,
  removeCourse,
  removeCourseExercise,
  sessionOfCourse,
  touchCourse,
  uniqueCourseName,
  upsertCourse,
} from "./src/lib/courses";
import type { TrainingCourse } from "./src/lib/courses";
import { COURSE_STORE_KEY, parseCourses, serializeCourses } from "./src/lib/courseStore";
import { COURSE_PRESETS } from "./src/data/coursePresets";
import { targetLabel } from "./src/data/exerciseLabels";
import { courseName as recordCourseName } from "./src/demo/fitnessStats";
import { CourseEditorPage } from "./src/pages/course/CourseEditorPage";
import type { CourseEditorView } from "./src/pages/course/CourseEditorPage";
import { CourseListPage } from "./src/pages/course/CourseListPage";
import type { CourseListView } from "./src/pages/course/CourseListPage";
import { ContainerTransitionLayer } from "./src/components/ContainerTransitionLayer";
import { createContainerTransition, measureMotionRect } from "./src/lib/containerMotionRuntime";
import type { ContainerPresetName, MotionRect } from "./src/ui/containerMotionTokens";
import { containerClipPath } from "./src/ui/containerClip";
import {
  AcademicSessionError,
  TIMETABLE_STORE_KEY,
  activeSemesterOf,
  computeCurrentWeek,
  createAcademicAdapter,
  emptyTimetableDocument,
  examCountdown,
  hideTimetableProjection,
  logoutTimetableAccount,
  mergeSyncedTimetable,
  parseTimetableDocument,
  projectTimetableToAgenda,
  removeTimetableCourse,
  removeTimetableExam,
  restoreHiddenTimetableProjections,
  serializeTimetableDocument,
  syncAcademicSystem,
  updateTimetableSettings,
  upsertManualCourse,
  upsertManualExam,
  type ManualCourseDraft,
  type ManualExamDraft,
  type TimetableDocument,
  type TimetableSettings,
} from "./src/lib/timetable";
import type { TimetableNotice } from "./src/pages/TimetablePage";
import type { TimetableTab } from "./src/pages/timetable/palette";
import { TimetableListPane } from "./src/pages/timetable/TimetableListPane";
import {
  TimetableDetailSheet,
  TimetableEditorSheet,
  TimetableLoginSheet,
  type TimetableLoginSubmitPayload,
} from "./src/pages/timetable/TimetableSheets";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 把任意异常整理成一行可放进横幅/提示框的短文案（不让错误对象撑爆界面或日志）。 */
function shortError(error: unknown, max = 160): string {
  let text: string;
  if (error instanceof Error) {
    text = error.message.length > 0 ? `${error.name}: ${error.message}` : error.name;
  } else if (typeof error === "string") {
    text = error;
  } else {
    try {
      text = JSON.stringify(error) ?? String(error);
    } catch {
      text = String(error);
    }
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
/**
 * 桌面端没有把「浏览」放进主内容区：它常驻左二栏。
 *
 * 视图状态里仍可能是 `browse`（窄屏切过去、或被路由恢复），桌面按「日」渲染内容列——
 * 工具栏与页内分段因此不会出现一个按空的「浏览」。
 */
function agendaViewFor(state: DemoState, narrow: boolean): AgendaScale {
  return !narrow && state.agendaView === "browse" ? "day" : state.agendaView;
}

/** 把毫秒时间戳格式化成 `HH:mm`（AI 气泡的时间标签）。 */
/**
 * 消息日期标签。
 *
 * 之前所有历史消息都写死 `dayLabel(0)`（"今天"），于是三周前的对话也顶着"今天"。
 * 这里按**本地日历日**比较：今天 / 昨天 / `M月D日`（跨年再加年份）。
 */
function dayLabelFor(atMs: number): string {
  const at = new Date(atMs);
  const now = new Date();
  const startOf = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const diffDays = Math.round((startOf(now) - startOf(at)) / dayMs);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const month = at.getMonth() + 1;
  const day = at.getDate();
  if (at.getFullYear() === now.getFullYear()) return `${month}月${day}日`;
  return `${at.getFullYear()}年${month}月${day}日`;
}

function formatClock(atMs: number): string {
  const date = new Date(atMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// AI 页共用一个会话：每次发消息都新建会话会把上下文拆散，用户看到的是互不相干的两条对话。
// 这里用模块级缓存，第一次发消息时创建，之后复用。
let aiConversation: string | null = null;
// 当前正在生成的 Run。停止按钮要拿它去请求取消，而不是只把本地布尔翻成 false。
let aiRunId: string | null = null;
// 生成代次：每次提交、插话、停止都 +1。旧 Run 的流式回调晚到时按代次丢弃，
// 否则「插话后旧回复继续写进旧气泡」或「停止后 finally 把新 Run 的 loading 清掉」。
let aiRunToken = 0;
const ensureAiConversation = async (api: HostApi): Promise<string> => {
  if (aiConversation) {
    return aiConversation;
  }
  aiConversation = await api.createConversation("AI 对话");
  return aiConversation;
};

// 模块级：`App()` 会被反复调用，连接与版本监听只启动一次。
let hostBootstrapped = false;
let updateWatcherBootstrapped = false;
let appBodyMarked = false;

/**
 * 把非首屏的启动工作推到后续宏任务里做：先让首帧把可交互界面画出来。
 *
 * 不用微任务（Promise.resolve().then）：微任务仍属于同一帧，会在绘制前把整段同步工作
 * 跑完——那正是「打开后先空白、随后卡住」的成因之一。这里给运行时一个画帧的空隙。
 */
function deferTask(task: () => unknown, delayMs = 0): void {
  setTimeout(() => {
    try {
      const result = task();
      if (
        result !== null &&
        typeof result === "object" &&
        typeof (result as PromiseLike<unknown>).then === "function"
      ) {
        void Promise.resolve(result).catch((error: unknown) => {
          console.warn("延后的启动任务失败：", error);
        });
      }
    } catch (error) {
      console.warn("延后的启动任务失败：", error);
    }
  }, delayMs);
}

bootPerf.mark("module-eval-done");

// 把 NSH 的键值存储接给本机后端。
//
// 必须在任何 `createHostApi()` 之前执行：晚一步，本机模式就会先建好一个内存仓库，
// 用户写下的日程在重启后消失，而界面上看不出任何异常。放在模块顶层而不是 `App()` 里，
// 是因为模块执行只发生一次，而 `App()` 会被反复调用。
installLocalStorage(Storage);

/**
 * 连接配置里的账号 id（只读当前生效配置，不发请求）。
 *
 * `insecure-dev` 下来自 `x-rein-account`；`ticket` 模式下壳不解码票据，因此是 `null`，
 * 界面显示「账号未知」——不编一个账号出来。
 */
function configuredAccountId(): string | null {
  const api = createHostApi();
  return api.boundAccountId;
}

function configuredDeviceId(): string | null {
  const api = createHostApi();
  return api.boundDeviceId;
}

/**
 * 读取会话流的高水位。
 *
 * `GET .../messages` 返回的 `cursor` 是「本页最后一条事件的 seq」，只有把分页读完
 * （`has_more === false`）它才等于流高水位。最多读 10 页：读不完时 `exact: false`，
 * 界面显示 `≥n`（真实的下界，不是精确值），而不是把某一页的游标冒充高水位。
 */
async function readConversationCursor(
  api: HostApi,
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
/** 让出一帧再继续：给界面机会把「搜索中 / 连接中」和转圈画出来。 */
const nextTick = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function sessionOpId(startedAt: number): string {
  const hex4 = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  const stamp = startedAt.toString(16).padStart(12, "0");
  const body = `${stamp}${hex4()}`.slice(0, 16);
  return `op_${body.slice(0, 8)}-${body.slice(8, 12)}-${body.slice(12, 16)}-${hex4()}-${hex4()}${hex4()}${hex4()}`;
}

/** 编辑页里的课程草稿：一门课在保存之前的样子。 */
interface CourseDraftState {
  readonly id: string;
  readonly isNew: boolean;
  readonly name: string;
  readonly exercises: readonly SessionExercise[];
  readonly lastUsedAt: number | null;
  readonly sourceItemId: string | null;
}

/** 首页 / 全部课程里的一行：用户存的课程、从历史记录派生的门、或系统预设。 */
interface CourseEntry {
  readonly course: TrainingCourse;
  /**
   * saved  = 用户存的（可编辑、可删、可整份开练）
   * record = 从历史记录派生（只读，开练走那条记录）
   * preset = 系统预设（只读、不可删；「编辑」开一份副本，存下来就是自己的课）
   */
  readonly kind: "saved" | "record" | "preset";
}

/** 关闭守卫只接线一次：信号与处理函数在首次渲染时闭包住。 */
let closeGuardWired = false;

function App() {
  if (!hostBootstrapped) {
    bootPerf.mark("first-render");
  }

  // 已启用 nshm 时挂上真实定位/引擎；失败/无 dataDir 时 runBridge() 仍为 null，
  // 跑步页自动走回放（带「演示」角标）。
  installNativeRunBridge();
  installNativeBleBridge();

/** 动作名/英文名 → 动作库英文 target，懒建一次（1324 条，别每次重扫）。 */
const TARGET_BY_NAME = new Map<string, string>();
  // 画面档位 / 分辨率除数是客户端偏好：先取 `glassRuntime` 的平台默认值，
  // 落盘的旧值由 `loadGlassPreferences()` 在启动链里补上（它会同时更新这里的副本）。
  const state = signal<DemoState>({
    ...demo.initialDemoState(),
    glassQuality: glassQuality(),
    glassDivisor: glassDivisor(),
  });

  // 沉浸模式的状态机单独放一个 signal：它每秒 tick 一次，放进 DemoState 会让整份
  // 演示状态每秒钟被复制一遍。浮层的显隐、放大起点与当前页留在 DemoState 里。
  const sessionMachine = signal<SessionState | null>(null);
  // 浮层挂不挂着单独一个信号：`sessionOverlay()` 只读它，训练中每秒 tick 不会让浮层
  // 重建——重建会重跑 `SessionPage` 的组件体，展开的卡片、打开的抽屉都会被清掉。
  const sessionMounted = signal(false);
  // 休息结束 / 进入下一组的全屏提示：id 递增，SessionPage 的提示层只在 id 变化时重播。
  // 收起 / 结束 / 用户下一次操作都会清掉它；触感不依赖这个信号（后台也照常震）。
  const sessionCue = signal<SessionCueView | null>(null);
  let sessionCueSeq = 0;

  // ---- 心率 ----
  //
  // 桥接层由应用自带的 Rust nshm（`ext/rein-ble`）注入；没有时记录器就是
  // 「未接入」，训练与计时完全不受影响。样本每秒落盘（`nsh/storage`），
  // 摘要随训练结果进服务端（`workout.heart_rate`）——两者分工见
  // `docs/design/heart-rate.md` §6。
  const HEART_MAX_HR_BPM = resolveMaxHr({ kind: "default" }).bpm;
  const heartRecorder = new HeartRateRecorder({
    bridge: heartRateBridge(),
    storage: Storage,
    maxHr: { kind: "default" },
  });
  const heartSamples = signal<readonly HeartRateSample[]>([]);
  const heartBpm = signal<number | null>(null);
  const heartStatus = signal(heartRecorder.status());
  const heartSummary = signal<HeartRateSummary | null>(null);
  // 一次只跑一条「扫描 → 连接」，免得连点两下起两条扫描。
  let heartBusy = false;
  // Android 的「附近设备」授权只会问一次：记下来，失败后不再重复等。
  let heartPermissionAsked = false;

  // 桥接层缺失时把原生侧的失败原因带出来：只写「未接入」的话，用户分不清是
  // 这个构建没打包 nshm，还是这台设备不支持蓝牙。
  if (nativeBleError !== null) {
    const unsupported = heartStatus();
    heartStatus.set({
      ...unsupported,
      bridge: {
        ...unsupported.bridge,
        message: `蓝牙心率桥接层没有装上：${nativeBleError}`,
      },
    });
  }

  // ---- 跑步 ----
  //
  // 浮层与力量训练互斥；真实数据由 `__REIN_RUN__` 注入，未注入时用带角标的
  // 回放轨迹把页面跑通（不冒充 GPS）。落盘在 `saveRun`，与训练结果同一条
  // `POST /v1/agenda`，摘要放 `workout.run`，轨迹 id 另存。
  const runMounted = signal(false);
  const runPhase = signal<RunPhase>("ready");
  const runElapsedMs = signal(0);
  const runDistanceM = signal(0);
  const runPace = signal<number | null>(null);
  const runAutoPaused = signal(false);
  const runPoints = signal<readonly RunPoint[]>([]);
  const runAccuracyM = signal<number | null>(null);
  const runMotion = signal<RunMotionDto | null>(null);
  const runCurrentLocation = signal<RunMapLocation | null>(null);
  const runLocating = signal(false);
  const runGpsText = signal("定位中");
  const runGoal = signal<RunGoalConfig>({ kind: "open" });
  const runAutoPause = signal<boolean>(RUN_AUTO_PAUSE_DEFAULT);
  let runAutoPauseTouched = false;
  const setRunAutoPause = (enabled: boolean) => {
    runAutoPauseTouched = true;
    runAutoPause.set(enabled);
    void Storage.setItem(RUN_AUTO_PAUSE_STORAGE_KEY, serializeRunAutoPause(enabled)).catch(
      (error: unknown) => {
        console.log(`保存自动暂停设置失败（本次仍生效）：${String(error)}`);
      },
    );
  };
  // 启动时读回上次的自动暂停开关；读不到/存储不可用时保持默认开启。
  void Storage.getItem(RUN_AUTO_PAUSE_STORAGE_KEY)
    .then((raw) => {
      if (!runAutoPauseTouched) {
        runAutoPause.set(parseRunAutoPause(raw));
      }
    })
    .catch((error: unknown) => {
      console.log(`读取自动暂停设置失败（本次用默认开启）：${String(error)}`);
    });
  const runSummary = signal<RunSummary | null>(null);
  const runDemo = signal(false);
  const runError = signal<string | null>(null);
  const runSaving = signal(false);
  const runManualKm = signal("");
  const runHrOpen = signal(false);
  let runSource: RunSource | null = null;
  let runMapApi: RunMapApi | null = null;
  let runTimer: ReturnType<typeof setInterval> | null = null;
  const runStartedAt = signal<number | null>(null);
  const isRunActive = () => runPhase() === "running" || runPhase() === "paused";

  // ---- 关闭守卫 ----
  //
  // 一把「当前活动任务」的锁：标题/说明/阻塞都是 getter，任务结束后自动失效。
  // 关闭窗口（closePress）与退出（quitRequest）都走同一个弹窗；保存完成才
  // 调 Application.quit()。
  const closeMode = signal<"close" | "quit" | null>(null);  const closeLocks = signal<readonly CloseLock[]>([]);
  const closeBusyId = signal<string | null>(null);
  const closeConfirming = signal(false);
  const closeResults = signal<readonly StopResult[]>([]);
  const closeErrors = signal<readonly string[]>([]);

  // ---- 跑步详情（跨设备按需拉轨迹） ----
  const runDetail = signal<RunSummary | null>(null);
  const runDetailPoints = signal<readonly RunPoint[]>([]);
  const runDetailLoading = signal(false);
  const runDetailError = signal<string | null>(null);
  // 动作库视图的筛选状态：单独一个 signal，和状态机一样不塞进 DemoState。
  const sessionLibrary = signal<{
    query: string;
    part: string;
    muscle: string | null;
  }>({ query: "", part: "chest", muscle: null });

  // ---- 训练课程 ----
  //
  // 课程 = 用户自己的处方（动作 + 每组计划重量 / 次数），存设备侧（见
  // `src/lib/courseStore.ts`），不跟着服务端同步。这里留三份状态：课程清单、
  // 正在编辑的草稿、两个浮层开关；动作库的筛选单独一份，和训练浮层互不干扰
  // （一边在挑课程动作，一边在训练里翻动作库，互不覆盖）。
  const courses = signal<readonly TrainingCourse[]>([]);
  const courseDraft = signal<CourseDraftState | null>(null);
  /**
   * 编辑页是否挂着。
   *
   * `courseOverlay()` 如果直接读 `courseDraft() !== null`，它订阅的就是**整份草稿**
   * （标题、每组重量都在同一个 signal 里）：用户每敲一个字都重跑那条 getter，重新
   * 创建 `<CourseEditorPage>`，编辑页里的输入框被重挂载，焦点随即丢失。用 `computed`
   * 只在「有草稿 / 没草稿」真的变了时才通知。
   */
  const courseEditorOpen = computed(() => courseDraft() !== null);
  const courseListOpen = signal(false);
  const courseLibraryOpen = signal(false);
  const courseLibrary = signal<{
    query: string;
    part: string;
    muscle: string | null;
  }>({ query: "", part: "chest", muscle: null });

  // 读一次就够了：课程只在壳里改。读不到（首次启动 / 存储被拒）当作没有课程，
  // 首页仍会从历史记录派生几门出来，页面不会因此空掉。
  void Storage.getItem(COURSE_STORE_KEY)
    .then((raw) => courses.set(parseCourses(raw)))
    .catch((error: unknown) => {
      console.warn("课程读取失败：", error);
    });

  // ---- 全局底部悬浮胶囊提示框（Toast）：替代各页面主内容区的内联横幅与关闭 × ----
  const appToast = signal<ToastMessage | null>(null);
  let appToastSeq = 0;
  let appToastTimer: ReturnType<typeof setTimeout> | null = null;
  const dismissToast = () => {
    if (appToastTimer !== null) {
      clearTimeout(appToastTimer);
      appToastTimer = null;
    }
    appToast.set(null);
  };
  const showToast = (text: string, tone: ToastTone = "info", durationMs?: number) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    appToastSeq += 1;
    appToast.set({ id: appToastSeq, text: trimmed, tone });
    if (appToastTimer !== null) clearTimeout(appToastTimer);
    appToastTimer = setTimeout(() => {
      appToast.set(null);
      appToastTimer = null;
    }, durationMs ?? toastDurationMs(trimmed, tone));
  };
  /** 兼容 `{ ok, text }` 通知写入接口：统一弹出底部胶囊提示，不在内容区堆横幅。 */
  const createToastNotice = <T extends { readonly ok: boolean; readonly text: string }>() => ({
    set: (value: T | null) => {
      if (value === null) return;
      showToast(value.text, value.ok ? "success" : "error");
    },
  });
  const createTextToastNotice = (tone: ToastTone = "info") => ({
    set: (value: string | null) => {
      if (value === null) return;
      showToast(value, tone);
    },
  });
  /** 启动一个用户触发的异步动作：失败落到 Toast，而不是变成未处理的 Promise 拒绝。 */
  const runGuarded = (label: string, task: () => Promise<unknown>): void => {
    void task().catch((error: unknown) => {
      console.warn(`${label}失败：`, error);
      showToast(`${label}失败：${shortError(error)}`, "error");
    });
  };

  // ---- 高校课表与考试（抽象教务适配器 + 桂电 EAMS5 + 自动日程投影） ----
  const timetableDoc = signal<TimetableDocument>(emptyTimetableDocument());
  const timetableTab = signal<TimetableTab>("week");
  const timetableSelectedWeek = signal<number>(1);
  const timetableShowWeekend = signal<boolean>(false);
  const timetableShowNonCurrentWeek = signal<boolean>(false);
  const timetableSyncing = signal<boolean>(false);
  const timetableProgress = signal<string | null>(null);
  const timetableNotice = createToastNotice<TimetableNotice>();
  const timetableLoginOpen = signal<boolean>(false);
  const timetableLoginInitialKind = signal<string | null>(null);
  const timetableLoginError = signal<string | null>(null);
  const openTimetableLogin = (preferredSystemKind?: string) => {
    timetableLoginInitialKind.set(
      typeof preferredSystemKind === "string" && preferredSystemKind.length > 0
        ? preferredSystemKind
        : null,
    );
    timetableLoginError.set(null);
    timetableLoginOpen.set(true);
  };
  const timetableCaptchaDataUrl = signal<string | null>(null);
  const timetableSelectedCourseId = signal<string | null>(null);
  const timetableSelectedExamId = signal<string | null>(null);
  const timetableEditorOpen = signal<boolean>(false);
  const timetableEditorMode = signal<"course" | "exam">("course");

  void Storage.getItem(TIMETABLE_STORE_KEY)
    .then((raw) => {
      const parsed = parseTimetableDocument(raw);
      timetableDoc.set(parsed);
      const sem = activeSemesterOf(parsed);
      timetableSelectedWeek.set(sem ? computeCurrentWeek(sem, new Date()).week : 1);
      // 启动生命周期：先按本地文档重投影（状态按时间推进、被删的课次不复活），
      // 需要的话再后台同步一次教务。见 `bootstrapTimetable`。
      // 这会写本机库并可能请求教务系统，不在首屏关键路径上：等壳带数据出来后再跑。
      deferTask(() => bootstrapTimetable(parsed), 800);
    })
    .catch((error: unknown) => {
      console.warn("课表读取失败：", error);
    });
  // 媒体来源：先读 embedding 的覆盖（`__REIN_HOST__.mediaBaseUrl`），再探一次可用性。
  // 探测会发图片请求，挪到首帧之后，别和本机数据读取抢启动窗口。
  configureExerciseMedia();
  deferTask(() => probeExerciseMedia(), 200);
  // 真实日程单独放一个 signal：在异步回调里改 `DemoState` 不会触发重绘，
  // 而这个 signal 在渲染时被读取，更新它就会重跑读取它的表达式。
  const plugins = signal<readonly DemoPlugin[]>([]);
  // 插件管理状态：连上服务端后由 GET /v1/plugins 填充；离线时用内置 5 插件兜底且仍可交互体验。
  const managedPlugins = signal<readonly ManagedPlugin[]>(defaultManagedPlugins());
  const pluginConfigPath = signal<string | undefined>(undefined);
  const pluginBusy = signal(false);
  const pluginNotice = createToastNotice<PluginNotice>();
  const pluginInstallOpen = signal(false);
  const pluginHostApiLog = signal<string>("");
  // 初始就是空数组，而不是 `null`。
  //
  // `null` 会让界面在第一次读盘（几毫秒到几十毫秒）之间退回 `state().items` 的演示条目，
  // 用户先看到别人的「晨间规划 / 算法课」，再被换成自己的空日程——那几帧足够让人以为
  // 应用串了数据。演示数据只给 `nsh test` 与原型用，不进真实数据通道。
  const agendaItems = signal<readonly demo.DemoItem[]>([]);
  // 与 `agendaItems` 同理：异步回调里改 `DemoState` 不触发重绘，所以 AI 消息单独放一个 signal。
  //
  // 初值是空数组：真正的对话只能来自服务器（本机模式没有 AI），拿演示对话顶上去
  // 等于给用户看一段他没说过的话。
  const aiMessages = signal<readonly DemoState["messages"][number][]>([]);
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

  /**
   * 安排抽屉的状态。
   *
   * 参数只留「用户能改的那一个」：颗数 / 缓冲 / 到点偏移。**计划本身不在这里**——
   * 每次参数变化都重新问一次 `GET /v1/timer/plan`，规则只有服务端那份。
   */
  const planSheetOpen = signal(false);
  const planMode = signal<FocusPlanMode>("smart");
  const planCount = signal(4);
  const planBufferMin = signal(20);
  /**
   * 缓冲是否已经从「上次的设置」里读回来过。
   *
   * 抽屉里那句「✓ 已记住，下次自动沿用 N 分钟」必须只在**真的记住了**之后才显示：
   * 没落地就写「已记住」，用户下次打开发现还是 20 分钟，会以为这个开关坏了。
   */
  const bufferRemembered = signal(false);
  /**
   * 到点目标：今天/明天 + 时:分。
   *
   * 默认「一小时后、按 5 分钟向上取整」——比默认 09:00 更接近「我刚坐下，打算做一小时」。
   */
  const planUntil = signal<demo.UntilValueShape>(
    // 对齐到 5 分钟格子：分钟列是 5 分钟一格，默认值落在 24 分会让每动一格都跳。
    demo.snapUntilToStep(demo.untilFromMs(Date.now() + 60 * 60_000 + 5 * 60_000), 5),
  );
  /** 抽屉里那份草案计划（与页面上那份分开：改参数时不该抖动正在显示的主计划）。 */
  const planDraft = signal<TimerPlanView | null>(null);
  const planBusy = signal(false);
  /**
   * 结束 / 放弃的确认弹窗状态。弹窗打开前计时会先自动暂停（见 openSkipConfirm /
   * openAbandonConfirm）；`wasRunning` 记录暂停前是否在走，取消时据此恢复。
   */
  const timerDialog = signal<{
    readonly kind: "skip" | "abandon";
    readonly title: string;
    readonly body: string;
    readonly note: string;
    readonly confirmLabel: string;
    readonly cancelLabel: string;
    readonly wasRunning: boolean;
    readonly mode: "focus" | "short_break" | "long_break" | "count_up";
    readonly elapsedMs: number;
  } | null>(null);
  const timerDialogBusy = signal(false);
  let timerDialogPause: Promise<unknown> | null = null;
  /** 本次计划里已提前结束的颗数与分钟数：结束条要如实说，不能冒充全部完整。 */
  const timerRunSkips = signal<{ readonly rounds: number; readonly focusMin: number }>({
    rounds: 0,
    focusMin: 0,
  });
  const timerCompletion = signal<{ readonly title: string; readonly text: string } | null>(null);
  /** 阶段结束提示音（本地偏好，与运行音频同一套生成器；关闭只影响声音反馈）。 */
  const timerSoundOn = signal(true);
  let timerSoundTouched = false;
  const toggleTimerSound = () => {
    timerSoundTouched = true;
    const next = !timerSoundOn();
    timerSoundOn.set(next);
    void Storage.setItem("rein.timer.sound.v1", next ? "on" : "off").catch((error: unknown) => {
      console.log(`保存提示音设置失败（本次仍生效）：${String(error)}`);
    });
    showToast(next ? "提示音已开启" : "提示音已关闭", "info");
  };
  void Storage.getItem("rein.timer.sound.v1")
    .then((raw) => {
      if (!timerSoundTouched && (raw === "on" || raw === "off")) {
        timerSoundOn.set(raw === "on");
      }
    })
    .catch(() => undefined);
  /** 开始命令飞行中：页面主按钮禁用防连点；计划重排不算开始中。 */
  const timerStarting = signal(false);
  /**
   * 本次暂停的起始时刻（本机毫秒），用于暂停看门狗。
   *
   * 不进服务端文档：它约束的是「这一台设备前有没有人」，而两台设备的暂停计时一旦同步就会
   * 互相打架（A 暂停、B 续跑，累计值该算谁的）。所以它只是壳里的运行期状态。
   */
  const pauseStartedAt = signal<number | null>(null);
  /** 暂停看门狗是否已经触发过：避免每秒都发一条 `skip`。 */
  const pauseAutoEnded = signal(false);
  /**
   * 已经自动收尾过的阶段（用该阶段的 `endsAt` 认领）。
   *
   * 每秒的检查会反复看到「读数为 0」，没有这个标记就会连发多条 `skip`，把一整个计划跑完。
   */
  const autoAdvancedFor = signal<number | null>(null);
  /** 通知没送达时的界面兜底文案：走全局底部胶囊提示。 */
  const focusNotice = createTextToastNotice("info");
  /** 沉浸层：0 = 关闭，1 = 专注层，2 = 完全沉浸。 */
  const immersiveLevel = signal<0 | 1 | 2>(0);
  /** 🔒 强制模式：本地持久化偏好（离开窗口才结束本段专注；默认关，破坏性动作不默认开）。 */
  const forcedMode = signal(false);
  let forcedModeTouched = false;
  const setForcedMode = (enabled: boolean) => {
    forcedModeTouched = true;
    forcedMode.set(enabled);
    void Storage.setItem(FOCUS_FORCED_MODE_STORAGE_KEY, serializeFocusForcedMode(enabled)).catch(
      (error: unknown) => {
        console.log(`保存强制模式设置失败（本次仍生效）：${String(error)}`);
      },
    );
  };
  void Storage.getItem(FOCUS_FORCED_MODE_STORAGE_KEY)
    .then((raw) => {
      if (!forcedModeTouched) {
        forcedMode.set(parseFocusForcedMode(raw));
      }
    })
    .catch((error: unknown) => {
      console.log(`读取强制模式设置失败（本次用默认关闭）：${String(error)}`);
    });
  // 会话列表：壳没有独立的侧栏，顶部 chips 用它渲染。
  const aiConversations = signal<readonly ConversationRow[]>([]);
  // 历史搜索命中。之前这个面板读的是 `state.messages`（演示数据），
  // 于是真实会话里搜出来的全是假消息。现在走服务端 `/v1/messages/search`。
  const aiHistHits = signal<readonly HistHitView[]>([]);
  // 模型服务商：徽章与详情面板的数据源。
  // 它回答的是"我现在用的是什么模型、支不支持工具"——用户改完配置最想看到的东西。
  const aiProviders = signal<ProvidersResponse | null>(null);
  // 读模型配置失败的原因。不吞掉：静默失败会让用户以为"这个版本没有模型信息"。
  const aiModelError = signal<string | null>(null);
  // 模型选择 Sheet（输入条上的芯片打开）是否展开。
  const aiModelPickerOpen = signal(false);
  // 聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）。
  const aiProcessSettings = signal<ChatProcessSettingsView | null>(null);
  const aiProcessSettingsError = signal<string | null>(null);
  const aiProcessSettingsBusy = signal(false);
  // 待发送的 AI 附件（通过输入条左侧「+」按钮或粘贴添加）。
  const aiAttachments = signal<readonly AiComposerAttachmentView[]>([]);
  let aiAttachmentSeq = 0;
  /**
   * 生成中继续输入排队等待的后续消息（1:1 复刻 AI-Bulter 待发送队列）：
   * 本轮 Run 结束后自动转正依次发送，用户可在队列里单条取消。
   */
  interface PendingAiOutgoing {
    readonly id: string;
    readonly text: string;
    readonly promptText: string;
    readonly attachments: readonly AiComposerAttachmentView[];
  }
  const aiPendingQueue = signal<readonly PendingAiOutgoing[]>([]);
  let aiPendingSeq = 0;
  // 会话树 / 发送 / 分支 / 队列统一运行时：订阅其变更驱动壳 JSX 重算。
  const chatRuntimeVersion = signal(0);
  /** 单会话「分支结构」弹窗开关（标题栏动作只改状态，弹窗仍由持久舞台渲染）。 */
  const aiBranchDialogOpen = signal(false);
  const composerFocusToken = signal(0);
  const chatRuntime = configureChatRuntime({
    getApi: () => {
      const api = createHostApi();
      return api ? (api as unknown as RuntimeApiLike) : null;
    },
    runStream: (api, runId, onChunk, onReplace, onStepStarted, onStepCompleted) =>
      runStream(
        api as unknown as Parameters<typeof runStream>[0],
        runId,
        onChunk,
        onReplace,
        onStepStarted,
        onStepCompleted,
      ),
    storage: {
      getItem: (key) => Storage.getItem(key),
      setItem: (key, value) => Storage.setItem(key, value),
    },
    pollPendingApproval: async (runId) => {
      const api = createHostApi();
      if (!api) return null;
      const list = await api.listApprovals(runId);
      const first = list[0];
      return first
        ? { request_id: first.request_id, tool: first.tool, title: first.title, risk: first.risk }
        : null;
    },
    onToast: (message, kind) => showToast(message, kind === "error" ? "error" : "info", 3200),
    onAgendaMutated: () => {
      const api = createHostApi();
      if (api) void refreshFromBackend(api, { replaceEmpty: true });
      void refreshLocalPending();
    },
    onConversationsChanged: (rows) => {
      aiConversations.set(
        rows.map((row) => ({
          conversation_id: row.conversation_id,
          title: row.title,
          created_at: row.created_at,
          updated_at: row.updated_at,
          last_message_preview: row.last_message_preview ?? null,
        })) as unknown as ConversationRow[],
      );
    },
  });
  setMessageFlightReducedMotionResolver(() => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  });
  effect(() => {
    const unsubscribe = chatRuntime.subscribe(() => chatRuntimeVersion.update((v) => v + 1));
    return unsubscribe;
  });
  void chatRuntime.hydrate().then(() => {
    void Storage.getItem(STORAGE_KEY_NEW_SESSION_MODEL).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as Partial<ChatModelSelection>;
        if (parsed && typeof parsed === "object") {
          chatRuntime.sessionSelection = {
            config_id: typeof parsed.config_id === "string" ? parsed.config_id : null,
            model: typeof parsed.model === "string" ? parsed.model : null,
            reasoning_effort: typeof parsed.reasoning_effort === "string" ? parsed.reasoning_effort : null,
          };
        }
      } catch {
        // 偏好损坏时忽略
      }
    });
    void chatRuntime.refreshConversations();
  });
  // 模型面板的请求状态与结果。`notice.ok=false` 时显示的是**上游原文**，
  // 不是"操作失败"——用户要的是"401 invalid api key"这句话。
  const aiModelBusy = signal(false);
  // 审批：当前 Run、待办、以及"以后都不用问"的确认态。
  // `aiActiveRunId` 单独用信号而不是复用模块变量 `aiRunId`：effect 只在信号变化时重跑。
  const aiActiveRunId = signal<string | null>(null);
  const aiApproval = signal<ApprovalRequestView | null>(null);
  const aiApprovalConfirming = signal(false);
  const aiApprovalBusy = signal(false);
  // 记忆：看得见才敢让它记。
  const aiMemories = signal<MemoriesResponse | null>(null);
  const aiMemoriesError = signal<string | null>(null);
  const aiMemoryOpen = signal(false);
  const aiMemoryBusy = signal(false);
  const aiMemoryNotice = createTextToastNotice("info");
  const aiMemorySettingsNotice = createToastNotice<{ ok: boolean; text: string }>();
  const aiModelNotice = createToastNotice<{ ok: boolean; text: string }>();
  // AI 控制中心分区、每日 Reflect、账号级自动放行。
  const aiSettingsTab = signal<AiSettingsTab>("providers");
  const aiReflectBusy = signal(false);
  const aiReflectResult = signal<ReflectResponse | null>(null);
  const aiReflectError = signal<string | null>(null);
  const aiStanding = signal<StandingApprovalsResponse | null>(null);
  const aiStandingError = signal<string | null>(null);
  const aiStandingBusy = signal(false);
  const aiStandingNotice = createToastNotice<{ ok: boolean; text: string }>();
  // 用户画像（每次聊天完整注入）
  const aiProfile = signal<ProfileResponse | null>(null);
  const aiProfileError = signal<string | null>(null);
  const aiProfileBusy = signal(false);
  const aiProfileNotice = createToastNotice<{ ok: boolean; text: string }>();
  // 记忆向量模型（本地 multilingual-e5-small ONNX + 远程 /embeddings）
  const aiMemoryEmbedding = signal<MemoryEmbeddingStatusView | null>(null);
  const aiMemoryEmbeddingError = signal<string | null>(null);
  const aiMemoryEmbeddingBusy = signal(false);
  const aiMemoryEmbeddingNotice = createToastNotice<{ ok: boolean; text: string }>();
  // AI 连接器（工具分组的导入/开关）
  const aiConnectors = signal<ConnectorsResponse | null>(null);
  const aiConnectorsError = signal<string | null>(null);
  const aiConnectorsBusy = signal(false);
  const aiConnectorsNotice = createToastNotice<{ ok: boolean; text: string }>();
  /** 上次查询的序号：用来丢弃"后发先至"的旧响应。 */
  let histQuerySeq = 0;
  // 设置页的真实数据：设备列表与三条流的游标。
  // 三者都用 `null` 表示「还没读到」，而不是拿空数组 / 0 兜底：
  // 「0 台设备」「0 条事件」都是具体断言，读不到不是 0。
  const settingsDevices = signal<readonly DeviceDto[] | null>(null);
  const settingsDevicesError = signal(false);
  const settingsSync = signal<SettingsSyncFacts | null>(null);
  const settingsSyncError = signal(false);
  const settingsSyncing = signal(false);
  const settingsDeviceNotice = createToastNotice<SettingsNotice>();
  const settingsRevokingDeviceId = signal<string | null>(null);
  const settingsDataNotice = createToastNotice<SettingsNotice>();

  // 服务器配置列表与实时探测状态（持久化在 Storage，支持热切换本机服或个人自托管服务器）。
  const serverProfiles = signal<ServerProfilesState>(defaultServerProfilesState());
  const serverProbe = signal<ServerProbeResult | null>(null);
  const serverProbing = signal(false);
  const serverSwitching = signal(false);
  const serverNotice = createToastNotice<SettingsNotice>();

  const persistServerProfiles = (next: ServerProfilesState) => {
    serverProfiles.set(next);
    const active = activeServerProfile(next);
    setActiveHostConfig(profileToHostConfig(active));
    void Storage.setItem(SERVER_PROFILES_STORAGE_KEY, serializeServerProfiles(next)).catch(
      (error: unknown) => {
        console.log(`保存服务器配置失败：${String(error)}`);
      },
    );
  };

  const probeServerUrl = async (baseUrl: string): Promise<ServerProbeResult> => {
    serverProbing.set(true);
    try {
      const result = await HttpHostApi.probeServer(baseUrl);
      serverProbe.set(result);
      return result;
    } finally {
      serverProbing.set(false);
    }
  };

  const router = createRouter("/agenda");
  /**
   * 页面层级栈：主页面 → 设置 → 模型配置 的逐级返回靠它（见 `src/shell/pageStack.ts`）。
   *
   * 它和 `router` 各管一段：路由记 URL 与深链（含详情浮层），层级栈只记「用户看见的
   * 页面树」。返回键读的是栈，不再用浏览历史反推——历史里混着同一页的列表屏 / 详情屏
   * 与 replace，拿去当层级用会退回一个用户看不见的状态。
   *
   * 每帧与路由对齐一次（`router.subscribe`），所以深链、系统后退、切页签都自动正确。
   */
  const pageStack = signal<PageStack>(
    createPageStack({ page: "agenda", path: router.current.path }),
  );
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
  const taskFloatVisible = computed(() => {
    if (sessionMounted() || runMounted() || immersiveLevel() !== 0 || planSheetOpen()) {
      return false;
    }
    const s = state();
    if (s.mobileSearchOpen || s.aiHistOpen) return false;
    if (sessionMachine() !== null || isRunActive()) return true;
    const snap = timerSnapshot();
    if (snap === null || snap.status === "idle") return false;
    return s.page !== "timer" || (narrow() && s.pane === "list");
  });
  /**
   * 窄屏浏览列表的时间跳转器要抬到底部浮层之上：Tab Bar + 周期切换行 +（AI 常驻输入区）+（任务胶囊）。
   * 与 `AppShell` 的 `bottomBarInset` 同一套叠放顺序，这里只需要一个够用的数值。
   */
  const browseBottomInset = (): number => {
    if (!narrow()) return 12;
    const dock = demo.demoDock(state()).enabled ? METRICS.composerDockHNarrow : 0;
    const floatTask = taskFloatVisible() ? METRICS.taskFloatH + FLOAT_STACK_GAP : 0;
    // 有任务胶囊时底部壳多一层 `FLOAT_STACK_GAP`，留 16pt 让位避免压住任务条与壳底采图条。
    return METRICS.tabBarH + METRICS.periodBarH + 8 + dock + floatTask + (floatTask > 0 ? 16 : 8);
  };

  /**
   * 底部悬浮操作行的纯数据模型（不传 JSX、不在这里决定显隐）。
   *
   * 控件种类来自注册表 `bottomBar.kind`；窄屏 / 清单屏 / 搜索 / 收纳 / 键盘 / 全屏任务
   * 等显隐条件由壳按声明统一判定，所有出现、消失、移除、替换都由壳的 presence 播动画。
   */
  const bottomBarModel = (): BottomBarModel | undefined => {
    const kind = resolveShell(state().page).bottomBar?.kind;
    if (kind === "period-switch") {
      if (state().page === "fitness-stats") {
        // 这里只投底部切换条需要的值，不为它构造其余页面 props（统计页 props 很大时同样适用）。
        const stats = pageProps()["fitness-stats"];
        return {
          kind: "period-switch",
          items: FITNESS_STATS_SCALES,
          view: stats.view,
          onViewChange: (next) => stats.onViewChange(next as typeof stats.view),
          onPrev: () => stats.onStep(-1),
          onNext: () => stats.onStep(1),
          onToday: stats.onToday,
          // 「总」没有前后可翻，也没有「今天」可回（它不属于某一天）。
          steppable: stats.view !== "total",
          showToday: stats.view !== "total",
        };
      }
      // 日程只需要视角与翻页回调：不要为底部切换条重建整份日程页 props。
      const view = agendaViewFor(state(), narrow());
      return {
        kind: "period-switch",
        items: AGENDA_PERIOD_ITEMS,
        view,
        onViewChange: (next) =>
          update((current) => ({
            ...current,
            agendaView: next as AgendaScale,
            selAgenda: null,
            selAgendaDate: null,
          })),
        onNext: () =>
          update((current) => ({
            ...current,
            dayOffset: demo.stepAgendaOffset(current.agendaView, current.dayOffset, 1),
            selAgenda: null,
            selAgendaDate: null,
          })),
        onPrev: () =>
          update((current) => ({
            ...current,
            dayOffset: demo.stepAgendaOffset(current.agendaView, current.dayOffset, -1),
            selAgenda: null,
            selAgendaDate: null,
          })),
        onToday: () =>
          update((current) => ({
            ...current,
            dayOffset: 0,
            selAgenda: null,
            selAgendaDate: null,
          })),
        // 浏览的前后跳与「今天」在列表自己的时间跳转器里，浮层这一组不再重复。
        steppable: view !== "browse",
        showToday: view !== "browse",
      };
    }
    if (kind === "timetable") {
      // 课表的周次与视图导航数据：只算底部条需要的值，不构建整份课表页 props。
      const doc = timetableDoc();
      const activeSem = activeSemesterOf(doc);
      const total = Math.max(1, activeSem?.totalWeeks ?? 18);
      const weekStatus = activeSem ? computeCurrentWeek(activeSem, new Date()) : null;
      const exams = timetableActiveExams();
      return {
        kind: "timetable",
        tab: timetableTab(),
        week: timetableSelectedWeek(),
        totalWeeks: total,
        currentWeek: weekStatus?.inTerm ? weekStatus.week : null,
        examCount: exams.filter((exam) => exam.status !== "finished").length,
        onTabChange: (tab: TimetableTab) => timetableTab.set(tab),
        onPrevWeek: () =>
          timetableSelectedWeek.update((w) => Math.max(1, Math.min(total, w - 1))),
        onNextWeek: () =>
          timetableSelectedWeek.update((w) => Math.max(1, Math.min(total, w + 1))),
        onCurrentWeek: () =>
          timetableSelectedWeek.set(
            activeSem ? computeCurrentWeek(activeSem, new Date()).week : 1,
          ),
      };
    }
    return undefined;
  };

  /**
   * 读取设置页要显示的真实数据：设备列表 + 三条流的游标。
   *
   * 只在「连上宿主」与「打开设置页」时各读一次，不轮询：这些值没有实时性要求，
   * 用户下次打开设置页就会重读。
   */
  const refreshSettings = async (options: { readonly light?: boolean } = {}) => {
    settingsSyncing.set(true);
    try {
      const api = createHostApi();

      // 只有连着服务器才探测地址：本机模式没有可探测的地址，探测只会显示一条假错误。
      if (isServerBackend()) {
        void probeServerUrl(api.baseUrlValue);
      } else {
        serverProbe.set(null);
        await refreshLocalPending(true);
      }

      // 设备列表：失败必须与「空列表」分开——空列表是「这个账号还没有配对过设备」，
      // 读取失败是「不知道有没有」。后者不能显示成前者。
      const readDevices = async (): Promise<void> => {
        try {
          const list = await api.listDevices();
          settingsDevices.set(list.devices);
          settingsDevicesError.set(false);
        } catch (error) {
          settingsDevices.set(null);
          settingsDevicesError.set(true);
          console.log(`读取设备列表失败：${String(error)}`);
        }
      };

      // 启动后的后台预热（light）：只取设备数给外壳账号区用。
      // 日程游标（一次全量首页读取）、会话游标（最多翻 10 页 × 500 条消息）与计时器
      // 这些只在设置页被看见：打开设置页时路由监听会触发完整刷新，别在启动后几秒里
      // 抢网络和主线程。
      if (options.light === true) {
        await readDevices();
        return;
      }

      // 三条流各自独立读取：某一条读不到只把该行置为未知（界面显示 —），
      // 不把其它行一起抹成 0，也不把「读不到」说成 0。
      // 它们互不依赖，先同时发出（原来逐个 await，弱网下 4 个 RTT 直接相加）。
      const agendaCursorTask = api
        .listAgenda()
        .then((snapshot) => snapshot.cursor)
        .catch(() => null);
      const conversationsTask = api
        .listConversations(20)
        .then((list) => list.conversations)
        .catch(() => null);
      const timerRevisionTask = api
        .getTimer()
        .then((snapshot) => snapshot.revision)
        .catch(() => null);

      await readDevices();
      const agendaCursor = await agendaCursorTask;
      const conversations = await conversationsTask;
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
      const timerRevision = await timerRevisionTask;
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
    } finally {
      settingsSyncing.set(false);
    }
  };

  const revokeDeviceAction = async (deviceId: string) => {
    const api = createHostApi();
    if (!api) {
      settingsDeviceNotice.set({ ok: false, text: "当前未连接宿主，无法撤销设备" });
      return;
    }
    settingsRevokingDeviceId.set(deviceId);
    settingsDeviceNotice.set(null);
    try {
      const result = await api.revokeDevice(deviceId);
      settingsDeviceNotice.set({
        ok: true,
        text: result.already
          ? `设备 ${demo.shortId(deviceId)} 此前已处于撤销状态`
          : `已撤销设备 ${demo.shortId(deviceId)}（新连接将被拒绝）`,
      });
      await refreshSettings();
    } catch (error) {
      settingsDeviceNotice.set({
        ok: false,
        text: `撤销设备失败：${String(error)}`,
      });
    } finally {
      settingsRevokingDeviceId.set(null);
    }
  };

  /**
   * 读今天的专注记录（服务端日程里 `source_plugin = rein.focus` 的条目）。
   *
   * 时间窗口按**本地**日期算：服务端按 UTC 毫秒返回与窗口相交的条目，跨天的再多由
   * `toFocusRecords` 按本地日期筛一次。窗口只是缩小传输量，不是「今天」的判定者。
   */
  const loadFocusRecords = async (api: HostApi) => {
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
  const loadFocusPlan = async (api: HostApi): Promise<TimerPlanView | null> => {
    // 页面上的计划条与抽屉共用同一条查询（含夜间终点），否则两处会排出不同的计划。
    const dto = await api.getTimerPlan(
      `mode=smart&buffer_ms=${planBufferMin() * 60_000}&cutoff_ms=${nightCutoffMs()}`,
    );
    return demo.toFocusPlanView(dto);
  };

  /**
   * 日程变了就重排计划：计划条读的是「现在有哪些安排」，日程一改，那份摘要就过期了。
   *
   * 失败时**保留**上一次的计划而不是清空：日程写入本身已经成功，此时把计划条整块抹掉会让
   * 用户以为连日程也坏了。留一行日志，下一轮刷新会自愈。
   */
  const refreshFocusPlanQuietly = async (api: HostApi) => {
    try {
      focusPlan.set(await loadFocusPlan(api));
    } catch (error) {
      console.log(`日程变化后重排计划失败：${String(error)}`);
    }
  };

  // 宿主状态分两层，别再混成一个布尔：
  //
  // - `hostConnected`：**是否连着服务器**。所有核心功能均可完全离线本地运行，服务器仅用于可选多端同步与设备管理；
  // - `localMode`：当前是不是在「本机模式」跑。它决定徽章与横幅怎么说，
  //   并且在服务器连不上时告诉用户「你的数据仍然在、只是没同步」。
  //
  // 以前只有一个 `hostConnected`，于是「没连服务器」和「没有数据」被当成同一件事，
  // 壳只能回退到演示数据——用户真正写下的东西无处可存。
  const hostConnected = signal(false);
  const localMode = signal(true);
  /** 本机待同步条数的摘要（横幅用；`null` = 都同步过了）。 */
  const localPending = signal<string | null>(null);
  /** 启动链未完成的原因（横幅常驻显示；`null` = 正常）。 */
  const bootError = signal<string | null>(null);
  /**
   * 首帧启动占位：本地主数据读完前只渲染 {@link BootSplash}，不先为全空数据建一遍壳。
   * 本地主数据（日程/计时/专注记录/计划预览）就绪后置 false，壳一次性带数据渲染。
   * 之后服务器同步在后台进行，只更新已有界面，不再回到占位屏。
   */
  const bootSplash = signal(true);
  const bootSplashLabel = signal("正在读取本机数据…");
  /** 最近一次日程刷新失败的原因（`null` = 正常；保留上一次已显示的数据）。 */
  const agendaLoadError = signal<string | null>(null);

  /**
   * 刷新「待同步」摘要。`coreOnly`：只读主文档 + 轻量轨迹提示，不触发轨迹 sidecar
   * 解析（启动后 / 设置页刷新用它，避免首屏之后立刻解析几 MB 轨迹造成卡顿）。
   */
  const refreshLocalPending = async (coreOnly = false): Promise<void> => {
    try {
      const store = localStoreInstance();
      if (coreOnly) {
        const core = await store.coreSnapshot();
        localPending.set(pendingSummary(core, store.knownPendingTracks()));
      } else {
        localPending.set(pendingSummary(await store.snapshot()));
      }
    } catch {
      localPending.set(null);
    }
  };

  /** 把当前后端的 AI 会话、最近消息、模型服务商、记忆与自动放行读进界面。 */
  const refreshAiState = async (api: HostApi): Promise<void> => {
    // 互不依赖的读并行发出（原来 5 个请求逐个等待，弱网下直接累加 RTT）；
    // 消息依赖会话 id，等会话列表回来再拉。每个请求各自接住失败，不影响其余域。
    const conversationsTask = api.listConversations(20).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const providersTask = api.getProviders().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const memoriesTask = api.listMemories().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const standingTask = api.listStandingApprovals().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const conversations = await conversationsTask;
    if (conversations.ok) {
      const list = conversations.value;
      aiConversations.set(list.conversations);
      const latest = list.conversations[0];
      if (latest) {
        aiConversation = latest.conversation_id;
        try {
          const page = await api.listMessages(latest.conversation_id, 0, 200);
          aiMessages.set(page.messages.map(toAiMessage));
        } catch {
          // 消息恢复失败不影响其余 AI 状态。
        }
      } else {
        aiConversation = null;
        aiMessages.set([]);
      }
    }
    const providers = await providersTask;
    if (providers.ok) {
      aiProviders.set(providers.value);
      aiModelError.set(null);
    } else {
      aiModelError.set(String(providers.error).slice(0, 160));
    }
    const memories = await memoriesTask;
    if (memories.ok) {
      aiMemories.set(memories.value);
      aiMemoriesError.set(null);
    }
    const standing = await standingTask;
    if (standing.ok) {
      aiStanding.set(standing.value);
      aiStandingError.set(null);
    }
  };

  // 全部历史合成页由 `AiHistoryPage` 直接从 `chatRuntime` 合成并加载分页；
  // 壳侧只在进入 AI 正/负一层时刷新会话列表（供首页三态与话题延续判断）。
  const activePage = computed(() => state().page);
  effect(() => {
    const page = activePage();
    if (page === "ai" || page === "ai-history") {
      void chatRuntime.refreshConversations();
    }
  });

  /**
   * 把某个后端的真实数据读进界面。
   *
   * `replaceEmpty`：本机模式必须为 `true`。否则空日程会保留上一次的演示条目，
   * 用户就分不清「我这里真的没有安排」和「界面在给我看样例」。
   */
  const refreshFromBackend = async (
    api: HostApi,
    options: { readonly replaceEmpty: boolean; readonly agendaRowsFromLocal?: boolean },
  ): Promise<void> => {
    const backendLabel = api.baseUrlValue.length === 0 ? "local" : "remote";
    bootPerf.mark("refresh:start", backendLabel);
    const settle = <T,>(task: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> =>
      task.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    // 日程是启动链的主数据，但它的失败不能阻断计时、专注记录、计划的刷新：
    // 每一域独立降级，读不到就保留已显示的数据并记录可见的错误。
    // 先把四个互不依赖的读同时发出（原来串行等待，RTT 直接相加），日程优先落地。
    // `agendaRowsFromLocal`：刚完成同步时本机库已是「服务器 + 本机未推送」的合并结果，
    // 直接从本机库投影日程，省掉启动时再翻一遍服务器全量分页（每页一次整库写）。
    const agendaTask = settle(
      options.agendaRowsFromLocal === true
        ? fetchAllAgendaRows(localHostApi())
        : fetchAllAgendaRows(api),
    );
    const timerTask = settle(api.getTimer());
    const focusRecordsTask = settle(loadFocusRecords(api));
    const focusPlanTask = settle(loadFocusPlan(api));
    const agendaResult = await agendaTask;
    if (agendaResult.ok) {
      agendaLoadError.set(null);
      if (agendaResult.value.length > 0 || options.replaceEmpty) {
        setAgendaRows(agendaResult.value);
      }
      bootPerf.mark("refresh:agenda", `${backendLabel} rows=${agendaResult.value.length}`);
    } else {
      agendaLoadError.set(`日程读取失败：${shortError(agendaResult.error)}`);
      console.warn(`刷新日程失败（保留当前已显示的数据）：${String(agendaResult.error)}`);
    }
    const timerResult = await timerTask;
    if (timerResult.ok) {
      timerSnapshot.set(toDemoTimer(timerResult.value));
    } else {
      console.log(`计时状态读取失败：${String(timerResult.error)}`);
    }
    const focusRecordsResult = await focusRecordsTask;
    if (focusRecordsResult.ok) {
      focusRecords.set(focusRecordsResult.value);
    } else {
      console.log(`专注记录读取失败（今天按「没有记录」显示）：${String(focusRecordsResult.error)}`);
    }
    const focusPlanResult = await focusPlanTask;
    if (focusPlanResult.ok) {
      focusPlan.set(focusPlanResult.value);
    } else {
      console.log(`专注计划读取失败（这一次不显示计划预览）：${String(focusPlanResult.error)}`);
    }
    bootPerf.mark("refresh:done", backendLabel);
    // 抽屉里的「草案」、热力图与插件不必抢在首屏前面：放到后续宏任务里再做。
    //
    // 桌面端那块安排面板是**常驻**的：不排的话，用户一进番茄钟看到的就是
    // 「读不到计划：宿主未连接」——他会以为功能坏了，而不是「还没算」。
    deferTask(() => refreshPlanDraft());
    deferTask(() => loadHeatmap());
    deferTask(() => refreshPlugins());
  };

  /** 回到本机模式：切换后端、读本机数据、把「待同步几条」算出来。 */
  const fallBackToLocal = async (): Promise<void> => {
    activateServerHost(null);
    hostConnected.set(false);
    localMode.set(true);
    const localApi = localHostApi();
    await refreshFromBackend(localApi, { replaceEmpty: true });
    await refreshAiState(localApi);
    await refreshLocalPending(true);
  };

  const formatSyncReport = (report: Awaited<ReturnType<typeof syncWithServer>>): string => {
    const parts: string[] = [];
    if (report.pushed > 0) parts.push(`上传 ${report.pushed} 条`);
    if (report.deleted > 0) parts.push(`删除 ${report.deleted} 条`);
    if (report.imported > 0) parts.push(`接收 ${report.imported} 条`);
    if (report.memoriesPushed > 0) parts.push(`记忆 ${report.memoriesPushed} 条`);
    if (report.tracksPushed > 0) parts.push(`轨迹 ${report.tracksPushed} 条`);
    if (report.errors.length > 0) parts.push(`${report.errors.length} 条未同步`);
    return parts.length > 0 ? `同步：${parts.join("、")}` : "本机与服务器已一致";
  };

  // 断网降级后的自动重连状态（只在「之前在线的服务器连接中途断了」时使用）。
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let reconnectRunning = false;
  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const connectWithCurrentHost = async (options: {
    readonly retries: number;
    readonly isSwitch: boolean;
  }): Promise<boolean> => {
    // 这里**必须**用配置构造 HTTP 后端，而不是 `createHostApi()`：后者在没有服务器时
    // 返回本机后端，那样「连接服务器」就变成「连接自己」，永远不会成功也永远不会报错。
    const api = buildHttpHostApi(resolveHostConfig());
    if (api === null) {
      await fallBackToLocal();
      if (options.isSwitch) {
        serverNotice.set({ ok: false, text: "服务器配置无效，请检查地址与认证信息" });
      }
      return false;
    }
    if (options.isSwitch) {
      clearReconnectTimer();
      reconnectAttempt = 0;
      serverSwitching.set(true);
      serverNotice.set(null);
      aiConversation = null;
    }
    try {
      // 探活：能读出日程才算连上（只 ping 端口不足以证明协议兼容与认证通过）。
      //
      // 只读第一页：原来探活就把整份日程翻页拉完，紧接着同步再拉一遍、刷新再拉一遍，
      // 一次启动对同一份数据翻三遍。探活只负责证明「这一台服务器能说这套协议」，
      // 全量留给同步阶段一次拉完。
      let rows: Awaited<ReturnType<typeof fetchAllAgendaRows>> = [];
      let lastError: unknown = null;
      const maxAttempts = Math.max(1, options.retries);
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          const probe = await api.listAgenda(undefined, undefined, 0);
          rows = toAgendaRows(probe.items, new Date());
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (attempt + 1 < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      }
      if (lastError !== null) {
        throw lastError;
      }
      bootPerf.mark("server:probe-ok");

      // 连上了：启用写穿透容错包装（在线镜像进本机，中途断网无缝退回本机继续写），
      // 再把本机未推送的改动推上去、把服务器快照拉回来。
      const resilient = new ResilientHostApi(api, localHostApi(), localStoreInstance(), {
        onNetworkFallback: () => {
          const wasConnected = hostConnected();
          activateServerHost(null);
          hostConnected.set(false);
          localMode.set(true);
          void refreshLocalPending(true);
          if (wasConnected) {
            showToast("与服务器的连接已中断，已切回本机模式；正在后台尝试重连", "warning");
          }
          scheduleReconnect();
        },
      });
      activateServerHost(resilient);
      hostConnected.set(true);
      localMode.set(false);
      clearReconnectTimer();
      reconnectAttempt = 0;

      let syncNote = "";
      let syncComplete = false;
      try {
        const report = await syncWithServer({
          store: localStoreInstance(),
          server: api,
          serverKey: api.baseUrlValue,
          accountId: api.boundAccountId,
          now: () => Date.now(),
        });
        await refreshLocalPending();
        syncComplete = report.complete === true;
        syncNote = formatSyncReport(report);
        if (report.errors.length > 0) {
          console.log(`同步有未完成项：${report.errors.join(" | ")}`);
        }
      } catch (error) {
        // 同步失败不等于连不上：日程仍以服务器为准，本机改动留在本机等下次。
        syncNote = `同步未完成：${String(error)}`;
        console.log(syncNote);
      }
      bootPerf.mark("server:sync-done", syncComplete ? "complete" : "partial");

      // 同步之后刷新界面。同步完整跑完时本机库已经是「服务器视角」的全量合并结果
      // （`syncWithServer` 步骤 5 刚合并完），日程直接本地投影即可；否则才回退到
      // 再拉一遍服务器日程。
      await refreshFromBackend(resilient, { replaceEmpty: true, agendaRowsFromLocal: syncComplete });
      // 设置页数据、AI 历史/服务商/记忆不是首屏必需：挪到后台，别和首屏抢请求与渲染。
      // 设置预热只拉设备数（外壳账号区要用）；游标/会话消息等打开设置页时再读（见路由监听）。
      deferTask(() => refreshSettings({ light: true }), 1500);
      deferTask(() => refreshAiState(resilient));
      if (!isServerBackend()) {
        // 初始化刷新期间又掉线并自动退回本机：不要报告「连接成功」。
        return false;
      }
      if (options.isSwitch) {
        const active = activeServerProfile(serverProfiles());
        serverNotice.set({
          ok: true,
          text: `已连接到「${active.name}」（${active.baseUrl}），${syncNote}`,
        });
      } else {
        console.log(`已连接服务器 ${api.baseUrlValue}：${syncNote}`);
      }
      void rows;
      bootPerf.mark("boot:done", "online");
      if (!options.isSwitch) console.log(bootPerf.summary());
      return true;
    } catch (error) {
      // 连不上：若之前在线或用户主动切换服务器，则切回本机模式并重载本机数据；
      // 若启动时本就已处于本机模式且刚读过本机数据，避免重复刷新触发多余重绘打断当前手势。
      const wasConnected = isServerBackend() || hostConnected();
      if (wasConnected || options.isSwitch) {
        await fallBackToLocal();
      } else {
        activateServerHost(null);
        if (hostConnected()) hostConnected.set(false);
        if (!localMode()) localMode.set(true);
      }
      if (options.isSwitch) {
        settingsDevices.set(null);
        settingsDevicesError.set(true);
        settingsSync.set(null);
        settingsSyncError.set(true);
        void probeServerUrl(api.baseUrlValue);
        serverNotice.set({
          ok: false,
          text: `连接失败（${api.baseUrlValue}）：${String(error)}。已回到本机模式，所有功能均可正常离线使用`,
        });
      } else {
        console.log(`服务器未连接，使用本机模式：${String(error)}`);
        bootPerf.mark("boot:done", "local-only");
        console.log(bootPerf.summary());
      }
      return false;
    } finally {
      if (options.isSwitch) {
        serverSwitching.set(false);
      }
    }
  };

  /** 安排下一次后台自动重连：仅在未选择「仅本机使用」且尚未连上时生效。 */
  const scheduleReconnect = (): void => {
    if (reconnectTimer !== null || reconnectRunning || isServerBackend()) return;
    if (serverProfiles().offlineOnly === true && !hasInjectedHostConfig()) return;
    const delay = reconnectDelayMs(reconnectAttempt);
    if (delay === null) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void attemptReconnect();
    }, delay);
  };

  /** 执行一次自动重连；失败就按退避表安排下一次，达到上限后停止并提示手动重试。 */
  const attemptReconnect = async (): Promise<void> => {
    if (reconnectRunning || isServerBackend()) return;
    if (serverProfiles().offlineOnly === true && !hasInjectedHostConfig()) return;
    reconnectRunning = true;
    let connected = false;
    try {
      connected = await connectWithCurrentHost({ retries: 1, isSwitch: false });
    } catch (error) {
      console.warn(`自动重连异常：${String(error)}`);
      connected = false;
    } finally {
      reconnectRunning = false;
    }
    if (connected) {
      reconnectAttempt = 0;
      showToast("已重新连接服务器并完成同步", "success");
      return;
    }
    reconnectAttempt += 1;
    if (reconnectDelayMs(reconnectAttempt) === null) {
      showToast("自动重连未成功，已保持本机模式；可在「设置 → 服务器连接」手动重试", "warning");
      return;
    }
    scheduleReconnect();
  };

  /** 用户主动选择「断开服务器并仅本机使用」：持久化偏好，启动不再自动探测服务器。 */
  const disconnectToLocal = async (): Promise<void> => {
    clearReconnectTimer();
    reconnectAttempt = 0;
    const current = serverProfiles();
    persistServerProfiles({ ...current, offlineOnly: true });
    aiConversation = null;
    await fallBackToLocal();
    void refreshSettings();
    serverNotice.set({
      ok: true,
      text: "已切换到「仅本机使用」模式：全部功能可离线完整使用，随时可点击「连接」恢复同步",
    });
  };

  /** 手动立即同步：已连接时执行双向同步，离线时自动连接服务器并同步。 */
  const syncNow = async (): Promise<void> => {
    const current = serverProfiles();
    if (current.offlineOnly === true) {
      persistServerProfiles({ ...current, offlineOnly: false });
    }
    if (!isServerBackend()) {
      await connectWithCurrentHost({ retries: 1, isSwitch: true });
      return;
    }
    const rawHttp = buildHttpHostApi(resolveHostConfig());
    if (!rawHttp) {
      serverNotice.set({ ok: false, text: "服务器配置无效，无法同步" });
      return;
    }
    serverSwitching.set(true);
    serverNotice.set(null);
    try {
      const report = await syncWithServer({
        store: localStoreInstance(),
        server: rawHttp,
        serverKey: rawHttp.baseUrlValue,
        accountId: rawHttp.boundAccountId,
        now: () => Date.now(),
      });
      await refreshLocalPending();
      await refreshFromBackend(createHostApi(), { replaceEmpty: true });
      void refreshSettings();
      serverNotice.set({ ok: report.errors.length === 0, text: formatSyncReport(report) });
    } catch (error) {
      await fallBackToLocal();
      serverNotice.set({
        ok: false,
        text: `同步失败，已切回本机模式（数据已保存在本机）：${String(error)}`,
      });
      scheduleReconnect();
    } finally {
      serverSwitching.set(false);
    }
  };

  const selectServerProfile = async (profileId: string) => {
    const current = serverProfiles();
    if (!current.profiles.some((p) => p.id === profileId)) return;
    persistServerProfiles({ ...current, activeId: profileId, offlineOnly: false });
    await connectWithCurrentHost({ retries: 1, isSwitch: true });
  };

  const saveServerProfile = async (draft: ServerProfileDraft): Promise<boolean> => {
    const current = serverProfiles();
    const existing = draft.id ? current.profiles.find((p) => p.id === draft.id) : undefined;
    const checked = validateProfileDraft(draft, existing);
    if (!checked.ok) {
      serverNotice.set({ ok: false, text: checked.error });
      return false;
    }
    const next = upsertServerProfile(current, checked.profile, true);
    persistServerProfiles(next);
    await connectWithCurrentHost({ retries: 1, isSwitch: true });
    return true;
  };

  const deleteServerProfile = (profileId: string) => {
    const current = serverProfiles();
    const wasActive = current.activeId === profileId;
    const next = removeServerProfile(current, profileId);
    persistServerProfiles(next);
    serverNotice.set({ ok: true, text: "已删除该服务器配置" });
    if (wasActive && next.offlineOnly !== true) {
      void connectWithCurrentHost({ retries: 1, isSwitch: true });
    }
  };

  const connectHost = () => {
    if (hostBootstrapped) {
      return;
    }
    hostBootstrapped = true;
    // 不在渲染过程 / 同一帧里开始读数据。
    //
    // `connectHost()` 是在**渲染过程中**被调用的：此时本组件里稍后初始化的 `const`
    // 还没赋值，直接调用会撞上 TDZ（实测：`fetchAllAgendaRows is not initialized`）。
    // 原来只等一个微任务（`Promise.resolve()`）——微任务仍属于同一帧，数据读取与一
    // 大串 signal 写入会全部挤在首帧之前，用户看到的是「空白 → 卡住」。这里改成宏任务：
    // 先让运行时把首帧（启动占位）真正画出来，用户马上看到「正在读取本机数据…」，
    // 随后本机主数据就绪，壳一次性带数据渲染，再在后台连接服务器。
    deferTask(() => {
      void (async () => {
        try {
          bootPerf.mark("boot:start");
          bootError.set(null);
          // 0) 先把画面档位读出来。它只影响本机怎么画，但晚一步就会先用默认材质闪一帧；
          //    读失败保持平台默认（`loadGlassPreferences` 内部已经处理）。
          void loadGlassPreferences()
            .then(() => {
              state.update((current) => ({
                ...current,
                glassQuality: glassQuality(),
                glassDivisor: glassDivisor(),
              }));
            })
            .catch((error: unknown) => {
              console.warn(`读取画面档位失败（保持默认）：${String(error)}`);
            });
          // 1) 先读本机主数据（日程 + 计时 + 今日专注 + 计划预览）。
          //    无论有没有服务器，首屏即可用；非首屏的本机数据（AI 历史/服务商/待同步摘要）
          //    移到壳渲染之后再读，不挡首屏。
          const localApi = localHostApi();
          await refreshFromBackend(localApi, { replaceEmpty: true });
          bootPerf.mark("local-ready");
          bootSplashLabel.set("正在准备界面…");
          // 首屏主数据就绪 → 收起启动占位：这一次渲染直接带真实数据，而不是先画一遍空壳。
          bootSplash.set(false);
          bootPerf.mark("shell-visible");
          // `shell-visible` 只是把信号翻过去；`shell-painted` 放在下一个宏任务里，
          // 表示运行时已经把带数据的壳渲染/布局完、让出了主线程——两者之差就是首屏建壳成本。
          deferTask(() => bootPerf.mark("shell-painted"));
          deferTask(() => refreshAiState(localApi));
          deferTask(() => refreshLocalPending(true));
          // 2) 读服务器配置；如果用户主动选了「仅本机使用」，不再自动探测服务器。
          let offlineOnly = false;
          try {
            const raw = await Storage.getItem(SERVER_PROFILES_STORAGE_KEY);
            const restored = parseServerProfiles(raw);
            serverProfiles.set(restored);
            offlineOnly = restored.offlineOnly === true && !hasInjectedHostConfig();
            setActiveHostConfig(profileToHostConfig(activeServerProfile(restored)));
          } catch {
            // Storage 不可用时沿用默认本机配置
          }
          if (offlineOnly) {
            bootPerf.mark("boot:done", "offline");
            console.log(bootPerf.summary());
            return;
          }
          // 3) 若配置了服务器且未启用仅本机模式，则在后台尝试连接并同步（失败自动保持本机模式）。
          deferTask(() => connectWithCurrentHost({ retries: 2, isSwitch: false }));
        } catch (error) {
          // 任何一步意外抛错都不能让启动链静默中断（界面会停在空数据上且没有解释）。
          bootError.set(shortError(error));
          console.error("启动初始化失败：", error);
          // 启动占位不能永远挂着：出错也要让壳出来，用户才能看到错误横幅。
          bootSplash.set(false);
        }
      })();
    });
  };

  // 直接在函数体调用，靠模块级 `hostBootstrapped` 保证只发一次。
  //
  // 不用 `effect(() => connectHost())`：`effect` 的依赖是它内部读取的 signal，
  // 而 `connectHost` 不读任何 signal，依赖为空时这个 effect 不会运行（实测：一次
  // 请求都没发出去）。结果保存到 `agendaItems` 这个 signal 里，它在渲染时被读取，
  // 更新它就会触发重绘——这比改 `DemoState` 可靠，后者在异步回调里不触发重绘。
  connectHost();

  // 版本更新监听：启动检查 + 每 30 分钟后台轮询 + 窗口回到前台按冷却检查；
  // 同一新版本最多允许忽略 1 次，忽略记录持久化在 `rein.update.state.v1`。
  const updateActionNotice = signal<string | null>(null);
  const updateWatcher = createUpdateWatcher({
    storage: Storage,
    onChange: (snap) => {
      updateState.set(snap);
      if (!snap.dialogOpen) {
        updateActionNotice.set(null);
      }
    },
  });
  const updateState = signal<UpdateWatcherSnapshot>(updateWatcher.snapshot());
  if (!updateWatcherBootstrapped) {
    updateWatcherBootstrapped = true;
    // 版本检查要发外网请求，且结果不在首屏：等启动稳定后再开始，别和本机读取抢资源。
    deferTask(() => updateWatcher.start(), 1500);
  }

  const openUpdateUrl = (url: string, label: string) => {
    updateActionNotice.set(`正在打开${label}…`);
    void openUrl(url)
      .then((result) => {
        if (result.opened) {
          updateActionNotice.set(`已打开${label}，安装完成后请重启 Rein。`);
        } else {
          updateActionNotice.set(`系统未能直接打开链接，请手动访问：${url}`);
        }
      })
      .catch(() => {
        updateActionNotice.set(`无法自动打开链接，请手动访问：${url}`);
      });
  };

  const applyRoute = (location: ShellRouteLocation) => {
    update((s) => {
      const page = pageForRoute(location);
      const next: DemoState = {
        ...s,
        page,
        // 手机上「健身/营养」直接落到内容页（概览 + 最近训练 + 播放键），
        // 而不是先给一屏 41 条记录——那正是用户说过不想要的样子。
        // 窄屏想翻全部记录仍可从顶部入口进列表。
        // 落哪一屏由页面壳注册表决定（`chrome.pane`）：没有清单投影的整页、深链进详情、
        // 以及「窄屏必须直出内容页」的页面（日程视角 / 运动概览 / 番茄钟计时 / 课表 / 插件明细）。
        // 以前这里是七页枚举，新增页面忘了加进去，手机上点进去就得到一张空白清单屏。
        pane: initialPaneFor(page, {
          narrow: narrow(),
          hasList: hasListPane(page),
          hasDetail: routeHasDetail(location),
        }),
        query: "",
        moreOpen: false,
        mobileSearchOpen: false,
        aiHistOpen: false,
        aiHistQuery: "",
        aiSettingsOpen: false,
        selAgenda: null,
        selAgendaDate: null,
        highlightId: null,
      };
      if (location.name === "agenda-item") {
        const itemId = location.params.itemId;
        const rows = agendaItems();
        // 深链只在**真实数据**里找。以前查的是 `s.items`（演示条目），
        // 于是本机/服务器上真实存在的条目深链打开永远 404，而演示条目却能打开。
        if (rows.length === 0) {
          // 还没读到（首帧）：先按能打开处理，等 `openAgendaItem` 自己决定。
          return { ...next, selAgenda: itemId };
        }
        return rows.some((item) => item.id === itemId)
          ? { ...next, selAgenda: itemId }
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
      if (location.name === "ai-provider") {
        // 三级页的入参：详情页一挂载就展开这个服务商（页面组件据此落在「详情」子视图）。
        return { ...next, selAiProvider: location.params.providerId };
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
    // 换页就收起详情面板：面板是模态的，留在别的页面上只会挡住内容。
    if (location.name !== "agenda-item") {
      agendaSheet.set(null);
      agendaSheetError.set(null);
    }
    applyRoute(location);
    // 层级栈跟着路由走：目标是栈顶（换形态）→ 只同步 URL；目标在栈里更靠下 → 截断；
    // 目标是二级页 → 压栈；一级页签 → 重置成新的根。
    pageStack.update((stack) => syncPageStack(stack, { page: state().page, path: location.path }));
    // 深链 `/agenda/items/:itemId` 直接把详情面板打开。
    if (location.name === "agenda-item") {
      openAgendaItem(location.params.itemId, demo.dateKeyForOffset(state().dayOffset));
    }
    // 深链 `/timetable/exams`、`/timetable/courses`、`/timetable/course/:courseId`
    if (location.name === "timetable") {
      if (location.params.tab === "exams") {
        timetableTab.set("exams");
      } else if (location.params.tab === "courses") {
        timetableTab.set("courses");
      } else if (location.params.courseId) {
        const key = location.params.courseId;
        const hit = timetableDoc().courses.find(
          (item) => item.id === key || item.courseCode === key || item.id.endsWith(`:${key}`),
        );
        timetableTab.set("week");
        if (hit) {
          timetableSelectedCourseId.set(hit.id);
          timetableSelectedExamId.set(null);
          if (hit.weeks.length > 0 && !hit.weeks.includes(timetableSelectedWeek())) {
            timetableSelectedWeek.set(hit.weeks[0]);
          }
        }
      }
    }
    // 设置页每次打开都重读一次设备与游标：这些值只在设置页被看见，没必要轮询；
    // 但复用上一次的数字会让用户以为设备/游标没变过。
    if (location.name === "settings") {
      void refreshSettings();
    }
  });

  /**
   * 一段跑满之后自动收尾：记一段完整历史、进下一个阶段，并通知用户。
   *
   * v3 的服务端**不会自己推进**（`ends_at` 过了之后文档仍是 `running`），壳若不接手，
   * 用户就会对着一个停在 `00:00` 的计时器发呆。旧版与离线演示态都是自动接着走的，
   * 这里把线上这条路径补齐，语义与按「结束这一段」完全一致（历史由服务端按实际 elapsed
   * 记账，所以跑满的段是完整段）。
   */
  const completePhase = async () => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    const before = timerSnapshot() ?? state().timer;
    try {
      await api.sendTimerCommand("skip");
      const snapshot = await api.getTimer();
      timerSnapshot.set(toDemoTimer(snapshot));
      const minutes =
        snapshot.mode === "short_break"
          ? Math.round(snapshot.config.short_break_ms / 60_000)
          : snapshot.mode === "long_break"
            ? Math.round(snapshot.config.long_break_ms / 60_000)
            : Math.round(snapshot.config.focus_ms / 60_000);
      // 计划跑完 = 回 idle 且文档里已经没有计划（下一颗去哪由计划决定）。
      const planDone = snapshot.plan === null && snapshot.status === "idle";
      if (planDone) {
        const totals = plannedTotalsOf(before);
        const skips = timerRunSkips();
        setPlanCompletion(totals.rounds, totals.focusMin, skips.rounds, skips.focusMin);
        timerRunSkips.set({ rounds: 0, focusMin: 0 });
        timerDialog.set(null);
        immersiveLevel.set(0);
      }
      const notice = phaseNotice(snapshot.mode, minutes, planDone);
      if (timerSoundOn()) {
        void playRunSound(planDone ? "finish" : "accent");
      }
      const delivered = await notifyPhaseDone(notice);
      if (!delivered) {
        // 通知是尽力而为的：发不出去就把结果留在界面上（旧版 FocusNotice.delivered 同义）。
        focusNotice.set(`${notice.title} · ${notice.body}`);
      }
      try {
        focusRecords.set(await loadFocusRecords(api));
      } catch (error) {
        console.log(`阶段收尾后读记录失败：${String(error)}`);
      }
      try {
        focusPlan.set(await loadFocusPlan(api));
      } catch (error) {
        console.log(`阶段收尾后重排计划失败：${String(error)}`);
      }
    } catch (error) {
      console.log(`阶段收尾失败：${String(error)}`);
    }
  };

  /**
   * 本次暂停已经过去的毫秒数（没有暂停时为 `null`）。
   *
   * 读 `clock()` 而不是自己 `Date.now()`：时钟信号每秒变一次，`hint` 因此会跟着刷新；
   * 用 `Date.now()` 的话页面不会重算，用户看到的暂停计时会停在「0:00」。
   */
  const pauseElapsedMs = (): number | null => {
    const started = pauseStartedAt();
    return started === null ? null : Math.max(0, clock().getTime() - started);
  };

  const refreshAiProviders = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .getProviders()
      .then((view) => {
        aiProviders.set(view);
        aiModelError.set(null);
      })
      .catch((error: unknown) => {
        aiModelError.set(String(error).slice(0, 160));
      });
  };

  const refreshAiProcessSettings = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .getProcessSettings()
      .then((view) => {
        aiProcessSettings.set(view);
        aiProcessSettingsError.set(null);
      })
      .catch((error: unknown) => {
        aiProcessSettingsError.set(String(error).slice(0, 160));
      });
  };

  const saveAiProcessSettings = async (
    patch: Partial<ChatProcessSettingsView>,
  ): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiProcessSettingsBusy.set(true);
    try {
      const saved = await api.saveProcessSettings({ ...(aiProcessSettings() ?? {}), ...patch });
      aiProcessSettings.set(saved);
      aiProcessSettingsError.set(null);
      return true;
    } catch (error: unknown) {
      const message = `保存思考摘要配置失败：${String(error)}`;
      aiProcessSettingsError.set(message.slice(0, 180));
      showToast(message, "error");
      return false;
    } finally {
      aiProcessSettingsBusy.set(false);
    }
  };

  const refreshAiStanding = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .listStandingApprovals()
      .then((view) => {
        aiStanding.set(view);
        aiStandingError.set(null);
      })
      .catch((error: unknown) => {
        aiStandingError.set(String(error).slice(0, 160));
      });
  };

  const refreshAiProfile = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .getProfile()
      .then((view) => {
        aiProfile.set(view);
        aiProfileError.set(null);
      })
      .catch((error: unknown) => {
        aiProfileError.set(String(error).slice(0, 160));
      });
  };

  const refreshAiMemoryEmbedding = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .getMemoryEmbeddingStatus()
      .then((view) => {
        aiMemoryEmbedding.set(view);
        aiMemoryEmbeddingError.set(null);
      })
      .catch((error: unknown) => {
        aiMemoryEmbeddingError.set(String(error).slice(0, 160));
      });
  };

  const saveAiMemoryEmbedding = async (input: MemoryEmbeddingConfigInput): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiMemoryEmbeddingBusy.set(true);
    try {
      const status = await api.saveMemoryEmbeddingConfig(input);
      aiMemoryEmbedding.set(status);
      aiMemoryEmbeddingError.set(null);
      aiMemoryEmbeddingNotice.set({
        ok: true,
        text: input.source === "remote" ? `已切换为远程词嵌入：${input.model ?? ""}` : "已切回本地内置记忆模型",
      });
      return true;
    } catch (error) {
      aiMemoryEmbeddingNotice.set({ ok: false, text: `保存失败：${String(error)}` });
      return false;
    } finally {
      aiMemoryEmbeddingBusy.set(false);
    }
  };

  const loadLocalAiMemoryEmbedding = async (): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiMemoryEmbeddingBusy.set(true);
    aiMemoryEmbeddingError.set(null);
    try {
      const status = await api.loadLocalMemoryEmbedding();
      aiMemoryEmbedding.set(status);
      aiMemoryEmbeddingNotice.set({ ok: true, text: `本地向量模型 ${status.local_model} 已加载就绪` });
      return true;
    } catch (error) {
      aiMemoryEmbeddingNotice.set({ ok: false, text: String(error) });
      refreshAiMemoryEmbedding();
      return false;
    } finally {
      aiMemoryEmbeddingBusy.set(false);
    }
  };

  const importLocalAiMemoryEmbedding = async (path: string): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiMemoryEmbeddingBusy.set(true);
    try {
      const res = await api.importLocalMemoryEmbedding(path);
      aiMemoryEmbedding.set(res.status);
      aiMemoryEmbeddingError.set(null);
      aiMemoryEmbeddingNotice.set({ ok: true, text: `已导入 ${res.files.length} 个模型文件` });
      return true;
    } catch (error) {
      aiMemoryEmbeddingNotice.set({ ok: false, text: `导入失败：${String(error)}` });
      return false;
    } finally {
      aiMemoryEmbeddingBusy.set(false);
    }
  };

  const testAiMemoryEmbedding = async (
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingTestResult | null> => {
    const api = createHostApi();
    if (!api) return null;
    aiMemoryEmbeddingBusy.set(true);
    try {
      const res = await api.testMemoryEmbedding(input);
      refreshAiMemoryEmbedding();
      return res;
    } catch (error) {
      return { ok: false, message: String(error), latency_ms: 0, dim: null };
    } finally {
      aiMemoryEmbeddingBusy.set(false);
    }
  };

  const rebuildAiMemoryEmbeddings = async (): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiMemoryEmbeddingBusy.set(true);
    try {
      const res = await api.rebuildMemoryEmbeddings();
      aiMemoryEmbedding.set(res.status);
      aiMemoryEmbeddingError.set(null);
      aiMemoryEmbeddingNotice.set({ ok: true, text: `已重建 ${res.rebuilt} 条记忆的向量缓存` });
      return true;
    } catch (error) {
      aiMemoryEmbeddingNotice.set({ ok: false, text: `重建失败：${String(error)}` });
      return false;
    } finally {
      aiMemoryEmbeddingBusy.set(false);
    }
  };

  const refreshAiConnectors = () => {
    const api = createHostApi();
    if (!api) return;
    void api
      .listConnectors()
      .then((view) => {
        aiConnectors.set(view);
        aiConnectorsError.set(null);
      })
      .catch((error: unknown) => {
        aiConnectorsError.set(String(error).slice(0, 160));
      });
  };

  const saveAiProfile = async (text: string): Promise<boolean> => {
    const api = createHostApi();
    if (!api) {
      aiProfileNotice.set({ ok: false, text: "未连接宿主，无法保存画像" });
      return false;
    }
    aiProfileBusy.set(true);
    try {
      const view = await api.saveProfile(text);
      aiProfile.set(view);
      aiProfileError.set(null);
      aiProfileNotice.set({ ok: true, text: "画像已保存，下次聊天会完整注入" });
      return true;
    } catch (error) {
      aiProfileNotice.set({ ok: false, text: `保存失败：${String(error)}` });
      return false;
    } finally {
      aiProfileBusy.set(false);
    }
  };

  const patchAiConnector = async (
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<boolean> => {
    const api = createHostApi();
    if (!api) {
      aiConnectorsNotice.set({ ok: false, text: "未连接宿主，无法修改连接器" });
      return false;
    }
    aiConnectorsBusy.set(true);
    try {
      const connector = await api.patchConnector(connectorId, patch);
      aiConnectors.set({
        connectors: (aiConnectors()?.connectors ?? []).map((item) =>
          item.id === connector.id ? connector : item,
        ),
        config_path: aiConnectors()?.config_path ?? "",
      });
      aiConnectorsError.set(null);
      const verb = patch.installed === true ? "已从连接器库导入" : patch.installed === false ? "已从连接器移除" : connector.enabled ? "已启用" : "已关闭";
      aiConnectorsNotice.set({ ok: true, text: `${verb}「${connector.name}」` });
      return true;
    } catch (error) {
      aiConnectorsNotice.set({ ok: false, text: `修改失败：${String(error)}` });
      return false;
    } finally {
      aiConnectorsBusy.set(false);
    }
  };

  /* 读回界面偏好：空档缓冲是「记住了就用」的（旧版同样记在本地）。 */
  /* 记忆：进 AI 页、AI 控制中心或展开面板时读一次；写入/删除后就地刷新 */
  effect(() => {
    const open = aiMemoryOpen();
    const page = state().page;
    const onAiSurface = page === "ai" || page === "ai-settings";
    if (!open && !onAiSurface) return;
    const api = createHostApi();
    if (!api) return;
    void api
      .listMemories()
      .then((view) => {
        aiMemories.set(view);
        aiMemoriesError.set(null);
      })
      .catch((error: unknown) => {
        // 读不到就保留上一次的视图，并记录原因供控制中心展示。
        aiMemoriesError.set(String(error).slice(0, 160));
      });
  });

  /* 自动放行规则与工具清单：进 AI 控制中心时拉取 */
  effect(() => {
    if (state().page !== "ai-settings") return;
    refreshAiStanding();
  });

  /* 画像与连接器：进 AI 控制中心时读一次；保存/开关后就地更新 */
  effect(() => {
    if (state().page !== "ai-settings") return;
    refreshAiProfile();
    refreshAiMemoryEmbedding();
    refreshAiConnectors();
  });

  /* 审批轮询：有活跃 Run 时每秒问一次"有没有步骤等我点头" */
  //
  // 为什么是轮询而不是事件：审批要的是一次可靠问答，而壳还没有消费事件流的通道。
  // 服务端提供了 GET /v1/runs/{id}/approvals，这是唯一不要求客户端先实现事件消费的方式。
  effect(() => {
    const runId = aiActiveRunId();
    if (!runId) {
      aiApproval.set(null);
      return;
    }
    const api = createHostApi();
    if (!api) return;
    const poll = () => {
      void api
        .listApprovals(runId)
        .then((list) => {
          // 一次只处理一条：同时弹两张卡会让用户不知道自己在同意什么。
          aiApproval.set(list.length > 0 ? list[0] : null);
        })
        .catch(() => {
          // 轮询失败不打断对话：下一轮还会再问。
        });
    };
    poll();
    const timer = setInterval(poll, isServerBackend() ? 1000 : 200);
    return () => clearInterval(timer);
  });

  /* 模型服务商：进 AI 页、AI 控制中心或打开模型选择时重新读一次（服务端每次请求都会重读环境） */
  effect(() => {
    const open = aiModelPickerOpen();
    const page = state().page;
    const onAiSurface = page === "ai" || page === "ai-settings";
    if (!open && !onAiSurface) return;
    refreshAiProviders();
  });

  /* 历史搜索：输入变化后防抖 250ms 再请求，并用序号丢弃过期响应 */
  effect(() => {
    const query = state().aiHistQuery.trim();
    const open = state().aiHistOpen;
    if (!open || query.length === 0) {
      histQuerySeq += 1;
      aiHistHits.set([]);
      return;
    }
    histQuerySeq += 1;
    const seq = histQuerySeq;
    const timer = setTimeout(() => {
      const api = createHostApi();
      if (!api) return;
      void api
        .searchMessages(query, { limit: 30 })
        .then((result) => {
          // 后发先至：只有最新一次查询的结果才允许写入，否则用户会看到
          // "上一个关键词的结果"排在当前关键词下面。
          if (seq !== histQuerySeq) return;
          aiHistHits.set(
            result.hits.map((hit) => ({
              id: hit.message_id,
              role: hit.role === "user" || hit.role === "system" ? hit.role : "assistant",
              roleLabel: hit.role === "user" ? "我" : hit.role === "system" ? "系统" : "AI",
              whenLabel: "",
              // 服务端已经用 `[]` 标出命中词；去掉括号后交给面板自己按关键词高亮，
              // 两套高亮叠在一起会出现 [[爬山]] 这种重复标记。
              text: hit.snippet.replace(/[\[\]]/g, ""),
              highlight: query,
            })),
          );
        })
        .catch(() => {
          if (seq !== histQuerySeq) return;
          aiHistHits.set([]);
        });
    }, 250);
    return () => clearTimeout(timer);
  });

  effect(() => {
    void loadRememberedBuffer();
  });

  /* 番茄钟走时 + 状态栏时钟 */
  effect(() => {
    const id = setInterval(() => {
      clock.set(new Date());
      // 读数自己走：连上宿主时按锚点推进，离线演示时才在本地状态上走。
      // 不这么做的话，快照里的 `remaining_ms` 会一直停在取到它的那一刻。
      const ticking = timerSnapshot();
      if (ticking !== null) {
        timerSnapshot.set(demo.liveTimerTick(ticking, Date.now()));
      } else if (state().timer.status === "running") {
        update(demo.demoTimerTick);
      }

      // 跑满即收尾（见 completePhase 的文档）。正计时没有终点，永远不走这条。
      const current = timerSnapshot();
      if (
        current !== null &&
        current.status === "running" &&
        current.mode !== "count_up" &&
        current.remainingMs === 0 &&
        current.endsAt !== null &&
        autoAdvancedFor() !== current.endsAt
      ) {
        autoAdvancedFor.set(current.endsAt);
        void completePhase();
      }
      // 暂停看门狗：暂停会自己结束（累计 9 分钟），否则一段专注可以停一整天。
      // 判据用**服务端快照**的状态，不用本地 demo 状态——后者可能是上一次的残留。
      const live = timerSnapshot();
      if (live === null || live.status !== "paused") {
        if (pauseStartedAt() !== null) {
          pauseStartedAt.set(null);
          pauseAutoEnded.set(false);
        }
      } else {
        const started = pauseStartedAt();
        if (started === null) {
          pauseStartedAt.set(Date.now());
        } else if (Date.now() - started >= demo.MAX_PAUSE_MS && !pauseAutoEnded()) {
          pauseAutoEnded.set(true);
          console.log("暂停已累计超过 9 分钟，自动结束本段");
          void autoEndPausedSegment();
        }
      }
      // 收起时计时照走：浮层藏起来了，训练并没有停。
      if (sessionMachine() !== null) dispatchSession({ type: "tick", seconds: 1 });
      // 心率与训练同频：每秒拉一次桥接层缓冲，样本落盘由记录器自己控频。
      if (heartRecorder.recording) void pollHeartRate();
    }, 1000);
    return () => clearInterval(id);
  });

  effect(() => {
    setColorScheme(state().theme);
  });

  const navigate = (id: string) => {
    aiBranchDialogOpen.set(false);
    if (state().page === id) {
      if (!hasListPane(id)) {
        // 整页无列表投影（AI / AI 控制中心 / 主页 / 课表设置）：重复导航保持内容页，绝不切到列表屏。
        update((s) => ({ ...s, pane: "content", moreOpen: false }));
      } else if (narrow() && (id === "agenda" || id === "timetable")) {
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
    const target = rootPath(id);
    // 若 router.current 已指向目标路径（例如页面状态曾被局部更新），replace 强制触发订阅对齐状态。
    if (router.current.path === target) router.replace(target);
    else router.push(target);
  };

  /* ───────────── 托举容器 / 容器遮罩过渡（共享组件动画，motion.md §10） ───────────── */

  /** 壳级托举容器：运动主页卡片 / 快捷格 → 二级页与全屏浮层、历史统计记录 → 跑步详情。 */
  const containerMorph = createContainerTransition();
  /** 本轮过渡是否为全屏浮层（true：旧页保持淡出，浮层自己用 inOpacity 淡入）。 */
  const morphOverlay = signal(false);
  /** 过渡代次：换轮次时旧 Promise 回调不再清状态。 */
  let morphSeq = 0;
  /** 壳主内容区（AppShell 的 children 容器）：量得的目标矩形与透明度载体。 */
  let contentAreaRef: ViewRef | undefined;
  /** 当前路由页内容盒子的实测矩形（用于把新页内容裁到托举容器当前形状内）。 */
  const contentBox = signal<MotionRect | null>(null);

  /**
   * 全屏浮层根节点的入场不透明度：常规过渡下新内容保持不透明（由容器圆角裁切 + 壳底色溶解负责
   * 露出，不再整屏淡入）；只有减弱动态效果（不渲染托举壳）才退回原地透明度渐变。
   */
  const overlayMorphOpacity = (): number => {
    if (!containerMorph.active() || !morphOverlay()) return 1;
    if (containerMorph.frame().containerOpacity <= 0) return containerMorph.inOpacity();
    return 1;
  };

  /**
   * 壳页面内容的透明度：
   * - 去程旧页按 `outOpacity` 淡出；
   * - 常规过渡 commit 后新页保持不透明（内容被裁进托举容器形状内露出，避免整屏透明闪烁）；
   * - 减弱动态效果退回 `inOpacity` 原地淡入；浮层过渡时旧页在下面保持淡出。
   */
  const pageContentOpacity = (): number => {
    if (!containerMorph.active()) return 1;
    if (morphOverlay()) return containerMorph.outOpacity();
    if (containerMorph.frame().containerOpacity <= 0) {
      return containerMorph.committed() ? containerMorph.inOpacity() : containerMorph.outOpacity();
    }
    return containerMorph.committed() ? 1 : containerMorph.outOpacity();
  };

  /** 新页内容裁进托举容器当前圆角矩形（原生 inset clip-path，不参与布局、不重排整页）。 */
  const pageContentClip = (): string | undefined => {
    if (!containerMorph.active() || morphOverlay() || !containerMorph.committed()) return undefined;
    const f = containerMorph.frame();
    if (f.containerOpacity <= 0) return undefined;
    const box = contentBox();
    if (box === null) return undefined;
    return containerClipPath(f.rect, box, f.radius);
  };

  /** 全屏浮层（根节点铺满窗口）裁进托举容器当前圆角矩形。 */
  const overlayMorphClip = (): string | undefined => {
    if (!containerMorph.active() || !morphOverlay()) return undefined;
    const f = containerMorph.frame();
    if (f.containerOpacity <= 0) return undefined;
    const size = windowSize();
    return containerClipPath(
      f.rect,
      { x: 0, y: 0, width: size.width, height: size.height },
      f.radius,
    );
  };

  /**
   * 全屏浮层 / 页面级托举过渡：从被点元素矩形起跳，托举壳铺到全屏，在 commit 点再挂载目标。
   * 没量到起点矩形（深链 / 无 ref 的调用方）时直接执行 commit，不假装做过过渡。
   */
  const morphOpenOverlay = (
    origin: MotionRect | null | undefined,
    commit: () => void,
    options: {
      readonly preset?: ContainerPresetName;
      readonly sourceRadius?: number;
    } = {},
  ): void => {
    if (origin === null || origin === undefined) {
      commit();
      return;
    }
    const size = windowSize();
    morphSeq += 1;
    const mine = morphSeq;
    morphOverlay.set(true);
    void containerMorph
      .run({
        sourceRect: origin,
        targetRect: { x: 0, y: 0, width: size.width, height: size.height },
        preset: options.preset ?? "page",
        kind: "crossfade",
        sourceRadius: options.sourceRadius ?? 16,
        targetRadius: 0,
        surfaceFrom: palette().panelBg,
        surfaceTo: palette().winBg,
        onCommit: commit,
      })
      .then(() => {
        if (mine === morphSeq) morphOverlay.set(false);
      });
  };

  /** 路由页级托举过渡（运动主页 → 历史统计 / 全部记录）：commit 时再切路由。 */
  const morphOpenPage = (
    page: string,
    origin: MotionRect | null | undefined,
    options: {
      readonly preset?: ContainerPresetName;
      readonly sourceRadius?: number;
    } = {},
  ): void => {
    if (origin === null || origin === undefined) {
      navigate(page);
      return;
    }
    morphSeq += 1;
    const mine = morphSeq;
    morphOverlay.set(false);
    contentBox.set(null);
    void (async () => {
      const size = windowSize();
      const measured = await measureMotionRect(contentAreaRef).catch(() => null);
      const target =
        measured === null
          ? null
          : {
              x: measured.x,
              y: measured.y,
              width: measured.width,
              // 内容列可能比视口高（可滚动）：托举壳只铺到当前可见内容区底部。
              height: Math.max(1, Math.min(measured.height, size.height - Math.max(0, measured.y))),
            };
      if (target === null) {
        if (mine === morphSeq) morphOverlay.set(false);
        navigate(page);
        return;
      }
      if (mine !== morphSeq) return;
      void containerMorph.run({
        sourceRect: origin,
        targetRect: target,
        preset: options.preset ?? "component",
        kind: "crossfade",
        sourceRadius: options.sourceRadius ?? 16,
        targetRadius: 0,
        surfaceFrom: palette().panelBg,
        surfaceTo: palette().panelBg,
        onCommit: () => {
          navigate(page);
          // 新页挂载后量它自己的内容盒子：既用于把新页裁进托举容器形状，也让壳改道落到
          // 新页真实内容区（不同页壳的大标题/内边距不同，旧页的矩形未必对齐）。
          void measureMotionRect(contentAreaRef).then(
            (box) => {
              if (box === null || mine !== morphSeq || !containerMorph.active()) return;
              const nextSize = windowSize();
              const visible = {
                x: box.x,
                y: box.y,
                width: box.width,
                height: Math.max(
                  1,
                  Math.min(box.height, nextSize.height - Math.max(0, box.y)),
                ),
              };
              contentBox.set(box);
              containerMorph.retarget({ targetRect: visible });
            },
            () => undefined,
          );
        },
      });
    })();
  };

  /** 卡片圆角（窄屏圆角更大）：让托举壳起点贴合卡片外形。 */
  const cardMorphRadius = (): number => (narrow() ? METRICS.cardRadiusNarrow : METRICS.radiusCard);

  /**
   * 返回键的唯一入口：顶栏胶囊、页内返回按钮、工具栏动作 id `backToList` 都走这里。
   *
   * 去哪由 `planShellBack` 按页面壳注册表算（`src/shell/registry.ts`）：
   * - `pane`：回本页清单屏（统计 / 营养：根屏就是内容页）；
   * - `hierarchy`：回父页（AI 控制中心 → AI、课表设置 → 课表、全部记录 → 运动）；
   * - `root`：父页不存在时的兜底，回本页根路由。
   *
   * 以前这里是两条硬编码（`ai-settings` → ai、`timetable-settings` → timetable）加一段
   * 「用浏览历史猜上一页」——新增一个二级页就得回来改一次，还猜不准。
   */
  const backToList = () => {
    const page = state().page;
    const plan = planShellBack(page, pageStack());
    if (plan === null) return;
    if (plan.kind === "pane") {
      update((s) => ({ ...s, pane: "list", moreOpen: false }));
      return;
    }
    if (plan.kind === "root") {
      router.replace(rootPath(page));
      return;
    }
    const target = rootPath(plan.page);
    const previous = router.entries[router.index - 1];
    // 历史里上一条就是父页：按后退处理，让历史与层级保持一致（也不留一条「假前进」）。
    if (previous && previous.path === target) router.back();
    else router.replace(target);
  };

  /**
   * 打开某个服务商的详情页（`/ai/settings/providers/:id`）。
   *
   * 这是「设置 → 模型配置 → 服务商」那类第三层页面的样板：以前详情是 AI 控制中心里
   * 的一个 `subview` 状态，URL 不变、标题栏不变，返回键会从详情一口气跳回 AI。
   * 现在它有独立的页面 id，壳按注册表给它标题栏与返回键，层级栈逐级退回。
   */
  const openAiProviderDetail = (providerId: string) => {
    const path = detailPath("ai-settings", providerId);
    if (router.current.path === path) router.replace(path);
    else router.push(path);
  };

  const openAiSettings = (tab: AiSettingsTab) => {
    aiSettingsTab.set(tab);
    aiModelPickerOpen.set(false);
    aiMemoryOpen.set(false);
    // 从详情页回到控制中心：清掉详情入参，别让它下次挂载时又展开同一个服务商。
    update((s) => (s.selAiProvider ? { ...s, selAiProvider: "" } : s));
    navigate("ai-settings");
    update((s) =>
      s.page === "ai-settings" && s.pane !== "content"
        ? { ...s, pane: "content", moreOpen: false }
        : s,
    );
  };

  const openModelPicker = () => {
    // 打开前重读一次服务商：用户可能刚在另一个页面改完配置。
    refreshAiProviders();
    aiModelPickerOpen.set(true);
  };

  /**
   * 切换当前模型（模型选择 Sheet 与控制中心共用）。
   *
   * 对齐 AI-Bulter：点模型卡不关闭选择抽屉，用户可继续调整思考深度；
   * 失败时把上游原文交给 Toast，抽屉保持打开让用户换一个模型。
   */
  const selectAiModel = (modelId: string, providerId?: string) => {
    const api = createHostApi();
    if (!api) return;
    aiModelBusy.set(true);
    void api
      .setActiveModel(modelId, providerId)
      .then((view) => {
        aiProviders.set(view);
        aiModelError.set(null);
        const name = activeModelPair(view).model?.display_name || modelId;
        aiModelNotice.set({ ok: true, text: `已切换到 ${name}` });
      })
      .catch((error: unknown) => {
        aiModelNotice.set({ ok: false, text: String(error) });
      })
      .finally(() => aiModelBusy.set(false));
  };

  /** 根壳模型选择抽屉里的思考深度分段：写会话偏好并记住档位。 */
  const selectAiReasoningEffort = (
    providerId: string,
    modelId: string,
    level: string | null,
  ) => {
    rememberModelEffort(providerId, modelId, level);
    handleDockSelectionChange({
      config_id: providerId,
      model: modelId,
      reasoning_effort: level,
    });
  };

  /** 连通性测试。`ok=false` 是上游不可用，不是服务端错误，所以照样把原文给用户。 */
  const testAiProvider = async (
    providerId: string,
  ): Promise<{ readonly ok: boolean; readonly message: string } | null> => {
    const api = createHostApi();
    if (!api || providerId.length === 0) return null;
    aiModelBusy.set(true);
    try {
      const outcome = await api.testProvider(providerId);
      aiModelNotice.set({ ok: outcome.ok, text: outcome.message });
      if (outcome.ok) aiModelError.set(null);
      return { ok: outcome.ok, message: outcome.message };
    } catch (error: unknown) {
      aiModelNotice.set({ ok: false, text: String(error) });
      return { ok: false, message: String(error) };
    } finally {
      aiModelBusy.set(false);
    }
  };

  const revealAiProviderKey = async (providerId: string): Promise<string | null> => {
    const api = createHostApi();
    if (!api) return null;
    try {
      return await api.revealProviderKey(providerId);
    } catch (error: unknown) {
      aiModelNotice.set({ ok: false, text: String(error) });
      return null;
    }
  };

  const saveAiProvider = async (draft: ProviderFormDraft): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiModelBusy.set(true);
    try {
      const view = await api.upsertProvider(draft);
      aiProviders.set(view);
      aiModelError.set(null);
      aiModelNotice.set({ ok: true, text: `已保存服务商「${draft.name || draft.id}」` });
      return true;
    } catch (error: unknown) {
      aiModelNotice.set({ ok: false, text: String(error) });
      return false;
    } finally {
      aiModelBusy.set(false);
    }
  };

  const fetchAiProviderModels = async (input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly import("./src/host/http").ProviderCustomHeader[];
  }) => {
    const api = createHostApi();
    if (!api) throw new Error("宿主连接未就绪");
    return await api.fetchProviderModels(input);
  };

  /** 模型选择器长按配置抽屉：把单个模型的新增 / 重命名 / 设置保存回服务商配置。 */
  const saveAiProviderModelSetting = async (
    providerId: string,
    previousId: string,
    nextId: string,
    setting: ModelSetting,
  ): Promise<boolean> => {
    const api = createHostApi();
    const provider = aiProviders()?.providers.find((item) => item.id === providerId);
    if (!api || !provider) return false;
    const currentModels = provider.models.map((model) => model.id);
    const nextModels = previousId.length > 0
      ? currentModels.map((id) => (id === previousId ? nextId : id))
      : currentModels.includes(nextId)
        ? currentModels
        : [...currentModels, nextId];
    const settings = modelSettingsFromProvider(provider);
    if (previousId.length > 0) delete settings[previousId];
    settings[nextId] = normalizeModelSetting(setting);
    const modelList = serializeModelListFromSettings(
      nextModels,
      settings,
      provider.models,
      provider.context_window ?? null,
    );
    aiModelBusy.set(true);
    try {
      const view = await api.upsertProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.base_url,
        apiKey: "",
        modelList,
        enabled: provider.enabled,
        apiFormat: provider.api_format ?? "chat",
        reasoningDialect: provider.reasoning_dialect ?? "none",
        reasoningEffort: provider.reasoning_effort ?? "off",
        customHeaders: provider.custom_headers ?? [],
        presetId: provider.preset_id ?? null,
        contextWindow: provider.context_window ?? 65536,
        maxTokens: provider.max_tokens ?? null,
        temperature: provider.temperature ?? 0.7,
        modelSettings: settings,
      });
      aiProviders.set(view);
      aiModelNotice.set({ ok: true, text: `已保存模型 ${nextId}` });
      return true;
    } catch (error: unknown) {
      aiModelNotice.set({ ok: false, text: String(error) });
      return false;
    } finally {
      aiModelBusy.set(false);
    }
  };

  /** 模型选择器配置抽屉：从服务商配置中移除某个模型。 */
  const removeAiProviderModelSetting = async (
    providerId: string,
    modelId: string,
  ): Promise<boolean> => {
    const api = createHostApi();
    const provider = aiProviders()?.providers.find((item) => item.id === providerId);
    if (!api || !provider) return false;
    const nextModels = provider.models.map((model) => model.id).filter((id) => id !== modelId);
    const settings = modelSettingsFromProvider(provider);
    delete settings[modelId];
    const modelList = serializeModelListFromSettings(
      nextModels,
      settings,
      provider.models,
      provider.context_window ?? null,
    );
    aiModelBusy.set(true);
    try {
      const view = await api.upsertProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.base_url,
        apiKey: "",
        modelList,
        enabled: provider.enabled,
        apiFormat: provider.api_format ?? "chat",
        reasoningDialect: provider.reasoning_dialect ?? "none",
        reasoningEffort: provider.reasoning_effort ?? "off",
        customHeaders: provider.custom_headers ?? [],
        presetId: provider.preset_id ?? null,
        contextWindow: provider.context_window ?? 65536,
        maxTokens: provider.max_tokens ?? null,
        temperature: provider.temperature ?? 0.7,
        modelSettings: settings,
      });
      aiProviders.set(view);
      aiModelNotice.set({ ok: true, text: `已移除模型 ${modelId}` });
      return true;
    } catch (error: unknown) {
      aiModelNotice.set({ ok: false, text: String(error) });
      return false;
    } finally {
      aiModelBusy.set(false);
    }
  };

  const deleteAiProvider = (providerId: string) => {
    const api = createHostApi();
    if (!api) return;
    aiModelBusy.set(true);
    void api
      .deleteProvider(providerId)
      .then((view) => {
        aiProviders.set(view);
        aiModelNotice.set({ ok: true, text: `已删除服务商 ${providerId}` });
      })
      .catch((error: unknown) => {
        aiModelNotice.set({ ok: false, text: String(error) });
      })
      .finally(() => aiModelBusy.set(false));
  };

  const createAiMemory = async (content: string): Promise<boolean> => {
    const api = createHostApi();
    if (!api) return false;
    aiMemoryBusy.set(true);
    try {
      await api.createMemory(content);
      const view = await api.listMemories();
      aiMemories.set(view);
      aiMemoryNotice.set(null);
      aiMemorySettingsNotice.set({ ok: true, text: "已记住这条事实" });
      return true;
    } catch (error: unknown) {
      const msg = `保存失败：${String(error)}`;
      aiMemoryNotice.set(msg);
      aiMemorySettingsNotice.set({ ok: false, text: msg });
      return false;
    } finally {
      aiMemoryBusy.set(false);
    }
  };

  const runAiReflect = (force: boolean) => {
    const api = createHostApi();
    if (!api) return;
    aiReflectBusy.set(true);
    aiReflectError.set(null);
    void api
      .runReflect(force)
      .then(async (result) => {
        aiReflectResult.set(result);
        const summary = result.already_ran_today
          ? `今天已经总结过（写入 ${result.written ?? 0} 条）`
          : result.material_count === 0
            ? "今天暂无可总结的对话素材"
            : `已扫描 ${result.material_count} 条素材，写入 ${result.memory_ids.length} 条记忆`;
        aiMemoryNotice.set(summary);
        try {
          const view = await api.listMemories();
          aiMemories.set(view);
        } catch {
          // 列表刷新失败不覆盖 reflect 成功结果。
        }
      })
      .catch((error: unknown) => {
        const msg = String(error);
        aiReflectError.set(msg);
        aiMemoryNotice.set(`总结失败：${msg}`);
      })
      .finally(() => aiReflectBusy.set(false));
  };

  const revokeAiStanding = (toolName: string) => {
    const api = createHostApi();
    if (!api) return;
    aiStandingBusy.set(true);
    void api
      .revokeStandingApproval(toolName)
      .then(() => api.listStandingApprovals())
      .then((view) => {
        aiStanding.set(view);
        aiStandingNotice.set({ ok: true, text: `已撤销「${toolName}」的自动放行，下次调用将重新询问` });
      })
      .catch((error: unknown) => {
        aiStandingNotice.set({ ok: false, text: `撤销失败：${String(error)}` });
      })
      .finally(() => aiStandingBusy.set(false));
  };

  // AI 回复走服务端 Run。**实时通道是 WebSocket**（`src/host/ws.ts`）。
  //
  // 这里曾经因为一句错误的注释（"NSH 没有 WebSocket"）改成轮询：每轮 300ms、最多 60 轮，
  // 于是回复到 18 秒就被当成结束，还会往正文里追加「（回复尚未结束）」。那是伪造内容。
  // 现在的规则：
  // 1. 有 WS 就用 WS，增量到达即渲染；
  // 2. WS 建不起来才退回轮询，且轮询**不设轮数上限**，只在"连续两分钟没有任何新事件"
  //    时判定连接已死并报错——不截断、不编造；
  // 3. 终态只认服务端的 `run.completed` / `run.interrupted`。
  const runStream = async (
    api: HostApi,
    runId: string,
    onChunk: (chunk: string) => void,
    onReplace: (text: string) => void,
    onStepStarted: (step: { title: string; tool: string }) => void,
    onStepCompleted: (step: { tool: string; ok: boolean; summary: string }) => void,
  ): Promise<{ status: "completed" | "interrupted"; text: string | null; reason: string | null }> => {
    // 本机模式或本机兜底 Run 不走远端 WebSocket，直接本地高频拉取事件。
    if (!isServerBackend() || localHostApi().hasLocalRun(runId)) {
      return pollRun(api, runId, onChunk, onStepStarted, onStepCompleted, 40);
    }
    try {
      return await new Promise((resolve, reject) => {
        let settled = false;
        subscribeRun(resolveHostConfig(), runId, {
          onDelta: onChunk,
          onSnapshot: onReplace,
          onStepStarted,
          onStepCompleted,
          onEnded: (status, text, reason) => {
            settled = true;
            resolve({ status, text, reason });
          },
          onError: (error) => {
            if (settled) return;
            settled = true;
            reject(error);
          },
        });
      });
    } catch {
      // WS 不可用（被能力表拦、握手失败、重连 3 次仍不通）→ 降级轮询。
      // 不再重试 WS：ws.ts 内部已经重连过，再等只会让用户看着转圈。
      return pollRun(api, runId, onChunk, onStepStarted, onStepCompleted);
    }
  };

  // 轮询降级路径：**没有轮数上限**，只有"空闲多久算死"。
  const pollRun = async (
    api: HostApi,
    runId: string,
    onChunk: (chunk: string) => void,
    onStepStarted: (step: { title: string; tool: string }) => void,
    onStepCompleted: (step: { tool: string; ok: boolean; summary: string }) => void,
    intervalMs = 300,
  ): Promise<{ status: "completed" | "interrupted"; text: string | null; reason: string | null }> => {
    const idleLimitMs = 120_000;
    let cursor = 0;
    let text = "";
    let lastReason: string | null = null;
    let lastEventAt = Date.now();
    for (;;) {
      const page = await api.getRun(runId, cursor);
      cursor = page.cursor;
      for (const event of page.events) {
        lastEventAt = Date.now();
        const payload = event.payload as
          | {
              text?: unknown;
              text_append?: unknown;
              reason?: unknown;
              title?: unknown;
              tool?: unknown;
              ok?: unknown;
              summary?: unknown;
            }
          | null;
        if (event.kind === "step.started") {
          const tool = typeof payload?.tool === "string" ? payload.tool : "";
          const title = typeof payload?.title === "string" ? payload.title : tool;
          if (tool.length > 0 || title.length > 0) onStepStarted({ title, tool });
        } else if (event.kind === "step.completed") {
          const tool = typeof payload?.tool === "string" ? payload.tool : "";
          const ok = payload?.ok === true;
          const summary = typeof payload?.summary === "string" ? payload.summary : "";
          if (tool.length > 0) onStepCompleted({ tool, ok, summary });
        } else if (event.kind === "run.delta") {
          const chunk = payload?.text_append ?? payload?.text;
          if (typeof chunk === "string" && chunk.length > 0) {
            text += chunk;
            onChunk(chunk);
          }
        } else if (event.kind === "run.snapshot" || event.kind === "run.completed") {
          const full = payload?.text;
          if (typeof full === "string") text = full;
        } else if (event.kind === "run.interrupted") {
          const full = payload?.text;
          if (typeof full === "string" && full.length > 0) text = full;
          if (typeof payload?.reason === "string") lastReason = payload.reason;
        }
      }
      if (page.status === "completed") return { status: "completed", text, reason: null };
      if (page.status === "interrupted") return { status: "interrupted", text, reason: lastReason };
      if (page.status !== "running") {
        throw new Error(`Run 状态异常：${page.status}`);
      }
      if (Date.now() - lastEventAt > idleLimitMs) {
        throw new Error("Run 长时间没有新事件，已放弃等待（可重试）");
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  // 就地更新一条 AI 消息。用 signal 而不是重设整个数组，是为了让流式增量到达时不闪。
  const patchAiMessage = (id: string, patch: (m: DemoState["messages"][number]) => DemoState["messages"][number]) => {
    const current = aiMessages();
    if (!current) return;
    aiMessages.set(current.map((message) => (message.id === id ? patch(message) : message)));
  };
  const syncTextInParts = (parts: readonly AiPart[] | undefined, nextText: string): readonly AiPart[] | undefined => {
    if (!parts || parts.length === 0) return undefined;
    const last = parts[parts.length - 1];
    if (last.kind === "text") {
      return [...parts.slice(0, -1), { kind: "text", text: nextText }];
    }
    return nextText.length > 0 ? [...parts, { kind: "text", text: nextText }] : parts;
  };
  const appendAiStepStarted = (id: string, step: { title: string; tool: string }) =>
    patchAiMessage(id, (m) => {
      const base: AiPart[] = m.parts ? [...m.parts] : m.text ? [{ kind: "text", text: m.text }] : [];
      base.push({ kind: "step", title: step.title, tool: step.tool, status: "running" });
      return { ...m, parts: base };
    });
  const completeAiStep = (id: string, step: { tool: string; ok: boolean; summary: string }) =>
    patchAiMessage(id, (m) => {
      const base: AiPart[] = m.parts ? [...m.parts] : [];
      // 从后往前找到最近一条同名 running 步骤更新状态。
      for (let i = base.length - 1; i >= 0; i -= 1) {
        const part = base[i];
        if (part.kind === "step" && part.tool === step.tool && part.status === "running") {
          base[i] = { ...part, status: step.ok ? "completed" : "failed" };
          return { ...m, parts: base };
        }
      }
      base.push({
        kind: "step",
        title: step.summary || step.tool,
        tool: step.tool,
        status: step.ok ? "completed" : "failed",
      });
      return { ...m, parts: base };
    });
  const appendAiText = (id: string, chunk: string) =>
    patchAiMessage(id, (m) => {
      const nextText = m.text + chunk;
      return { ...m, text: nextText, parts: syncTextInParts(m.parts, nextText) };
    });
  const replaceAiText = (id: string, text: string) =>
    patchAiMessage(id, (m) => ({ ...m, text, parts: syncTextInParts(m.parts, text) }));
  // 收尾：`stopped` 为真时显示「已停止」，`text` 为 null 表示保留已生成的正文。
  const endAiMessage = (id: string, text: string | null, stopped: boolean) =>
    patchAiMessage(id, (m) => {
      const finalText = text ?? m.text;
      return {
        ...m,
        text: finalText,
        parts: syncTextInParts(m.parts, finalText),
        streaming: false,
        stopped,
        status: stopped ? "stopped" : "final",
        state: stopped ? "stopped" : "final",
      };
    });

  const inferAttachmentKind = (mime: string, name: string): AiComposerAttachmentKind => {
    const lowerMime = mime.toLowerCase();
    if (lowerMime.startsWith("image/")) return "image";
    if (lowerMime.startsWith("video/")) return "video";
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    if (["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "svg"].includes(ext)) return "image";
    if (["mp4", "mov", "webm", "mkv", "avi", "m4v"].includes(ext)) return "video";
    return "file";
  };

  const appendAiAttachments = (
    items: readonly Omit<AiComposerAttachmentView, "id">[],
  ): AiComposerAttachmentView[] => {
    if (items.length === 0) return [];
    const room = Math.max(0, MAX_ATTACHMENT_COUNT - aiAttachments().length);
    if (items.length > room) {
      showToast(`最多同时添加 ${MAX_ATTACHMENT_COUNT} 个附件`, "warning", 2800);
    }
    const accepted = items.slice(0, room);
    if (accepted.length === 0) return [];
    const created: AiComposerAttachmentView[] = accepted.map((item) => {
      aiAttachmentSeq += 1;
      return { ...item, id: `att_${Date.now()}_${aiAttachmentSeq}` };
    });
    aiAttachments.update((current) => [...current, ...created]);
    if (state().page !== "ai" && state().page !== "ai-history") {
      navigate("ai");
    }
    return created;
  };

  const isTextLikeAttachment = (mime: string, name: string): boolean => {
    const lower = mime.toLowerCase();
    if (lower.startsWith("text/") || lower === "application/json" || lower === "application/xml") return true;
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    return [
      "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "ts", "tsx", "js", "jsx",
      "py", "rs", "go", "java", "c", "h", "cpp", "toml", "yaml", "yml", "xml", "html",
      "css", "sql", "sh", "log", "ini",
    ].includes(ext);
  };

  const fileToDataUrl = async (file: File, mime: string): Promise<string> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:${mime || "application/octet-stream"};base64,${btoa(binary)}`;
  };

  const enrichAiAttachmentFile = async (
    id: string,
    file: File | null | undefined,
    kind: AiComposerAttachmentKind,
    mime: string,
    name: string,
  ): Promise<void> => {
    if (!file) {
      aiAttachments.update((cur) => cur.map((it) => (it.id === id ? { ...it, status: "ready" } : it)));
      return;
    }
    try {
      let text: string | undefined;
      let previewUrl: string | null | undefined;
      if (kind === "image") {
        previewUrl = await fileToDataUrl(file, mime || "image/jpeg");
      } else if (kind === "file" && isTextLikeAttachment(mime, name)) {
        text = (await file.text()).slice(0, 120_000);
      }
      aiAttachments.update((cur) =>
        cur.map((it) => (it.id === id ? { ...it, text, previewUrl, status: "ready" } : it)),
      );
    } catch {
      aiAttachments.update((cur) =>
        cur.map((it) => (it.id === id ? { ...it, status: "ready" } : it)),
      );
    }
  };

  const removeAiAttachment = (id: string) => {
    aiAttachments.update((current) => current.filter((item) => item.id !== id));
  };

  const pasteAiFiles = (files: readonly PastedFileLike[], uris?: readonly string[]) => {
    const inputs = files.slice(0, MAX_ATTACHMENT_COUNT).map((file, index) => {
      const name = file.name || `粘贴文件-${index + 1}`;
      const mime = file.type || "application/octet-stream";
      const kind = inferAttachmentKind(mime, name);
      return {
        kind,
        name,
        mime,
        size: file.size ?? 0,
        status: "pending" as const,
        sourcePath: uris?.[index] ?? null,
      };
    });
    const created = appendAiAttachments(inputs);
    created.forEach((item, index) => {
      const src = files[index];
      const fileObj = src.file ?? (src.data ? new File([src.data as BlobPart], item.name, { type: item.mime }) : null);
      void enrichAiAttachmentFile(item.id, fileObj, item.kind, item.mime, item.name);
    });
  };

  const pickAiAttachment = (kind: AiComposerAttachmentKind) => {
    if (aiAttachments().some((it) => it.status === "pending")) {
      showToast("附件仍在解析，请稍候", "info", 2200);
      return;
    }
    const remaining = Math.max(1, MAX_ATTACHMENT_COUNT - aiAttachments().length);
    const run = async () => {
      if (kind === "image") {
        const picked = await Picker.pickImages({ multiple: true, limit: Math.min(9, remaining), maxDimension: 2048 });
        const inputs = picked.map((item) => ({
          kind: "image" as const,
          name: item.file.name || "图片.jpg",
          mime: item.file.type || "image/jpeg",
          size: item.file.size ?? 0,
          status: "pending" as const,
        }));
        const created = appendAiAttachments(inputs);
        created.forEach((entry, i) => {
          void enrichAiAttachmentFile(entry.id, picked[i]?.file, "image", entry.mime, entry.name);
        });
        return;
      }
      const picked = await Picker.pickFiles({
        multiple: true,
        limit: Math.min(kind === "video" ? 4 : 10, remaining),
        filters:
          kind === "video"
            ? [{ name: "视频", extensions: ["mp4", "mov", "webm", "mkv", "avi", "m4v"] }]
            : undefined,
      });
      const accepted: { file: File | null; input: Omit<AiComposerAttachmentView, "id"> }[] = [];
      const oversized: string[] = [];
      for (const item of picked) {
        if (item.status === "tooLarge" || !item.file) {
          oversized.push(item.name);
          continue;
        }
        const resolvedKind = kind === "video" ? "video" : inferAttachmentKind(item.type, item.name);
        accepted.push({
          file: item.file,
          input: {
            kind: resolvedKind,
            name: item.name || "未命名文件",
            mime: item.type || "application/octet-stream",
            size: item.size ?? 0,
            status: "pending",
          },
        });
      }
      const created = appendAiAttachments(accepted.map((entry) => entry.input));
      created.forEach((entry, index) => {
        const src = accepted[index]?.file;
        void enrichAiAttachmentFile(entry.id, src, entry.kind, entry.mime, entry.name);
      });
      if (oversized.length > 0) {
        aiModelNotice.set({ ok: false, text: `以下文件超出大小限制，未添加：${oversized.join("、")}` });
      }
    };
    void run().catch((error: unknown) => {
      aiModelNotice.set({ ok: false, text: `无法打开文件选择器：${String(error)}` });
    });
  };

  const clearAiComposer = () => {
    update((s) => ({ ...s, composer: "" }));
    aiAttachments.set([]);
  };

  /** 生成中提交 = 加入待发送队列（step / 本轮结束后自动转正发送）。 */
  const enqueueAiPending = (text: string, attachments: readonly AiComposerAttachmentView[]) => {
    aiPendingSeq += 1;
    const display = text || attachments.map((item) => item.name).join("、");
    aiPendingQueue.update((queue) => [
      ...queue,
      {
        id: `pq_${Date.now()}_${aiPendingSeq}`,
        text: display,
        promptText: text,
        attachments: [...attachments],
      },
    ]);
    clearAiComposer();
  };

  const cancelPendingAi = (id: string) => {
    aiPendingQueue.update((queue) => queue.filter((item) => item.id !== id));
  };

  const drainAiQueue = () => {
    if (state().aiStreaming) return;
    const queue = aiPendingQueue();
    if (queue.length === 0) return;
    const [next, ...rest] = queue;
    aiPendingQueue.set(rest);
    void dispatchAiMessage(next.promptText, next.attachments);
  };

  /** 真正发起一轮对话：写入用户消息 + 流式助手占位，创建 Run 并消费事件流。 */
  const dispatchAiMessage = async (
    text: string,
    attachments: readonly AiComposerAttachmentView[],
  ) => {
    const token = aiRunToken + 1;
    aiRunToken = token;
    const now = new Date();
    const at = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const base = aiMessages() ?? state().messages;
    const dayLabel = demo.dayLabel(0);
    const stamp = now.getTime();
    const userId = `u${stamp}`;
    const assistantId = `a${stamp}`;
    const userParts: AiPart[] = [
      ...(text ? [{ kind: "text" as const, text }] : []),
      ...attachments.map((item) => ({
        kind: "attachment" as const,
        name: item.name,
        size: item.size,
      })),
    ];
    const userAttachments: AiAttachment[] = attachments.map((item, index) => ({
      id: item.id || `${userId}_att_${index}`,
      name: item.name,
      kind: item.kind,
      mime: item.mime,
      size: item.size,
      previewUrl: item.previewUrl ?? null,
    }));
    const attachmentSummary = attachments
      .map((item) => {
        const sizeLabel =
          item.size >= 1024 * 1024
            ? `${(item.size / (1024 * 1024)).toFixed(1)} MB`
            : item.size >= 1024
              ? `${Math.max(1, Math.round(item.size / 1024))} KB`
              : `${item.size} B`;
        const kindLabel = item.kind === "image" ? "图片" : item.kind === "video" ? "视频" : "文件";
        return `[${kindLabel}附件: ${item.name} (${item.mime}, ${sizeLabel})]`;
      })
      .join("\n");
    const promptText = text
      ? attachmentSummary
        ? `${text}\n\n${attachmentSummary}`
        : text
      : `请查看以下附件：\n${attachmentSummary}`;
    const displayText = text || attachments.map((item) => item.name).join("、");
    // 先把用户消息 + 一条空的 assistant 消息放进去：后者是流式的落点，
    // 增量到达时只改它的 text，不再"等全部生成完再追加一条"。
    aiMessages.set([
      ...base,
      {
        id: userId,
        role: "user",
        text: displayText,
        parts: userParts,
        attachments: userAttachments.length > 0 ? userAttachments : undefined,
        state: "final",
        status: "final",
        timeLabel: at,
        dayLabel,
        createdAt: stamp,
      },
      {
        id: assistantId,
        role: "assistant",
        text: "",
        timeLabel: at,
        dayLabel,
        streaming: true,
        status: "streaming",
        state: "streaming",
        createdAt: stamp,
      },
    ]);
    aiAttachments.set([]);
    if (state().page !== "ai") {
      navigate("ai");
    }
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
      endAiMessage(assistantId, "（未配置宿主地址，无法连接 AI 服务）", true);
      update((s) => ({ ...s, aiStreaming: false }));
      return;
    }
    let mutatedByTool = false;
    try {
      const conversationId = await ensureAiConversation(api);
      const created = await api.createRun(conversationId, promptText);
      if (token !== aiRunToken) {
        // 这次提交在等网络时已经被停止、或被新的提交取代：把刚创建的 Run 也取消掉，
        // 不再让它往界面上写一个字。
        void api.cancelRun(created.run_id).catch(() => undefined);
        return;
      }
      aiRunId = created.run_id;
      aiActiveRunId.set(created.run_id);
      const alive = () => token === aiRunToken;
      const result = await runStream(
        api,
        created.run_id,
        (chunk) => {
          if (alive()) appendAiText(assistantId, chunk);
        },
        (full) => {
          if (alive()) replaceAiText(assistantId, full);
        },
        (step) => {
          if (alive()) appendAiStepStarted(assistantId, step);
        },
        (step) => {
          if (!alive()) return;
          if (step.ok && (step.tool === "agenda.add_item" || step.tool === "focus.save_record")) {
            mutatedByTool = true;
          }
          completeAiStep(assistantId, step);
        },
      );
      if (!alive()) return;
      // 终态：完成时用权威全文覆盖；中断时保留已生成的部分并标「已停止」。
      if (result.status === "completed") {
        endAiMessage(assistantId, result.text, false);
      } else {
        endAiMessage(assistantId, result.text, true);
      }
      // 刷新会话列表（新会话标题立刻出现在历史里）；若工具写了日程/专注则顺手刷新视图。
      void api
        .listConversations(20)
        .then((list) => aiConversations.set(list.conversations))
        .catch(() => undefined);
      if (mutatedByTool) {
        void refreshFromBackend(api, { replaceEmpty: true });
        void refreshLocalPending();
      }
    } catch (error) {
      // 失败要说清楚原因，但同样不伪造正文：这条气泡本身就是"这次没成"。
      if (token === aiRunToken) {
        endAiMessage(assistantId, `没有拿到回复：${String(error)}`, true);
      }
    } finally {
      if (token === aiRunToken) {
        aiRunId = null;
        aiActiveRunId.set(null);
        aiApproval.set(null);
        aiApprovalConfirming.set(false);
        update((s) => ({ ...s, aiStreaming: false }));
        // 历史页数据失效：同步运行时会话列表。
        void chatRuntime.refreshConversations();
        // 本轮结束 → 队列里的下一条自动转正发送。
        void Promise.resolve().then(drainAiQueue);
      }
    }
  };

  /** 常驻输入条提交：单会话 ChatPage 内走 `sendInChatPage`，HOME/历史共用 `submitFromShell`；
   * 失败恢复草稿文档与附件并重新聚焦，入队/正式发送分别触发对应飞行变体。 */
  const send = async () => {
    const attachments = aiAttachments();
    if (attachments.some((item) => item.status === "pending")) {
      showToast("附件仍在解析，请稍候再发送", "info", 2400);
      return;
    }
    const rawText = state().composer;
    if (!rawText.trim() && attachments.length === 0) return;

    // 在清空输入框之前测量飞行起点矩形
    const source = await measureComposerSource();
    const selection = currentDockSelection();
    const convAttachments: ConversationAttachment[] = attachments.map((item) =>
      composerAttachmentToConversation(item),
    );

    const toFlightAttachments = (atts: readonly ConversationAttachment[]) =>
      atts.map((a) => ({
        name: a.name,
        kind: flight_attachment_kind(a),
        image_count: a.images?.length ?? 0,
        preview_url: a.previewUrl ?? null,
      }));

    clearAiComposer();

    const hooks = {
      onStartFlight: (
        convId: string | null,
        content: string,
        atts: readonly ConversationAttachment[],
        baselineIds: ReadonlySet<string>,
      ) => {
        start_message_flight({
          conversation_id: convId,
          content: content.trim(),
          attachments: toFlightAttachments(atts),
          source: { text: source.text, attachments: source.attachments },
          baseline_ids: baselineIds,
          variant: "sent",
        });
      },
      onStartPendingFlight: (
        convId: string,
        pendingId: string,
        content: string,
        atts: readonly ConversationAttachment[],
      ) => {
        start_message_flight({
          conversation_id: convId,
          content: content.trim() || "请阅读以下附件内容。",
          attachments: toFlightAttachments(atts),
          source: { text: source.text, attachments: source.attachments },
          baseline_ids: [],
          variant: "pending",
          target_pending_id: pendingId,
        });
      },
    };

    let ok = false;
    try {
      const chatPageConv = chatRuntime.chatPageConversationId;
      if (chatPageConv !== null) {
        ok = await chatRuntime.sendInChatPage(chatPageConv, rawText, convAttachments, selection, hooks);
      } else {
        const res = await chatRuntime.submitFromShell(rawText, convAttachments, selection, {
          ...hooks,
          onEnterHistory: () => {
            update((s) => ({ ...s, pane: "content", moreOpen: false }));
            navigate("ai-history");
          },
          onCancelFlight: () => cancel_message_flight(),
        });
        ok = res.ok;
      }
    } catch (error) {
      showToast(`发送失败：${String(error)}`, "error", 3200);
      ok = false;
    }

    if (!ok) {
      cancel_message_flight();
      aiAttachments.set(attachments);
      update((s) => ({ ...s, composer: rawText }));
      composerFocusToken.update((token) => token + 1);
    }
  };

  /* 快捷键：Ctrl/⌘+B 折叠侧栏，Ctrl/⌘+1..7 切视图，Esc 依次收起浮层 */
  keymap.bind("mod+b", () => update((s) => ({ ...s, railCollapsed: !s.railCollapsed })));
  keymap.bind("escape", () => {
    if (updateState().dialogOpen) return;
    update((s) =>
      s.moreOpen
        ? { ...s, moreOpen: false }
        : s.aiHistOpen
          ? { ...s, aiHistOpen: false }
          : s.selAgenda !== null || s.aiSettingsOpen
            ? { ...s, aiSettingsOpen: false, selAgenda: null, selAgendaDate: null }
            : s,
    );
  });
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

  /* ───────── 日程：看 / 改 / 删 / 新建 ───────── */
  //
  // 详情面板（`pages/agenda/ItemSheet.tsx`）只负责画草稿；草稿、写入与结果提示都在这里。
  // 草稿放 signal 而不是 `DemoState`：写入是异步的，回调里改 signal 才稳定触发重绘。

  /** 详情面板的草稿；null = 面板关闭。 */
  const agendaSheet = signal<AgendaSheetDraft | null>(null);
  /** 面板里最近一次写入失败的原因；下一次操作开始时清空。 */
  const agendaSheetError = signal<string | null>(null);
  /** 删除 / 忽略日程前的应用内确认弹窗（与记忆、服务商删除同一套 IosAlert）。 */
  const agendaDeleteConfirm = signal<{
    readonly itemId: string;
    readonly title: string;
    readonly proposal: boolean;
  } | null>(null);
  /** 顶部的结果提示（保存 / 删除成功）。 */
  const showAgendaNotice = (text: string) => {
    showToast(text, "info");
  };

  /** 某天的某个分钟 → 本地时刻的毫秒时间戳。按日历推算，跨夏令时的那一天也不会偏一小时。 */
  const minuteAt = (dateKey: string, minute: number): number => {
    const date = parseDateKey(dateKey);
    const days = Math.floor(minute / 1440);
    const rest = minute - days * 1440;
    return new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + days,
      Math.floor(rest / 60),
      rest % 60,
    ).getTime();
  };

  const agendaRows = () => agendaItems() ?? state().items;

  const closeAgendaSheet = () => {
    agendaSheet.set(null);
    agendaSheetError.set(null);
    update((current) => ({ ...current, selAgenda: null, selAgendaDate: null }));
  };

  /** 点开一条：先进「看」的模式，草稿用条目的当前值填好。 */
  /** 打开一条跑步记录的详情；轨迹按需从服务端拉。 */
  const openRunDetail = async (summary: RunSummary) => {
    runDetail.set(summary);
    runDetailPoints.set([]);
    runDetailError.set(null);
    runDetailLoading.set(false);
    if (summary.track.points === 0) return;
    const api = createHostApi();
    if (!api) {
      runDetailError.set("未连接 Service，无法拉取轨迹。");
      return;
    }
    runDetailLoading.set(true);
    try {
      const track = await api.downloadRunTrack(summary.track.id);
      const points: RunPoint[] = [];
      for (const row of track.points) {
        const point = toRunPoint(row);
        if (point !== null) points.push(point);
      }
      runDetailPoints.set(points);
      if (points.length === 0) runDetailError.set("轨迹为空或格式不兼容。");
    } catch (error) {
      runDetailError.set("轨迹未同步；摘要仍可查看。");
      console.warn("拉取轨迹失败：", error);
    } finally {
      runDetailLoading.set(false);
    }
  };

  const openAgendaItem = (itemId: string, dateKey: string) => {
    const row = agendaRows().find((candidate) => candidate.id === itemId);
    if (!row) return;
    if (row.run != null) {
      void openRunDetail(row.run);
      return;
    }
    const allDay = row.allDay === true;
    const mode = effectiveSyncMode(row.syncMode, row.source);
    agendaSheetError.set(null);
    agendaSheet.set({
      mode: "view",
      itemId,
      title: row.title,
      dateKey,
      startMinute: allDay ? 0 : row.start,
      endMinute: allDay ? 1440 : row.end,
      allDay,
      priority: row.priority ?? "normal",
      note: row.note ?? "",
      location: row.location ?? "",
      // 截止日期只在编辑时用它；查看模式的标签由 `toAgendaSheetItem` 翻译。
      recurrence: {
        ...ruleToDraft(row.recurrence),
        untilKey:
          row.recurrence?.until === null || row.recurrence?.until === undefined
            ? null
            : dateKeyOfMs(row.recurrence.until),
      },
      checkIn: {
        enabled: row.checkIn !== undefined,
        need: row.checkIn?.need ?? 1,
      },
      attachments: (row.attachments ?? []).map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        uri: attachment.uri,
      })),
      businessEditable: businessEditable(mode),
      annotationsEditable: annotationsEditable(mode),
      saving: false,
    });
    update((current) => ({
      ...current,
      selAgenda: itemId,
      selAgendaDate: dateKey,
      aiSettingsOpen: false,
    }));
  };

  const openAgendaCreate = (dateKey: string, startMinute: number) => {
    agendaSheetError.set(null);
    agendaSheet.set({
      mode: "create",
      itemId: null,
      title: "",
      dateKey,
      startMinute,
      endMinute: Math.min(1440, startMinute + 60),
      allDay: false,
      priority: "normal",
      note: "",
      location: "",
      recurrence: NO_RECURRENCE,
      // 新建默认不打卡：给每条日程默认挂一个打卡按钮只会制造噪声，
      // 需要的人自己打开「打卡」开关。
      checkIn: { enabled: false, need: 1 },
      attachments: [],
      // 用户自己建的条目全部可改。
      businessEditable: true,
      annotationsEditable: true,
      saving: false,
    });
    update((current) => ({ ...current, aiSettingsOpen: false }));
  };

  const patchAgendaDraft = (patch: Partial<AgendaSheetDraft>) => {
    agendaSheet.update((current) => (current === null ? null : { ...current, ...patch }));
  };

  /**
   * 保存草稿：新建时省略 `item_id`，编辑时带上它（同一 id 再 POST 就是 upsert）。
   *
   * 更新是整体替换，所以备注、来源、分类都要显式带上——不带就会把备注清空、
   * 把来源改成缺省的「课表」、把分类丢掉。
   */
  const saveAgendaDraft = async () => {
    const draft = agendaSheet();
    if (draft === null || draft.saving) return;
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法保存");
      return;
    }
    const row =
      draft.itemId === null ? undefined : agendaRows().find((candidate) => candidate.id === draft.itemId);
    const start = draft.allDay ? 0 : draft.startMinute;
    const end = draft.allDay ? 1440 : draft.endMinute;
    const title = draft.title.trim();
    const note = draft.note.trim();
    // 重复规则要落成线上形状；截止日期按当天 23:59 算，避免「选了 3 月 1 日却在
    // 3 月 1 日 00:00 就停止」。onOrAfter 语义由服务端展开器决定，这里只给边界。
    const untilMs =
      draft.recurrence.untilKey === null
        ? null
        : minuteAt(draft.recurrence.untilKey, 23 * 60 + 59);
    const recurrenceRule = draftToRule(
      draft.recurrence,
      untilMs,
      parseDateKey(draft.dateKey).getDay(),
    );
    // 系列标识：第一次开启重复时生成一个，之后换规则沿用同一个——
    // 换了系列就等于「老系列取消、新系列开始」，用户看到的是「重复没了」。
    const seriesId =
      recurrenceRule === null
        ? null
        : (row?.seriesId ?? `series:${crypto.randomUUID()}`);
    const attachments = draft.attachments
      .map((attachment) => {
        // 表单只编辑名称与地址；MIME 与大小是来源给的事实，按 id 从旧值带回来，
        // 否则「改个附件名」会把 `1.2 MB` 与文件类型一起抹掉。
        const known = row?.attachments?.find((candidate) => candidate.id === attachment.id);
        return {
          id: attachment.id,
          name: attachment.name.trim(),
          uri: attachment.uri.trim(),
          mime: known?.mime ?? null,
          size_bytes: known?.sizeBytes ?? null,
        };
      })
      .filter((attachment) => attachment.name.length > 0 && attachment.uri.length > 0);
    patchAgendaDraft({ saving: true });
    agendaSheetError.set(null);
    try {
      const result = await api.saveAgendaItem({
        item_id: draft.itemId,
        title: title.length > 0 ? title : "新日程",
        start_at_utc: minuteAt(draft.dateKey, start),
        end_at_utc: minuteAt(draft.dateKey, end),
        all_day: draft.allDay,
        status: row?.status ?? "confirmed",
        priority: draft.priority,
        note: note.length > 0 ? note : null,
        // 显式标注来源：服务端缺省是 `rein.timetable`（课表），
        // 不传的话用户手动建的日程会显示成"来源 课表"，与事实不符。
        source_plugin: row?.source ?? "rein.manual",
        // 绑定三段必须原样带回：少了 `source_entity_id`，服务端会按 `item_id` 重新派生一个，
        // 下一次插件投影就用同一个投影键写回另一条条目（同一条日程变成两条）。
        source_entity_id: row?.entityId ?? null,
        action_route: row?.route ?? null,
        recurrence: recurrenceRule,
        series_id: seriesId,
        location: draft.location.trim().length > 0 ? draft.location.trim() : null,
        attachments,
        check_in: draft.checkIn.enabled
          ? {
              // 已打卡次数不由编辑表单改（那是打卡按钮的事），这里沿用旧值，
              // 只允许调整目标次数。
              count: row?.checkIn?.done ?? 0,
              need: Math.max(1, Math.trunc(draft.checkIn.need)),
              last_completed_at: row?.checkIn?.lastAtMs ?? null,
            }
          : null,
        // 插件插槽与关联不是壳编辑的字段：把读到的原样带回，避免整体替换的后端丢字段。
        detail: row?.detail ?? null,
        related_item_id: entityIdLike(row?.relatedItemId),
      });
      const rows = await fetchAllAgendaRows(api);
      setAgendaRows(rows);
      // 新建后跳到它所在的那一天：界面还停在前一天的话，用户会以为没建上。
      const saved = rows.find((candidate) => candidate.id === result.item_id);
      agendaSheet.set(null);
      agendaSheetError.set(null);
      update((current) => ({
        ...current,
        dayOffset: saved !== undefined ? saved.day : current.dayOffset,
        selAgenda: null,
        selAgendaDate: null,
      }));
      showAgendaNotice(draft.mode === "create" ? "已新建日程" : "已保存");
    } catch (error) {
      // 失败时保留草稿：用户改的内容还在面板里，可以直接再点一次保存。
      patchAgendaDraft({ saving: false });
      agendaSheetError.set(`保存失败：${String(error)}`);
      console.log(`保存日程失败：${String(error)}`);
    }
  };

  /** 删除前先确认：删除不可逆，而手机上误触的概率不低。 */
  const confirmDeleteAgendaItem = (itemId: string) => {
    const row = agendaRows().find((candidate) => candidate.id === itemId);
    if (!row) return;
    // AI 建议在界面上写作「忽略」：同一个删除动作，两处说法要一致。
    agendaDeleteConfirm.set({
      itemId,
      title: row.title,
      proposal: row.status === "proposed",
    });
  };

  const performDeleteAgendaItem = async (itemId: string, proposal: boolean) => {
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法删除");
      return;
    }
    try {
      const row = agendaRows().find((candidate) => candidate.id === itemId);
      await api.deleteAgendaItem(itemId);
      // 生命周期：课表投影是幂等的，删掉之后下一次同步会原样写回。用户在日程里
      // 明确删掉的那一节课要记下来（`hiddenProjections`），否则「删了又回来」
      // 会一直重复到学期结束。设置页里有「恢复」入口。
      const entityId = row?.entityId ?? "";
      if (
        entityId.startsWith("timetable:course:") ||
        entityId.startsWith("timetable:exam:")
      ) {
        await persistTimetableDoc(hideTimetableProjection(timetableDoc(), entityId));
      }
      setAgendaRows(await fetchAllAgendaRows(api));
      // 删掉一条安排会改变「接下来做什么」，计划条必须跟着重排。
      void refreshFocusPlanQuietly(api);
      // 关掉面板：条目已经不存在了，留着一个指向已删除对象的面板只会让人以为删失败了。
      closeAgendaSheet();
      showAgendaNotice(proposal ? "已忽略" : "已删除");
    } catch (error) {
      agendaSheetError.set(`删除失败：${String(error)}`);
      console.log(`删除日程失败：${String(error)}`);
    }
  };

  /** 接受 AI 建议：把状态从 proposed 改成 confirmed，其余字段原样回写。 */
  const acceptAgendaProposal = async (itemId: string) => {
    const row = agendaRows().find((candidate) => candidate.id === itemId);
    if (!row) return;
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法接受建议");
      return;
    }
    const allDay = row.allDay === true;
    const dateKey = demo.dateKeyForOffset(row.day);
    try {
      await api.saveAgendaItem({
        item_id: itemId,
        title: row.title,
        start_at_utc: minuteAt(dateKey, allDay ? 0 : row.start),
        end_at_utc: minuteAt(dateKey, allDay ? 1440 : row.end),
        all_day: allDay,
        status: "confirmed",
        priority: row.priority,
        note: row.note ?? null,
        source_plugin: row.source,
        action_route: row.route ?? null,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
      showAgendaNotice("已接受建议");
    } catch (error) {
      agendaSheetError.set(`接受失败：${String(error)}`);
      console.log(`接受建议失败：${String(error)}`);
    }
  };

  const toDemoTimer = (snap: {
    status: string;
    mode: string;
    cycle_index: number;
    remaining_ms: number | null;
    ends_at_server_ms: number | null;
    elapsed_ms?: number | null;
    plan?: {
      index: number;
      rounds: readonly { focus_ms: number; break_after_ms: number | null; long_break: boolean }[];
    } | null;
    config: { focus_ms: number; short_break_ms: number; long_break_ms: number; cycles_before_long_break: number };
  }): demo.DemoTimerState => ({
    status: snap.status as demo.DemoTimerState["status"],
    mode: snap.mode as demo.DemoTimerState["mode"],
    cycle: snap.cycle_index,
    // 正计时没有「剩余」，读数在 `elapsed_ms` 里；其它模式在 idle 时没有 remaining，
    // 退回该模式的完整时长，避免显示 0。
    remainingMs:
      snap.mode === "count_up" ? (snap.elapsed_ms ?? 0) : (snap.remaining_ms ?? snap.config.focus_ms),
    // 读数是「哪一刻的」：`liveTimerTick` 靠它把读数推着走（见 demo/timer.ts）。
    syncedAtMs: Date.now(),
    endsAt: snap.ends_at_server_ms,
    // 执行中的计划：页面上的「第 N 颗 / 共 M 颗」必须说真的那份，
    // 而不是「如果现在开始会怎么排」的预览。
    plan:
      snap.plan === null || snap.plan === undefined
        ? null
        : {
            index: snap.plan.index,
            rounds: snap.plan.rounds.map((round) => ({
              focusMs: round.focus_ms,
              breakAfterMs: round.break_after_ms,
              longBreak: round.long_break,
            })),
          },
    elapsedMs: snap.elapsed_ms ?? null,
    cfg: {
      focus: Math.round(snap.config.focus_ms / 60000),
      short: Math.round(snap.config.short_break_ms / 60000),
      long: Math.round(snap.config.long_break_ms / 60000),
      cycles: snap.config.cycles_before_long_break,
    },
  });

  const refreshTimer = async (api: HostApi): Promise<demo.DemoTimerState> => {
    const snapshot = await api.getTimer();
    const next = toDemoTimer(snapshot);
    timerSnapshot.set(next);
    return next;
  };

  // 番茄钟命令发给服务端，再用返回的权威状态覆盖本地。
  //
  // 不先本地乐观更新：`start` 的 `ends_at` 必须由服务端算，否则本机时钟偏差会让
  // 倒计时在另一台设备上对不上。代价是点下去到界面变化之间有一次往返。
  const runTimerCommand = async (command: TimerCommand): Promise<demo.DemoTimerState | null> => {
    const api = createHostApi();
    if (!api) {
      return null;
    }
    try {
      timerSnapshot.set(toDemoTimer(await api.getTimer()));
    } catch {
      return null;
    }
    // 权限只在用户按下「开始」时问一次：浏览器拒绝非用户动作触发的权限请求，
    // iOS / Android 也只会问一次。
    if (command === "start") {
      void ensureNotificationPermission();
    }
    try {
      await api.sendTimerCommand(command);
      const next = await refreshTimer(api);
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
      return next;
    } catch (error) {
      console.log(`番茄钟命令失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
      return null;
    }
  };

  const MINUTE_MS = 60_000;

  /** 倒计时读数 mm:ss（与 demo.timerProps 的展示口径一致）；正计时另走 HH:MM:SS。 */
  const formatRemainingMs = (remainingMs: number): string => {
    const total = Math.max(0, Math.floor(Math.max(0, remainingMs) / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  };

  /** 当前权威快照；测试/离线时可能只有演示状态。 */
  const activeTimerSnapshot = (): demo.DemoTimerState => timerSnapshot() ?? state().timer;
  /** 把快照换算到「此刻」：弹窗文案与确认不能拿开始时的旧剩余量算已投入。 */
  const liveActiveTimer = (): demo.DemoTimerState =>
    demo.liveTimerTick(activeTimerSnapshot(), Date.now());

  /** 本阶段总时长：计划里这一颗优先（末颗缩短时环不能从半空开始）。 */
  const phaseTotalOf = (snap: demo.DemoTimerState): number => {
    const exec = snap.plan ?? null;
    const round = exec === null ? undefined : exec.rounds[exec.index];
    if (round !== undefined) {
      return snap.mode === "focus" ? round.focusMs : (round.breakAfterMs ?? 0);
    }
    return (
      (snap.mode === "focus"
        ? snap.cfg.focus
        : snap.mode === "short_break"
          ? snap.cfg.short
          : snap.mode === "long_break"
            ? snap.cfg.long
            : snap.cfg.focus) * MINUTE_MS
    );
  };

  /** 已投入毫秒：正计时读 elapsed，倒计时/休息用总时长减剩余。 */
  const elapsedOfTimer = (snap: demo.DemoTimerState): number => {
    if (snap.mode === "count_up") return Math.max(0, snap.remainingMs);
    return Math.max(0, phaseTotalOf(snap) - snap.remainingMs);
  };

  const recordedMinutesOf = (elapsedMs: number): number =>
    elapsedMs >= 1000 ? Math.max(1, Math.round(elapsedMs / MINUTE_MS)) : 0;

  /** 本次计划完成 / 有颗被提前结束的诚实摘要（不把中止冒充全部完整）。 */
  const setPlanCompletion = (
    totalRounds: number,
    totalFocusMin: number,
    skippedRounds: number,
    skippedMin: number,
  ) => {
    if (skippedRounds === 0) {
      timerCompletion.set({
        title: "本次计划完成",
        text: `共 ${totalRounds} 颗 · 专注 ${totalFocusMin} 分钟已记入今日专注。`,
      });
      return;
    }
    const completed = Math.max(0, totalRounds - skippedRounds);
    const tail = skippedMin > 0 ? `中途停下 ${skippedMin} 分钟` : `${skippedRounds} 颗未记录`;
    timerCompletion.set({
      title: "本次计划结束",
      text: `完成 ${completed} 颗 · ${tail}。`,
    });
  };

  const plannedTotalsOf = (
    snap: demo.DemoTimerState,
  ): { readonly rounds: number; readonly focusMin: number } => {
    const exec = snap.plan ?? null;
    if (exec !== null) {
      return {
        rounds: exec.rounds.length,
        focusMin: Math.round(exec.rounds.reduce((sum, round) => sum + round.focusMs, 0) / MINUTE_MS),
      };
    }
    const preview = focusPlan();
    if (preview !== null && preview.roundCount > 0) {
      return {
        rounds: preview.roundCount,
        focusMin: Math.round(
          preview.planRounds.reduce((sum, round) => sum + round.focusMs, 0) / MINUTE_MS,
        ),
      };
    }
    const rounds = Math.max(1, snap.cycle + 1);
    return { rounds, focusMin: rounds * snap.cfg.focus };
  };

  /** 休息中的「跳过休息」不涉及中止记录；极端情况下若它是最后一段，仍补结束回流。 */
  const skipBreakDirect = async () => {
    const before = liveActiveTimer();
    const result = await runTimerCommand("skip");
    if (result === null) return;
    if (result.status === "idle") {
      const totals = plannedTotalsOf(before);
      const skips = timerRunSkips();
      setPlanCompletion(totals.rounds, totals.focusMin, skips.rounds, skips.focusMin);
      timerRunSkips.set({ rounds: 0, focusMin: 0 });
      immersiveLevel.set(0);
    } else {
      showToast("已跳过休息 · 开始下一颗", "info");
    }
  };

  /** 打开「提前结束」确认并自动暂停；休息中的跳过不弹窗（不记账、无破坏性）。 */
  const requestTimerSkip = () => {
    const current = liveActiveTimer();
    if (current.status === "idle") return;
    if (current.mode === "short_break" || current.mode === "long_break") {
      void skipBreakDirect();
      return;
    }
    const wasRunning = current.status === "running";
    const elapsedMs = elapsedOfTimer(current);
    const recorded = elapsedMs >= 1000;
    const minutes = recordedMinutesOf(elapsedMs);
    const exec = current.plan ?? null;
    const round = exec === null ? undefined : exec.rounds[exec.index];
    const hasNextBreak =
      current.mode === "focus" &&
      round !== undefined &&
      round.breakAfterMs !== null &&
      round.breakAfterMs > 0;
    const breakMin = round === undefined ? 0 : Math.round((round.breakAfterMs ?? 0) / MINUTE_MS);
    const breakName = round?.longBreak === true ? "长休" : "短休";
    let title: string;
    let body: string;
    let confirmLabel: string;
    if (current.mode === "count_up") {
      title = "结束正计时？";
      body = recorded
        ? `本段 ${minutes} 分钟会记入今日专注，并标记为「中途停下」；不会进入休息。`
        : "本段不足 1 秒，不会写入今日专注；也不会进入休息。";
      confirmLabel = "结束并记录";
    } else if (hasNextBreak) {
      title = "提前结束这一颗？";
      body = recorded
        ? `本段 ${minutes} 分钟会记入今日专注，并标记为「中途停下」，随后进入 ${breakMin} 分钟${breakName}。`
        : `本段不足 1 秒，不会写入今日专注，随后进入 ${breakMin} 分钟${breakName}。`;
      confirmLabel = "结束并休息";
    } else {
      title = "提前结束本次计划？";
      body = recorded
        ? `本段 ${minutes} 分钟会记入今日专注，并标记为「中途停下」，随后结束本次计划。`
        : "本段不足 1 秒，不会写入今日专注，随后结束本次计划。";
      confirmLabel = "结束本次计划";
    }
    timerDialog.set({
      kind: "skip",
      title,
      body,
      note: wasRunning ? "确认前会计时暂停；取消会从当前读数继续。" : "计时已暂停；取消会保持暂停状态。",
      confirmLabel,
      cancelLabel: wasRunning ? "继续专注" : "保持暂停",
      wasRunning,
      mode: current.mode,
      elapsedMs,
    });
    if (wasRunning) {
      timerDialogPause = runTimerCommand("pause");
    }
  };

  /** 打开「放弃本段」确认（只在暂停的专注/正计时出现；不写记录、不休息）。 */
  const requestTimerAbandon = () => {
    const current = liveActiveTimer();
    if (current.status !== "paused") return;
    if (current.mode !== "focus" && current.mode !== "count_up") return;
    const elapsedMs = elapsedOfTimer(current);
    const spent =
      elapsedMs >= MINUTE_MS
        ? `${recordedMinutesOf(elapsedMs)} 分钟`
        : elapsedMs >= 1000
          ? `${Math.max(1, Math.floor(elapsedMs / 1000))} 秒`
          : "已投入的时间";
    timerDialog.set({
      kind: "abandon",
      title: "放弃本段？",
      body: `本段不会写入今日专注，也不会进入休息；${spent}会作废。`,
      note: "计时保持暂停；放弃后不可恢复。",
      confirmLabel: "放弃本段",
      cancelLabel: "继续暂停",
      wasRunning: false,
      mode: current.mode,
      elapsedMs,
    });
  };

  const cancelTimerDialog = async () => {
    const dialog = timerDialog();
    if (dialog === null) return;
    timerDialog.set(null);
    timerDialogBusy.set(false);
    const pendingPause = timerDialogPause;
    timerDialogPause = null;
    if (pendingPause !== null) {
      await pendingPause.catch(() => undefined);
    }
    if (dialog.wasRunning) {
      const current = activeTimerSnapshot();
      if (current.status === "paused") {
        await runTimerCommand("resume");
      }
    }
  };

  const confirmTimerDialog = async () => {
    const dialog = timerDialog();
    if (dialog === null || timerDialogBusy()) return;
    timerDialogBusy.set(true);
    const pendingPause = timerDialogPause;
    timerDialogPause = null;
    if (pendingPause !== null) {
      await pendingPause.catch(() => undefined);
    }
    if (dialog.kind === "abandon") {
      const result = await runTimerCommand("reset");
      timerDialogBusy.set(false);
      if (result === null) {
        showToast("放弃失败，请重试", "error");
        return;
      }
      timerDialog.set(null);
      timerCompletion.set(null);
      immersiveLevel.set(0);
      return;
    }
    const before = activeTimerSnapshot();
    const result = await runTimerCommand("skip");
    timerDialogBusy.set(false);
    if (result === null) {
      showToast("结束失败，请重试", "error");
      return;
    }
    timerDialog.set(null);
    const elapsedMs = dialog.elapsedMs;
    const minutes = recordedMinutesOf(elapsedMs);
    if (dialog.mode === "focus") {
      const previous = timerRunSkips();
      const next = { rounds: previous.rounds + 1, focusMin: previous.focusMin + minutes };
      timerRunSkips.set(next);
      if (result.status === "idle") {
        const totals = plannedTotalsOf(before);
        setPlanCompletion(totals.rounds, totals.focusMin, next.rounds, next.focusMin);
        timerRunSkips.set({ rounds: 0, focusMin: 0 });
        immersiveLevel.set(0);
      } else {
        showToast(
          minutes > 0
            ? `已记为中途停下 ${minutes} 分钟 · 进入休息`
            : "不足 1 秒，未写入记录 · 进入休息",
          "info",
        );
      }
    } else if (dialog.mode === "count_up") {
      if (result.status === "idle") {
        timerCompletion.set({
          title: "正计时已结束",
          text:
            minutes > 0
              ? `${minutes} 分钟已记入今日专注（中途停下）。`
              : "本段不足 1 秒，未写入今日专注。",
        });
        immersiveLevel.set(0);
      }
    }
  };

  /** 看门狗/自动收尾：直接 skip，不弹确认；如果因此结束整份计划，补结束条。 */
  const autoEndPausedSegment = async (reason: "pause-timeout" | "forced" = "pause-timeout") => {
    const before = liveActiveTimer();
    const result = await runTimerCommand("skip");
    if (result === null) return;
    // 看门狗自动收尾时，用户可能还停在确认弹窗上：关闭已失效的弹窗，避免基于旧状态再提交一次。
    timerDialog.set(null);
    timerDialogBusy.set(false);
    timerDialogPause = null;
    if (timerSoundOn()) {
      void playRunSound("alert");
    }
    const minutes = recordedMinutesOf(elapsedOfTimer(before));
    if (result.status === "idle") {
      if (before.mode === "focus") {
        const previous = timerRunSkips();
        const next = { rounds: previous.rounds + 1, focusMin: previous.focusMin + minutes };
        const totals = plannedTotalsOf(before);
        setPlanCompletion(totals.rounds, totals.focusMin, next.rounds, next.focusMin);
        timerRunSkips.set({ rounds: 0, focusMin: 0 });
      } else if (before.mode === "count_up") {
        timerCompletion.set({
          title: "正计时已结束",
          text:
            minutes > 0
              ? `${minutes} 分钟已记入今日专注（中途停下）。`
              : "本段不足 1 秒，未写入今日专注。",
        });
      }
      immersiveLevel.set(0);
    } else if (before.mode === "focus") {
      const prefix = reason === "forced" ? "强制模式 · 已结束本段专注" : "暂停超时";
      showToast(
        minutes > 0 ? `${prefix} · 已记为中途停下 ${minutes} 分钟` : `${prefix} · 不足 1 秒，未写入记录`,
        "warning",
      );
    }
  };

  /** 页面的语义命令入口：开始走计划快照，结束/放弃先确认，其余直接发。 */
  const handleTimerPageCommand = (command: TimerCommand) => {
    if (command === "skip") {
      requestTimerSkip();
      return;
    }
    if (command === "reset") {
      requestTimerAbandon();
      return;
    }
    if (command === "start") {
      timerCompletion.set(null);
      timerRunSkips.set({ rounds: 0, focusMin: 0 });
      immersiveLevel.set(0);
      if (planMode() === "count_up") {
        void startCountUpFocus();
      } else if (planDraft() !== null && planDraft()!.planRounds.length > 0) {
        void startPlannedFocus();
      } else {
        timerStarting.set(true);
        void runTimerCommand("start").finally(() => timerStarting.set(false));
      }
      return;
    }
    void runTimerCommand(command);
  };

  /** 缓冲的持久化键（旧版把它记在本地，v3 用同一套思路：这是界面偏好，不是业务数据）。 */
  const BUFFER_STORAGE_KEY = "rein.focus.bufferMin.v1";
  const MAX_BUFFER_MIN = 60;

  /**
   * 读回上次记住的缓冲。
   *
   * 读不到就保持默认 20 分钟，并且**不**显示「已记住」——`Storage` 在网页端被禁用、隐私模式
   * 下会抛 `ERR_ACCESS_DENIED`，都不该让抽屉打不开。
   */
  const loadRememberedBuffer = async () => {
    try {
      const raw = await Storage.getItem(BUFFER_STORAGE_KEY);
      const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_BUFFER_MIN) {
        planBufferMin.set(parsed);
        bufferRemembered.set(true);
      }
    } catch (error) {
      console.log(`读回空档缓冲失败（本次用 ${planBufferMin()} 分钟）：${String(error)}`);
    }
  };

  /** 记住这次改的缓冲；写失败不影响本次使用，只是下次回到默认值。 */
  const rememberBuffer = async (minutes: number) => {
    try {
      await Storage.setItem(BUFFER_STORAGE_KEY, String(minutes));
      bufferRemembered.set(true);
    } catch (error) {
      console.log(`记住空档缓冲失败：${String(error)}`);
    }
  };

  /** 到点目标的显示文案（`今天 16:40`）。 */
  const planUntilLabel = (): string => {
    const value = planUntil();
    return `${value.day === 0 ? "今天" : "明天"} ${pad(value.hour)}:${pad(value.minute)}`;
  };

  /** 选中的时刻是否已经过去（过去就不发请求，只提示往后调）。 */
  const planUntilPast = (): boolean => demo.untilToMs(planUntil()) <= Date.now();

  /** 从「现在」起算的快捷键（+30 / +45 / +60 分钟）。 */
  const setUntilOffset = (minutes: number) => {
    planUntil.set(demo.snapUntilToStep(demo.untilFromMs(Date.now() + minutes * 60_000 + 5 * 60_000), 5));
    void refreshPlanDraft();
  };

  /**
   * 到点选择器的一组 props。
   *
   * 桌面左二栏与手机抽屉是同一个组件的两种形态，props 必须完全一致——两处各写一遍，
   * 「抽屉里能拖、栏里不能拖」这类差异迟早会冒出来。
   *
   * 滚轮自己负责「拖 / 点 / 读屏」，这里只需要收一个最终值：值一落地就重排计划。
   */
  const untilProps = () => ({
    until: planUntil(),
    untilPast: planUntilPast(),
    onUntil: (next: demo.UntilValueShape) => {
      planUntil.set(next);
      void refreshPlanDraft();
    },
    onUntilOffset: setUntilOffset,
  });

  /**
   * 夜间终点：本地今天 22:00。
   *
   * 由**壳**算而不是服务端：只有客户端知道用户的时区与作息。服务端拿到一个绝对时刻，
   * 只负责「计划终点不晚于它」，不负责猜。
   */
  const NIGHT_CUTOFF_HOUR = 22;
  const nightCutoffMs = (): number => {
    const at = new Date();
    at.setHours(NIGHT_CUTOFF_HOUR, 0, 0, 0);
    return at.getTime();
  };

  /** 当前抽屉参数对应的查询串。`count_up` 不排，直接返回 `null`。 */
  const planQuery = (): string | null => {
    switch (planMode()) {
      case "count_up":
        return null;
      case "until": {
        const deadline = demo.untilToMs(planUntil());
        // 已经过去的时刻不发请求：服务端会 400，而界面要说的是「往后调一点」。
        return deadline <= Date.now() ? null : `mode=until&until=${deadline}`;
      }
      case "count":
        return `mode=count&count=${planCount()}`;
      default:
        // 智能排程必须带夜间终点：不带的话它会把次日 8 点的课当成「下一个安排」，
        // 一口气排到第二天早上（线上真的排过 48 颗）。
        return `mode=smart&buffer_ms=${planBufferMin() * 60_000}&cutoff_ms=${nightCutoffMs()}`;
    }
  };

  /**
   * 重新排一份草案计划。
   *
   * 三类失败都落到 `null`（不显示数字）：宿主没连上、请求失败、服务端排不出来。
   * 自己估一份出来只会让用户按着一个跑不起来的计划开始。
   */
  const refreshPlanDraft = async () => {
    const query = planQuery();
    if (query === null) {
      planDraft.set(null);
      return;
    }
    const api = createHostApi();
    if (!api) {
      planDraft.set(null);
      return;
    }
    planBusy.set(true);
    try {
      planDraft.set(demo.toFocusPlanView(await api.getTimerPlan(query)));
    } catch (error) {
      console.log(`排计划失败：${String(error)}`);
      planDraft.set(null);
    } finally {
      planBusy.set(false);
    }
  };

  /**
   * 改专注 / 休息时长。
   *
   * 与旧版一致：抽屉里直接调的就是**配置**。所以这里必须写服务端（`update_config`）再重排，
   * 壳里留一份本地草稿会在下一次 `get_timer()` 被权威快照覆盖，表现为「改了没反应」。
   */
  const applyTimerDurations = async (focusMin: number, breakMin: number) => {
    const api = createHostApi();
    const current = timerSnapshot() ?? state().timer;
    // 判据用「有没有权威快照」而不是「客户端对象是否构造成功」：离线时 HTTP 客户端
    // 照样会被 `createHostApi()` 造出来，只是第一次请求才失败。
    if (!api || timerSnapshot() === null) {
      // 离线演示：改本地演示状态。线上路径必须写服务端（见函数文档），但离线时让旋钮
      // 一动不动，用户会以为这个控件坏了。
      update((s) => ({
        ...s,
        timer: { ...s.timer, cfg: { ...s.timer.cfg, focus: focusMin, short: breakMin } },
      }));
      return;
    }
    try {
      await api.sendTimerCommand("update_config", {
        focus_ms: focusMin * 60_000,
        short_break_ms: breakMin * 60_000,
        // 长休与轮数不在抽屉里调，保持原值原样带过去（`update_config` 是整份替换）。
        long_break_ms: current.cfg.long * 60_000,
        cycles_before_long_break: current.cfg.cycles,
      });
      await refreshTimer(api);
      // 配置变了，颗数与末颗全变——草案必须按新配置重排。
      await refreshPlanDraft();
    } catch (error) {
      console.log(`改时长失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
    }
  };

  /** 打开/关闭抽屉；打开时立刻排一份。 */
  const openPlanSheet = () => {
    planSheetOpen.set(true);
    void refreshPlanDraft();
  };

  /** 空态恢复：「改用正计时」不经过抽屉，直接把页面变成可开始的正计时。 */
  const useTimerCountUp = () => {
    planMode.set("count_up");
    planDraft.set(null);
    planSheetOpen.set(false);
  };

  /** 空态恢复：「改用到点」打开到点选择（窄布局直接开抽屉，桌面左二栏即选择器）。 */
  const useTimerUntil = () => {
    planMode.set("until");
    planDraft.set(null);
    void refreshPlanDraft();
    if (narrow()) {
      planSheetOpen.set(true);
    }
  };

  /** 离线/读取失败时重新拉一次计划，并明确告知结果。 */
  const retryTimerPlan = async () => {
    const api = createHostApi();
    if (!api) {
      showToast("仍未连接到服务，稍后再试", "error");
      return;
    }
    try {
      focusPlan.set(await loadFocusPlan(api));
      await refreshPlanDraft();
      showToast("已重新读取计划", "success");
    } catch (error) {
      console.log(`重试读取计划失败：${String(error)}`);
      showToast("仍读不到计划，请检查连接", "error");
    }
  };

  /**
   * 按抽屉里的计划开始。
   *
   * 把**预览里的那份颗列表**原样交给服务端（`start_plan`），不再重排：否则用户按下之后
   * 跑的是另一份计划。
   */
  const startPlannedFocus = async () => {
    const draft = planDraft();
    if (draft === null || draft.planRounds.length === 0) {
      return;
    }
    const api = createHostApi();
    if (!api) {
      return;
    }
    planBusy.set(true);
    timerStarting.set(true);
    try {
      timerCompletion.set(null);
      timerDialog.set(null);
      timerRunSkips.set({ rounds: 0, focusMin: 0 });
      await api.startTimerPlan(
        draft.planRounds.map((round) => ({
          focus_ms: round.focusMs,
          break_after_ms: round.breakAfterMs,
          long_break: round.longBreak,
        })),
      );
      await refreshTimer(api);
      planSheetOpen.set(false);
      // 计划已经进文档：页面上的计划条改成按「执行中的计划」显示。
      focusPlan.set(await loadFocusPlan(api));
      // 新设计：开始后留在计时页看主卡；沉浸是用户显式进入的层。
      immersiveLevel.set(0);
    } catch (error) {
      console.log(`按计划开始失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
    } finally {
      planBusy.set(false);
      timerStarting.set(false);
    }
  };

  /** 开始正计时。 */
  const startCountUpFocus = async () => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    planBusy.set(true);
    timerStarting.set(true);
    try {
      timerCompletion.set(null);
      timerDialog.set(null);
      timerRunSkips.set({ rounds: 0, focusMin: 0 });
      await api.startTimerCountUp();
      await refreshTimer(api);
      planSheetOpen.set(false);
      immersiveLevel.set(0);
    } catch (error) {
      console.log(`开始正计时失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
    } finally {
      planBusy.set(false);
      timerStarting.set(false);
    }
  };

  /**
   * 窗口失焦时执行 🔒 强制模式。
   *
   * 只在「用户显式开了强制」+「正在专注」时生效：旧版是无条件生效的，切出去看一眼课表
   * 就被判作中途停下——那是个破坏性默认值，v3 不照抄。
   */
  const handleWindowFocus = (event: { focused: boolean }) => {
    if (event.focused) {
      void updateWatcher.onForeground();
      return;
    }
    if (!forcedMode()) {
      return;
    }
    const snapshot = timerSnapshot();
    if (snapshot === null || snapshot.status !== "running" || snapshot.mode !== "focus") {
      return;
    }
    console.log("强制模式：离开窗口，结束本段专注");
    void autoEndPausedSegment("forced");
  };

  /**
   * 应用一个时长预设：写服务端配置，再把权威状态与计划读回来。
   *
   * 与 `runTimerCommand` 同一条纪律——**不先本地乐观改**：配置的权威值在服务端，
   * 本地改一份只会在下一次 `getTimer()` 覆盖后表现成「点了没反应」。
   */
  const applyTimerPreset = async (preset: (typeof demo.DEMO_PRESETS)[number]) => {
    const api = createHostApi();
    if (!api) {
      return;
    }
    try {
      await api.sendTimerCommand("update_config", {
        focus_ms: preset.focus * 60_000,
        short_break_ms: preset.short * 60_000,
        long_break_ms: preset.long * 60_000,
        cycles_before_long_break: preset.cycles,
      });
      await refreshTimer(api);
      // 配置变了，颗数与末颗全变——计划条必须跟着重排，否则还写着旧配置的数字。
      focusPlan.set(await loadFocusPlan(api));
    } catch (error) {
      console.log(`应用预设失败：${String(error)}`);
      await refreshTimer(api).catch(() => undefined);
    }
  };

  // 服务端消息 → 视图模型。
  //
  // 三个曾经的问题在这里一并修掉：
  // 1. `system` 角色被静默降级成 `user`（于是系统提示会显示成"你"说的话）；
  // 2. 日期标签恒为"今天"（历史消息全挤在同一天）；
  // 3. `parts` 完全没被读取（结构化内容永远渲染不出来）。
  const toAiAttachments = (
    messageId: string,
    parts: readonly MessagePartDto[] | undefined,
  ): AiAttachment[] | undefined => {
    if (!parts || parts.length === 0) return undefined;
    const attachments: AiAttachment[] = [];
    let index = 0;
    for (const part of parts) {
      if (part.kind !== "attachment") continue;
      index += 1;
      attachments.push({
        id: `${messageId}_att_${index}`,
        name: part.attachment.name,
        kind: part.attachment.kind === "image" ? "image" : "file",
        mime: "application/octet-stream",
        size: part.attachment.size,
      });
    }
    return attachments.length > 0 ? attachments : undefined;
  };

  const toAiMessage = (message: MessageDto): DemoState["messages"][number] => {
    const state = message.state;
    const status =
      state === "streaming"
        ? ("streaming" as const)
        : state === "failed"
          ? ("error" as const)
          : state === "stopped"
            ? ("stopped" as const)
            : ("final" as const);
    return {
      id: message.message_id,
      role: message.role,
      text: message.text,
      parts: toAiParts(message.parts),
      attachments: toAiAttachments(message.message_id, message.parts),
      state: status,
      status,
      streaming: state === "streaming",
      stopped: state === "stopped",
      error: state === "failed" ? message.text : null,
      timeLabel: formatClock(message.created_at),
      dayLabel: dayLabelFor(message.created_at),
      createdAt: message.created_at,
      conversationId: message.conversation_id,
    };
  };

  // 协议 part → 页面 part。未知 kind 直接丢掉：宁可少显示一段，
  // 也不要把"工具调用"当成正文念给用户（服务端加了新 part 时旧壳不会崩）。
  const toAiParts = (
    parts: readonly MessagePartDto[] | undefined,
  ): DemoState["messages"][number]["parts"] => {
    if (!parts || parts.length === 0) return undefined;
    type ViewPart = NonNullable<DemoState["messages"][number]["parts"]>[number];
    const mapped: ViewPart[] = [];
    for (const part of parts) {
      // 逐个 push 而不是 flatMap：联合类型的推断在 flatMap 里会塌成 `unknown`，
      // 而这里的"未知 kind 丢弃"必须保持类型安全。
      if (part.kind === "text") {
        mapped.push({ kind: "text", text: part.text });
      } else if (part.kind === "step") {
        mapped.push({
          kind: "step",
          title: part.title,
          tool: part.tool,
          status: part.status,
        });
      } else if (part.kind === "approval") {
        mapped.push({
          kind: "approval",
          name: part.name,
          risk: part.risk,
          state: part.state,
        });
      } else if (part.kind === "card") {
        mapped.push({
          kind: "card",
          title: part.card.title,
          body: part.card.body,
          route: part.card.route,
        });
      } else if (part.kind === "attachment") {
        mapped.push({
          kind: "attachment",
          name: part.attachment.name,
          size: part.attachment.size,
        });
      }
    }
    return mapped.length > 0 ? mapped : undefined;
  };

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

  // ---- 沉浸模式 ----
  //
  // 浮层（`SessionPage`）盖在壳之上：点播放键时从被点的那张卡片长到全屏，收起时缩回去。
  // 这里只管状态与宿主往返；展示字段由 `src/demo/session.ts` 投影。

  /** 把摘要转成服务端 `workout.heart_rate` 的线上形状（snake_case）。 */
  const toHeartRatePayload = (summary: HeartRateSummary) => ({
    sample_count: summary.sampleCount,
    started_at_ms: summary.startedAtMs,
    ended_at_ms: summary.endedAtMs,
    min_bpm: summary.minBpm,
    max_bpm: summary.maxBpm,
    avg_bpm: summary.avgBpm,
    max_hr_bpm: summary.maxHrBpm,
    max_hr_source: summary.maxHrSource,
    zone_seconds: [...summary.zoneSeconds],
    gap_seconds: summary.gapSeconds,
    contact_lost_samples: summary.contactLostSamples,
  });

  /** 把记录器的当前样本投到信号里（图表与卡片都读它）。 */
  const syncHeartState = (samples: readonly HeartRateSample[]) => {
    const latest = samples[samples.length - 1] ?? null;
    heartSamples.set(samples);
    heartBpm.set(latest?.bpm ?? null);
    heartSummary.set(heartRecorder.currentSummary());
    heartStatus.set(heartRecorder.status());
  };

  /** 开场时自动续接心率：若设备已连接则直接开记；未连接时不阻塞开场，留给用户手动点「连接心率带」。 */
  const beginHeartRate = () => {
    heartSummary.set(null);
    heartSamples.set([]);
    heartBpm.set(null);
    const current = heartRecorder.status();
    heartStatus.set(current);
    if (!heartRecorder.available || heartRecorder.recording) {
      return;
    }
    if (current.bridge.device === null || current.bridge.device === undefined) {
      return;
    }
    void heartRecorder
      .start(current.bridge.device)
      .then(() => syncHeartState([]))
      .catch((error: unknown) => {
        console.log(`心率连接失败：${String(error)}`);
        heartStatus.set(heartRecorder.status());
      });
  };

  /**
   * 扫描 → 连接信号最强的一台，并把每一步写进 `heartStatus`。
   *
   * 界面上的「搜索中 / 没找到 / 连接中 / 连接失败」全部来自这里的状态。
   * 扫描与连接都是同步的原生调用，会在 JS 里堵住几秒，所以每次调用前先让一帧
   * 给界面（`nextTick(60)`），文案与转圈才来得及显示。
   */
  const scanAndConnectHeartRate = async (bridge: BleHeartRateBridge) => {
    heartStatus.set({
      ...heartRecorder.status(),
      bridge: { state: "scanning", device: null, message: null },
    });
    await nextTick(60);
    const devices = await bridge.scan(4_000);
    const picked = devices[0] ?? null;
    if (picked === null) {
      heartStatus.set({
        ...heartRecorder.status(),
        bridge: { state: "not-found", device: null, message: null },
      });
      return;
    }
    heartStatus.set({
      ...heartRecorder.status(),
      bridge: { state: "connecting", device: picked, message: null },
    });
    await nextTick(60);
    await heartRecorder.start(picked);
    syncHeartState([]);
  };

  /**
   * 用户点「连接最近的心率设备」。
   *
   * 已经连着就直接开记；否则扫描 4 秒、连上信号最强的那台。Android 第一次会弹
   * 「附近设备」授权（原生侧发起），等一会儿再试一次，用户点了允许就直接接上，
   * 不用再按一遍按钮。
   */
  const connectHeartRate = () => {
    const bridge = heartRateBridge();
    if (bridge === null || heartRecorder.recording || heartBusy) {
      heartStatus.set(heartRecorder.status());
      return;
    }
    if ((bridge.status().device ?? null) !== null) {
      beginHeartRate();
      return;
    }
    heartBusy = true;
    void (async () => {
      let message = "";
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await scanAndConnectHeartRate(bridge);
          heartBusy = false;
          return;
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
          if (attempt === 0 && !heartPermissionAsked && message.includes("权限")) {
            heartPermissionAsked = true;
            heartStatus.set({
              ...heartRecorder.status(),
              bridge: {
                state: "connecting",
                device: null,
                message: "已弹出蓝牙授权，允许后会自动重试…",
              },
            });
            await nextTick(1_500);
            continue;
          }
          break;
        }
      }
      heartBusy = false;
      console.log(`心率扫描/连接失败：${message}`);
      heartStatus.set({
        ...heartRecorder.status(),
        bridge: { state: "error", device: null, message },
      });
    })();
  };

  /**
   * 每秒拉一次新样本。
   *
   * 心率断了不该打断计时，所以这里不抛、不弹提示：状态在 `heartStatus` 里，
   * 用户打开心率抽屉才看得到。
   */
  const pollHeartRate = async () => {
    try {
      const result = await heartRecorder.poll();
      if (result.added > 0 || result.dropped > 0) {
        syncHeartState(heartRecorder.currentSamples.slice());
      } else {
        heartStatus.set(heartRecorder.status());
      }
    } catch (error) {
      // 采样/落盘失败不能打断训练计时：只记录日志，状态留在 heartStatus 上。
      console.warn(`心率采样失败：${String(error)}`);
      heartStatus.set(heartRecorder.status());
    }
  };

  /** 手动断开：把已记录的样本收进历史，停掉这一场的心率。 */
  const stopHeartRate = () => {
    void heartRecorder
      .finish(null)
      .then((meta) => {
        syncHeartState([]);
        if (meta !== null) {
          heartSummary.set(meta.summary);
        }
      })
      .catch((error: unknown) => {
        console.log(`心率断开失败：${String(error)}`);
        heartStatus.set(heartRecorder.status());
      });
  };

  // 启动时把上次进程被回收时留下的半场记录并入历史：只保存，不续记。
  void heartRecorder
    .recover()
    .then(() => heartStatus.set(heartRecorder.status()))
    .catch((error: unknown) => {
      console.warn(`恢复上次心率记录失败：${String(error)}`);
      heartStatus.set(heartRecorder.status());
    });

  /** 跑步摘要 → 服务端 workout.run（契约与测试在 lib/run.ts）。 */
  const toRunPayload = (run: RunSummary) => runPayloadFromSummary(run);

  const stopRunTimer = () => {
    if (runTimer !== null) {
      clearInterval(runTimer);
      runTimer = null;
    }
  };

  const resetRunState = () => {
    stopRunTimer();
    runSource = null;
    runMapApi = null;
    resetRunMap();
    runStartedAt.set(null);
    runPhase.set("ready");
    runElapsedMs.set(0);
    runDistanceM.set(0);
    runPace.set(null);
    runAutoPaused.set(false);
    runPoints.set([]);
    runAccuracyM.set(null);
    runMotion.set(null);
    runCurrentLocation.set(null);
    runLocating.set(false);
    runSummary.set(null);
    runError.set(null);
    runSaving.set(false);
    runManualKm.set("");
    runDemo.set(false);
    runGpsText.set("定位中");
  };

  const locateCurrentPosition = async (userTriggered: boolean) => {
    if (runLocating()) return;
    runLocating.set(true);
    if (userTriggered) {
      showToast("正在获取当前位置…", "info", 2200);
    }
    try {
      const bridge = runBridge();
      if (bridge?.locate !== undefined) {
        const res = await bridge.locate();
        if (!runMounted()) return;
        if (res.fix !== null) {
          const next: RunMapLocation = {
            lat: res.fix.lat,
            lon: res.fix.lon,
            accM: res.fix.accM,
          };
          runCurrentLocation.set(next);
          if (runPhase() === "ready") {
            const acc = res.fix.accM !== null ? ` ±${Math.round(res.fix.accM)}m` : "";
            runGpsText.set(`已定位${acc}`);
          }
          runMapApi?.follow(next.lat, next.lon);
          if (userTriggered) {
            showToast("已定位到当前位置", "success", 2000);
          }
          return;
        }
        // 原生定位失败时尝试 WebView 浏览器定位兜底
        if (runMapApi !== null) {
          runMapApi.requestBrowserLocate();
          if (userTriggered && res.error) {
            showToast(res.error, "warning", 3600);
          }
          return;
        }
        if (userTriggered) {
          showToast(res.error ?? "暂未获取到当前位置，请检查定位权限", "warning", 3600);
        }
        return;
      }
      // 无原生桥接时直接走 WebView 浏览器定位
      if (runMapApi !== null) {
        runMapApi.requestBrowserLocate();
      } else if (userTriggered) {
        showToast("当前环境暂不支持自动定位", "warning", 3000);
      }
    } catch (error) {
      if (userTriggered) {
        showToast(`定位失败：${String(error)}`, "error", 3600);
      }
    } finally {
      runLocating.set(false);
    }
  };

  const openRun = () => {
    if (isRunActive()) {
      runError.set(null);
      runMounted.set(true);
      return;
    }
    if (sessionMounted() || sessionMachine() !== null) {
      showToast("先结束当前力量训练，再开始跑步。", "warning");
      return;
    }
    resetRunState();
    const bridge = runBridge();
    runGpsText.set(
      bridge === null ? "演示轨迹" : "GPS 就绪",
    );
    runMounted.set(true);
    // 打开跑步页时自动获取一次当前位置，让地图居中到用户所在位置而不是停留在默认城市。
    void locateCurrentPosition(false);
    // 若上次进程异常退出留下未完成跑步，自动恢复轨迹与状态并续跑。
    if (bridge?.recover !== undefined) {
      void bridge.recover().then(async (recovered) => {
        if (recovered === null || !runMounted() || runPhase() !== "ready") return;
        const source = new BridgeRunSource(bridge);
        runSource = source;
        runDemo.set(false);
        runStartedAt.set(Date.now() - recovered.elapsed_ms);
        runElapsedMs.set(recovered.elapsed_ms);
        runDistanceM.set(recovered.distance_m);
        runPhase.set("running");
        runGpsText.set(`已恢复未完成跑步（${recovered.points} 个轨迹点）`);
        beginHeartRate();
        await tickRun();
        runTimer = setInterval(() => {
          void tickRun();
        }, 1_000);
      }).catch(() => {});
    }
  };

  const tickRun = async () => {
    if (runSource === null) return;
    try {
      const tick = await runSource.tick();
      runElapsedMs.set(tick.elapsedMs);
      runDistanceM.set(tick.distanceM);
      runPace.set(tick.paceSPerKm);
      runAccuracyM.set(tick.accuracyM);
      runMotion.set(tick.motion);
      runGpsText.set(
        runSource.demo
          ? "演示轨迹"
          : tick.locationError !== null
            ? tick.locationError
            : tick.lastFixMs === null || tick.lastFixMs === 0
              ? "正在定位…"
              : gpsLabel(tick.gpsLevel, tick.accuracyM),
      );
      runAutoPaused.set(tick.autoPaused);
      runPoints.set(tick.points);
      runMapApi?.setPoints(tick.points);
      // 心率与跑步同频：跑步页没有训练会话的 tick，必须在这里拉。
      if (heartRecorder.recording) void pollHeartRate();
    } catch (error) {
      runError.set(`读取跑步数据失败：${String(error)}`);
    }
  };

  const startRun = async () => {
    if (sessionMounted() || sessionMachine() !== null) {
      runError.set("先结束当前力量训练，再开始跑步。");
      return;
    }
    if (runPhase() !== "ready") return;
    runError.set(null);
    runSummary.set(null);
    runPoints.set([]);
    runAccuracyM.set(null);
    runMotion.set(null);
    let source: RunSource;
    const bridge = runBridge();
    if (bridge === null) {
      source = new ReplayRunSource(demoRunTrack());
      runDemo.set(true);
      runGpsText.set("演示轨迹 · 未接入定位");
    } else {
      source = new BridgeRunSource(bridge);
      runDemo.set(false);
      runGpsText.set("正在准备定位…");
    }
    runSource = source;
    runStartedAt.set(Date.now());
    try {
      await source.start({
        goal: runGoal(),
        auto_pause: runAutoPause(),
      });
    } catch (error) {
      runSource = null;
      runError.set(`无法开始跑步：${String(error)}`);
      return;
    }
    runPhase.set("running");
    beginHeartRate();
    runTimer = setInterval(() => {
      void tickRun();
    }, 1_000);
  };

  const startReplayRun = async (track: readonly RunPoint[], name: string) => {
    if (sessionMounted() || sessionMachine() !== null) {
      runError.set("先结束当前力量训练，再开始回放。");
      return;
    }
    if (runPhase() !== "ready" || track.length === 0) return;
    runError.set(null);
    runSummary.set(null);
    runPoints.set([]);
    runAccuracyM.set(null);
    runMotion.set(null);
    let source: RunSource;
    try {
      source = new ReplayRunSource(track);
    } catch (error) {
      runError.set(`无法回放该轨迹：${String(error)}`);
      return;
    }
    runSource = source;
    runStartedAt.set(Date.now());
    try {
      await source.start({ goal: runGoal(), auto_pause: runAutoPause() });
    } catch (error) {
      runSource = null;
      runError.set(`无法开始回放：${String(error)}`);
      return;
    }
    runDemo.set(true);
    runGpsText.set(`导入轨迹回放 · ${name}`);
    runPhase.set("running");
    beginHeartRate();
    runTimer = setInterval(() => {
      void tickRun();
    }, 1_000);
  };

  const pauseRun = async () => {
    if (runSource === null || runPhase() !== "running") return;
    try {
      await runSource.pause();
      runPhase.set("paused");
      runGpsText.set("已暂停 · 计时停止");
    } catch (error) {
      runError.set(`暂停失败：${String(error)}`);
    }
  };

  const resumeRun = async () => {
    if (runSource === null || runPhase() !== "paused") return;
    try {
      await runSource.resume();
      runPhase.set("running");
      runGpsText.set("实时");
    } catch (error) {
      runError.set(`继续失败：${String(error)}`);
    }
  };

  const finishRun = async () => {
    if (runSource === null || runPhase() === "summary") return;
    stopRunTimer();
    try {
      const summary = await runSource.finish();
      runSummary.set(summary);
      runElapsedMs.set(summary.movingS * 1_000);
      runDistanceM.set(summary.distanceM);
      runPace.set(summary.avgPaceSPerKm);
      runManualKm.set(formatKm(summary.distanceM));
      runPhase.set("summary");
      runMapApi?.setPoints(runPoints());
      runMapApi?.fit();
      // 心率在结算时再拉一次，摘要里尽量包含完整样本。
      if (heartRecorder.recording) await pollHeartRate();
      heartSummary.set(heartRecorder.currentSummary());
    } catch (error) {
      runError.set(`结算失败：${String(error)}`);
    }
  };

  const saveRun = async (): Promise<boolean> => {
    const summary = runSummary();
    const api = createHostApi();
    if (summary === null) return false;
    if (runDemo()) {
      runError.set("演示 / 导入回放轨迹只用于预览，不会保存为真实训练记录。");
      return false;
    }
    if (!api) {
      runError.set("没有连接 Service，无法保存这次跑步。");
      return false;
    }
    const manualM = Math.round(Number(runManualKm()) * 1_000);
    const final: RunSummary =
      Number.isFinite(manualM) && manualM > 0 && Math.abs(manualM - summary.distanceM) > 50
        ? {
            ...summary,
            distanceM: manualM,
            avgPaceSPerKm:
              summary.movingS > 0
                ? Math.round((summary.movingS * 1_000) / manualM)
                : null,
            track: { ...summary.track, distanceM: manualM },
            source: "manual",
          }
        : summary;
    runSaving.set(true);
    runError.set(null);
    let trackSynced = false;
    try {
      // 先传轨迹，再写摘要：`track.synced` 才是真的。失败只提示，不推翻摘要。
      const trackPoints = runPoints();
      if (trackPoints.length > 0) {
        try {
          await api.uploadRunTrack(final.track.id, runTrackPoints(trackPoints));
          trackSynced = true;
        } catch (error) {
          console.warn("轨迹上传失败：", error);
          runError.set("训练摘要将保存，但轨迹未同步；可在记录里重试。");
        }
      }
      const persisted: RunSummary = {
        ...final,
        track: { ...final.track, synced: trackSynced },
      };
      if (heartRecorder.recording) await pollHeartRate();
      const hr = heartRecorder.currentSummary();
      const saved = await api.saveAgendaItem(
        {
          title: `户外跑 · ${formatKm(persisted.distanceM)} km`,
          start_at_utc: persisted.startedAtMs,
          end_at_utc: persisted.endedAtMs,
          status: "completed",
          source_plugin: "rein.fitness",
          source_entity_id: `app:run:${persisted.startedAtMs}`,
          workout: {
            exercises: [],
            run: toRunPayload(persisted),
            ...(hr === null ? {} : { heart_rate: toHeartRatePayload(hr) }),
          },
        },
        sessionOpId(persisted.startedAtMs),
      );
      await heartRecorder.finish(saved.item_id);
      heartSummary.set(hr);
      setAgendaRows(await fetchAllAgendaRows(api));
      runMounted.set(false);
      resetRunState();
      return true;
    } catch (error) {
      console.warn("跑步保存失败：", error);
      runError.set(`保存失败：${String(error)}`);
      return false;
    } finally {
      runSaving.set(false);
    }
  };

  const discardRun = async () => {
    stopRunTimer();
    try {
      await runSource?.cancel();
    } catch {
      // 放弃失败不阻塞关闭：本地轨迹由 nshm 自己决定是否保留。
    }
    await heartRecorder.discard();
    runMounted.set(false);
    resetRunState();
  };

  const closeRun = () => {
    if (isRunActive()) {
      runError.set(null);
      runHrOpen.set(false);
      // 卸载 WebView 前重置地图单实例状态，再次展开时重新初始化并回放完整轨迹。
      runMapApi = null;
      resetRunMap();
      runMounted.set(false);
      return;
    }
    runMounted.set(false);
    resetRunState();
  };

  /** 停止当前跑步并保存；失败抛错，交给关闭守卫显示。 */
  const stopRunAndSave = async () => {
    if (!runMounted() && !isRunActive()) return;
    if (isRunActive()) {
      await finishRun();
    }
    if (runPhase() !== "summary" || runSummary() === null) {
      throw new Error(runError() ?? "跑步结算失败");
    }
    const ok = await saveRun();
    if (!ok) throw new Error(runError() ?? "跑步保存失败");
  };

  /** 停止当前力量训练并保存。 */
  const stopSessionAndSave = async () => {
    const machine = sessionMachine();
    if (!sessionMounted() && machine === null) return;
    if (machine !== null) {
      await saveSession(machine);
      sessionMachine.set(null);
    }
    sessionMounted.set(false);
    sessionCue.set(null);
  };

  /** 打开守卫弹窗并快照当前阻塞锁。 */
  const openCloseDialog = (mode: "close" | "quit") => {
    closeLocks.set(closeGuard.blocking());
    closeResults.set([]);
    closeErrors.set([]);
    closeBusyId.set(null);
    closeConfirming.set(false);
    closeMode.set(mode);
  };

  const requestClose = () => {
    if (!closeGuard.hasBlocking()) {
      Application.quit();
      return;
    }
    openCloseDialog("close");
  };

  const requestQuit = () => {
    if (!closeGuard.hasBlocking()) {
      Application.quit();
      return;
    }
    openCloseDialog("quit");
  };

  const dismissClose = () => {
    closeMode.set(null);
    Application.cancelQuitRequest();
  };

  const forceClose = () => {
    closeMode.set(null);
    Application.cancelQuitRequest();
    Application.quit();
  };

  const stopOneLock = async (id: string) => {
    const lock = closeLocks().find((item) => item.id === id);
    if (lock === undefined) return;
    closeBusyId.set(id);
    const result = await closeGuard.stopOne(lock, 12_000);
    closeBusyId.set(null);
    closeResults.set([...closeResults().filter((item) => item.id !== id), result]);
    if (!result.ok) {
      closeErrors.set([...closeErrors(), `${lockTitleOf(lock)}：${result.error ?? "保存失败"}`]);
    }
  };

  const openLock = (id: string) => {
    const lock = closeLocks().find((item) => item.id === id);
    if (lock === undefined) {
      dismissClose();
      return;
    }
    lock.open();
    dismissClose();
  };

  const confirmClose = async () => {
    if (!closeGuard.hasBlocking()) {
      closeMode.set(null);
      Application.quit();
      return;
    }
    closeConfirming.set(true);
    closeErrors.set([]);
    const results = await closeGuard.stopAll(12_000);
    closeResults.set(results);
    closeConfirming.set(false);
    const failed = results.filter((result) => !result.ok);
    if (failed.length === 0) {
      closeMode.set(null);
      Application.quit();
      return;
    }
    const byId = new Map(closeLocks().map((lock) => [lock.id, lock]));
    closeErrors.set(
      failed.map((result) => {
        const lock = byId.get(result.id);
        return `${lock === undefined ? result.id : lockTitleOf(lock)}：${result.error ?? "保存失败"}`;
      }),
    );
  };

  const lockTitleOf = (lock: CloseLock): string =>
    typeof lock.title === "function" ? lock.title() : lock.title;

  const openSession = () => {
    if (isRunActive()) {
      showToast("先结束当前跑步，再开始力量训练。", "warning");
      return;
    }
    sessionMachine.set(null);
    sessionMounted.set(true);
    sessionCue.set(null);
    update((current) => ({
      ...current,
      sessionOrigin: null,
      sessionPage: "status",
      sessionChosen: [],
    }));
    sessionLibrary.set({ query: "", part: "chest", muscle: null });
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
    if (isRunActive()) {
      showToast("先结束当前跑步，再开始力量训练。", "warning");
      return;
    }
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
    sessionCue.set(null);
    // 开练后动作库的筛选从头来：上一场的搜索词留在输入框里只会让人以为搜不到东西。
    sessionLibrary.set({ query: "", part: "chest", muscle: null });
    update((current) => ({
      ...current,
      sessionOrigin: origin,
      sessionPage: "status",
    }));
    beginHeartRate();
    void loadAdvice(exercises[0]?.name ?? "");
  };

  /* ───────── 训练课程 ───────── */

  /** 一天的毫秒数：把记录的「第几天」折算成排序用的时间戳。 */
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** 动作库索引（课程 ⇄ 动作互转要用），懒建一次：1324 条，别每次重扫。 */
  const COURSE_LIBRARY = new Map<string, (typeof EXERCISE_LIBRARY)[number]>();
  const libraryEntryOf = (id: string, name: string) => {
    if (COURSE_LIBRARY.size === 0) {
      for (const entry of EXERCISE_LIBRARY) {
        COURSE_LIBRARY.set(entry.id, entry);
        COURSE_LIBRARY.set(`name:${entry.name}`, entry);
        COURSE_LIBRARY.set(`name:${entry.name_en}`, entry);
      }
    }
    return COURSE_LIBRARY.get(id) ?? COURSE_LIBRARY.get(`name:${name}`);
  };

  /** `courseOfRecord` / `sessionOfCourse` 要的那一层解析（库里没有就给 null）。 */
  const courseLibraryRef = (id: string, name: string) => {
    const entry = libraryEntryOf(id, name);
    return entry === undefined
      ? null
      : { id: entry.id, name: entry.name, equipment: entry.equipment };
  };

  /** 课程卡片上那一行「胸 · 肩 · 三头」：动作库的 target 去重取前三个。 */
  const courseTargets = (course: TrainingCourse): string => {
    const labels: string[] = [];
    for (const exercise of course.exercises) {
      const entry = libraryEntryOf(exercise.id, exercise.name);
      if (entry === undefined) {
        continue;
      }
      const label = targetLabel(entry.target);
      if (!labels.includes(label)) {
        labels.push(label);
      }
      if (labels.length >= 3) {
        break;
      }
    }
    return labels.length === 0 ? "未分类" : labels.join(" · ");
  };

  /** 课程落了库：内存 + 设备存储一起写；写失败只记日志（内存那份仍然可用）。 */
  const storeCourses = (next: readonly TrainingCourse[]) => {
    courses.set(next);
    void Storage.setItem(COURSE_STORE_KEY, serializeCourses(next)).catch((error: unknown) => {
      console.warn("课程保存失败：", error);
    });
  };

  /**
   * 历史记录 → 自动派生的课程。
   *
   * 按课程名分组、取最近那一次的做法：这是**降级路径**——用户一门课都没存时首页
   * 也不该空着。同名课程一旦被用户存下来，画面上以用户那份为准（见 `courseEntries`）。
   */
  const derivedCourses = (): CourseEntry[] => {
    // 与列表、统计同一份数据源：没有宿主时退回演示种子，否则无宿主模式下课程永远是空的。
    const items = agendaItems() ?? state().items;
    const latest = new Map<string, DemoItem>();
    for (const item of items) {
      if (item.source !== "rein.fitness" || (item.workoutExercises?.length ?? 0) === 0) {
        continue;
      }
      const name = recordCourseName(item.title);
      const current = latest.get(name);
      // `day` 是相对今天的天数（0 = 今天，负数 = 过去），越大越近。
      if (current === undefined || item.day > current.day) {
        latest.set(name, item);
      }
    }
    const now = Date.now();
    return [...latest.entries()].map(([name, item]) => {
      const course = courseOfRecord(
        { id: item.id, title: item.title, exercises: item.workoutExercises ?? [] },
        now,
        name,
        (exerciseName) => libraryEntryOf("", exerciseName)?.id ?? null,
      );
      // 派生课的「最近使用」就是那次训练的时间：和用户存的课程进同一个排序。
      return { course: { ...course, lastUsedAt: now + item.day * DAY_MS }, kind: "record" as const };
    });
  };

  /**
   * 用户存的 + 系统预设 + 从记录派生的，按「最近用过」排。
   *
   * 同名时优先级 **用户存的 > 从记录派生 > 预设**：
   * - 用户自己写过一门「推日」，那就是他的处方，别的两份都不该再顶出来；
   * - 记录派生排在预设前面：它带的是**上次实际用的重量**，比预设里的初始值更贴人，
   *   而且刚刚练过的那门要能排到前面去。练过一次预设，列表里就该显示练过的那份。
   */
  const courseEntries = (): CourseEntry[] => {
    const saved: CourseEntry[] = courses().map((course) => ({ course, kind: "saved" }));
    const takenNames = new Set(saved.map((entry) => entry.course.name));
    const derived = derivedCourses().filter((entry) => {
      if (takenNames.has(entry.course.name)) {
        return false;
      }
      takenNames.add(entry.course.name);
      return true;
    });
    const presets = COURSE_PRESETS.filter((course) => !takenNames.has(course.name)).map(
      (course) => ({ course, kind: "preset" as const }),
    );
    const all = [...saved, ...derived, ...presets];
    const byId = new Map(all.map((entry) => [entry.course.id, entry]));
    // 预设从没练过（`updatedAt` 是 0），按最近使用排会一起沉到底、顺序由名字决定。
    // 声明顺序本身就是排好的（v2 列表的顺序），所以同刻时预设按它排，其余仍按名字。
    const rank = new Map(COURSE_PRESETS.map((course, index) => [course.id, index]));
    const recency = (course: TrainingCourse) => course.lastUsedAt ?? course.updatedAt;
    return [...all]
      .sort((left, right) => {
        const byRecency = recency(right.course) - recency(left.course);
        if (byRecency !== 0) {
          return byRecency;
        }
        const leftRank = rank.get(left.course.id);
        const rightRank = rank.get(right.course.id);
        if (leftRank !== undefined || rightRank !== undefined) {
          return (leftRank ?? Number.MAX_SAFE_INTEGER) - (rightRank ?? Number.MAX_SAFE_INTEGER);
        }
        return left.course.name.localeCompare(right.course.name, "zh");
      })
      .map((entry) => byId.get(entry.course.id))
      .filter((entry): entry is CourseEntry => entry !== undefined);
  };

  const relativeDay = (stamp: number | null): string => {
    if (stamp === null) {
      return "还没练过";
    }
    const days = Math.round((Date.now() - stamp) / DAY_MS);
    if (days <= 0) {
      return "今天练过";
    }
    if (days === 1) {
      return "昨天练过";
    }
    if (days < 30) {
      return `${days} 天前`;
    }
    return `${Math.round(days / 30)} 个月前`;
  };

  /** 这门课练过几次：按记录标题（课程名）数。 */
  const courseSessions = (name: string): number =>
    (agendaItems() ?? state().items).filter(
      (item) => item.source === "rein.fitness" && recordCourseName(item.title) === name,
    ).length;

  /** 首页那三张卡片（`HOME_COURSE_LIMIT` 门）。 */
  const courseRows = () =>
    courseEntries()
      .slice(0, HOME_COURSE_LIMIT)
      .map(({ course, kind }) => {
        const stats = courseStats(course);
        return {
          id: course.id,
          name: course.name,
          muscles: courseTargets(course),
          exerciseCount: stats.exerciseCount,
          minutes: stats.minutes,
          sessions: courseSessions(course.name),
          editable: kind === "saved",
          recent: relativeDay(course.lastUsedAt),
        };
      });

  const patchDraft = (update: (current: CourseDraftState) => CourseDraftState) => {
    courseDraft.update((current) => (current === null ? null : update(current)));
  };

  const setDraftExercises = (exercises: readonly SessionExercise[]) => {
    patchDraft((current) => ({ ...current, exercises }));
  };

  /** 输入框文本 → 数字（空串 / 非法输入 = 没填，不是 0）。 */
  const textToNumber = (text: string): number | null => {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const value = Number.parseFloat(trimmed);
    return Number.isFinite(value) ? value : null;
  };

  const openCourseEditor = (draft: CourseDraftState) => {
    courseDraft.set(draft);
    courseListOpen.set(false);
    courseLibraryOpen.set(false);
    courseLibrary.set({ query: "", part: "chest", muscle: null });
  };

  const newCourse = () => {
    openCourseEditor({
      id: newCourseId(courses()),
      isNew: true,
      name: uniqueCourseName("新课程", courses()),
      exercises: [],
      lastUsedAt: null,
      sourceItemId: null,
    });
  };

  const editCourse = (id: string) => {
    const saved = courses().find((course) => course.id === id);
    if (saved === undefined) {
      // 派生课程属于那条记录，改不了：另存一份新的再编（与「存为课程」同一条路）。
      const entry = courseEntries().find((item) => item.course.id === id);
      if (entry === undefined) {
        return;
      }
      openCourseEditor({
        id: newCourseId(courses()),
        isNew: true,
        name: uniqueCourseName(entry.course.name, courses()),
        exercises: sessionOfCourse(entry.course, courseLibraryRef),
        lastUsedAt: null,
        sourceItemId: entry.course.sourceItemId,
      });
      return;
    }
    openCourseEditor({
      id: saved.id,
      isNew: false,
      name: saved.name,
      exercises: sessionOfCourse(saved, courseLibraryRef),
      lastUsedAt: saved.lastUsedAt,
      sourceItemId: saved.sourceItemId,
    });
  };

  /* ───────────── 运动入口的托举容器过渡封装（motion.md §10） ───────────── */

  /** 「全部课程」全屏浮层：从被点入口展开。 */
  const openCourseListFromMorph = (origin?: MotionRect | null): void => {
    morphOpenOverlay(origin, () => courseListOpen.set(true), {
      preset: "component",
      sourceRadius: cardMorphRadius(),
    });
  };

  /** 「新建课程」编辑页：从被点入口展开。 */
  const openNewCourseFromMorph = (origin?: MotionRect | null): void => {
    morphOpenOverlay(origin, newCourse, { preset: "component", sourceRadius: 14 });
  };

  /** 「编辑课程」编辑页：从被点课程行展开。 */
  const openEditCourseFromMorph = (id: string, origin?: MotionRect | null): void => {
    morphOpenOverlay(origin, () => editCourse(id), {
      preset: "component",
      sourceRadius: cardMorphRadius(),
    });
  };

  /** 开始力量训练（自选动作）：自选页没有 origin 缩放，用托举容器从入口长成全屏。 */
  const openSessionFromMorph = (origin?: MotionRect | null): void => {
    if (isRunActive()) {
      openSession();
      return;
    }
    morphOpenOverlay(origin, openSession, { preset: "page", sourceRadius: cardMorphRadius() });
  };

  /** 开始户外跑步：从被点入口长成全屏 RunPage。 */
  const openRunFromMorph = (origin?: MotionRect | null): void => {
    if (!isRunActive() && (sessionMounted() || sessionMachine() !== null)) {
      openRun();
      return;
    }
    morphOpenOverlay(origin, openRun, { preset: "page", sourceRadius: cardMorphRadius() });
  };

  /** 历史统计里点某条跑步记录：从被点卡片展开跑步详情。 */
  const openRunDetailFromMorph = (summary: RunSummary, origin?: MotionRect | null): void => {
    morphOpenOverlay(origin, () => void openRunDetail(summary), {
      preset: "component",
      sourceRadius: 10,
    });
  };

  const saveCourseDraft = () => {
    const draft = courseDraft();
    if (draft === null) {
      return;
    }
    const course = courseOfDraft({
      id: draft.id,
      name: uniqueCourseName(draft.name, courses(), draft.isNew ? null : draft.id),
      exercises: draft.exercises,
      now: Date.now(),
      lastUsedAt: draft.lastUsedAt,
      sourceItemId: draft.sourceItemId,
    });
    if (!courseUsable(course)) {
      return;
    }
    storeCourses(upsertCourse(courses(), course));
    courseDraft.set(null);
    courseLibraryOpen.set(false);
    showToast(`已保存课程「${course.name}」`, "success");
    // 从记录页存过来就回健身主页看一眼（刚存下的那门课在「训练课程」里）；
    // 本来就在主页时什么也不做——`navigate` 对「同一个页面」的处理是窄屏回退到
    // 列表屏，那样刚存完课程反而会把人踢出主页。
    if (state().page !== "fitness") {
      navigate("fitness");
    }
  };

  const deleteCourse = (id: string) => {
    const target = courses().find((item) => item.id === id);
    storeCourses(removeCourse(courses(), id));
    showToast(target ? `已删除课程「${target.name}」` : "已删除课程", "success");
  };

  /** 记录 → 课程草稿：先打开编辑页，改名 / 改处方都来得及，再存。 */
  const saveRecordAsCourse = (itemId: string) => {
    const item = (agendaItems() ?? state().items).find((row) => row.id === itemId);
    const detail = item?.workoutExercises ?? [];
    if (item === undefined || detail.length === 0) {
      return;
    }
    const draft = courseOfRecord(
      { id: item.id, title: item.title, exercises: detail },
      Date.now(),
      recordCourseName(item.title),
      (exerciseName) => libraryEntryOf("", exerciseName)?.id ?? null,
    );
    openCourseEditor({
      id: newCourseId(courses()),
      isNew: true,
      // 记录名可能已经是一门课的名字：加序号，别顶掉用户那门课。
      name: uniqueCourseName(draft.name, courses()),
      exercises: sessionOfCourse(draft, courseLibraryRef),
      lastUsedAt: null,
      sourceItemId: item.id,
    });
  };

  /**
   * 点课程的播放键。
   *
   * 用户存的课程：整份处方开练（`sessionOfCourse` → `createSession`），并记下「最近
   * 使用」——首页那三门就是按它排的。从记录派生的一门没有自己的处方，直接走「照着
   * 这条记录再练一遍」；两条路最后都落进同一个训练状态机。
   */
  const playCourse = (id: string, origin: SessionOrigin | null) => {
    if (isRunActive()) {
      showToast("先结束当前跑步，再开始力量训练。", "warning");
      return;
    }
    const entry = courseEntries().find((item) => item.course.id === id);
    if (entry === undefined) {
      return;
    }
    // 从记录派生的那门没有自己的处方，只有「上次怎么练的」——走照着记录再练一遍。
    if (entry.kind === "record") {
      if (entry.course.sourceItemId !== null) {
        startSessionFromItem(entry.course.sourceItemId, origin);
      }
      return;
    }
    const exercises = sessionOfCourse(entry.course, courseLibraryRef);
    if (exercises.length === 0) {
      return;
    }
    sessionMachine.set(createSession(exercises, { title: entry.course.name }));
    sessionMounted.set(true);
    sessionCue.set(null);
    sessionLibrary.set({ query: "", part: "chest", muscle: null });
    update((current) => ({ ...current, sessionOrigin: origin, sessionPage: "status" }));
    // 预设不在用户课程表里，`touchCourse` 对它没有意义；只有自己存的课才记「最近使用」。
    if (entry.kind === "saved") {
      storeCourses(touchCourse(courses(), entry.course.id, Date.now()));
    }
    beginHeartRate();
    void loadAdvice(exercises[0]?.name ?? "");
  };

  const toggleCourseExercise = (id: string) => {
    const exercise = sessionExerciseFromLibrary(id);
    if (exercise === null) {
      return;
    }
    patchDraft((current) => ({
      ...current,
      exercises: addCourseExercise(current.exercises, exercise),
    }));
  };

  /** 课程编辑页里的动作库（与训练浮层各一份筛选状态）。 */
  const courseLibraryView = () =>
    buildLibraryProps({
      query: courseLibrary().query,
      part: courseLibrary().part,
      muscle: courseLibrary().muscle,
      chosen: courseDraft()?.exercises ?? [],
      locked: true,
      context: "course",
      mediaReady: exerciseMediaReady(),
      onQueryChange: (query) => courseLibrary.update((current) => ({ ...current, query })),
      onSelectPart: (part) =>
        courseLibrary.update((current) => ({ ...current, part, muscle: null })),
      onSelectMuscle: (muscle) => courseLibrary.update((current) => ({ ...current, muscle })),
      onToggle: toggleCourseExercise,
      onPrimary: () => courseLibraryOpen.set(false),
    });

  const courseEditorView = (): CourseEditorView => {
    const draft = courseDraft();
    const exercises = draft?.exercises ?? [];
    const stats = courseStats(
      courseOfDraft({ id: "draft", name: draft?.name ?? "", exercises, now: 0 }),
    );
    return {
      narrow: narrow(),
      heading: draft?.isNew === false ? "编辑课程" : "新建课程",
      edit: {
        narrow: narrow(),
        title: draft?.name ?? "",
        stats: [
          { label: "动作", value: String(stats.exerciseCount) },
          { label: "组", value: String(stats.setCount) },
          { label: "约分钟", value: String(stats.minutes) },
        ],
        mediaReady: exerciseMediaReady(),
        exercises: pendingEditRows(exercises),
        onTitleChange: (title) => patchDraft((current) => ({ ...current, name: title })),
        onWeightChange: (exerciseIndex, setIndex, text) =>
          setDraftExercises(
            draftSetWeight(exercises, exerciseIndex, setIndex, textToNumber(text)),
          ),
        onRepsChange: (exerciseIndex, setIndex, text) =>
          setDraftExercises(draftSetReps(exercises, exerciseIndex, setIndex, textToNumber(text))),
        onSetKind: (exerciseIndex, setIndex, kind) =>
          setDraftExercises(draftSetKind(exercises, exerciseIndex, setIndex, kind)),
        onAddSet: (exerciseIndex) =>
          setDraftExercises(draftAddSet(exercises, exerciseIndex, MAX_SETS_PER_EXERCISE)),
        onMove: (from, to) => setDraftExercises(draftMove(exercises, from, to)),
        onRemoveExercise: (exerciseIndex) =>
          setDraftExercises(removeCourseExercise(exercises, exerciseIndex)),
      },
      libraryOpen: courseLibraryOpen(),
      library: courseLibraryView,
      canSave: draft !== null && draft.name.trim().length > 0 && exercises.length > 0,
      saveLabel: draft?.isNew === false ? "保存" : "存为课程",
      onSave: saveCourseDraft,
      onCancel: () => {
        courseDraft.set(null);
        courseLibraryOpen.set(false);
      },
      onOpenLibrary: () => courseLibraryOpen.set(true),
      onCloseLibrary: () => courseLibraryOpen.set(false),
    };
  };

  const courseListView = (): CourseListView => ({
    narrow: narrow(),
    rows: courseEntries().map(({ course, kind }) => {
      const stats = courseStats(course);
      return {
        id: course.id,
        name: course.name,
        meta: `${stats.exerciseCount} 个动作 · ${stats.setCount} 组 · 约 ${stats.minutes} 分钟`,
        hint:
          kind === "preset"
            ? "系统预设 · 只读，可整份开练"
            : kind === "record"
              ? `${relativeDay(course.lastUsedAt)} · 来自记录`
              : relativeDay(course.lastUsedAt),
        // 预设给「编辑」：打开的是副本（`editCourse` 里对非 saved 的处理），
        // 存下来就成了一门自己的课，与从记录另存是同一条路。
        editable: kind !== "record",
        // 预设是产品自带的内容，删不掉：删了下次启动又回来，不如不给入口。
        deletable: kind === "saved",
        playable: courseUsable(course),
      };
    }),
    emptyHint: "还没有课程。点右上角「新建」，或到一条训练记录里点「存为课程」。",
    onClose: () => courseListOpen.set(false),
    onCreate: newCourse,
    onPlay: (id) => playCourse(id, null),
    onEdit: editCourse,
    onDelete: deleteCourse,
  });

  /** 课程浮层：编辑页优先于列表（列表里点「新建」要能顶上来）。 */
  const courseOverlay = () => {
    if (courseEditorOpen()) {
      return (
        <CourseEditorPage
          view={courseEditorView}
          opacity={overlayMorphOpacity}
          clipPath={overlayMorphClip}
        />
      );
    }
    if (courseListOpen()) {
      return (
        <CourseListPage
          view={courseListView}
          opacity={overlayMorphOpacity}
          clipPath={overlayMorphClip}
        />
      );
    }
    return null;
  };

  /**
   * 动作库里的加号。   *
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
    if (isRunActive()) {
      showToast("先结束当前跑步，再开始力量训练。", "warning");
      return;
    }
    sessionMachine.set(
      createSession(sessionExercisesFromLibrary(state().sessionChosen), { title: "自选训练" }),
    );
    sessionLibrary.set({ query: "", part: "chest", muscle: null });
    update((current) => ({
      ...current,
      sessionOrigin: null,
      sessionPage: "status",
    }));
    sessionMounted.set(true);
    sessionCue.set(null);
    beginHeartRate();
    const first = sessionMachine()?.exercises[0]?.name;
    if (first !== undefined) {
      void loadAdvice(first);
    }
  };

  /** 收起：只把浮层藏起来，状态机继续走（全局悬浮窗与健身页恢复胶囊都能回到场上）。 */
  const leaveSession = () => {
    sessionMounted.set(false);
    sessionCue.set(null);
    update((current) =>
      current.sessionOrigin === null ? current : { ...current, sessionOrigin: null },
    );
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
    if (!api) {
      return;
    }
    try {
      const response = await api.requestAdvice({
        exercises: [],
        targets: {},
        history: buildHistory(),
      });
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
            mev: group.mev ?? null,
            mav: group.mav ?? null,
            mrv: group.mrv ?? null,
          })),
        },
      }));
    } catch (error) {
      console.warn("肌肉热力图获取失败：", error);
    }
  }

  /**
   * 动作名 → 动作库英文 target，供服务端定主攻肌群。
   *
   * 「器械推肩」这类 v2 口语名解析不到肌群，就靠这一步落到 `delts`；
   * 顺带也覆盖了库里 1324 条动作的标准名。
   */
  const buildTargets = (names: readonly string[]): Record<string, string> => {
    if (TARGET_BY_NAME.size === 0) {
      for (const entry of EXERCISE_LIBRARY) {
        TARGET_BY_NAME.set(entry.name, entry.target);
        TARGET_BY_NAME.set(entry.name_en, entry.target);
      }
    }
    const map: Record<string, string> = {};
    for (const name of names) {
      const target = TARGET_BY_NAME.get(name);
      if (target !== undefined) {
        map[name] = target;
      }
    }
    return map;
  };

  const buildHistory = () => {
    const history: {
      date: string;
      name: string;
      weight_kg: number | null;
      reps: number | null;
      workout_id: number;
      load_basis: string | null;
      unilateral: boolean | null;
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
            load_basis: set.load_basis ?? null,
            unilateral: set.unilateral ?? null,
          });
        }
      }
    }
    return history;
  };

  /** 取某个动作的重量建议（服务端算，壳只显示）。 */
  const loadAdvice = async (name: string) => {
    const api = createHostApi();
    if (!api || name.length === 0) {
      return;
    }
    if (state().sessionAdvice?.name === name) {
      return;
    }
    try {
      const history = buildHistory();
      // 历史里的动作名也要带 target：外推的**候选**必须是能解析到肌群的动作，
      // 否则「库里查得到、名字猜不到」的历史动作会被漏掉。
      const response = await api.requestAdvice({
        exercises: [name],
        targets: buildTargets([name, ...history.map((row) => row.name)]),
        history,
      });
      const first = response.per_exercise?.[0];
      if (first === undefined) {
        return;
      }
      // 建议必须真的变成重量，而不只是显示在卡片上。
      const machine = sessionMachine();
      if (machine !== null && currentExercise(machine)?.name === name) {
        const applied = applyAdviceWeight(machine, first.suggested_weight ?? null);
        if (applied !== machine) {
          sessionMachine.set(applied);
        }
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
          confidence:
            first.confidence === "transferred"
              ? ("transferred" as const)
              : first.confidence === "measured"
                ? ("measured" as const)
                : ("first" as const),
          transferFrom: first.transfer_from ?? null,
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
      // 一组都没完成：不写训练，也不留半场心率（它没有可解释的训练对象）。
      await heartRecorder.discard();
      heartSamples.set([]);
      heartBpm.set(null);
      heartSummary.set(null);
      heartStatus.set(heartRecorder.status());
      return;
    }
    const api = createHostApi();
    if (!api) {
      // 没有宿主就没有训练结果可写：心率样本也不该跨场累积。
      await heartRecorder.discard();
      heartStatus.set(heartRecorder.status());
      return;
    }

    // 按动作分组，保持计划里的顺序；只存**做完的**组：跳过的组不该出现在历史里。
    const exercises = machine.exercises
      .map((exercise, index) => {
        // 存下「这个数字怎么读」：杠铃 40 是含杠总重，哑铃 20 是每只。
        // 不存的话，容量会把每只 20 当成总重 20 少算一倍。
        const setup = loadSetupFor(machine, index);
        return {
          name: exercise.name,
          sets: exercise.sets
            .filter((set) => set.done && !set.skipped)
            .map((set) => ({
              weight_kg: set.weightKg,
              reps: set.reps,
              warmup: set.kind === "warmup",
              load_basis: setup.basis,
              unilateral: setup.unilateral,
            })),
        };
      })
      .filter((exercise) => exercise.sets.length > 0);

    const first = machine.exercises[0]?.name ?? "训练";
    // 用**实际练过的**动作数，不是计划里的动作数：计划 9 个只做了 1 个，
    // 标题写「等 9 个动作」会让历史记录说谎。
    const generated = exercises.length <= 1 ? first : `${first} 等 ${exercises.length} 个动作`;
    // 编辑页改过标题就尊重用户的写法；留空才退回生成的那句。
    const title = machine.title.trim().length > 0 ? machine.title.trim() : generated;
    const endedAt = Date.now();
    // 摘要先算：它要跟着训练结果一起提交，服务端不接受「先写训练、再补心率」
    // 的两步写入（补写会多一条事件，还会让两次写入的 revision 互相打架）。
    const hrSummary = heartRecorder.currentSummary();
    try {
      const saved = await api.saveAgendaItem(
        {
          title,
          status: "completed",
          priority: "normal",
          all_day: false,
          start_at_utc: machine.startedAt,
          end_at_utc: Math.max(endedAt, machine.startedAt + 60_000),
          source_plugin: "rein.fitness",
          source_entity_id: `app:session:${machine.startedAt}`,
          workout: {
            exercises,
            ...(hrSummary === null ? {} : { heart_rate: toHeartRatePayload(hrSummary) }),
          },
        },
        // 幂等键绑定开场时刻：重复点「结束」不会写出两条训练。
        // **必须是 `op_<uuid>`**：服务端会按格式拒绝其它形状（PROTOCOL_INVALID_FRAME），
        // 而且这个错误只出现在控制台，界面看不出失败。
        sessionOpId(machine.startedAt),
      );
      // 样本落盘并把这一场并入历史；`item_id` 让「训练结果 ↔ 心率」直接对上。
      const savedHeartRate = await heartRecorder.finish(saved.item_id);
      heartSamples.set([]);
      heartBpm.set(null);
      heartSummary.set(savedHeartRate?.summary ?? hrSummary);
      heartStatus.set(heartRecorder.status());
      setAgendaRows(await fetchAllAgendaRows(api));
      // 刚练完，热力图必须立刻变——否则用户看到的是上一次的状态。
      void loadHeatmap();
    } catch (error) {
      // 训练没写成功，但心率样本仍要落盘：用户重试时至少还能看到那一场的曲线。
      const savedHeartRate = await heartRecorder.finish(null);
      heartSamples.set([]);
      heartBpm.set(null);
      heartSummary.set(savedHeartRate?.summary ?? hrSummary);
      heartStatus.set(heartRecorder.status());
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
    sessionCue.set(null);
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
    // 触感与提示都由同一次状态转换驱动：tick（休息自然归零）与按钮操作都经过这里，
    // 所以收起成悬浮窗 / 在别的页面时休息结束照样会震。
    const haptic = hapticForTransition(current, next, action.type);
    if (haptic !== null) {
      playHaptic(haptic);
    }
    const cue = cueForTransition(current, next, action.type);
    if (cue !== null && sessionMounted()) {
      sessionCueSeq += 1;
      sessionCue.set({ ...cue, id: sessionCueSeq });
    } else if (action.type !== "tick") {
      // 用户的任何操作都收起还在播的提示；tick 不清，否则休息结束的提示只活一秒。
      sessionCue.set(null);
    }
    if (next.phase === "done" && current.phase !== "done") {
      const anyDone = next.exercises.some((exercise) =>
        exercise.sets.some((set) => set.done),
      );
      if (anyDone) {
        // **做完最后一组就保存**：这一步不做的话，用户练完整场直接回到选动作页，
        // 数据一句不留。保存后回健身页，新记录就在「最近训练」最上面。
        sessionMachine.set(null);
        sessionMounted.set(false);
        sessionCue.set(null);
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
    // 收起期间过期 / 已经播过的提示不重播。
    sessionCue.set(null);
  };

  /**
   * 服务端实体 ID 的形状：`ent_<uuid>` 或裸 UUID。
   *
   * 演示数据用的是可读 id（`algo-focus`），原样回传会让服务端 400（字段是 `EntityId`）。
   * 与其让一次「改备注」因为一个关联 id 失败，不如只在形状正确时才带上它。
   */
  const entityIdLike = (raw: string | undefined): string | null =>
    raw !== undefined &&
    /^(ent_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
      ? raw
      : null;

  /**
   * 投影行 → 写请求体。
   *
   * 服务端是 PATCH 语义（没给的字段保留旧值），但这里仍然把**已知字段全部带上**：
   * 内存后端与部分测试桩会退化成整体替换（见 `apps/server/tests/agenda_patch.rs` 的说明），
   * 少带一个字段就等于「切一下完成状态把教室、附件、打卡清空」。
   */
  const agendaWriteBody = (row: ReturnType<typeof agendaRows>[number]) => {
    const allDay = row.allDay === true;
    const dateKey = demo.dateKeyForOffset(row.day);
    return {
      item_id: row.id,
      title: row.title,
      start_at_utc: minuteAt(dateKey, allDay ? 0 : row.start),
      end_at_utc: minuteAt(dateKey, allDay ? 1440 : row.end),
      all_day: allDay,
      status: row.status,
      priority: row.priority ?? "normal",
      note: row.note ?? null,
      source_plugin: row.source,
      // 绑定三段原样带回：改插件投影时丢了它们，服务端会派生新的来源实体。
      source_entity_id: row.entityId ?? null,
      action_route: row.route ?? null,
      recurrence: row.recurrence ?? null,
      series_id: row.seriesId ?? null,
      location: row.location ?? null,
      attachments: (row.attachments ?? []).map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        uri: attachment.uri,
        mime: attachment.mime ?? null,
        size_bytes: attachment.sizeBytes ?? null,
      })),
      check_in:
        row.checkIn === undefined
          ? null
          : {
              count: row.checkIn.done,
              need: row.checkIn.need,
              last_completed_at: row.checkIn.lastAtMs ?? null,
            },
      // 插槽属于来源插件；壳回写时把读到的原样带回，不在编辑里改它。
      detail: row.detail ?? null,
      related_item_id: entityIdLike(row.relatedItemId),
    };
  };

  /**
   * 切换「完成 / 未完成」。
   *
   * v3 在 2026-12-11 之前没有「已完成」状态，v2 里勾掉的待办只能显示成
   * 「已取消」——用户看到做完的事被取消。现在领域层有 `AgendaStatus::Completed`，
   * 这里把它暴露成一个可点的操作。
   */
  const toggleAgendaDone = async (itemId: string) => {
    const row = agendaRows().find((candidate) => candidate.id === itemId);
    if (!row) {
      return;
    }
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法修改");
      return;
    }
    const nextStatus = row.status === "completed" ? "confirmed" : "completed";
    try {
      await api.saveAgendaItem({ ...agendaWriteBody(row), status: nextStatus });
      setAgendaRows(await fetchAllAgendaRows(api));
      showAgendaNotice(nextStatus === "completed" ? "已标记完成" : "已取消完成");
    } catch (error) {
      // 面板还开着：把失败原因显示在里面，而不是只留在控制台里。
      agendaSheetError.set(`修改失败：${String(error)}`);
      console.log(`切换完成状态失败：${String(error)}`);
    }
  };

  /**
   * 打卡一次。
   *
   * 只动 `check_in.count / last_completed_at`，其余字段原样回写。打卡事实归用户，
   * 来源插件（课表、v2 迁入）只提供「这条日程可以打卡」与目标次数。
   */
  const checkInAgendaItem = async (itemId: string) => {
    const row = agendaRows().find((candidate) => candidate.id === itemId);
    if (!row || row.checkIn === undefined) {
      return;
    }
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法打卡");
      return;
    }
    try {
      await api.saveAgendaItem({
        ...agendaWriteBody(row),
        check_in: {
          count: row.checkIn.done + 1,
          need: Math.max(1, row.checkIn.need),
          last_completed_at: Date.now(),
        },
      });
      setAgendaRows(await fetchAllAgendaRows(api));
      showAgendaNotice(
        row.checkIn.done + 1 >= row.checkIn.need ? "已打卡 · 达成目标" : "已打卡",
      );
    } catch (error) {
      agendaSheetError.set(`打卡失败：${String(error)}`);
      console.log(`打卡失败：${String(error)}`);
    }
  };

  /**
   * 打开来源。
   *
   * 两种地址，两条路径，不要混：
   * - 绝对 URL（附件、插件的外部页面）：交给系统 `openUrl`，失败时把地址说出来；
   * - 应用内路由（`/timetable/course/42`）：交给壳的路由表，能不能进由 `parseRoute` 决定。
   *
   * 壳不猜「课表插件的课程详情页长什么样」：插件没给路由就明说，而不是假装跳成功了。
   */
  const openAgendaSource = (route: string | undefined, label: string) => {
    const target = route?.trim();
    if (target === undefined || target.length === 0) {
      showAgendaNotice(`${label} 没有提供可打开的页面`);
      return;
    }
    if (/^(https?|mailto|tel):/i.test(target)) {
      void openUrl(target)
        .then((result) => {
          if (!result.opened) showAgendaNotice(`没有能打开「${label}」的应用`);
        })
        .catch(() => showAgendaNotice(`无法打开「${label}」：${target}`));
      return;
    }
    const location = parseRoute(target);
    if (location.name === "not-found") {
      // 插件自己的页面可能还没注册进壳的路由表；这时不要假装跳成功。
      showAgendaNotice(`「${label}」的页面暂不可用：${target}`);
      return;
    }
    if (location.name === "timetable") {
      router.push(location.path);
      return;
    }
    navigate(pageForRoute(location));
  };

  /** 查看模式下的条目（标签已翻译）；null = 没有草稿，或条目已经不在了。 */
  const agendaSheetItem = computed(() => {
    const draft = agendaSheet();
    if (draft === null || draft.itemId === null) return null;
    return (
      demo.toAgendaSheetItem({ ...state(), items: agendaRows() }, draft.itemId, draft.dateKey) ?? null
    );
  });

  /**
   * 日程详情面板。只创建一次：元素若跟着 App 的重跑重建，面板里的输入框会被反复
   * 卸载重建，光标与输入法状态跟着丢。草稿走访问器传进去。
   */
  const agendaSheetOverlay = (
    <AgendaItemSheet
      draft={agendaSheet}
      item={agendaSheetItem}
      narrow={narrow}
      todayKey={() => demo.todayKey()}
      error={agendaSheetError}
      onChange={patchAgendaDraft}
      onEdit={() => patchAgendaDraft({ mode: "edit" })}
      onCancelEdit={() => {
        // 取消编辑：已有的条目回到「看」（草稿重新按保存值填一遍），新建的直接关掉。
        const draft = agendaSheet();
        if (draft !== null && draft.itemId !== null) openAgendaItem(draft.itemId, draft.dateKey);
        else closeAgendaSheet();
      }}
      onClose={closeAgendaSheet}
      onSave={() => void saveAgendaDraft()}
      onDelete={() => {
        const itemId = agendaSheet()?.itemId;
        if (itemId !== null && itemId !== undefined) confirmDeleteAgendaItem(itemId);
      }}
      onToggleDone={() => {
        const itemId = agendaSheet()?.itemId;
        if (itemId !== null && itemId !== undefined) void toggleAgendaDone(itemId);
      }}
      onAccept={() => {
        const itemId = agendaSheet()?.itemId;
        if (itemId !== null && itemId !== undefined) void acceptAgendaProposal(itemId);
      }}
      onCheckIn={() => {
        const itemId = agendaSheet()?.itemId;
        if (itemId !== null && itemId !== undefined) void checkInAgendaItem(itemId);
      }}
      onOpenSource={openAgendaSource}
    />
  );

  /** 全局底部胶囊提示层：同步结果、保存删除反馈、专注提醒统一由这里悬浮弹出。 */
  /** 结束 / 放弃确认：挂在根层，盖住导航与浮窗；打开前已由 requestTimer* 暂停计时。 */
  const timerConfirmOverlay = () => {
    const dialog = timerDialog();
    if (dialog === null) return null;
    return (
      <FocusConfirmDialog
        open
        kind={dialog.kind}
        title={dialog.title}
        body={dialog.body}
        note={dialog.note}
        confirmLabel={dialog.confirmLabel}
        cancelLabel={dialog.cancelLabel}
        busy={timerDialogBusy()}
        onConfirm={() => void confirmTimerDialog()}
        onCancel={() => void cancelTimerDialog()}
      />
    );
  };

  /** 沉浸层挂在根层：盖住底部导航与浮窗，层级严格高于页面和跨页胶囊。 */
  const focusImmersiveOverlay = () => {
    if (immersiveLevel() === 0) return null;
    const timerPage = pageProps().timer;
    const snap = timerSnapshot() ?? state().timer;
    const plan = snap.plan ?? null;
    const rounds = plan?.rounds ?? [];
    const round = plan === null ? undefined : rounds[plan.index];
    const inBreak = snap.mode === "short_break" || snap.mode === "long_break";
    const nextRound = inBreak && plan !== null ? rounds[plan.index + 1] : undefined;
    const nextLabel =
      snap.mode === "count_up"
        ? "不限时 · 由你结束"
        : snap.status === "idle"
          ? null
          : inBreak
            ? nextRound !== undefined
              ? `下一颗 · ${Math.max(1, Math.round(nextRound.focusMs / 60_000))} 分钟`
              : "休息后这份计划结束"
            : round !== undefined && round.breakAfterMs !== null && round.breakAfterMs > 0
              ? `下一段 · ${Math.max(1, Math.round(round.breakAfterMs / 60_000))} 分钟${round.longBreak ? "长休" : "短休"}`
              : "这一颗后结束本次计划";
    const total = phaseTotalOf(snap);
    const progress =
      total > 0 && snap.status !== "idle"
        ? snap.mode === "count_up"
          ? (Math.max(0, snap.remainingMs) % total) / total
          : Math.max(0, Math.min(1, (total - Math.max(0, snap.remainingMs)) / total))
        : 0;
    const taskTitle =
      snap.mode === "count_up"
        ? "自由专注"
        : inBreak
          ? snap.mode === "long_break"
            ? "好好休息一会儿"
            : "离开一下屏幕"
          : timerPage.plan?.chosenTitle ?? timerPage.plan?.nextTitle ?? "专注这一刻";
    return (
      <FocusImmersive
        open={immersiveLevel() !== 0}
        level={immersiveLevel() === 2 ? 2 : 1}
        narrow={narrow()}
        modeLabel={timerPage.modeLabel}
        caption={timerPage.caption ?? timerPage.modeLabel}
        reading={
          snap.mode === "count_up" ? countUpReading(snap.remainingMs) : formatRemainingMs(snap.remainingMs)
        }
        status={snap.status}
        nextLabel={nextLabel}
        forced={forcedMode()}
        forcedSupported={true}
        phase={snap.mode}
        taskTitle={taskTitle}
        hint={timerPage.hint ?? null}
        progress={progress}
        onExit={() => immersiveLevel.set(0)}
        onLevel={(level) => immersiveLevel.set(level)}
        onForced={(forced) => setForcedMode(forced)}
        onCommand={handleTimerPageCommand}
      />
    );
  };

  const appToastOverlay = () => {
    const isNarrow = narrow();
    const s = state();
    const dockEnabled = demo.demoDock(s, managedPlugins()).enabled;
    const showList = leftPane() !== "none" && s.page !== "ai";
    const leftInset =
      (s.railCollapsed ? METRICS.railCollapsedW : METRICS.railW) + (showList ? METRICS.listW : 0);
    const hasBottomBar =
      isNarrow &&
      s.pane === "content" &&
      !s.mobileSearchOpen &&
      !s.moreOpen &&
      !sessionMounted() &&
      !runMounted() &&
      (s.page === "agenda" || s.page === "fitness-stats" || s.page === "timetable");
    const hasTaskFloat = taskFloatVisible() && !s.moreOpen;
    const kb = keyboardLift();
    const bottomOffset = isNarrow
      ? kb > 0
        ? kb + 14
        : METRICS.tabBarH +
          homeBarSlot() +
          (dockEnabled ? METRICS.composerDockHNarrow : 14) +
          (hasBottomBar ? METRICS.periodBarH + 8 : 0) +
          (hasTaskFloat ? METRICS.taskFloatH + FLOAT_STACK_GAP : 0)
      : (dockEnabled ? 84 : 28) +
        (hasTaskFloat && kb === 0 ? METRICS.taskFloatH + FLOAT_STACK_GAP : 0) +
        homeBarSlot();

    return (
      <ToastOverlay
        toast={appToast()}
        narrow={isNarrow}
        leftInset={leftInset}
        bottomOffset={bottomOffset}
        onDismiss={dismissToast}
      />
    );
  };

  // 导出本账号数据。
  //
  // 文件落在「应用数据目录」——`fs/promises` 的默认写根，不需要额外 capability。
  // 单文件上限 8 MiB：超过时 writeFile 会抛 RangeError，这里把错误原样报给用户，
  // 而不是截断后假装成功（半份备份比失败更糟）。
  const exportData = async () => {
    const api = createHostApi();
    if (!api) {
      settingsDataNotice.set({ ok: false, text: "未连接宿主，无法导出账号数据" });
      return;
    }
    settingsDataNotice.set(null);
    try {
      const text = await api.exportAccount();
      const { writeFile } = await import("fs/promises");
      await writeFile("rein-export.ndjson", text);
      const lines = text.trim().length === 0 ? 0 : text.trim().split("\n").length;
      const msg = `导出成功：已写入应用数据目录 rein-export.ndjson（${lines} 条记录，${text.length} 字节）`;
      settingsDataNotice.set({ ok: true, text: msg });
      console.log(msg);
    } catch (error) {
      const msg = `导出失败：${String(error)}`;
      settingsDataNotice.set({ ok: false, text: msg });
      console.log(msg);
    }
  };

  // 删除本账号的全部业务数据。不可逆，所以走两段式确认（见 `DemoState::pendingWipe`）。
  const deleteAccountData = async () => {
    const api = createHostApi();
    if (!api) {
      settingsDataNotice.set({ ok: false, text: "未连接宿主，无法删除账号数据" });
      return;
    }
    settingsDataNotice.set(null);
    try {
      const result = await api.deleteAccount();
      const msg = `账号数据已删除：清理事件 ${String(result.events)} 条、会话 ${String(result.conversations)} 个`;
      settingsDataNotice.set({ ok: true, text: msg });
      console.log(msg);
      setAgendaRows([]);
      aiMessages.set([]);
      aiConversations.set([]);
      aiConversation = null;
      update((current) => ({ ...current, pendingWipe: false, selAgenda: null }));
      void refreshSettings();
    } catch (error) {
      const msg = `删除账号失败：${String(error)}`;
      settingsDataNotice.set({ ok: false, text: msg });
      console.log(msg);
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

  /** 从服务端刷新插件列表（失败时保留当前视图，不把用户正在看的内容清掉）。 */
  const refreshPlugins = async () => {
    const api = createHostApi();
    if (!api) return;
    try {
      const res = await api.listPlugins("windows");
      const next = sanitizeManagedPlugins(res.plugins);
      // 服务端返回了非空列表却没有任何合法插件：多半是协议不兼容，保留当前可用视图，
      // 不要让导航栏与插件页突然清空。
      if (res.plugins.length > 0 && next.length === 0) {
        console.warn("插件列表格式异常：已忽略本次结果并保留当前视图");
        return;
      }
      if (JSON.stringify(next) !== JSON.stringify(managedPlugins())) {
        managedPlugins.set(next);
      }
      if (res.config_path !== pluginConfigPath()) {
        pluginConfigPath.set(res.config_path);
      }
    } catch (error) {
      console.log(`读取插件列表失败：${String(error)}`);
    }
  };

  /** 将服务端返回的单个插件快照合并进列表（畸形对象直接忽略，不污染当前列表）。 */
  const upsertManagedPlugin = (updated: ManagedPlugin) => {
    const safe = sanitizeManagedPlugin(updated);
    if (safe === null) return;
    managedPlugins.update((list) => {
      const exists = list.some((p) => p.id === safe.id);
      return exists ? list.map((p) => (p.id === safe.id ? safe : p)) : [...list, safe];
    });
  };

  const handleTogglePluginState = async (pluginId: string, key: "enabled" | "entitled") => {
    const current = managedPlugins().find((p) => p.id === pluginId);
    if (!current) return;
    const nextValue = key === "enabled" ? !current.states.enabled : !current.states.entitled;
    const patch = key === "enabled" ? { enabled: nextValue } : { entitled: nextValue };
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      const res = await api.patchPlugin(pluginId, patch, "windows");
      upsertManagedPlugin(res.plugin);
      const suffix = hostConnected() ? "并同步" : "（已保存至本机）";
      pluginNotice.set({
        ok: true,
        text: `${res.plugin.name}：${key === "enabled" ? (nextValue ? `已启用${suffix}` : `已停用${suffix}`) : nextValue ? "已授予账号授权" : "已撤销账号授权"}`,
      });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `操作失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleTogglePluginCapability = async (
    pluginId: string,
    capability: string,
    granted: boolean,
  ) => {
    const patch = { capabilities: { [capability]: granted } };
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      const res = await api.patchPlugin(pluginId, patch, "windows");
      upsertManagedPlugin(res.plugin);
      pluginNotice.set({
        ok: true,
        text: `${res.plugin.name} 的能力 ${capability} ${granted ? "已授予" : "已撤销"}`,
      });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `更新能力失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleRevokeAllPluginCapabilities = async (pluginId: string) => {
    const patch = { revoke_all_capabilities: true };
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      const res = await api.patchPlugin(pluginId, patch, "windows");
      upsertManagedPlugin(res.plugin);
      pluginNotice.set({ ok: true, text: `已撤销 ${res.plugin.name} 的全部能力授权` });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `撤销失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleUpdatePluginConfig = async (pluginId: string, key: string, value: unknown) => {
    const patch = { config: { [key]: value } };
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      const res = await api.patchPlugin(pluginId, patch, "windows");
      upsertManagedPlugin(res.plugin);
      pluginNotice.set({ ok: true, text: `已保存 ${res.plugin.name} 的配置并实时生效` });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `保存配置失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleTestPluginHostApi = async (pluginId: string, apiName: string) => {
    const stamp = formatClock(Date.now());
    const api = createHostApi();
    try {
      const res = await api.testPluginHostApi(pluginId, apiName, "windows");
      const icon = res.allowed ? "✓" : "✕";
      const line = `[${stamp}] ${icon} ${res.api_name} → ${res.code} · ${res.message}`;
      pluginHostApiLog.update((prev) => (prev ? `${line}\n${prev}` : line).split("\n").slice(0, 8).join("\n"));
    } catch (error) {
      const line = `[${stamp}] ✕ ${apiName} → 请求失败：${String(error)}`;
      pluginHostApiLog.update((prev) => (prev ? `${line}\n${prev}` : line).split("\n").slice(0, 8).join("\n"));
    }
  };

  const handleInstallPlugin = async (input: InstallPluginRequestDto) => {
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      const res = await api.installPlugin(input, "windows");
      upsertManagedPlugin(res.plugin);
      pluginInstallOpen.set(false);
      update((s) => ({ ...s, selPlugin: res.plugin.id, pane: "content" }));
      pluginNotice.set({ ok: true, text: `已安装并挂载扩展插件「${res.plugin.name}」` });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `安装失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleUninstallPlugin = async (pluginId: string) => {
    const api = createHostApi();
    pluginBusy.set(true);
    try {
      await api.uninstallPlugin(pluginId);
      const next = managedPlugins().filter((p) => p.id !== pluginId);
      managedPlugins.set(next);
      update((s) => ({ ...s, selPlugin: next[0]?.id ?? "" }));
      pluginNotice.set({ ok: true, text: `已卸载扩展插件 ${pluginId}` });
    } catch (error) {
      pluginNotice.set({ ok: false, text: `卸载失败：${String(error)}` });
    } finally {
      pluginBusy.set(false);
    }
  };

  const handleNavigatePluginRoute = (route: string) => {
    const targetPage = pageIdForPluginRoute(route, managedPlugins());
    if (targetPage) {
      navigate(targetPage);
    }
  };

  /** 日程行的唯一写入口：顺带刷新来源插件列表，避免两处数据漂移。 */
  const setAgendaRows = (rows: readonly DemoItem[]) => {
    agendaItems.set(rows);
    plugins.set(derivePlugins(rows));
    if (!isServerBackend()) {
      // 只要摘要计数：用核心快照 + 轨迹轻量提示，别为「待同步」把轨迹 sidecar 解析一遍
      // （这个入口在启动读日程时就会被调用，用完整快照会让延迟加载的轨迹在首屏前被解析）。
      void refreshLocalPending(true);
    }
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
      // 第一页不带 `limit`（保持 URL 形状与旧服务端 / 测试桩兼容），后续页放大到
      // 500 条（服务端上限）：500 条的库从 3 次往返降到 2 次，服务端快照折叠也减半。
      const snapshot = await api.listAgenda(
        undefined,
        undefined,
        offset,
        offset > 0 ? 500 : undefined,
      );
      all.push(...snapshot.items);
      if (!snapshot.has_more || snapshot.items.length === 0) {
        break;
      }
      offset += snapshot.items.length;
    }
    return toAgendaRows(all, new Date());
  };

  /* ── 课表持久化、教务同步与自动日程投影 ── */

  const timetableActiveSemester = () => activeSemesterOf(timetableDoc());
  const timetableActiveCourses = () => {
    const doc = timetableDoc();
    const semId = doc.activeSemesterId;
    return semId ? doc.courses.filter((c) => c.semesterId === semId) : doc.courses;
  };
  const timetableActiveExams = () => {
    const doc = timetableDoc();
    const semId = doc.activeSemesterId;
    return semId ? doc.exams.filter((e) => e.semesterId === semId) : doc.exams;
  };

  const persistTimetableDoc = async (next: TimetableDocument): Promise<void> => {
    timetableDoc.set(next);
    try {
      await Storage.setItem(TIMETABLE_STORE_KEY, serializeTimetableDocument(next));
    } catch (error) {
      console.warn("课表保存失败：", error);
    }
  };

  const projectTimetableIfNeeded = async (
    doc: TimetableDocument,
    force = false,
  ): Promise<{ written: number; removed: number; total: number } | null> => {
    if (!force && !doc.autoProjectToAgenda) return null;
    try {
      const api = createHostApi();
      const report = await projectTimetableToAgenda({
        doc,
        api,
        localStore: isServerBackend() ? undefined : localStoreInstance(),
        isLocalBackend: !isServerBackend(),
      });
      setAgendaRows(await fetchAllAgendaRows(api));
      void refreshFocusPlanQuietly(api);
      return {
        written: report.written,
        removed: report.removed,
        total: report.totalTargets,
      };
    } catch (error) {
      console.warn("课表投影到日程失败：", error);
      return null;
    }
  };

  const handleTimetableRefreshCaptcha = async (systemKind: string, baseUrl: string) => {
    try {
      const adapter = createAcademicAdapter({ systemKind, baseUrl });
      const dataUrl = await adapter.fetchCaptcha();
      timetableCaptchaDataUrl.set(dataUrl || null);
    } catch (error) {
      timetableLoginError.set(`获取验证码失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleTimetableLoginSubmit = async (payload: TimetableLoginSubmitPayload) => {
    if (timetableSyncing()) return;
    timetableSyncing.set(true);
    timetableLoginError.set(null);
    timetableProgress.set("正在连接教务系统…");
    try {
      const result = await syncAcademicSystem({
        systemKind: payload.systemKind,
        baseUrl: payload.baseUrl,
        username: payload.username,
        password: payload.password,
        captcha: payload.captcha || undefined,
        forcePasswordLogin: true,
        onProgress: (_phase, label) => timetableProgress.set(label),
      });
      if (!result.ok) {
        if (result.captchaDataUrl) {
          timetableCaptchaDataUrl.set(result.captchaDataUrl);
        } else if (result.needCaptcha) {
          void handleTimetableRefreshCaptcha(payload.systemKind, payload.baseUrl);
        }
        timetableLoginError.set(result.message);
        return;
      }

      const now = Date.now();
      let merged: TimetableDocument = {
        ...mergeSyncedTimetable(timetableDoc(), result, {
          username: payload.username,
          password: payload.password,
          rememberPassword: payload.rememberPassword,
          now,
        }),
        autoProjectToAgenda: payload.autoProjectToAgenda,
      };
      await persistTimetableDoc(merged);
      const activeSem = activeSemesterOf(merged);
      timetableSelectedWeek.set(activeSem ? computeCurrentWeek(activeSem, new Date()).week : 1);
      timetableCaptchaDataUrl.set(null);
      timetableLoginError.set(null);

      let projHint = "";
      if (merged.autoProjectToAgenda) {
        timetableProgress.set("正在自动保存课程与考试到日程…");
        const proj = await projectTimetableIfNeeded(merged);
        if (proj) {
          projHint = `，并已投影 ${proj.total} 条日程`;
          if (merged.lastSyncSummary) {
            merged = {
              ...merged,
              lastSyncSummary: {
                ...merged.lastSyncSummary,
                agendaProjectedCount: proj.total,
              },
            };
            await persistTimetableDoc(merged);
          }
        }
      }

      const courseCount = new Set(result.courses.map((c) => `${c.courseCode ?? ""}:${c.courseName}`)).size;
      const examCount = result.exams.length;
      const warnSuffix =
        result.warnings.length > 0 ? `（提示：${result.warnings.join("；")}）` : "";
      timetableLoginOpen.set(false);
      timetableLoginInitialKind.set(null);
      timetableNotice.set({
        ok: true,
        text: `同步成功：已自动保存 ${courseCount} 门课程（${result.courses.length} 条课次）与 ${examCount} 场考试${projHint}${warnSuffix}`,
      });
    } catch (error) {
      timetableLoginError.set(error instanceof Error ? error.message : String(error));
    } finally {
      timetableSyncing.set(false);
      timetableProgress.set(null);
    }
  };

  /**
   * 立即同步一次教务。
   *
   * `options.silent` 给「启动时自动同步」用：后台跑，失败只在控制台留一行。
   * 启动时弹一张登录表或一条红条，会把人挡在应用门口——而他并没有要求这次同步。
   */
  const handleTimetableSyncNow = async (options?: { readonly silent?: boolean }) => {
    const silent = options?.silent === true;
    if (timetableSyncing()) return;
    const acc = timetableDoc().account;
    if (!acc) {
      if (silent) return;
      openTimetableLogin();
      return;
    }
    timetableSyncing.set(true);
    timetableProgress.set("正在同步课程与考试…");
    try {
      const result = await syncAcademicSystem({
        systemKind: acc.systemKind,
        baseUrl: acc.baseUrl,
        username: acc.username,
        password: acc.savedPassword,
        existingCookies: acc.cookies,
        onProgress: (_phase, label) => timetableProgress.set(label),
      });
      if (!result.ok) {
        if (silent) {
          console.warn("启动自动同步课表失败：", result.message);
          return;
        }
        if (result.captchaDataUrl) timetableCaptchaDataUrl.set(result.captchaDataUrl);
        timetableLoginError.set(result.message);
        timetableLoginOpen.set(true);
        return;
      }

      let merged = mergeSyncedTimetable(timetableDoc(), result, {
        username: acc.username,
        password: acc.savedPassword,
        rememberPassword: acc.rememberPassword,
        now: Date.now(),
      });
      await persistTimetableDoc(merged);
      let projHint = "";
      if (merged.autoProjectToAgenda) {
        timetableProgress.set("正在更新日程投影…");
        const proj = await projectTimetableIfNeeded(merged);
        if (proj) {
          projHint = "，日程已同步";
          if (merged.lastSyncSummary) {
            merged = {
              ...merged,
              lastSyncSummary: {
                ...merged.lastSyncSummary,
                agendaProjectedCount: proj.total,
              },
            };
            await persistTimetableDoc(merged);
          }
        }
      }
      const courseCount = new Set(result.courses.map((c) => `${c.courseCode ?? ""}:${c.courseName}`)).size;
      const warnSuffix =
        result.warnings.length > 0 ? `（${result.warnings.join("；")}）` : "";
      if (silent) {
        // 启动同步成功也不弹通知：用户没点任何东西，弹一条「已刷新」只会让人莫名其妙。
        if (warnSuffix) console.warn(`启动自动同步课表：${warnSuffix}`);
        return;
      }
      timetableNotice.set({
        ok: true,
        text: `已刷新 ${courseCount} 门课程与 ${result.exams.length} 场考试${projHint}${warnSuffix}`,
      });
    } catch (error) {
      if (error instanceof AcademicSessionError && error.code === "SESSION_EXPIRED") {
        if (silent) {
          console.warn("启动自动同步课表：会话已过期，需要重新登录");
          return;
        }
        timetableLoginError.set(error.message);
        timetableLoginOpen.set(true);
      } else if (silent) {
        console.warn("启动自动同步课表失败：", error);
      } else {
        timetableNotice.set({
          ok: false,
          text: `教务同步失败：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    } finally {
      timetableSyncing.set(false);
      timetableProgress.set(null);
    }
  };

  /**
   * 启动时的课表生命周期（每次打开应用执行一次）。
   *
   * 1. 文档里已有课就先重投影一次：状态按时间推进（上过的课自动「已完成」）、
   *    用户在日程里删掉的课次不再复活。这两件事不该等用户手动点「同步」；
   * 2. 有账号且开着「启动时自动同步」，再后台拉一次教务并更新日程。
   *
   * 顺序不能反：先本地重投影能保证即使网络不通，日程也至少与本地课表一致。
   */
  const bootstrapTimetable = async (doc: TimetableDocument) => {
    if (doc.autoProjectToAgenda && (doc.courses.length > 0 || doc.exams.length > 0)) {
      await projectTimetableIfNeeded(doc);
    }
    if (!doc.account || !doc.settings.autoSyncOnStart) return;
    await handleTimetableSyncNow({ silent: true });
  };

  /** 改课表设置（时间校准 / 启动自动同步）。时间校准立刻重投影，日程不能与课表错位。 */
  const handleUpdateTimetableSettings = async (patch: Partial<TimetableSettings>) => {
    const next = updateTimetableSettings(timetableDoc(), patch);
    await persistTimetableDoc(next);
    if (patch.timeOffsetMin !== undefined && next.autoProjectToAgenda) {
      await projectTimetableIfNeeded(next);
      timetableNotice.set({
        ok: true,
        text:
          next.settings.timeOffsetMin === 0
            ? "已取消时间校准，日程已按教务原时刻重建"
            : `课表已整体推迟 ${next.settings.timeOffsetMin} 分钟，日程已重建`,
      });
    }
  };

  /** 恢复被用户从日程里删掉的课次投影。 */
  const handleRestoreHiddenTimetableProjections = async () => {
    const next = restoreHiddenTimetableProjections(timetableDoc());
    await persistTimetableDoc(next);
    const proj = await projectTimetableIfNeeded(next, true);
    timetableNotice.set({
      ok: true,
      text: proj ? `已恢复，日程重新写入 ${proj.total} 条课表条目` : "已恢复，课表条目会随下次同步写回日程",
    });
  };

  const handleSaveManualCourse = async (draft: ManualCourseDraft) => {
    const next = upsertManualCourse(timetableDoc(), draft);
    await persistTimetableDoc(next);
    await projectTimetableIfNeeded(next);
    timetableNotice.set({
      ok: true,
      text: `已保存课程「${draft.courseName}」${next.autoProjectToAgenda ? "并同步到日程" : ""}`,
    });
  };

  const handleSaveManualExam = async (draft: ManualExamDraft) => {
    const next = upsertManualExam(timetableDoc(), draft);
    await persistTimetableDoc(next);
    await projectTimetableIfNeeded(next);
    timetableNotice.set({
      ok: true,
      text: `已保存考试「${draft.courseName}」${next.autoProjectToAgenda ? "并同步到日程" : ""}`,
    });
  };

  const handleDeleteTimetableCourse = async (courseId: string) => {
    const next = removeTimetableCourse(timetableDoc(), courseId);
    timetableSelectedCourseId.set(null);
    await persistTimetableDoc(next);
    await projectTimetableIfNeeded(next);
    timetableNotice.set({ ok: true, text: "已删除该条课程记录" });
  };

  const handleDeleteTimetableExam = async (examId: string) => {
    const next = removeTimetableExam(timetableDoc(), examId);
    timetableSelectedExamId.set(null);
    await persistTimetableDoc(next);
    await projectTimetableIfNeeded(next);
    timetableNotice.set({ ok: true, text: "已删除该场考试记录" });
  };

  const handleToggleTimetableAutoProject = async (enabled: boolean) => {
    const next: TimetableDocument = { ...timetableDoc(), autoProjectToAgenda: enabled };
    await persistTimetableDoc(next);
    if (enabled) {
      const proj = await projectTimetableIfNeeded(next, true);
      if (proj) {
        timetableNotice.set({
          ok: true,
          text: `已开启自动投影，当前日程已同步 ${proj.total} 条课表与考试条目`,
        });
      }
    }
  };

  const handleTimetableLogout = async (clearSyncedData: boolean) => {
    const next = logoutTimetableAccount(timetableDoc(), { clearSyncedData });
    timetableSelectedCourseId.set(null);
    timetableSelectedExamId.set(null);
    timetableCaptchaDataUrl.set(null);
    timetableLoginError.set(null);
    await persistTimetableDoc(next);
    if (clearSyncedData) {
      await projectTimetableIfNeeded(next, true);
    }
    timetableLoginOpen.set(false);
    timetableNotice.set({
      ok: true,
      text: clearSyncedData ? "已退出教务账号并清除同步的课程与考试" : "已退出教务账号，本地课表数据已保留",
    });
  };

  const handleSelectTimetableSemester = async (semesterId: string) => {
    const doc = timetableDoc();
    if (doc.activeSemesterId === semesterId) return;
    const next: TimetableDocument = { ...doc, activeSemesterId: semesterId };
    await persistTimetableDoc(next);
    const sem = activeSemesterOf(next);
    timetableSelectedWeek.set(sem ? computeCurrentWeek(sem, new Date()).week : 1);
    // 生命周期：日程上的课表投影跟着**当前学期**走。少了这一句，换学期之后日程里
    // 还是旧学期的课，直到下一次同步才更新——两三天里它会一直显示错的课。
    if (next.autoProjectToAgenda) {
      await projectTimetableIfNeeded(next, true);
    }
  };

  const timetableSheetsOverlay = (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        pointerEvents: "box-none",
      }}
    >
      <TimetableLoginSheet
        open={timetableLoginOpen}
        narrow={narrow}
        initialSystemKind={timetableLoginInitialKind}
        account={() => timetableDoc().account}
        autoProjectToAgenda={() => timetableDoc().autoProjectToAgenda}
        lastSyncSummary={() => timetableDoc().lastSyncSummary}
        syncing={timetableSyncing}
        progressLabel={timetableProgress}
        error={timetableLoginError}
        captchaDataUrl={timetableCaptchaDataUrl}
        onClose={() => {
          timetableLoginOpen.set(false);
          timetableLoginInitialKind.set(null);
          timetableLoginError.set(null);
        }}
        onSubmitLogin={(payload) => void handleTimetableLoginSubmit(payload)}
        onRefreshCaptcha={(kind, url) => void handleTimetableRefreshCaptcha(kind, url)}
        onSyncExisting={() => void handleTimetableSyncNow()}
        onToggleAutoProject={(enabled) =>
          runGuarded("切换自动投影", () => handleToggleTimetableAutoProject(enabled))
        }
        onLogout={(clearData) => runGuarded("退出教务账号", () => handleTimetableLogout(clearData))}
      />
      <TimetableDetailSheet
        course={() => {
          const id = timetableSelectedCourseId();
          return id ? timetableDoc().courses.find((c) => c.id === id) ?? null : null;
        }}
        exam={() => {
          const id = timetableSelectedExamId();
          return id ? timetableDoc().exams.find((e) => e.id === id) ?? null : null;
        }}
        narrow={narrow}
        onClose={() => {
          timetableSelectedCourseId.set(null);
          timetableSelectedExamId.set(null);
        }}
        onOpenAgenda={() => {
          timetableSelectedCourseId.set(null);
          timetableSelectedExamId.set(null);
          navigate("agenda");
        }}
        onDeleteCourse={(id) => runGuarded("删除课程", () => handleDeleteTimetableCourse(id))}
        onDeleteExam={(id) => runGuarded("删除考试", () => handleDeleteTimetableExam(id))}
      />
      <TimetableEditorSheet
        open={timetableEditorOpen}
        initialMode={timetableEditorMode}
        narrow={narrow}
        onClose={() => timetableEditorOpen.set(false)}
        onSaveCourse={(draft) => runGuarded("保存课程", () => handleSaveManualCourse(draft))}
        onSaveExam={(draft) => runGuarded("保存考试", () => handleSaveManualExam(draft))}
      />
    </View>
  );

  /**
   * 新建一条日程：写下一条一小时的「新日程」，然后把选中切过去。
   *
   * 重构时这个处理器丢了（工具栏「新建日程」点了没反应），这里补回来：
   * 先落库再选中，失败时在面板里报错而不是只写控制台。
   */
  const createAgendaItem = async () => {
    const api = createHostApi();
    if (!api) {
      agendaSheetError.set("宿主配置非法，无法新建");
      return;
    }
    const dateKey = demo.dateKeyForOffset(0);
    const startMinute = Math.min(23 * 60, Math.max(0, new Date().getHours() * 60));
    try {
      const created = await api.saveAgendaItem({
        title: "新日程",
        status: "confirmed",
        priority: "normal",
        all_day: false,
        start_at_utc: minuteAt(dateKey, startMinute),
        end_at_utc: minuteAt(dateKey, startMinute + 60),
        source_plugin: "rein.app",
        note: null,
        action_route: null,
      });
      setAgendaRows(await fetchAllAgendaRows(api));
      void refreshFocusPlanQuietly(api);
      const id = (created as { item_id?: string }).item_id;
      if (id !== undefined) {
        update((s) => ({ ...s, selAgenda: id, selAgendaDate: dateKey, pane: "content" }));
      }
    } catch (error) {
      agendaSheetError.set(`新建失败：${String(error)}`);
      console.warn("新建日程失败：", error);
    }
  };

  /**
   * 手机端搜索开关。
   *
   * 入口有两个：日程页顶栏左侧那颗搜索键，以及壳的动作接口（`onToggleMobileSearch`
   * 仍留给还没搬完的调用方）。两处必须是同一份逻辑，否则一颗键进清单屏、
   * 另一颗只翻 `mobileSearchOpen`，会出现「搜索条打开了但列表还是视角页」的死控件。
   */
  const toggleMobileSearch = () =>
    update((s) => {
      const next = !s.mobileSearchOpen;
      // 窄屏日程 / 统计：搜索只对清单屏生效（视角页的周期投影不吃 query），所以开搜索要落到
      // 清单屏、关搜索回到视角页——否则搜索条是个点了没反应的死控件。
      // 这一条是注册表的 `chrome.searchDrivesPane`，不再按页面 id 写死。
      if (narrow() && searchDrivesPane(s.page)) {
        return { ...s, mobileSearchOpen: next, pane: next ? "list" : "content", moreOpen: false };
      }
      return { ...s, mobileSearchOpen: next, moreOpen: false };
    });

  const actions: ShellActions = {
    onNavigate: navigate,
    onOpenAccount: () => {
      update((s) => ({ ...s, selSetting: "account", pane: "content" }));
      navigate("settings");
    },
    onToggleRail: () => update((s) => ({ ...s, railCollapsed: !s.railCollapsed })),
    onToolbarAction: (id, origin) => {
      if (id === "newAgenda") {
        // 打开新建面板，而不是直接写一条叫「新日程」的条目：用户得先能填标题和时间。
        // 今天从下一个整点开始，其他日子从 9 点开始。
        const s = state();
        const start = s.dayOffset === 0 ? Math.min(22 * 60, (new Date().getHours() + 1) * 60) : 9 * 60;
        openAgendaCreate(demo.dateKeyForOffset(s.dayOffset), start);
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
        }));
      } else if (id === "today") {
        update((s) => ({
          ...s,
          dayOffset: 0,
          selAgenda: null,
          selAgendaDate: null,
        }));
      } else if (id === "nextPeriod") {
        update((s) => ({
          ...s,
          dayOffset: demo.stepAgendaOffset(s.agendaView, s.dayOffset, 1),
          selAgenda: null,
          selAgendaDate: null,
        }));
      } else if (id === "aiSettings") {
        openAiSettings("providers");
      } else if (id === "aiHistory") {
        // 工具栏「历史」进入全部历史聊天合成页（与主页构成上下楼两层）。
        navigate("ai-history");
      } else if (id === "chat-page-back") {
        // 单会话返回上一层（来自主页回主页，来自历史回历史）。
        chatRuntime.openChatPage(null);
      } else if (id === "chat-branch-tree-open") {
        aiBranchDialogOpen.set(true);
      } else if (id === "history-open-bound-chat") {
        const bound = chatRuntime.boundConversationId;
        if (bound !== null) chatRuntime.openChatPage(bound);
      } else if (id === "history-new-session") {
        chatRuntime.requestNewSession();
        chatRuntime.bindConversation(null);
        update((s) => ({ ...s, pane: "content", moreOpen: false }));
        navigate("ai");
      } else if (id === "closeSearch") {
        update((s) => ({
          ...s,
          mobileSearchOpen: false,
          query: "",
          // 窄屏日程 / 统计的清单屏只因搜索而存在：关掉搜索就回到视角页。
          pane: narrow() && searchDrivesPane(s.page) ? "content" : s.pane,
        }));
      } else if (id === "toggleMobileSearch") {
        toggleMobileSearch();
      } else if (id === "backToList") {
        backToList();
      } else if (id === "installPlugin") {
        pluginInstallOpen.update((open) => !open);
        update((s) => ({ ...s, pane: "content" }));
      } else if (id === "timer:sound") {
        toggleTimerSound();
      } else if (id === "timer:immersive") {
        if ((timerSnapshot() ?? state().timer).status !== "idle") {
          immersiveLevel.set(1);
        }
      } else if (id === "timer:collapse") {
        navigate("agenda");
      } else if (id.startsWith("timer:")) {
        void runTimerCommand(id.slice("timer:".length) as TimerCommand);
      } else if (id === "timetable:prevWeek") {
        timetableSelectedWeek.update((w) => Math.max(1, w - 1));
      } else if (id === "timetable:nextWeek") {
        const total = Math.max(1, timetableActiveSemester()?.totalWeeks ?? 20);
        timetableSelectedWeek.update((w) => Math.min(total, w + 1));
      } else if (id === "timetable:currentWeek") {
        const sem = timetableActiveSemester();
        timetableSelectedWeek.set(sem ? computeCurrentWeek(sem, new Date()).week : 1);
      } else if (id === "timetable:sync") {
        void handleTimetableSyncNow();
      } else if (id === "timetable:login") {
        openTimetableLogin();
      } else if (id === "timetable:add") {
        timetableEditorMode.set(timetableTab() === "exams" ? "exam" : "course");
        timetableEditorOpen.set(true);
      } else if (id === "timetable:settings") {
        navigate("timetable-settings");
      } else if (id === "fitness:start") {
        openSessionFromMorph(origin);
      } else if (id === "fitness:run") {
        openRunFromMorph(origin);
      } else if (id === "fitness:newCourse") {
        openNewCourseFromMorph(origin);
      } else if (id === "fitness:stats") {
        morphOpenPage("fitness-stats", origin, { preset: "component", sourceRadius: 12 });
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
        }));
      } else if (id.startsWith("pluginFilter:")) {
        const filter = id.slice("pluginFilter:".length) as DemoState["pluginFilter"];
        update((s) => ({ ...s, pluginFilter: filter }));
      } else if (id.startsWith("timetableTab:")) {
        const nextTab = id.slice("timetableTab:".length) as TimetableTab;
        if (nextTab === "week" || nextTab === "exams" || nextTab === "courses") {
          timetableTab.set(nextTab);
        }
      }
    },
    onSearchChange: (value) => update((s) => ({ ...s, query: value })),
    onListRow: (row: ListRowView, origin?: MotionRect | null) => {
      const page = state().page;
      if (page === "agenda") {
        // 清单屏（窄屏下只有搜索结果会落到这里）点一行，和视角页点条目一样：打开详情面板。
        openAgendaItem(row.id, demo.dateKeyForOffset(state().dayOffset));
        update((s) => ({ ...s, pane: "content" }));
      } else if (page === "fitness" && row.id === "__all_records") {
        morphOpenPage("fitness-all", origin, { preset: "component", sourceRadius: 12 });
      } else if (page === "fitness" && row.id === "__stats") {
        morphOpenPage("fitness-stats", origin, { preset: "component", sourceRadius: 12 });
      } else if (page === "fitness-stats") {
        // 左栏是历史训练：点一条 = 看那一天。
        const entry = demo
          .collectionEntries(agendaItems() ?? state().items, "rein.fitness")
          .find((item) => item.item.id === row.id);
        if (entry !== undefined) {
          update((s) => ({
            ...s,
            fitnessStatsView: "day",
            fitnessStatsDate: entry.dateKey,
            pane: "content",
          }));
        }
      } else if (page === "fitness" || page === "nutrition") {
        // 选中项在页面顶部展开成详情卡，不打开日程的详情面板：
        // 那套面板是为日程条目准备的（看 / 改 / 删），在这里出现会让人以为
        // 训练记录能被就地编辑。
        update((s) => ({ ...s, selAgenda: row.id, pane: "content" }));
      } else if (page === "timer") {
        // 2026-搬v2：旧版的「三档时长」是真改配置，v3 这边同样只能这么改——
        // 壳里改一份本地 `cfg` 会被下一次 `getTimer()` 的权威快照直接覆盖，
        // 用户看到的是「点了预设没反应」。所以预设 → `update_config`。
        const preset = demo.DEMO_PRESETS.find((item) => item.id === row.id);
        update((s) => ({ ...s, selTimer: row.id, pane: "content" }));
        if (row.kind === "preset" && preset !== undefined) {
          void applyTimerPreset(preset);
        }
      } else if (page === "plugins") {
        update((s) => ({ ...s, selPlugin: row.id, pane: "content" }));
      } else if (page === "settings") {
        update((s) => ({ ...s, selSetting: row.id, pane: "content" }));
      }
    },
    onToggleMore: () => update((s) => ({ ...s, moreOpen: !s.moreOpen })),
    onToggleMobileSearch: toggleMobileSearch,
    onComposerChange: (value) => update((s) => ({ ...s, composer: value })),
    onComposerSubmit: send,
    onComposerFocus: () => {
      // 常驻输入框聚焦不强制跳页：在全部历史层或单会话内继续输入属于当前上下文。
    },
    onOpenModelPicker: openModelPicker,
    onPickAttachment: pickAiAttachment,
    onRemoveAttachment: removeAiAttachment,
    onPasteFiles: (files, uris) => pasteAiFiles(files, uris),
    // 停止：先请服务端取消（幂等），再改本地状态。
    // 只改本地会得到"界面说停了、服务端还在烧 token"的假象——这正是修复前的问题。
    onStopRun: () => {
      const stopConv = chatRuntime.chatPageConversationId ?? chatRuntime.boundConversationId;
      void chatRuntime.stopGeneration(stopConv);
      cancel_message_flight();
      const api = createHostApi();
      const runId = aiRunId;
      if (api && runId) {
        void api.cancelRun(runId).catch(() => {
          // 取消失败不阻塞 UI：连接已断时后台任务也会在写失败后自行收尾。
        });
      }
      // 让旧 Run 的流式回调失效，并把正在生成的气泡就地收尾（保留已生成部分）。
      aiRunToken += 1;
      const current = aiMessages() ?? state().messages;
      aiMessages.set(
        current.map((message) =>
          message.streaming ? { ...message, streaming: false, stopped: true } : message,
        ),
      );
      aiRunId = null;
      aiActiveRunId.set(null);
      aiApproval.set(null);
      aiApprovalConfirming.set(false);
      aiPendingQueue.set([]);
      update((s) => ({ ...s, aiStreaming: false }));
    },
    onHistQueryChange: (query) => update((s) => ({ ...s, aiHistQuery: query })),
    onHistJump: (id) => update((s) => ({ ...s, aiHistOpen: false, highlightId: id })),
    onCloseHist: () => update((s) => ({ ...s, aiHistOpen: false })),
    onCloseInspector: () => update((s) => ({ ...s, aiSettingsOpen: false })),
  };

  /**
   * 健身历史统计的数据。
   *
   * 它要遍历全部训练并构造前 / 中 / 后三段，而 `pageProps()` 在一次渲染里会被
   * 底部悬浮行、浮层与页面各读一次。用 `computed` 缓存：只有视角、锚点日期、
   * 数据源或容器宽度变了才重算。
   */
  const fitnessStatsContent = computed(() =>
    demo.fitnessStatsProps(
      agendaItems() ?? state().items,
      state().fitnessStatsView,
      state().fitnessStatsDate,
      narrow(),
    ),
  );

  /**
   * 把 `/v1/providers` 压成输入条模型芯片需要的字段。
   *
   * 只挑「一眼要看到」的：名字、是否配置、上下文大小、有没有配置被忽略；
   * 完整服务商清单交给模型选择 Sheet 与控制中心。
   */
  /**
   * 过滤掉被停用插件投影出来的日程条目。
   *
   * 用 `computed` 固定结果引用：`projected()` 的按天缓存与浏览窗口缓存都按数组引用
   * 失效；如果每次渲染都 `filter` 出一个新数组，这两层缓存永远不命中，日历每帧都要
   * 重新投影全部条目。依赖只有 agendaItems / managedPlugins，切选中、翻页、打字都不失效。
   */
  const agendaFilteredItems = computed(() =>
    filterAgendaItemsByPlugins(agendaItems() ?? state().items, managedPlugins()),
  );

  const currentDockSelection = (): ChatModelSelection => {
    chatRuntimeVersion();
    const convId =
      chatRuntime.chatPageConversationId ??
      (state().page === "ai-history" ? chatRuntime.boundConversationId : null);
    const cur = chatRuntime.getSelection(convId);
    if (cur.config_id && cur.model) return cur;
    const active = aiProviders()?.active;
    if (active && active.model) {
      return {
        config_id: active.provider,
        model: active.model,
        reasoning_effort: cur.reasoning_effort,
      };
    }
    return cur;
  };

  const handleDockSelectionChange = (selection: ChatModelSelection): void => {
    const convId =
      chatRuntime.chatPageConversationId ??
      (state().page === "ai-history" ? chatRuntime.boundConversationId : null);
    chatRuntime.setSelection(convId, selection);
    void Storage.setItem(STORAGE_KEY_NEW_SESSION_MODEL, JSON.stringify(selection)).catch(
      () => undefined,
    );
    if (selection.model) {
      const api = createHostApi();
      if (api) {
        void api
          .setActiveModel(selection.model, selection.config_id ?? undefined)
          .then((view) => aiProviders.set(view))
          .catch(() => undefined);
      }
    }
  };

  const dockModelProviders = () => {
    const view = aiProviders();
    if (!view) return undefined;
    return providerConfigsFromResponse(view);
  };

  const buildAiStageProps = (layer: "home" | "history") => {
    chatRuntimeVersion();
    const todayItems = (agendaItems() ?? []).filter((item) => item.day === 0);
    return {
      activeLayer: layer,
      narrow: narrow(),
      onNavigateHome: () => {
        chatRuntime.openChatPage(null);
        update((s) => ({ ...s, pane: "content", moreOpen: false }));
        navigate("ai");
      },
      onNavigateHistory: () => {
        chatRuntime.openChatPage(null);
        update((s) => ({ ...s, pane: "content", moreOpen: false }));
        navigate("ai-history");
      },
      agendaItems: todayItems.map((item) => ({
        id: item.id,
        title: item.title,
        start: item.start,
        end: item.end,
        status: item.status,
        done: item.done,
        need: item.need,
      })),
      onNotify: (message: string) => showToast(message, "info", 2600),
      onOpenItem: (id: string) => openAgendaItem(id, demo.dateKeyForOffset(0)),
      processSettings: aiProcessSettings() ? toChatProcessSettings(aiProcessSettings()!) : undefined,
    };
  };

  const aiDockModel = (): AiDockModelView | undefined => {
    const view = aiProviders();
    const error = aiModelError();
    if (!view && !error) return undefined;
    const { provider, model } = activeModelPair(view ?? undefined);
    // 本机离线模式没有配置模型时仍可使用内置工具助手直接对话（不拦发送）；
    // 在线模式下才把「未配置模型」引导到模型配置。
    const offlineAssistantReady =
      !isServerBackend() && (view?.providers.length ?? 0) === 0 && error === null;
    return {
      configured: view?.configured === true || offlineAssistantReady,
      label: model ? model.display_name || model.id : (view?.active?.model ?? ""),
      providerName: provider ? provider.name || provider.id : "",
      supportsTools: model?.supports_tools === true,
      contextLabel: formatTokenCount(model?.max_tokens ?? null),
      warningCount: view?.warnings.length ?? 0,
      requestedMissing: view?.active?.requested_missing ?? null,
      error: error ?? null,
    };
  };

  // ── 页面 props 按页惰性构造（性能管线）──
  // 原来 pageProps() 每次调用都会把 12 个页面的 props 全部建一遍（各类 demo 投影/过滤/回调对象）；
  // 启动期十几路 signal 先后更新、或计时每秒跳动时，等于每一路都白白重建全部页面。现在每个页面
  // 一个独立构造器，只有当前路由页（以及壳显式读取的那一页）才会被求值。
  const pagePropBuilders: {
    readonly [K in keyof Omit<RoutesViewProps, "route">]: () => Omit<RoutesViewProps, "route">[K];
  } = {
    agenda: () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        ...demo.demoAgendaProps(
          {
            ...s,
            items: agendaFilteredItems(),
            agendaView: agendaViewFor(s, isNarrow),
          },
          isNarrow,
          agendaCompact(),
        ),
        browseBottomInset: browseBottomInset(),
        onSelectItem: (id: string, dateKey: string) => openAgendaItem(id, dateKey),
        onCreateAt: (dateKey: string, startMinute: number) =>
          openAgendaCreate(dateKey, startMinute),
        onSelectDay: (dateKey: string) =>
          update((current) => ({
            ...current,
            dayOffset: demo.offsetForKey(dateKey),
            selAgenda: null,
            selAgendaDate: null,
          })),
        onOpenDay: (dateKey: string) =>
          update((current) => ({
            ...current,
            agendaView: "day",
            dayOffset: demo.offsetForKey(dateKey),
            selAgenda: null,
            selAgendaDate: null,
          })),
        onStep: (direction: -1 | 1) =>
          update((current) => ({
            ...current,
            dayOffset: demo.stepAgendaOffset(current.agendaView, current.dayOffset, direction),
            selAgenda: null,
            selAgendaDate: null,
          })),
        onViewChange: (view: AgendaScale) =>
          update((current) => ({
            ...current,
            agendaView: view,
            selAgenda: null,
            selAgendaDate: null,
          })),
        onMonthModeChange: (mode: AgendaMonthMode) =>
          update((current) => ({ ...current, agendaMonthMode: mode })),
        onToday: () =>
          update((current) => ({
            ...current,
            dayOffset: 0,
            selAgenda: null,
            selAgendaDate: null,
          })),
      }
      );
    },
    ai: () => buildAiStageProps("home"),
    "ai-history": () => buildAiStageProps("history"),
    "ai-settings": () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        activeTab: aiSettingsTab(),
        onSelectTab: (tab: AiSettingsTab) => {
          aiSettingsTab.set(tab);
          if (tab === "providers") refreshAiProviders();
          if (tab === "selection") {
            refreshAiProviders();
            refreshAiProcessSettings();
            refreshAiMemoryEmbedding();
          }
          if (tab === "memory") {
            refreshAiProfile();
            refreshAiMemoryEmbedding();
          }
          if (tab === "approvals") refreshAiStanding();
          if (tab === "connectors") refreshAiConnectors();
        },
        providers: aiProviders() ?? undefined,
        providersError: aiModelError(),
        providerBusy: aiModelBusy(),
        providerNotice: null,
        onSelectModel: selectAiModel,
        onTestProvider: testAiProvider,
        onRevealProviderKey: revealAiProviderKey,
        onFetchProviderModels: fetchAiProviderModels,
        onOpenModelPicker: openModelPicker,
    onPickAttachment: pickAiAttachment,
    onRemoveAttachment: removeAiAttachment,
    onPasteFiles: pasteAiFiles,
        onSaveProvider: saveAiProvider,
        onDeleteProvider: deleteAiProvider,
        onRefreshProviders: refreshAiProviders,
        // 一页两态：枚举进详情（真页面跳转）。
        onOpenProviderDetail: openAiProviderDetail,
        processSettings: aiProcessSettings() ?? undefined,
        processSettingsBusy: aiProcessSettingsBusy(),
        processSettingsError: aiProcessSettingsError(),
        processSettingsNotice: null,
        onSaveProcessSettings: saveAiProcessSettings,
        memories: aiMemories() ?? undefined,
        memoriesError: aiMemoriesError(),
        memoryBusy: aiMemoryBusy(),
        memoryNotice: null,
        onCreateMemory: createAiMemory,
        onDeleteMemory: (memoryId: string) => {
          const api = createHostApi();
          if (!api) return;
          aiMemoryBusy.set(true);
          void api
            .deleteMemory(memoryId)
            .then(() => api.listMemories())
            .then((view) => {
              aiMemories.set(view);
              aiMemorySettingsNotice.set({ ok: true, text: "已删除该条记忆" });
            })
            .catch((error: unknown) => {
              aiMemorySettingsNotice.set({ ok: false, text: `删除失败：${String(error)}` });
            })
            .finally(() => aiMemoryBusy.set(false));
        },
        reflectBusy: aiReflectBusy(),
        reflectResult: aiReflectResult(),
        reflectError: aiReflectError(),
        onRunReflect: runAiReflect,
        memoryEmbedding: aiMemoryEmbedding() ?? undefined,
        memoryEmbeddingBusy: aiMemoryEmbeddingBusy(),
        memoryEmbeddingError: aiMemoryEmbeddingError(),
        memoryEmbeddingNotice: null,
        onSaveMemoryEmbedding: saveAiMemoryEmbedding,
        onLoadLocalMemoryEmbedding: loadLocalAiMemoryEmbedding,
        onImportLocalMemoryEmbedding: importLocalAiMemoryEmbedding,
        onTestMemoryEmbedding: testAiMemoryEmbedding,
        onRebuildMemoryEmbeddings: rebuildAiMemoryEmbeddings,
        onRefreshMemoryEmbedding: refreshAiMemoryEmbedding,
        standing: aiStanding() ?? undefined,
        standingError: aiStandingError(),
        standingBusy: aiStandingBusy(),
        standingNotice: null,
        onRevokeStanding: revokeAiStanding,
        onRefreshStanding: refreshAiStanding,
        profile: aiProfile() ?? undefined,
        profileError: aiProfileError(),
        profileBusy: aiProfileBusy(),
        profileNotice: null,
        onSaveProfile: saveAiProfile,
        connectors: aiConnectors() ?? undefined,
        connectorsError: aiConnectorsError(),
        connectorsBusy: aiConnectorsBusy(),
        connectorsNotice: null,
        onPatchConnector: patchAiConnector,
        onRefreshConnectors: refreshAiConnectors,
        narrow: isNarrow,
      }
      );
    },
    /**
     * 三级页：服务商详情。复用 AI 控制中心的同一份 props 构造器，只多一个「展开谁」。
     * 页面壳据此给它自己的标题栏（服务商详情）与返回键（AI 控制中心）。
     */
    "ai-provider": () => ({
      ...pagePropBuilders["ai-settings"](),
      initialProviderId: state().selAiProvider,
      onOpenProviderDetail: openAiProviderDetail,
      onExitProviderDetail: backToList,
    }),
    home: () => ({
      narrow: narrow(),
      onPullOpenHistory: () => {
        update((s) => ({ ...s, pane: "content" }));
        navigate("ai-history");
      },
      layerDirection: "to_home" as const,
    }),
    timer: () => {
      const s = state();
      const isNarrow = narrow();
      const snap = timerSnapshot() ?? s.timer;
      const mode = planMode();
      // 当前排法的服务端预览：计划条、空态原因与开始快照必须来自同一份数据。
      const preview = planDraft() ?? focusPlan();
      const planReason: demo.TimerEmptyReason | null =
        mode === "count_up"
          ? null
          : mode === "until" && planUntilPast()
            ? "until-past"
            : preview === null
              ? planBusy()
                ? "loading"
                : "offline"
              : preview.blocked !== null
                ? "blocked"
                : preview.roundCount === 0
                  ? "insufficient"
                  : null;
      const exec = snap.plan ?? null;
      return {
        ...demo.demoTimerProps(timerSnapshot() ? { ...s, timer: snap } : s, focusRecords()),
        narrow: isNarrow,
        mode: snap.mode,
        planMode: mode,
        plan: mode === "count_up" ? null : preview,
        planEmptyReason: planReason,
        untilPast: planUntilPast(),
        execution: exec !== null ? { index: exec.index, rounds: exec.rounds ?? [] } : null,
        // 空态时计划预览的恢复动作。
        onUseCountUp: useTimerCountUp,
        onUseUntil: useTimerUntil,
        onRetryPlan: () => void retryTimerPlan(),
        busy: timerStarting(),
        offline: !hostConnected() && timerSnapshot() === null,
        completion: timerCompletion(),
        onDismissCompletion: () => timerCompletion.set(null),
        // 桌面端计划在左二栏，主内容不重复渲染（否则读屏会读到两份）。
        planInSidebar: state().page === "timer" && !narrow(),
        onOpenPlan: openPlanSheet,
        onOpenAgenda: () => navigate("agenda"),
        // 环内说明与相位提示跟着计时状态走；今日账跟着真实记录走（不是演示种子）。
        caption: demo.timerCaption(snap, preview),
        hint: demo.timerHint(snap, pauseElapsedMs()),
        onCommand: handleTimerPageCommand,
      };
    },
    timetable: () => {
      const s = state();
      const isNarrow = narrow();
      return (
(() => {
        const doc = timetableDoc();
        const activeSem = activeSemesterOf(doc);
        const nowDate = new Date();
        const total = Math.max(1, activeSem?.totalWeeks ?? 20);
        const weekStatus = activeSem ? computeCurrentWeek(activeSem, nowDate) : null;
        return {
          tab: timetableTab(),
          narrow: isNarrow,
          account: doc.account,
          semesters: doc.semesters,
          activeSemester: activeSem,
          selectedWeek: timetableSelectedWeek(),
          currentWeek: weekStatus?.inTerm ? weekStatus.week : null,
          courses: timetableActiveCourses(),
          exams: timetableActiveExams(),
          selectedCourseId: timetableSelectedCourseId(),
          selectedExamId: timetableSelectedExamId(),
          showWeekend: timetableShowWeekend(),
          showNonCurrentWeek: timetableShowNonCurrentWeek(),
          syncing: timetableSyncing(),
          lastSyncedAt: doc.lastSyncSummary?.syncedAt ?? doc.account?.lastSyncedAt ?? null,
          timeOffsetMin: doc.settings.timeOffsetMin,
          notice: null,
          today: nowDate,
          onTabChange: (tab: TimetableTab) => timetableTab.set(tab),
          onStepWeek: (delta: -1 | 1) =>
            timetableSelectedWeek.update((w) => Math.max(1, Math.min(total, w + delta))),
          onGoCurrentWeek: () =>
            timetableSelectedWeek.set(activeSem ? computeCurrentWeek(activeSem, new Date()).week : 1),
          onSelectCourse: (courseId: string) => {
            timetableSelectedExamId.set(null);
            timetableSelectedCourseId.set(courseId);
          },
          onSelectExam: (examId: string) => {
            timetableSelectedCourseId.set(null);
            timetableSelectedExamId.set(examId);
          },
          onToggleWeekend: () => timetableShowWeekend.update((v) => !v),
          onToggleNonCurrentWeek: () => timetableShowNonCurrentWeek.update((v) => !v),
          onOpenLogin: (preferredSystemKind?: string) => openTimetableLogin(preferredSystemKind),
          onSyncNow: () => void handleTimetableSyncNow(),
          onOpenSettings: () => navigate("timetable-settings"),
          onOpenEditor: (mode: "course" | "exam") => {
            timetableEditorMode.set(mode);
            timetableEditorOpen.set(true);
          },
          onDismissNotice: dismissToast,
        };
      })()
      );
    },
    "timetable-settings": () => {
      const s = state();
      const isNarrow = narrow();
      return (
(() => {
        const doc = timetableDoc();
        return {
          narrow: isNarrow,
          account: doc.account,
          semesters: doc.semesters,
          activeSemester: activeSemesterOf(doc),
          settings: doc.settings,
          autoProjectToAgenda: doc.autoProjectToAgenda,
          hiddenProjectionCount: doc.hiddenProjections.length,
          syncing: timetableSyncing(),
          lastSyncedAt: doc.lastSyncSummary?.syncedAt ?? doc.account?.lastSyncedAt ?? null,
          notice: null,
          today: new Date(),
          onStepOffset: (delta: number) =>
            runGuarded("调整时间校准", () =>
              handleUpdateTimetableSettings({
                timeOffsetMin: doc.settings.timeOffsetMin + delta,
              }),
            ),
          onSetOffset: (minutes: number) =>
            runGuarded("调整时间校准", () =>
              handleUpdateTimetableSettings({ timeOffsetMin: minutes }),
            ),
          onToggleAutoSync: (enabled: boolean) =>
            runGuarded("切换启动自动同步", () =>
              handleUpdateTimetableSettings({ autoSyncOnStart: enabled }),
            ),
          onToggleAutoProject: (enabled: boolean) =>
            runGuarded("切换自动投影", () => handleToggleTimetableAutoProject(enabled)),
          onSyncNow: () => void handleTimetableSyncNow(),
          onOpenLogin: () => openTimetableLogin(),
          onLogout: (clearSyncedData: boolean) =>
            runGuarded("退出教务账号", () => handleTimetableLogout(clearSyncedData)),
          onRestoreHidden: () =>
            runGuarded("恢复课表投影", () => handleRestoreHiddenTimetableProjections()),
          onSelectSemester: (semesterId: string) =>
            runGuarded("切换学期", () => handleSelectTimetableSemester(semesterId)),
          onDismissNotice: dismissToast,
        };
      })()
      );
    },
    plugins: () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        ...demo.demoPluginsProps(
          {
            ...s,
            items: agendaItems() ?? s.items,
            plugins: plugins(),
          },
          managedPlugins(),
        ),
        configPath: pluginConfigPath(),
        hostConnected: hostConnected(),
        busy: pluginBusy(),
        notice: null,
        hostApiLog: pluginHostApiLog(),
        installOpen: pluginInstallOpen(),
        narrow: isNarrow,
        onToggleInstall: () => pluginInstallOpen.update((open) => !open),
        onToggleState: (pluginId: string, key: "enabled" | "entitled") =>
          void handleTogglePluginState(pluginId, key),
        onToggleCapability: (pluginId: string, cap: string, granted: boolean) =>
          void handleTogglePluginCapability(pluginId, cap, granted),
        onRevokeAllCapabilities: (pluginId: string) =>
          void handleRevokeAllPluginCapabilities(pluginId),
        onUpdateConfig: (pluginId: string, key: string, value: unknown) =>
          void handleUpdatePluginConfig(pluginId, key, value),
        onHostApiTest: (pluginId: string, apiName: string) =>
          void handleTestPluginHostApi(pluginId, apiName),
        onInstallPlugin: (input: InstallPluginRequestDto) => void handleInstallPlugin(input),
        onUninstallPlugin: (pluginId: string) => void handleUninstallPlugin(pluginId),
        onNavigateRoute: handleNavigatePluginRoute,
      }
      );
    },
    "fitness-all": () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        ...demo.demoCollectionProps(
          agendaItems() ?? s.items,
          demo.FITNESS_CONFIG,
          s.selAgenda ?? undefined,
          narrow(),
        ),
        onPlay: startSessionFromItem,
        // 这条记录 → 一门课程：先开编辑页让人改名 / 改处方，再落库。
        onSaveAsCourse: saveRecordAsCourse,
        resume: sessionResume(),
        onResume: resumeSession,
      }
      );
    },
    "fitness-stats": () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        ...fitnessStatsContent(),
        onViewChange: (view: "day" | "week" | "month" | "year" | "total") =>
          update((current) => ({ ...current, fitnessStatsView: view })),
        onStep: (direction: -1 | 1) =>
          update((current) => ({
            ...current,
            fitnessStatsDate: demo.stepFitnessStatsDate(
              current.fitnessStatsView,
              current.fitnessStatsDate,
              direction,
            ),
          })),
        // 「今天」在总视图里没有意义（它不属于某一天）：顺手切回日视图。
        onToday: () =>
          update((current) => ({
            ...current,
            fitnessStatsView: current.fitnessStatsView === "total" ? "day" : current.fitnessStatsView,
            fitnessStatsDate: demo.todayKey(),
          })),
        // 点某天 / 某周 / 某月 / 某年：切到对应视角并定位到那一天。
        onOpenPeriod: (dateKey: string, scale: "day" | "week" | "month" | "year" | "total") =>
          update((current) => ({
            ...current,
            fitnessStatsView: scale,
            fitnessStatsDate: dateKey,
            pane: "content",
          })),
        onOpenRun: (itemId: string, origin?: MotionRect | null) => {
          const target = (agendaItems() ?? state().items).find((item) => item.id === itemId);
          if (target?.run) openRunDetailFromMorph(target.run, origin);
        },
      }
      );
    },
    fitness: () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        // 热力图落在主页里（用户要求）：桌面与窄屏同一份，不再往左二栏塞一份。
        // 左二栏是「清单」，健身没有清单可看——把它塞进左栏等于把主页拆成两半。
        ...demo.fitnessHomeProps(
          agendaItems() ?? s.items,
          s.heatmap,
          narrow(),
        ),
        onQuickAction: (id: string, origin?: MotionRect | null) => {
          if (id === "run") {
            openRunFromMorph(origin);
            return;
          }
          if (id === "records") {
            const quickRadius = narrow() ? 14 : METRICS.radiusCard;
            morphOpenPage("fitness-all", origin, { preset: "component", sourceRadius: quickRadius });
            return;
          }
          openSessionFromMorph(origin);
        },
        // 课程：用户存的 + 从记录派生的，混在一起按「最近用过」排，首页只放三门。
        courses: courseRows(),
        emptyHint: "还没有课程。点「＋ 新建」，或到一条训练记录里点「存为课程」。",
        onPlay: playCourse,
        onNewCourse: openNewCourseFromMorph,
        onEditCourse: openEditCourseFromMorph,
        onAllCourses: openCourseListFromMorph,
        onStats: (origin?: MotionRect | null) =>
          morphOpenPage("fitness-stats", origin, {
            preset: "component",
            sourceRadius: cardMorphRadius(),
          }),
        resume: sessionResume(),
        onResume: resumeSession,
      }
      );
    },
    nutrition: () => {
      const s = state();
      const isNarrow = narrow();
      return (
demo.demoCollectionProps(
        agendaItems() ?? s.items,
        demo.NUTRITION_CONFIG,
        s.selAgenda ?? undefined,
        narrow(),
      )
      );
    },
    settings: () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        ...demo.demoSettingsProps(s, {
          accountId: configuredAccountId(),
          deviceId: configuredDeviceId(),
          connected: hostConnected(),
          localMode: localMode(),
          devices: settingsDevices(),
          devicesError: settingsDevicesError(),
          sync: settingsSync(),
          syncError: settingsSyncError(),
        }),
        title: "我的与设置",
        narrow: narrow(),
        activeSection: s.selSetting || "account",
        onSelectSection: (sectionId: string) =>
          update((current) => ({ ...current, selSetting: sectionId })),
        server: {
          profiles: serverProfiles().profiles,
          activeId: serverProfiles().activeId,
          connected: hostConnected(),
          localMode: localMode(),
          offlineOnly: serverProfiles().offlineOnly === true,
          pending: localPending(),
          injectedByHost: hasInjectedHostConfig(),
          probe: serverProbe(),
          probing: serverProbing(),
          switching: serverSwitching(),
          notice: null,
          onSelectProfile: (id: string) => void selectServerProfile(id),
          onSaveProfile: saveServerProfile,
          onDeleteProfile: deleteServerProfile,
          onProbeUrl: probeServerUrl,
          onReconnect: () => {
            const cur = serverProfiles();
            if (cur.offlineOnly === true) persistServerProfiles({ ...cur, offlineOnly: false });
            void connectWithCurrentHost({ retries: 1, isSwitch: true });
          },
          onDisconnectLocal: () => void disconnectToLocal(),
          onSyncNow: () => void syncNow(),
        },
        appUpdate: {
          currentVersion: updateState().currentVersion,
          checking: updateState().checking,
          hasUpdate: updateState().hasUpdate,
          latestVersion: updateState().latestRelease?.version ?? null,
          statusMessage: updateState().statusMessage,
          errorMessage: updateState().errorMessage,
          onCheckUpdate: () => void updateWatcher.check({ force: true }),
          onOpenUpdateDialog: () => {
            updateActionNotice.set(null);
            updateWatcher.openPrompt();
          },
        },
        deviceNotice: null,
        revokingDeviceId: settingsRevokingDeviceId(),
        onRevokeDevice: hostConnected() ? (deviceId: string) => void revokeDeviceAction(deviceId) : undefined,
        dataNotice: null,
        pendingWipe: s.pendingWipe,
        onCancelWipe: () => update((current) => ({ ...current, pendingWipe: false })),
        syncing: settingsSyncing(),
        onRefreshAll: () => void refreshSettings(),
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
        // 三个 choice 分区共用一个回调：按 id 分派，而不是按分区标题——
        // 标题是给人看的文案，改一个字就会让「切主题」变成「切档位」。
        onChoice: (_sectionTitle: string, id: string) => {
          const quality = qualityFromChoiceId(id);
          if (quality !== null) {
            applyGlassPreferences({ quality, divisor: glassDivisor() });
            update((current) => ({ ...current, glassQuality: quality }));
            return;
          }
          const divisor = divisorFromChoiceId(id);
          if (divisor !== null) {
            applyGlassPreferences({ quality: glassQuality(), divisor });
            update((current) => ({ ...current, glassDivisor: divisor }));
            return;
          }
          update((current) => ({
            ...current,
            theme: id === "light" || id === "dark" ? id : "system",
          }));
        },
      }
      );
    },
    pluginError: () => {
      const s = state();
      const isNarrow = narrow();
      return (
{
        pluginLabel: "未知路由",
        reason: `未注册的壳级路由：${s.page}`,
        retryable: false,
      }
      );
    },
  };

  /**
   * 按需取某页 props 的惰性视图：每个键是 getter，只有真正读到的键才会构造对应页面。
   * 不要解构/展开这个对象（例如 <RoutesView {...pageProps()} /> 会触发全部页面）；
   * 路由渲染请用 `pagePropsFor(page)`。
   */
  const pageProps = (): RoutesViewProps => ({
    route: state().page as ShellRouteId,
    get home() { return pagePropBuilders["home"](); },
    get agenda() { return pagePropBuilders["agenda"](); },
    get ai() { return pagePropBuilders["ai"](); },
    get "ai-history"() { return pagePropBuilders["ai-history"](); },
    get "ai-settings"() { return pagePropBuilders["ai-settings"](); },
    get "ai-provider"() { return pagePropBuilders["ai-provider"](); },
    get timer() { return pagePropBuilders["timer"](); },
    get timetable() { return pagePropBuilders["timetable"](); },
    get "timetable-settings"() { return pagePropBuilders["timetable-settings"](); },
    get plugins() { return pagePropBuilders["plugins"](); },
    get "fitness-all"() { return pagePropBuilders["fitness-all"](); },
    get "fitness-stats"() { return pagePropBuilders["fitness-stats"](); },
    get fitness() { return pagePropBuilders["fitness"](); },
    get nutrition() { return pagePropBuilders["nutrition"](); },
    get settings() { return pagePropBuilders["settings"](); },
    get pluginError() { return pagePropBuilders["pluginError"](); },
  });

  /**
   * 只为当前路由页面构造 props（其余页面完全不计算）。
   *
   * 参数放宽到 `string`：调用点不再靠 `page === "..."` 的字面量比较做类型收窄
   * （现在由注册表的 `render` 决定走不走这里），真页面集合由 `pagePropBuilders` 兜住。
   */
  const pagePropsFor = (
    page: string,
  ): Partial<RoutesViewProps> & { readonly route: ShellRouteId } => {
    const key = page as keyof Omit<RoutesViewProps, "route">;
    return {
      route: page,
      [key]: pagePropBuilders[key](),
    } as Partial<RoutesViewProps> & { readonly route: ShellRouteId };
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
        chosen: running ? machine.exercises : state().sessionChosen.map((id) => ({ id })),
        locked: running,
        mediaReady: exerciseMediaReady(),
        onQueryChange: (query) => sessionLibrary.update((current) => ({ ...current, query })),
        onSelectPart: (part) =>
          sessionLibrary.update((current) => ({ ...current, part, muscle: null })),
        onSelectMuscle: (muscle) => sessionLibrary.update((current) => ({ ...current, muscle })),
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
      cue: sessionCue(),
      dispatch: dispatchSession,
      onMinimize: leaveSession,
      onFinish: finishSessionAndSave,
      onPageChange: (page) => update((current) => ({ ...current, sessionPage: page })),
      heartRate: {
        samples: heartSamples(),
        liveBpm: heartBpm(),
        state: heartStatus().bridge.state,
        deviceName: heartStatus().bridge.device?.name ?? null,
        message: heartStatus().bridge.message ?? heartStatus().storageError,
        summary: heartSummary(),
        maxHrBpm: HEART_MAX_HR_BPM,
        onConnect: connectHeartRate,
        onDisconnect: stopHeartRate,
      },
    }),
  );

  /** 沉浸浮层：盖在壳之上；自选动作与训练中走同一个容器。 */
  const sessionOverlay = () =>
    sessionMounted() ? (
      <SessionPage view={sessionView} opacity={overlayMorphOpacity} clipPath={overlayMorphClip} />
    ) : null;

  /**
   * 跑步浮层：与 `sessionView` 同理，`computed` 保证每秒 GPS/心率 tick
   * 只更新属性而不重建整棵 `<RunPage>` / `<RunDrawer>` / `<RunMapLibre>`。
   */
  const runView = computed(() => ({
    narrow: narrow(),
    phase: runPhase(),
    elapsedMs: runElapsedMs(),
    distanceM: runDistanceM(),
    paceSPerKm: runPace(),
    autoPaused: runAutoPaused(),
    gpsText: runGpsText(),
    points: runPoints(),
    accuracyM: runAccuracyM(),
    motion: runMotion(),
    location: runCurrentLocation(),
    locating: runLocating(),
    goal: runGoal(),
    autoPause: runAutoPause(),
    summary: runSummary(),
    demo: runDemo(),
    error: runError(),
    saving: runSaving(),
    manualKm: runManualKm(),
    hr: {
      samples: heartSamples(),
      liveBpm: heartBpm(),
      state: heartStatus().bridge.state,
      deviceName: heartStatus().bridge.device?.name ?? null,
      message: heartStatus().bridge.message ?? heartStatus().storageError,
      summary: heartSummary(),
      maxHrBpm: HEART_MAX_HR_BPM,
      onConnect: connectHeartRate,
      onDisconnect: stopHeartRate,
    },
    hrOpen: runHrOpen(),
    onGoal: (goal: Parameters<typeof runGoal.set>[0]) => runGoal.set(goal),
    onReplayTrack: (track: readonly RunPoint[], name: string) => {
      void startReplayRun(track, name);
    },
    onAutoPause: setRunAutoPause,
    onStart: () => void startRun(),
    onPause: () => void pauseRun(),
    onResume: () => void resumeRun(),
    onFinish: () => void finishRun(),
    onDiscard: () => void discardRun(),
    onSave: () => void saveRun(),
    onManualKm: (value: string) => runManualKm.set(value),
    onClose: closeRun,
    onOpenHr: () => runHrOpen.set(true),
    onCloseHr: () => runHrOpen.set(false),
    onLocate: () => void locateCurrentPosition(true),
    onBrowserLocation: (loc: RunMapLocation | null, err?: string) => {
      if (loc !== null) {
        runCurrentLocation.set(loc);
        if (runPhase() === "ready") {
          const acc = loc.accM != null ? ` ±${Math.round(loc.accM)}m` : "";
          runGpsText.set(`已定位${acc}`);
        }
      } else if (err && runCurrentLocation() === null) {
        showToast(`定位失败：${err}`, "warning", 3200);
      }
    },
    onNotice: (text: string) => showToast(text, "info"),
    onMapReady: (api: RunMapApi | null) => {
      runMapApi = api;
      if (api !== null) {
        api.setPoints(runPoints());
        const loc = runCurrentLocation();
        if (runPhase() === "summary") {
          api.fit();
        } else if (runPoints().length === 0 && loc !== null) {
          api.setLocation(loc.lat, loc.lon, loc.accM ?? null, true);
        }
      }
    },
  }));

  const runOverlay = () =>
    runMounted() ? (
      <RunPage view={runView} opacity={overlayMorphOpacity} clipPath={overlayMorphClip} />
    ) : null;

  const openFocusPage = () => {
    if (state().page === "timer") {
      update((current) => ({ ...current, pane: "content", moreOpen: false }));
    } else {
      navigate("timer");
    }
  };

  /** 全局任务返回悬浮窗视图：仅投出当前收起/后台运行的沉浸任务。 */
  const taskFloatView = computed<TaskFloatView>(() => {
    const isNarrow = narrow();
    const s = state();
    const machine = sessionMachine();
    const workout: FloatingTaskItem | null =
      machine !== null && !sessionMounted()
        ? {
            ...workoutTaskSpec(machine),
            onOpen: resumeSession,
            onPrimary: () => {
              const current = sessionMachine();
              if (current === null) return;
              if (current.phase === "done") finishSessionAndSave();
              else dispatchSession(primaryAction(current).action);
            },
          }
        : null;
    const phase = runPhase();
    const run: FloatingTaskItem | null =
      !runMounted() && (phase === "running" || phase === "paused")
        ? {
            ...runTaskSpec({
              phase,
              elapsedMs: runElapsedMs(),
              distanceM: runDistanceM(),
              paceSPerKm: runPace(),
              autoPaused: runAutoPaused(),
              goal: runGoal(),
              demo: runDemo(),
            }),
            onOpen: () => {
              runError.set(null);
              runMounted.set(true);
            },
            onPrimary: () => {
              if (runPhase() === "paused") void resumeRun();
              else void pauseRun();
            },
          }
        : null;
    const snap = timerSnapshot();
    const showFocus =
      snap !== null &&
      (snap.status === "running" || snap.status === "paused") &&
      (s.page !== "timer" || (isNarrow && s.pane === "list"));
    let focus: FloatingTaskItem | null = null;
    if (showFocus) {
      const timer = demo.demoTimerProps({ ...s, timer: snap }, []);
      focus = {
        ...focusTaskSpec({
          mode: snap.mode,
          status: snap.status === "paused" ? "paused" : "running",
          modeLabel: timer.modeLabel,
          reading: timer.remainingLabel,
          caption: demo.timerCaption(snap, focusPlan()),
          remainingMs: timer.remainingMs,
          phaseTotalMs: timer.phaseTotalMs,
          countUp: snap.mode === "count_up",
        }),
        onOpen: openFocusPage,
        onPrimary: () =>
          void runTimerCommand(
            (timerSnapshot()?.status ?? "idle") === "paused" ? "resume" : "pause",
          ),
        // 浮窗里的「结束」也走同一确认（休息中跳过不弹窗）。
        onSecondary: () => requestTimerSkip(),
      };
    }
    return {
      narrow: isNarrow,
      tasks: floatingTaskOrder({ workout, run, focus }),
    };
  });

  /**
   * 桌面左二栏「浏览」的数据源。
   *
   * 列的元素只创建一次（见下面的 `agendaBrowsePane`），所以这里给的是访问器：
   * 状态变了只更新列的属性，列表自身的滚动位置不会被重建。
   */
  const agendaBrowseSource = (): BrowsePaneSource => {
    const s = state();
    return {
      browse: demo.browsePeriodOf({
        ...s,
        items: agendaFilteredItems(),
      }),
      query: s.query,
      selectedDateKey: demo.dateKeyForOffset(s.dayOffset),
      onOpenDay: (dateKey: string) => {
        update((current) => ({
          ...current,
          agendaView: "day",
          dayOffset: demo.offsetForKey(dateKey),
          selAgenda: null,
          selAgendaDate: null,
        }));
      },
      onSelectItem: (id: string, dateKey: string) => openAgendaItem(id, dateKey),
    };
  };

  /**
   * 桌面左二栏：日程页常驻的浏览列。
   *
   * 只创建一次：跟着 App 重跑重建的话，列表的滚动位置（用户正在翻的那一段历史）
   * 会被打回今天。
   */
  const agendaBrowsePane = <BrowsePane source={agendaBrowseSource} />;

  /**
   * 桌面左二栏用哪一种：由 `src/leftPanes.ts` 的注册表按**页面**决定，不再在这里
   * 按页面名写三元式——上一条「其它一律浏览列」的兜底正是插件 / 设置 / 运动 / 营养
   * 的左二栏被日程日历顶掉的原因。
   *
   * 窄屏不走这里：手机端的左二栏是「列表屏」，由壳直接用 `list` 投影渲染；
   * 这里回 `"list"` 等于不传 `listPane` 替身。
   */
  const leftPane = (): ShellLeftPaneKind => (narrow() ? "list" : leftPaneFor(state().page));

  const children = () => {
    const page = state().page;
    // 不再在渲染开头就 `pageProps()`：那会把全部页面 props 建出来（见 pagePropBuilders）。
    // 只有落到 RoutesView 时才按当前 page 构造这一页的 props。
    // 「这一页是不是真页面」由注册表的 `chrome.render` 回答：以前是一张十七项白名单，
    // 新增页面忘了加进来，点进去只会落到演示占位页（RoutesView 根本没被调用）。
    if (renderModeFor(page) === "route") {
      return <RoutesView {...pagePropsFor(page)} />;
    }
    if (page.startsWith("plugin:")) {
      const pluginId = page.slice("plugin:".length);
      const current = managedPlugins().find((p) => p.id === pluginId);
      if (current) {
        const items = (agendaItems() ?? state().items)
          .filter((item) => item.source === pluginId)
          .map((item) => ({
            id: item.id,
            title: item.title,
            timeLabel: item.allDay ? "全天" : `${demo.fmt(item.start)}–${demo.fmt(item.end)}`,
            meta: item.location ?? item.detail?.summary ?? item.note,
          }));
        return (
          <PluginSurfacePage
            plugin={current}
            items={items}
            narrow={narrow()}
            onOpenPluginSettings={(id) => {
              update((s) => ({ ...s, selPlugin: id }));
              navigate("plugins");
            }}
            onOpenAgenda={() => navigate("agenda")}
          />
        );
      }
    }
    return <DemoPlaceholderPage label={demo.navLabel(state(), managedPlugins())} narrow={narrow()} />;
  };

  // 桌面托盘与隐藏窗口（P2）：跑步进行中时允许隐藏窗口在托盘继续记录。
  let mainWindowRef: WindowRef | null = null;
  const isDesktopPlatform =
    process.platform === "windows" || process.platform === "macos" || process.platform === "linux";

  const showMainWindow = () => {
    mainWindowRef?.show();
    mainWindowRef?.focus();
  };

  const hideToTray = () => {
    if (!isDesktopPlatform) return;
    closeMode.set(null);
    Application.cancelQuitRequest();
    Application.setQuitMode("explicit");
    mainWindowRef?.hide();
  };

  effect(() => {
    if (!isDesktopPlatform) return;
    const running = isRunActive();
    if (!running) {
      Application.setQuitMode("platform");
      Tray.set(null);
      return;
    }
    const paused = runPhase() === "paused";
    const summaryText = `Rein 跑步中 · ${formatKm(runDistanceM())} km · ${formatRunTime(runElapsedMs())}`;
    Application.setQuitMode("explicit");
    Tray.set({
      tooltip: paused ? `${summaryText}（已暂停）` : summaryText,
      onClick: () => showMainWindow(),
      menu: [
        { label: "显示窗口", onSelect: () => showMainWindow() },
        {
          label: paused ? "继续跑步" : "暂停跑步",
          onSelect: () => {
            if (paused) void resumeRun();
            else void pauseRun();
          },
        },
        {
          label: "结束并保存",
          onSelect: () => {
            showMainWindow();
            void stopRunAndSave();
          },
        },
        { type: "separator" },
        {
          label: "退出 Rein",
          onSelect: () => {
            showMainWindow();
            requestQuit();
          },
        },
      ],
    });
  });

  // 只接线一次：窗口关闭/退出都先走守卫；没有任务就直接退出。
  if (!closeGuardWired) {
    closeGuardWired = true;
    let activeRemoteSessionId: string | null = null;
    let activeRemoteEpoch: number | undefined;
    const runLive = () => runMounted() || isRunActive();
    const sessionLive = () => sessionMounted() || sessionMachine() !== null;
    closeGuard.register({
      id: "live-task",
      title: () =>
        runLive()
          ? `户外跑 · ${formatKm(runDistanceM())} km`
          : sessionLive()
            ? "力量训练"
            : "当前任务",
      detail: () =>
        runLive()
          ? runPhase() === "paused"
            ? "已暂停 · 计时停止"
            : `正在记录 · ${formatRunTime(runElapsedMs())}`
          : sessionLive()
            ? "训练进行中 · 结束并保存后关闭"
            : "",
      blocking: () => runLive() || sessionLive(),
      scope: "owned",
      priority: 1,
      stopAndSave: async () => {
        if (runLive()) await stopRunAndSave();
        if (sessionLive()) await stopSessionAndSave();
      },
      open: () => {
        showMainWindow();
        if (isRunActive()) runMounted.set(true);
        else if (sessionMachine() !== null) sessionMounted.set(true);
        closeMode.set(null);
      },
    });
    // P1：远端 presence 心跳（5 秒）+ 观看端报到 + 执行端租约过期后代管锁同步。
    setInterval(() => {
      if (!isServerBackend()) return;
      const api = createHostApi();
      const deviceId = configuredDeviceId();
      if (!api || deviceId === null || deviceId.length === 0) return;
      const liveRun = isRunActive();
      const liveWorkout = sessionMounted() || sessionMachine() !== null;
      const currentId = liveRun
        ? `run_${runStartedAt() || "live"}`
        : liveWorkout
          ? "workout_live"
          : null;
      if (currentId !== null) {
        const title = liveRun
          ? `户外跑 · ${formatKm(runDistanceM())} km`
          : "力量训练";
        const kind = liveRun ? "run" : "workout";
        activeRemoteSessionId = currentId;
        void api
          .heartbeatActiveSession(currentId, {
            device_id: deviceId,
            role: "owner",
            kind,
            title,
            lease_epoch: activeRemoteEpoch,
          })
          .then((res) => {
            activeRemoteEpoch = res.session.lease_epoch;
          })
          .catch(() => {
            // 离线或服务端未启用 presence 时静默降级，不影响本地记录。
          });
      } else if (activeRemoteSessionId !== null) {
        const stoppedId = activeRemoteSessionId;
        const stoppedEpoch = activeRemoteEpoch;
        activeRemoteSessionId = null;
        activeRemoteEpoch = undefined;
        void api
          .stopActiveSession(stoppedId, {
            device_id: deviceId,
            expected_epoch: stoppedEpoch,
            reason: "local_finished",
          })
          .catch(() => {});
      }

      void api
        .listActiveSessions()
        .then(async (res) => {
          // 对远端仍在进行的会话报到为 viewer，以便在执行端离线后成为唯一存活查看者时接管。
          for (const session of res.sessions) {
            if (session.status === "active" && session.owner_device !== deviceId) {
              await api
                .heartbeatActiveSession(session.session_id, {
                  device_id: deviceId,
                  role: "viewer",
                })
                .catch(() => {});
            }
          }
          syncCustodialLocks({
            guard: closeGuard,
            sessions: res.sessions,
            localDeviceId: deviceId,
            serverNowMs: res.server_now_ms,
            stopRemote: async (session) => {
              await api.stopActiveSession(session.session_id, {
                device_id: deviceId,
                expected_epoch: session.lease_epoch,
                reason: "custodial_close",
              });
            },
            openRemote: () => {
              showMainWindow();
              update((current) => ({ ...current, page: "fitness" }));
            },
          });
        })
        .catch(() => {});
    }, SESSION_HEARTBEAT_MS);
    Application.on("quitRequest", () => requestQuit());
    Application.setQuitRequestOptions({ system: true });
    Application.on("reopen", () => showMainWindow());
  }

  if (!appBodyMarked) {
    appBodyMarked = true;
    bootPerf.mark("app-body-done");
  }
  return (
    <Window
      id="main"
      title="Rein"
      ref={(win) => {
        mainWindowRef = win;
      }}
      defaultSize={{ width: 1280, height: 820 }}
      minSize={{ width: 360, height: 520 }}
      titleBar={{ style: "hidden", height: WINDOW_TITLE_HEIGHT }}
      closeOnPress={false}
      onClosePress={() => requestClose()}
      // 🔒 强制模式只在用户开了它之后才把「离开窗口」当作结束本段（见 handleWindowFocus）。
      onFocusChange={handleWindowFocus}
    >
      <ErrorBoundary
        fallback={(error, reset) => (
          <AppCrashView
            error={error}
            narrow={narrow()}
            onRetry={reset}
            onHome={() => {
              navigate("agenda");
              reset();
            }}
          />
        )}
      >
      <View class="flex-1 flex-col">
      {/* 启动占位：本地主数据就绪前先画这一屏（条件写在原生 View 的子表达式里，实测放在
          ErrorBoundary 的 children 顶层时条件翻转不会替换子树，会一直停在占位上）。
          壳的容器在占位期间 display: none（见下方 style），不参与布局也不绘制。 */}
      {bootSplash() ? (
        <BootSplash narrow={narrow()} label={bootSplashLabel()} />
      ) : null}
      {/* 沉浸浮层是不透明整屏：底下的壳看不见，却照样会被布局与绘制一遍。
          `display: "none"` 让它不参与布局也不绘制（比 `visibility: hidden` 干净：
          后者会把命中测试也搞乱，长按拖动之类的做法会失灵），真机滚动因此从 12 ms
          降到 8 ms 一帧（见 docs/performance.md）。浮层收起后它照常恢复，状态不丢。 */}
      <View
        style={{
          flex: 1,
          display: sessionMounted() || bootSplash() ? "none" : "flex",
        }}
      >
      {/* 占位期间连 AppShell 都不建：首帧只画启动占位（省掉全部页面 props + 整棵壳的构建）。
          bootSplash 翻 false 时这次表达式重算，直接带本机数据把壳建出来。 */}
      {bootSplash() ? null : (
      <AppShell
        page={state().page}
        // 二级页（全部记录 / 历史统计）在导航里仍高亮「健身」。
        navPage={demo.ownerPage(state().page)}
        pane={state().pane}
        railCollapsed={state().railCollapsed}
        statusTimeLabel={`${pad(clock().getHours())}:${pad(clock().getMinutes())}`}
        navGroups={demo.demoNavGroups(state(), managedPlugins())}
        account={demo.demoAccount({
          accountId: configuredAccountId(),
          connected: hostConnected(),
          localMode: localMode(),
          deviceCount: settingsDevices()?.length ?? null,
          devicesError: settingsDevicesError(),
          serverName: hostConnected()
            ? activeServerProfile(serverProfiles()).name
            : "本机模式",
        })}
        sync={demo.demoSync(hostConnected(), localMode(), localPending())}
        offlineBanner={
          bootError() !== null
            ? `启动未完成：${bootError()}（部分数据可能没有加载，可重启应用重试）`
            : agendaLoadError() !== null
              ? agendaLoadError() as string
              : state().offline
                ? `离线：显示本地缓存，待同步 ${state().pending} 条`
                : localStoreInstance().lastPersistError ?? undefined
        }
        searchQuery={state().query}
        mobileSearchOpen={state().mobileSearchOpen}
        moreOpen={state().moreOpen}
        toolbar={demo.demoToolbarInput(
          {
            ...state(),
            // 标题栏动作（专注模式 / 收起 / 跳过 / 重置）跟着权威计时快照走，
            // 不能读演示态的初始 timer。
            timer: timerSnapshot() ?? state().timer,
            pane: hasListPane(state().page) ? state().pane : "content",
            agendaView: agendaViewFor(state(), narrow()),
          },
          narrow(),
          agendaCompact(),
          managedPlugins(),
          (() => {
            const doc = timetableDoc();
            const sem = activeSemesterOf(doc);
            const tab = timetableTab();
            const upcomingCount = timetableActiveExams().filter(
              (e) => examCountdown(e, new Date()).urgency !== "done",
            ).length;
            const title =
              tab === "exams"
                ? `考试安排${sem ? ` · ${sem.name}` : ""}`
                : tab === "courses"
                  ? `全部课程${sem ? ` · ${sem.name}` : ""}`
                  : `第 ${timetableSelectedWeek()} 周${sem ? ` · ${sem.name}` : ""}`;
            return {
              title,
              tab,
              examCount: upcomingCount,
              connected: doc.account !== null,
              syncing: timetableSyncing(),
            };
          })(),
          timerSoundOn(),
          (() => {
            const page = state().page;
            if (page !== "ai" && page !== "ai-history") return undefined;
            chatRuntimeVersion();
            const chatId = chatRuntime.chatPageConversationId;
            const chatTitle = chatId === null ? undefined : chatRuntime.getTitle(chatId).trim() || "对话";
            return {
              mode: chatId !== null ? "chat" : page === "ai-history" ? "history" : "home",
              chatTitle,
              hasBoundConversation: chatRuntime.boundConversationId !== null,
            } as const;
          })(),
        )}
        list={demo.demoList(
          {
            ...state(),
            items: state().page === "agenda" ? agendaFilteredItems() : agendaItems() ?? state().items,
            plugins: plugins(),
          },
          focusRecords(),
          managedPlugins(),
        )}
        // 左二栏由 `leftPane()` 决定（注册表在 `src/leftPanes.ts`）：
        // 番茄钟 → 安排面板、课表 → 课表列、日程 → 浏览列、其余页面 → **自己的**列表。
        listPaneWidth={leftPane() === "plan" ? METRICS.planPaneW : METRICS.listW}
        listPane={
          leftPane() === "plan"
            ? // 桌面：安排就是左二栏本身（用户要求「直接放到左二栏」），
              // 主内容区只留当前状态与操控控件，不再重复一张计划卡。
              <FocusPlanSheet
                variant="column"
                open
                narrow={false}
                mode={planMode()}
                plan={(timerSnapshot()?.status ?? "idle") === "idle" ? planDraft() : (planDraft() ?? focusPlan())}
                execution={
                  (timerSnapshot()?.plan ?? null) === null
                    ? null
                    : {
                        index: timerSnapshot()!.plan!.index,
                        rounds: timerSnapshot()!.plan!.rounds ?? [],
                      }
                }
                phase={timerSnapshot()?.mode ?? state().timer.mode}
                reading={
                  (timerSnapshot() ?? state().timer).mode === "count_up"
                    ? countUpReading((timerSnapshot() ?? state().timer).remainingMs)
                    : formatRemainingMs((timerSnapshot() ?? state().timer).remainingMs)
                }
                count={planCount()}
                bufferMin={planBufferMin()}
                bufferRemembered={bufferRemembered()}
                focusMin={(timerSnapshot() ?? state().timer).cfg.focus}
                breakMin={(timerSnapshot() ?? state().timer).cfg.short}
                {...untilProps()}
                cyclesDone={timerSnapshot()?.cycle ?? 0}
                busy={planBusy()}
                status={timerSnapshot()?.status ?? "idle"}
                onMode={(mode) => {
                  planMode.set(mode);
                  planDraft.set(null);
                  void refreshPlanDraft();
                }}
                onCount={(count) => {
                  planCount.set(count);
                  void refreshPlanDraft();
                }}
                onBuffer={(minutes) => {
                  planBufferMin.set(minutes);
                  void rememberBuffer(minutes);
                  void refreshPlanDraft();
                }}
                onFocusMin={(minutes) =>
                  void applyTimerDurations(minutes, (timerSnapshot() ?? state().timer).cfg.short)
                }
                onBreakMin={(minutes) =>
                  void applyTimerDurations((timerSnapshot() ?? state().timer).cfg.focus, minutes)
                }
                onStart={() => void startPlannedFocus()}
                onStartCountUp={() => void startCountUpFocus()}
                onClose={() => undefined}
              />
            : leftPane() === "timetable"
              ? (() => {
                  const doc = timetableDoc();
                  const activeSem = activeSemesterOf(doc);
                  const nowDate = new Date();
                  const weekStatus = activeSem ? computeCurrentWeek(activeSem, nowDate) : null;
                  return (
                    <TimetableListPane
                      account={doc.account}
                      semesters={doc.semesters}
                      activeSemester={activeSem}
                      selectedWeek={timetableSelectedWeek()}
                      currentWeek={weekStatus?.inTerm ? weekStatus.week : null}
                      courses={timetableActiveCourses()}
                      exams={timetableActiveExams()}
                      syncing={timetableSyncing()}
                      lastSyncedAt={doc.lastSyncSummary?.syncedAt ?? doc.account?.lastSyncedAt ?? null}
                      today={nowDate}
                      onSelectSemester={(id) =>
                        runGuarded("切换学期", () => handleSelectTimetableSemester(id))
                      }
                      onSelectWeek={(week) => {
                        timetableSelectedWeek.set(week);
                        timetableTab.set("week");
                      }}
                      onOpenLogin={() => openTimetableLogin()}
                      onSyncNow={() => void handleTimetableSyncNow()}
                      onSelectCourse={(id) => {
                        timetableSelectedExamId.set(null);
                        timetableSelectedCourseId.set(id);
                      }}
                      onSelectExam={(id) => {
                        timetableSelectedCourseId.set(null);
                        timetableSelectedExamId.set(id);
                      }}
                      onOpenExamsTab={() => timetableTab.set("exams")}
                    />
                  );
                })()
            : leftPane() === "browse"
              ? // 日程：日期轴 + 当天条目的浏览列。
                agendaBrowsePane
              : // `"list"`：不给替身，壳用 `ListPane` 渲染这一页在 `demoList` 里的投影
                // （插件清单、设置项、运动 / 营养记录都在那儿）。
                // `"none"`：这一页不占左二栏，整列让给主内容区（AI / AI 控制中心）。
                undefined
        }
        // 没有列表投影的整页（AI / AI 控制中心 / 主页 / 课表设置）在宽窄屏均不渲染列表屏。
        listPaneHidden={!hasListPane(state().page)}
        listHeader={
          !narrow() && state().page === "fitness" ? (
            <FitnessSidebarSummary
              weekSummary={
                demo.fitnessHomeProps(
                  agendaItems() ?? state().items,
                  state().heatmap,
                  false,
                ).weekSummary
              }
              courseCount={courseEntries().length}
              onStartWorkout={(origin) => openSessionFromMorph(origin)}
              onStartRun={(origin) => openRunFromMorph(origin)}
              onAllCourses={(origin) => openCourseListFromMorph(origin)}
              onNewCourse={(origin) => openNewCourseFromMorph(origin)}
            />
          ) : undefined
        }

        fill={narrow() && state().page === "agenda" && state().agendaView === "browse"}
        tabbar={demo.demoTabBar(state(), managedPlugins())}
        dock={{
          ...demo.demoDock(state(), managedPlugins()),
          placeholder: "发送消息…",
          model: aiDockModel(),
          attachments: aiAttachments(),
          modelMenuOpen: aiModelPickerOpen(),
          streaming:
            (chatRuntimeVersion() >= 0 &&
              chatRuntime.isGenerating(
                chatRuntime.chatPageConversationId ?? chatRuntime.boundConversationId,
              )) ||
            state().aiStreaming,
          providers: dockModelProviders(),
          selection: currentDockSelection(),
          onSelectionChange: handleDockSelectionChange,
          onManageConfigs: () => openAiSettings("providers"),
          onSaveModelConfig: saveAiProviderModelSetting,
          onRemoveModelConfig: removeAiProviderModelSetting,
          onNotify: (message: string) => showToast(message, "info", 2600),
          focusRequestToken: composerFocusToken(),
        }}
        hist={(() => {
          const base = demo.demoHist(state());
          const query = state().aiHistQuery.trim();
          if (query.length === 0) {
            return { ...base, hits: [], meta: "输入关键词搜索全部消息" };
          }
          const hits = aiHistHits();
          return { ...base, hits, meta: `${hits.length} 条结果` };
        })()}
        inspector={demo.demoInspector(state())}
        inspectorContent={demo.demoInspectorContent(state(), update)}
        bottomBar={bottomBarModel()}
        taskOverlayActive={sessionMounted() || runMounted()}
        floatingTaskVisible={taskFloatVisible()}
        floatingTask={<TaskFloatWindow view={taskFloatView} />}
        actions={actions}
        notice={null}
        onDismissNotice={dismissToast}
        overlay={
          // 绝对定位 + `box-none`：这一层不参与排版（否则会把页面挤走），自己也不吃点击
          // （否则底下的导航与页面全被挡住），只有内部的浮层自己接事件。
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              pointerEvents: "box-none",
            }}
          >
            <FocusPlanSheet
              open={planSheetOpen()}
              narrow={narrow()}
              mode={planMode()}
              plan={(timerSnapshot()?.status ?? "idle") === "idle" ? planDraft() : (planDraft() ?? focusPlan())}
              execution={
                (timerSnapshot()?.plan ?? null) === null
                  ? null
                  : {
                      index: timerSnapshot()!.plan!.index,
                      rounds: timerSnapshot()!.plan!.rounds ?? [],
                    }
              }
              phase={timerSnapshot()?.mode ?? state().timer.mode}
              reading={
                (timerSnapshot() ?? state().timer).mode === "count_up"
                  ? countUpReading((timerSnapshot() ?? state().timer).remainingMs)
                  : formatRemainingMs((timerSnapshot() ?? state().timer).remainingMs)
              }
              count={planCount()}
              bufferMin={planBufferMin()}
              bufferRemembered={bufferRemembered()}
              focusMin={(timerSnapshot() ?? state().timer).cfg.focus}
              breakMin={(timerSnapshot() ?? state().timer).cfg.short}
              onFocusMin={(minutes) => void applyTimerDurations(minutes, (timerSnapshot() ?? state().timer).cfg.short)}
              onBreakMin={(minutes) => void applyTimerDurations((timerSnapshot() ?? state().timer).cfg.focus, minutes)}
              {...untilProps()}
              cyclesDone={timerSnapshot()?.cycle ?? 0}
              busy={planBusy()}
              status={timerSnapshot()?.status ?? "idle"}
              onMode={(mode) => {
                planMode.set(mode);
                planDraft.set(null);
                void refreshPlanDraft();
              }}
              onCount={(count) => {
                planCount.set(count);
                void refreshPlanDraft();
              }}
              onBuffer={(minutes) => {
                planBufferMin.set(minutes);
                void rememberBuffer(minutes);
                void refreshPlanDraft();
              }}
              onStart={() => void startPlannedFocus()}
              onStartCountUp={() => void startCountUpFocus()}
              onClose={() => planSheetOpen.set(false)}
            />
            <ModelPickerSheet
              open={aiModelPickerOpen()}
              narrow={narrow()}
              view={aiProviders() ?? undefined}
              reasoningEffort={currentDockSelection().reasoning_effort}
              error={aiModelError()}
              busy={aiModelBusy()}
              onSelectModel={selectAiModel}
              onSelectEffort={selectAiReasoningEffort}
              onManage={() => openAiSettings("providers")}
              onRefresh={refreshAiProviders}
              onClose={() => aiModelPickerOpen.set(false)}
            />
            {(() => {
              chatRuntimeVersion();
              const chatId = chatRuntime.chatPageConversationId;
              const open = aiBranchDialogOpen() && chatId !== null;
              return (
                <BranchTreeDialog
                  open={open}
                  narrow={narrow()}
                  nodes={chatId === null ? [] : chatRuntime.getNodes(chatId)}
                  activeNodeId={chatId === null ? null : chatRuntime.getActiveNodeId(chatId)}
                  isGenerating={chatId !== null && chatRuntime.isGenerating(chatId)}
                  onActivate={(nodeId) => {
                    if (chatId !== null) return chatRuntime.activateNode(chatId, nodeId);
                  }}
                  onClose={() => aiBranchDialogOpen.set(false)}
                />
              );
            })()}
            <MessageFlightLayer />
          </View>
        }
      >
        <ErrorBoundary
          fallback={(error, reset) => (
            <AppCrashView
              error={error}
              narrow={narrow()}
              onRetry={reset}
              onHome={() => {
                navigate("agenda");
                reset();
              }}
            />
          )}
        >
          <View
            ref={(node: ViewRef | null) => {
              contentAreaRef = node ?? undefined;
            }}
            testID="shell-page-content"
            class="flex-col"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              opacity: pageContentOpacity(),
              clipPath: pageContentClip() ?? "none",
            }}
          >
            {children()}
          </View>
        </ErrorBoundary>
      </AppShell>
      )}
      </View>
      <ContainerTransitionLayer controller={containerMorph} />
      {sessionOverlay()}
      {runOverlay()}
      {runDetail() === null ? null : (
        <RunDetail
          run={runDetail() as RunSummary}
          points={runDetailPoints()}
          loading={runDetailLoading()}
          error={runDetailError()}
          narrow={narrow()}
          opacity={overlayMorphOpacity}
          clipPath={overlayMorphClip}
          onClose={() => {
            runDetail.set(null);
            runDetailPoints.set([]);
            runDetailError.set(null);
          }}
          onRetry={() => {
            const current = runDetail();
            if (current !== null) void openRunDetail(current);
          }}
        />
      )}
      {closeMode() === null ? null : (
        <CloseGuardDialog
          locks={closeLocks()}
          mode={closeMode() as "close" | "quit"}
          busyId={closeBusyId()}
          confirming={closeConfirming()}
          results={closeResults()}
          errors={closeErrors()}
          onStop={(id) => void stopOneLock(id)}
          onOpen={openLock}
          onConfirm={() => void confirmClose()}
          onForce={forceClose}
          onDismiss={dismissClose}
          onHideToTray={isDesktopPlatform && isRunActive() ? hideToTray : undefined}
        />
      )}
      {courseOverlay()}
      {agendaSheetOverlay}
      <AlertDialog
        open={agendaDeleteConfirm() !== null}
        narrow={narrow()}
        title={agendaDeleteConfirm()?.proposal === true ? "忽略这条建议？" : "删除这条日程？"}
        message={`「${agendaDeleteConfirm()?.title ?? ""}」${
          agendaDeleteConfirm()?.proposal === true ? "将不再出现在日程里。" : "删除后无法恢复。"
        }`}
        testID="agenda-delete-dialog"
        onDismiss={() => agendaDeleteConfirm.set(null)}
        actions={[
          {
            id: "cancel",
            label: "取消",
            tone: "default",
            onPress: () => agendaDeleteConfirm.set(null),
          },
          {
            id: "confirm",
            label: agendaDeleteConfirm()?.proposal === true ? "忽略" : "删除",
            tone: "danger",
            onPress: () => {
              const target = agendaDeleteConfirm();
              agendaDeleteConfirm.set(null);
              if (target !== null) void performDeleteAgendaItem(target.itemId, target.proposal);
            },
          },
        ]}
      />
      {timetableSheetsOverlay}
      {appToastOverlay()}
      {focusImmersiveOverlay()}
      {timerConfirmOverlay()}
      <UpdateDialog
        open={updateState().dialogOpen}
        currentVersion={updateState().currentVersion}
        release={updateState().latestRelease}
        platform={process.platform}
        canIgnore={updateState().canIgnore}
        remainingIgnores={updateState().remainingIgnores}
        checking={updateState().checking}
        actionNotice={updateActionNotice()}
        onUpdateNow={(url) => openUpdateUrl(url, "下载链接")}
        onOpenReleasePage={(url) => openUpdateUrl(url, "发布页面")}
        onIgnoreOnce={() => void updateWatcher.ignoreCurrent()}
        onRecheck={() => void updateWatcher.check({ force: true })}
      />
      </View>
      </ErrorBoundary>
    </Window>
  );
}

mount(App);
