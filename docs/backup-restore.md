# 备份与恢复

> 适用：`REIN_SERVER_STORE=sqlite:<path>` 的部署。
> 本文只描述**已实测**的流程；未验证的部分单列在末尾。

## 1. 为什么不能 `cp server.db`

SQLite 默认在 WAL 模式下运行。主库文件**不包含**最近提交但尚未 checkpoint 的事务，直接复制会得到一个「看起来完整、实际缺最后一次写入」的库。

这类损坏不会在复制时报错，只会在恢复后表现为「莫名其妙少了几条事件」——这是最难排查的一种故障。

正确做法是 `sqlite3 .backup`，它走 SQLite 的在线备份 API，能拿到一致性快照，也能在数据库被使用时安全执行。

## 2. 备份

```bash
node scripts/rein-backup.mjs \
  --db /var/lib/rein/server.db \
  --out /var/backups/rein \
  --devices /var/lib/rein/devices.json
```

输出：

```
/var/backups/rein/rein-backup-2026-12-10T10-00-38-465Z/
├── server.db
├── devices.json
└── manifest.json
```

`manifest.json`：

```json
{
  "format": 1,
  "created_at": "2026-12-10T10:00:38.465Z",
  "source_db": "…/server.db",
  "db": { "file": "server.db", "bytes": 8192, "sha256": "…", "integrity_check": "ok" },
  "devices": { "file": "devices.json", "bytes": 35, "sha256": "…" }
}
```

脚本在**备份前**与**备份后**各跑一次 `PRAGMA integrity_check`：

- 备份前：避免把已经损坏的库也一起复制，并让「备份成功」不误导；
- 备份后：备份期间的写入或磁盘问题可能在副本上暴露。

任何一步失败都以非零码退出（`3` 源库问题、`4` 完整性、`5` 写入）。

## 3. 恢复

```bash
node scripts/rein-restore.mjs \
  --from /var/backups/rein/rein-backup-2026-12-10T10-00-38-465Z \
  --db /var/lib/rein/server.db \
  --devices /var/lib/rein/devices.json \
  --force
```

恢复前必须停掉服务端：**在进程持有连接时替换库文件**会导致正在运行的实例读到已删除的 inode，写入会丢失。

三条不可省略的检查，任一失败即中止：

| 检查 | 失败码 | 为什么不能省略 |
|---|---|---|
| `manifest.json` 可解析且 `format == 1` | 3 | 防止用错版本工具的备份 |
| `sha256` 与 manifest 一致 | 4 | 备份可能在传输/存储中被改动 |
| `PRAGMA integrity_check == ok` | 5 | 哈希只证明「字节没变」，不证明「这是合法的 SQLite 库」 |
| 目标已存在且非空时必须 `--force` | 6 | 恢复是破坏性操作，不能默认覆盖 |

恢复后脚本会**再检查一次**目标库的完整性，并输出报告：

```json
{ "ok": true, "db": "…", "db_sha256": "…", "integrity": "ok", "devices": { "restored": true, … } }
```

若备份时设备文件不存在，`manifest.devices.missing` 为 `true`，恢复报告会明确写 `"restored": false, "reason": "备份时设备文件不存在，需要重新配对设备"`——不会静默跳过。

## 4. 已验证的场景（实测）

| 场景 | 结果 |
|---|---|
| 正常备份 → 恢复 | 记录数、`max(seq)`、sha256 全部一致 |
| 恢复时目标库已存在 | exit 6，拒绝覆盖 |
| 备份副本被追加字节 | exit 4，sha256 不匹配并指出差异位置 |
| 备份期间源库被并发使用 | `.backup` 保持一致快照（SQLite 保证） |

## 5. 恢复演练清单（发布前应做一次）

1. 备份一份生产库到独立目录；
2. 起一个**隔离实例**（不同端口、不同 `REIN_DEVICES_FILE`），指向恢复出来的库；
3. 用 `GET /readyz` 确认存储可读，用 `GET /v1/protocol` 确认 `server_store=sqlite`；
4. 用客户端订阅 `cursor=0`，确认能补发到备份时刻的全部事件；
5. 故意删掉 `devices.json` 再启动，确认 `production` 下拒绝启动（fail closed）；
6. 记录恢复耗时（用于估算 RTO）。

## 6. 未实现 / 未验证

| 项 | 状态 |
|---|---|
| 定时备份 | ❌ 只有手动脚本；需要 cron/systemd timer |
| 异地/对象存储 | ❌ 只有本地目录 |
| 增量备份 | ❌ 每次全量 |
| 备份加密 | ❌ 依赖存储层加密 |
| 恢复的业务一致性验证 | ❌ 只验证 SQLite 完整性，不验证「事件流与业务投影一致」 |
| PostgreSQL 备份 | ❌ 未实现 PG 后端 |
| 大规模库（GB 级）耗时 | ❌ 未测 |

## 7. 与发布门槛的关系

备份/恢复在 `docs/release-readiness.md` 的 L2-9 记为 **❌ 未完成**——因为脚本与上文实测只覆盖了「工具可用」，不覆盖「已部署定时任务」与「已演练 RTO」。发布前需要补上 cron 与一次真实演练记录。
