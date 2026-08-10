# PatchPilot SDK

PatchPilot 是一个可嵌入的 Coding Agent 治理 SDK，不是编辑器，也不要求桌面端或固定页面。

你的产品负责交互，PatchPilot 把下面这条链路变成可执行的 API 和约束：

```text
一句简短需求
  → 只读理解仓库和意图
  → 用户确认业务歧义与 Change Contract
  → Agent 在隔离 Git 工作区内通过受控写入工具执行
  → 每次写入经过范围、保护文件、符号和预算检查
  → 在可选的系统沙箱内运行验证命令
  → 基于真实 Diff、验证证据和独立评审生成 CR Brief
  → 宿主决定应用或丢弃补丁
```

## 它和 Skill 的关系

Skill 主要规范 Agent 应该怎么做；PatchPilot 把关键边界变成代码：限制 Agent 实际拥有的工具、在写入前检查合同、记录真实 Diff 和验证证据，并在违反规则时阻止、审批或回滚。

仓库同时提供官方 `$patchpilot-governed-change` Skill，路径为 `.agents/skills/patchpilot-governed-change`。它负责建立最小变更合同、验证合同、选择诚实的执行边界、运行 Gate 并汇报残余风险。Skill 和 SDK 是搭配关系，不互相替代。

## 当前完整能力

- 文件、保护路径、AST 符号和变更预算在写入阶段强制执行；扩展范围会进入宿主审批。
- OMP/Pi 受控写入 Adapter 不向执行会话暴露内置 shell、edit、write、eval 或 delegation 工具。
- TypeScript/JavaScript AST 检查覆盖符号重命名、公共 API 变化、未使用抽象、分支增长、防御逻辑、依赖变化、格式噪声和未归因写入。
- `followUp()`、`minimize()`、`abort()`、`revertFile()` 和 Finding 处理支持完整评审迭代。
- `registerWriteGuard()`、`registerInspector()` 和 `registerTool()` 支持团队规则、检查器与受控自定义工具。
- 任务状态使用版本化 JSON 持久化，事件使用追加式 JSONL 审计，可在重启后恢复。
- CR Brief 包含修改前后行为、执行流、数据流、逐文件原因、设计选择、风险、未验证项、Review 重点、建议问题和口头汇报稿。
- 无需 Agent 即可检查工作区、暂存区或两个 Git 引用，并提供 `patchpilot inspect`、`patchpilot explain` 和 `patchpilot sandbox-check` CLI。

## 系统级验证隔离

测试、构建、Lint 和类型检查都会执行仓库代码。PatchPilot 的 Docker Provider 可以让这些命令在临时容器中运行：

- 宿主仓库只读挂载到 `/input`，随后复制到匿名 `/workspace` 卷，验证过程不能写回宿主；
- 默认禁用网络，根文件系统只读，移除全部 Linux capabilities 并启用 `no-new-privileges`；
- 限制 PID、CPU、内存、文件描述符和临时空间；
- 只传入明确白名单环境变量，不挂载宿主 Home、凭据或 Docker Socket；
- 默认禁止拉取镜像，可要求镜像使用 SHA-256 摘要；
- 开启 `requireVerificationSandbox` 或 `--require-sandbox` 后，沙箱不可用会直接失败，不会回退宿主执行。

```ts
import { DockerVerificationSandbox, PatchPilot } from "@patchpilot/sdk";

const pilot = new PatchPilot({
  adapter,
  verificationSandbox: new DockerVerificationSandbox({
    image: "registry.example/patchpilot/bun@sha256:<64位摘要>",
    requireImageDigest: true,
  }),
  requireVerificationSandbox: true,
});
```

```bash
patchpilot sandbox-check --sandbox-image IMAGE@sha256:DIGEST --require-image-digest
patchpilot inspect --staged --contract .patchpilot/contract.json \
  --verify "bun test" --sandbox-image IMAGE@sha256:DIGEST \
  --require-image-digest --require-sandbox --fail-on high
```

这层隔离只覆盖验证命令。宿主应用、Docker Daemon、批准的镜像、模型 Adapter，以及进程内的 `writeGuards`、`inspectors` 和自定义工具仍然是可信组件。它不是对容器逃逸、恶意 Docker Daemon 或任意宿主扩展的完整防护。

## 接入与验证

完整安装、SDK 生命周期和扩展示例见 [英文 README](README.md)。进一步资料：

- [Adapter 协议](docs/adapter-contract.md)
- [安全边界](docs/security-model.md)
- [系统隔离](docs/system-isolation.md)
- [完整性验证](docs/validation.md)

```bash
bun install
bun run check
bun run e2e:omp
```

当前提供真实 OMP/Pi Adapter。Codex、Claude Code 等产品必须依据它们真实开放的拦截或审批能力实现独立 Adapter，不能把只能事后查看 Diff 的接入宣称为“受控写入”。
