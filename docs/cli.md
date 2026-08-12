# CLI reference

PatchPilot CLI uses `.patchpilot.json` for committed team defaults and `.patchpilot/` for ignored runtime state, contracts, worktrees, session JSON, and append-only JSONL audit events.

## Primary workflow

### `patchpilot setup --target codex|claude|all`

Installs the bundled Skill and, when Codex is selected, merges an idempotent synchronous `PreToolUse` Hook into the user's `~/.codex/hooks.json`. Existing unrelated Hook groups are preserved. Codex requires the user to review and trust the exact Hook definition with `/hooks`; installation alone does not bypass that trust boundary.

`patchpilot doctor` checks the Git repository, optional team policy, available Agent executables, installed Codex Hook, and unfinished session state. It distinguishes required failures from optional warnings.

### `patchpilot work "REQUIREMENT"`

This is the default user-facing command. It combines repository-state detection, contract construction, worktree creation, Agent briefing, Agent execution, verification, Gate, and exact-patch application.

Examples:

```bash
patchpilot work "Add order pagination"
patchpilot work "Continue the current implementation" --review-only
patchpilot work "Fix checkout" --agent claude
patchpilot work "Fix checkout" --model gpt-5.4
patchpilot work "Continue the saved task" --resume <codex-exec-session-id>
patchpilot work "Fix checkout" -- custom-agent --flag value
```

Agent profiles are `codex` (default), `claude`, `aider`, and `none`. `none` creates the governed workspace and briefing without launching a child Agent, which is the correct mode for an Agent or IDE already handling the task.

PatchPilot checks the selected executable before it stashes or moves existing work. Windows Agent processes use a parameter-array PowerShell launch bridge so Microsoft Store aliases and `.cmd` shims are supported without embedding the user requirement in shell source.

For named profiles, PatchPilot injects the complete JSON contract into the Agent prompt. Codex receives it through standard input so multiline content is not subject to Windows command-line parsing or exposed in process listings. `--model NAME` explicitly selects a named Agent model; PatchPilot never silently substitutes one. Custom commands receive the briefing and paths through `PATCHPILOT_BRIEFING`, `PATCHPILOT_BRIEFING_FILE`, `PATCHPILOT_CONTRACT`, `PATCHPILOT_SESSION_ID`, and `PATCHPILOT_WORKSPACE`.

`work` applies a passing patch by default. `--review-only` retains it for `diff`, `apply`, or `discard`.

During a wrapped Agent run, PatchPilot polls the original repository. A new tracked, staged, or untracked path records `guard.tripped`, terminates the wrapped process tree, and permanently blocks that Gate attempt. The final Gate and Apply checks remain authoritative. After the unexpected original path is restored, `retry` records `guard.cleared` and performs a fresh review.

### Automatic scope and verification

For a clean repository, PatchPilot infers non-catch-all scopes from conventional roots such as `src`, `tests`, `app`, `packages`, `lib`, `cmd`, and `internal`. Small root-level libraries receive exact source, type, test, and documentation file scopes instead of invalid file-as-directory globs. For a dirty repository, PatchPilot starts from the changed areas and adds existing safe companions needed to finish the change, such as tests/docs for source WIP or root-level types/tests/docs for a root implementation file. Explicit repeated `--allow` values override inference.

Verification uses repeated `--verify` values, then configured commands, then detected package scripts. Package-manager selection respects `packageManager` and Bun, pnpm, Yarn, or npm lockfiles; otherwise it selects an available executable. When no scripts exist, it falls back to `git diff --check` as a minimal structural check; this is not a substitute for project tests.

### `patchpilot skill install`

Installs the bundled `$patchpilot-governed-change` Skill at user scope. The default `--target all` writes both `~/.agents/skills/patchpilot-governed-change` for Codex and `~/.claude/skills/patchpilot-governed-change` for Claude Code. Select one with `--target codex` or `--target claude`. Existing copies are preserved unless `--force` is explicit.

### `patchpilot hook pre-tool`

This is the JSON-stdin handler used by the Codex Hook. With an active PatchPilot session it denies supported write tools in the original repository, workspace escapes, protected paths, and paths outside the contract before the tool executes. In the original repository it permits PatchPilot lifecycle commands and a narrow set of read-only inspection commands. Without an active session it is inert.

Some specialized and hosted tool paths are outside normal local tool Hook coverage. The Hook is an early enforcement layer, not the sole security boundary; live guarding, final-diff policy, exact-patch Gate, Apply checks, and CI remain required.

### In-progress adoption

When `work` detects tracked, staged, or untracked changes, it creates a named recovery stash including untracked files, creates a clean detached worktree, and applies the stash there with staged state preserved. The stash OID is recorded in session state and output.

The stash is retained after successful apply. If `discard` is used before apply, PatchPilot first restores the original WIP to the clean original repository and then removes the worktree. If setup fails before activation, PatchPilot attempts the same restoration automatically.

Do not mutate or pop the recorded recovery stash while its session is active.

## Lifecycle commands

### `patchpilot init`

Creates `.patchpilot.json` and adds `.patchpilot/` to `.gitignore`. Refuses to replace an existing config unless `--force` is supplied.

### `patchpilot contract create`

Required:

- `--requirement TEXT`
- one or more `--allow PATH_OR_GLOB`

Optional repeatable fields are `--symbol`, `--protect`, `--invariant`, and `--verify`. Budgets use `--budget-files`, `--budget-additions`, and `--budget-deletions`. The default output is `.patchpilot/contract.json`.

The validator rejects absolute/traversing paths, catch-all file scopes, Git metadata scope, duplicate entries, shell operators, missing invariants, invalid budgets, and pre-filled file/symbol approvals.

### `patchpilot begin`

Requires a clean Git repository and a valid contract. Creates a detached worktree, durable session state, an active-session pointer, and a `session.started` audit event. It prints the only workspace the Agent should edit.

### `patchpilot run -- <agent> [args...]`

Combines `begin`, a host-process Agent invocation, verification, and Gate. The command and arguments are passed directly without a shell. `--apply` promotes the patch only when the Agent exits zero and the Gate passes.

The wrapper isolates repository state, not the Agent process. The Agent still inherits the invoking user's host permissions.

### `patchpilot verify`

Runs every exact command in the contract. Shell operators are rejected. Evidence includes exit code, bounded output, duration, provider, network mode, and image. Evidence is bound to a SHA-256 hash of the resulting patch.

### `patchpilot gate`

For an active session, verification runs by default and the Gate stores its reviewed patch hash. `--no-verify` reuses evidence only when it matches the current patch. `--allow-no-verification` is an explicit exception for repositories without checks.

Without a session, or with `--staged`, `--base/--head`, or `--no-session`, Gate operates on an existing diff.

### `patchpilot apply`

Requires a passing Gate. It refuses changed patch content, a changed original HEAD, a dirty original tree, or a patch that no longer applies. The exact reviewed patch—not a later worktree snapshot—is applied.

### `patchpilot discard`

Removes the isolated worktree and preserves the terminal audit record. For an adopted session, it restores the user's pre-PatchPilot WIP and discards only subsequent Agent changes.

## Inspection and CI

- `inspect`: deterministic review of a working, staged, or ref-to-ref diff.
- `explain`: the same review rendered as a change report.
- `ci`: stateless Gate that requires `--contract FILE`; use it as a required branch check.
- `sandbox-check`: checks Docker daemon/image policy without running repository code.

## Session management

- `status|panel [--session ID]`: lifecycle, protection state, blocking reasons, and next action. Without `--session`, it shows the active session or falls back to the most recently completed session.
- `recover [--session ID]`: reactivate an isolated session after restart or a lost active pointer.
- `retry [--apply]`: rerun verification and Gate, optionally applying the passing exact patch.
- `audit [--session ID]`: render the append-only lifecycle, Hook/guard, verification, Gate, recovery, and promotion events.
- `list`
- `diff [--session ID] [--stat]`
- `approve --rule ID --reason TEXT`
- `unapprove --rule ID`

Only non-blocker review findings can be approved. Approving a rule invalidates the previous Gate and requires a rerun.

## Common options

- `--cwd PATH`
- `--config FILE`
- `--contract FILE`
- `--session ID`
- `--format text|json|markdown`
- `--quiet`
- `--fail-on blocker|high|medium|low|info`
- `--sandbox-image IMAGE`
- `--require-sandbox`
- `--require-image-digest`
- `--allow-image-pull`

`work` additionally accepts `--agent`, `--model`, `--resume`, `--review-only`, repeated contract controls (`--allow`, `--symbol`, `--protect`, `--invariant`, `--verify`), and budget overrides.

## Machine-readable output

JSON output uses this envelope:

```json
{
  "schemaVersion": 1,
  "ok": true,
  "command": "gate",
  "exitCode": 0,
  "data": {}
}
```

Errors use the same top-level fields and add `error.code` plus `error.message`.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Command succeeded or Gate passed. |
| `1` | Wrapped Agent, verification, contract policy, or review threshold failed. |
| `2` | Usage, configuration, runtime, Git safety, or required sandbox failed. |

## Configuration

`.patchpilot.json` schema version 1 defines protected paths, default budgets, verification commands, Gate threshold/verification requirement, and Docker policy. Unknown additional keys are ignored for forward compatibility; known fields are type-checked and verification commands are shell-operator checked.

Do not store credentials in the config. Docker environment inheritance remains allowlisted by the sandbox implementation.
