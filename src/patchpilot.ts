import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventStream } from "./events.js";
import { inspectChanges } from "./inspect.js";
import { understandRequirement } from "./intent.js";
import { TaskPersistence, type PersistedTaskState } from "./persistence.js";
import { createReview, recalculateReview, renderReviewMarkdown } from "./review.js";
import { createGovernedTools } from "./tools.js";
import { runVerification } from "./verification.js";
import { inspectRepository, IsolatedWorkspace, type RepositorySnapshot } from "./workspace.js";
import type {
  AgentAdapter, AgentSession, ApprovalDecision, ApprovalRequest, ChangeBudget, ChangeContract, ConfirmIntentOptions,
  CreateTaskInput, CustomToolDefinition, Finding, InspectInput, InspectionResult, IntentContract, PatchInspector,
  PatchPilotEvent, PatchPilotOptions, PersistedTaskSummary, ReviewReport, RunOptions, RunResult, WriteGuard,
} from "./types.js";

const DEFAULT_PROTECTED = [".env", ".env.*", "**/*.pem", "**/*.key", ".git/**", "**/secrets/**"];
const DEFAULT_BUDGET: ChangeBudget = { files: 8, additions: 300, deletions: 180 };
type TaskPhase = "created" | "understanding" | "awaiting-confirmation" | "ready" | "running" | "reviewed" | "aborted" | "applied" | "discarded" | "failed";

export class PatchPilot {
  readonly options: PatchPilotOptions;
  readonly persistence: TaskPersistence;
  readonly #writeGuards: WriteGuard[];
  readonly #inspectors: PatchInspector[];
  readonly #tools: CustomToolDefinition[];

  constructor(options: PatchPilotOptions = {}) {
    this.options = options;
    this.persistence = new TaskPersistence(resolve(options.dataDirectory ?? join(tmpdir(), "patchpilot")));
    this.#writeGuards = [...(options.writeGuards ?? [])];
    this.#inspectors = [...(options.inspectors ?? [])];
    this.#tools = [...(options.tools ?? [])];
  }

  static async create(options: PatchPilotOptions = {}): Promise<PatchPilot> { return new PatchPilot(options); }

  registerWriteGuard(guard: WriteGuard): () => void { return register(this.#writeGuards, guard, "write guard"); }
  registerInspector(inspector: PatchInspector): () => void { return register(this.#inspectors, inspector, "inspector"); }
  registerTool(tool: CustomToolDefinition): () => void { return register(this.#tools, tool, "tool"); }

  async createTask(input: CreateTaskInput): Promise<PatchPilotTask> {
    if (!input.requirement.trim()) throw new Error("A requirement is required.");
    const adapter = this.executionAdapter();
    if (adapter.manifest.governanceLevel !== "controlled-write" || !adapter.manifest.capabilities.controlledWrites) {
      throw new Error(`Adapter ${adapter.manifest.id} cannot enforce controlled writes. Use inspect() for observe-only analysis.`);
    }
    const cwd = input.cwd ?? this.options.workspace;
    if (!cwd) throw new Error("A task workspace is required in createTask({ cwd }) or PatchPilot options.");
    const repository = await inspectRepository(cwd);
    const task = new PatchPilotTask(this, repository, input.requirement, this.persistence);
    task.persist();
    return task;
  }

  startTask(input: CreateTaskInput): Promise<PatchPilotTask> { return this.createTask(input); }

  inspect(input: InspectInput): Promise<InspectionResult> {
    return inspectChanges(input, {
      ...(this.options.adapter ? { adapter: this.options.adapter } : {}),
      inspectors: this.#inspectors,
      emit: (type, data, raw) => this.options.onEvent?.({
        id: crypto.randomUUID(), taskId: "inspection", type: type as PatchPilotEvent["type"], createdAt: new Date().toISOString(), data,
        ...(raw === undefined ? {} : { raw }),
      }),
    });
  }

  async loadTask(taskId: string): Promise<PatchPilotTask> {
    const state = this.persistence.load(taskId);
    let workspace: IsolatedWorkspace | undefined;
    if (state.workspacePath && !["applied", "discarded"].includes(state.phase)) {
      try { workspace = await IsolatedWorkspace.attach(state.repository.root, state.workspacePath, state.repository.head); }
      catch { workspace = undefined; }
    }
    const task = new PatchPilotTask(this, state.repository, state.requirement, this.persistence, state, workspace);
    if (state.phase === "running") {
      task.phase = "aborted";
      task.emit("task.aborted", { reason: "The host restarted. The worktree and audit log were recovered; a new controlled session can continue the task." });
    }
    return task;
  }

  listTasks(): PersistedTaskSummary[] { return this.persistence.list(); }
  getAuditLog(taskId: string): PatchPilotEvent[] { return this.persistence.loadEvents(taskId); }

  executionAdapter(): AgentAdapter {
    if (!this.options.adapter) throw new Error("An AgentAdapter is required for governed task execution.");
    return this.options.adapter;
  }
  writeGuards(): WriteGuard[] { return [...this.#writeGuards]; }
  inspectors(): PatchInspector[] { return [...this.#inspectors]; }
  tools(): CustomToolDefinition[] { return [...this.#tools]; }
}

type ApprovalWaiter = { resolve(decision: ApprovalDecision): void; timer: ReturnType<typeof setTimeout> };

export class PatchPilotTask {
  readonly id: string;
  readonly events: EventStream;
  readonly repository: RepositorySnapshot;
  readonly requirement: string;
  readonly createdAt: string;
  updatedAt: string;
  phase: TaskPhase = "created";
  intent: IntentContract | undefined;
  contract: ChangeContract | undefined;
  result: RunResult | undefined;
  #pilot: PatchPilot;
  #persistence: TaskPersistence;
  #workspace: IsolatedWorkspace | undefined;
  #session: AgentSession | undefined;
  #approvalWaiters = new Map<string, ApprovalWaiter>();
  #changes = new Map<string, string>();
  #verification: RunResult["verification"] = [];
  #abortRequested = false;

  constructor(
    pilot: PatchPilot,
    repository: RepositorySnapshot,
    requirement: string,
    persistence: TaskPersistence,
    restored?: PersistedTaskState,
    workspace?: IsolatedWorkspace,
  ) {
    this.#pilot = pilot;
    this.#persistence = persistence;
    this.repository = repository;
    this.requirement = requirement;
    this.id = restored?.id ?? crypto.randomUUID();
    this.createdAt = restored?.createdAt ?? new Date().toISOString();
    this.updatedAt = restored?.updatedAt ?? this.createdAt;
    this.events = new EventStream(restored ? persistence.loadEvents(restored.id) : []);
    if (restored) {
      this.phase = restored.phase as TaskPhase;
      this.intent = restored.intent;
      this.contract = restored.contract;
      this.result = restored.result;
      this.#changes = new Map(Object.entries(restored.changes));
      this.#verification = [...restored.verification];
    }
    this.#workspace = workspace;
  }

  subscribe(listener: (event: PatchPilotEvent) => void): () => void { return this.events.subscribe(listener); }

  emit(type: PatchPilotEvent["type"] | string, data: Record<string, unknown> = {}, raw?: unknown): void {
    this.updatedAt = new Date().toISOString();
    const event: PatchPilotEvent = {
      id: crypto.randomUUID(), taskId: this.id, type: type as PatchPilotEvent["type"], createdAt: this.updatedAt, data,
      ...(raw === undefined ? {} : { raw }),
    };
    this.events.publish(event);
    this.#persistence.appendEvent(this.id, event);
    this.persist();
    this.#pilot.options.onEvent?.(event);
  }

  persist(): void {
    this.#persistence.save({
      schemaVersion: 1,
      id: this.id,
      requirement: this.requirement,
      repository: this.repository,
      phase: this.phase,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      ...(this.#workspace ? { workspacePath: this.#workspace.path } : {}),
      ...(this.intent ? { intent: this.intent } : {}),
      ...(this.contract ? { contract: this.contract } : {}),
      ...(this.result ? { result: this.result } : {}),
      changes: Object.fromEntries(this.#changes),
      verification: [...this.#verification],
    });
  }

  async understand(): Promise<IntentContract> {
    if (this.phase !== "created" && this.phase !== "awaiting-confirmation") throw new Error(`Cannot understand intent in phase ${this.phase}.`);
    this.phase = "understanding";
    this.persist();
    this.intent = await understandRequirement(this.#pilot.executionAdapter(), this.repository, this.requirement, (type, data, raw) => this.emit(type, data, raw));
    this.phase = "awaiting-confirmation";
    this.emit("intent.ready", { intent: this.intent });
    return this.intent;
  }

  async confirmIntent(options: ConfirmIntentOptions = {}): Promise<ChangeContract> {
    if (!this.intent || this.phase !== "awaiting-confirmation") throw new Error("Call understand() before confirming intent.");
    for (const ambiguity of this.intent.ambiguities) {
      const answer = options.answers?.[ambiguity.id];
      if (answer) ambiguity.answer = answer;
      if (ambiguity.blocking && !ambiguity.answer) throw new Error(`Blocking ambiguity requires an answer: ${ambiguity.question}`);
    }
    const likely = this.intent.likelyFiles;
    this.contract = {
      requirement: this.requirement,
      allowedFiles: options.allowedFiles?.length ? options.allowedFiles : likely.length ? likely : ["src/**", "app/**", "lib/**", "test/**", "tests/**"],
      allowedSymbols: options.allowedSymbols ?? [],
      protectedFiles: options.protectedFiles ?? this.#pilot.options.defaultProtectedFiles ?? DEFAULT_PROTECTED,
      mustNotChange: options.mustNotChange ?? this.intent.invariants,
      budget: { ...DEFAULT_BUDGET, ...this.#pilot.options.defaultBudget, ...options.budget },
      verificationCommands: options.verificationCommands ?? await detectVerificationCommands(this.repository.root),
      approvedFiles: [],
      approvedSymbols: [],
    };
    this.intent.confirmedAt = new Date().toISOString();
    this.phase = "ready";
    this.emit("intent.confirmed", { intent: this.intent, contract: this.contract });
    return this.contract;
  }

  resolveApproval(requestId: string, decision: ApprovalDecision): void {
    const waiter = this.#approvalWaiters.get(requestId);
    if (!waiter) throw new Error(`Approval request ${requestId} is not pending.`);
    clearTimeout(waiter.timer);
    this.#approvalWaiters.delete(requestId);
    waiter.resolve(decision);
  }

  async *run(options: RunOptions = {}): AsyncGenerator<PatchPilotEvent, RunResult, void> {
    const live = new EventStream();
    const unsubscribe = this.events.subscribe((event) => live.publish(event));
    const execution = this.#execute(options).finally(() => live.close());
    try {
      for await (const event of live) yield event;
      return await execution;
    } finally { unsubscribe(); }
  }

  async runToCompletion(options: RunOptions = {}): Promise<RunResult> {
    const iterator = this.run(options);
    while (true) {
      const next = await iterator.next();
      if (next.done) return next.value;
    }
  }

  async followUp(message: string, options: RunOptions = {}): Promise<RunResult> {
    if (!message.trim()) throw new Error("A follow-up message is required.");
    if (!this.contract || !this.#workspace || !["reviewed", "aborted"].includes(this.phase)) throw new Error(`Cannot continue task in phase ${this.phase}.`);
    this.phase = "running";
    this.#abortRequested = false;
    this.emit("task.resumed", { message });
    try {
      const session = await this.#ensureSession(options);
      await session.run([
        message,
        `Current contract: ${JSON.stringify(this.contract)}`,
        `Current findings: ${JSON.stringify(this.result?.review.findings.filter((item) => (item.status ?? "open") === "open") ?? [])}`,
        "Keep the patch minimal, use only governed mutation tools, rerun relevant verification, and inspect the diff.",
      ].join("\n\n"));
      return await this.#finalize(options);
    } catch (error) {
      if (this.#abortRequested) {
        this.phase = "aborted";
        this.emit("task.aborted", { reason: "Task was aborted by the host." });
      } else {
        this.phase = "failed";
        this.emit("task.failed", { error: String(error) });
      }
      throw error;
    }
  }

  minimize(options: RunOptions = {}): Promise<RunResult> {
    const findings = this.result?.review.findings.filter((item) => (item.status ?? "open") === "open") ?? [];
    const instructions = findings.length
      ? findings.map((item) => `- ${item.ruleId}: ${item.title}. ${item.recommendation}`).join("\n")
      : "- Re-read the requirement and remove every change that is not necessary for it.";
    return this.followUp(`Produce a smaller patch. Address these review findings without expanding scope:\n${instructions}`, options);
  }

  async abort(reason = "Task aborted by host"): Promise<void> {
    if (!["running", "reviewed", "aborted"].includes(this.phase)) throw new Error(`Cannot abort task in phase ${this.phase}.`);
    this.#abortRequested = true;
    await this.#session?.abort();
    this.phase = "aborted";
    this.emit("task.aborted", { reason });
  }

  async revertFile(path: string): Promise<RunResult> {
    if (!this.#workspace || !this.contract || !this.result || !["reviewed", "aborted"].includes(this.phase)) throw new Error("A reviewed workspace is required before reverting a file.");
    const target = this.#workspace.resolveInside(path);
    const diff = await this.#workspace.restoreToBase(target.relative);
    this.#changes.delete(target.relative);
    this.emit("change.reverted", { path: target.relative, diff });
    return this.#reviewCurrent(diff);
  }

  dismissFinding(findingId: string, reason: string): ReviewReport { return this.#resolveFinding(findingId, "dismissed", reason); }
  markFindingFixed(findingId: string, reason = "Confirmed fixed in the current patch."): ReviewReport { return this.#resolveFinding(findingId, "fixed", reason); }

  async apply(options: { allowBlocked?: boolean } = {}): Promise<void> {
    if (!this.#workspace || !this.result || this.phase !== "reviewed") throw new Error("A reviewed patch is required before apply().");
    if (this.result.review.readiness !== "ready" && !options.allowBlocked) throw new Error(`The review is ${this.result.review.readiness}. Resolve findings or explicitly pass allowBlocked: true.`);
    await this.#workspace.apply();
    await this.#disposeSession();
    await this.#workspace.dispose();
    this.#workspace = undefined;
    this.phase = "applied";
    this.emit("patch.applied", { diff: this.result.diff });
    this.events.close();
  }

  async discard(): Promise<void> {
    await this.#disposeSession();
    if (this.#workspace) await this.#workspace.dispose();
    this.#workspace = undefined;
    this.phase = "discarded";
    this.emit("patch.discarded", {});
    this.events.close();
  }

  async #execute(options: RunOptions): Promise<RunResult> {
    if (!this.contract || this.phase !== "ready") throw new Error("Confirm the intent before running the agent.");
    this.phase = "running";
    this.#abortRequested = false;
    this.emit("task.started", { contract: this.contract, adapter: this.#pilot.executionAdapter().manifest });
    try {
      this.#workspace = await IsolatedWorkspace.create(this.repository, this.#persistence.root, this.id);
      this.persist();
      const session = await this.#ensureSession(options);
      await session.run([
        `Requirement: ${this.requirement}`,
        `Confirmed intent: ${JSON.stringify(this.intent)}`,
        `Change contract: ${JSON.stringify(this.contract)}`,
        "Implement the change, verify it, inspect the final diff, and briefly state what you changed.",
      ].join("\n\n"));
      return await this.#finalize(options);
    } catch (error) {
      if (this.#abortRequested) {
        this.phase = "aborted";
        this.emit("task.aborted", { reason: "Task was aborted by the host." });
      } else {
        this.phase = "failed";
        this.emit("task.failed", { error: String(error) });
        await this.#disposeSession();
        if (this.#workspace) {
          try { await this.#workspace.dispose(); this.#workspace = undefined; }
          catch (cleanupError) { this.emit("notice", { message: `Failed to remove the isolated worktree after task failure: ${String(cleanupError)}` }); }
        }
      }
      this.persist();
      throw error;
    }
  }

  async #ensureSession(options: RunOptions): Promise<AgentSession> {
    if (this.#session) return this.#session;
    if (!this.#workspace || !this.contract) throw new Error("A governed workspace and contract are required.");
    const runtime = {
      workspace: this.#workspace,
      contract: this.contract,
      changes: this.#changes,
      verification: this.#verification,
      writeGuards: this.#pilot.writeGuards(),
      ...(this.#pilot.options.verificationSandbox ? { verificationSandbox: this.#pilot.options.verificationSandbox } : {}),
      requireVerificationSandbox: this.#pilot.options.requireVerificationSandbox === true,
      emit: (type: string, data: Record<string, unknown>) => this.emit(type, data),
      requestApproval: (request: ApprovalRequest) => this.#requestApproval(request, options),
    };
    this.#session = await this.#pilot.executionAdapter().createSession({
      cwd: this.#workspace.path,
      mode: "execute",
      tools: createGovernedTools(runtime, this.#pilot.tools()),
      readTools: ["read", "grep", "glob", "find", "ls", "lsp"],
      systemPrompt: [
        "You are a coding agent operating inside PatchPilot governance.",
        "Implement only the confirmed requirement with the smallest maintainable patch.",
        "Use PatchPilot governed mutation tools for every write; no other write path is permitted.",
        "Do not rename or refactor unrelated code. Do not add fallback, retry, compatibility, abstraction, or validation logic unless the contract requires it.",
        "Run only approved verification commands and inspect the governed diff before finishing.",
      ].join("\n"),
      onEvent: (event) => this.emit(event.type, event.data, event.raw),
    });
    return this.#session;
  }

  async #finalize(options: RunOptions): Promise<RunResult> {
    if (!this.#workspace || !this.contract) throw new Error("No governed workspace exists.");
    if (options.autoVerify !== false) {
      for (const command of this.contract.verificationCommands) {
        if (this.#verification.some((item) => item.command === command)) continue;
        this.emit("verification.started", { command, reason: "Automatic post-agent verification" });
        const evidence = await runVerification(this.#workspace.path, command, "Automatic post-agent verification", {
          ...(this.#pilot.options.verificationSandbox ? { sandbox: this.#pilot.options.verificationSandbox } : {}),
          requireSandbox: this.#pilot.options.requireVerificationSandbox === true,
        });
        this.#verification.push(evidence);
        this.emit("verification.completed", { evidence });
      }
    }
    return this.#reviewCurrent(await this.#workspace.snapshot());
  }

  async #reviewCurrent(diff: Awaited<ReturnType<IsolatedWorkspace["snapshot"]>>): Promise<RunResult> {
    if (!this.#workspace || !this.contract) throw new Error("No governed workspace exists.");
    const review = await createReview({
      adapter: this.#pilot.executionAdapter(),
      cwd: this.#workspace.path,
      requirement: this.requirement,
      contract: this.contract,
      diff,
      changes: this.#changes,
      verification: this.#verification,
      inspectors: this.#pilot.inspectors(),
      readBefore: (path) => this.#workspace!.readBaseText(path),
      readAfter: (path) => this.#workspace!.readText(path),
      requireGovernedEvidence: true,
      emit: (type, data, raw) => this.emit(type, data, raw),
    });
    this.result = { taskId: this.id, diff, verification: [...this.#verification], review };
    this.phase = "reviewed";
    this.emit("review.completed", { review });
    this.emit("task.completed", { result: this.result });
    return this.result;
  }

  #resolveFinding(findingId: string, status: "dismissed" | "fixed", reason: string): ReviewReport {
    if (!this.result) throw new Error("A review is required before resolving findings.");
    const finding = this.result.review.findings.find((item) => item.id === findingId);
    if (!finding) throw new Error(`Finding ${findingId} does not exist.`);
    finding.status = status;
    finding.resolution = { reason, resolvedAt: new Date().toISOString() };
    recalculateReview(this.result.review);
    this.result.review.markdown = renderReviewMarkdown(this.result.review, this.requirement, this.result.diff);
    this.emit(status === "fixed" ? "finding.fixed" : "finding.dismissed", { findingId, reason });
    return this.result.review;
  }

  async #requestApproval(request: ApprovalRequest, options: RunOptions): Promise<ApprovalDecision> {
    if (options.approvalHandler) return options.approvalHandler(request);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#approvalWaiters.delete(request.id);
        resolve({ approved: false, reason: "Approval timed out." });
      }, options.approvalTimeoutMs ?? 300_000);
      this.#approvalWaiters.set(request.id, { resolve, timer });
    });
  }

  async #disposeSession(): Promise<void> {
    const session = this.#session;
    this.#session = undefined;
    await session?.dispose();
  }
}

async function detectVerificationCommands(root: string): Promise<string[]> {
  try {
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string>; packageManager?: string };
    const useBun = packageJson.packageManager?.startsWith("bun") || await exists(join(root, "bun.lock")) || await exists(join(root, "bun.lockb"));
    const runner = useBun ? "bun run" : "npm run";
    return ["test", "typecheck", "lint", "build"].filter((name) => packageJson.scripts?.[name]).map((name) => `${runner} ${name}`);
  } catch { return []; }
}

async function exists(path: string): Promise<boolean> { try { await readFile(path); return true; } catch { return false; } }

function register<T extends { id?: string; name?: string }>(items: T[], item: T, label: string): () => void {
  const key = item.id ?? item.name;
  if (!key) throw new Error(`PatchPilot ${label} must have an id or name.`);
  if (items.some((candidate) => (candidate.id ?? candidate.name) === key)) throw new Error(`Duplicate PatchPilot ${label}: ${key}`);
  items.push(item);
  return () => { const index = items.indexOf(item); if (index >= 0) items.splice(index, 1); };
}
