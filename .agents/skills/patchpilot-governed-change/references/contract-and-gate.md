# PatchPilot workflow reference

## Normal user journey

```bash
patchpilot work "Add optional minimum-price filtering"
```

`work` performs the complete lifecycle:

1. Detect clean or in-progress repository state.
2. If dirty, create a named recovery stash including untracked files.
3. Infer a non-catch-all contract from current changed areas or conventional code roots.
4. Use configured verification commands, detect project scripts, or fall back to `git diff --check`.
5. Create a detached worktree and restore adopted WIP there.
6. Inject the complete contract into the selected Agent's prompt.
7. Verify and Gate the resulting patch.
8. Apply only the exact passing patch; otherwise keep it isolated.

Use `--review-only` to stop after Gate. `status`, `diff`, `apply`, and `discard` manage a retained session.

## Contract controls

Override inference when the request needs narrower boundaries:

```bash
patchpilot work "Add minimum-price filtering" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --symbol filterProducts \
  --invariant "Keep result ordering" \
  --verify "bun test tests/catalog.test.ts" \
  --budget-files 4 \
  --budget-additions 120 \
  --budget-deletions 40
```

Rules:

- Use repository-relative POSIX paths.
- Never use `*`, `**`, or `**/*` as an allowed scope.
- Protected paths override allowed paths.
- Approvals start empty and are recorded only as timestamped session events.
- Verification commands are exact executable-and-argument strings; shell operators are rejected.
- Patch changes invalidate verification and Gate evidence.

Use a pre-reviewed contract when required:

```bash
patchpilot work --contract .patchpilot-contract.json
```

## In-progress work and recovery

When `work` sees tracked, staged, or untracked changes, it moves them into a Git recovery stash and applies that stash inside the isolated worktree. The stash is retained after success as a recovery point. If the session is discarded, PatchPilot restores the original WIP before removing the worktree.

Do not manually pop the recovery stash while its PatchPilot session is active. If setup fails before a session becomes active, PatchPilot attempts to restore the WIP automatically and leaves the stash intact.

## Agent profiles

- `codex`: `codex exec --sandbox workspace-write <briefing>`
- `claude`: `claude -p <briefing>`
- `aider`: `aider --message <briefing>`
- `none`: prepare a worktree and briefing for the currently active Agent or an IDE
- custom command after `--`: receives `PATCHPILOT_SESSION_ID`, `PATCHPILOT_CONTRACT`, `PATCHPILOT_WORKSPACE`, `PATCHPILOT_BRIEFING`, and `PATCHPILOT_BRIEFING_FILE`

`--resume <id>` and `--resume last` target saved non-interactive Codex exec sessions. They do not migrate a currently running desktop chat.

## System-isolated verification

Configure a trusted POSIX OCI image pinned by digest and fail closed:

```bash
patchpilot work "<requirement>" \
  --sandbox-image registry.example/patchpilot/bun@sha256:<64-hex-digest> \
  --require-image-digest \
  --require-sandbox
```

The Docker provider uses read-only host input, an anonymous writable workspace, no network by default, a read-only root, dropped capabilities, `no-new-privileges`, resource limits, and a small environment allowlist. The Agent itself remains a host process unless separately sandboxed.

## CI

Commit a reviewed contract and make this a required branch check:

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --format json
```

Exit `0` means pass, `1` means Agent/verification/policy failure, and `2` means usage/configuration/runtime/sandbox failure.
