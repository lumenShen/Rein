# 日程条目详情插槽与来源双向绑定

状态：**已落地（2026-12-13）**。本文说明三件事：

1. 日程详情面板里的「具体消息」是怎么装进去的（**插槽**）；
2. 用户自定义日程与导入日程为什么共用一套布局（**一个模型，两种可编辑性**）；
3. 其它插件导入的日程如何与壳**双向修改、保持绑定**（写回、冲突、版本、插件接入清单）。

相关实现：`crates/domain/src/agenda.rs`（字段与校验）、`apps/server/src/routes_agenda.rs`（读侧
`item_view`）、`apps/server/src/routes_agenda_write/`（PATCH 写路径）、
`apps/nsh-shell/src/pages/agenda/ItemSheet.tsx`（面板）、`apps/nsh-shell/src/lib/agendaBinding.ts`、
`apps/nsh-shell/src/lib/agendaRecurrence.ts`。

---

## 1. 一个投影，两种可编辑性

日程页只存 **occurrence 投影行**（一条记录 = 一次发生），标题 / 时间 / 状态来自来源插件。
原先的问题是：导入的课程「只有标题和时间」，用户点开面板只看到一个「更多信息」，里面三行
（状态 / 优先级 / 来源）——教室、周次、附件、打卡全都不存在。原因不是插件没数据，而是：

- 领域 `AgendaItem` 没有位置、附件、打卡、插件字段这些位置；
- 读侧 `item_view` 没输出它们；
- 壳的 `AgendaSheetItem` 没声明它们，所以就算有也画不出来。

2026-12-13 起三者补齐。新增字段全部带 `serde(default, skip_serializing_if)`：老事件载荷
形状不变，读侧字段恒在（值可为 `null` / `[]`），调用方不需要猜「缺键是什么意思」。

### 1.1 字段与槽位

| 字段 | 归属 | 壳里的位置 | 说明 |
|---|---|---|---|
| `title / start_at_utc / end_at_utc / all_day / recurrence` | 业务字段（插件或用户） | 头部 + 「重复」卡 | 重复只支持「每 N 周 + 星期几 + 截止」 |
| `location` | 注解（用户） | 「位置」卡 | 教室 / 房间 / 线上会议；**不再拼进标题** |
| `attachments[]` | 注解（用户） | 「附件」卡 | 只存元数据与 `uri`，不存内容 |
| `check_in` | 注解（用户） | 「打卡」卡 | `count/need/last_completed_at` |
| `note` | 注解（用户） | 「备注」卡 | v2 的 `todos.notes` |
| `detail` | **插件插槽** | 「来自 <来源>」卡 | `summary/fields[]/links[]`，壳不解释 |
| `sync_mode` | 绑定 | 「来源与绑定」卡 | `local / shared / plugin` |
| `source_plugin / source_entity_id / series_id` | 绑定键 | 「来源与绑定」卡 + 更多信息 | 投影键的三段 |

**为什么位置单独一个字段**：v2 课程只有 `room`，导入时被迫拼进标题
（`程序设计基础 · 17204新`），于是标题既不能按课程名搜索也不能排序。`location` 让标题回到
标题、教室回到教室；`v2-import` 现在写 `location` 并在 `detail.summary` 里写「学期第 N 周」。

**为什么附件只存元数据**：`agenda_items.doc` 是整条投影的 JSON，内联图片会让一次时间轴查询
把所有附件读出来。`uri` 支持 `https://`、`file://` 与插件路由，壳原样交给系统打开——解析前缀
只会让未知协议变成打不开的附件。

### 1.2 插槽结构（插件填的那一半）

```jsonc
"detail": {
  "summary": "第 3 周 · 周三 08:30–10:00",   // 一句话，显示在标题下方
  "fields": [                                  // 顺序即展示顺序；壳不解释 key
    { "key": "teacher", "label": "教师", "value": "王老师" },
    { "key": "credit",  "label": "学分", "value": "4.0", "tone": "accent" }
  ],
  "links": [                                   // 每个链接渲染成一个按钮
    { "label": "在课表里打开", "route": "/timetable/course/42" }
  ]
}
```

规则（对应 `AgendaDetail::validate`）：

- `fields ≤ 24`，`key` 非空且 ≤ 96 字节，`label ≤ 40` 字符，`value ≤ 500` 字符；
- `links ≤ 8`，`label ≤ 40` 字符，`route ≤ 512` 字节；
- `summary ≤ 200` 字符；
- `tone` 只认 `normal / accent / warn / danger`，未知值按 `normal` 渲染——插件可以先写新语气，
  老壳不会因此画崩。

壳不做单位换算、不做格式化、不排序：**插件知道自己数据长什么样**。想加「签到码」「成绩占比」
「考试周」不需要改协议，写进 `fields` 即可。

### 1.3 打卡为什么在日程里

`check_in` 是**用户行为**，不是来源插件的业务事实：用户自定义的日程（`rein.manual`）根本
没有插件来记它；导入的课表也不应该因为「打了一次卡」就被插件回写覆盖。

因此：

- `None` = 这条日程不支持打卡（例如会议），`count = 0` = 支持但还没打——两者含义不同；
- `need = 0` 会被领域校验拒绝：`count >= 0` 恒真，打卡卡片一打开就是「已达成」；
- 插件想完全接管打卡时把 `sync_mode` 设成 `plugin`，壳届时不再写这两个字段。

---

## 2. 双向绑定

### 2.1 绑定键

一条投影的身份是 **`source_plugin` + `source_entity_id` + `occurrence_key`**
（`AgendaItem::projection_key`，SQLite 侧有唯一约束）。壳写回时必须**原样带回**
`source_plugin / source_entity_id / series_id`：

- 少了 `source_entity_id`，服务端按 `item_id` 派生一个新的来源实体；
- 少了 `series_id`，服务端会把它当成单次条目（领域校验只在「有重复规则」时要求系列）。

两条都会让「同一条日程」在下一次投影后变成两条。写路径已经实现 PATCH 语义（没给的字段保留
旧值），壳仍然把读到的已知字段整份回写——内存后端与测试桩会退化成整体替换（见
`apps/server/tests/agenda_patch.rs` 的说明），少带一个字段就等于「切一下完成状态把教室、
附件、打卡清空」。

### 2.2 三种归属

| `sync_mode` | 谁拥有业务字段 | 壳能改什么 | 界面表现 |
|---|---|---|---|
| `local` | 用户（`rein.manual` / `rein.app` / `rein.agenda`） | 全部 | 正常编辑表单 |
| `shared` | 来源插件（默认：任何插件投影） | 位置 / 备注 / 打卡 / 附件 | 标题、时间、重复换成只读行 + 原因 |
| `plugin` | 来源插件 | 什么都不改 | 只提供「打开来源」 |

缺省值**不在 serde 里**写死，而是按来源推导（`AgendaItem::effective_sync_mode`，
壳侧镜像 `lib/agendaBinding.effectiveSyncMode`）。原因：所有历史 `rein.manual` 条目都没有这个
字段，缺省成 `shared` 会让用户的自定义日程突然变成「标题不可改」。

`shared` 是导入日程的默认：**插件拥有业务字段，用户拥有注解**。这样「课表同步下来的课」
可以记笔记、加附件、打卡，但标题与时间由课表说了算——壳不会让用户白改一次。

### 2.3 写回流程

```
用户改注解字段（位置/备注/打卡/附件）
  → POST /v1/agenda { item_id, source_plugin, source_entity_id, series_id, ... }
  → 服务端 PATCH 合并（只取 provided 字段）
  → agenda.item_upserted 事件（整份投影）
  → 壳重读快照
```

`shared` 模式下业务字段在壳里是只读的，因此不会出现「用户改标题 → 插件下一次投影覆盖」的
无声回滚。插件要支持这种编辑时的正确做法是：**壳把编辑请求转成插件自己的命令**（例如
`timetable.update_course`），由插件改源实体后再重新投影；投影键不变，`revision` 递增。

插件接入清单：

1. 投影时填 `source_entity_id`（稳定、可反查业务实体）与 `series_id`（重复系列）；
2. 用 `sync_mode` 声明归属；默认 `shared` 已经够用，不需要声明；
3. 想展示业务字段就写 `detail.fields`，不要往标题里塞；
4. 想提供跳转就写 `detail.links` 或 `action_route`（壳用 `parseRoute` 判断能否打开，
   打不开时提示「页面暂不可用」而不是假装成功）；
5. 想接收壳的编辑就在自己的 Host API 里提供对应的更新命令；壳侧只保证
   「同一条投影、同一个 `source_entity_id`、不产生第二条条目」。

### 2.4 版本与冲突

`revision` 由服务端按当前投影 +1 计算，客户端不能伪造。壳把读到的 `revision` 显示在
「更多信息 → 版本」，用于排查「为什么我改的东西没了」。真正防止并发覆盖发生在服务端：
写路径读取当前投影与写事件在同一把锁内完成（`submit_upsert`）。

来源插件侧的实体版本（例如课表的 `updated_at`）不在本仓库的投影里：插件的更新命令自己负责
「源实体改了几次」。如果将来要把它搬到投影上，应该新增独立字段而不是复用 `revision`
——两者的生命周期不同。

---

## 3. 重复规则（「重复方法」）

领域只支持 **每 N 周 + 星期几 + 截止时间**（`RecurrenceRule`）。界面上出现的
`不重复 / 每天 / 工作日 / 每周` 都是它的**表达**：

| 界面 | 线上 |
|---|---|
| 不重复 | `recurrence: null` |
| 每天 | `{ interval_weeks: 1, weekdays: [1..7] }` |
| 工作日 | `{ interval_weeks: 1, weekdays: [1..5] }` |
| 每周 + 选中的星期 | `{ interval_weeks: N, weekdays: [...] }` |

换算集中在 `apps/nsh-shell/src/lib/agendaRecurrence.ts`（`draftToRule` / `ruleToDraft` /
`describeRecurrence`），`tests/agenda-recurrence.test.mjs` 覆盖 JS 0=周日 与 ISO 1=周一 的
互换、全选退化为「每天」、空选择退化为当前日期那一天。

不提供月度 / 年度规则：领域展开器不会按它们展开，画出来只会让用户以为设置生效了。

---

## 4. 已知边界

- **跨日条目仍是单段**：壳把结束时间截到当天末尾，不拆成多段；领域层同样如此。
- **时区只保留原始 IANA 名**：重复展开目前按 UTC；夏令时与跨时区是独立任务。
- **附件不内联、不下载**：只保存 `uri`，打开交给系统。
- **打卡不产生收益/统计**：它只是投影上的用户事实；健身、习惯的完成事实仍归各自的插件。
- **`plugin` 模式没有「在插件里编辑」的通用入口**：壳只能跳 `detail.links` / `action_route`，
  插件需要提供真实页面。
- **v2 迁入的课程是 `shared`**：标题/时间由导入结果拥有，重新导入会覆盖；这是既有语义
  （`v2-import` 用确定性 ID + 投影键 upsert），本次没有改变它。

## 5. 验收

| 断言 | 用例 |
|---|---|
| 字段形状与上限、老载荷缺字段仍可解析 | `crates/domain/src/agenda.rs` 的 `detail_slots_round_trip_and_stay_absent_when_empty`、`validate_rejects_out_of_range_extras` |
| 归属推导（local / shared / plugin） | 同文件 `sync_mode_is_derived_from_source_when_absent`；`tests/agenda-binding.test.mjs` |
| 写入口透传新字段、错误点名 | `apps/server/tests/agenda_write.rs` 的 22–24 |
| 改标题不清空位置/附件/打卡/插件字段 | `apps/server/tests/agenda_patch.rs` 的 `changing_the_title_keeps_the_detail_slots` |
| 面板看得到全部槽位 | `apps/nsh-shell/tests/agenda-detail-sheet.test.tsx` |
| 打卡只累加次数 | 同上「打卡只累加次数」 |
| 插件投影只读业务字段、注解仍可改 | 同上「标题/时间只读」 |
| 每周重复写出 ISO 星期与系列标识 | 同上「开启每周重复」 |
| 重复规则换算 | `tests/agenda-recurrence.test.mjs` |
