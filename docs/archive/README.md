# 归档文档

这里保存**已被后续实现取代、只作历史查证**的交接说明与阶段性快照。归档文档不再更新正文；
其中的“当前状态 / 未完成 / 未提交”等描述只代表写作当天。

> 当前状态以 [`README.md`](../../README.md)、[`CHANGELOG.md`](../../CHANGELOG.md) 与
> [`docs/verification/`](../verification/) 为准；设计结论以 [`docs/design/`](../design/) 与
> [`docs/adr/`](../adr/) 为准。

| 文件 | 日期 | 原位置 | 归档原因 |
| --- | --- | --- | --- |
| [2026-12-09-agenda-page-handoff.md](./2026-12-09-agenda-page-handoff.md) | 2026-12-09 | `docs/design/` | 日程页首轮交接；生产接线、写路径与路由后续已落地，当前设计见 [agenda-item-slots.md](../design/agenda-item-slots.md) |
| [2026-12-13-run-system-handoff.md](./2026-12-13-run-system-handoff.md) | 2026-12-13 | `docs/handoff/` | 跑步系统转交快照；保留当时的 P0–P4 状态与真机待办，当前设计见 [run.md](../design/run.md) 与 [ADR 0004](../adr/0004-run-and-close-guard.md) |

## 归档规则

- 只在文档**明确过时且被替代**时归档，不删除历史证据；
- 文件名保留日期前缀：`YYYY-MM-DD-<主题>.md`；
- 归档时修正相对链接，并在正文顶部加“已归档”提示与替代文档链接；
- 在本表登记一行，并同步 [`docs/README.md`](../README.md) 的索引；
- 仍被代码注释或验证记录引用的路径在归档前先更新引用。
