# PatchPilot CLI

PatchPilot adds a governed change boundary around Codex, Claude Code, Aider, or another coding Agent without requiring SDK integration.

The normal workflow is one command:

```bash
patchpilot work "Add pagination to the order API"
```

PatchPilot detects whether the repository is clean or already has work in progress, creates and injects a change contract, runs the Agent in an isolated Git worktree, verifies the exact patch, applies policy and review gates, and promotes only a passing patch.

## Install

```bash
npm install --global @patchpilot/sdk
patchpilot --version
patchpilot skill install
```

`patchpilot skill install` installs `$patchpilot-governed-change` into the user-level discovery directories for both Codex (`~/.agents/skills`) and Claude Code (`~/.claude/skills`). Use `--target codex` or `--target claude` to install only one copy, and `--force` to replace an older installed version. Or pin the CLI in a project and use `npx patchpilot`.

Invoke the Skill explicitly as `$patchpilot-governed-change` in Codex or `/patchpilot-governed-change` in Claude Code. Explicit invocation prevents a child Agent already launched by `patchpilot work` from recursively starting another governed session.

## Start new work

From a Git repository:

```bash
patchpilot work "Add optional minimum-price filtering"
```

The default `codex` profile receives the complete generated contract in its prompt and runs with Codex's `workspace-write` sandbox setting. If Agent exit, verification, scope, budget, or Gate fails, the original repository remains unchanged and the session stays available for inspection.

Successful `work` applies the exact reviewed patch. Use review-only mode when you want a human decision first:

```bash
patchpilot work "Add optional minimum-price filtering" --review-only
patchpilot diff
patchpilot apply
```

## Continue work already in progress

Use the same command. No manual commit or stash is required:

```bash
patchpilot work "Continue and finish the order pagination implementation"
```

When tracked, staged, or untracked changes exist, PatchPilot:

1. creates a named recovery stash;
2. cleans the original repository;
3. restores the WIP inside its isolated worktree;
4. tells the Agent to preserve and continue it;
5. gates the complete final patch;
6. retains the stash as a recovery point.

The inferred scope includes safe companion areas needed to finish the change: for example, a WIP under `src/**` also discovers existing test and documentation roots, while a root-level library file discovers exact root-level implementation, type, test, and documentation files. Budgets and protected paths still apply.

If a retained session is rejected:

```bash
patchpilot discard
```

For an adopted session, discard restores the user's original WIP and removes only the Agent's subsequent changes.

## Other Agents and existing sessions

```bash
patchpilot work "Fix the checkout race" --agent claude
patchpilot work "Fix the checkout race" --agent aider
patchpilot work "Continue the previous task" --resume <codex-exec-session-id>
patchpilot work "Continue the previous task" --resume last
patchpilot work "Continue the previous task" --model gpt-5.4
```

Codex resume targets saved non-interactive `codex exec` sessions; it does not migrate a currently running desktop chat.
Use `--model` when the Agent's configured default is unavailable or incompatible with its installed CLI. PatchPilot does not silently switch models. For Codex, the complete briefing is delivered through standard input instead of the process command line, preserving multiline contracts and keeping the requirement out of process listings.

For a custom executable:

```bash
patchpilot work "Fix the checkout race" -- my-agent --project checkout
```

Custom Agents receive `PATCHPILOT_CONTRACT`, `PATCHPILOT_BRIEFING`, `PATCHPILOT_BRIEFING_FILE`, `PATCHPILOT_SESSION_ID`, and `PATCHPILOT_WORKSPACE`.

When PatchPilot is invoked by the Agent that is already handling the task, avoid recursion:

```bash
patchpilot work "Fix the checkout race" --agent none --format json
```

The Agent should edit only the returned `data.session.workspacePath`, then run `patchpilot gate` and `patchpilot apply` from the original repository. The bundled `$patchpilot-governed-change` Skill teaches Codex this path.

## Narrow or strengthen the inferred contract

PatchPilot infers conventional roots for a clean project and the current changed areas for WIP. Override that when the task needs stricter boundaries:

```bash
patchpilot work "Add minimum-price filtering" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --symbol filterProducts \
  --invariant "Keep product order" \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck" \
  --budget-files 4 \
  --budget-additions 120 \
  --budget-deletions 40
```

Project verification scripts and their declared or locked package manager are detected automatically for npm, pnpm, Yarn, and Bun. If no manager is declared, PatchPilot chooses an available executable. If no scripts exist, `git diff --check` supplies a minimal structural check; teams should configure meaningful tests in `.patchpilot.json`.

PatchPilot checks that the selected Agent executable exists before moving WIP. On Windows, named and custom Agents are launched through a parameter-safe PowerShell bridge so Microsoft Store app aliases and `.cmd` shims work without interpolating the requirement into shell source.

## Team policy and CI

Initialize committed defaults once:

```bash
patchpilot init
git add .patchpilot.json .gitignore
git commit -m "Configure PatchPilot"
```

Local Agent and Skill behavior can be bypassed, so enforce a committed contract again in CI:

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --format json
```

Make that job a required branch check.

## Security boundary

PatchPilot enforces repository change governance:

- protected paths, allowed files/symbols, and change budgets;
- detached-worktree quarantine;
- non-zero Agent and failed-verification quarantine;
- patch-hash-bound verification and Gate evidence;
- blocker refusal and audited non-blocker approvals;
- exact reviewed-patch application;
- recovery of adopted WIP;
- append-only local session events.

The generic Agent wrapper is still a host process. It can access anything allowed to the invoking user unless an OS or container sandbox separately restricts it. Docker verification can isolate repository-controlled test/build commands with read-only host input, an ephemeral workspace, no network by default, a read-only root, dropped capabilities, and fail-closed policy.

See [CLI reference](docs/cli.md), [security model](docs/security-model.md), [system isolation](docs/system-isolation.md), and [validation](docs/validation.md).

## Advanced lifecycle and SDK

`contract`, `begin`, `run`, `verify`, `gate`, `apply`, and `discard` remain available for custom orchestration. `inspect` and `explain` review existing working, staged, or ref-to-ref diffs. The TypeScript SDK and controlled-write OMP adapter remain available for hosts that need pre-write tool enforcement.

```ts
import { PatchPilot } from "@patchpilot/sdk";
import { createOmpAdapter } from "@patchpilot/sdk/omp";

const task = await new PatchPilot({ adapter: createOmpAdapter() }).createTask({
  cwd: "/path/to/repository",
  requirement: "Add minimum-price filtering",
});
```

## Development

```bash
bun install
bun run check
```

MIT
