# 可发布 / 不可发布话术清单

> 原则：只写有测试或实验记录支撑的话。营销可以夸张，但不能说反事实。

## 先看最难看的

事实 SFT 的 holdout 是 **0/10**：只证明记住了训练绑定，不证明泛化。
真正有信号的是行为三步序列（holdout 12/12 覆盖）和 anti-card（holdout 4/4 覆盖）。

## ✅ 可以发布（有证据）

| 话术 | 证据 |
| --- | --- |
| “26 个 MCP 工具，任意 MCP 客户端可用” | `tools/list` 实测 26 |
| “Claude Code 2.1.341 真跑通 save + recall” | 真实会话 + 数据库 verified 行 |
| “官方 MCP SDK 1.32.2 tools/resources 通过” | 官方 SDK 实测 |
| “一次导出 facts / sft / trajectories / agent-sft / method-cards / anti-cards / report” | 安装包实测 7 文件 |
| “method-card + 路径复现能泛化到未见模块” | 行为 holdout **12/12** 覆盖三步序列；加 stop 后 m20–m23 exact 4/4 |
| “anti-card 避坑规则也能蒸馏” | seen 8/8、holdout m12–m15 4/4 覆盖教训句 |
| “DPO 管线能跑通” | 120 步 DPO：held-out 3/4 → 4/4，但只有 **4 对**，属于 pipeline smoke test，不是效果结论 |
| “用户自有事实可以 SFT 进小模型” | 135M：base 0/20 → adapter 10/20 精确 |
| “评测不泄漏” | 事实 holdout 0/10 |
| “协议加密 / 审批 / 审计” | AES-256-GCM 测试、request/approve/read 测试 |
| “Claude Code 自动 journal hook” | PostToolUse hook 测试 + 真实写入 |

## ❌ 不能发布（没证据或已失败）

| 话术 | 原因 |
| --- | --- |
| “达到 Claude 级蒸馏效果” | 135M 随机词 0/16；无 9B GPU 实验 |
| “替代 Claude 写代码” | 未测，行为只在固定 3 步任务上验证 |
| “100% 精确复现工具序列（不设停止）” | 不设 stop 时整段 exact=0，会多第 4 步；设 stop 后 seen 8/8、holdout 4/4 |
| “任何模型都能训出同样效果” | 135M 已失败，容量敏感 |
| “DPO 通用有效” | 只有 4 对 held-out，样本太小 |
| “蒸馏 Claude 输出是合法的” | Anthropic 条款禁止未经许可训练；见 docs/LEGAL.md |
| “Cursor/Cline 已验证” | 没有真实客户端，只有配置 |

## 推文安全版结论

- 可以说：**“method cards + path replay 能蒸馏出可泛化的工具过程模板；事实记忆随模型容量变化。”**
- 可以说：**“135M CPU 从 0 到 50% 事实精确召回，行为 holdout 12/12。”**
- 不能说：**“已经复制 Claude”**。
- 法律边界：**只训练用户自有轨迹；不训练 Claude 输出。**
