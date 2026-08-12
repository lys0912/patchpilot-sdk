# PatchPilot CLI

PatchPilot 是一个与 Agent 无关的代码变更治理 CLI。Codex、Claude Code、Aider、团队脚本或人工修改都可以使用，不要求目标 Agent 接入 PatchPilot SDK。

CLI 是主要产品；TypeScript SDK 保留为底层策略、分析和深度适配引擎。

```text
需求与最小变更合同
  → 隔离 Git Worktree
  → 任意 Agent 或人工修改
  → 精确验证证据
  → 策略与 Review Gate
  → 应用审核过的补丁，或直接丢弃
```

## 安装

```bash
npm install --global @patchpilot/sdk
patchpilot --version
```

也可以固定为项目开发依赖，通过 `npx patchpilot` 调用。

## 包装任意 CLI Agent

```bash
patchpilot init
git add .patchpilot.json .gitignore
git commit -m "Configure PatchPilot"

patchpilot contract create \
  --requirement "增加可选最低价格筛选" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --invariant "保持商品顺序" \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck"

patchpilot run -- codex exec "按照已确认合同实现需求"
# 或 patchpilot run -- claude "按照已确认合同实现需求"

patchpilot status
patchpilot diff --stat
patchpilot gate
patchpilot apply
# 不接受则执行 patchpilot discard
```

Agent 的修改只存在于隔离 Worktree。Agent 返回非零、验证失败、越界修改或 Review 超过阈值时，补丁保持隔离，不能应用到原仓库。

## 无法被包装的桌面 Agent

```bash
patchpilot begin
```

让 Agent 只修改命令返回的工作区，然后执行：

```bash
patchpilot verify
patchpilot gate
patchpilot apply
```

仓库附带 `$patchpilot-governed-change` Skill，能够指导 Codex 完成这套流程。Skill 是行为规范，不是强制安全边界，因此团队仍应在 CI 中再次运行 Gate。

## CI

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --fail-on high \
  --format json
```

把它配置为分支必需检查。本地 Git Hook 可以提升体验，但可以被绕过，不能替代 CI。

## 真实治理边界

| 模式 | 能力 |
| --- | --- |
| 静态 Gate | 检查已有 Diff，在提交或合并前阻断。 |
| CLI 会话 | 修改留在隔离 Worktree，只有审核过的精确补丁可以 Apply。 |
| CLI Wrapper | 在 Worktree 内启动任意命令行 Agent，失败产物保持隔离。 |
| 受控 SDK Adapter | 对真正支持工具控制的 Agent，在每次写入前检查文件、保护路径、符号和预算。 |

通用 Wrapper 是宿主进程，不是恶意代码沙箱。它能防止未审核补丁进入原仓库，但 Agent 仍继承当前用户的宿主权限。运行不可信 Agent 时，还需要独立操作系统或容器隔离。

## 系统级验证隔离

测试和构建会执行仓库代码。Docker Provider 支持：宿主输入只读挂载、匿名执行卷、默认断网、只读根目录、移除 Linux capabilities、禁止提权、资源限制、环境变量白名单和镜像摘要策略。

```bash
patchpilot sandbox-check
patchpilot verify --require-sandbox
patchpilot gate --require-sandbox
```

要求沙箱时，如果 Docker 或镜像不可用，PatchPilot 会失败闭锁，不会回退宿主执行。

## 审批与审计

非 blocker Review Finding 可以由负责人给出明确原因后审批：

```bash
patchpilot approve --rule api.signature --reason "API 负责人已确认"
patchpilot gate
```

Blocker 不能审批绕过。补丁发生任何变化都会使旧 Gate 与验证证据失效。CLI 会话、Agent 结果、验证、Gate、审批、Apply 和 Discard 都写入追加式 JSONL 审计记录。

完整资料：

- [CLI 参考](docs/cli.md)
- [安全模型](docs/security-model.md)
- [系统隔离](docs/system-isolation.md)
- [Adapter 协议](docs/adapter-contract.md)
- [验证说明](docs/validation.md)

## 开发

```bash
bun install
bun run check
bun run e2e:omp
```

## 许可证

MIT
