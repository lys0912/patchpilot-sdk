import { runCommand, type CommandResult } from "./process.js";

export interface OriginalGuardViolation {
  detectedAt: string;
  paths: string[];
  status: string;
}

export interface OriginalRepositoryGuard {
  result: Promise<OriginalGuardViolation | undefined>;
  stop(): void;
}

export function watchOriginalRepository(
  root: string,
  onViolation: (violation: OriginalGuardViolation) => void,
  intervalMs = 250,
  runner: (command: string, args: string[], cwd: string) => Promise<CommandResult> = runCommand,
): OriginalRepositoryGuard {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (value: OriginalGuardViolation | undefined) => void;
  const result = new Promise<OriginalGuardViolation | undefined>((resolve) => { finish = resolve; });

  const poll = async () => {
    if (closed) return;
    try {
      const status = await runner("git", ["status", "--porcelain=v1", "--untracked-files=all"], root);
      if (!closed && status.exitCode === 0 && status.stdout.trim()) {
        const violation = {
          detectedAt: new Date().toISOString(),
          paths: statusPaths(status.stdout),
          status: status.stdout.trim(),
        };
        closed = true;
        onViolation(violation);
        finish(violation);
        return;
      }
    } catch { /* Gate still performs the authoritative final check. */ }
    if (!closed) timer = setTimeout(poll, intervalMs);
  };
  void poll();

  return {
    result,
    stop() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      finish(undefined);
    },
  };
}

function statusPaths(status: string): string[] {
  return [...new Set(status.split(/\r?\n/).filter(Boolean).map((line) => {
    const value = line.slice(3).trim();
    const renamed = value.includes(" -> ") ? value.split(" -> ").at(-1)! : value;
    return renamed.replace(/^"|"$/g, "");
  }))];
}
