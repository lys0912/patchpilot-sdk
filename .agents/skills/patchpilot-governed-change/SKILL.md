---
name: patchpilot-governed-change
description: Implement, continue, or review a code change through PatchPilot's low-friction CLI governance. Use when Codex should protect in-progress work, infer or enforce file/symbol/budget scope, work in an isolated Git worktree, bind verification to the exact patch, pass an auditable Gate, or safely apply/discard changes.
---

# PatchPilot Governed Change

Use the simple path by default. PatchPilot automatically handles clean repositories and existing uncommitted work, creates a recovery stash when adopting work, infers a contract, prepares an isolated worktree, and retains the exact reviewed patch.

PatchPilot isolates repository changes. It does not sandbox the Agent process from the host OS. Docker isolation covers verification only when configured.

## When you are the active Agent

Do not launch another copy of yourself. Run:

```bash
patchpilot work "<the user's observable requirement>" --agent none --format json
```

Add `--allow`, `--invariant`, or `--verify` only when repository policy or the request requires a narrower or stronger contract. Read `data.session.workspacePath` and `data.briefingPath`. Perform every task edit in that workspace, following the generated briefing.

Then run from the original repository:

```bash
patchpilot gate
patchpilot apply
```

For a review-only request, stop after Gate. If the user rejects the result, run `patchpilot discard`; when the session adopted existing work, discard restores the user's original WIP and removes only Agent changes.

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

Keep the patch isolated. Use `patchpilot status` and `patchpilot diff` to inspect it.

- Correct code or reduce the patch, then rerun `patchpilot gate`.
- Never approve a blocker.
- Approve a non-blocker only with owner authorization and a concrete reason.
- If inferred scope is genuinely insufficient, discard the session and restart `work` with explicit `--allow` values. Do not broaden scope merely to make a patch pass.

## Use advanced commands only when needed

- Use `contract`, `begin`, `run`, `verify`, and `gate` separately for controlled automation or custom orchestration.
- Use stateless `ci --contract ... --base ... --head ...` as a required merge check.
- Read `references/contract-and-gate.md` for CI, sandbox, and advanced contract examples.

## Report evidence

Report the outcome, changed files, inferred or explicit scope, budget, verification commands and isolation provider, Gate result, recovery stash when present, and remaining risk. Never call a host-process Agent or passing tests “fully isolated” or “secure.”
