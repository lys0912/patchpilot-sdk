import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { watchOriginalRepository } from "../src/guard.js";
import { codexHookInstalled, codexHookOutput, evaluatePreToolUse, installCodexHook, recordHookDecision } from "../src/hooks.js";
import { runCli, type CliIO } from "../src/cli-app.js";
import { CliSessionStore } from "../src/cli-state.js";
import { createFixture, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
afterEach(async () => { for (const root of fixtures.splice(0)) await removeFixture(root); });

function harness(cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIO = {
    cwd,
    stdout: (value) => stdout.push(value),
    stderr: (value) => stderr.push(value),
    runAgent: async () => 0,
    agentAvailable: () => true,
  };
  return { io, stdout, stderr };
}

describe("native Agent hooks and live guard", () => {
  test("blocks original and out-of-contract writes before Codex tools run", async () => {
    const root = await createFixture("hook-policy");
    fixtures.push(root);
    const cli = harness(root);
    expect(await runCli(["work", "Change catalog filtering", "--agent", "none", "--format", "json"], cli.io)).toBe(0);
    const result = JSON.parse(cli.stdout.at(-1)!) as { data: { session: { workspacePath: string } } };
    const workspace = result.data.session.workspacePath;
    expect((await stat(join(workspace, ".git"))).isDirectory()).toBe(true);

    const originalWrite = { cwd: root, tool_name: "apply_patch", tool_input: { command: "*** Update File: src/catalog.js" } };
    const denied = evaluatePreToolUse(originalWrite);
    expect(denied).toMatchObject({ allowed: false });
    recordHookDecision(originalWrite, denied);
    expect(new CliSessionStore(root).events(denied.sessionId!).some((event) => event.type === "hook.denied")).toBe(true);
    expect(evaluatePreToolUse({ cwd: root, tool_name: "Bash", tool_input: { command: "git status --short" } })).toMatchObject({ allowed: true });
    expect(evaluatePreToolUse({ cwd: root, tool_name: "Bash", tool_input: { command: "npm install left-pad" } })).toMatchObject({ allowed: false });
    expect(evaluatePreToolUse({ cwd: workspace, tool_name: "apply_patch", tool_input: { command: "*** Update File: src/catalog.js" } })).toMatchObject({ allowed: true });
    expect(evaluatePreToolUse({ cwd: root, tool_name: "apply_patch", tool_input: { command: `*** Update File: ${join(workspace, "src", "catalog.js")}` } })).toMatchObject({ allowed: true });
    expect(evaluatePreToolUse({ cwd: workspace, tool_name: "apply_patch", tool_input: { command: "*** Update File: README.md" } })).toMatchObject({ allowed: false });
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("merges an idempotent Codex Hook without deleting existing hooks", async () => {
    const root = await createFixture("hook-install");
    fixtures.push(root);
    const codex = join(root, ".codex");
    await mkdir(codex, { recursive: true });
    await writeFile(join(codex, "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "existing-hook" }] }] } }), "utf8");

    const path = await installCodexHook(root);
    await installCodexHook(root);
    const document = JSON.parse(await readFile(path, "utf8")) as { hooks: { SessionStart: unknown[]; PreToolUse: unknown[] } };
    expect(document.hooks.SessionStart).toHaveLength(1);
    expect(document.hooks.PreToolUse).toHaveLength(1);
    expect(document.hooks.PreToolUse[0]).toMatchObject({ matcher: "^(?:Bash|apply_patch|Edit|Write|mcp__.*)$" });
    const handler = (document.hooks.PreToolUse[0] as { hooks: Array<{ commandWindows: string }> }).hooks[0]!;
    expect(handler.commandWindows).toContain("codex-hook.cmd");
    expect(await readFile(join(root, ".patchpilot", "bin", "codex-hook.cmd"), "utf8")).toContain("codex-hook");
    expect(codexHookInstalled(root)).toBe(true);
  });

  test("emits only Codex-compatible top-level Hook fields", async () => {
    const root = await createFixture("hook-schema");
    fixtures.push(root);
    const path = await installCodexHook(root);
    const document = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(Object.keys(document)).toEqual(["hooks"]);
  });

  test("accepts a BOM in an existing Codex Hook document and uses a practical timeout", async () => {
    const root = await createFixture("hook-bom");
    fixtures.push(root);
    const codex = join(root, ".codex");
    await mkdir(codex, { recursive: true });
    await writeFile(join(codex, "hooks.json"), `\uFEFF${JSON.stringify({ hooks: {} })}`, "utf8");
    const path = await installCodexHook(root);
    const document = JSON.parse(await readFile(path, "utf8")) as { hooks: { PreToolUse: Array<{ hooks: Array<{ timeout: number }> }> } };
    expect(document.hooks.PreToolUse[0]!.hooks[0]!.timeout).toBe(30);
  });

  test("uses Codex's native PreToolUse deny response", () => {
    expect(JSON.parse(codexHookOutput({ allowed: false, reason: "blocked" }))).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "blocked" } });
    expect(codexHookOutput({ allowed: true })).toBe("");
  });

  test("detects original repository mutation while an Agent is still running", async () => {
    let calls = 0;
    let observed: string[] = [];
    const guard = watchOriginalRepository("C:\\fixture", (violation) => { observed = violation.paths; }, 1, async () => {
      calls += 1;
      return calls < 2
        ? { exitCode: 0, stdout: "", stderr: "" }
        : { exitCode: 0, stdout: "?? .agent-cache\n", stderr: "" };
    });
    const violation = await guard.result;
    expect(violation?.paths).toEqual([".agent-cache"]);
    expect(observed).toEqual([".agent-cache"]);
  });

  test("renders a user-facing panel with protection state and a next action", async () => {
    const root = await createFixture("status-panel");
    fixtures.push(root);
    const cli = harness(root);
    await runCli(["work", "Change catalog filtering", "--agent", "none", "--format", "json"], cli.io);
    expect(await runCli(["panel"], cli.io)).toBe(0);
    expect(cli.stdout.at(-1)).toContain("PATCHPILOT / QUARANTINED");
    expect(cli.stdout.at(-1)).toContain("Original repository: UNCHANGED");
    expect(cli.stdout.at(-1)).toContain("Next:");
    await runCli(["discard", "--format", "json"], cli.io);
  });

  test("stops a wrapped Agent as soon as it dirties the original repository", async () => {
    const root = await createFixture("live-guard-integration");
    fixtures.push(root);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io: CliIO = {
      cwd: root,
      stdout: (value) => stdout.push(value),
      stderr: (value) => stderr.push(value),
      agentAvailable: () => true,
      runAgent: async (_command, _args, _cwd, _environment, _input, signal) => {
        await writeFile(join(root, ".escaped-agent-write"), "blocked\n", "utf8");
        return new Promise<number>((resolve) => {
          if (signal?.aborted) resolve(143);
          else signal?.addEventListener("abort", () => resolve(143), { once: true });
        });
      },
    };

    expect(await runCli(["work", "Change catalog filtering", "--no-verify", "--allow-no-verification", "--format", "json"], io)).toBe(1);
    const result = JSON.parse(stdout.at(-1)!) as { data: { session: { guard: { status: string; paths: string[] } }; gate: { reasons: string[] } } };
    expect(result.data.session.guard).toMatchObject({ status: "tripped", paths: [".escaped-agent-write"] });
    expect(result.data.gate.reasons.some((reason) => reason.includes("real-time original-repository guard"))).toBe(true);
    expect(stderr.some((line) => line.includes("stopped the Agent"))).toBe(true);
  });

  test("recovers an orphaned session and retries through exact-patch apply", async () => {
    const root = await createFixture("recover-retry");
    fixtures.push(root);
    const cli = harness(root);
    await runCli(["work", "Change catalog filtering", "--agent", "none", "--format", "json"], cli.io);
    const begun = JSON.parse(cli.stdout.at(-1)!) as { data: { session: { id: string; workspacePath: string } } };
    const path = join(begun.data.session.workspacePath, "src", "catalog.js");
    await writeFile(path, (await readFile(path, "utf8")).replace("price <= max", "price < max"), "utf8");
    new CliSessionStore(root).clearActive(begun.data.session.id);

    expect(await runCli(["recover", "--format", "json"], cli.io)).toBe(0);
    expect(await runCli(["retry", "--apply", "--format", "json"], cli.io)).toBe(0);
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("price < max");
    expect(await runCli(["panel"], cli.io)).toBe(0);
    expect(cli.stdout.at(-1)).toContain("PATCHPILOT / APPLIED");
    expect(await runCli(["audit", "--session", begun.data.session.id], cli.io)).toBe(0);
    expect(cli.stdout.at(-1)).toContain("session.recovered");
    expect(cli.stdout.at(-1)).toContain("patch.applied");
  });

  test("sets up the Skill and Codex Hook together and reports readiness", async () => {
    const root = await createFixture("setup-doctor");
    fixtures.push(root);
    const cli = harness(root);
    expect(await runCli(["setup", "--target", "codex", "--home", root, "--format", "json"], cli.io)).toBe(0);
    expect(codexHookInstalled(root)).toBe(true);
    expect(await readFile(join(root, ".agents", "skills", "patchpilot-governed-change", "SKILL.md"), "utf8")).toContain("PatchPilot Governed Change");
    expect(await runCli(["doctor", "--home", root], cli.io)).toBe(0);
    expect(cli.stdout.at(-1)).toContain("PATCHPILOT DOCTOR");
    expect(cli.stdout.at(-1)).toContain("Codex PreToolUse protection is installed");
  });
});
