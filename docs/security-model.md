# Security model

PatchPilot combines an agent-independent CLI change lifecycle, SDK governance controls, and an optional system boundary for repository verification. It does not claim that a wrapped or in-process coding agent is a complete malware sandbox.

## Enforced by the CLI lifecycle

- A trusted Codex `PreToolUse` Hook denies supported write calls before execution when they target the original repository, leave the governed workspace, touch protected paths, or exceed file scope.
- While a wrapped Agent runs, a live guard detects original-repository changes, records the paths, and terminates the wrapped process tree.
- Every session starts from a clean original repository and uses a detached Git worktree.
- The wrapped Agent receives the worktree path and task contract through explicit environment variables.
- A non-zero Agent exit quarantines its patch and prevents application.
- Contract scope, protected paths, symbols, and budgets are checked against the actual diff.
- Verification evidence is bound to the patch SHA-256; later changes make it stale.
- Gate decisions and owner-approved non-blocker exceptions are persisted with timestamped append-only events.
- Blocker findings cannot be approved through the CLI.
- Apply checks the current patch hash and applies the exact reviewed patch, then checks the original HEAD and cleanliness again.
- Stateless CI requires an explicit contract and exposes stable machine-readable output and exit codes.
- In-progress adoption stores tracked, staged, and untracked work in a retained recovery stash before cleaning the original repository.
- Discard restores adopted WIP before removing Agent changes; setup failures attempt the same recovery before returning.

Automatic contracts trade some pre-write precision for a low-friction default. They never use a repository-wide catch-all: clean repositories use detected conventional code roots, while in-progress repositories use current changed areas. Explicit team contracts and `--allow` scopes remain preferable for high-risk changes, and the post-change Gate remains authoritative.

The CLI wrapper uses direct executable-and-argument process invocation rather than a shell. On Windows, guard termination kills the wrapper process tree rather than only the PowerShell bridge. Its detached worktree is repository-state isolation, not host-process isolation: the Agent still has the invoking user's filesystem, network, credential, and process permissions. The live guard is polling-based and the Codex Hook covers supported local tool paths; neither is a kernel filesystem access-control policy. Put the entire Agent invocation in an operating-system or container sandbox when that threat model matters.

## Enforced by the controlled-write OMP adapter

- Coding sessions do not receive OMP's built-in edit, write, shell, eval, or delegation tools.
- Host write tools canonicalize paths and reject workspace escapes.
- Protected paths and confirmed file scope are checked before mutation.
- File and AST symbol expansion becomes an approval request.
- Change-budget violations roll back the latest write.
- Agent-selected verification commands are rejected unless the exact command is in the confirmed contract.
- The final diff must reconcile with governed-write evidence.
- Patches are created in detached Git worktrees.
- Apply refuses a changed HEAD or dirty original repository.

## Enforced by the Docker verification provider

- The host workspace is bind-mounted read-only at `/input`.
- Content is copied to an anonymous Docker volume and executed from `/workspace`; verification cannot write back to the host workspace.
- Container networking defaults to `none`.
- The root filesystem is read-only, with only `/tmp` and the anonymous workspace writable.
- All Linux capabilities are dropped and `no-new-privileges` is enabled.
- PID, CPU, memory, file-descriptor, and temporary-storage limits are applied.
- Only `CI`, `HOME`, `TMPDIR`, and explicitly configured environment values enter the container.
- Host home directories, credentials, SSH agents, cloud configuration, package tokens, and the Docker socket are not mounted.
- Image pulls are disabled by default. Teams can require immutable image-digest references.
- Every verification record states whether it was sandboxed, the provider, network mode, and resolved image.
- `requireVerificationSandbox` and `--require-sandbox` fail closed instead of falling back to the host.

The approved POSIX OCI image must provide `/bin/sh` and `cp`. PatchPilot resolves a locally installed image to its immutable image ID before execution. If image pulling is explicitly enabled, the Docker daemon performs the pull under host policy.

## Trusted components

- The host application, operating system, Docker daemon, and approved container image.
- The selected model provider and adapter implementation.
- Team `writeGuards`, `inspectors`, and custom tool implementations, which execute as host code.
- The approval authority and any code that calls `apply()`.
- The wrapped Agent for everything it can access outside the governed worktree unless the host separately sandboxes that process.

Custom tools should mutate only through the supplied governed context. An in-process JavaScript extension can deliberately import filesystem or network APIs, so untrusted extensions require a separate process or container boundary.

## Host responsibilities

- Set `requireVerificationSandbox: true` or `--require-sandbox` for untrusted repositories.
- Pin production images by digest and control who may publish those images.
- Keep Docker updated and restrict daemon access; Docker daemon compromise is outside PatchPilot's boundary.
- Decide whether tests need a named network. The default `none` is safer.
- Protect model credentials and redact sensitive event data before persistence.
- Archive or replicate local JSON/JSONL audit storage when remote durability is required.
- Implement authorization around approvals, finding dismissals, and `apply()`.
- Make `patchpilot ci` a required merge check; local hooks and voluntary Skill instructions remain bypassable.
- Review and trust the installed Codex Hook with `/hooks`; changed Hook definitions require renewed trust.
- Add read isolation when agents must not see every tracked file.

## Explicit non-goals

- Full host isolation or complete syscall-level interception of a CLI-wrapped or in-process agent, model SDK, hosted tool, or arbitrary host extension.
- Protection from a malicious Docker daemon, kernel exploit, or compromised approved image.
- Secret scanning, data-loss prevention, or supply-chain attestation by default.
- Multi-tenant isolation or remote policy storage.
- Guaranteed semantic correctness of model-generated code.

See [system isolation](system-isolation.md) for deployment and failure-mode details.
