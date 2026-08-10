import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { normalizePath } from "./glob.js";
import { runCommand } from "./process.js";
import { createReview } from "./review.js";
import type { AgentAdapter, ChangeContract, DiffFile, DiffSnapshot, InspectInput, InspectionResult, PatchInspector } from "./types.js";

export async function inspectChanges(input: InspectInput, options: {
  adapter?: AgentAdapter;
  inspectors?: PatchInspector[];
  emit?: (type: string, data: Record<string, unknown>, raw?: unknown) => void;
} = {}): Promise<InspectionResult> {
  const rootResult = await runCommand("git", ["rev-parse", "--show-toplevel"], input.cwd);
  if (rootResult.exitCode !== 0) throw new Error(`Not a Git repository: ${input.cwd}`);
  const root = resolve(rootResult.stdout.trim());
  const mode = diffMode(input);
  const diff = await readDiff(root, mode, input.staged !== true && !input.base && !input.head);
  const requirement = input.requirement?.trim() || "Inspect the current code changes for scope, over-design, and review risk.";
  const contract: ChangeContract = {
    requirement,
    allowedFiles: input.contract?.allowedFiles ?? ["**"],
    allowedSymbols: input.contract?.allowedSymbols ?? [],
    protectedFiles: input.contract?.protectedFiles ?? [],
    mustNotChange: input.contract?.mustNotChange ?? [],
    budget: { files: 50, additions: 5_000, deletions: 5_000, ...input.contract?.budget },
    verificationCommands: input.contract?.verificationCommands ?? [],
    approvedFiles: input.contract?.approvedFiles ?? [],
    approvedSymbols: input.contract?.approvedSymbols ?? [],
  };
  const changes = new Map(Object.entries(input.changeReasons ?? {}));
  const readBefore = (path: string) => readRevision(root, mode.before, path);
  const readAfter = (path: string) => mode.working ? readFile(join(root, path), "utf8").catch(() => "") : readRevision(root, mode.after, path);
  const review = await createReview({
    ...(options.adapter ? { adapter: options.adapter } : {}),
    cwd: root,
    requirement,
    contract,
    diff,
    changes,
    verification: [...(input.verification ?? [])],
    inspectors: options.inspectors ?? [],
    readBefore,
    readAfter,
    requireGovernedEvidence: false,
    emit: options.emit ?? (() => {}),
  });
  options.emit?.("inspection.completed", { diff, review });
  return { diff, review };
}

function diffMode(input: InspectInput): { args: string[]; before: string; after: string; working: boolean } {
  if (input.staged) return { args: ["--cached", "HEAD"], before: "HEAD", after: ":", working: false };
  if (input.base || input.head) {
    const before = input.base ?? "HEAD";
    const after = input.head ?? "HEAD";
    return { args: [before, after], before, after, working: false };
  }
  return { args: ["HEAD"], before: "HEAD", after: "", working: true };
}

async function readDiff(root: string, mode: ReturnType<typeof diffMode>, includeUntracked: boolean): Promise<DiffSnapshot> {
  const patchResult = await runCommand("git", ["diff", "--binary", "--no-ext-diff", "--no-renames", ...mode.args], root);
  if (patchResult.exitCode !== 0) throw new Error(`git diff failed: ${patchResult.stderr}`);
  const numstat = await runCommand("git", ["diff", "--numstat", "--no-renames", ...mode.args], root);
  const status = await runCommand("git", ["diff", "--name-status", "--no-renames", ...mode.args], root);
  const statusByPath = new Map(status.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
    const [code = "M", ...parts] = line.split("\t");
    return [normalizePath(parts.at(-1) ?? ""), code[0] ?? "M"];
  }));
  const files = parseNumstat(numstat.stdout, statusByPath);
  let patch = patchResult.stdout;
  if (includeUntracked) {
    const untracked = await runCommand("git", ["ls-files", "--others", "--exclude-standard"], root);
    for (const rawPath of untracked.stdout.split(/\r?\n/).filter(Boolean)) {
      const path = normalizePath(rawPath);
      const buffer = await readFile(join(root, path));
      const additions = buffer.includes(0) ? 0 : buffer.toString("utf8").split(/\r?\n/).length - (buffer.at(-1) === 10 ? 1 : 0);
      files.push({ path, additions, deletions: 0, status: "added" });
      patch += renderAddedFile(path, buffer);
    }
  }
  return {
    patch,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

function parseNumstat(value: string, statusByPath: Map<string, string>): DiffFile[] {
  return value.split(/\r?\n/).filter(Boolean).map((line) => {
    const [added = "0", deleted = "0", rawPath = ""] = line.split("\t");
    const path = normalizePath(rawPath);
    const status = statusByPath.get(path);
    return {
      path,
      additions: added === "-" ? 0 : Number(added),
      deletions: deleted === "-" ? 0 : Number(deleted),
      status: status === "A" ? "added" : status === "D" ? "deleted" : "modified",
    };
  });
}

async function readRevision(root: string, revision: string, path: string): Promise<string> {
  const spec = revision === ":" ? `:${path}` : `${revision}:${path}`;
  const result = await runCommand("git", ["show", spec], root);
  return result.exitCode === 0 ? result.stdout : "";
}

function renderAddedFile(path: string, buffer: Buffer): string {
  if (buffer.includes(0)) return `\ndiff --git a/${path} b/${path}\nnew file mode 100644\nBinary files /dev/null and b/${path} differ\n`;
  const content = buffer.toString("utf8").replaceAll("\r\n", "\n");
  const lines = content.endsWith("\n") ? content.slice(0, -1).split("\n") : content.split("\n");
  return ["", `diff --git a/${path} b/${path}`, "new file mode 100644", "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`), ""].join("\n");
}
