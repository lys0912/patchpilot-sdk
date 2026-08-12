import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { git, runCommand, runCommandWithInput } from "./process.js";
import { normalizePath } from "./glob.js";
import type { DiffFile, DiffSnapshot } from "./types.js";

export interface RepositorySnapshot {
  root: string;
  branch: string;
  head: string;
  files: string[];
}

export async function inspectRepository(cwd: string): Promise<RepositorySnapshot> {
  const root = resolve(await git(cwd, "rev-parse", "--show-toplevel"));
  const dirty = await git(root, "status", "--porcelain");
  if (dirty) throw new Error("PatchPilot requires a clean Git working tree before starting a governed task.");
  const branch = await git(root, "branch", "--show-current");
  const head = await git(root, "rev-parse", "HEAD");
  const files = (await git(root, "ls-files")).split(/\r?\n/).filter(Boolean).map(normalizePath);
  return { root, branch, head, files };
}

export class IsolatedWorkspace {
  readonly originalRoot: string;
  readonly path: string;
  readonly head: string;
  #disposed = false;

  private constructor(originalRoot: string, path: string, head: string) {
    this.originalRoot = originalRoot;
    this.path = path;
    this.head = head;
  }

  static async create(repository: RepositorySnapshot, dataDirectory: string, taskId: string): Promise<IsolatedWorkspace> {
    const path = resolve(dataDirectory, "worktrees", taskId);
    await mkdir(dirname(path), { recursive: true });
    const worktree = await runCommand("git", ["worktree", "add", "--detach", path, repository.head], repository.root);
    if (worktree.exitCode !== 0) {
      await rm(path, { recursive: true, force: true });
      const clone = await runCommand("git", ["clone", "--quiet", "--no-hardlinks", "--no-checkout", repository.root, path], repository.root);
      if (clone.exitCode !== 0) throw new Error(`Could not create an isolated Git workspace. Worktree failed: ${worktree.stderr.trim()} Clone fallback failed: ${clone.stderr.trim()}`);
      const checkout = await runCommand("git", ["checkout", "--detach", repository.head], path);
      if (checkout.exitCode !== 0) {
        await rm(path, { recursive: true, force: true });
        throw new Error(`Could not check out the isolated clone fallback: ${checkout.stderr.trim()}`);
      }
    }
    return new IsolatedWorkspace(repository.root, path, repository.head);
  }

  static async attach(originalRoot: string, path: string, head: string): Promise<IsolatedWorkspace> {
    const [rootStat, worktreeStat] = await Promise.all([stat(originalRoot), stat(path)]);
    if (!rootStat.isDirectory() || !worktreeStat.isDirectory()) throw new Error("Persisted PatchPilot workspace is unavailable.");
    return new IsolatedWorkspace(resolve(originalRoot), resolve(path), head);
  }

  resolveInside(input: string): { absolute: string; relative: string } {
    const withoutAt = input.startsWith("@") ? input.slice(1) : input;
    const absolute = resolve(this.path, withoutAt);
    const rel = normalizePath(relative(this.path, absolute));
    if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) throw new Error(`Path escapes the governed workspace: ${input}`);
    return { absolute, relative: rel };
  }

  async assertNoSymlinkEscape(absoluteTarget: string): Promise<void> {
    const root = await realpath(this.path);
    let probe = absoluteTarget;
    while (!(await this.exists(probe))) {
      const parent = dirname(probe);
      if (parent === probe) throw new Error(`Cannot resolve a safe parent for ${absoluteTarget}.`);
      probe = parent;
    }
    const resolvedProbe = await realpath(probe);
    const rel = relative(root, resolvedProbe);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
      throw new Error(`Symlink target escapes the governed workspace: ${absoluteTarget}`);
    }
  }

  async exists(path: string): Promise<boolean> {
    try { await stat(path); return true; } catch { return false; }
  }

  async snapshot(): Promise<DiffSnapshot> {
    await git(this.path, "add", "-N", "--all");
    const patchResult = await runCommand("git", ["diff", "--binary", "--no-ext-diff", this.head], this.path);
    if (patchResult.exitCode !== 0) throw new Error(`git diff failed: ${patchResult.stderr}`);
    const patch = patchResult.stdout;
    const numstat = await git(this.path, "diff", "--numstat", "--no-renames", this.head);
    const statusLines = (await git(this.path, "diff", "--name-status", "--no-renames", this.head)).split(/\r?\n/).filter(Boolean);
    const statusByPath = new Map(statusLines.map((line) => {
      const [status = "M", ...parts] = line.split("\t");
      return [normalizePath(parts.at(-1) ?? ""), status[0]];
    }));
    const files: DiffFile[] = numstat.split(/\r?\n/).filter(Boolean).map((line) => {
      const [added = "0", deleted = "0", path = ""] = line.split("\t");
      const normalized = normalizePath(path);
      const code = statusByPath.get(normalized);
      return {
        path: normalized,
        additions: added === "-" ? 0 : Number(added),
        deletions: deleted === "-" ? 0 : Number(deleted),
        status: code === "A" ? "added" : code === "D" ? "deleted" : code === "R" ? "renamed" : "modified",
      };
    });
    return {
      patch,
      files,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    };
  }

  async restoreFile(relativePath: string, existed: boolean, previous: string | Buffer): Promise<void> {
    const target = this.resolveInside(relativePath).absolute;
    if (existed) {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, previous);
    } else {
      await rm(target, { force: true });
    }
  }

  async read(relativePath: string): Promise<Buffer> {
    return readFile(this.resolveInside(relativePath).absolute);
  }

  async readText(relativePath: string): Promise<string> {
    return readFile(this.resolveInside(relativePath).absolute, "utf8").catch(() => "");
  }

  async readBaseText(relativePath: string): Promise<string> {
    const result = await runCommand("git", ["show", `${this.head}:${normalizePath(relativePath)}`], this.path);
    return result.exitCode === 0 ? result.stdout : "";
  }

  async restoreToBase(relativePath: string): Promise<DiffSnapshot> {
    const target = this.resolveInside(relativePath);
    await this.assertNoSymlinkEscape(target.absolute);
    const existsInBase = (await runCommand("git", ["cat-file", "-e", `${this.head}:${target.relative}`], this.path)).exitCode === 0;
    if (existsInBase) {
      const restored = await runCommand("git", ["restore", "--source", this.head, "--", target.relative], this.path);
      if (restored.exitCode !== 0) throw new Error(`Failed to restore ${target.relative}: ${restored.stderr}`);
    } else {
      await rm(target.absolute, { recursive: true, force: true });
    }
    return this.snapshot();
  }

  async apply(expectedPatch?: string): Promise<DiffSnapshot> {
    const currentHead = await git(this.originalRoot, "rev-parse", "HEAD");
    if (currentHead !== this.head) throw new Error("The repository HEAD changed while the task was running; refusing to apply a stale patch.");
    const dirty = await git(this.originalRoot, "status", "--porcelain");
    if (dirty) throw new Error("The original working tree is no longer clean; refusing to overwrite local work.");
    const snapshot = await this.snapshot();
    if (!snapshot.patch) throw new Error("There is no patch to apply.");
    if (expectedPatch !== undefined && snapshot.patch !== expectedPatch) throw new Error("The governed patch changed after review; refusing to apply unreviewed content.");
    const checked = await runCommandWithInput("git", ["apply", "--check", "--whitespace=nowarn", "-"], this.originalRoot, snapshot.patch);
    if (checked.exitCode !== 0) throw new Error(`Patch no longer applies cleanly: ${checked.stderr}`);
    const applied = await runCommandWithInput("git", ["apply", "--whitespace=nowarn", "-"], this.originalRoot, snapshot.patch);
    if (applied.exitCode !== 0) throw new Error(`Failed to apply governed patch: ${applied.stderr}`);
    return snapshot;
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    const cloneWorkspace = await stat(join(this.path, ".git")).then((item) => item.isDirectory()).catch(() => false);
    if (cloneWorkspace) {
      await rm(this.path, { recursive: true, force: true });
      this.#disposed = true;
      return;
    }
    const result = await runCommand("git", ["worktree", "remove", "--force", this.path], this.originalRoot);
    if (result.exitCode !== 0 && await this.exists(this.path)) throw new Error(`Failed to remove isolated worktree: ${result.stderr}`);
    this.#disposed = true;
  }
}
