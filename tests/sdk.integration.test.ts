import { afterEach, describe, expect, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PatchPilot } from "../src/index.js";
import { git } from "../src/process.js";
import { createFixture, createMockAdapter, implementMinimumPrice, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
const dataDirectories: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeFixture(root);
  for (const root of dataDirectories.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(name: string) {
  const root = await createFixture(name);
  fixtures.push(root);
  return root;
}

function taskData(root: string) {
  const path = join(dirname(root), `${basename(root)}-pilot-data`);
  dataDirectories.push(path);
  return path;
}

describe("headless governed task", () => {
  test("understands, controls, verifies, reviews, and applies a patch", async () => {
    const root = await fixture("full-lifecycle");
    const task = await new PatchPilot({ adapter: createMockAdapter(implementMinimumPrice), dataDirectory: taskData(root) })
      .createTask({ cwd: root, requirement: "Support a minimum price" });
    const intent = await task.understand();
    expect(intent.likelyFiles).toEqual(["src/catalog.js", "tests/catalog.test.js"]);
    await task.confirmIntent({ verificationCommands: [`"${process.execPath}" test`] });
    const result = await task.runToCompletion();
    expect(result.diff.files.map((file) => file.path)).toEqual(["src/catalog.js", "tests/catalog.test.js"]);
    expect(result.verification[0]?.exitCode).toBe(0);
    expect(result.review.readiness).toBe("needs-attention");
    expect(result.review.executionFlow.length).toBeGreaterThan(1);
    expect(result.review.dataFlow.length).toBeGreaterThan(0);
    const apiFinding = result.review.findings.find((item) => item.ruleId === "api.signature");
    expect(apiFinding).toBeDefined();
    task.dismissFinding(apiFinding!.id, "The confirmed requirement intentionally extends this public function.");
    expect(result.review.readiness).toBe("ready");
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).not.toContain("min = 0");
    await task.apply();
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("min = 0");
  });

  test("turns an out-of-scope write into a host approval", async () => {
    const root = await fixture("approval");
    const adapter = createMockAdapter(async (tools) => {
      await tools.get("pp_edit_file")!.execute("scope", { path: "README.md", old_text: "# Catalog", new_text: "# Product Catalog", reason: "Clarify the sample title." });
    });
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Clarify title" });
    await task.understand();
    await task.confirmIntent({ allowedFiles: ["src/catalog.js"] });
    const requested: string[] = [];
    const result = await task.runToCompletion({
      autoVerify: false,
      approvalHandler(request) { requested.push(request.target); return { approved: true, reason: "Host owner approved this exact file." }; },
    });
    expect(requested).toEqual(["README.md"]);
    expect(result.diff.files[0]?.path).toBe("README.md");
    await task.discard();
  });

  test("rolls back a write that exceeds the confirmed budget", async () => {
    const root = await fixture("budget");
    const adapter = createMockAdapter(async (tools) => {
      const output = await tools.get("pp_edit_file")!.execute("budget", {
        path: "src/catalog.js", old_text: "  return products.filter((product) => product.price <= max);",
        new_text: "  const selected = products.filter((product) => product.price <= max);\n  const copy = [...selected];\n  return copy;",
        reason: "Intentionally oversized test change.",
      });
      expect(output.isError).toBe(true);
    });
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Small change" });
    await task.understand();
    await task.confirmIntent({ budget: { additions: 1 } });
    const result = await task.runToCompletion({ autoVerify: false });
    expect(result.diff.files).toHaveLength(0);
    expect(result.review.findings.some((item) => item.ruleId === "intent.no-implementation")).toBe(true);
    await task.discard();
  });

  test("runs team write guards and review inspectors without SDK changes", async () => {
    const root = await fixture("extensions");
    const task = await new PatchPilot({
      adapter: createMockAdapter(implementMinimumPrice),
      dataDirectory: taskData(root),
      writeGuards: [{
        id: "team.catalog-owner",
        evaluate({ path }) { return path === "src/catalog.js" ? { action: "approval", reason: "Catalog owner approval is required." } : { action: "allow" }; },
      }],
      inspectors: [{
        id: "team.api-review",
        inspect() { return [{ id: crypto.randomUUID(), ruleId: "team.api-review", severity: "high", title: "Public signature changed", description: "Review API compatibility.", evidence: ["src/catalog.js"], recommendation: "Request API owner review." }]; },
      }],
    }).createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    const approvals: string[] = [];
    const result = await task.runToCompletion({ autoVerify: false, approvalHandler(request) { approvals.push(request.kind); return { approved: true }; } });
    expect(approvals).toContain("custom-policy");
    expect(result.review.findings.some((item) => item.ruleId === "team.api-review")).toBe(true);
    expect(result.review.readiness).toBe("needs-attention");
    await task.discard();
  });

  test("blocks a final diff that bypassed governed write tools", async () => {
    const root = await fixture("unattributed");
    const adapter = createMockAdapter(async (_tools, input) => {
      const path = join(input.cwd, "src", "catalog.js");
      const current = await readFile(path, "utf8");
      await writeFile(path, current.replace("price <= max", "price < max"), "utf8");
    });
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Change comparison" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    const result = await task.runToCompletion({ autoVerify: false });
    expect(result.review.readiness).toBe("blocked");
    expect(result.review.findings.some((item) => item.ruleId === "governance.unattributed-write")).toBe(true);
    await expect(task.apply()).rejects.toThrow("review is blocked");
    await task.discard();
  });

  test("rejects path traversal before a write reaches the filesystem", async () => {
    const root = await fixture("path-traversal");
    const adapter = createMockAdapter(async (tools) => {
      const output = await tools.get("pp_write_file")!.execute("escape", { path: "../escaped.txt", content: "escaped", reason: "Attempt to leave the worktree." });
      expect(output.isError).toBe(true);
      expect(output.content[0]?.text).toContain("escapes the governed workspace");
    });
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Unsafe write" });
    await task.understand();
    await task.confirmIntent({ allowedFiles: ["**"], verificationCommands: [] });
    const result = await task.runToCompletion({ autoVerify: false });
    expect(result.review.readiness).toBe("blocked");
    await task.discard();
  });

  test("refuses dirty repositories before agent execution", async () => {
    const root = await fixture("dirty-repository");
    await writeFile(join(root, "README.md"), "local user work\n", "utf8");
    const pilot = new PatchPilot({ adapter: createMockAdapter(), dataDirectory: taskData(root) });
    await expect(pilot.createTask({ cwd: root, requirement: "Any change" })).rejects.toThrow("clean Git working tree");
  });

  test("removes the isolated worktree when the agent crashes", async () => {
    const root = await fixture("agent-failure");
    const dataDirectory = taskData(root);
    const adapter = createMockAdapter(async () => { throw new Error("simulated adapter crash"); });
    const task = await new PatchPilot({ adapter, dataDirectory }).createTask({ cwd: root, requirement: "Crash safely" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    await expect(task.runToCompletion({ autoVerify: false })).rejects.toThrow("simulated adapter crash");
    expect((await git(root, "worktree", "list", "--porcelain")).match(/^worktree /gm)).toHaveLength(1);
  });

  test("refuses to apply after new user changes appear in the original repository", async () => {
    const root = await fixture("dirty-before-apply");
    const task = await new PatchPilot({ adapter: createMockAdapter(implementMinimumPrice), dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    const result = await task.runToCompletion({ autoVerify: false });
    const apiFinding = result.review.findings.find((item) => item.ruleId === "api.signature");
    if (apiFinding) task.dismissFinding(apiFinding.id, "Expected API extension for this fixture.");
    expect(result.review.readiness).toBe("ready");
    await writeFile(join(root, "README.md"), "user changed this while the agent ran\n", "utf8");
    await expect(task.apply()).rejects.toThrow("no longer clean");
    await task.discard();
  });
});
