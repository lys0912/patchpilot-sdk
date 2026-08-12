# CLI reference

PatchPilot CLI uses `.patchpilot.json` for committed team defaults and `.patchpilot/` for ignored runtime state, contracts, worktrees, session JSON, and append-only JSONL audit events.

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

Removes the isolated worktree and preserves the terminal audit record. The original repository is not modified.

## Inspection and CI

- `inspect`: deterministic review of a working, staged, or ref-to-ref diff.
- `explain`: the same review rendered as a change report.
- `ci`: stateless Gate that requires `--contract FILE`; use it as a required branch check.
- `sandbox-check`: checks Docker daemon/image policy without running repository code.

## Session management

- `status [--session ID]`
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
