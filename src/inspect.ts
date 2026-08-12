import { lstat, readFile, readlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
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
  const readAfter = (path: string) => mode.working ? readWorkingFile(root, path) : readRevision(root, mode.after, path);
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
      const absolute = safeRepositoryPath(root, path);
      const metadata = await lstat(absolute);
      if (metadata.isSymbolicLink()) {
        const target = await readlink(absolute);
        files.push({ path, additions: 1, deletions: 0, status: "added" });
        patch += renderAddedSymlink(path, target);
        continue;
      }
      if (!metadata.isFile()) continue;
      const buffer = await readFile(absolute);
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

export function snapshotWorkingDiff(root: string, head = "HEAD"): Promise<DiffSnapshot> {
  return readDiff(resolve(root), { args: [head], before: head, after: "", working: true }, true);
}

async function readWorkingFile(root: string, path: string): Promise<string> {
  try {
    const absolute = safeRepositoryPath(root, path);
    const metadata = await lstat(absolute);
    return metadata.isSymbolicLink() ? await readlink(absolute) : await readFile(absolute, "utf8");
  } catch { return ""; }
}

function safeRepositoryPath(root: string, path: string): string {
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\")) throw new Error(`Path escapes the repository: ${path}`);
  return absolute;
}

function renderAddedSymlink(path: string, target: string): string {
  return ["", `diff --git a/${path} b/${path}`, "new file mode 120000", "--- /dev/null", `+++ b/${path}`, "@@ -0,0 +1 @@", `+${target}`, "\\ No newline at end of file", ""].join("\n");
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
