# 课表插件（rein.timetable）

状态：**骨架、未验证**。当前只有清单与目录说明，没有可加载的 UI 包、领域实现、数据模块或原生适配器；清单尚未被真实的 `rein-plugin-host` 解析，字段可能在 M0/M3 调整。

## 职责边界

**本插件拥有**

- 学期、课程、教学周、单双周（奇偶周）、调课、停课和考试安排。
- 重复规则：优先保存原始学期/周规则，不只保存展开后的永久副本。
- 单次 occurrence 的例外（调课、取消、补课），修改单次课程不得破坏整个系列。
- 课表导入及其部分成功报告；导入失败不得静默覆盖已有课程。

**本插件不拥有**

- 日程的权威数据、日程聚合视图和其他插件的业务详情。
- 用户账号、设备身份、同步序号、outbox 或本地数据库表的直接访问。
- 营养、健身、AI 会话数据；跨插件数据只能通过 Host API 获得授权后的投影或查询。

**向日程输出**

- 只输出 `occurrence` 投影：时间范围、标题、来源标识和必要的展示状态。
- 投影必须幂等可重建；插件禁用时按产品规则保留或标记来源停用，不静默删除历史。
- 不把课程系列、周规则和完整课程元数据复制进日程表。

## 四层模型现状

| 层 | 当前状态 | 说明 |
|---|---|---|
| Manifest | 已有 | `manifest.json`，尚未被真实宿主解析 |
| UI Module | 未实现 | `ui/` 只有说明，`ui/App.tsx` 待 NSH 签名包格式锁定 |
| Domain Module | 未实现 | 官方 Rust 模块应放入领域层，不在 TSX 中实现 |
| Data Module | 未实现 | 表、迁移、`timetable` 同步流与投影规则待设计 |
| Native Adapter | 不需要/未实现 | 课表暂无平台专属桥接需求 |

## 清单摘要

- `id`: `rein.timetable`
- `host_api`: 1
- `entry`: `ui/App.tsx`
- `platforms`: web / windows / android
- `capabilities`: `agenda.project`、`timetable.read`、`timetable.write`
- `routes`: `/timetable`
- `sync_streams`: `timetable`
- `migration_version`: 1

## 交互约束

- 插件只通过 `HostApiClient` 的 `call` / `post` / `on` 与宿主交互；不直接访问数据库、文件或网络。
- 宿主在每次调用时检查当前 capability；插件传入的 account、device 和资源归属字段不可信。
- 插件异常、超时或导入失败进入可重试错误视图，不得拖垮主壳。
- 日程投影的创建、更新和撤销必须可重入；重复提交同一投影不得产生重复条目。

## 待验证

- [ ] `rein-plugin-host` 对清单字段、版本约束和 capability 名称的最终 schema。
- [ ] 签名 UI 包格式、加载方式和沙箱边界。
- [ ] 学期/周规则与 occurrence 投影的领域模型、迁移和幂等重放。
- [ ] 导入部分成功报告格式与冲突处理。
- [ ] 禁用插件后投影保留/停用的产品规则。
