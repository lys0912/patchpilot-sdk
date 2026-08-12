---
name: patchpilot-governed-change
description: Govern an implementation or review with the PatchPilot CLI. Use for minimal or safety-critical code changes, explicit file/symbol/budget constraints, protected paths, isolated verification, evidence-bound quality gates, or an auditable apply decision across Codex, Claude Code, Aider, and other coding agents.
---

# PatchPilot Governed Change

Use PatchPilot as an agent-independent control plane: define a narrow contract, work in a disposable Git worktree, verify the exact patch, pass the Gate, and only then apply it to the original repository.

PatchPilot constrains the repository change lifecycle. The CLI wrapper does not sandbox the wrapped agent process from the host operating system. Docker isolation applies to verification commands when configured and required.

## Prepare

1. Read repository instructions, the request or PRD, relevant code and tests, and current Git status. Preserve unrelated work.
2. Run `patchpilot --version`. If unavailable, report the installation requirement; do not silently replace PatchPilot with an informal review.
3. Read `.patchpilot.json` if present. Run `patchpilot init` only when the user has asked to configure the repository because it creates tracked configuration and updates `.gitignore`.
4. State the intended behavior, non-goals, invariants, allowed files or directories, protected paths, change budget, and exact verification commands.

## Create and validate the contract

Create the narrowest credible contract:

```bash
patchpilot contract create \
  --requirement "<observable outcome>" \
  --allow "src/feature/**" \
  --allow "tests/feature/**" \
  --invariant "<behavior that must remain unchanged>" \
  --verify "<exact test command>"
patchpilot contract validate
```

Never use a catch-all scope, pre-fill approvals, or expand a budget merely to make an existing patch pass. Stop for user direction when the requirement is materially ambiguous, a protected path must change, or the necessary scope exceeds the confirmed contract.

See `references/contract-and-gate.md` for contract rules, configuration, CI, and sandbox examples.

## Choose the execution path

For a separate coding-agent executable, let PatchPilot own the entire lifecycle:

```bash
patchpilot run -- <agent-command> <arguments...>
```

Use `--apply` only when the user has authorized implementation and application. PatchPilot still refuses application unless the exact reviewed patch passes the Gate.

When you are the active coding agent, do not recursively launch yourself. Instead:

1. Run `patchpilot begin --format json`.
2. Read `data.workspacePath` from the output.
3. Perform every task edit in that isolated worktree, never in the original repository.
4. Run `patchpilot diff`, `patchpilot verify`, and `patchpilot gate` from the original repository or with `--cwd` pointing to it.
5. Run `patchpilot apply` only for an implementation request after Gate passes. For review-only work, report findings and leave the original repository unchanged.
6. Run `patchpilot discard` when the user rejects the change or the session should be abandoned.

For an already existing diff or CI, use stateless `patchpilot gate`. CI must pass an explicit committed contract and a Git surface such as `--base origin/main --head HEAD`.

## Make the change

- Edit only allowed files and symbols.
- Keep APIs, dependencies, generated files, formatting, and unrelated behavior unchanged unless explicitly required.
- Add the smallest focused test that proves the requirement and named invariants.
- Inspect the diff after meaningful edits and remove incidental churn.
- Treat dependencies, lockfiles, migrations, CI, secrets, ownership, and release files as separate approval boundaries.

## Verify truthfully

Treat repository commands as untrusted code.

- For untrusted or team-controlled repositories, configure a host-approved OCI image pinned by digest, require the sandbox, keep networking disabled, and run `patchpilot sandbox-check` first.
- If required isolation is unavailable, stop. Never silently fall back to host execution.
- Host verification is acceptable only when repository policy permits it. Report its provider as `host-process`, not as a sandbox.
- Never inject credentials, home directories, Docker sockets, package tokens, or broad host environment state into a verification container.
- Use exact commands without shell operators, substitution, or dynamically constructed command strings.

PatchPilot binds verification and Gate evidence to the patch hash. Any subsequent code change makes that evidence stale and requires verification and Gate to run again.

## Resolve Gate results

Correct open findings by reducing or fixing the patch. Approval is an exception mechanism, not a bypass:

- Never approve a blocker.
- Approve a non-blocker only with a concrete owner-authorized reason: `patchpilot approve --rule <rule-id> --reason "<reason>"`.
- Re-run verification and Gate after code changes.
- Apply only after a passing Gate. PatchPilot compares the patch at apply time with the exact reviewed patch.

## Report evidence

Finish with the behavior change, changed files and symbols, contract/budget outcome, verification commands and exit results, isolation provider/network/image, Gate result, approvals and reasons, remaining risk, and actual commit or pull-request state.

Never claim that passing tests makes a change “safe,” “secure,” or “fully isolated.” State the boundary that was enforced and the trusted components that remain.
