# 营养插件（rein.nutrition）

状态：**骨架、未验证**。当前只有清单与目录说明，没有可加载的 UI 包、领域实现、数据模块或原生适配器；清单尚未被真实的 `rein-plugin-host` 解析，字段可能在 M0/M3 调整。

> **2026-12-16 更新**：功能规划、HTML 交互原型与种子数据已交付。
> - 规划文档：[docs/design/nutrition-system-plan.md](../../docs/design/nutrition-system-plan.md)
> - 交互原型：[apps/nsh-shell/prototype/nutrition.html](../../apps/nsh-shell/prototype/nutrition.html)（单文件，内嵌 2722 条食物与 22 个食谱模板，用浏览器直接打开）
> - 种子数据：`data/foods.json`（2722 条，每 100g 可食部，18 项营养指标）、`data/recipe_templates.json`（22 个模板）
>
> 下文「四层模型现状」中的 UI Module / Domain Module / Data Module 仍未实现；原型与数据不改变插件的架构边界。

## 职责边界

**本插件拥有**

- 用户的饮食记录：吃了什么、份量、时间、来源和备注。
- 食品数据库事实：食品条目、营养组分和标准份量；事实与用户记录分表/分类型建模。
- AI 估算：必须携带来源、估算模型/版本、置信度或不确定性，并明确标注“非医疗诊断”。
- 用餐计划与提醒；向日程只输出计划/提醒投影，不复制完整食品明细。
- 删除与导出覆盖历史记录、AI 派生摘要及其检索索引。

**本插件不拥有**

- 医疗诊断、治疗方案或药品建议。
- 日程权威数据、其他插件的业务详情和用户账号/设备归属。
- 同步序号、outbox、本地表结构；这些由 `client-core` / `client-sync` / `storage` 管理。

**三类数据必须区分**

| 类型 | 含义 | 可信度 |
|---|---|---|
| 用户记录 | 用户明确添加或更正的饮食记录 | 用户事实，优先于旧估算 |
| 食品事实 | 食品库中的标准营养数据 | 有来源与版本，不随用户记录改写 |
| AI 估算 | 模型根据文本/图片推断的摄入 | 候选值，带来源与不确定性，不作为诊断 |

## 四层模型现状

| 层 | 当前状态 | 说明 |
|---|---|---|
| Manifest | 已有 | `manifest.json`，尚未被真实宿主解析 |
| UI Module | 未实现 | `ui/` 只有说明，`ui/App.tsx` 待 NSH 签名包格式锁定 |
| Domain Module | 未实现 | 食物事实、记录、估算合并规则应放入 Rust 领域层 |
| Data Module | 未实现 | 表、迁移、`nutrition` 同步流与投影规则待设计 |
| Native Adapter | 未实现 | 可选的相机/条码能力待平台验证，不作为 v2 必需项 |

## 清单摘要

- `id`: `rein.nutrition`
- `host_api`: 1
- `entry`: `ui/App.tsx`
- `platforms`: web / windows / android
- `capabilities`: `agenda.project`、`nutrition.read`、`nutrition.write`
- `routes`: `/nutrition`
- `sync_streams`: `nutrition`
- `migration_version`: 1

## 交互约束

- 估算结果必须带来源和不确定性；用户更正优先于旧估算，旧版本进入历史或删除流程。
- 日程只接收用餐计划/提醒投影，不接收完整食品明细和营养组分。
- 插件只通过 `HostApiClient` 交互；权限由宿主在每次调用时检查。
- 删除操作不能只隐藏 UI，必须覆盖历史记录、派生摘要和检索索引。
- 插件异常、超时进入可重试错误视图，不得影响主壳和其他插件。

## 待验证

- [ ] 用户记录、食品事实、AI 估算的 schema 与合并/冲突规则。
- [ ] 估算来源、置信度和敏感级别的具体字段。
- [ ] 删除/导出对派生摘要和历史版本的影响范围。
- [ ] 食品数据库的导入、版本与许可证策略。
- [ ] 签名 UI 包格式与 Host API schema。
