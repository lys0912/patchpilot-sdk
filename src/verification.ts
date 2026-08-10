import { runCommand } from "./process.js";
import type { VerificationEvidence } from "./types.js";

function tokenize(command: string): string[] {
  if (/[;&|><`$\r\n]/.test(command)) throw new Error(`Shell operators are not allowed in verification commands: ${command}`);
  const tokens: string[] = [];
  const matcher = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s]+)/g;
  for (const match of command.matchAll(matcher)) tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  if (!tokens.length) throw new Error("Verification command is empty.");
  return tokens;
}

export async function runVerification(cwd: string, command: string, reason: string, signal?: AbortSignal): Promise<VerificationEvidence> {
  const [executable, ...args] = tokenize(command);
  if (!executable) throw new Error("Verification command is empty.");
  const started = Date.now();
  const result = await runCommand(executable, args, cwd, signal);
  return {
    id: crypto.randomUUID(),
    command,
    reason,
    exitCode: result.exitCode,
    output: `${result.stdout}${result.stderr}`.trim().slice(-40_000),
    durationMs: Date.now() - started,
    createdAt: new Date().toISOString(),
  };
}
