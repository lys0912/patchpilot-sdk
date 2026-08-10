# PatchPilot SDK

PatchPilot 是一个可嵌入的 Coding Agent 治理 SDK，不是编辑器，也不要求桌面端或固定页面。

你的产品负责交互，PatchPilot 负责把以下流程变成真实 API 和强制边界：

```text
一句简单需求
→ 只读理解仓库和意图
→ 用户确认业务歧义与 Change Contract
→ Agent 在隔离工作区执行
→ 每次写入经过范围、保护文件和预算检查
→ 测试证据、过度修改检查、独立 CR 讲解
→ 宿主决定应用或丢弃补丁
```

它和 Skill 的核心区别是：Skill 主要影响 Agent 行为；PatchPilot 控制 Agent 实际拥有的工具，记录真实 Diff 和验证证据，并在规则不满足时阻止或回滚操作。

快速接入代码见 [英文 README](README.md)。Adapter 能力等级、团队扩展方式和安全边界分别见：

- [Adapter 协议](docs/adapter-contract.md)
- [安全边界](docs/security-model.md)
- [完整性验证](docs/validation.md)

当前版本提供真实 OMP/Pi Adapter。Codex、Claude Code 等产品必须依据它们实际开放的拦截/审批能力实现独立 Adapter，不能把只能事后看 Diff 的接入伪装成“受控写入”。
