# 安全模型与边界

## 数据位置

- 记忆、群聊、方案、协议、决策日志都在本机 SQLite/WAL；
- 不内置遥测；只有你主动发起的模型请求会离开本机。

## 鉴权

- HTTP：`Authorization: Bearer <token>` 或 `x-nautilus-token`（启动时 `--token`）；
- MCP：stdio 进程内通信，依赖宿主进程权限；
- namespace：`x-nautilus-namespace` / `--namespace`，用于隔离项目/用户，但不是强租户边界。

## 协议加密

- 设置 `NAUTILUS_PROTOCOL_SECRET` 后，协议正文 AES-256-GCM 加密；
- 密钥由 scrypt 派生，salt 存 `protocol_meta`；
- 读取仍需 request + approve；错误/缺失主密码拒绝解密；
- `nautilus-rekey --old --new` 轮换；轮换前请备份 db。

## 已知边界

- 记忆/群聊/决策日志默认明文；需要加密请放在全盘加密卷或自行加壳；
- namespace 不是权限系统：知道 token 的客户端可以访问任意 namespace；
- MCP 宿主（Cursor/Claude Code 等）本身能读到你给它的工具输出；
- 没有速率限制、审计签名、密钥托管；生产使用请前置反向代理与备份策略。
