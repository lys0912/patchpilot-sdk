# Security model

PatchPilot combines change-governance controls with an optional system boundary for repository verification. It does not claim that an in-process coding agent or arbitrary host extension is a complete malware sandbox.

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

Custom tools should mutate only through the supplied governed context. An in-process JavaScript extension can deliberately import filesystem or network APIs, so untrusted extensions require a separate process or container boundary.

## Host responsibilities

- Set `requireVerificationSandbox: true` or `--require-sandbox` for untrusted repositories.
- Pin production images by digest and control who may publish those images.
- Keep Docker updated and restrict daemon access; Docker daemon compromise is outside PatchPilot's boundary.
- Decide whether tests need a named network. The default `none` is safer.
- Protect model credentials and redact sensitive event data before persistence.
- Archive or replicate local JSON/JSONL audit storage when remote durability is required.
- Implement authorization around approvals, finding dismissals, and `apply()`.
- Add read isolation when agents must not see every tracked file.

## Explicit non-goals

- Full isolation of the in-process agent, model SDK, or arbitrary host extensions.
- Protection from a malicious Docker daemon, kernel exploit, or compromised approved image.
- Secret scanning, data-loss prevention, or supply-chain attestation by default.
- Multi-tenant isolation or remote policy storage.
- Guaranteed semantic correctness of model-generated code.

See [system isolation](system-isolation.md) for deployment and failure-mode details.
