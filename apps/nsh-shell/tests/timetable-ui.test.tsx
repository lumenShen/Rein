// 课表完整 UI 与教务登录端到端验收（桌面三栏 1280×820 + 移动窄屏 390×844）：
// - 验证学校适配器选择（默认桂林电子科技大学）、账号密码登录（含尾随句点密码不截断）、
//   课程与考试自动持久化（rein.timetable.v1）并自动投影到日程（rein.local.v1）；
// - 验证周课表、考试安排、全部课程目录、课程/考试详情面板与手工新增/删除流程；
// - 验证移动端窄屏导航入口不破坏既有底栏前 4 槽（日程/运动/营养/AI）。

import { expect, open, test } from "nsh/test";
import type { StubRequest, StubResponse } from "nsh/test";

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function buildMockGuetNetwork(): Record<string, (req: StubRequest) => StubResponse> {
  // 锚定到「本周周一」作为第 1 周起点，确保测试无论在哪天运行，「第 1 周」都是当前教学周，
  // 且即将到来的考试始终在 3 天后（待考状态）。
  const now = new Date();
  const jsDow = now.getDay();
  const isoDow = jsDow === 0 ? 7 : jsDow;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (isoDow - 1));
  const semEnd = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 18 * 7 - 1);
  const examSoon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const examDone = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 10);

  const startYmd = formatLocalYmd(monday);
  const endYmd = formatLocalYmd(semEnd);
  const examSoonYmd = formatLocalYmd(examSoon);
  const examDoneYmd = formatLocalYmd(examDone);

  const semJson = JSON.stringify([
    {
      id: 321,
      code: "2026-2027-1",
      nameZh: "2026-2027 第一学期",
      schoolYear: "2026-2027",
      season: "AUTUMN",
      startDate: startYmd,
      endDate: endYmd,
      weekStartOnSunday: false,
    },
  ]);
  const escapedSemJson = semJson.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const semestersHtml = `
    <html><body><script>
      var semesters = JSON.parse('${escapedSemJson}');
      var currentSemester = {"id":321,"nameZh":"2026-2027 第一学期"};
    </script></body></html>
  `;

  const printData = {
    studentTableVms: [
      {
        id: 880011,
        code: "2600009999",
        name: "林测试",
        grade: "2026",
        department: "计算机与信息安全学院",
        major: "计算机科学与技术",
        adminclass: "26003501",
        credits: 10.5,
        activities: [
          {
            lessonId: 5001,
            lessonCode: "CS201.01",
            courseCode: "CS201",
            courseName: "数据结构与算法",
            teachers: ["王教授"],
            room: "16204",
            building: "第16教学楼",
            campus: "花江校区",
            weekday: 1,
            startUnit: 1,
            endUnit: 2,
            startTime: "08:25",
            endTime: "10:00",
            weekIndexes: [1, 2, 3, 4, 5, 6, 7, 8],
            weeksStr: "1-8",
            credits: 4,
          },
          {
            lessonId: 5002,
            lessonCode: "OS301.01",
            courseCode: "OS301",
            courseName: "操作系统原理",
            teachers: ["刘老师"],
            room: "01308",
            building: "第1教学楼",
            campus: "花江校区",
            weekday: 3,
            startUnit: 3,
            endUnit: 4,
            startTime: "10:25",
            endTime: "12:00",
            weekIndexes: [1, 2, 3, 4, 5, 6],
            weeksStr: "1-6",
            credits: 3.5,
          },
          {
            lessonId: 5003,
            lessonCode: "NET302.01",
            courseCode: "NET302",
            courseName: "计算机网络",
            teachers: ["陈老师"],
            room: "11205",
            building: "第11教学楼",
            campus: "花江校区",
            weekday: 5,
            startUnit: 5,
            endUnit: 6,
            startTime: "14:30",
            endTime: "16:05",
            weekIndexes: [1, 2, 3, 4],
            weeksStr: "1-4",
            credits: 3,
          },
        ],
        arrangedLessonSearchVms: [
          {
            id: 5001,
            code: "CS201.01",
            courseType: { nameZh: "专业核心" },
            courseProperty: { nameZh: "必修" },
            examMode: { nameZh: "闭卷笔试" },
            arrangeExamTypeZh: "集中考试",
            openDepartment: { nameZh: "计算机与信息安全学院" },
          },
        ],
      },
    ],
  };

  const examsHtml = `
    <html><body>
      <table class="table exam-table" id="exams">
        <tbody>
          <tr data-finished="false">
            <td>
              <div class="time ">${examSoonYmd} 09:00~11:00</div>
              <span>花江校区</span> <span>第16教学楼</span> <span>16204</span>
            </td>
            <td>
              <div>数据结构与算法</div>
              <div><span class="tag-span">期末</span></div>
            </td>
            <td>22</td>
            <td>未结束</td>
          </tr>
          <tr data-finished="true">
            <td>
              <div class="time ">${examDoneYmd} 14:30~16:30</div>
              <span>花江校区</span> <span>第1教学楼</span> <span>01308</span>
            </td>
            <td>
              <div>操作系统原理</div>
              <div><span class="tag-span">期中</span></div>
            </td>
            <td>09</td>
            <td>已结束</td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;

  return {
    "GET https://bkjwtest.guet.edu.cn/student/home": () => ({
      status: 200,
      body: "<html>home</html>",
    }),
    "GET https://bkjwtest.guet.edu.cn/student/ldap/login-salt": () => ({
      status: 200,
      headers: { "set-cookie": "SESSION=guet_test_sess; Path=/student" },
      body: "salt-mock-uuid-1234",
    }),
    "POST https://bkjwtest.guet.edu.cn/student/ldap/login": (req) => {
      const payload = JSON.parse(req.body ?? "{}") as { username?: string; password?: string };
      if (!payload.username || !payload.password || payload.password.length < 40) {
        return {
          status: 200,
          body: { result: false, needCaptcha: false, message: "加密密码缺失" },
        };
      }
      return {
        status: 200,
        headers: { "set-cookie": "__pstsid__=guet_live_token; Path=/" },
        body: { result: true, needCaptcha: false },
      };
    },
    "GET https://bkjwtest.guet.edu.cn/student/for-std/course-table/semester/321/print-data*": () => ({
      status: 200,
      body: printData,
    }),
    "GET https://bkjwtest.guet.edu.cn/student/for-std/course-table*": () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: semestersHtml,
    }),
    "GET https://bkjwtest.guet.edu.cn/student/for-std/exam-arrange/info/880011": () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: examsHtml,
    }),
    "GET https://bkjwtest.guet.edu.cn/student/for-std/exam-arrange": () => ({
      status: 302,
      headers: { location: "/student/for-std/exam-arrange/info/880011" },
      body: "",
    }),
  };
}

test("桌面端：桂电账号密码登录同步后，自动保存课程与考试、展示三视图并投影到日程", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: buildMockGuetNetwork(),
  });
  await app.wait(400);

  // 1. 左侧栏进入「课表」
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // 2. 打开教务登录面板并填写真实流程账号/密码（含尾随句点）
  await app.press("id:timetable-empty-login");
  await app.waitFor("教务系统登录");
  expect(app.texts()).toContain("桂林电子科技大学");
  const desktopUsername = app.layout("id:timetable-login-username");
  expect(desktopUsername !== null && !desktopUsername.clipped).toBe(true);

  await app.type("id:timetable-login-username", "2600009999");
  await app.type("id:timetable-login-password", "DemoPass123.");
  await app.press("id:timetable-login-submit");

  // 3. 等待同步完成、登录面板收起并校验课程出现在周课表网格
  await app.waitFor("数据结构与算法", { timeout: 8000 });
  await app.waitFor("教务系统登录", { state: "gone", timeout: 5000 });
  await app.wait(200);
  const weekTexts = app.texts();
  expect(weekTexts).toContain("数据结构与算法");
  expect(weekTexts).toContain("操作系统原理");
  expect(weekTexts).toContain("计算机网络");
  expect(weekTexts.some((t) => t.includes("已自动保存 3 门课程"))).toBe(true);
  expect(weekTexts.some((t) => t.includes("2 场考试"))).toBe(true);

  // 4. 校验 Storage 中已自动持久化课程与考试（rein.timetable.v1）及日程投影（rein.local.v1）
  const stored = app.storage();
  expect(typeof stored["rein.timetable.v1"]).toBe("string");
  const savedDoc = JSON.parse(stored["rein.timetable.v1"]);
  expect(savedDoc.courses.length).toBe(3);
  expect(savedDoc.exams.length).toBe(2);
  expect(savedDoc.account.studentName).toBe("林测试");

  expect(typeof stored["rein.local.v1"]).toBe("string");
  const localAgenda = JSON.parse(stored["rein.local.v1"]);
  const timetableItems = (localAgenda.agenda ?? []).filter(
    (item: { source_plugin?: string }) => item.source_plugin === "rein.timetable",
  );
  // 8 + 6 + 4 节课程 occurrence + 2 场考试 = 20 条日程投影
  expect(timetableItems.length).toBe(20);
  expect(
    timetableItems.some((item: { title?: string }) => item.title?.includes("考试 · 数据结构与算法")),
  ).toBe(true);

  // 5. 切换「考试」视角，验证待考与已结束考试均清晰展示
  await app.press("考试 1");
  await app.waitFor("待考安排");
  const examTexts = app.texts();
  expect(examTexts).toContain("数据结构与算法");
  expect(examTexts).toContain("操作系统原理");
  expect(examTexts).toContain("已结束");

  // 6. 切换「课程」视角，验证全部课程目录与学分统计
  await app.press("课程");
  await app.waitFor("本学期合计 10.5 学分");
  expect(app.texts()).toContain("数据结构与算法");
  expect(app.texts()).toContain("计算机网络");

  // 7. 点开一门课程详情面板并校验完整教务元数据
  await app.press("label:数据结构与算法 周一 第1到2节");
  await app.waitFor("在日程中查看 ↗");
  expect(app.texts()).toContain("王教授");
  expect(app.texts()).toContain("闭卷笔试");
  const teacherRow = app.layout("text:王教授");
  expect(teacherRow !== null && !teacherRow.clipped).toBe(true);

  // 8. 点击「在日程中查看 ↗」跳到日程页，校验已自动投影的数据可切换进入
  await app.press("在日程中查看 ↗");
  await app.waitFor("新建日程");
});

test("移动端窄屏：底栏前四槽位保持不变，可经由更多面板进入课表并手动添加考试", async () => {
  const app = await open("../App.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(400);

  // 验证原有前 4 个直接 Tab 按钮仍在底栏
  expect(app.shows("日程")).toBe(true);
  expect(app.shows("运动")).toBe(true);
  expect(app.shows("营养")).toBe(true);
  expect(app.shows("AI")).toBe(true);

  // 通过「更多」进入「课表」
  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // 手动添加一场考试并确认自动保存（同时校验编辑抽屉在窄屏下完整展开、不被裁切）
  await app.press("手动添加考试");
  await app.waitFor("添加考试");
  const examNameBox = app.layout("label:考试科目");
  const saveExamBox = app.layout("label:保存考试");
  expect(examNameBox !== null && !examNameBox.clipped).toBe(true);
  expect(saveExamBox !== null && !saveExamBox.clipped).toBe(true);
  expect((saveExamBox?.y ?? 999) + (saveExamBox?.height ?? 0)).toBeLessThanOrEqual(844);
  await app.type("label:考试科目", "编译原理");
  await app.press("label:保存考试");
  await app.waitFor("编译原理");

  const stored = app.storage();
  const savedDoc = JSON.parse(stored["rein.timetable.v1"] ?? "{}");
  expect(savedDoc.exams?.length).toBe(1);
  expect(savedDoc.exams?.[0]?.courseName).toBe("编译原理");
});

function buildMockGxustNetwork(): Record<string, (req: StubRequest) => StubResponse> {
  const now = new Date();
  const jsDow = now.getDay();
  const isoDow = jsDow === 0 ? 7 : jsDow;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (isoDow - 1));
  const semEnd = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 18 * 7 - 1);
  const examSoon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 4);
  const startYmd = formatLocalYmd(monday);
  const endYmd = formatLocalYmd(semEnd);
  const examYmd = formatLocalYmd(examSoon);

  // 合法的 1024-bit 测试模数（非真实密钥，仅用于验证正方 modulus/exponent RSA 流程）
  const mockModulus =
    "AJhY5N+9UX+0BF+xz1svFguI4CIDvmQTfINkOZ1HOO3ltBNHGQTUirUPQTyEph/+q/l8b16YYw3I2fyTH6y15s3tHf5jMei+R/20jFRGo5udwVJUwq/RozKQIRzCtPYkXG4YWBnHKhXalZ5K2fhd5i/QtB016nVugH/7eiBDWbKV";
  const mockExponent = "AQAB";

  return {
    "GET https://jwxt.gxust.edu.cn/xtgl/login_slogin.html*": () => ({
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "JSESSIONID=gxust_init; Path=/",
      },
      body: `<form><input type="hidden" id="csrftoken" value="csrf-gxust,csrfgxust" /></form>`,
    }),
    "GET https://jwxt.gxust.edu.cn/xtgl/login_getPublicKey.html*": () => ({
      status: 200,
      body: { modulus: mockModulus, exponent: mockExponent },
    }),
    "POST https://jwxt.gxust.edu.cn/xtgl/login_slogin.html*": (req) => {
      const body = req.body ?? "";
      if (!body.includes("csrftoken=csrf-gxust%2Ccsrfgxust") || !body.includes("yhm=2026000088")) {
        return {
          status: 200,
          body: `<p id="tips">参数校验失败</p>`,
        };
      }
      return {
        status: 302,
        headers: {
          location: "/xtgl/login_slogin.html",
          "set-cookie": "JSESSIONID=gxust_live; Path=/",
        },
        body: "",
      };
    },
    "GET https://jwxt.gxust.edu.cn/kbcx/xskbcx_cxXskbcxIndex.html*": () => ({
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: `<select id="xnm"><option value="2026" selected>2026-2027</option></select><select id="xqm"><option value="3" selected>1</option></select>`,
    }),
    "POST https://jwxt.gxust.edu.cn/kbcx/xskbcxZccx_cxZcByXnxq.html*": () => ({
      status: 200,
      body: [
        { zs: "1", rq: `${startYmd}/${startYmd}` },
        { zs: "18", rq: `${endYmd}/${endYmd}` },
      ],
    }),
    "POST https://jwxt.gxust.edu.cn/kbcx/xskbcx_cxRjc.html*": () => ({
      status: 200,
      body: [
        { jcmc: "1", qssj: "08:20", jssj: "09:00", rsdmc: "上午" },
        { jcmc: "2", qssj: "09:05", jssj: "09:45", rsdmc: "上午" },
        { jcmc: "6", qssj: "14:30", jssj: "15:10", rsdmc: "下午" },
        { jcmc: "7", qssj: "15:15", jssj: "15:55", rsdmc: "下午" },
      ],
    }),
    "POST https://jwxt.gxust.edu.cn/kbcx/xskbcx_cxXsgrkb.html*": () => ({
      status: 200,
      body: {
        xsxx: { XH: "2026000088", XM: "苏测试", ZYMC: "临床医学", BJMC: "临床261", NJDM_ID: "2026" },
        kbList: [
          {
            jxb_id: "55AB309EAA31780DE0637EA0FE0A2A3B",
            kch: "MED101",
            kcmc: "系统解剖学",
            xqj: "1",
            jcs: "1-2",
            zcd: "1-4周",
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
    }),
    "POST https://jwxt.gxust.edu.cn/kwgl/kscx_cxXsksxxIndex.html*": () => ({
      status: 200,
      body: {
        items: [
          {
            kcmc: "系统解剖学",
            ksmc: "2026-2027-1 期末考试",
            kssj: `${examYmd}(09:00-11:00)`,
            cdxqmc: "文昌校区",
            cdmc: "4C501",
            zwh: "16",
          },
        ],
      },
    }),
  };
}

test("桌面端：切换学校适配器为广西科技大学（正方 zftal），登录同步后自动保存课程与考试并按 13 节作息展示", async () => {
  const gxustNet = buildMockGxustNetwork();

  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: gxustNet,
  });
  await app.wait(400);

  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");
  expect(app.texts()).toContain("广西科技大学");

  await app.press("id:timetable-empty-login");
  await app.waitFor("教务系统登录");

  // 选择广西科技大学正方适配器
  await app.press("label:选择 广西科技大学 · 教学管理信息平台");
  await app.type("id:timetable-login-username", "2026000088");
  await app.type("id:timetable-login-password", "DemoZfPass@");
  await app.press("id:timetable-login-submit");

  await app.waitFor("系统解剖学", { timeout: 8000 });
  await app.wait(400);
  const texts = app.texts();
  expect(texts).toContain("广西科技大学");
  expect(texts).toContain("系统解剖学");
  expect(texts).toContain("08:20");
  expect(texts.some((t) => t.includes("已自动保存 1 门课程"))).toBe(true);
  expect(texts.some((t) => t.includes("1 场考试"))).toBe(true);

  const stored = app.storage();
  const savedDoc = JSON.parse(stored["rein.timetable.v1"] ?? "{}");
  expect(savedDoc.account?.systemKind).toBe("gxust-zfsoft-zftal");
  expect(savedDoc.courses?.length).toBe(1);
  expect(savedDoc.exams?.length).toBe(1);
  expect(savedDoc.semesters?.[0]?.periodSlots?.length).toBe(4);

  const localAgenda = JSON.parse(stored["rein.local.v1"] ?? "{}");
  const projected = (localAgenda.agenda ?? []).filter(
    (item: { source_plugin?: string }) => item.source_plugin === "rein.timetable",
  );
  // 4 周课程 occurrence + 1 场考试 = 5 条日程投影
  expect(projected.length).toBe(5);
});

test("移动端 Android：点登录教务系统同步，完整展开适配器与账号密码抽屉并完成同步", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    safeArea: { top: 44, bottom: 24 },
    network: buildMockGuetNetwork(),
  });
  await app.wait(400);

  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  await app.press("id:timetable-empty-login");
  await app.waitFor("教务系统登录");
  await app.wait(300);

  // 回归断言：底部 Sheet 必须完整展开，适配器、账号密码输入、可见开关与确认登录按钮均不得塌缩/裁切。
  const step1 = app.layout("text:1. 选择教务适配器");
  const adapterCard = app.layout("label:选择 桂林电子科技大学 · 本科生教学信息平台");
  const usernameBox = app.layout("id:timetable-login-username");
  const passwordBox = app.layout("id:timetable-login-password");
  const switchBox = app.layout("label:自动保存并投影到日程");
  const submitBox = app.layout("id:timetable-login-submit");

  expect(step1 !== null && !step1.clipped && step1.y < 200).toBe(true);
  expect(adapterCard !== null && !adapterCard.clipped).toBe(true);
  expect(usernameBox !== null && !usernameBox.clipped && usernameBox.y < 600).toBe(true);
  expect(passwordBox !== null && !passwordBox.clipped && passwordBox.y < 680).toBe(true);
  expect(switchBox !== null && switchBox.width >= 40 && switchBox.height >= 24).toBe(true);
  expect(submitBox !== null && !submitBox.clipped).toBe(true);
  expect((submitBox?.y ?? 999) + (submitBox?.height ?? 0)).toBeLessThanOrEqual(844);

  // 完成账号密码登录与同步
  await app.type("id:timetable-login-username", "2600009999");
  await app.type("id:timetable-login-password", "DemoPass123.");
  await app.press("id:timetable-login-submit");

  await app.waitFor("数据结构与算法", { timeout: 8000 });
  await app.waitFor("教务系统登录", { state: "gone", timeout: 5000 });
  await app.wait(200);

  // 点开课程详情抽屉，确认底部动作条可见未裁切
  await app.press("text:操作系统原理");
  await app.waitFor("在日程中查看 ↗");
  const agendaBtn = app.layout("label:在日程页查看课程");
  expect(agendaBtn !== null && !agendaBtn.clipped).toBe(true);
  expect((agendaBtn?.y ?? 999) + (agendaBtn?.height ?? 0)).toBeLessThanOrEqual(844);
});

test("移动端 iOS：直接点击课表页上的适配器芯片，抽屉完整展开并预选该适配器完成同步", async () => {
  const app = await open("../App.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    safeArea: { top: 44, bottom: 34 },
    network: buildMockGxustNetwork(),
  });
  await app.wait(400);

  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  // 直接点击「广西科技大学」适配器芯片
  await app.press("label:使用 广西科技大学 适配器登录");
  await app.waitFor("教务系统登录");
  await app.wait(300);

  // 应自动选中广西科技大学适配器并回填对应教务地址，且完整组件可见
  expect(app.accessibility("label:选择 广西科技大学 · 教学管理信息平台")?.selected).toBe(true);
  expect(app.value("label:教务系统地址")).toBe("https://jwxt.gxust.edu.cn");
  const usernameBox = app.layout("id:timetable-login-username");
  const submitBox = app.layout("id:timetable-login-submit");
  expect(usernameBox !== null && !usernameBox.clipped).toBe(true);
  expect(submitBox !== null && !submitBox.clipped).toBe(true);

  await app.type("id:timetable-login-username", "2026000088");
  await app.type("id:timetable-login-password", "DemoZfPass@");
  await app.press("id:timetable-login-submit");

  await app.waitFor("系统解剖学", { timeout: 8000 });
  const savedDoc = JSON.parse(app.storage()["rein.timetable.v1"] ?? "{}");
  expect(savedDoc.account?.systemKind).toBe("gxust-zfsoft-zftal");
  expect(savedDoc.courses?.length).toBe(1);
});
