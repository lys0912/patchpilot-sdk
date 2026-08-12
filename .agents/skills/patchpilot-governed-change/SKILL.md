---
name: patchpilot-governed-change
description: Implement, continue, recover, or review a code change through PatchPilot's CLI, native pre-tool Hook, live original-repository guard, isolated workspace, exact-patch Gate, and human-readable status panel. Use when Codex should protect new or in-progress work, enforce file/symbol/budget scope before writes, diagnose a blocked session, retry verification, or safely apply/discard changes.
---

# PatchPilot Governed Change

Use the simple path by default. PatchPilot handles clean repositories and existing work, creates a recovery stash when adopting work, infers a contract, prepares an isolated workspace, watches the original repository while an external Agent runs, and promotes only the exact passing patch.

PatchPilot's Codex Hook can deny supported tool calls before they execute. The CLI guard stops a wrapped Agent when the original repository changes. These controls do not form an operating-system sandbox; Docker isolation covers verification only when configured.

If `patchpilot` is unavailable, stop before changing code and tell the user to install `@patchpilot/sdk`. Do not emulate the Gate. Recommend `patchpilot setup --target codex --force`, then `patchpilot doctor`; the user must trust the installed Codex Hook in `/hooks`.

If the current prompt already says that you are inside a PatchPilot governed worktree, or provides `PATCHPILOT_SESSION_ID` or a PatchPilot contract briefing, do not start another PatchPilot session. Implement the supplied contract directly in the current worktree and return control to the parent CLI.

## When you are the active Agent

Do not launch another copy of yourself. Run:

```bash
patchpilot work "<the user's observable requirement>" --agent none --format json
```

Add `--allow`, `--invariant`, or `--verify` only when repository policy or the request requires a narrower or stronger contract. Read `data.session.workspacePath` and `data.briefingPath`. Perform every task edit in that workspace, following the generated briefing.

Use exactly the workspace returned by PatchPilot. Never copy, clone, mirror, or reinitialize the repository yourself. PatchPilot owns its worktree or clone fallback. If that workspace cannot be edited, stop and report the error.

For file-edit tools without a working-directory field, use absolute target paths under the returned workspace so the PreToolUse Hook can prove the write is governed. Codex Hook input does not reliably include a per-call shell working directory, so an Agent attached to the original repository must not run arbitrary shell commands directly. Use read-only inspection there and run configured checks through `patchpilot verify` or the finish command below. Wrapped `patchpilot work` mode is the option for unrestricted development commands inside the Agent workspace.

Record `git status --porcelain` in the original repository immediately after `work` returns. Before Gate and again before Apply, verify the original repository still has exactly that status. If it changed, including a cache, package store, lockfile, mirror, or temporary directory, stop and report a governance violation. Never copy files from the governed workspace into the original repository; only `patchpilot apply` may promote them.

Do not install packages or create a new lockfile merely to run verification. Run `patchpilot verify` to execute the contract's checks in the governed workspace. If required dependencies are missing, stop with the session isolated and report the missing prerequisite.

Show the user the current protection state with `patchpilot panel`. When implementation is ready, use the single recovery-aware finish command from the original repository:

```bash
patchpilot retry --apply
```

If Gate reports an intentional API-signature concern that is not already covered by the explicit requirement, keep the patch isolated and report it. Do not invent a bypass, approve a blocker, or create wrapper scripts outside the repository.

For a review-only request, run `patchpilot retry` without `--apply`. If the user rejects the result, run `patchpilot discard`; when the session adopted existing work, discard restores the user's original WIP and removes only Agent changes.

## When launching an external Agent

One command owns the normal lifecycle and applies only a passing exact patch:

```bash
patchpilot work "<requirement>"
```

The default profile launches Codex with `workspace-write` and injects the complete contract into its prompt. Other profiles:

```bash
patchpilot work "<requirement>" --agent claude
patchpilot work "<requirement>" --agent aider
patchpilot work "<requirement>" --review-only
patchpilot work "<requirement>" --resume <codex-exec-session-id>
```

Use `--resume last` only for a previous non-interactive Codex exec session. For a custom executable, place it after `--`; PatchPilot exposes the contract and briefing paths through environment variables.

## Respond to a blocked result

Keep the patch isolated. Run `patchpilot panel` first; it states where the code is, why promotion stopped, and the next command. Use `patchpilot diff` only when code-level detail is needed.

- If no active session is visible after a restart, run `patchpilot recover`.
- Correct code or reduce the patch in the governed workspace, then run `patchpilot retry --apply`.
- If the live guard found an original-repository write, restore or move only the reported unexpected path; `retry` records that the guard was cleared before rerunning the Gate.
- Never approve a blocker.
- Approve a non-blocker only with owner authorization and a concrete reason.
- If inferred scope is genuinely insufficient, discard the session and restart `work` with explicit `--allow` values. Do not broaden scope merely to make a patch pass.

## Use advanced commands only when needed

- Use `contract`, `begin`, `run`, `verify`, and `gate` separately for controlled automation or custom orchestration.
- Use stateless `ci --contract ... --base ... --head ...` as a required merge check.
- Read `references/contract-and-gate.md` for CI, sandbox, and advanced contract examples.

## Report evidence

Report the panel outcome first, then changed files, scope, budget, verification and isolation provider, Hook/guard result, Gate result, recovery stash, and remaining risk. Never call a host-process Agent or passing tests "fully isolated" or "secure."
