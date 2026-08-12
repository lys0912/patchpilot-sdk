import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCli, type CliIO } from "../src/cli-app.js";
import { git } from "../src/process.js";
import { createFixture, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeFixture(root);
});

interface Harness {
  io: CliIO;
  stdout: string[];
  stderr: string[];
  setAgent(run: CliIO["runAgent"]): void;
}

function harness(cwd: string): Harness {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let agent: CliIO["runAgent"] = async () => 0;
  return {
    stdout,
    stderr,
    setAgent(run) { agent = run; },
    io: {
      cwd,
      stdout(value) { stdout.push(value); },
      stderr(value) { stderr.push(value); },
      runAgent(command, args, workdir, environment) { return agent(command, args, workdir, environment); },
    },
  };
}

async function configuredFixture(name: string) {
  const root = await createFixture(name);
  fixtures.push(root);
  const cli = harness(root);
  expect(await runCli(["init", "--format", "json"], cli.io)).toBe(0);
  await git(root, "add", ".gitignore", ".patchpilot.json");
  await git(root, "commit", "-m", "configure patchpilot");
  return { root, cli };
}

async function createContract(root: string, cli: Harness, allowed = ["src/**"]) {
  const args = [
    "contract", "create",
    "--requirement", "Change catalog filtering",
    ...allowed.flatMap((value) => ["--allow", value]),
    "--invariant", "Keep product order",
    "--budget-files", "3",
    "--budget-additions", "30",
    "--budget-deletions", "20",
    "--format", "json",
  ];
  expect(await runCli(args, cli.io)).toBe(0);
  expect(await runCli(["contract", "validate", "--format", "json"], cli.io)).toBe(0);
  return JSON.parse(cli.stdout.at(-1)!) as { data: { path: string } };
}

describe("CLI-first lifecycle", () => {
  test("runs the normal clean-repository journey with one command and injects the full contract", async () => {
    const root = await createFixture("cli-work-simple");
    fixtures.push(root);
    const cli = harness(root);
    const calls: Array<{ command: string; args: string[]; environment: Record<string, string> }> = [];
    cli.setAgent(async (command, args, cwd, environment) => {
      calls.push({ command, args, environment });
      const path = join(cwd, "src", "catalog.js");
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replace("price <= max", "price < max"), "utf8");
      return 0;
    });

    expect(await runCli(["work", "Use an exclusive maximum price", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { applied: boolean; adopted: boolean; contract: { allowedFiles: string[]; requirement: string } } };

    expect(result.data).toMatchObject({ applied: true, adopted: false });
    expect(result.data.contract.allowedFiles).toEqual(["src/**", "tests/**"]);
    expect(calls[0]?.command).toBe("codex");
    expect(calls[0]?.args.slice(0, 3)).toEqual(["exec", "--sandbox", "workspace-write"]);
    expect(calls[0]?.args.at(-1)).toContain('"requirement": "Use an exclusive maximum price"');
    expect(calls[0]?.args.at(-1)).toContain('"allowedFiles"');
    expect(calls[0]?.environment.PATCHPILOT_BRIEFING).toContain("PATCHPILOT CHANGE CONTRACT");
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("price < max");
    expect(await runCli(["status", "--format", "json"], cli.io)).toBe(2);
  });

  test("adopts in-progress work, continues it in isolation, and applies the final reviewed patch", async () => {
    const root = await createFixture("cli-work-adopt");
    fixtures.push(root);
    const cli = harness(root);
    const sourcePath = join(root, "src", "catalog.js");
    const original = await readFile(sourcePath, "utf8");
    await writeFile(sourcePath, original.replace("price <= max", "price < max"), "utf8");
    cli.setAgent(async (_command, _args, cwd) => {
      expect(await git(root, "status", "--porcelain")).toBe("");
      const adoptedPath = join(cwd, "src", "catalog.js");
      const adopted = await readFile(adoptedPath, "utf8");
      expect(adopted).toContain("price < max");
      await writeFile(adoptedPath, adopted.replace("price < max", "price !== max"), "utf8");
      return 0;
    });

    expect(await runCli(["work", "Continue the current filtering change", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { applied: boolean; adopted: boolean; recoveryStash: string; contract: { allowedFiles: string[] } } };

    expect(result.data.applied).toBe(true);
    expect(result.data.adopted).toBe(true);
    expect(result.data.recoveryStash).toHaveLength(40);
    expect(result.data.contract.allowedFiles).toEqual(["src/**"]);
    expect(await readFile(sourcePath, "utf8")).toContain("price !== max");
    expect(await git(root, "stash", "list")).toContain("patchpilot recovery");
  });

  test("restores the user's original in-progress work when an adopted session is discarded", async () => {
    const root = await createFixture("cli-work-adopt-discard");
    fixtures.push(root);
    const cli = harness(root);
    const sourcePath = join(root, "src", "catalog.js");
    const original = await readFile(sourcePath, "utf8");
    const wip = original.replace("price <= max", "price < max");
    await writeFile(sourcePath, wip, "utf8");
    cli.setAgent(async (_command, _args, cwd) => {
      await writeFile(join(cwd, "src", "catalog.js"), "agent failure\n", "utf8");
      return 9;
    });

    expect(await runCli(["work", "Continue safely", "--format", "json"], cli.io)).toBe(1);
    expect(await git(root, "status", "--porcelain")).toBe("");
    expect(await runCli(["discard", "--format", "json"], cli.io)).toBe(0);
    const discarded = JSON.parse(cli.stdout.at(-1)!) as { data: { restoredAdoptedWork: boolean } };
    expect(discarded.data.restoredAdoptedWork).toBe(true);
    expect((await readFile(sourcePath, "utf8")).replaceAll("\r\n", "\n")).toBe(wip.replaceAll("\r\n", "\n"));
  });

  test("supports review-only mode and Codex session continuation without hiding the briefing", async () => {
    const root = await createFixture("cli-work-resume");
    fixtures.push(root);
    const cli = harness(root);
    let invocation: { args: string[]; briefingFile?: string } | undefined;
    cli.setAgent(async (_command, args, cwd, environment) => {
      invocation = { args, briefingFile: environment.PATCHPILOT_BRIEFING_FILE };
      const path = join(cwd, "src", "catalog.js");
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replace("price <= max", "price < max"), "utf8");
      return 0;
    });

    expect(await runCli(["work", "Continue the last Codex task", "--resume", "last", "--review-only", "--format", "json"], cli.io)).toBe(0);
    expect(invocation?.args.slice(0, 6)).toEqual(["exec", "--sandbox", "workspace-write", "resume", "--last", "--all"]);
    expect(invocation?.args.at(-1)).toContain("PATCHPILOT CHANGE CONTRACT");
    expect(invocation?.briefingFile).toContain(join(".patchpilot", "sessions"));
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).not.toContain("price < max");
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("infers an exact root-file scope for WIP and validates Agent profiles before moving work", async () => {
    const root = await createFixture("cli-work-root-file");
    fixtures.push(root);
    const cli = harness(root);
    await writeFile(join(root, "README.md"), "# Work in progress\n", "utf8");

    expect(await runCli(["work", "Finish the documentation", "--agent", "unknown", "--format", "json"], cli.io)).toBe(2);
    expect((await readFile(join(root, "README.md"), "utf8")).replaceAll("\r\n", "\n")).toBe("# Work in progress\n");
    expect(await git(root, "stash", "list")).toBe("");

    expect(await runCli(["work", "Finish the documentation", "--agent", "none", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { contract: { allowedFiles: string[] } } };
    expect(result.data.contract.allowedFiles).toEqual(["README.md"]);
    expect(await runCli(["discard", "--format", "json"], cli.io)).toBe(0);
    expect((await readFile(join(root, "README.md"), "utf8")).replaceAll("\r\n", "\n")).toBe("# Work in progress\n");
    expect(await git(root, "stash", "list")).toBe("");
  });

  test("initializes team policy and emits a stable JSON envelope", async () => {
    const root = await createFixture("cli-init");
    fixtures.push(root);
    const cli = harness(root);

    const exitCode = await runCli(["init", "--format", "json"], cli.io);
    const output = JSON.parse(cli.stdout[0]!);

    expect(exitCode).toBe(0);
    expect(output).toMatchObject({ schemaVersion: 1, ok: true, command: "init", exitCode: 0 });
    expect(JSON.parse(await readFile(join(root, ".patchpilot.json"), "utf8"))).toMatchObject({ schemaVersion: 1, gate: { failOn: "high", requireVerification: true } });
    expect(await readFile(join(root, ".gitignore"), "utf8")).toContain(".patchpilot/");
  });

  test("creates, validates, gates, and applies a session patch", async () => {
    const { root, cli } = await configuredFixture("cli-apply");
    await createContract(root, cli);
    expect(await runCli(["begin", "--format", "json"], cli.io)).toBe(0);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { id: string; workspacePath: string } };
    const sourcePath = join(begun.data.workspacePath, "src", "catalog.js");
    const source = await readFile(sourcePath, "utf8");
    await writeFile(sourcePath, source.replace("price <= max", "price < max"), "utf8");

    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(0);
    const gate = JSON.parse(cli.stdout.at(-1)!) as { data: { passed: boolean; patchHash: string } };
    expect(gate.data.passed).toBe(true);
    expect(gate.data.patchHash).toHaveLength(64);
    expect(await runCli(["apply", "--format", "json"], cli.io)).toBe(0);
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("price < max");
    expect(await runCli(["status", "--format", "json"], cli.io)).toBe(2);
  });

  test("blocks out-of-contract files and refuses apply", async () => {
    const { root, cli } = await configuredFixture("cli-scope-block");
    await createContract(root, cli, ["src/**"]);
    await runCli(["begin", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { workspacePath: string } };
    await writeFile(join(begun.data.workspacePath, "README.md"), "# Unauthorized change\n", "utf8");

    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(1);
    const gate = JSON.parse(cli.stdout.at(-1)!) as { data: { passed: boolean; reasons: string[]; result: { review: { findings: Array<{ ruleId: string }> } } } };
    expect(gate.data.passed).toBe(false);
    expect(gate.data.result.review.findings.some((item) => item.ruleId === "scope.file")).toBe(true);
    expect(await runCli(["approve", "--rule", "scope.file", "--reason", "Bypass scope", "--format", "json"], cli.io)).toBe(2);
    expect(cli.stdout.at(-1)).toContain("Blocker findings cannot be approved");
    expect(await runCli(["apply", "--format", "json"], cli.io)).toBe(2);
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("# Catalog\n");
    expect(await runCli(["discard", "--format", "json"], cli.io)).toBe(0);
  });

  test("wraps an arbitrary Agent command and applies only after a passing Gate", async () => {
    const { root, cli } = await configuredFixture("cli-wrapper");
    await createContract(root, cli);
    const calls: Array<{ command: string; args: string[]; cwd: string; session?: string }> = [];
    cli.setAgent(async (command, args, cwd, environment) => {
      calls.push({ command, args, cwd, session: environment.PATCHPILOT_SESSION_ID });
      const path = join(cwd, "src", "catalog.js");
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replace("price <= max", "price !== max"), "utf8");
      return 0;
    });

    const exitCode = await runCli(["run", "--no-verify", "--allow-no-verification", "--apply", "--format", "json", "--", "any-agent", "--task", "change", "--format", "markdown"], cli.io);

    expect(exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: "any-agent", args: ["--task", "change", "--format", "markdown"] });
    expect(calls[0]?.cwd).toContain(join(".patchpilot", "worktrees"));
    expect(calls[0]?.session).toBeTruthy();
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("price !== max");
  });

  test("keeps a failed Agent patch quarantined", async () => {
    const { root, cli } = await configuredFixture("cli-agent-fail");
    await createContract(root, cli);
    cli.setAgent(async (_command, _args, cwd) => {
      await writeFile(join(cwd, "src", "catalog.js"), "broken\n", "utf8");
      return 17;
    });

    expect(await runCli(["run", "--no-verify", "--allow-no-verification", "--apply", "--format", "json", "--", "failing-agent"], cli.io)).toBe(1);
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).not.toBe("broken\n");
    expect(await runCli(["status", "--format", "json"], cli.io)).toBe(0);
    const status = JSON.parse(cli.stdout.at(-1)!) as { data: { agent: { exitCode: number } } };
    expect(status.data.agent.exitCode).toBe(17);
    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(1);
    expect(await runCli(["apply", "--format", "json"], cli.io)).toBe(2);
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("invalidates a passing Gate when the patch changes", async () => {
    const { root, cli } = await configuredFixture("cli-stale-gate");
    await createContract(root, cli);
    await runCli(["begin", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { workspacePath: string } };
    const path = join(begun.data.workspacePath, "src", "catalog.js");
    const source = await readFile(path, "utf8");
    await writeFile(path, source.replace("price <= max", "price < max"), "utf8");
    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(0);
    await writeFile(path, source.replace("price <= max", "price > max"), "utf8");

    expect(await runCli(["apply", "--format", "json"], cli.io)).toBe(2);
    expect(cli.stdout.at(-1)).toContain("patch changed after the passing Gate");
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("binds verification evidence to the exact patch", async () => {
    const { root, cli } = await configuredFixture("cli-verification-binding");
    expect(await runCli([
      "contract", "create", "--requirement", "Change filtering", "--allow", "src/**",
      "--invariant", "Keep product order", "--verify", "git --version", "--format", "json",
    ], cli.io)).toBe(0);
    await runCli(["begin", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { workspacePath: string } };
    const path = join(begun.data.workspacePath, "src", "catalog.js");
    const source = await readFile(path, "utf8");
    await writeFile(path, source.replace("price <= max", "price < max"), "utf8");

    expect(await runCli(["verify", "--format", "json"], cli.io)).toBe(0);
    const verified = JSON.parse(cli.stdout.at(-1)!) as { data: { verification: Array<{ isolation: { provider: string } }> } };
    expect(verified.data.verification[0]?.isolation.provider).toBe("host-process");
    expect(await runCli(["gate", "--no-verify", "--format", "json"], cli.io)).toBe(0);
    await writeFile(path, source.replace("price <= max", "price > max"), "utf8");
    expect(await runCli(["gate", "--no-verify", "--format", "json"], cli.io)).toBe(1);
    expect(cli.stdout.at(-1)).toContain("missing or stale");
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("allows audited non-blocker review approval and records append-only events", async () => {
    const { root, cli } = await configuredFixture("cli-approval-audit");
    await createContract(root, cli);
    await runCli(["begin", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { id: string; workspacePath: string } };
    const path = join(begun.data.workspacePath, "src", "catalog.js");
    const source = await readFile(path, "utf8");
    await writeFile(path, source.replace("inPriceRange(products, max)", "inPriceRange(products, max, min = 0)"), "utf8");
    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(1);
    expect(await runCli(["approve", "--rule", "api.signature", "--reason", "API owner approved the required optional parameter", "--format", "json"], cli.io)).toBe(0);
    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(0);

    const events = await readFile(join(root, ".patchpilot", "sessions", begun.data.id, "events.jsonl"), "utf8");
    expect(events).toContain('"type":"session.started"');
    expect(events).toContain('"type":"gate.completed"');
    expect(events).toContain('"type":"finding.approved"');
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("runs a stateless CI Gate only with an explicit contract", async () => {
    const { root, cli } = await configuredFixture("cli-ci");
    await createContract(root, cli);
    const path = join(root, "src", "catalog.js");
    const source = await readFile(path, "utf8");
    await writeFile(path, source.replace("price <= max", "price < max"), "utf8");

    expect(await runCli(["ci", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(2);
    expect(await runCli(["ci", "--contract", ".patchpilot/contract.json", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { passed: boolean; result: { diff: { files: Array<{ path: string }> } } } };
    expect(result.data.passed).toBe(true);
    expect(result.data.result.diff.files.map((item) => item.path)).toEqual(["src/catalog.js"]);
  });

  test("rejects session identifier path traversal", async () => {
    const { cli } = await configuredFixture("cli-session-path");
    expect(await runCli(["status", "--session", "../outside", "--format", "json"], cli.io)).toBe(2);
    const result = JSON.parse(cli.stdout.at(-1)!) as { error: { message: string } };
    expect(result.error.message).toContain("Invalid PatchPilot CLI session ID");
  });
});
