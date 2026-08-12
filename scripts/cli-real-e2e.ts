import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { git, runCommand } from "../src/process.js";

const fixtureRoot = resolve(".tmp", `cli-real-e2e-${crypto.randomUUID()}`);
const repository = join(fixtureRoot, "repository");
const cli = resolve("dist", "cli.js");

interface CliEnvelope<T = Record<string, unknown>> {
  schemaVersion: number;
  ok: boolean;
  command: string;
  exitCode: number;
  data: T;
}

async function invoke(args: string[], expectedExitCode = 0): Promise<CliEnvelope> {
  const delimiter = args.indexOf("--");
  const cliArgs = delimiter < 0
    ? [...args, "--format", "json"]
    : [...args.slice(0, delimiter), "--format", "json", ...args.slice(delimiter)];
  const result = await runCommand(process.execPath, [cli, ...cliArgs], repository);
  if (result.exitCode !== expectedExitCode) {
    throw new Error(`CLI exited ${result.exitCode}, expected ${expectedExitCode}.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  let envelope: CliEnvelope;
  try {
    envelope = JSON.parse(result.stdout) as CliEnvelope;
  } catch {
    throw new Error(`CLI did not emit a valid JSON envelope.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
  if (envelope.schemaVersion !== 1 || envelope.exitCode !== expectedExitCode || envelope.ok !== (expectedExitCode === 0)) {
    throw new Error(`Unexpected CLI envelope: ${JSON.stringify(envelope, null, 2)}`);
  }
  return envelope;
}

try {
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, "src", "value.js"), "export const value = 1;\n", "utf8");
  await git(repository, "init");
  await git(repository, "config", "user.email", "patchpilot@example.invalid");
  await git(repository, "config", "user.name", "PatchPilot CLI E2E");
  await git(repository, "add", ".");
  await git(repository, "commit", "-m", "fixture");

  await invoke(["init"]);
  await git(repository, "add", ".patchpilot.json", ".gitignore");
  await git(repository, "commit", "-m", "configure PatchPilot");
  await invoke([
    "contract", "create",
    "--requirement", "Change the exported fixture value from 1 to 2.",
    "--allow", "src/**",
    "--invariant", "Keep the exported name unchanged.",
    "--verify", "git --version",
    "--budget-files", "1",
    "--budget-additions", "2",
    "--budget-deletions", "2",
  ]);
  await invoke(["contract", "validate"]);

  const agentProgram = "const fs=require('node:fs');fs.writeFileSync('src/value.js','export const value = 2;\\n')";
  const run = await invoke(["run", "--apply", "--", process.execPath, "-e", agentProgram]);
  const runData = run.data as { applied?: boolean; session?: { id?: string; phase?: string }; gate?: { passed?: boolean } };
  if (!runData.applied || runData.gate?.passed !== true || !runData.session?.id) {
    throw new Error(`Wrapped lifecycle did not apply a passing patch: ${JSON.stringify(run.data, null, 2)}`);
  }
  const source = await readFile(join(repository, "src", "value.js"), "utf8");
  if (source.replace(/\r\n/g, "\n") !== "export const value = 2;\n") throw new Error(`Original repository did not receive the reviewed patch: ${source}`);

  const status = await invoke(["status", "--session", runData.session.id]);
  const statusData = status.data as { phase?: string; active?: boolean; diff?: { files?: number } };
  if (statusData.phase !== "applied" || statusData.active !== false || statusData.diff?.files !== 1) {
    throw new Error(`Applied session was not durably recorded: ${JSON.stringify(status.data, null, 2)}`);
  }

  const clean = await runCommand("git", ["status", "--short"], repository);
  const expectedChanges = new Set([" M src/value.js", "?? .patchpilot/contract.json"]);
  const actualChanges = clean.stdout.split(/\r?\n/).filter(Boolean);
  const unexpected = actualChanges.filter((line) => !expectedChanges.has(line));
  if (unexpected.length) throw new Error(`Unexpected repository changes after apply:\n${unexpected.join("\n")}`);
  if (!actualChanges.includes(" M src/value.js")) throw new Error(`Applied source change is missing from Git status:\n${clean.stdout}`);

  console.log(JSON.stringify({ passed: true, repository, sessionId: runData.session.id, lifecycle: ["init", "contract", "run", "verify", "gate", "apply", "status"] }, null, 2));
} finally {
  await rm(fixtureRoot, { recursive: true, force: true });
}
