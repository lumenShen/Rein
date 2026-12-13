# 健身插件（rein.fitness）

状态：**骨架、未验证**。当前只有清单与目录说明，没有可加载的 UI 包、领域实现、数据模块或原生适配器；清单尚未被真实的 `rein-plugin-host` 解析，字段可能在 M0/M3 调整。

## 职责边界

**本插件拥有**

- 训练计划：周期、动作、组数/次数、目标强度与计划时间。
- 实际训练：用户完成记录、实际组次、时长、感受和异常说明。
- 身体指标：体重、体脂、围度等测量记录及其来源。
- 计划与实际的对账：完成状态回写健身领域，不把完成状态写进日程条目。
- 向日程输出计划训练投影；AI 建议只作为计划建议，不自动承诺医疗或康复效果。

**本插件不拥有**

- 医疗诊断、康复处方或保险/健康风险评估。
- 日程权威数据、其他插件的业务详情和用户账号/设备归属。
- 同步序号、outbox 或本地表结构。
- 统计公式的 UI 实现；统计计算放在 Rust 或受控服务中，UI 不重复实现另一套公式。

**三类数据必须分开建模**

| 类型 | 含义 | 写入方 |
|---|---|---|
| 训练计划 | 未来要做的训练安排 | 用户/AI 建议确认后 |
| 实际训练 | 实际完成的组次、时长与反馈 | 用户记录或受控设备导入 |
| 身体指标 | 体重、体脂、围度等测量 | 用户记录或受控设备导入 |

计划与实际、身体指标不得合并为同一张“健身记录”表，也不得用计划覆盖实际完成历史。

## 心率（2026-12-13）

心率是**实际训练**的一部分：摘要随训练结果写入 `WorkoutDetail.heart_rate`（`crates/domain/src/heart_rate.rs`），原始样本默认只留在设备上（`nsh/storage` 或 nshm 数据目录）。

当前实现位置是**壳 + `rein-domain`**（训练沉浸页已经在壳里），尚未沉到本插件的 Domain/Data Module；插件宿主可用后再按 `fitness.write` 收口，避免同一份数据两处写。方案对比、平台权限、真机验证清单与已知限制见 `docs/adr/0003-heart-rate-ble.md`、`docs/design/heart-rate.md`。

## 四层模型现状

| 层 | 当前状态 | 说明 |
|---|---|---|
| Manifest | 已有 | `manifest.json`，尚未被真实宿主解析 |
| UI Module | 未实现 | `ui/` 只有说明，`ui/App.tsx` 待 NSH 签名包格式锁定 |
| Domain Module | 未实现 | 计划/实际/指标模型、统计规则应放入 Rust 领域层 |
| Data Module | 未实现 | 表、迁移、`fitness` 同步流与投影规则待设计 |
| Native Adapter | 部分实现 | 心率 nshm（`apps/nsh-shell/ext/rein-ble`）的解析/统计/落盘已测、BLE 适配器可编译，TSX 导出面受 rustc 1.96 阻塞；健康平台接入未做 |

## 清单摘要

- `id`: `rein.fitness`
- `host_api`: 1
- `entry`: `ui/App.tsx`
- `platforms`: web / windows / android
- `capabilities`: `agenda.project`、`fitness.read`、`fitness.write`、`notification.schedule`
- `routes`: `/fitness`
- `sync_streams`: `fitness`
- `migration_version`: 1

## 交互约束

- 日程只接收计划训练投影；实际完成状态回写健身领域，日程投影不成为训练事实来源。
- AI 建议必须标注为建议，不自动承诺医疗、康复或减重效果。
- 统计指标由 Rust 计算并附带口径/版本，UI 只展示，不在前端重算。
- 插件只通过 `HostApiClient` 交互；权限由宿主在每次调用时检查。
- 插件异常、超时进入可重试错误视图，不得影响主壳和其他插件。

## 待验证

- [ ] 计划、实际训练、身体指标三类实体的字段与关联方式。
- [ ] 计划训练 occurrence 投影的幂等重建与取消规则。
- [ ] 统计口径、单位换算和跨设备一致的舍入策略。
- [ ] 通知调度的平台差异与权限模型。
- [ ] 签名 UI 包格式与 Host API schema。
