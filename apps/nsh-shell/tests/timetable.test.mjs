import assert from "node:assert/strict";
import crypto from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  AcademicCookieJar,
  DEFAULT_GUET_PERIODS,
  GUET_EAMS5_PUBLIC_KEY,
  GUET_SYSTEM_INFO,
  GXUST_SYSTEM_INFO,
  buildPeriodAxis,
  buildTimetableAgendaProjections,
  buildWeekColumns,
  computeCurrentWeek,
  decodeZfsoftSemester,
  emptyTimetableDocument,
  encodeZfsoftSemester,
  examCountdown,
  examUnitRange,
  extractZfsoftCsrf,
  extractZfsoftLoginTip,
  getSchoolSystem,
  hideTimetableProjection,
  layoutDayCourseBlocks,
  layoutDayGridItems,
  listSchoolSystems,
  logoutTimetableAccount,
  mergeSyncedTimetable,
  parseEams5ExamsHtml,
  parseEams5PrintData,
  parseEams5SemestersHtml,
  parseTimetableDocument,
  parseWeeksSpec,
  parseZfsoftExamsJson,
  parseZfsoftKbJson,
  parseZfsoftSelectOptions,
  parseZfsoftSlotsJson,
  parseZfsoftUnitRange,
  parseZfsoftWeekIndexes,
  parseZfsoftWeekMask,
  parseZfsoftWeeksJson,
  projectTimetableToAgenda,
  registerAcademicAdapter,
  removeTimetableCourse,
  removeTimetableExam,
  restoreHiddenTimetableProjections,
  shiftClock,
  updateTimetableSettings,
  rsaEncryptSpkiBase64,
  serializeTimetableDocument,
  syncAcademicSystem,
  upsertManualCourse,
  upsertManualExam,
} = await import("../src/lib/timetable/index.ts");

const { LocalStore } = await import("../src/host/local/store.ts");
const { LocalHostApi } = await import("../src/host/local/host.ts");

/* ───────────────────── 1. Pure-JS RSA PKCS#1 v1.5 ───────────────────── */

test("pure-JS RSA PKCS#1 v1.5 encrypts payloads decryptable by Node crypto (including trailing dot)", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 1024,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const base64Spki = publicKey
    .replace(/-----[^-]+-----/g, "")
    .replace(/\s+/g, "");

  const plain = "f88721b5-a74d-4d04-a813-salt-MyPassWord123.";
  const cipher1 = rsaEncryptSpkiBase64(base64Spki, plain);
  const cipher2 = rsaEncryptSpkiBase64(base64Spki, plain);
  assert.notEqual(cipher1, cipher2, "PKCS#1 v1.5 random padding must vary per encryption");

  const dec1 = crypto
    .privateDecrypt(
      { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(cipher1, "base64"),
    )
    .toString("utf8");
  const dec2 = crypto
    .privateDecrypt(
      { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(cipher2, "base64"),
    )
    .toString("utf8");

  assert.equal(dec1, plain);
  assert.equal(dec2, plain);

  // Also verify against GUET's real 1024-bit SPKI public key
  const guetCipher = rsaEncryptSpkiBase64(GUET_EAMS5_PUBLIC_KEY, "salt-test-secret.");
  assert.equal(Buffer.from(guetCipher, "base64").length, 128);
});

/* ───────────────────── 2. Cookie Jar ───────────────────── */

test("AcademicCookieJar parses Set-Cookie headers, honors deleteMe/Max-Age=0, and roundtrips", () => {
  const jar = new AcademicCookieJar();
  jar.absorbRaw("SESSION=abc123; Path=/student; HttpOnly");
  jar.absorbRaw("__pstsid__=tok_999; Path=/; Secure");
  assert.equal(jar.header(), "SESSION=abc123; __pstsid__=tok_999");

  jar.absorbRaw("SESSION=deleteMe; Path=/student");
  assert.equal(jar.header(), "__pstsid__=tok_999");

  jar.absorbRaw("__pstsid__=tok_999; Max-Age=0; Path=/");
  assert.equal(jar.header(), null);

  jar.absorbRaw("SESSION=s1; Path=/");
  jar.absorbRaw("__pstsid__=p2; Path=/");
  const restored = new AcademicCookieJar(jar.entries());
  assert.equal(restored.header(), "SESSION=s1; __pstsid__=p2");
});

/* ───────────────────── 3. EAMS5 HTML/JSON Parsers ───────────────────── */

const SAMPLE_SEMESTERS_HTML = `
<script>
  var semesters = JSON.parse('[{\\"id\\":321,\\"code\\":\\"2026-2027-1\\",\\"nameZh\\":\\"2026-2027 \\u7b2c\\u4e00\\u5b66\\u671f\\",\\"schoolYear\\":\\"2026-2027\\",\\"season\\":\\"AUTUMN\\",\\"startDate\\":\\"2026-09-14\\",\\"endDate\\":\\"2027-01-24\\",\\"weekStartOnSunday\\":false},{\\"id\\":301,\\"code\\":\\"2025-2026-2\\",\\"nameZh\\":\\"2025-2026 \\u7b2c\\u4e8c\\u5b66\\u671f\\",\\"schoolYear\\":\\"2025-2026\\",\\"season\\":\\"SPRING\\",\\"startDate\\":\\"2026-03-02\\",\\"endDate\\":\\"2026-07-05\\",\\"weekStartOnSunday\\":false}]');
  var currentSemester = {"id":321,"nameZh":"2026-2027 第一学期"};
</script>`;

const SAMPLE_PRINT_DATA = {
  studentTableVms: [
    {
      id: 998877,
      code: "2600000001",
      name: "测试同学",
      grade: "2026",
      department: "计算机与信息安全学院",
      major: "软件工程",
      adminclass: "26003501",
      credits: 18.5,
      activities: [
        {
          lessonId: 1001,
          lessonCode: "CS101.01",
          courseCode: "CS101",
          courseName: "数据结构与算法",
          teachers: ["张教授"],
          room: "花江 16204",
          building: "第16教学楼",
          campus: "花江校区",
          weekday: 1,
          startUnit: 1,
          endUnit: 2,
          startTime: "8:25",
          endTime: "10:00",
          weekIndexes: [1, 2, 3, 4, 5, 6, 7, 8],
          weeksStr: "1-8",
          credits: 4,
          limitCount: 80,
          stdCount: 72,
        },
        {
          lessonId: 1002,
          lessonCode: "MATH201.02",
          courseCode: "MATH201",
          courseName: "线性代数",
          teachers: ["李老师", "王助教"],
          room: "花江 01305",
          building: "第1教学楼",
          campus: "花江校区",
          weekday: 3,
          startUnit: 3,
          endUnit: 4,
          startTime: "10:25",
          endTime: "12:00",
          weekIndexes: [1, 3, 5, 7],
          credits: 3,
        },
      ],
      arrangedLessonSearchVms: [
        {
          id: 1001,
          code: "CS101.01",
          courseType: { nameZh: "专业必修", code: "MAJOR" },
          courseProperty: { nameZh: "必修" },
          examMode: { nameZh: "闭卷笔试" },
          arrangeExamTypeZh: "集中考试",
          openDepartment: { nameZh: "计算机与信息安全学院" },
        },
      ],
    },
  ],
};

const SAMPLE_EXAMS_HTML = `
<table class="table table-hover exam-table" id="exams">
  <tbody>
    <tr data-finished="false">
      <td>
        <div class="time ">2027-01-12 09:00~11:00</div>
        <span>花江校区</span> <span>第16教学楼</span> <span>16204</span>
      </td>
      <td>
        <div>数据结构与算法</div>
        <div><span class="tag-span">期末</span></div>
      </td>
      <td>18</td>
      <td>未结束</td>
    </tr>
    <tr data-finished="true">
      <td>
        <div class="time ">2026-11-05 14:30~16:30</div>
        <span>花江校区</span> <span>--</span> <span>--</span>
      </td>
      <td>
        <div>线性代数</div>
        <div><span class="tag-span">期中</span></div>
      </td>
      <td>--</td>
      <td>已结束</td>
    </tr>
  </tbody>
</table>`;

test("EAMS5 parsers handle semesters, print-data courses, and exams HTML accurately", () => {
  const semesters = parseEams5SemestersHtml(SAMPLE_SEMESTERS_HTML, GUET_SYSTEM_INFO.kind);
  assert.equal(semesters.length, 2);
  assert.equal(semesters[0].id, "guet-supwisdom-eams5:321");
  assert.equal(semesters[0].name, "2026-2027 第一学期");
  assert.equal(semesters[0].isCurrent, true);
  assert.equal(semesters[0].totalWeeks, 19);
  assert.equal(semesters[1].isCurrent, false);

  const { student, courses } = parseEams5PrintData(SAMPLE_PRINT_DATA, semesters[0].id);
  assert.equal(student.studentId, "998877");
  assert.equal(student.studentName, "测试同学");
  assert.equal(student.major, "软件工程");
  assert.equal(courses.length, 2);
  assert.equal(courses[0].startTime, "08:25");
  assert.equal(courses[0].courseProperty, "必修");
  assert.equal(courses[0].examCategory, "闭卷笔试");
  assert.equal(courses[1].weeksStr, "1, 3, 5, 7");

  const exams = parseEams5ExamsHtml(SAMPLE_EXAMS_HTML, semesters[0].id);
  assert.equal(exams.length, 2);
  // Upcoming exam sorted chronologically with finished exam
  const dsExam = exams.find((e) => e.courseName === "数据结构与算法");
  assert.ok(dsExam);
  assert.equal(dsExam.date, "2027-01-12");
  assert.equal(dsExam.startTime, "09:00");
  assert.equal(dsExam.endTime, "11:00");
  assert.equal(dsExam.room, "16204");
  assert.equal(dsExam.seatNo, "18");
  assert.equal(dsExam.status, "upcoming");

  const laExam = exams.find((e) => e.courseName === "线性代数");
  assert.ok(laExam);
  assert.equal(laExam.room, undefined);
  assert.equal(laExam.seatNo, undefined);
  assert.equal(laExam.status, "finished");
});

/* ───────────────────── 4. Abstract Adapter & Sync Orchestrator ───────────────────── */

function makeMockResponse(
  body,
  options = {},
) {
  const status = options.status ?? 200;
  const headers = new Headers(options.headers ?? {});
  const textBody = typeof body === "string" ? body : JSON.stringify(body);
  const bytes = new TextEncoder().encode(textBody);
  return {
    status,
    headers,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

function createGuetMockFetch(options = {}) {
  const calls = [];
  let cookieValid = options.cookieValid ?? false;
  return {
    calls,
    async fetchFn(url, init) {
      const method = init?.method ?? "GET";
      const path = new URL(url).pathname;
      const cookieHeader = init?.headers?.Cookie ?? "";
      calls.push({ method, path, cookie: cookieHeader, body: init?.body });

      if (path === "/student/ldap/login-salt") {
        return makeMockResponse("test-salt-uuid-1234", {
          headers: { "set-cookie": "SESSION=prelogin_sess; Path=/student" },
        });
      }
      if (path === "/student/ldap/login") {
        if (options.requireCaptcha && !JSON.parse(init.body).captcha) {
          return makeMockResponse({ result: false, needCaptcha: true, message: "请输入验证码" });
        }
        cookieValid = true;
        return makeMockResponse(
          { result: true, needCaptcha: false },
          { headers: { "set-cookie": "__pstsid__=live_token_abc; Path=/" } },
        );
      }
      if (path === "/student/ldap/login-captcha") {
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return {
          status: 200,
          headers: new Headers({ "content-type": "image/png" }),
          async arrayBuffer() {
            return pngBytes.buffer;
          },
        };
      }
      if (path === "/student/home") {
        if (!cookieValid || !cookieHeader.includes("__pstsid__=live_token_abc")) {
          return makeMockResponse("", { status: 302, headers: { location: "/student/login" } });
        }
        return makeMockResponse("<html>home</html>");
      }
      if (path === "/student/for-std/course-table") {
        if (!cookieValid || !cookieHeader.includes("__pstsid__=live_token_abc")) {
          return makeMockResponse("", { status: 302, headers: { location: "/student/login" } });
        }
        return makeMockResponse(SAMPLE_SEMESTERS_HTML);
      }
      if (path === "/student/for-std/course-table/semester/321/print-data") {
        return makeMockResponse(SAMPLE_PRINT_DATA);
      }
      if (path === "/student/for-std/exam-arrange") {
        if (options.failExams) {
          return makeMockResponse("Server Error", { status: 500 });
        }
        return makeMockResponse("", {
          status: 302,
          headers: { location: "/student/for-std/exam-arrange/info/998877" },
        });
      }
      if (path === "/student/for-std/exam-arrange/info/998877") {
        if (options.failExams) {
          return makeMockResponse("Server Error", { status: 500 });
        }
        return makeMockResponse(SAMPLE_EXAMS_HTML);
      }
      return makeMockResponse("Not Found", { status: 404 });
    },
  };
}

test("syncAcademicSystem supports password login, cookie reuse, captcha, and exam fallback", async () => {
  // 1. Password login
  const mock1 = createGuetMockFetch();
  const phases = [];
  const res1 = await syncAcademicSystem({
    systemKind: GUET_SYSTEM_INFO.kind,
    username: "2600000001",
    password: "SyntheticPassword.",
    fetchFn: mock1.fetchFn,
    onProgress: (phase) => phases.push(phase),
  });
  assert.equal(res1.ok, true);
  if (!res1.ok) return;
  assert.equal(res1.authMode, "password");
  assert.equal(res1.courses.length, 2);
  assert.equal(res1.exams.length, 2);
  assert.equal(res1.warnings.length, 0);
  assert.ok(phases.includes("authenticating"));
  assert.ok(phases.includes("courses"));
  assert.ok(phases.includes("exams"));

  // 2. Cookie reuse (skips login-salt & login)
  const mock2 = createGuetMockFetch({ cookieValid: true });
  const res2 = await syncAcademicSystem({
    systemKind: GUET_SYSTEM_INFO.kind,
    username: "2600000001",
    existingCookies: res1.cookies,
    fetchFn: mock2.fetchFn,
  });
  assert.equal(res2.ok, true);
  if (!res2.ok) return;
  assert.equal(res2.authMode, "cookie");
  assert.equal(mock2.calls.some((c) => c.path.includes("login")), false);

  // 3. Captcha required returns dataUrl
  const mock3 = createGuetMockFetch({ requireCaptcha: true });
  const res3 = await syncAcademicSystem({
    systemKind: GUET_SYSTEM_INFO.kind,
    username: "2600000001",
    password: "SyntheticPassword.",
    fetchFn: mock3.fetchFn,
  });
  assert.equal(res3.ok, false);
  if (res3.ok) return;
  assert.equal(res3.needCaptcha, true);
  assert.ok(res3.captchaDataUrl?.startsWith("data:image/png;base64,"));

  // 4. Exam endpoint 500 degrades gracefully with warning while still returning courses
  const mock4 = createGuetMockFetch({ failExams: true });
  const res4 = await syncAcademicSystem({
    systemKind: GUET_SYSTEM_INFO.kind,
    username: "2600000001",
    password: "SyntheticPassword.",
    fetchFn: mock4.fetchFn,
  });
  assert.equal(res4.ok, true);
  if (!res4.ok) return;
  assert.equal(res4.courses.length, 2);
  assert.equal(res4.exams.length, 0);
  assert.equal(res4.warnings.length, 1);
});

test("registerAcademicAdapter allows adding new school systems without touching core sync logic", async () => {
  const customSpec = {
    kind: "test-custom-school",
    name: "测试高校教务",
    shortName: "测试高校",
    vendor: "custom",
    defaultBaseUrl: "https://jw.example.edu.cn",
    allowCustomBaseUrl: false,
    supportsCaptcha: false,
    supportsExams: true,
    usernamePlaceholder: "学号",
    passwordHint: "教务密码",
  };
  registerAcademicAdapter(customSpec, (session, spec) => ({
    spec,
    session,
    async warmLoginSession() {},
    async probeSession() {
      return false;
    },
    async fetchCaptcha() {
      return "";
    },
    async login() {
      return { ok: true, needCaptcha: false };
    },
    async fetchSemesters() {
      return [
        {
          id: "test-custom-school:2026-1",
          name: "2026 秋季",
          startDate: "2026-09-07",
          endDate: "2027-01-10",
          totalWeeks: 18,
          weekStartOnSunday: false,
          isCurrent: true,
        },
      ];
    },
    async fetchCourses(semester) {
      return {
        student: { studentName: "王五" },
        courses: [
          {
            id: `${semester.id}:c1`,
            semesterId: semester.id,
            courseName: "编译原理",
            teachers: ["陈老师"],
            weekday: 2,
            startUnit: 1,
            endUnit: 2,
            startTime: "08:00",
            endTime: "09:40",
            weeks: [1, 2],
            weeksStr: "1-2",
            colorIndex: 1,
            source: "synced",
          },
        ],
      };
    },
    async fetchExams() {
      return [];
    },
  }));

  assert.equal(getSchoolSystem("test-custom-school")?.shortName, "测试高校");
  assert.ok(listSchoolSystems().some((s) => s.kind === "guet-supwisdom-eams5"));
  const outcome = await syncAcademicSystem({
    systemKind: "test-custom-school",
    username: "20260001",
    password: "secret",
  });
  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.courses[0].courseName, "编译原理");
  }
});

/* ───────────────────── 5. Calendar Math, Store & Idempotent Agenda Projection ───────────────────── */

test("dates helpers compute teaching weeks, week columns, exam countdown, and overlap layouts", () => {
  const sem = {
    id: "sem1",
    name: "2026-2027 第一学期",
    startDate: "2026-09-14",
    endDate: "2027-01-24",
    totalWeeks: 19,
    weekStartOnSunday: false,
    isCurrent: true,
  };
  assert.deepEqual(computeCurrentWeek(sem, new Date(2026, 8, 10)), {
    week: 1,
    inTerm: false,
    phase: "before",
  });
  assert.deepEqual(computeCurrentWeek(sem, new Date(2026, 8, 14)), {
    week: 1,
    inTerm: true,
    phase: "in_term",
  });
  assert.deepEqual(computeCurrentWeek(sem, new Date(2026, 8, 28)), {
    week: 3,
    inTerm: true,
    phase: "in_term",
  });

  const cols = buildWeekColumns(sem, 1, new Date(2026, 8, 16));
  assert.equal(cols.length, 7);
  assert.equal(cols[0].dateKey, "2026-09-14");
  assert.equal(cols[2].isToday, true);

  assert.deepEqual(parseWeeksSpec("1-3, 5, 7-9(单)"), [1, 2, 3, 5, 7, 9]);

  const urgent = examCountdown(
    {
      id: "e1",
      courseName: "算法",
      examKind: "期末",
      date: "2026-09-18",
      startTime: "09:00",
      endTime: "11:00",
      status: "upcoming",
      source: "synced",
    },
    new Date(2026, 8, 16, 10, 0),
  );
  assert.equal(urgent.days, 2);
  assert.equal(urgent.urgency, "urgent");

  const blocks = layoutDayCourseBlocks([
    {
      id: "a",
      semesterId: "sem1",
      courseName: "A",
      teachers: [],
      weekday: 1,
      startUnit: 1,
      endUnit: 2,
      startTime: "08:25",
      endTime: "10:00",
      weeks: [1],
      weeksStr: "1",
      colorIndex: 0,
      source: "synced",
    },
    {
      id: "b",
      semesterId: "sem1",
      courseName: "B",
      teachers: [],
      weekday: 1,
      startUnit: 2,
      endUnit: 3,
      startTime: "09:15",
      endTime: "11:10",
      weeks: [1],
      weeksStr: "1",
      colorIndex: 1,
      source: "synced",
    },
    {
      id: "c",
      semesterId: "sem1",
      courseName: "C",
      teachers: [],
      weekday: 1,
      startUnit: 5,
      endUnit: 6,
      startTime: "14:30",
      endTime: "16:05",
      weeks: [1],
      weeksStr: "1",
      colorIndex: 2,
      source: "synced",
    },
  ]);
  assert.equal(blocks.find((x) => x.session.id === "a")?.cols, 2);
  assert.equal(blocks.find((x) => x.session.id === "b")?.cols, 2);
  assert.equal(blocks.find((x) => x.session.id === "c")?.cols, 1);

  // 考试节次映射：上午 / 下午 / 晚间 / 午休空档回落
  assert.deepEqual(
    examUnitRange({ startTime: "14:30", endTime: "16:30" }, DEFAULT_GUET_PERIODS),
    { startUnit: 5, endUnit: 6 },
  );
  assert.deepEqual(
    examUnitRange({ startTime: "09:00", endTime: "11:00" }, DEFAULT_GUET_PERIODS),
    { startUnit: 1, endUnit: 3 },
  );
  assert.deepEqual(
    examUnitRange({ startTime: "19:30", endTime: "21:15" }, DEFAULT_GUET_PERIODS),
    { startUnit: 9, endUnit: 11 },
  );
  const noonSpan = examUnitRange({ startTime: "12:30", endTime: "14:00" }, DEFAULT_GUET_PERIODS);
  assert.ok(noonSpan.startUnit >= 1 && noonSpan.endUnit <= DEFAULT_GUET_PERIODS.length);

  // 同日课程与考试重叠时应分列并排，互不遮盖
  const combined = layoutDayGridItems([
    {
      kind: "course",
      startUnit: 5,
      endUnit: 6,
      sortKey: "程序设计基础",
      session: {
        id: "c1",
        semesterId: "sem1",
        courseName: "程序设计基础",
        teachers: [],
        weekday: 4,
        startUnit: 5,
        endUnit: 6,
        startTime: "14:30",
        endTime: "16:05",
        weeks: [14],
        weeksStr: "14",
        colorIndex: 0,
        source: "synced",
      },
    },
    {
      kind: "exam",
      startUnit: 5,
      endUnit: 6,
      sortKey: "14:30 健康教育",
      exam: {
        id: "e1",
        courseName: "健康教育",
        examKind: "期末",
        date: "2026-12-17",
        startTime: "14:30",
        endTime: "16:30",
        status: "upcoming",
        source: "synced",
      },
    },
  ]);
  assert.equal(combined.length, 2);
  assert.equal(combined[0].cols, 2);
  assert.equal(combined[1].cols, 2);
  assert.notEqual(combined[0].col, combined[1].col);
});

test("store merge preserves manual items, survives corrupt JSON fields, and projects idempotently to Agenda", async () => {
  // Start with manual course & manual exam
  let doc = emptyTimetableDocument();
  doc = upsertManualCourse(doc, {
    courseName: "自习研讨",
    teachers: ["导师"],
    room: "图书馆 402",
    weekday: 5,
    startUnit: 5,
    endUnit: 6,
    startTime: "14:30",
    endTime: "16:05",
    weeks: [1, 2],
  });
  doc = upsertManualExam(doc, {
    courseName: "英语六级",
    examKind: "等级考试",
    date: "2026-12-19",
    startTime: "15:00",
    endTime: "17:25",
    room: "第3教学楼 301",
  });

  // Merge synced GUET result
  const mock = createGuetMockFetch();
  const synced = await syncAcademicSystem({
    systemKind: GUET_SYSTEM_INFO.kind,
    username: "2600000001",
    password: "SyntheticPassword.",
    fetchFn: mock.fetchFn,
  });
  assert.equal(synced.ok, true);
  if (!synced.ok) return;

  doc = mergeSyncedTimetable(doc, synced, {
    username: "2600000001",
    password: "SyntheticPassword.",
    rememberPassword: false,
    now: 1_780_000_000_000,
  });

  // Password must NOT be saved when rememberPassword=false
  assert.equal(doc.account?.savedPassword, undefined);
  // Both synced AND manual courses/exams are preserved!
  assert.equal(doc.courses.some((c) => c.courseName === "数据结构与算法"), true);
  assert.equal(doc.courses.some((c) => c.courseName === "自习研讨"), true);
  assert.equal(doc.exams.some((e) => e.courseName === "数据结构与算法"), true);
  assert.equal(doc.exams.some((e) => e.courseName === "英语六级"), true);

  // Roundtrip serialization + corrupt-item fault tolerance
  const serialized = serializeTimetableDocument(doc);
  const injected = JSON.parse(serialized);
  injected.courses.push({ id: "bad", courseName: "broken" });
  const recovered = parseTimetableDocument(JSON.stringify(injected));
  assert.equal(recovered.courses.length, doc.courses.length);
  assert.equal(recovered.exams.length, doc.exams.length);

  // Idempotent projection into LocalStore (both courses & exams)
  const mem = new Map();
  const kv = {
    async getItem(k) {
      return mem.get(k) ?? null;
    },
    async setItem(k, v) {
      mem.set(k, v);
    },
    async removeItem(k) {
      mem.delete(k);
    },
  };
  const store = new LocalStore(kv, () => 1_780_000_000_000);
  const hostApi = new LocalHostApi(store, () => 1_780_000_000_000);

  const expectedTargets = buildTimetableAgendaProjections(doc);
  // 8 weeks (数据结构) + 4 weeks (线性代数) + 3 exams (2 synced + 1 manual) = 15
  assert.equal(expectedTargets.length, 15);
  assert.equal(expectedTargets.filter((t) => t.kind === "exam").length, 3);
  assert.equal(expectedTargets.filter((t) => t.kind === "course").length, 12);

  const first = await projectTimetableToAgenda({
    doc,
    api: hostApi,
    localStore: store,
    isLocalBackend: true,
  });
  assert.equal(first.written, 15);
  assert.equal(first.removed, 0);
  assert.equal(first.errors.length, 0);

  // Add user annotation (note) to a projected exam, then re-project → note must survive & 0 writes!
  const beforeList = await hostApi.listAgenda();
  const projectedExam = beforeList.items.find((i) => i.title.includes("考试 · 数据结构与算法"));
  assert.ok(projectedExam);
  assert.equal(projectedExam.priority, "high");
  assert.equal(projectedExam.source_plugin, "rein.timetable");

  const second = await projectTimetableToAgenda({
    doc,
    api: hostApi,
    localStore: store,
    isLocalBackend: true,
  });
  assert.equal(second.written, 0);
  assert.equal(second.skippedUnchanged, 15);
  assert.equal(second.removed, 0);

  // Logout with clearSyncedData removes synced courses/exams and cleans stale agenda projections
  const cleared = logoutTimetableAccount(doc, { clearSyncedData: true });
  assert.equal(cleared.account, null);
  assert.equal(cleared.courses.every((c) => c.source === "manual"), true);
  assert.equal(cleared.exams.every((e) => e.source === "manual"), true);

  const third = await projectTimetableToAgenda({
    doc: cleared,
    api: hostApi,
    localStore: store,
    isLocalBackend: true,
  });
  // Only manual exam remains projected (manual course lives in default semester, not active GUET semester)
  assert.equal(third.removed, 14);

  // Manual deletion removes items cleanly
  const noManualCourse = removeTimetableCourse(cleared, cleared.courses[0].id);
  const noManualExam = removeTimetableExam(noManualCourse, cleared.exams[0].id);
  assert.equal(noManualExam.courses.length, 0);
  assert.equal(noManualExam.exams.length, 0);
});

/* ───────────────────── 6. GXUST / ZFSoft zftal-ui-v5 Adapter ───────────────────── */

test("ZFSoft parsers handle GXUST login HTML, week texts/bitmasks, 13 period slots, kbList, and exams JSON", () => {
  // Registry puts GUET & GXUST ahead of generic templates
  const systems = listSchoolSystems();
  assert.equal(systems[0].kind, GUET_SYSTEM_INFO.kind);
  assert.equal(systems[1].kind, GXUST_SYSTEM_INFO.kind);

  // Semester encoding roundtrip
  assert.equal(encodeZfsoftSemester(2026, 3), 202603);
  assert.deepEqual(decodeZfsoftSemester(202603), [2026, 3]);

  // CSRF & login tip extraction
  const loginHtml = `<input type="hidden" id="csrftoken" name="csrftoken" value="abc-123,abc123"/><p id="tips" class="bg_danger"><span></span>用户名或密码不正确，请重新输入！</p>`;
  assert.equal(extractZfsoftCsrf(loginHtml), "abc-123,abc123");
  assert.equal(extractZfsoftLoginTip(loginHtml), "用户名或密码不正确，请重新输入！");

  // Select options
  const selHtml = `<select id="xnm"><option value="2026" selected="selected">2026-2027</option><option value="2025">2025-2026</option></select>`;
  const opts = parseZfsoftSelectOptions(selHtml, "xnm");
  assert.equal(opts.length, 2);
  assert.equal(opts[0].value, 2026);
  assert.equal(opts[0].selected, true);

  // Week texts & bitmask fallback
  assert.deepEqual(parseZfsoftWeekIndexes("6-18周"), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual(parseZfsoftWeekIndexes("6-12周,14-16周"), [6, 7, 8, 9, 10, 11, 12, 14, 15, 16]);
  assert.deepEqual(parseZfsoftWeekIndexes("1-8周(单)"), [1, 3, 5, 7]);
  assert.deepEqual(parseZfsoftWeekIndexes("1-8周（双）"), [2, 4, 6, 8]);
  assert.deepEqual(parseZfsoftWeekMask(262112), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  assert.deepEqual(parseZfsoftUnitRange("1-2"), [1, 2]);
  assert.deepEqual(parseZfsoftUnitRange("11"), [11, 11]);

  // Weeks range & 13 slots
  const wkRange = parseZfsoftWeeksJson([
    { zs: "1", rq: "2026-09-07/2026-09-13" },
    { zs: "19", rq: "2027-01-11/2027-01-17" },
  ]);
  assert.deepEqual(wkRange, { startDate: "2026-09-07", endDate: "2027-01-17", totalWeeks: 19 });

  const slots = parseZfsoftSlotsJson([
    { jcmc: "1", qssj: "08:20", jssj: "09:00", rsdmc: "上午" },
    { jcmc: "2", qssj: "09:05", jssj: "09:45", rsdmc: "上午" },
    { jcmc: "6", qssj: "14:30", jssj: "15:10", rsdmc: "下午" },
    { jcmc: "11", qssj: "19:30", jssj: "20:10", rsdmc: "晚上" },
  ]);
  assert.equal(slots.length, 4);
  const axis = buildPeriodAxis([], slots);
  assert.equal(axis.find((p) => p.unit === 1)?.startTime, "08:20");
  assert.equal(axis.find((p) => p.unit === 6)?.sectionBreakBefore, "下午");
  assert.equal(axis.find((p) => p.unit === 11)?.sectionBreakBefore, "晚上");

  // kbList parsing
  const kb = parseZfsoftKbJson(
    {
      xsxx: { XH: "2026000001", XM: "测试医学生", ZYMC: "临床医学", BJMC: "临床261", NJDM_ID: "2026" },
      kbList: [
        {
          jxb_id: "55AB309EAA31780DE0637EA0FE0A2A3B",
          kch: "MED101",
          kcmc: "系统解剖学",
          xqj: "1",
          jcs: "1-2",
          zcd: "6-8周",
          cdmc: "4C501",
          lh: "第4教学楼",
          xqmc: "文昌校区",
          xm: "张教授,纪老师",
          xf: "5",
          kclbmc: "专业课",
          khfsmc: "考试",
        },
      ],
    },
    "gxust-zfsoft-zftal:202603",
    slots,
  );
  assert.equal(kb.student.major, "临床医学");
  assert.equal(kb.courses.length, 1);
  assert.equal(kb.courses[0].startTime, "08:20");
  assert.equal(kb.courses[0].endTime, "09:45");
  assert.deepEqual(kb.courses[0].teachers, ["张教授", "纪老师"]);
  assert.deepEqual(kb.courses[0].weeks, [6, 7, 8]);

  // ZFSoft exams JSON parsing (both standard kssj and separate ksrq)
  const exams = parseZfsoftExamsJson(
    {
      items: [
        {
          kcmc: "系统解剖学",
          ksmc: "2026-2027-1 期末考试",
          kssj: "2027-01-12(09:00-11:00)",
          cdxqmc: "文昌校区",
          cdmc: "4C501",
          zwh: "15",
          khfs: "闭卷",
        },
        {
          kcmc: "医用化学",
          ksmc: "期中测验",
          ksrq: "2026-11-10",
          kssj: "14:30-16:30",
          xqmc: "文昌校区",
          cdmc: "3A202",
          zwh: "04",
        },
      ],
    },
    "gxust-zfsoft-zftal:202603",
    new Date(2026, 11, 14),
  );
  assert.equal(exams.length, 2);
  assert.equal(exams[0].courseName, "系统解剖学");
  assert.equal(exams[0].examKind, "期末");
  assert.equal(exams[0].date, "2027-01-12");
  assert.equal(exams[0].startTime, "09:00");
  assert.equal(exams[0].endTime, "11:00");
  assert.equal(exams[0].seatNo, "15");
  assert.equal(exams[0].status, "upcoming");
  assert.equal(exams[1].courseName, "医用化学");
  assert.equal(exams[1].status, "finished");
});

test("syncAcademicSystem completes GXUST ZFSoft RSA login, semesters, courses, exams, and cookie reuse", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
  const jwk = publicKey.export({ format: "jwk" });
  const modulusB64 = Buffer.from(jwk.n, "base64url").toString("base64");
  const exponentB64 = Buffer.from(jwk.e, "base64url").toString("base64");

  let loggedIn = false;
  let decryptedPassword = "";
  const fetchFn = async (url, init) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname;
    const cookie = init?.headers?.Cookie ?? "";

    if (path === "/xtgl/login_slogin.html" && method === "GET") {
      return makeMockResponse(
        `<input type="hidden" id="csrftoken" value="csrf-aaa,csrfaaa"/>`,
        { headers: { "set-cookie": "JSESSIONID=zf_sess_1; Path=/" } },
      );
    }
    if (path === "/xtgl/login_getPublicKey.html") {
      return makeMockResponse({ modulus: modulusB64, exponent: exponentB64 });
    }
    if (path === "/xtgl/login_slogin.html" && method === "POST") {
      const params = new URLSearchParams(init.body);
      assert.equal(params.get("csrftoken"), "csrf-aaa,csrfaaa");
      const mms = params.getAll("mm");
      assert.equal(mms.length, 2);
      decryptedPassword = crypto
        .privateDecrypt(
          { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
          Buffer.from(mms[0], "base64"),
        )
        .toString("utf8");
      loggedIn = true;
      return makeMockResponse("", {
        status: 302,
        headers: {
          location: "/xtgl/login_slogin.html",
          "set-cookie": "JSESSIONID=zf_live_2; Path=/",
        },
      });
    }
    if (path === "/xtgl/index_cxYhxxIndex.html") {
      return loggedIn && cookie.includes("JSESSIONID=zf_live_2")
        ? makeMockResponse("<html>ok</html>")
        : makeMockResponse("", { status: 302, headers: { location: "/xtgl/login_slogin.html" } });
    }
    if (path === "/kbcx/xskbcx_cxXskbcxIndex.html") {
      return makeMockResponse(
        `<select id="xnm"><option value="2026" selected>2026-2027</option></select><select id="xqm"><option value="3" selected>1</option></select>`,
      );
    }
    if (path === "/kbcx/xskbcxZccx_cxZcByXnxq.html") {
      return makeMockResponse([
        { zs: "1", rq: "2026-09-07/2026-09-13" },
        { zs: "19", rq: "2027-01-11/2027-01-17" },
      ]);
    }
    if (path === "/kbcx/xskbcx_cxRjc.html") {
      return makeMockResponse([
        { jcmc: "1", qssj: "08:20", jssj: "09:00", rsdmc: "上午" },
        { jcmc: "2", qssj: "09:05", jssj: "09:45", rsdmc: "上午" },
      ]);
    }
    if (path === "/kbcx/xskbcx_cxXsgrkb.html") {
      return makeMockResponse({
        xsxx: { XH: "2026000001", XM: "测试同学", ZYMC: "临床医学" },
        kbList: [
          {
            jxb_id: "JXB001",
            kch: "MED101",
            kcmc: "系统解剖学",
            xqj: "1",
            jcs: "1-2",
            zcd: "1-4周",
            cdmc: "4C501",
            xm: "张教授",
            xf: "5",
          },
        ],
      });
    }
    if (path === "/kwgl/kscx_cxXsksxxIndex.html") {
      return makeMockResponse({
        items: [
          {
            kcmc: "系统解剖学",
            ksmc: "期末考试",
            kssj: "2027-01-12(09:00-11:00)",
            cdxqmc: "文昌校区",
            cdmc: "4C501",
            zwh: "11",
          },
        ],
      });
    }
    return makeMockResponse("Not Found", { status: 404 });
  };

  const passOutcome = await syncAcademicSystem({
    systemKind: GXUST_SYSTEM_INFO.kind,
    username: "2026000001",
    password: "SyntheticPassword@",
    fetchFn,
  });
  assert.equal(passOutcome.ok, true);
  if (!passOutcome.ok) return;
  assert.equal(decryptedPassword, "SyntheticPassword@");
  assert.equal(passOutcome.authMode, "password");
  assert.equal(passOutcome.courses.length, 1);
  assert.equal(passOutcome.exams.length, 1);
  assert.equal(passOutcome.activeSemester.periodSlots?.length, 2);

  // Cookie reuse without password
  const cookieOutcome = await syncAcademicSystem({
    systemKind: GXUST_SYSTEM_INFO.kind,
    username: "2026000001",
    existingCookies: passOutcome.cookies,
    fetchFn,
  });
  assert.equal(cookieOutcome.ok, true);
  if (!cookieOutcome.ok) return;
  assert.equal(cookieOutcome.authMode, "cookie");
  assert.equal(cookieOutcome.courses.length, 1);
  assert.equal(cookieOutcome.exams.length, 1);
});
/* ───────────────────── 7. 时间校准与「课表注册的日程」生命周期 ───────────────────── */

test("time offset clamps, shifts the axis label, and moves every projection by the same minutes", () => {
  // 时钟换算：跨零点回绕，空串原样返回（缺时刻的节次不该被写成 00:10）。
  assert.equal(shiftClock("08:25", 10), "08:35");
  assert.equal(shiftClock("8:25", 10), "08:35");
  assert.equal(shiftClock("23:55", 10), "00:05");
  assert.equal(shiftClock("08:25", -30), "07:55");
  assert.equal(shiftClock("", 10), "");

  let doc = emptyTimetableDocument();
  assert.equal(doc.settings.timeOffsetMin, 0);
  assert.equal(doc.settings.autoSyncOnStart, true);
  assert.deepEqual(doc.hiddenProjections, []);

  // 夹进 [-30, +120] 并按分钟取整；非法值退回「不校准」。
  assert.equal(updateTimetableSettings(doc, { timeOffsetMin: 999 }).settings.timeOffsetMin, 120);
  assert.equal(updateTimetableSettings(doc, { timeOffsetMin: -999 }).settings.timeOffsetMin, -30);
  assert.equal(updateTimetableSettings(doc, { timeOffsetMin: 7.6 }).settings.timeOffsetMin, 8);
  assert.equal(updateTimetableSettings(doc, { timeOffsetMin: Number.NaN }).settings.timeOffsetMin, 0);

  // 设置与被隐藏的投影都要落盘往返。
  const roundTrip = parseTimetableDocument(
    serializeTimetableDocument(
      hideTimetableProjection(updateTimetableSettings(doc, { timeOffsetMin: 10 }), "timetable:course:a:w1"),
    ),
  );
  assert.equal(roundTrip.settings.timeOffsetMin, 10);
  assert.deepEqual(roundTrip.hiddenProjections, ["timetable:course:a:w1"]);
  // 老文档（没有 settings / hiddenProjections）解析成默认值，不炸。
  const legacy = parseTimetableDocument(JSON.stringify({ version: 1, semesters: [], courses: [], exams: [] }));
  assert.equal(legacy.settings.timeOffsetMin, 0);
  assert.equal(legacy.settings.autoSyncOnStart, true);
  assert.deepEqual(legacy.hiddenProjections, []);

  // 左侧时间轴：没有课也走桂电标准作息兜底，偏移只改显示。
  const axis = buildPeriodAxis([], undefined, 10);
  assert.equal(axis[0].startTime, "08:35");
  assert.equal(axis[0].endTime, "09:20");
  assert.equal(buildPeriodAxis([], undefined)[0].startTime, "08:25");

  // 投影：课程与考试一起后移同样的分钟数。
  doc = upsertManualCourse(emptyTimetableDocument(), {
    courseName: "时间校准课",
    teachers: [],
    weekday: 1,
    startUnit: 1,
    endUnit: 2,
    startTime: "08:25",
    endTime: "10:00",
    weeks: [1, 2],
  });
  doc = upsertManualExam(doc, {
    courseName: "时间校准考试",
    examKind: "期末",
    date: "2030-01-05",
    startTime: "09:00",
    endTime: "11:00",
  });
  const base = buildTimetableAgendaProjections(doc);
  const shifted = buildTimetableAgendaProjections(updateTimetableSettings(doc, { timeOffsetMin: 10 }));
  assert.equal(base.length, 3);
  for (let i = 0; i < base.length; i += 1) {
    assert.equal(shifted[i].input.start_at_utc - base[i].input.start_at_utc, 10 * 60_000);
    assert.equal(shifted[i].input.end_at_utc - base[i].input.end_at_utc, 10 * 60_000);
  }
});

test("timetable projections follow their lifecycle: past becomes completed, settled stays settled, deleted stays deleted", async () => {
  let doc = upsertManualCourse(emptyTimetableDocument(), {
    courseName: "生命周期课",
    teachers: [],
    weekday: 1,
    startUnit: 1,
    endUnit: 2,
    startTime: "08:25",
    endTime: "10:00",
    weeks: [1, 2],
  });
  doc = upsertManualExam(doc, {
    courseName: "生命周期考试",
    examKind: "期末",
    date: "2030-01-05",
    startTime: "09:00",
    endTime: "11:00",
  });

  const targets = buildTimetableAgendaProjections(doc);
  const courseItems = targets.filter((t) => t.kind === "course");
  assert.equal(courseItems.length, 2);
  const firstOccurrence = courseItems[0];
  const lastOccurrence = courseItems[1];

  // 1. 上过的课自动「已完成」：第 1 周结束之后它就是 completed，第 2 周还是 confirmed。
  const afterFirst = firstOccurrence.input.end_at_utc + 60_000;
  const atAfterFirst = buildTimetableAgendaProjections(doc, afterFirst);
  assert.equal(
    atAfterFirst.find((t) => t.entityId === firstOccurrence.entityId)?.input.status,
    "completed",
  );
  assert.equal(
    atAfterFirst.find((t) => t.entityId === lastOccurrence.entityId)?.input.status,
    "confirmed",
  );
  // 考试考完之后同理（不等教务回写状态）。
  const examTarget = targets.find((t) => t.kind === "exam");
  const afterExam = buildTimetableAgendaProjections(doc, examTarget.input.end_at_utc + 60_000);
  assert.equal(afterExam.find((t) => t.entityId === examTarget.entityId)?.input.status, "completed");

  // 2. 用户点了「标记完成」的那一条，下一次投射不能把它改回 confirmed。
  const mem = new Map();
  const kv = {
    async getItem(k) {
      return mem.get(k) ?? null;
    },
    async setItem(k, v) {
      mem.set(k, v);
    },
    async removeItem(k) {
      mem.delete(k);
    },
  };
  const store = new LocalStore(kv, () => 1_780_000_000_000);
  const hostApi = new LocalHostApi(store, () => 1_780_000_000_000);
  const now = () => afterFirst;
  const opts = { doc, api: hostApi, localStore: store, isLocalBackend: true, now };

  const first = await projectTimetableToAgenda(opts);
  assert.equal(first.totalTargets, 3);

  const stored = (await hostApi.listAgenda()).items.find(
    (item) => item.source_entity_id === lastOccurrence.entityId,
  );
  assert.ok(stored);
  await hostApi.saveAgendaItem({
    item_id: stored.item_id,
    title: stored.title,
    start_at_utc: stored.start_at_utc,
    end_at_utc: stored.end_at_utc,
    all_day: false,
    status: "completed",
    priority: "normal",
    source_plugin: "rein.timetable",
    source_entity_id: lastOccurrence.entityId,
  });

  const second = await projectTimetableToAgenda(opts);
  assert.equal(second.written, 0, "已完成的投影不该被重新写成 confirmed");
  const stillCompleted = (await hostApi.listAgenda()).items.find(
    (item) => item.source_entity_id === lastOccurrence.entityId,
  );
  assert.equal(stillCompleted.status, "completed");

  // 3. 用户在日程里删掉的那一条不再复活（记进 hiddenProjections）。
  const hiddenDoc = hideTimetableProjection(doc, lastOccurrence.entityId);
  assert.equal(buildTimetableAgendaProjections(hiddenDoc).length, 2);
  const third = await projectTimetableToAgenda({ ...opts, doc: hiddenDoc });
  assert.equal(third.removed, 1);
  assert.equal(
    (await hostApi.listAgenda()).items.some(
      (item) => item.source_entity_id === lastOccurrence.entityId,
    ),
    false,
  );

  // 4. 恢复后重新写回；删课与清数据会把对应的抑制记录一起丢掉。
  const restored = await projectTimetableToAgenda({ ...opts, doc: restoreHiddenTimetableProjections(hiddenDoc) });
  assert.equal(restored.written, 1);
  assert.deepEqual(removeTimetableCourse(hiddenDoc, doc.courses[0].id).hiddenProjections, []);
  const cleared = logoutTimetableAccount(hiddenDoc, { clearSyncedData: true });
  assert.deepEqual(cleared.hiddenProjections, []);
});

