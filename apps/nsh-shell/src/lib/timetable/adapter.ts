// 教务系统抽象适配器层：统一接口 + 注册表 + 一键登录同步编排器。
//
// 设计目标：
// - UI 层与持久化层只依赖 `AcademicSystemAdapter` 契约，完全不感知任何具体学校或教务厂商；
// - 新增一所高校教务系统 = 实现 `AcademicSystemAdapter` 并调用 `registerAcademicAdapter()`，
//   学校选择器、登录表单、同步编排器与日程自动投影全部自动适配；
// - 同步编排器自动执行「复用有效会话或密码登录 → 拉学期 → 拉课程 → 拉考试」并按阶段回调进度。

import { AcademicHttpSession, AcademicSessionError, type FetchLike } from "./httpSession";
import type {
  AcademicStudentProfile,
  SchoolSystemInfo,
  TimetableCourseSession,
  TimetableExam,
  TimetablePeriodSlot,
  TimetableSemester,
} from "./types";

export interface AcademicLoginResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly needCaptcha: boolean;
  readonly actionRequired?: "change_password" | "reset_password";
}

export interface AcademicCoursesPayload {
  readonly student: AcademicStudentProfile;
  readonly courses: readonly TimetableCourseSession[];
  readonly periodSlots?: readonly TimetablePeriodSlot[];
}

/** 教务系统统一适配器接口（所有厂商/学校实现此契约）。 */
export interface AcademicSystemAdapter {
  readonly spec: SchoolSystemInfo;
  readonly session: AcademicHttpSession;

  /** 预热登录会话（为需要会话绑定验证码的厂商建 Cookie）。 */
  warmLoginSession(): Promise<void>;

  /** 探测当前 Cookie 会话是否仍有效（true = 有效，false = 已过期）。 */
  probeSession(): Promise<boolean>;

  /** 拉取图形验证码，返回可直接显示在 `<Image>` 的 `data:image/...;base64,...`。 */
  fetchCaptcha(): Promise<string>;

  /** 执行账号密码登录（密码必须原样传递，禁止 trim）。 */
  login(username: string, password: string, captcha?: string): Promise<AcademicLoginResult>;

  /** 拉取可用学期列表并标识当前学期。 */
  fetchSemesters(): Promise<readonly TimetableSemester[]>;

  /** 拉取指定学期的完整课程安排与学生档案。 */
  fetchCourses(semester: TimetableSemester): Promise<AcademicCoursesPayload>;

  /** 拉取考试安排（若厂商支持）。 */
  fetchExams(
    semester: TimetableSemester | null,
    studentId?: string,
  ): Promise<readonly TimetableExam[]>;
}

export type AcademicAdapterFactory = (
  session: AcademicHttpSession,
  spec: SchoolSystemInfo,
) => AcademicSystemAdapter;

interface RegisteredAdapter {
  readonly spec: SchoolSystemInfo;
  readonly factory: AcademicAdapterFactory;
}

const registry = new Map<string, RegisteredAdapter>();

/** 注册一套教务系统适配器。重复注册同一 `kind` 时以最新定义覆盖。 */
export function registerAcademicAdapter(
  spec: SchoolSystemInfo,
  factory: AcademicAdapterFactory,
): void {
  registry.set(spec.kind, { spec, factory });
}

/** 列出所有已注册的学校/教务系统描述（具体高校排在前面，通用厂商模板排在后面）。 */
export function listSchoolSystems(): readonly SchoolSystemInfo[] {
  const all = [...registry.values()].map((entry) => entry.spec);
  const schools = all.filter((s) => !s.kind.endsWith("-custom"));
  const templates = all.filter((s) => s.kind.endsWith("-custom"));
  return [...schools, ...templates];
}

/** 按稳定键查询学校系统信息。 */
export function getSchoolSystem(kind: string): SchoolSystemInfo | null {
  return registry.get(kind)?.spec ?? null;
}

/** 为指定学校与配置构造具体适配器实例。 */
export function createAcademicAdapter(options: {
  readonly systemKind: string;
  readonly baseUrl?: string;
  readonly cookies?: readonly (readonly [string, string])[];
  readonly fetchFn?: FetchLike;
}): AcademicSystemAdapter {
  const entry = registry.get(options.systemKind);
  if (!entry) {
    throw new AcademicSessionError("UNSUPPORTED", `未注册的教务系统适配器：${options.systemKind}`);
  }
  const effectiveBase = options.baseUrl?.trim() || entry.spec.defaultBaseUrl;
  const session = new AcademicHttpSession({
    baseUrl: effectiveBase,
    cookies: options.cookies,
    fetchFn: options.fetchFn,
  });
  return entry.factory(session, entry.spec);
}

export type SyncProgressPhase =
  | "connecting"
  | "authenticating"
  | "semesters"
  | "courses"
  | "exams"
  | "saving";

export interface SyncAcademicOptions {
  readonly systemKind: string;
  readonly baseUrl?: string;
  readonly username: string;
  /** 可选：若已有有效 Cookie 会话可留空；会话失效时必须提供。 */
  readonly password?: string;
  readonly captcha?: string;
  /** 已有持久化的会话 Cookie（优先尝试复用，避免反复触发密码登录）。 */
  readonly existingCookies?: readonly (readonly [string, string])[];
  /** 指定要拉取的学期 ID；留空则自动选用当前学期。 */
  readonly preferredSemesterId?: string | null;
  /** 跳过 Cookie 复用，强制走账号密码登录（切换账号/输入新密码时使用）。 */
  readonly forcePasswordLogin?: boolean;
  readonly fetchFn?: FetchLike;
  readonly onProgress?: (phase: SyncProgressPhase, label: string) => void;
}

export type SyncAcademicOutcome =
  | {
      readonly ok: true;
      readonly spec: SchoolSystemInfo;
      readonly baseUrl: string;
      readonly authMode: "cookie" | "password";
      readonly cookies: readonly (readonly [string, string])[];
      readonly student: AcademicStudentProfile;
      readonly semesters: readonly TimetableSemester[];
      readonly activeSemester: TimetableSemester;
      readonly courses: readonly TimetableCourseSession[];
      readonly exams: readonly TimetableExam[];
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly needCaptcha: boolean;
      readonly captchaDataUrl?: string;
      readonly cookies: readonly (readonly [string, string])[];
      readonly actionRequired?: "change_password" | "reset_password";
    };

/**
 * 一站式教务同步编排：认证（优先复用有效会话，过期再密码登录）→ 学期 → 课程 → 考试。
 *
 * 考试拉取失败不会拖垮课程同步：记录在 `warnings` 中并照常返回已获取的课程数据。
 */
export async function syncAcademicSystem(
  options: SyncAcademicOptions,
): Promise<SyncAcademicOutcome> {
  const adapter = createAcademicAdapter({
    systemKind: options.systemKind,
    baseUrl: options.baseUrl,
    cookies: options.forcePasswordLogin ? undefined : options.existingCookies,
    fetchFn: options.fetchFn,
  });

  const emit = (phase: SyncProgressPhase, label: string) => {
    options.onProgress?.(phase, label);
  };

  let authMode: "cookie" | "password" = "password";
  try {
    let authenticated = false;
    if (!options.forcePasswordLogin && adapter.session.jar.hasSessionTicket()) {
      emit("connecting", "正在验证已有教务会话…");
      authenticated = await adapter.probeSession().catch(() => false);
      if (authenticated) {
        authMode = "cookie";
      } else {
        adapter.session.jar.clear();
      }
    }

    if (!authenticated) {
      if (!options.username.trim()) {
        return {
          ok: false,
          message: "请输入学号或教务账号",
          needCaptcha: false,
          cookies: [],
        };
      }
      if (!options.password) {
        return {
          ok: false,
          message: "教务会话已过期，请输入密码重新登录",
          needCaptcha: false,
          cookies: [],
        };
      }
      emit("authenticating", "正在加密验证教务账号与密码…");
      const loginRes = await adapter.login(
        options.username.trim(),
        options.password,
        options.captcha ?? "",
      );
      if (!loginRes.ok) {
        let captchaDataUrl: string | undefined;
        if (loginRes.needCaptcha) {
          captchaDataUrl = await adapter.fetchCaptcha().catch(() => undefined);
        }
        return {
          ok: false,
          message: loginRes.message ?? "登录失败，请检查账号与密码",
          needCaptcha: loginRes.needCaptcha,
          captchaDataUrl,
          cookies: adapter.session.jar.entries(),
          actionRequired: loginRes.actionRequired,
        };
      }
      authMode = "password";
    }

    emit("semesters", "正在读取学期列表…");
    const semesters = await adapter.fetchSemesters();
    if (semesters.length === 0) {
      return {
        ok: false,
        message: "教务系统未返回任何学期信息",
        needCaptcha: false,
        cookies: adapter.session.jar.entries(),
      };
    }

    const activeSemester =
      (options.preferredSemesterId
        ? semesters.find((s) => s.id === options.preferredSemesterId)
        : undefined) ??
      semesters.find((s) => s.isCurrent) ??
      semesters[0];

    emit("courses", `正在同步 ${activeSemester.name} 课程表…`);
    const coursePayload = await adapter.fetchCourses(activeSemester);
    const enrichedSemester: TimetableSemester =
      coursePayload.periodSlots && coursePayload.periodSlots.length > 0
        ? { ...activeSemester, periodSlots: coursePayload.periodSlots }
        : activeSemester;
    const enrichedSemesters = semesters.map((s) =>
      s.id === enrichedSemester.id ? enrichedSemester : s,
    );

    const warnings: string[] = [];
    let exams: readonly TimetableExam[] = [];
    if (adapter.spec.supportsExams) {
      emit("exams", "正在同步考试安排…");
      try {
        exams = await adapter.fetchExams(enrichedSemester, coursePayload.student.studentId);
      } catch (error) {
        warnings.push(
          `考试安排暂未拉取成功（课程已保留）：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return {
      ok: true,
      spec: adapter.spec,
      baseUrl: adapter.session.baseUrl,
      authMode,
      cookies: adapter.session.jar.entries(),
      student: coursePayload.student,
      semesters: enrichedSemesters,
      activeSemester: enrichedSemester,
      courses: coursePayload.courses,
      exams,
      warnings,
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      needCaptcha: false,
      cookies: adapter.session.jar.entries(),
    };
  }
}
