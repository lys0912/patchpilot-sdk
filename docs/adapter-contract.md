# Adapter contract

An adapter translates one coding-agent product into PatchPilot's lifecycle, tool, and event protocol. The interface is deliberately small so an adapter can live in this repository, a vendor package, or a team's private integration.

## Required surface

```ts
interface AgentAdapter {
  manifest: AdapterManifest;
  detect(): Promise<AdapterStatus>;
  createSession(input: AdapterSessionInput): Promise<AgentSession>;
}

interface AgentSession {
  id: string;
  run(prompt: string): Promise<string>;
  steer(message: string): Promise<void>;
  abort(): Promise<void>;
  dispose(): Promise<void>;
}
```

The adapter receives the working directory, lifecycle mode, system prompt, host tools, read-tool allowlist, and an event sink. It must normalize model, message, turn, and tool events without putting secrets or the complete conversation into `raw` events.

## Governance levels

`controlled-write` means the agent cannot mutate the workspace except through tools supplied by PatchPilot. This is the only level accepted by `PatchPilot.createTask()` execution today.

`approval-mediated` means an external product owns mutation tools but offers a reliable pre-action approval hook. A future executor may support this with different guarantees.

`observe-only` means the adapter can collect events or final diffs but cannot prevent mutations. It is useful for inspection, never for claims of pre-write enforcement.

## Controlled-write conformance

A controlled adapter must:

1. disable every built-in filesystem mutation, shell, eval, delegation, and subagent path;
2. expose PatchPilot host tools to the model;
3. report the actual active tool set after session creation;
4. preserve tool-call arguments and completion state in normalized events;
5. support abort and cleanup;
6. never claim a stronger level than the product API can enforce.

PatchPilot also reconciles the final diff with governed-write evidence. An unattributed file is a blocker even if the implementation and tests are correct.

## OMP implementation detail

OMP 17.1.8 can retain built-in `write` as a transport for deferred tools when using the ordinary active-tool selector. The included adapter pins host tools at the top level with an exact presentation and rejects any unexpected active tool before the first prompt. This behavior is covered by the real E2E audit.
