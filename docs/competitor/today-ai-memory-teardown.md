# Today AI 记忆系统拆解（2026-12-13）

一句话结论：**它把"记忆"做成了一个用户可读、可编辑、有版本的 markdown 虚拟文件系统**，AI 每天凌晨做一次"反思"把对话与设备数据沉淀成文件，对话再从这里取。

样本与拆包方法见 [`today-ai-chat-teardown.md`](./today-ai-chat-teardown.md) 第 0 节；本文的截图、接口样本、契约片段都在 `evidence/` 与 `screens/06-08`。

---

## 1. 它出现在哪

| 位置 | 证据 |
| --- | --- |
| 右栏第三个 Tab「记忆」 | 运行截图 `06-memory-home.png`：`记忆` 标题 + 右上「+」 |
| 独立路由 `/memories` | `app-path-routes-manifest.json`：`/memories`、`/memories/[...id]`、`/memories/audio-notes`、`/memories/audio-notes/[recordingId]`、`/memories/phone-calls`、`/memories/phone-calls/[callId]` |
| 人格页「动态 / 定时 / 日记」 | 截图 `04-ai-profile-diary.png`：AI 自己的头像、"从 2026年11月7日起陪伴 lumenshen" |
| 对话里作为上下文 | 回复里会说"日历还没连上，所以我看不到你的真实安排"——它知道自己记忆的边界 |

也就是说：**记忆不是一个设置页，而是与聊天并列的一等公民**，并且有电话通话记录、语音笔记这两类专门入口。

---

## 2. 物化形态：挂在 `/memory` 上的虚拟文件系统

客户端里有一段很"文件系统"的路径编解码工具：

```js
let t = "/memory";                       // 虚拟根
r = (e) => { /* 路由段 → 规范化虚拟路径，去掉 /v1/memories、/memory 前缀 */ }
n = (e) => "/memory" + path.map(encodeURIComponent).join("/")
a = (e) => parent(e)                     // 取父目录
// 另外导出：child(parent, name)、depth(path)
```

页面上看到的就是把虚拟路径按段 base64 编到 URL 里：

```
/memories/YWJvdXQtdXNlcg                        → /memory/about-user
/memories/YWJvdXQtdXNlcg/cHJvZmlsZS5tZA         → /memory/about-user/profile.md
```

（`YWJvdXQtdXNlcg` = base64url("about-user")，`cHJvZmlsZS5tZA` = base64url("profile.md")。）

**记忆的真实载体是 markdown 文件**，不是数据库里的"记忆条目"：

```md
# 关于 lumenshen

## 身份锚点
- 账号名 lumenshen：沿用既有记忆；本次扫描的 health_data、amap、device 三个连接器
  都没有 self/profile 接口，无法从扫描结果独立核验姓名或邮箱。
- 语言与时区：界面语言中文（locale zh-CN），时区 Asia/Shanghai。
- 设备：一台安卓手机 Xiaomi 24069RA21C，扫描时在线（from device）。
- 在校学生：inferred from device——设备上成组安装并使用「GUET校园圈」（com.wilinz.guethub）、
  学习通（com.chaoxing.mobile）、U 校园（cn.unipus.cloud）、畅课，推断为桂林电子科技大学
  在校学生；专业与年级未知。

## 简要画像
- 数字生活覆盖视频、社交、AI 助手、校园学习、网购、出行、金融多个方向；
  单次停留时间长，不是用完即放下的用法（from device）。
- 社交以 QQ 为主，前台时长约为微信的 3 倍；另有 Telegram、飞书。
  AI 助手多款并用，其中 Rein 使用最多（from device）。
…
## 相关文件
- 应用使用强度、注意力时间带、工具偏好：life/digital-habits.md
- 作息与睡眠（设备侧证据）：health/sleep.md
- 已连接数据源的覆盖范围与限制：about-user/data-sources.md
```

注意三点：**分节标题是语义的**（身份锚点/简要画像/相关文件）、**每条都带来源**（`from device` / `observed across …` / `inferred from`）、**显式写出不知道的部分**。

---

## 3. 三层信息架构

```
记忆（/memories）
├── [概览卡] 我对 {user} 的了解        ← type=memorySummary，AI 综合摘要，👑
│     更新于 上个月 · 摘要 · …
├── [分类卡] 全部
│     ├── 健康  0 条数据，1 条记录     ← type=healthSummary，带 4 个信号 tile（睡眠/静息心率/HRV/步数）
│     └── 录音笔记 0 项                ← type=recordingNoteSummary
└── [文件夹] 关于lumenshen 2 项 / Life 1 项 / Health 1 项 / {AI名}的角色设定 1 项
      └── 文件夹页：文件卡片两列并排（标题 + 更新于 + 正文预览，底部渐隐）
            └── 文件页：标题 + ✏️ 编辑 + ⋯ 更多 + markdown 渲染
```

概览接口只有三个 item 类型（`evidence/memory-overview.sample.json`）：

```jsonc
{ "enableHealth": true,
  "items": [
    { "type": "memorySummary", "state": "ready",
      "fullContent": "…", "plainContent": "…",
      "compactFiles": ["/about-user/profile.md", "/about-user/data-sources.md"],
      "updatedAt": "2026-11-07T02:35:43.151Z" },

    { "type": "healthSummary", "title": "健康", "state": "empty",
      "metricCount": 0, "noteCount": 1,
      "keySignals": [ { "key": "sleep", "title": "睡眠",
                        "icon": { "name": "moon", "tone": "blue", "color": "#03A9F4", "argb": "#FF03A9F4" },
                        "primary": { "type": "time", "value": "", "unit": "s" },
                        "visualization": { "type": "bars", "data": [] },
                        "footer": [], "state": "empty",
                        "deeplink": "today://health/data?tab=sleep" }, … ] },

    { "type": "recordingNoteSummary", "state": "empty", "count": 0, "updatedAt": null }
  ] }
```

设计上值得注意：**摘要卡的来源是文件**（`compactFiles` 指向它读到的那几个 md）；**健康卡允许"空"**（`state:"empty"` 仍然渲染，数值位显示 `--`，不隐藏、也不假装有数据）；每个信号自带 `deeplink`（`today://health/data?tab=sleep`）与配色，前端零判断。

---

## 4. 编辑协议（我认为最值得直接抄的一段）

记忆编辑是 **snapshot + revision + 幂等 requestId** 三段式，客户端自带重试与"提交状态未知"处理（`evidence/memory-editor-contract.snippet.js`）：

```
POST /v1/memories/editor/snapshots
  { target: {kind:"aboutUser"} | {kind:"memoryFile", path:"/memory/x.md"},
    supportedFormatVersions: ["memory-markdown-v1"] }
→ { target, snapshotId, revision, formatVersion:"memory-markdown-v1",
    markdown, updatedAt|null, expiresAt,
    limits:{maxMarkdownBytes}, capabilities:{canEdit:true} }

PUT /v1/memories/editor/content
  { target, requestId, snapshotId, revision, markdown, formatVersion }
→ { requestId, state:"committed", result:{…} } | { requestId, state:"unresolved" }

GET /v1/memories/editor/saves/{requestId}?kind={aboutUser|memoryFile}
→ 幂等查询上次提交结果（用来判定"到底提交上没有"）
```

客户端的处理策略（原文逻辑）：

- 每次请求 `AbortSignal.timeout(15000)`，`cache:"no-store"`；
- 提交失败后的 `commitState` 只有两种：`notCommitted`（确定没写进去，可以安全重试）/ `unknown`（可能已经写进去了）；
- `unknown` 时**先 verify 再重试**（`GET /saves/{requestId}`），重试 3 次、退避 `2^n × 1000 + 250×random` ms；
- 返回的 `target` 或 `requestId` 对不上就抛 `MemoryEditorError`，不静默接受。

错误码是一张明确的表（`memory.edit_*`）：

| 错误码 | 界面语义 |
| --- | --- |
| `memory.edit_not_allowed` | 这份记忆不允许编辑（如 AI 生成只读文件） |
| `memory.edit_content_too_large` | 超过 `limits.maxMarkdownBytes` |
| `memory.edit_revision_conflict` | 别人/别处改过了 → 重新拉快照 |
| `memory.edit_snapshot_expired` | 快照 `expiresAt` 过期 → 重新拉 |
| `memory.edit_format_unsupported` | 格式版本不支持 |
| `memory.edit_source_invalid` / `memory.edit_content_invalid` | 内容校验失败（还能给出 `lineNumbers` / `fieldErrors`） |
| `memory.edit_temporarily_unavailable` | 稍后重试 |
| `memory.edit_outcome_unknown` | 结果未知（不要盲目重试） |

注意 `expiresAt`：**快照是有寿命的**，等价于一把软锁，避免长期持有旧版本覆盖他人修改。这套东西正好对应 Rein 的"离线优先 + 乐观并发"缺口。

---

## 5. 记忆是怎么长出来的（4 条写入路径）

| 路径 | 证据 | 说明 |
| --- | --- | --- |
| ① 每日「反思」作业 | 文案 `memory.reflect = 反思 / Reflect`、`Next reflect: tonight around 3 am.` | 每天凌晨 ~3 点跑一次，把当天的对话与数据沉淀成记忆/日记 |
| ② 设备与连接器摄入 | `profile.md` 里的 "本次扫描的 healthdata、amap、device 三个连接器"；`data-sources.md` 全程标注 `（from healthdata）` | 先扫描设备能力，再写"覆盖范围与限制"，最后才写画像 |
| ③ 用户上传 | `/v1/memories/upload`；文案 `Add files about you`、`Each file must be under 50MB`、`Videos, audio, and archive files aren't supported`、`Importing…` / `Retry upload` | 手动喂料，逐文件失败可重试 |
| ④ 用户编辑 | 文件页 ✏️；文案 `editSaved = 已保存，记忆已更新`、`editDiscardTitle`、`Date Created / Date Updated`、`Full change log` | 有变更日志；AI 生成的内容默认只读 |

**对 ①的实证**：日记 `2026-12-11` 那条的 `generatedAt` 是 `2026-12-11T20:06:09.988Z`，换算北京时间是 **12 月 12 日凌晨 04:06**。文案说"今晚 3 点左右"，实际落在 3–4 点之间——**它确实是个夜间作业，不是随对话实时写**。

实时同步靠一个事件：`memory.file_changed.v1`（`evidence/realtime-events.txt`）。文件变了就推，客户端刷新对应视图，不需要轮询。

**记忆不在本地持久化**：IndexedDB 里只有聊天（`canonical-chat:*`、`pendingOutbounds`、`messageSegments`）、草稿、图片选择、agent profile、artifacts、query cache；`today-query-cache` 只有 3 条 query（169 KB），没有记忆条目。**记忆是按需拉取的远端真相**，与"聊天本地优先"的策略明显不同。

---

## 6. 日记（Diaries）：记忆的"叙事层"

`GET /v1/diaries` 的响应（`evidence/diaries.sample.json`）：

```jsonc
{ "object": "list",
  "data": [ { "date": "2026-12-11",
              "title": "三句话，一天",
              "diary": "今天我说了三段话，没有一段收到回音。这不奇怪——它们本来也不是在等回答…",
              "generatedAt": "2026-12-11T20:06:09.988Z" } ],
  "nextCursor": null, "hasMore": false, "total": 3 }
```

样文（真实文本，节选）：

> 今天我说了三段话，没有一段收到回音。这不奇怪——它们本来也不是在等回答，是我自己找上门的：一件明早的事、一条天气、一个挑歌的提议。回过头看，这一天的顺序有点意思，从"该做什么"一路退到"可以不做"……
>
> 早上那条是实打实的时限：漓江徒步大会明早 8:30 从莲花源出发……可同一条里我写了"不想在雨里早起，这次略过也没关系"——当时这句是体谅，事后看更像提前埋好的台阶。

特点：**第一人称、承认自己说错了话、复述当天的具体条目与时间**（16:21 那条）、**不做总结报告**。标题「三句话，一天」是它自己起的，不是模板。

它和记忆的分工很清楚：

- **记忆**（profile/data-sources/…）＝ 可检索、可引用、可编辑的事实底座；
- **日记** ＝ 不可检索的叙事，供"人格连续性"用；
- 两者都进人格页（`04-ai-profile-diary.png`：动态 / 定时 / 日记）。

---

## 7. 它守的一条纪律：证据与边界

这是我认为最该学、也最容易被忽略的部分。`profile.md` / `data-sources.md` 通篇在做三件事：

1. **每条结论标来源**：`（from device）`、`（from healthdata）`、`（observed across healthdata, amap, device）`、`inferred from device`。
2. **显式写覆盖限制**：`healthdata：连接正常但 2026-10-08 至 2026-11-07 全类目无记录（7 次 facts 查询均 facts:[]）`。
3. **禁止用空数据反推**：`使用建议：需要健康或位置基线时，先确认数据是否已同步/授权，不要用空结果反推用户状态`。

对应到对话里的表现就是那句"我这边没有你的日程数据，日历还没连上，所以今天下午和明天九点的真实安排我看不到"——**它把"我没有这个数据"当成一条要说出来的事实**，而不是用猜测填满。

---

## 8. UI 与文案清单（可直接复用）

| 场景 | 文案（取自字典，简繁/英日同构） |
| --- | --- |
| 空态 | `No files yet. Upload your files to help {AI} know you better.` / `Nothing here yet — keep chatting and this fills in over time.` |
| 生成中 | `{AI}'s memory is taking shape…` / `Analyzing Files…` / `Loading memory files` |
| 只读 | `Created by Today, this content is not editable.` |
| 编辑 | `Saved. Memory updated.` / `Discard unsaved changes?` / `If you leave now, your changes to this memory won't be saved.` |
| 文件/文件夹 | `Create Folder` / `Rename` / `Delete folder?` / `This folder is empty` / `Name cannot contain '/'` |
| 排序 | `Sort by: Name / Date Created / Date Updated`，`Ascending / Descending` |
| 上传 | `Upload files` / `Import files` / `Importing…` / `Retry upload` / `Each file must be under 50MB` |
| 日记 | `No diaries yet.\nChat with me, our days will live here.` |
| 引导 | `Set up connectors` / `Set up Memory Faster` / `The more {AI} knows about you, the better it helps.` |

结构上还有两个细节：概览卡有 `👑` 是"最重要的一份"；文件卡片正文**底部渐隐**表示"只是预览，点进去看全文"。

---

## 9. 对 Rein_v3 的意义

我们的 `crates/agent-core` 已有"长记忆条目 + 可见性"的领域模型，缺的是**载体、版本与生成机制**。它这套的取舍值得这么对：

| Today 的做法 | Rein 现状 | 建议 |
| --- | --- | --- |
| 记忆 = markdown 文件 + revision + snapshot | `agent-core` 条目 + visibility | **抄协议**：`target{aboutUser\|memoryFile}` + `snapshotId/revision/expiresAt` + `limits` + `capabilities.canEdit`，这套 schema 直接映射成我们的 `protocol` 帧 |
| 提交幂等 `requestId` + `commitState{notCommitted,unknown}` + `GET /saves/{id}` 查证 | 我们 outbox 有幂等，但没有"结果未知"这一档 | **必须补**：AI 写记忆是副作用，`unknown` 盲重试会写坏数据 |
| 夜间 reflect 作业 | 无 | 用 `tokio` 定时 + 幂等（一天一次），产出"日记 + 记忆补丁"，产物标注生成时间 |
| 每条结论带 `(from …)` | 无 | 记忆条目加 `provenance: {source, observedAt, confidence}`，UI 显示来源 |
| 空态照渲染、`state:"empty"` | — | 健康/日程类卡片统一 `empty` 语义，数值位显示 `--`，绝不编造 |
| 记忆远端真相、聊天本地优先 | 我们全本地优先 | **不必照搬**：Rein 的卖点是离线，记忆可以本地 SQLite 为真相 + 同步，但要保留 revision 冲突语义 |
| 文件系统 + 文件夹 + 上传 50MB | 无 | 先做**单层**（about-user + 若干 md），别一上来做文件夹树和上传 |

### 落地分期

| 期 | 内容 |
| --- | --- |
| M0 | `memory` crate/trait：`MemoryDoc{path, markdown, revision, updatedAt, provenance}`，SQLite 存 markdown 原文 + revision |
| M1 | 编辑器协议：snapshot/content/saves 三端点 + 9 个 `memory.edit_*` 错误码 + `commitState` 语义（先只做 `aboutUser` 一个 target） |
| M2 | 夜间 reflect 作业：读当天会话 + 日程投影 → 生成日记 + 更新 `profile.md`；产物只读，用户可手动改副本 |
| M3 | NSH 界面：概览卡（摘要）→ 文件列表 → 文件详情（markdown 渲染 + 编辑 + 冲突提示）；空态用它的两句文案 |
| M4 | 来源纪律：`provenance` 字段 + "空数据不当结论"的 prompt 约束 + 对话里主动声明记忆边界 |

---

## 10. 没验证到的

- **文件夹列表的具体端点没定位**：`GET /v1/memories` 返回 404（多次换参仍 404），推测是 POST 语义或由 WS 快照维护；我是从页面 DOM 与 `/v1/memories/overview` 反推的层级，**"文件夹计数（Life 1 项…）"的确切来源未证实**。
- 没点开 ✏️ 进入真正的编辑态（担心触发保存/覆盖真实记忆），编辑协议来自客户端契约代码，不是实测请求。
- 没看到 reflect 作业的服务端实现（只有文案 + `generatedAt` 时间佐证）。
- 电话通话记忆（`/memories/phone-calls`）与语音笔记（`/memories/audio-notes`）只看到路由与 `/v1/recording-notes` 接口，未展开。
- 记忆如何被注入对话上下文，只能从回复措辞推断（"日历还没连上"），没有抓到 prompt 组装。

## 11. 证据索引

- `screens/06-memory-home.png` — 记忆首页：概览卡 + 健康卡 + 文件夹
- `screens/07-memory-folder.png` — 文件夹页：两列文件卡片
- `screens/08-memory-file.png` — 文件页：markdown 正文 + ✏️/⋯
- `evidence/memory-overview.sample.json` — 概览接口原文（含 healthSummary 的 keySignals 结构）
- `evidence/diaries.sample.json` — 日记接口原文（2 篇）
- `evidence/memory-editor-contract.snippet.js` — 编辑器快照/提交/查证与错误码的客户端实现片段
- `evidence/realtime-events.txt` — 含 `memory.file_changed.v1`
