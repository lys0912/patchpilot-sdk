# PatchPilot CLI

PatchPilot 为 Codex、Claude Code、Aider 和其他编程 Agent 提供代码变更治理，不要求 Agent 接入 PatchPilot SDK。

它不只是任务结束后的 Diff 检查器。PatchPilot 将 Agent 原生 Hook、运行中守卫、隔离写入、精确补丁验证、晋级 Gate 和会话恢复组合成一条可直接使用的开发链路。

## 安装

```bash
npm install --global @patchpilot/sdk
patchpilot setup --target codex
```

`setup` 会安装 `$patchpilot-governed-change` Skill，并把 PatchPilot 的同步 `PreToolUse` Hook 合并到 `~/.codex/hooks.json`，不会覆盖已有 Hook。重新启动 Codex 后打开 `/hooks`，检查并信任这条 Hook 定义。

同时安装 Codex 和 Claude Code Skill：

```bash
patchpilot setup --target all
```

Claude Code 当前获得工作流 Skill；原生工具调用前 Hook 目前针对 Codex。更新旧 Skill 时增加 `--force`。

进入任意 Git 项目后先检查环境：

```bash
patchpilot doctor
```

## 一条命令完成开发

```bash
patchpilot work "为订单接口增加分页"
```

PatchPilot 会自动：

1. 识别干净项目或已有 WIP；
2. 推导文件范围、保护路径、预算和验证命令；
3. 创建隔离 Git 工作区；
4. 将完整契约交给 Agent；
5. 在 Agent 运行期间监测原项目；
6. 运行项目验证和安全 Gate；
7. 只把通过审核的精确补丁写回原项目。

如果 Agent 退出失败、测试失败、越权修改、超出预算或 Gate 未通过，代码会留在隔离工作区，原项目不会被 PatchPilot 晋级覆盖。

## Hook 和实时守卫分别做什么

安装并信任 Codex Hook 后，PatchPilot 会在受支持的本地工具执行前检查：

- 是否错误地在原项目中调用写工具；
- `apply_patch` 目标是否离开隔离工作区；
- 文件是否属于契约允许范围；
- 文件是否属于受保护路径。

不符合要求的工具调用会在执行前被拒绝。

CLI 同时监测原项目状态。如果包装运行的 Agent 绕过 Hook，在原项目创建缓存、锁文件或其他修改，PatchPilot 会尽快终止 Agent 进程树、记录具体路径并阻止 Gate。最终 Apply 仍会再次检查原项目和补丁哈希。

Hook 不是操作系统沙箱，实时守卫也不是内核文件系统策略。对于不受 Hook 覆盖的工具或宿主机其他目录，仍应使用 Agent 自身沙箱、受限账户或容器。

## 用户状态面板

```bash
patchpilot panel
```

即使任务已经成功写回、活动会话被关闭，`panel` 也会自动显示最近一次任务的完整结果，而不是让用户先查会话 ID。

面板会直接显示：

- 当前需求和会话；
- 契约、隔离工作区、Agent、验证、Gate、晋级各阶段；
- 原项目是否保持不变；
- 隔离补丁包含多少文件和行；
- 为什么被拦截；
- 下一步唯一建议命令。

用户不需要自己推测代码到底位于原项目还是隔离目录。

需要审计证据时运行 `patchpilot audit`，可以查看 Agent、守卫、验证、Gate、恢复和精确补丁晋级的追加式时间线。

## 开发到一半再接入

仍然使用同一条命令：

```bash
patchpilot work "继续完成当前订单分页功能"
```

PatchPilot 会为已有的跟踪、暂存和未跟踪修改建立恢复 stash，将 WIP 放进隔离工作区继续开发，并保留恢复点。用户不需要手动提交或操作 stash。

拒绝 Agent 的后续修改时：

```bash
patchpilot discard
```

如果会话接管了 WIP，`discard` 会恢复用户原本的 WIP，只丢弃 Agent 后续生成的内容。

## 已有 Agent 会话主动接入

在 Codex 中显式调用 `$patchpilot-governed-change`。Skill 会执行：

```bash
patchpilot work "用户需求" --agent none --format json
```

当前 Agent 只允许在返回的 `data.session.workspacePath` 中修改。完成后使用：

```bash
patchpilot retry --apply
```

只检查、不写回时运行 `patchpilot retry`。

## 中断、恢复和重试

Codex 重启、终端关闭或活动指针丢失后：

```bash
patchpilot recover
patchpilot panel
```

修复隔离代码或清理面板明确指出的原项目异常路径后：

```bash
patchpilot retry --apply
```

`retry` 会重新运行验证和 Gate。只有新的精确补丁通过，才会写回原项目。实时守卫事件不会被删除；清理后的重试会另外记录守卫已恢复。

## 其他 Agent 和模型

```bash
patchpilot work "修复结算竞态" --agent claude
patchpilot work "修复结算竞态" --agent aider
patchpilot work "继续之前的任务" --resume last
patchpilot work "继续之前的任务" --model gpt-5.4
patchpilot work "修复结算竞态" -- my-agent --project checkout
```

PatchPilot 不会静默切换模型。自定义 Agent 可以通过 `PATCHPILOT_CONTRACT`、`PATCHPILOT_BRIEFING_FILE`、`PATCHPILOT_SESSION_ID` 和 `PATCHPILOT_WORKSPACE` 获取契约与工作区。

## 团队策略与 CI

初始化并提交团队默认策略：

```bash
patchpilot init
git add .patchpilot.json .gitignore
git commit -m "Configure PatchPilot"
```

本地 Hook 和 Skill 可能被用户关闭，因此合并保护仍应在 CI 中执行：

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --format json
```

将该任务设置为必需的分支检查。

## 安全边界

PatchPilot 强制治理：

- Codex 受支持工具的写入前 Hook；
- 原项目运行中变化监测；
- 文件、符号、保护路径和修改预算；
- Agent 非零退出、失败验证和越权补丁隔离；
- 与补丁哈希绑定的验证证据；
- Blocker 不可审批和非 Blocker 审批审计；
- 只应用审核过的精确补丁；
- WIP 恢复和追加式会话事件。

通用 Agent 仍是拥有当前用户权限的宿主机进程。高风险项目应额外启用操作系统隔离。Docker 验证可以在只读输入、临时工作区、默认断网、只读根目录和能力移除条件下执行测试与构建。

详细资料：[CLI 参考](docs/cli.md)、[安全模型](docs/security-model.md)、[系统隔离](docs/system-isolation.md)、[验证说明](docs/validation.md)。

## 开发

```bash
bun install
bun run check
```

MIT
