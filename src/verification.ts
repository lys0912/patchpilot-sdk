import { runCommand } from "./process.js";
import type { SandboxCommandResult, VerificationEvidence, VerificationSandbox } from "./types.js";

export interface VerificationRunOptions {
  signal?: AbortSignal;
  sandbox?: VerificationSandbox;
  requireSandbox?: boolean;
}

function tokenize(command: string): string[] {
  if (/[;&|><`$\r\n]/.test(command)) throw new Error(`Shell operators are not allowed in verification commands: ${command}`);
  const tokens: string[] = [];
  const matcher = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s]+)/g;
  for (const match of command.matchAll(matcher)) tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  if (!tokens.length) throw new Error("Verification command is empty.");
  return tokens;
}

export async function runVerification(cwd: string, command: string, reason: string, signalOrOptions?: AbortSignal | VerificationRunOptions): Promise<VerificationEvidence> {
  const [executable, ...args] = tokenize(command);
  if (!executable) throw new Error("Verification command is empty.");
  const options = isAbortSignal(signalOrOptions) ? { signal: signalOrOptions } : signalOrOptions ?? {};
  const started = Date.now();
  let result: SandboxCommandResult | undefined;
  if (options.sandbox) {
    const status = await options.sandbox.detect();
    if (status.available) {
      result = await options.sandbox.run({ cwd, executable, args, ...(options.signal ? { signal: options.signal } : {}) });
    } else if (options.requireSandbox) {
      throw new Error(`Verification sandbox is required but unavailable: ${status.detail}`);
    }
  } else if (options.requireSandbox) {
    throw new Error("Verification sandbox is required but no sandbox provider was configured.");
  }
  if (!result) {
    const host = await runCommand(executable, args, cwd, options.signal);
    result = {
      ...host,
      isolation: {
        sandboxed: false,
        provider: "host-process",
        network: "host" as const,
        detail: options.sandbox ? "Configured sandbox was unavailable; host fallback was allowed." : "No verification sandbox was configured.",
      },
    };
  }
  return {
    id: crypto.randomUUID(),
    command,
    reason,
    exitCode: result.exitCode,
    output: `${result.stdout}${result.stderr}`.trim().slice(-40_000),
    durationMs: Date.now() - started,
    createdAt: new Date().toISOString(),
    isolation: result.isolation,
  };
}

function isAbortSignal(value: AbortSignal | VerificationRunOptions | undefined): value is AbortSignal {
  return Boolean(value && typeof value === "object" && "aborted" in value && "addEventListener" in value);
}
