import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCommand(command: string, args: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const safeArgs = process.platform === "win32" && command === "git" ? ["-c", `safe.directory=${resolvePath(cwd)}`, ...args] : args;
    const invocation = resolveInvocation(command, safeArgs);
    const child = spawn(invocation.command, invocation.args, { cwd, shell: false, windowsHide: true, signal, env: { ...process.env, ...invocation.environment } });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? -1, stdout, stderr }));
  });
}

export async function runInteractiveCommand(
  command: string,
  args: string[],
  cwd: string,
  options: { signal?: AbortSignal; environment?: Record<string, string>; input?: string } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const invocation = resolveInteractiveInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: options.input === undefined ? "inherit" : ["pipe", "inherit", "inherit"],
      env: { ...process.env, ...options.environment, ...invocation.environment },
    });
    const abort = () => {
      if (child.exitCode !== null) return;
      if (process.platform === "win32" && child.pid) {
        spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } else child.kill("SIGTERM");
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    if (options.input !== undefined) child.stdin?.end(options.input);
    child.on("error", reject);
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", abort);
      resolve(code ?? -1);
    });
  });
}

export function resolveInteractiveInvocation(command: string, args: string[], platform = process.platform): { command: string; args: string[]; environment?: Record<string, string> } {
  if (platform !== "win32") return resolveInvocation(command, args);

  // Microsoft Store app aliases (including Codex) and npm-installed .cmd shims
  // cannot always be launched directly by Node on Windows. PowerShell resolves
  // both forms. The executable and every argument stay in $args so requirements
  // containing shell metacharacters are never interpolated as script text.
  return {
    command: "powershell.exe",
    args: [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "windows-agent-bridge.ps1"),
    ],
    environment: {
      PATCHPILOT_WINDOWS_AGENT_INVOCATION: Buffer.from(JSON.stringify({ command, arguments: args }), "utf8").toString("base64"),
    },
  };
}

export function commandAvailable(command: string, cwd = process.cwd(), platform = process.platform): boolean {
  if (command.includes("/") || command.includes("\\")) return existsSync(command);
  const lookup = platform === "win32"
    ? spawnSync("where.exe", [command], { cwd, encoding: "utf8", windowsHide: true })
    : spawnSync("which", [command], { cwd, encoding: "utf8", windowsHide: true });
  return lookup.status === 0 && Boolean(lookup.stdout.trim());
}

function resolveInvocation(command: string, args: string[]): { command: string; args: string[]; environment?: Record<string, string> } {
  if (process.platform !== "win32" || (command !== "npm" && command !== "npx")) return { command, args };
  return resolveInteractiveInvocation(command, args, "win32");
}

export async function runCommandWithInput(command: string, args: string[], cwd: string, input: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const safeArgs = process.platform === "win32" && command === "git" ? ["-c", `safe.directory=${resolvePath(cwd)}`, ...args] : args;
    const child = spawn(command, safeArgs, { cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? -1, stdout, stderr }));
    child.stdin.end(input);
  });
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runCommand("git", args, cwd);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}
