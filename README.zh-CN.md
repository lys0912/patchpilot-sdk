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

## 当前完整能力

- 文件、保护路径、符号和变更预算在写入阶段强制执行；文件或符号扩圈都进入宿主审批。
- TypeScript/JavaScript AST 检测符号重命名、公共 API 变化、未使用抽象，并结合 Diff 检测防御逻辑、分支增长、依赖变化、格式噪声和未归因写入。
- 任务完成后仍可 `followUp()`、`minimize()`、`abort()`、`revertFile()`，也可确认、修复或驳回单条 Finding。
- `registerWriteGuard()`、`registerInspector()` 和 `registerTool()` 支持团队规则、检查器和使用受控写入上下文的自定义工具。
- 任务状态使用版本化 JSON 持久化，事件使用追加式 JSONL 审计；重启后可 `loadTask()` 恢复工作区和证据并继续受控会话。
- CR Brief 包含修改前后行为、执行与数据流、逐文件原因、设计选择、风险、未验证项、Review 重点、建议问题和口头汇报稿。
- 无需 Agent 即可检查工作区、暂存区或两个 Git 引用：`pilot.inspect()`；包内同时提供 `patchpilot inspect` 和 `patchpilot explain` Gate CLI。

```bash
patchpilot inspect --staged --format json --fail-on high
patchpilot inspect --base origin/main --head HEAD --fail-on high
patchpilot explain --base origin/main --head HEAD --format markdown
```

快速接入代码见 [英文 README](README.md)。Adapter 能力等级、团队扩展方式和安全边界分别见：

- [Adapter 协议](docs/adapter-contract.md)
- [安全边界](docs/security-model.md)
- [完整性验证](docs/validation.md)

当前版本提供真实 OMP/Pi Adapter。Codex、Claude Code 等产品必须依据它们实际开放的拦截/审批能力实现独立 Adapter，不能把只能事后看 Diff 的接入伪装成“受控写入”。SDK 不包含操作系统沙箱和多租户隔离；运行不可信仓库测试时仍应使用容器或系统级沙箱。
