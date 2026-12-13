# 训练数据边界（重要）

## Anthropic 的政策

Anthropic 帮助中心明确：用户拥有 Claude 的 Outputs，但**未经书面许可，禁止使用其服务训练或开发 AI 模型**。
Commercial Terms 也禁止用服务构建竞争产品/训练竞争模型（除非获得明确批准）。

- https://support.claude.com/zh-CN/articles/12326764
- https://www.anthropic.com/legal/commercial-terms

所以本项目**不把 Claude 的输出当训练数据**。推文里的 "legal distillation" 指的是对**用户自有轨迹**做经验蒸馏，不是蒸馏 Claude。

## 允许的数据

- 用户自己写的 prompt / 代码 / 文档 / 记忆；
- 环境返回：测试结果、编译错误、API 响应、部署日志；
- 用户确认过的 method/anti cards；
- 许可允许蒸馏的开源教师模型（逐条确认许可证）。

## 禁止的数据

- Claude/Anthropic 的模型输出、思维链、对话内容；
- 任何标注为 `claude-output` / `anthropic-output` 的记录；
- 未获授权的第三方模型输出。

## 代码层约束

- 数据集构建器会拒绝 `meta.provenance` 属于上述禁止来源的记录；
- 导出层会过滤评测污染与密钥；
- 不提供“绕过检测/禁令”的能力。

## 如果你要用 Claude 输出训练

必须先取得 Anthropic 的**书面许可**（企业协议或专门授权），否则不要做。
这不是技术问题，是合同与法律风险。
