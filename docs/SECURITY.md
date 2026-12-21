# 安全模型与边界

## 数据位置

- 记忆、群聊、方案、协议、决策日志都在本机 SQLite/WAL；
- 不内置遥测；只有你主动发起的模型请求会离开本机。

## 鉴权

- HTTP：`Authorization: Bearer <token>` 或 `x-nautilus-token`（启动时 `--token`）；
- MCP：stdio 进程内通信，依赖宿主进程权限；
- namespace：`x-nautilus-namespace` / `--namespace`，用于逻辑隔离，**不是强租户边界**。

## 协议加密（v2）

- 设置 `NAUTILUS_PROTOCOL_SECRET` 后，协议正文 AES-256-GCM 加密；
- base key：`scrypt(secret, salt)`；salt 存 `protocol_meta`；
- per-namespace key：`HMAC-SHA256(base_key, "nautilus:ns:" + namespace)`；
- 每条记录 **12 字节随机 nonce**，与密文一起存储；
- AAD：`nautilus:v2:<namespace>:<protocolId>`，任何跨条目/跨 namespace 拼接都会认证失败；
- 密文带 `v2:` 前缀；无前缀的旧密文按 legacy v1（base key，无 AAD）只读兼容；
- 读取仍需 request + approve；错误/缺失主密码拒绝解密。

## 主密码轮换

- `nautilus-rekey --old --new` 是**全量重加密**：新 salt、新 base key、新 per-namespace key、新 AAD 密文；
- 不是 KEK 轮换，也不保留旧密钥；
- 轮换前必须备份 db；主密码丢失不可恢复。

## 治理：硬约束 vs 建议

- **硬约束（已实现）**：`--enforce-governor` 时，经过 Nautilus 的 MCP 工具调用 / HTTP 端点超预算直接拒绝（MCP `isError`，HTTP 429）；未批准的协议读取直接拒绝；导出触发过滤直接拒绝。
- **建议**：客户端直连外部工具、自己起子代理时，Nautilus 只能通过 `policy_check` 建议停止，无法拦截。

## SQLite/WAL 并发

- 单机 WAL 适合单进程/低并发；
- 多用户共享服务会受单写者上限约束；
- 生产多租户应换成 PostgreSQL/服务队列，不要直接把 SQLite 当共享数据库。

## 已知边界

- 记忆/群聊/决策日志默认明文；需要加密请放在全盘加密卷或自行加壳；
- namespace 不是权限系统：知道 token 的客户端可以访问任意 namespace；
- 协议 per-namespace key 只防跨空间密文拼接，不等于多租户鉴权；
- MCP 宿主（Cursor/Claude Code 等）本身能读到你给它的工具输出；
- 没有速率限制、审计签名、密钥托管；生产使用请前置反向代理与备份策略。
