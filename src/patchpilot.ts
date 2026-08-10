import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { EventStream } from "./events.js";
import { understandRequirement } from "./intent.js";
import { createReview } from "./review.js";
import { createGovernedTools } from "./tools.js";
import { runVerification } from "./verification.js";
import { inspectRepository, IsolatedWorkspace, type RepositorySnapshot } from "./workspace.js";
import type {
  ApprovalDecision, ApprovalRequest, ChangeBudget, ChangeContract, ConfirmIntentOptions, CreateTaskInput,
  IntentContract, PatchPilotEvent, PatchPilotOptions, ReviewReport, RunOptions, RunResult,
} from "./types.js";

const DEFAULT_PROTECTED = [".env", ".env.*", "**/*.pem", "**/*.key", ".git/**", "**/secrets/**"];
const DEFAULT_BUDGET: ChangeBudget = { files: 8, additions: 300, deletions: 180 };

export class PatchPilot {
  readonly options: PatchPilotOptions;

  constructor(options: PatchPilotOptions) {
    this.options = options;
    if (options.adapter.manifest.governanceLevel !== "controlled-write" || !options.adapter.manifest.capabilities.controlledWrites) {
      throw new Error(`Adapter ${options.adapter.manifest.id} cannot enforce controlled writes. Use an observe-only inspection API instead of PatchPilot task execution.`);
    }
  }

  async createTask(input: CreateTaskInput): Promise<PatchPilotTask> {
    if (!input.requirement.trim()) throw new Error("A requirement is required.");
    const repository = await inspectRepository(input.cwd);
    const dataDirectory = this.options.dataDirectory ?? join(tmpdir(), "patchpilot", basename(repository.root));
    return new PatchPilotTask(this, repository, { ...input, cwd: repository.root }, resolve(dataDirectory));
  }
}

type ApprovalWaiter = { resolve(decision: ApprovalDecision): void; timer: ReturnType<typeof setTimeout> };

export class PatchPilotTask {
  readonly id = crypto.randomUUID();
  readonly events = new EventStream();
  readonly repository: RepositorySnapshot;
  readonly requirement: string;
  phase: "created" | "understanding" | "awaiting-confirmation" | "ready" | "running" | "reviewed" | "applied" | "discarded" | "failed" = "created";
  intent?: IntentContract;
  contract?: ChangeContract;
  result?: RunResult;
  #pilot: PatchPilot;
  #dataDirectory: string;
  #workspace?: IsolatedWorkspace;
  #approvalWaiters = new Map<string, ApprovalWaiter>();
  #changes = new Map<string, string>();
  #verification = [] as RunResult["verification"];

  constructor(pilot: PatchPilot, repository: RepositorySnapshot, input: CreateTaskInput, dataDirectory: string) {
    this.#pilot = pilot;
    this.repository = repository;
    this.requirement = input.requirement;
    this.#dataDirectory = dataDirectory;
  }

  #emit(type: PatchPilotEvent["type"] | string, data: Record<string, unknown> = {}, raw?: unknown): void {
    const event: PatchPilotEvent = {
      id: crypto.randomUUID(), taskId: this.id, type: type as PatchPilotEvent["type"],
      createdAt: new Date().toISOString(), data, ...(raw === undefined ? {} : { raw }),
    };
    this.events.publish(event);
    this.#pilot.options.onEvent?.(event);
  }

  async understand(): Promise<IntentContract> {
    if (this.phase !== "created" && this.phase !== "awaiting-confirmation") throw new Error(`Cannot understand intent in phase ${this.phase}.`);
    this.phase = "understanding";
    this.intent = await understandRequirement(this.#pilot.options.adapter, this.repository, this.requirement, (type, data, raw) => this.#emit(type, data, raw));
    this.phase = "awaiting-confirmation";
    this.#emit("intent.ready", { intent: this.intent });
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
    const allowedFiles = options.allowedFiles?.length ? options.allowedFiles : likely.length ? likely : ["src/**", "app/**", "lib/**", "test/**", "tests/**"];
    const detectedCommands = options.verificationCommands ?? await detectVerificationCommands(this.repository.root);
    this.contract = {
      requirement: this.requirement,
      allowedFiles,
      protectedFiles: options.protectedFiles ?? this.#pilot.options.defaultProtectedFiles ?? DEFAULT_PROTECTED,
      mustNotChange: options.mustNotChange ?? this.intent.invariants,
      budget: { ...DEFAULT_BUDGET, ...this.#pilot.options.defaultBudget, ...options.budget },
      verificationCommands: detectedCommands,
      approvedFiles: [],
    };
    this.intent.confirmedAt = new Date().toISOString();
    this.phase = "ready";
    this.#emit("intent.confirmed", { intent: this.intent, contract: this.contract });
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
    } finally {
      unsubscribe();
    }
  }

  async runToCompletion(options: RunOptions = {}): Promise<RunResult> {
    const iterator = this.run(options);
    while (true) {
      const next = await iterator.next();
      if (next.done) return next.value;
    }
  }

  async #execute(options: RunOptions): Promise<RunResult> {
    if (!this.contract || this.phase !== "ready") throw new Error("Confirm the intent before running the agent.");
    this.phase = "running";
    this.#emit("task.started", { contract: this.contract, adapter: this.#pilot.options.adapter.manifest });
    try {
      this.#workspace = await IsolatedWorkspace.create(this.repository, this.#dataDirectory, this.id);
      const runtime = {
        workspace: this.#workspace,
        contract: this.contract,
        changes: this.#changes,
        verification: this.#verification,
        writeGuards: this.#pilot.options.writeGuards ?? [],
        emit: (type: string, data: Record<string, unknown>) => this.#emit(type, data),
        requestApproval: (request: ApprovalRequest) => this.#requestApproval(request, options),
      };
      const session = await this.#pilot.options.adapter.createSession({
        cwd: this.#workspace.path,
        mode: "execute",
        tools: createGovernedTools(runtime),
        readTools: ["read", "grep", "glob", "find", "ls", "lsp"],
        systemPrompt: [
          "You are a coding agent operating inside PatchPilot governance.",
          "Implement only the confirmed requirement with the smallest maintainable patch.",
          "Use pp_edit_file, pp_write_file, and pp_delete_file for every mutation; no other write path exists.",
          "Do not rename or refactor unrelated code. Do not add fallback, retry, compatibility, abstraction, or validation logic unless the contract requires it.",
          "Use pp_run_verification only with an allowed command. Inspect pp_read_diff before finishing.",
        ].join("\n"),
        onEvent: (event) => this.#emit(event.type, event.data, event.raw),
      });
      try {
        await session.run([
          `Requirement: ${this.requirement}`,
          `Confirmed intent: ${JSON.stringify(this.intent)}`,
          `Change contract: ${JSON.stringify(this.contract)}`,
          "Implement the change, verify it, inspect the final diff, and briefly state what you changed.",
        ].join("\n\n"));
      } finally {
        await session.dispose();
      }
      if (options.autoVerify !== false) {
        for (const command of this.contract.verificationCommands) {
          if (this.#verification.some((item) => item.command === command)) continue;
          this.#emit("verification.started", { command, reason: "Automatic post-agent verification" });
          const evidence = await runVerification(this.#workspace.path, command, "Automatic post-agent verification");
          this.#verification.push(evidence);
          this.#emit("verification.completed", { evidence });
        }
      }
      const diff = await this.#workspace.snapshot();
      const review = await createReview({
        adapter: this.#pilot.options.adapter, cwd: this.#workspace.path, requirement: this.requirement,
        contract: this.contract, diff, changes: this.#changes, verification: this.#verification,
        inspectors: this.#pilot.options.inspectors ?? [],
        emit: (type, data, raw) => this.#emit(type, data, raw),
      });
      this.result = { taskId: this.id, diff, verification: [...this.#verification], review };
      this.phase = "reviewed";
      this.#emit("review.completed", { review });
      this.#emit("task.completed", { result: this.result });
      return this.result;
    } catch (error) {
      this.phase = "failed";
      this.#emit("task.failed", { error: String(error) });
      if (this.#workspace) {
        try {
          await this.#workspace.dispose();
        } catch (cleanupError) {
          this.#emit("notice", { message: `Failed to remove the isolated worktree after task failure: ${String(cleanupError)}` });
        }
      }
      throw error;
    }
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

  async apply(options: { allowBlocked?: boolean } = {}): Promise<void> {
    if (!this.#workspace || !this.result || this.phase !== "reviewed") throw new Error("A reviewed patch is required before apply().");
    if (this.result.review.readiness === "blocked" && !options.allowBlocked) throw new Error("The review is blocked. Resolve findings or explicitly pass allowBlocked: true.");
    await this.#workspace.apply();
    await this.#workspace.dispose();
    this.phase = "applied";
    this.#emit("patch.applied", { diff: this.result.diff });
  }

  async discard(): Promise<void> {
    if (this.#workspace) await this.#workspace.dispose();
    this.phase = "discarded";
    this.#emit("patch.discarded", {});
    this.events.close();
  }
}

async function detectVerificationCommands(root: string): Promise<string[]> {
  try {
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string>; packageManager?: string };
    const useBun = packageJson.packageManager?.startsWith("bun") || await exists(join(root, "bun.lock")) || await exists(join(root, "bun.lockb"));
    const runner = useBun ? "bun run" : "npm run";
    return ["test", "typecheck", "lint"].filter((name) => packageJson.scripts?.[name]).map((name) => `${runner} ${name}`);
  } catch { return []; }
}

async function exists(path: string): Promise<boolean> {
  try { await readFile(path); return true; } catch { return false; }
}
