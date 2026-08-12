import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCommand(command: string, args: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const invocation = resolveInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, { cwd, shell: false, windowsHide: true, signal });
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
  options: { signal?: AbortSignal; environment?: Record<string, string> } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const invocation = resolveInvocation(command, args);
    const child = spawn(invocation.command, invocation.args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: "inherit",
      env: { ...process.env, ...options.environment },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? -1));
  });
}

function resolveInvocation(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform !== "win32" || (command !== "npm" && command !== "npx")) return { command, args };
  const lookup = spawnSync("where.exe", ["node"], { encoding: "utf8", windowsHide: true });
  const node = lookup.status === 0 ? lookup.stdout.split(/\r?\n/).find(Boolean) : undefined;
  if (!node) throw new Error(`Cannot locate node.exe required to run ${command} safely.`);
  const cli = join(dirname(node), "node_modules", "npm", "bin", command === "npm" ? "npm-cli.js" : "npx-cli.js");
  if (!existsSync(cli)) throw new Error(`Cannot locate the ${command} CLI at ${cli}.`);
  return { command: node, args: [cli, ...args] };
}

export async function runCommandWithInput(command: string, args: string[], cwd: string, input: string): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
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
