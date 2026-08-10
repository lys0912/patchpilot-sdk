# PatchPilot SDK

PatchPilot is a headless TypeScript SDK that puts a policy and evidence boundary around coding agents. It is not an editor and it does not require a desktop or web UI.

Your application owns the experience. PatchPilot owns the governed task lifecycle:

```text
short requirement
  -> read-only repository understanding
  -> human-confirmed intent and change contract
  -> isolated agent execution through controlled write tools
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

Use this for AppSec, privacy, dependency, infrastructure, architecture, or business-specific gates.

## Adapter truthfulness

Adapters declare one governance level:

| Level | Meaning |
| --- | --- |
| `controlled-write` | PatchPilot owns every mutation tool and can enforce before writes. |
| `approval-mediated` | The external agent owns writes but exposes a reliable approval hook. |
| `observe-only` | PatchPilot can inspect events and diffs but cannot prevent a write. |

Task execution currently requires `controlled-write`. The included OMP adapter is the first production adapter. Codex, Claude Code, and other products should be added as separate adapters only when their real control surface can honestly support one of these levels.

See [Adapter contract](docs/adapter-contract.md), [security model](docs/security-model.md), and [validation](docs/validation.md).

## Current scope

Included in `0.1.0`:

- public SDK lifecycle and async event protocol;
- OMP/Pi in-process adapter with an exact tool allowlist;
- read-only intent analysis with deterministic fallback;
- isolated Git worktrees and clean-repository safety checks;
- file scope, protected path, change budget, and approval handling;
- governed edit/write/delete/diff/verification tools;
- custom team write guards and post-diff inspectors;
- deterministic over-change signals;
- independent evidence-based CR narrative;
- apply/discard with stale-HEAD and dirty-tree protection;
- adapter conformance, integration, and real OMP E2E tests.

Not included yet: a Codex or Claude Code adapter, an OS sandbox, remote task persistence, or a mandatory UI.

## Development

```bash
bun install
bun run check
bun run e2e:omp
```

The real E2E test uses the models already authenticated in local OMP and writes its evidence under `artifacts/`.

## License

MIT
