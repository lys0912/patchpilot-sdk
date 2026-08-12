import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ChangeContract, InspectionResult, VerificationEvidence } from "./types.js";
import type { RepositorySnapshot } from "./workspace.js";

export interface PatchPilotCliConfig {
  schemaVersion: 1;
  protectedFiles: string[];
  budget: { files: number; additions: number; deletions: number };
  verificationCommands: string[];
  gate: { failOn: "blocker" | "high" | "medium" | "low" | "info"; requireVerification: boolean };
  sandbox: {
    image?: string;
    required: boolean;
    requireImageDigest: boolean;
    allowImagePull: boolean;
    network: string;
  };
}

export interface CliGateRecord {
  passed: boolean;
  threshold: PatchPilotCliConfig["gate"]["failOn"];
  patchHash: string;
  reviewedAt: string;
  result: InspectionResult;
  reasons: string[];
}

export interface CliAuditEvent {
  schemaVersion: 1;
  id: string;
  sessionId: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface CliSessionState {
  schemaVersion: 1;
  id: string;
  requirement: string;
  repository: RepositorySnapshot;
  workspacePath: string;
  contractPath: string;
  contract: ChangeContract;
  phase: "active" | "agent-failed" | "gated" | "applied" | "discarded";
  createdAt: string;
  updatedAt: string;
  agent?: { command: string[]; exitCode: number; startedAt: string; completedAt: string; isolation: "git-worktree-host-process" };
  guard?: {
    status: "clean" | "tripped";
    checkedAt: string;
    paths?: string[];
  };
  briefingPath?: string;
  adoption?: {
    stashOid: string;
    stashMessage: string;
    paths: string[];
    createdAt: string;
  };
  verification: VerificationEvidence[];
  verificationPatchHash?: string;
  approvedRules: Record<string, { reason: string; approvedAt: string }>;
  gate?: CliGateRecord;
}

export const DEFAULT_CLI_CONFIG: PatchPilotCliConfig = {
  schemaVersion: 1,
  protectedFiles: [".env", ".env.*", ".git/**", "**/*.pem", "**/*.key", "**/secrets/**", "**/*lock*"],
  budget: { files: 8, additions: 300, deletions: 180 },
  verificationCommands: [],
  gate: { failOn: "high", requireVerification: true },
  sandbox: { required: false, requireImageDigest: true, allowImagePull: false, network: "none" },
};

export class CliSessionStore {
  readonly repositoryRoot: string;
  readonly runtimeRoot: string;

  constructor(repositoryRoot: string) {
    this.repositoryRoot = resolve(repositoryRoot);
    this.runtimeRoot = join(this.repositoryRoot, ".patchpilot");
  }

  ensure(): void { mkdirSync(join(this.runtimeRoot, "sessions"), { recursive: true }); }

  save(state: CliSessionState): void {
    this.ensure();
    state.updatedAt = new Date().toISOString();
    writeAtomic(this.statePath(state.id), JSON.stringify(state, null, 2));
  }

  appendEvent(sessionId: string, type: string, data: Record<string, unknown> = {}): void {
    const path = join(this.runtimeRoot, "sessions", sessionId, "events.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify({ schemaVersion: 1, id: crypto.randomUUID(), sessionId, type, createdAt: new Date().toISOString(), data })}\n`, "utf8");
  }

  load(id: string): CliSessionState {
    assertSessionId(id);
    const path = this.statePath(id);
    if (!existsSync(path)) throw new Error(`PatchPilot CLI session ${id} does not exist.`);
    const state = JSON.parse(readFileSync(path, "utf8")) as CliSessionState;
    if (state.schemaVersion !== 1) throw new Error(`Unsupported CLI session schema: ${String(state.schemaVersion)}`);
    return state;
  }

  list(): CliSessionState[] {
    const root = join(this.runtimeRoot, "sessions");
    if (!existsSync(root)) return [];
    return readdirSync(root, { withFileTypes: true }).filter((item) => item.isDirectory()).flatMap((item) => {
      try { return [this.load(item.name)]; } catch { return []; }
    }).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  events(id: string): CliAuditEvent[] {
    assertSessionId(id);
    const path = join(this.runtimeRoot, "sessions", id, "events.jsonl");
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).flatMap((line) => {
      try {
        const event = JSON.parse(line) as CliAuditEvent;
        return event.schemaVersion === 1 && event.sessionId === id ? [event] : [];
      } catch { return []; }
    });
  }

  setActive(id: string): void {
    assertSessionId(id);
    this.ensure();
    writeAtomic(join(this.runtimeRoot, "active.json"), JSON.stringify({ schemaVersion: 1, id }, null, 2));
  }

  activeId(): string | undefined {
    const path = join(this.runtimeRoot, "active.json");
    if (!existsSync(path)) return undefined;
    try { return (JSON.parse(readFileSync(path, "utf8")) as { id?: string }).id; } catch { return undefined; }
  }

  loadActive(): CliSessionState {
    const id = this.activeId();
    if (!id) throw new Error("No active PatchPilot CLI session. Run `patchpilot begin` first or pass --session.");
    return this.load(id);
  }

  clearActive(id: string): void {
    if (this.activeId() === id) rmSync(join(this.runtimeRoot, "active.json"), { force: true });
  }

  private statePath(id: string): string {
    assertSessionId(id);
    return join(this.runtimeRoot, "sessions", id, "state.json");
  }
}

export function loadCliConfig(repositoryRoot: string, explicitPath?: string): PatchPilotCliConfig {
  const path = explicitPath ? resolve(repositoryRoot, explicitPath) : join(repositoryRoot, ".patchpilot.json");
  if (!existsSync(path)) return structuredClone(DEFAULT_CLI_CONFIG);
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<PatchPilotCliConfig>;
  if (value.schemaVersion !== 1) throw new Error(`Unsupported PatchPilot CLI config schema: ${String(value.schemaVersion)}`);
  const config: PatchPilotCliConfig = {
    ...structuredClone(DEFAULT_CLI_CONFIG),
    ...value,
    budget: { ...DEFAULT_CLI_CONFIG.budget, ...value.budget },
    gate: { ...DEFAULT_CLI_CONFIG.gate, ...value.gate },
    sandbox: { ...DEFAULT_CLI_CONFIG.sandbox, ...value.sandbox },
    protectedFiles: value.protectedFiles ?? [...DEFAULT_CLI_CONFIG.protectedFiles],
    verificationCommands: value.verificationCommands ?? [],
  };
  assertCliConfig(config);
  return config;
}

function assertCliConfig(config: PatchPilotCliConfig): void {
  if (!Array.isArray(config.protectedFiles) || config.protectedFiles.some((item) => typeof item !== "string")) throw new Error("PatchPilot config protectedFiles must be an array of strings.");
  if (!Array.isArray(config.verificationCommands) || config.verificationCommands.some((item) => typeof item !== "string")) throw new Error("PatchPilot config verificationCommands must be an array of strings.");
  for (const command of config.verificationCommands) if (/[;&|><`$\r\n]/.test(command)) throw new Error(`PatchPilot config verification command contains a shell operator: ${command}`);
  for (const [field, value, allowZero] of [["files", config.budget.files, false], ["additions", config.budget.additions, false], ["deletions", config.budget.deletions, true]] as const) {
    if (!Number.isInteger(value) || value < (allowZero ? 0 : 1)) throw new Error(`PatchPilot config budget.${field} is invalid.`);
  }
  if (!["blocker", "high", "medium", "low", "info"].includes(config.gate.failOn)) throw new Error(`PatchPilot config gate.failOn is invalid: ${config.gate.failOn}`);
  if (typeof config.gate.requireVerification !== "boolean" || typeof config.sandbox.required !== "boolean" || typeof config.sandbox.requireImageDigest !== "boolean" || typeof config.sandbox.allowImagePull !== "boolean") throw new Error("PatchPilot config boolean policy values are invalid.");
  if (typeof config.sandbox.network !== "string" || !config.sandbox.network.trim()) throw new Error("PatchPilot config sandbox.network must be a non-empty string.");
}

function writeAtomic(path: string, value: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, value, "utf8");
  try { renameSync(temporary, path); }
  catch { writeFileSync(path, value, "utf8"); rmSync(temporary, { force: true }); }
}

function assertSessionId(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error(`Invalid PatchPilot CLI session ID: ${id}`);
}
