# PatchPilot CLI

PatchPilot is an Agent-independent command-line governance layer for code changes. It works with Codex, Claude Code, Aider, custom scripts, or any other tool that can edit files—without requiring that Agent to embed a PatchPilot SDK.

The CLI is the primary product. The TypeScript SDK remains available as the policy and analysis engine for deeper integrations.

```text
requirement + narrow change contract
  -> isolated Git worktree
  -> any Agent or human edits
  -> exact verification evidence
  -> deterministic policy and review Gate
  -> apply the reviewed patch, or discard it
```

## Install

```bash
npm install --global @patchpilot/sdk
patchpilot --version
```

Projects can pin it instead:

```bash
npm install --save-dev @patchpilot/sdk
npx patchpilot --help
```

The optional `@oh-my-pi/pi-coding-agent` dependency is needed only for the deep controlled-write SDK adapter.

## Quick start: wrap any CLI Agent

Initialize team policy once and commit `.patchpilot.json` plus `.gitignore`:

```bash
patchpilot init
git add .patchpilot.json .gitignore
git commit -m "Configure PatchPilot"
```

Create a narrow task contract:

```bash
patchpilot contract create \
  --requirement "Add optional minimum-price filtering" \
  --allow "src/catalog/**" \
  --allow "tests/catalog/**" \
  --invariant "Keep product order" \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck"
```

Run any command-line Agent inside PatchPilot's isolated worktree:

```bash
patchpilot run -- codex exec "Implement the confirmed change contract"
patchpilot run -- claude "Implement the confirmed change contract"
patchpilot run -- aider --message "Implement the confirmed change contract"
```

The wrapped process receives `PATCHPILOT_SESSION_ID`, `PATCHPILOT_CONTRACT`, and `PATCHPILOT_WORKSPACE`. Its patch stays quarantined after it exits. PatchPilot verifies and gates the actual diff; it does not apply automatically unless `--apply` is explicitly supplied.

```bash
patchpilot status
patchpilot diff --stat
patchpilot gate
patchpilot apply       # only after a passing Gate
# or
patchpilot discard
```

## Agents that cannot be wrapped

For desktop Agents and IDE extensions, start a manual session:

```bash
patchpilot begin
```

Make all edits under the returned workspace path, then run:

```bash
patchpilot verify
patchpilot gate
patchpilot apply
```

The bundled `$patchpilot-governed-change` Skill teaches Codex this workflow. CI should run the Gate again because a Skill standardizes behavior but is not itself a mandatory security boundary.

## CI Gate

`patchpilot ci` is stateless and requires an explicit contract:

```bash
patchpilot ci \
  --contract .patchpilot-contract.json \
  --base origin/main \
  --head HEAD \
  --fail-on high \
  --format json
```

Make that command a required branch check. Local Git hooks improve convenience but are bypassable; CI is the authoritative merge boundary.

## Command surface

| Command | Purpose |
| --- | --- |
| `init` | Create `.patchpilot.json` and ignore runtime state. |
| `contract create/validate/show` | Create and validate the task's executable scope. |
| `begin` | Create an isolated worktree for a manually driven Agent. |
| `run -- <command>` | Run any CLI Agent in a new governed worktree. |
| `status`, `list`, `diff` | Inspect durable sessions and patches. |
| `verify` | Run exact contract commands and bind evidence to the patch hash. |
| `gate` | Verify, inspect, and persist a pass/fail decision. |
| `approve`, `unapprove` | Audit an owner-approved non-blocker review exception. |
| `apply`, `discard` | Promote the exact reviewed patch or destroy the worktree. |
| `ci` | Run a stateless contract Gate for CI. |
| `inspect`, `explain` | Review an existing working, staged, or ref-to-ref diff. |
| `sandbox-check` | Check the configured Docker verification backend. |

All commands accept `--format json` and return a versioned envelope with `ok`, `command`, `exitCode`, and `data`. Exit code `0` means success/pass, `1` means an Agent, verification, or policy failure, and `2` means usage, configuration, runtime, or sandbox availability failure.

See the [complete CLI reference](docs/cli.md).

## What is actually enforced

| Mode | Integration required | Boundary |
| --- | --- | --- |
| CLI Gate | none | Rejects an existing diff before merge. |
| CLI session | Agent can edit a supplied path | Keeps changes in a detached worktree; only an exact passing patch can be applied. |
| CLI wrapper | Agent has a command-line entry point | Runs the Agent in the worktree and quarantines non-zero or rejected output. |
| Controlled-write SDK adapter | Agent exposes a real tool-control surface | Checks file, protected-path, symbol, and budget policy before each mutation. |

The generic wrapper is a host process, not a malware sandbox. It prevents unreviewed changes from being promoted to the original repository, but the wrapped process still has the host permissions of the invoking user. Run untrusted Agents in a separate OS/container sandbox.

## System-isolated verification

Repository tests and builds execute repository-controlled code. Configure a host-approved POSIX OCI image in `.patchpilot.json`:

```json
{
  "schemaVersion": 1,
  "sandbox": {
    "image": "registry.example/patchpilot/bun@sha256:<64-hex-digest>",
    "required": true,
    "requireImageDigest": true,
    "allowImagePull": false,
    "network": "none"
  }
}
```

```bash
patchpilot sandbox-check
patchpilot verify --require-sandbox
patchpilot gate --require-sandbox
```

The provider uses read-only host input, an anonymous writable workspace volume, no network by default, a read-only root, dropped Linux capabilities, `no-new-privileges`, resource limits, and a small environment allowlist. It never retries on the host after a container startup failure. See [system isolation](docs/system-isolation.md) and the [security model](docs/security-model.md).

## Review exceptions

A failed Gate may expose a review finding that the responsible owner accepts:

```bash
patchpilot approve \
  --rule api.signature \
  --reason "API owner approved the optional parameter"
patchpilot gate
```

Approvals are append-only audit events. Blocker findings cannot be approved; correct the patch or contract instead. A patch change invalidates the previous Gate and verification evidence.

## TypeScript SDK

Applications that need an embedded lifecycle can continue to use the public SDK:

```ts
import { PatchPilot } from "@patchpilot/sdk";
import { createOmpAdapter } from "@patchpilot/sdk/omp";

const task = await new PatchPilot({ adapter: createOmpAdapter() }).createTask({
  cwd: "/path/to/repository",
  requirement: "Add minimum-price filtering",
});
```

The OMP adapter remains the strongest included mode because it removes built-in mutation and shell tools and routes writes through PatchPilot policy. Other vendors should only claim `controlled-write` when their actual integration surface supports it. See the [adapter contract](docs/adapter-contract.md).

## Companion Skill

The repository ships `.agents/skills/patchpilot-governed-change`. It invokes the CLI lifecycle, keeps output bounded, requires truthful isolation evidence, and refuses to describe a post-diff Gate as write-time prevention. The skill directory is also included in the npm package.

## Development

```bash
bun install
bun run check
bun run e2e:omp
```

The test suite covers the SDK, CLI lifecycle, arbitrary Agent wrapper, policy failures, evidence binding, audit records, stale-patch rejection, packaging, and Docker command hardening. A Docker-equipped release runner should additionally execute a live container smoke test.

## License

MIT
