import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installBundledSkill, runCli, type CliIO } from "../src/cli-app.js";
import { git, resolveInteractiveInvocation } from "../src/process.js";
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
  setAgentAvailable(check: NonNullable<CliIO["agentAvailable"]>): void;
}

function harness(cwd: string): Harness {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let agent: CliIO["runAgent"] = async () => 0;
  let agentAvailable: NonNullable<CliIO["agentAvailable"]> | undefined;
  return {
    stdout,
    stderr,
    setAgent(run) { agent = run; },
    setAgentAvailable(check) { agentAvailable = check; },
    io: {
      cwd,
      stdout(value) { stdout.push(value); },
      stderr(value) { stderr.push(value); },
      runAgent(command, args, workdir, environment, input, signal) { return agent(command, args, workdir, environment, input, signal); },
      agentAvailable(command, workdir) { return agentAvailable ? agentAvailable(command, workdir) : true; },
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
    const calls: Array<{ command: string; args: string[]; environment: Record<string, string>; input?: string }> = [];
    cli.setAgent(async (command, args, cwd, environment, input) => {
      calls.push({ command, args, environment, ...(input === undefined ? {} : { input }) });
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
    expect(calls[0]?.args.at(-1)).toBe("-");
    expect(calls[0]?.input).toContain('"requirement": "Use an exclusive maximum price"');
    expect(calls[0]?.input).toContain('"allowedFiles"');
    expect(calls[0]?.environment.PATCHPILOT_BRIEFING).toContain("PATCHPILOT CHANGE CONTRACT");
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("price < max");
    expect(await runCli(["status", "--format", "json"], cli.io)).toBe(0);
    expect(JSON.parse(cli.stdout.at(-1)!).data.phase).toBe("applied");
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
    expect(result.data.contract.allowedFiles).toEqual(["src/**", "tests/**"]);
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
    let invocation: { args: string[]; briefingFile?: string; input?: string } | undefined;
    cli.setAgent(async (_command, args, cwd, environment, input) => {
      invocation = { args, briefingFile: environment.PATCHPILOT_BRIEFING_FILE, ...(input === undefined ? {} : { input }) };
      const path = join(cwd, "src", "catalog.js");
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replace("price <= max", "price < max"), "utf8");
      return 0;
    });

    expect(await runCli(["work", "Continue the last Codex task", "--model", "gpt-test", "--resume", "last", "--review-only", "--format", "json"], cli.io)).toBe(0);
    expect(invocation?.args).toEqual(["exec", "--model", "gpt-test", "--sandbox", "workspace-write", "resume", "--last", "--all", "-"]);
    expect(invocation?.args.at(-1)).toBe("-");
    expect(invocation?.input).toContain("PATCHPILOT CHANGE CONTRACT");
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

  test("adds safe root-level implementation companions when adopting a small package", async () => {
    const root = await createFixture("cli-work-root-package");
    fixtures.push(root);
    const cli = harness(root);
    await writeFile(join(root, "index.js"), "export const value = 1;\n", "utf8");
    await writeFile(join(root, "index.d.ts"), "export const value: number;\n", "utf8");
    await writeFile(join(root, "index.test-d.ts"), "// type test\n", "utf8");
    await writeFile(join(root, "test.js"), "// runtime test\n", "utf8");
    await git(root, "add", "index.js", "index.d.ts", "index.test-d.ts", "test.js");
    await git(root, "commit", "-m", "add root package files");
    await writeFile(join(root, "index.js"), "export const value = 2;\n", "utf8");

    expect(await runCli(["work", "Finish the root package feature", "--agent", "none", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { contract: { allowedFiles: string[] } } };
    expect(result.data.contract.allowedFiles).toEqual(["README.md", "index.d.ts", "index.js", "index.test-d.ts", "test.js"]);
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("detects pnpm verification and checks Agent availability before stashing WIP", async () => {
    const root = await createFixture("cli-work-preflight");
    fixtures.push(root);
    const cli = harness(root);
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module", packageManager: "pnpm@11.0.0", scripts: { test: "ava" } }, null, 2));
    await git(root, "add", "package.json");
    await git(root, "commit", "-m", "declare pnpm");
    const sourcePath = join(root, "src", "catalog.js");
    await writeFile(sourcePath, `${await readFile(sourcePath, "utf8")}\n// wip\n`, "utf8");
    cli.setAgentAvailable(() => false);

    expect(await runCli(["work", "Finish the WIP", "--format", "json"], cli.io)).toBe(2);
    expect(cli.stdout.at(-1)).toContain("Cannot find Agent command 'codex'");
    expect(await git(root, "stash", "list")).toBe("");
    expect(await readFile(sourcePath, "utf8")).toContain("// wip");

    cli.setAgentAvailable(() => true);
    expect(await runCli(["work", "Finish the WIP", "--agent", "none", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { contract: { verificationCommands: string[] } } };
    expect(result.data.contract.verificationCommands).toEqual(["pnpm run test"]);
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("runs a simple available package script directly without introducing a package manager", async () => {
    const root = await createFixture("cli-direct-script");
    fixtures.push(root);
    const cli = harness(root);
    await writeFile(join(root, "package.json"), JSON.stringify({ type: "module", scripts: { test: "git --version" } }, null, 2));
    await git(root, "add", "package.json");
    await git(root, "commit", "-m", "add direct script");

    expect(await runCli(["work", "Prepare direct verification", "--agent", "none", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { contract: { verificationCommands: string[] } } };
    expect(result.data.contract.verificationCommands).toEqual(["git --version"]);
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("installs the bundled Skill for Codex and Claude and keeps Windows Agent arguments out of script text", async () => {
    const root = await createFixture("cli-skill-install");
    fixtures.push(root);
    const installed = await installBundledSkill(root, "all");
    expect(installed).toEqual([
      join(root, ".agents", "skills", "patchpilot-governed-change"),
      join(root, ".claude", "skills", "patchpilot-governed-change"),
    ]);
    for (const path of installed) expect(await readFile(join(path, "SKILL.md"), "utf8")).toContain("name: patchpilot-governed-change");

    const specialRequirement = "finish A&B | keep $HOME unchanged";
    const invocation = resolveInteractiveInvocation("codex", ["exec", specialRequirement], "win32");
    expect(invocation.command).toBe("powershell.exe");
    expect(invocation.args.join(" ")).not.toContain(specialRequirement);
    expect(invocation.args).toContain("-File");
    const payload = JSON.parse(Buffer.from(invocation.environment!.PATCHPILOT_WINDOWS_AGENT_INVOCATION!, "base64").toString("utf8"));
    expect(payload).toEqual({ command: "codex", arguments: ["exec", specialRequirement] });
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
    expect(await runCli(["status", "--format", "json"], cli.io)).toBe(0);
    expect(JSON.parse(cli.stdout.at(-1)!).data.phase).toBe("applied");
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

  test("fails the Gate when an Agent changes the original repository outside quarantine", async () => {
    const { root, cli } = await configuredFixture("cli-original-dirty-gate");
    await createContract(root, cli);
    await runCli(["begin", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { workspacePath: string } };
    const governedPath = join(begun.data.workspacePath, "src", "catalog.js");
    const governedSource = await readFile(governedPath, "utf8");
    await writeFile(governedPath, governedSource.replace("price <= max", "price < max"), "utf8");
    await writeFile(join(root, ".agent-cache"), "must not escape quarantine\n", "utf8");

    expect(await runCli(["gate", "--no-verify", "--allow-no-verification", "--format", "json"], cli.io)).toBe(1);
    const gate = JSON.parse(cli.stdout.at(-1)!) as { data: { passed: boolean; reasons: string[] } };
    expect(gate.data.passed).toBe(false);
    expect(gate.data.reasons).toContain("The original repository changed during the governed session; restore or move those changes before rerunning the Gate.");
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
