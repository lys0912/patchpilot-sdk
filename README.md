# PatchPilot SDK

PatchPilot is a headless TypeScript SDK that puts a policy and evidence boundary around coding agents. It is not an editor and it does not require a desktop or web UI.

Your application owns the experience. PatchPilot owns the governed task lifecycle:

```text
short requirement
  -> read-only repository understanding
  -> human-confirmed intent and change contract
  -> isolated Git worktree and agent execution through controlled write tools
  -> deterministic policy checks and team inspectors
  -> verification evidence and independent CR narrative
  -> host-controlled apply or discard
```

## Why this is different from a skill

A skill can ask an agent to make a small patch. PatchPilot makes important boundaries executable:

- the agent has no direct `edit`, `write`, or shell tool in the OMP adapter;
- every mutation is checked against file scope, protected paths, and a change budget;
- out-of-scope writes become host approval events;
- a budget-violating write is rolled back immediately;
- the final diff is rejected if a changed file has no governed-write evidence;
- verification comes from commands confirmed by the host, not the agent's prose;
- verification can fail closed inside a network-denied Docker sandbox without host-workspace write access;
- an independent review produces a CR brief from the actual diff and evidence.

## Install

```bash
npm install @patchpilot/sdk @oh-my-pi/pi-coding-agent
```

The OMP dependency is optional for applications that provide another adapter.

## Embed it

```ts
import { PatchPilot } from "@patchpilot/sdk";
import { createOmpAdapter } from "@patchpilot/sdk/omp";

const pilot = new PatchPilot({
  adapter: createOmpAdapter(),
  onEvent(event) {
    // Render this in a CLI, IDE, CI job, web service, or your own product.
    console.log(event.type, event.data);
  },
});

const task = await pilot.createTask({
  cwd: "/path/to/repository",
  requirement: "商品列表支持最低价格筛选",
});

const intent = await task.understand();

// Your UI asks only blocking business questions, then confirms the contract.
await task.confirmIntent({
  answers: Object.fromEntries(
    intent.ambiguities
      .filter((item) => item.blocking)
      .map((item) => [item.id, item.recommended ?? item.options[0]]),
  ),
  allowedFiles: ["src/catalog/**", "tests/catalog/**"],
  allowedSymbols: ["filterProducts", "CatalogQuery"],
  protectedFiles: ["package.json", "**/*lock*", ".env*"],
  budget: { files: 4, additions: 120, deletions: 60 },
  verificationCommands: ["npm test"],
});

const result = await task.runToCompletion({
  approvalHandler(request) {
    // Replace this with your UI, policy service, Slack flow, or CI rule.
    return { approved: false, reason: `No scope expansion: ${request.target}` };
  },
});

console.log(result.review.markdown);

if (result.review.readiness === "ready") await task.apply();
else await task.discard();
```

The reviewed task remains controllable until it is applied or discarded:

```ts
await task.followUp("Keep the existing exported function signature.");
await task.minimize();                         // address open findings with a smaller patch
await task.revertFile("src/catalog/query.ts");
task.dismissFinding(findingId, "Approved by the API owner");
await task.abort();
```

## Inspect existing changes and CI gates

Inspection does not require an agent and does not require a clean repository:

```ts
const pilot = new PatchPilot();
const result = await pilot.inspect({
  cwd: "/path/to/repository",
  requirement: "Add catalog price filtering",
  base: "origin/main",
  head: "HEAD",
});

if (result.review.readiness !== "ready") process.exitCode = 1;
```

The package also installs a Gate CLI:

```bash
patchpilot inspect --staged --format json --fail-on high
patchpilot inspect --base origin/main --head HEAD --fail-on high
patchpilot explain --base origin/main --head HEAD --format markdown
```

Working-tree inspection includes untracked files. Staged and ref-to-ref modes inspect exactly the selected Git inputs.

## System-isolated verification

Repository test and build commands execute repository code. PatchPilot can run them in an ephemeral Docker container and fail closed when the sandbox is unavailable:

```ts
import { DockerVerificationSandbox, PatchPilot } from "@patchpilot/sdk";

const pilot = new PatchPilot({
  adapter,
  verificationSandbox: new DockerVerificationSandbox({
    image: "registry.example/patchpilot/bun@sha256:<64-hex-digest>",
    requireImageDigest: true,
  }),
  requireVerificationSandbox: true,
});
```

The provider mounts the selected repository read-only, copies it into an anonymous Docker volume, and runs there with no network by default, a read-only root filesystem, all Linux capabilities dropped, `no-new-privileges`, resource limits, and an explicit environment allowlist. It does not mount the Docker socket, host home, credentials, or the original repository as writable.

The Gate CLI supports the same boundary:

```bash
patchpilot sandbox-check --sandbox-image IMAGE@sha256:DIGEST --require-image-digest
patchpilot inspect --requirement "Add minimum-price filtering" \
  --contract .patchpilot/contract.json \
  --verify "bun test" \
  --sandbox-image IMAGE@sha256:DIGEST \
  --require-image-digest --require-sandbox --fail-on high
```

Without `requireVerificationSandbox` or `--require-sandbox`, an unavailable configured provider may fall back to the host and records that fact as `host-process`. For untrusted repositories, enable the fail-closed option. The approved image, Docker daemon, model adapter, and in-process host extensions remain trusted components. See [system isolation](docs/system-isolation.md).

## Companion Codex skill

The repository includes the official `$patchpilot-governed-change` skill at `.agents/skills/patchpilot-governed-change`. It guides an agent through a narrow change contract, validates the contract with a deterministic script, chooses the honest enforcement path, requires truthful isolation evidence, runs PatchPilot Gate, and reports residual risk.

The skill complements the SDK: the skill standardizes agent behavior, while the SDK and Docker provider enforce executable boundaries. Cloning this repository makes the project skill available to Codex; teams can also copy that skill directory into their managed skill catalog.

## Durable tasks and audit records

When `dataDirectory` is configured, every task state and event is persisted. A restarted host can recover the worktree, evidence, findings, and review, then create a new controlled agent session for follow-up work:

```ts
const pilot = new PatchPilot({ adapter, dataDirectory: "/var/lib/patchpilot" });
const tasks = pilot.listTasks();
const task = await pilot.loadTask(tasks[0].id);
const audit = pilot.getAuditLog(task.id);
```

State is stored as versioned JSON and the audit trail as append-only JSONL, so hosts can archive or ingest it without a PatchPilot-specific database.

`task.run()` is also an async generator when a host wants to render live events:

```ts
for await (const event of task.run()) {
  if (event.type === "approval.requested") {
    const request = event.data.request as { id: string };
    task.resolveApproval(request.id, { approved: false });
  }
}
```

## Team policy extensions

Teams can add enforcement and analysis without forking PatchPilot:

```ts
const pilot = new PatchPilot({
  adapter: createOmpAdapter(),
  writeGuards: [{
    id: "payments-owner",
    evaluate({ path }) {
      return path.startsWith("src/payments/")
        ? { action: "approval", reason: "Payments owner approval required" }
        : { action: "allow" };
    },
  }],
  inspectors: [{
    id: "company-privacy",
    async inspect({ diff }) {
      return inspectPrivacyRisk(diff); // Return PatchPilot Finding[]
    },
  }],
});
```

`registerWriteGuard()`, `registerInspector()`, and `registerTool()` can also add or remove extensions dynamically. Custom tools receive a governed context for reads, edits, writes, deletes, Diff snapshots, and allowlisted verification; host extension code is trusted, while every context mutation still passes PatchPilot policy and audit recording.

Use this for AppSec, privacy, dependency, infrastructure, architecture, or business-specific gates.

## Adapter truthfulness

Adapters declare one governance level:

| Level | Meaning |
| --- | --- |
| `controlled-write` | PatchPilot owns every mutation tool and can enforce before writes. |
| `approval-mediated` | The external agent owns writes but exposes a reliable approval hook. |
| `observe-only` | PatchPilot can inspect events and diffs but cannot prevent a write. |

Task execution currently requires `controlled-write`. The included OMP adapter is the first production adapter. Codex, Claude Code, and other products should be added as separate adapters only when their real control surface can honestly support one of these levels.

See [Adapter contract](docs/adapter-contract.md), [security model](docs/security-model.md), [system isolation](docs/system-isolation.md), and [validation](docs/validation.md).

## Current scope

Included in `0.3.0`:

- public SDK lifecycle and async event protocol;
- OMP/Pi in-process adapter with an exact tool allowlist;
- read-only intent analysis with deterministic fallback;
- isolated Git worktrees and clean-repository safety checks;
- file scope, protected path, change budget, and approval handling;
- pre-commit AST symbol scope with symbol-expansion approvals;
- governed edit/write/delete/diff/verification tools;
- fail-closed Docker verification with read-only host input, anonymous workspace storage, network denial, privilege and resource restrictions, image pinning, and isolation evidence;
- custom governed tools, team write guards, and post-diff inspectors;
- TypeScript/JavaScript AST analysis for symbol renames, exported API changes, unused abstractions, branch growth, defensive code, attribution, dependencies, and formatting noise;
- follow-up, abort, minimize, file revert, and finding resolution APIs;
- working-tree, staged, and ref-to-ref static inspection plus a Gate CLI;
- restart-safe local task state and append-only audit events;
- independent evidence-based CR narrative with before/after behavior, execution/data flow, design choices, risks, unverified behavior, review focus, questions, and oral brief;
- apply/discard with stale-HEAD and dirty-tree protection;
- adapter conformance, integration, and real OMP E2E tests.
- a repository-official governed-change Codex skill with deterministic contract validation.

Not included: a Codex or Claude Code adapter, full-process isolation for the in-process agent/model adapter, a remote multi-tenant policy service, or a mandatory UI. Docker isolation applies to verification commands only. Local durable persistence is included; multi-tenant remote storage remains a host integration concern.

## Development

```bash
bun install
bun run check
bun run e2e:omp
```

The real E2E test uses the models already authenticated in local OMP and writes its evidence under `artifacts/`.

## License

MIT
