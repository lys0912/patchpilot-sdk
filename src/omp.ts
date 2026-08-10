import {
  createAgentSession,
  discoverAuthStorage,
  ModelRegistry,
  SessionManager,
} from "@oh-my-pi/pi-coding-agent";
import type { AdapterEvent, AdapterSessionInput, AgentAdapter, AgentSession } from "./types.js";

export interface OmpAdapterOptions {
  /** Optional provider/model id, for example "deepseek/deepseek-v4-flash". */
  model?: string;
}

function normalizeEvent(event: any): AdapterEvent | undefined {
  if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
    return { type: "message.delta", data: { text: event.assistantMessageEvent.delta }, raw: sanitize(event) };
  }
  if (event.type === "tool_execution_start") return { type: "tool.started", data: { toolCallId: event.toolCallId, tool: event.toolName, args: event.args }, raw: sanitize(event) };
  if (event.type === "tool_execution_update") return { type: "tool.updated", data: { toolCallId: event.toolCallId, tool: event.toolName }, raw: sanitize(event) };
  if (event.type === "tool_execution_end") return { type: "tool.ended", data: { toolCallId: event.toolCallId, tool: event.toolName, isError: event.isError }, raw: sanitize(event) };
  const types: Record<string, AdapterEvent["type"]> = {
    agent_start: "session.started", agent_end: "session.ended", turn_start: "turn.started", turn_end: "turn.ended", notice: "notice",
  };
  const type = types[event.type];
  return type ? { type, data: event.type === "notice" ? { message: event.message } : {}, raw: sanitize(event) } : undefined;
}

function sanitize(event: any): unknown {
  const copy = { ...event };
  delete copy.messages;
  delete copy.message;
  delete copy.toolResults;
  return copy;
}

export function createOmpAdapter(options: OmpAdapterOptions = {}): AgentAdapter {
  return {
    manifest: {
      id: "omp", name: "Oh My Pi", version: "17.1.8", protocolVersion: "1", governanceLevel: "controlled-write",
      capabilities: { streaming: true, steering: true, customTools: true, controlledWrites: true, readOnlyAnalysis: true },
    },
    async detect() {
      try {
        const auth = await discoverAuthStorage();
        const registry = new ModelRegistry(auth);
        await registry.refresh();
        const models = registry.getAvailable();
        const selected = selectModel(models as any[], options.model);
        return {
          available: true,
          authenticated: models.length > 0,
          detail: models.length ? `${models.length} authenticated model(s) available.` : "OMP is installed but has no authenticated model.",
          ...(selected ? { model: `${selected.provider}/${selected.id}` } : {}),
        };
      } catch (error) {
        return { available: false, authenticated: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },
    async createSession(input: AdapterSessionInput): Promise<AgentSession> {
      const auth = await discoverAuthStorage();
      const registry = new ModelRegistry(auth);
      await registry.refresh();
      const selected = selectModel(registry.getAvailable() as any[], options.model);
      if (!selected) throw new Error(options.model ? `OMP model ${options.model} is not authenticated or available.` : "OMP has no authenticated model.");
      const created = await createAgentSession({
        cwd: input.cwd,
        sessionManager: SessionManager.inMemory(input.cwd),
        model: selected,
        disableExtensionDiscovery: true,
        enableMCP: false,
        enableIrc: false,
        enableLsp: true,
        skills: [],
        rules: [],
        contextFiles: [],
        promptTemplates: [],
        slashCommands: [],
        toolNames: input.readTools,
        // OMP 17.1.x can filter host tools when strict name restriction is enabled.
        // Built-ins remain constrained by toolNames; host-governed tools remain active.
        restrictToolNames: false,
        customTools: input.tools as any,
        hasUI: false,
        autoApprove: true,
        systemPrompt: input.systemPrompt,
      } as any);
      const session = created.session;
      const desiredTools = [...new Set([
        ...input.readTools.map((name) => name === "find" ? "glob" : name).filter((name) => name !== "ls"),
        ...input.tools.map((tool) => tool.name),
      ])];
      // Pin every host tool at the top level. OMP's ordinary selector may keep
      // built-in `write` as an xdev transport for deferred tools; an exact
      // presentation prevents that transport from becoming a filesystem bypass.
      await session.setActiveToolPresentation(desiredTools, []);
      const activeTools = session.getActiveToolNames();
      const unexpected = activeTools.filter((name: string) => !desiredTools.includes(name));
      if (unexpected.length) {
        await session.dispose();
        throw new Error(`OMP activated tools outside the PatchPilot allowlist: ${unexpected.join(", ")}`);
      }
      input.onEvent({ type: "notice", data: { activeTools, governance: input.mode } });
      let output = "";
      const unsubscribe = session.subscribe((event: any) => {
        const normalized = normalizeEvent(event);
        if (!normalized) return;
        if (normalized.type === "turn.started") output = "";
        if (normalized.type === "message.delta") output += String(normalized.data.text ?? "");
        input.onEvent(normalized);
      });
      return {
        id: session.sessionId ?? crypto.randomUUID(),
        async run(prompt: string) {
          output = "";
          await session.prompt(prompt);
          if (output.trim()) return output.trim();
          return (session.messages as any[])
            .filter((message) => message.role === "assistant" && Array.isArray(message.content))
            .flatMap((message) => message.content.filter((part: any) => part.type === "text").map((part: any) => part.text))
            .join("\n").trim();
        },
        async steer(message: string) { await session.steer(message); },
        async abort() { await session.abort(); },
        async dispose() { unsubscribe(); await session.dispose(); },
      };
    },
  };
}

function selectModel(models: any[], requested?: string): any | undefined {
  if (!requested) return models[0];
  return models.find((model) => `${model.provider}/${model.id}` === requested || model.id === requested);
}
