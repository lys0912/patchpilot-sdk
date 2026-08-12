# PatchPilot CLI contract and Gate reference

## Repository configuration

`patchpilot init` creates `.patchpilot.json` and adds the runtime directory `.patchpilot/` to `.gitignore`. Commit the configuration, but never commit runtime session state.

Important policy fields are:

- `protectedFiles`: paths that remain blocked even when they match an allowed scope;
- `budget`: maximum changed files, additions, and deletions;
- `verificationCommands`: exact commands required before Gate can pass;
- `gate.failOn`: minimum open severity that fails Gate;
- `gate.requireVerification`: fail closed when evidence is absent;
- `sandbox`: optional Docker image, digest, pull, network, and fail-closed settings.

## Contract creation

Create a runtime contract with repeated options:

```bash
patchpilot contract create \
  --requirement "Add an optional minimum-price filter" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --symbol filterProducts \
  --invariant "Keep output order" \
  --invariant "Do not change the product shape" \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck" \
  --budget-files 4 \
  --budget-additions 120 \
  --budget-deletions 40
```

Use `--output <path>` for a committed CI contract. Validate it with `patchpilot contract validate --contract <path>`.

Rules:

- Use repository-relative POSIX paths; absolute paths and `..` traversal are invalid.
- Do not use catch-all scopes such as `*`, `**`, or `**/*`.
- Keep `approvedFiles` and `approvedSymbols` empty at creation. CLI approvals are separate, timestamped audit events.
- Protected paths take precedence over allowed paths.
- Use observable invariants, such as “keep output order,” rather than vague promises.
- Verification commands are exact executable-and-argument strings. Shell operators are rejected.

## Agent wrapper

PatchPilot can govern any executable that edits the current repository:

```bash
patchpilot run --apply -- codex exec "Implement the contract"
patchpilot run --apply -- claude -p "Implement the contract"
patchpilot run --apply -- aider --message "Implement the contract"
```

The wrapped process runs inside a detached worktree and receives `PATCHPILOT_SESSION_ID`, `PATCHPILOT_CONTRACT`, and `PATCHPILOT_WORKSPACE`. A non-zero agent exit, failed verification, failed Gate, or stale patch prevents apply.

On platforms where an agent is installed as a script shim, invoke it through its package runner, for example `patchpilot run -- npx claude ...`.

## Manual lifecycle

```bash
patchpilot begin --format json
# Make edits only in the returned data.workspacePath.
patchpilot diff
patchpilot verify
patchpilot gate --fail-on high
patchpilot apply
```

`patchpilot status`, `list`, and `diff --session <id>` expose durable local session state. `discard` removes the isolated worktree without changing the original repository.

## Pull requests and CI

Use a committed, reviewed contract. `ci` deliberately refuses an implicit runtime contract:

```bash
patchpilot ci \
  --base origin/main \
  --head HEAD \
  --contract .patchpilot-contract.json \
  --format json
```

Exit code `0` means Gate passed, `1` means policy/verification/agent failure, and `2` means usage, configuration, runtime, or sandbox availability failure.

## System-isolated verification

Use a trusted POSIX OCI image pinned by digest:

```bash
patchpilot sandbox-check \
  --sandbox-image registry.example/patchpilot/bun@sha256:<64-hex-digest> \
  --require-image-digest

patchpilot gate \
  --contract .patchpilot-contract.json \
  --verify "bun test" \
  --sandbox-image registry.example/patchpilot/bun@sha256:<64-hex-digest> \
  --require-image-digest \
  --require-sandbox
```

The Docker provider mounts the repository read-only at `/input`, copies it into an anonymous volume at `/workspace`, disables networking by default, uses a read-only root filesystem, drops capabilities, enables `no-new-privileges`, applies resource limits, and exposes only a small environment allowlist. The image, Docker daemon, host application, and host operating system remain trusted.

The CLI worktree isolates Git changes from the original repository. It does not prevent the wrapped process from reading or writing elsewhere on the host. Use an OS sandbox or container around the agent process when that threat model matters.
