import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChangeContract, IntentContract, PatchPilotEvent, PersistedTaskSummary, RunResult, VerificationEvidence } from "./types.js";
import type { RepositorySnapshot } from "./workspace.js";

export interface PersistedTaskState {
  schemaVersion: 1;
  id: string;
  requirement: string;
  repository: RepositorySnapshot;
  phase: string;
  createdAt: string;
  updatedAt: string;
  workspacePath?: string;
  intent?: IntentContract;
  contract?: ChangeContract;
  result?: RunResult;
  changes: Record<string, string>;
  verification: VerificationEvidence[];
}

export class TaskPersistence {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    mkdirSync(join(root, "tasks"), { recursive: true });
  }

  save(state: PersistedTaskState): void {
    const path = this.statePath(state.id);
    mkdirSync(dirname(path), { recursive: true });
    writeAtomic(path, safeJson(state, true));
  }

  load(taskId: string): PersistedTaskState {
    const path = this.statePath(taskId);
    if (!existsSync(path)) throw new Error(`Persisted PatchPilot task ${taskId} does not exist.`);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as PersistedTaskState;
    if (parsed.schemaVersion !== 1) throw new Error(`Unsupported PatchPilot task schema: ${String(parsed.schemaVersion)}`);
    return parsed;
  }

  appendEvent(taskId: string, event: PatchPilotEvent): void {
    const path = this.eventsPath(taskId);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${safeJson(event)}\n`, "utf8");
  }

  loadEvents(taskId: string): PatchPilotEvent[] {
    const path = this.eventsPath(taskId);
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line) as PatchPilotEvent]; } catch { return []; }
    });
  }

  list(): PersistedTaskSummary[] {
    const tasksRoot = join(this.root, "tasks");
    if (!existsSync(tasksRoot)) return [];
    return readdirSync(tasksRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
      try {
        const state = this.load(entry.name);
        return [{
          id: state.id,
          requirement: state.requirement,
          phase: state.phase,
          repositoryRoot: state.repository.root,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
        }];
      } catch { return []; }
    }).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  private statePath(taskId: string): string { return join(this.root, "tasks", taskId, "state.json"); }
  private eventsPath(taskId: string): string { return join(this.root, "tasks", taskId, "events.jsonl"); }
}

function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, content, "utf8");
  try {
    renameSync(temporary, path);
  } catch {
    writeFileSync(path, content, "utf8");
    rmSync(temporary, { force: true });
  }
}

function safeJson(value: unknown, pretty = false): string {
  const ancestors: object[] = [];
  return JSON.stringify(value, function (_key, item) {
    if (typeof item === "bigint") return item.toString();
    if (typeof item === "object" && item !== null) {
      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
      if (ancestors.includes(item)) return "[Circular]";
      ancestors.push(item);
    }
    return item;
  }, pretty ? 2 : undefined);
}
