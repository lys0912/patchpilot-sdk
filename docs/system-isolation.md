# System-isolated verification

PatchPilot's Docker provider is designed for test, typecheck, lint, and build commands that execute repository-controlled code. Its goal is to keep that code away from writable host data, secrets, ambient network access, and unconstrained host resources.

This boundary complements two host-side controls: the Codex `PreToolUse` Hook rejects supported ungoverned tool calls before they run, and the CLI live guard stops a wrapped Agent after detecting an original-repository mutation. Neither host-side control contains arbitrary access outside the repository, so Docker or another OS boundary is still required for hostile-Agent threat models.

## Boundary

```text
host application
  -> exact allowlisted executable + arguments
  -> Docker daemon
     -> read-only /input bind mount
     -> copy into anonymous /workspace volume
     -> network none + read-only root + dropped capabilities
     -> verification command
  <- exit code, bounded output, duration, isolation evidence
```

The verification command can modify its anonymous workspace and `/tmp`, which are destroyed with the container. It cannot write through the `/input` mount. The Docker socket and host identity material are absent.

## SDK configuration

```ts
const sandbox = new DockerVerificationSandbox({
  image: "registry.example/patchpilot/node@sha256:<64-hex-digest>",
  requireImageDigest: true,
  network: "none",
  memoryMb: 1024,
  cpus: 2,
  pidsLimit: 256,
  tmpfsMb: 256,
  timeoutMs: 600_000,
});

const pilot = new PatchPilot({
  adapter,
  verificationSandbox: sandbox,
  requireVerificationSandbox: true,
});
```

`detect()` checks daemon availability and local image availability. Image pulls are disabled unless `allowImagePull: true` is explicitly set. `run()` checks again immediately before starting the container and uses the resolved local image ID when available.

## Failure behavior

| Configuration | Provider unavailable | Result |
| --- | --- | --- |
| no provider, sandbox not required | command runs on host | evidence says `host-process`, network `host` |
| provider configured, sandbox not required | command runs on host | evidence records explicit fallback |
| sandbox required | command does not run | verification fails closed |
| provider starts but Docker returns an error | no host retry | task or Gate fails |

For untrusted repositories, always choose the fail-closed row. A sandbox execution error is never converted into host execution.

## Image policy

- Build small team-owned images containing only the required runtime and dependency tools.
- Pin production use by digest and enable `requireImageDigest`.
- Preload images on runners; keep `allowImagePull` false in restricted environments.
- Do not bake production secrets, cloud credentials, or Docker clients into images.
- The image must be a POSIX image with `/bin/sh` and `cp`.

Dependency installation normally needs a controlled solution: pre-bake dependencies, use an internal proxy on a dedicated Docker network, or provide a read-only package cache that has been independently reviewed. Do not switch to host networking merely to make a build pass.

## Remaining risk

The provider reduces host exposure but does not defend against a malicious Docker daemon, a container escape, an approved image that is already compromised, or untrusted code executed elsewhere in the host process. PatchPilot's controlled-write adapter limits model mutations; the Docker provider separately contains verification. Deploy both when both risks matter.
