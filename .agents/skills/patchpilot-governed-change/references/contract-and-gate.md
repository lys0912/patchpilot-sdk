# Change contract and Gate reference

## Contract file

Use a JSON object accepted by `patchpilot inspect --contract`. Keep the user requirement separate in `--requirement`.

```json
{
  "allowedFiles": ["src/catalog/**", "tests/catalog/**"],
  "allowedSymbols": ["filterProducts", "CatalogQuery"],
  "protectedFiles": [".env*", ".git/**", "**/*.pem", "**/*.key", "**/*lock*"],
  "mustNotChange": ["Keep output order", "Do not change the product shape"],
  "budget": { "files": 4, "additions": 120, "deletions": 40 },
  "verificationCommands": ["bun test tests/catalog.test.ts", "bun run typecheck"],
  "approvedFiles": [],
  "approvedSymbols": []
}
```

Rules:

- Use repository-relative POSIX-style paths. Reject absolute paths and `..` traversal.
- Avoid catch-all scopes such as `**/*`; list the smallest coherent directories or files.
- Keep initial `approvedFiles` and `approvedSymbols` empty. They record later approvals, not assumed permission.
- Include security-sensitive defaults in `protectedFiles`, then add repository-specific release, deployment, ownership, or migration paths.
- Make `mustNotChange` observable. Prefer “keep output order” over “avoid regressions.”
- Allow only exact executable-and-argument commands. PatchPilot rejects shell operators.

Validate the file:

```bash
node .agents/skills/patchpilot-governed-change/scripts/validate-contract.mjs .patchpilot/contract.json
```

The script has no package dependencies. Replace `node` with `bun` when the repository standardizes on Bun.

## System-isolated verification

Use a host-approved POSIX OCI image containing the required runtime. Prefer a digest reference from the team's trusted registry.

```bash
patchpilot sandbox-check \
  --sandbox-image registry.example/patchpilot/bun@sha256:<64-hex-digest> \
  --require-image-digest
```

Gate a working-tree patch and fail closed if the sandbox is unavailable:

```bash
patchpilot inspect \
  --requirement "Add an optional minimum-price filter" \
  --contract .patchpilot/contract.json \
  --verify "bun test tests/catalog.test.ts" \
  --verify "bun run typecheck" \
  --sandbox-image registry.example/patchpilot/bun@sha256:<64-hex-digest> \
  --require-image-digest \
  --require-sandbox \
  --fail-on high
```

For a pull-request range, add `--base origin/main --head HEAD`. For staged content, add `--staged` instead. Do not mix Git surfaces unless the CLI documents that combination.

The Docker provider mounts the selected repository read-only at `/input`, copies it into an anonymous volume at `/workspace`, and executes there with no network by default, a read-only root filesystem, dropped Linux capabilities, `no-new-privileges`, PID/CPU/memory limits, and a small environment allowlist. The approved container image and Docker daemon remain trusted components.

## SDK enforcement

Use the SDK when the agent itself must be prevented from bypassing file, symbol, or budget checks:

```ts
import { DockerVerificationSandbox, PatchPilot } from "@patchpilot/sdk";
import { createOmpAdapter } from "@patchpilot/sdk/omp";

const pilot = new PatchPilot({
  adapter: createOmpAdapter(),
  verificationSandbox: new DockerVerificationSandbox({
    image: "registry.example/patchpilot/bun@sha256:<64-hex-digest>",
    requireImageDigest: true,
  }),
  requireVerificationSandbox: true,
});
```

The included OMP adapter is `controlled-write`: it does not expose built-in shell/edit/write tools during execution. Custom in-process adapters, inspectors, write guards, and tools are trusted host code and need a separate process boundary if they are not trusted.
