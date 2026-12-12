# 部署指南

> 目标读者：要把 `rein-server` 跑起来的人。
> 本文只描述**当前已实现**的能力；未实现项在末尾单列，不写成“建议这样做”来暗示它已可用。

## 1. 快速开始（仅本机评估）

```bash
cargo build --release -p rein-server
./target/release/rein-server
```

默认配置：

| 项 | 默认值 | 含义 |
|---|---|---|
| `REIN_BIND` | `127.0.0.1:8080` | 监听地址 |
| `REIN_ENV` | `dev` | 开发模式 |
| `REIN_AUTH_MODE` | `insecure-dev` | **无认证** |
| `REIN_WRITE_RATE_LIMIT` | 未设置（20/s，突发 40） | 按账号写命令限流 |
| `REIN_LOG_FORMAT` | `text` | 日志格式 |

启动后：

```bash
curl http://127.0.0.1:8080/healthz
curl http://127.0.0.1:8080/v1/protocol   # 看 env / auth_mode / features
curl http://127.0.0.1:8080/metrics       # Prometheus 文本
```

> ⚠️ 默认配置**没有认证、没有 TLS、数据重启即丢**。不要绑定到非回环地址。
> `insecure-dev` 的非回环绑定会被拒绝启动，除非显式设置 `REIN_ALLOW_INSECURE_BIND=1`（每次启动都会告警）。

## 2. 生产配置（`REIN_ENV=production`）

`production` 会强制以下不变式，任一不满足**拒绝启动**：

| 变量 | 要求 | 违反后果 |
|---|---|---|
| `REIN_AUTH_MODE` | 必须是 `ticket` | 拒绝启动 |
| `REIN_SERVER_SECRET` | 必须存在且为 64 位十六进制 | 拒绝启动 |
| `REIN_ALLOW_INSECURE_BIND` | **不允许出现**（出现即违规） | 拒绝启动 |
| `REIN_DEVICE_AUTOREGISTER` | 必须是 `0` 或未设置 | 拒绝启动 |
| `REIN_DEVICES_FILE` | 必须设置（设备表需持久化） | 拒绝启动 |
| `REIN_SERVER_STORE` | 必须是 `sqlite:<path>`（`memory` 会被拒绝） | 拒绝启动 |
| `REIN_TLS_MODE` | 必须是 `terminated-by-proxy` | 拒绝启动 |
| `REIN_ENV` 本身 | 只接受 `dev` / `production` | 拒绝启动（空串也不接受） |

生成密钥：

```bash
# 64 位十六进制
openssl rand -hex 32
```

最小生产配置：

```bash
export REIN_ENV=production
export REIN_AUTH_MODE=ticket
export REIN_SERVER_SECRET="$(openssl rand -hex 32)"
export REIN_BIND=127.0.0.1:8080
export REIN_DEVICES_FILE=/var/lib/rein/devices.json
export REIN_SERVER_STORE=sqlite:/var/lib/rein/server.db
export REIN_TLS_MODE=terminated-by-proxy
export REIN_LOG_FORMAT=json
export REIN_LOG_SINK=file:/var/log/rein/server.log
./rein-server
```

启动摘要会打印 `env`、`auth_mode`、绑定地址、`server_store`、`ai_runs`、`device_autoregister`、`devices`、版本、协议版本。

## 3. TLS

**服务端本身不实现 TLS。** 必须由前置代理终止，并只监听回环：

```nginx
server {
    listen 443 ssl http2;
    server_name rein.example.com;

    ssl_certificate     /etc/ssl/rein/fullchain.pem;
    ssl_certificate_key /etc/ssl/rein/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";   # WebSocket
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;               # 长连接
    }
}
```

`production` 每次启动都会打印 `error` 级警告提醒这一点。**这不是冗余**：一旦有人把服务直接暴露到公网，票据会以明文传输并可能被重放。

## 4. 认证

### `ticket` 模式

- WebSocket：`/v1/ws?ticket=<hex(SessionTicket JSON)>`
- HTTP 写端点：同样用 `?ticket=`
- 票据校验顺序：签名 → 过期 → 设备存在 → 未撤销 → 账号一致
- 缺票据/校验失败 → HTTP 401（在 upgrade 之前返回，不会建立连接）

### `insecure-dev` 模式（仅本机）

- WebSocket：信任 `hello.requested_account_id`
- HTTP 写端点：读 `X-Rein-Account` 头
- 每次请求都会打 `warn!`，因为任何能连到端口的人都能冒充任意账号

## 5. 设备管理

| 端点 | 说明 |
|---|---|
| `GET /v1/devices` | 列出当前账号的设备 |
| `POST /v1/devices/{device_id}/revoke` | 撤销一个设备（幂等；不存在/别人的设备统一 404，不泄漏存在性） |

设备表持久化到 `REIN_DEVICES_FILE`（原子替换写入）。撤销后新连接会被拒（票据验签包含「设备未撤销」）。

## 6. 可观测性

`GET /metrics` 输出 Prometheus 文本，**不需要认证**（指标不含账号数据）。因此必须像 `/healthz` 一样在网络层限制：

### 健康检查

| 端点 | 语义 | 用于 |
|---|---|---|
| `/healthz` | **只证明进程活着**，恒 200 | 容器存活探针（不要用存储状态触发重启） |
| `/readyz` | 探测存储可用性（SQLite 读 `schema_version`），失败 503 | 负载均衡就绪探针 |

`/readyz` 失败时响应体只给 `{ "checks": { "store": "error" } }`，详细原因（路径、SQL）只进日志。

```nginx
location /metrics {
    allow 10.0.0.0/8;
    deny all;
    proxy_pass http://127.0.0.1:8080;
}
```

指标：

```
rein_commands_total{result="accepted|duplicate|rejected|policy|ratelimited"}
rein_events_appended_total
rein_policy_rejections_total{reason="..."}
rein_replay_pages_total
rein_runs_started_total / rein_runs_completed_total / rein_runs_interrupted_total
rein_subscriber_queue_depth{session="..."}
rein_uptime_seconds
```

审计日志（`audit = true`）覆盖：限流命中、策略拒绝、归属失败、票据缺失/无效、设备撤销。

建议告警：

| 信号 | 建议阈值 | 含义 |
|---|---|---|
| `rate(policy_rejections_total[5m])` | > 0 | 客户端在发不合法命令 |
| `rate(commands_total{result="ratelimited"}[5m])` | 持续 > 0 | 客户端在刷写，或限流配置过低 |
| `subscriber_queue_depth` | 持续接近队列上限 | 慢消费者，即将触发 resync |
| `uptime_seconds` 重置 | — | 进程重启（生产环境应告警，因为内存后端会丢数据） |

## 7. 数据与持久化

| 数据 | 当前存储 | 重启后 |
|---|---|---|
| 事件流、序号、幂等、revision、会话归属 | `REIN_SERVER_STORE`：默认 `memory`（重启即丢）或 `sqlite:<path>`（持久化） | `memory` 全丢；`sqlite` 保留 |
| 设备表 | `REIN_DEVICES_FILE`（JSON 快照，原子替换） | 保留 |
| 客户端本地数据 | SQLite（v1..v7 迁移） | 保留 |

> `production` 强制要求 `REIN_SERVER_STORE=sqlite:<path>`（内存后端会被拒绝启动）。SQLite 后端已通过 `kill -9` 后重启的进程级实测：订阅 `cursor=0` 能补齐重启前事件。
>
> 仍未实现：保留窗口裁剪、快照表、`UnitOfWork`（`next_seq` 与 `append` 是两次独立提交，崩溃可能留下序号空洞，用 `gaps()` 诊断）。

## 8. 启动自检

启动时逐项判定并打印摘要；任一致命项不满足即退出码 1：

```bash
# 检查配置是否可用（不启动服务）
REIN_ENV=production REIN_AUTH_MODE=insecure-dev ./rein-server; echo "exit=$?"
```

## 9. 已知限制（发布前必须解决）

| 项 | 状态 |
|---|---|
| TLS | ❌ 未实现，依赖前置代理 |
| 服务端持久化 | ⚠️ `rein-server-store` 已实现并有重启测试，**尚未接上网关**；PG 未实现 |
| 崩溃恢复 | ❌ 分步写入存在中间态，序号可能空洞 |
| 插件签名与沙箱 | ❌ 只有包完整性校验 |
| 三端渲染 | ❌ 未验证 |
| 水平扩展 | ❌ 扇出是进程内的，多实例不共享 |
