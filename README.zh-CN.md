# PatchPilot CLI

PatchPilot 可以在不接入 Agent SDK 的情况下，为 Codex、Claude Code、Aider 或其他编程 Agent 增加代码变更治理边界。

普通用户的主流程只有一条命令：

```bash
patchpilot work "为订单接口增加分页"
```

PatchPilot 会自动判断仓库是干净状态还是已经开发到一半，生成并注入变更契约，在隔离 Git Worktree 中运行 Agent，验证精确补丁，执行策略与 Review Gate，并且只应用通过审核的补丁。

## 安装

```bash
npm install --global @patchpilot/sdk
patchpilot --version
patchpilot skill install
```

`patchpilot skill install` 会同时安装 Codex 用户级 Skill（`~/.agents/skills`）和 Claude Code 用户级 Skill（`~/.claude/skills`）。只安装一个平台时使用 `--target codex` 或 `--target claude`；更新旧版本时显式使用 `--force`。也可以把 CLI 作为项目开发依赖安装，并通过 `npx patchpilot` 使用。

在 Codex 中显式使用 `$patchpilot-governed-change`，在 Claude Code 中使用 `/patchpilot-governed-change`。显式调用可以防止已经由 `patchpilot work` 启动的子 Agent 再递归创建一层治理会话。

## 开始一个新任务

在 Git 仓库中执行：

```bash
patchpilot work "增加可选的最低价格筛选"
```

默认使用 Codex。PatchPilot 会把完整契约直接放进 Codex 的提示词，并以 `workspace-write` 模式启动。Agent 退出异常、验证失败、范围越界、预算超限或 Gate 未通过时，原仓库不会被修改，结果会保留在隔离会话中。

`work` 默认在全部通过后应用精确审核补丁。如果希望先人工确认：

```bash
patchpilot work "增加可选的最低价格筛选" --review-only
patchpilot diff
patchpilot apply
```

## 开发到一半再接入

仍然使用同一条命令，不需要手动提交 WIP，也不需要自己操作 stash：

```bash
patchpilot work "继续完成订单分页功能"
```

检测到已跟踪、已暂存或未跟踪的修改后，PatchPilot 会：

1. 建立带名称的恢复 stash；
2. 清理原仓库；
3. 在隔离 Worktree 中恢复已有 WIP；
4. 告诉 Agent 保留并继续当前成果；
5. 对完整最终补丁执行验证和 Gate；
6. 保留恢复 stash，避免成果丢失。

自动范围不会只盯着已经改过的一个文件：`src/**` 中的 WIP 会补充仓库已有的测试和文档目录；根目录小型库的实现文件会补充精确的类型、测试和说明文件。保护路径和修改预算仍然生效。

如果不接受隔离会话中的结果：

```bash
patchpilot discard
```

对于中途接管的会话，`discard` 会恢复用户原来的 WIP，只丢弃 Agent 后续产生的修改。

## 其他 Agent 与历史会话

```bash
patchpilot work "修复结算竞态" --agent claude
patchpilot work "修复结算竞态" --agent aider
patchpilot work "继续上一个任务" --resume <codex-exec-session-id>
patchpilot work "继续上一个任务" --resume last
patchpilot work "继续上一个任务" --model gpt-5.4
```

Codex 的 `--resume` 面向已经保存的非交互 `codex exec` 会话，不能迁移一个当前正在运行的桌面对话。
当 Agent 默认模型不可用或与已安装 CLI 不兼容时，可以显式使用 `--model`；PatchPilot 不会擅自切换模型。Codex 的完整 briefing 通过标准输入传输，不进入进程命令行，从而可靠保留多行契约并减少需求内容暴露。

自定义 Agent：

```bash
patchpilot work "修复结算竞态" -- my-agent --project checkout
```

自定义进程可以通过 `PATCHPILOT_CONTRACT`、`PATCHPILOT_BRIEFING`、`PATCHPILOT_BRIEFING_FILE`、`PATCHPILOT_SESSION_ID` 和 `PATCHPILOT_WORKSPACE` 获得上下文。

如果是当前正在处理任务的 Agent 主动调用 PatchPilot，不应递归启动另一个自己：

```bash
patchpilot work "修复结算竞态" --agent none --format json
```

当前 Agent 只在返回的 `data.session.workspacePath` 中修改，然后从原仓库执行 `patchpilot gate` 和 `patchpilot apply`。项目附带的 `$patchpilot-governed-change` Skill 已经固化这套流程。

## 收紧自动推导的契约

干净仓库会根据常见代码目录推导范围；开发中仓库会根据当前修改区域推导。安全要求更高时可以显式限定：

```bash
patchpilot work "增加最低价格筛选" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --symbol filterProducts \
  --invariant "保持商品顺序" \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck" \
  --budget-files 4 \
  --budget-additions 120 \
  --budget-deletions 40
```

PatchPilot 会自动发现项目验证脚本，并根据 `packageManager`、锁文件或当前可用命令选择 npm、pnpm、Yarn 或 Bun。如果项目没有脚本，会使用 `git diff --check` 作为最低限度的结构检查；团队项目仍应在 `.patchpilot.json` 中配置真正的测试与类型检查。

PatchPilot 会在移动 WIP 前确认 Agent 命令存在。Windows 下通过参数安全的 PowerShell 启动桥兼容 Microsoft Store 应用别名和 `.cmd` 命令，不会把用户需求拼接为 Shell 脚本。

## 团队策略与 CI

团队只需初始化一次并提交配置：

```bash
patchpilot init
git add .patchpilot.json .gitignore
git commit -m "Configure PatchPilot"
```

本地 Skill 和 Agent 行为可以被绕过，因此还应在 CI 中使用提交到仓库的契约：

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --format json
```

将该任务设置为分支合并的必需检查。

## 安全边界

PatchPilot 能治理保护路径、文件与符号范围、修改预算、验证证据、Gate、审批、精确补丁应用和审计事件。通用 Agent Wrapper 仍然是宿主进程；除非额外使用操作系统或容器沙箱，否则 Agent 仍拥有当前用户的宿主权限。

Docker 验证可以隔离测试与构建命令，提供宿主只读输入、临时执行空间、默认断网、只读根目录、能力移除、资源限制和失败关闭策略。

完整资料：[CLI 参考](docs/cli.md)、[安全模型](docs/security-model.md)、[系统隔离](docs/system-isolation.md)、[验证说明](docs/validation.md)。

## 高级流程与 SDK

`contract`、`begin`、`run`、`verify`、`gate`、`apply`、`discard` 仍可用于高级编排；`inspect` 和 `explain` 可审核现有 Diff。需要写入前工具控制的宿主仍可使用 TypeScript SDK 与受控 OMP Adapter。

```bash
bun install
bun run check
```

MIT
