import { afterEach, describe, expect, test } from "bun:test";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PatchPilot } from "../src/index.js";
import type { AdapterSessionInput, AgentAdapter, AgentSession, AgentTool } from "../src/types.js";
import { git } from "../src/process.js";
import { createFixture, createMockAdapter, implementMinimumPrice, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
const dataDirectories: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeFixture(root);
  for (const root of dataDirectories.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(name: string): Promise<string> {
  const root = await createFixture(name);
  fixtures.push(root);
  return root;
}

function taskData(root: string): string {
  const path = join(dirname(root), `${basename(root)}-complete-data`);
  dataDirectories.push(path);
  return path;
}

describe("complete PatchPilot SDK surface", () => {
  test("enforces symbol scope before accepting a governed write", async () => {
    const root = await fixture("symbol-scope");
    const requests: string[] = [];
    const adapter = createMockAdapter(async (tools) => {
      await tools.get("pp_edit_file")!.execute("symbol", {
        path: "src/catalog.js",
        old_text: "export function inPriceRange(products, max) {\n  return products.filter((product) => product.price <= max);\n}",
        new_text: "export function inPriceRange(products, max, min = 0) {\n  return products.filter((product) => product.price >= min && product.price <= max);\n}",
        reason: "Attempt the requested symbol change.",
      });
    });
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) })
      .createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ allowedSymbols: ["someOtherFunction"], verificationCommands: [] });
    const result = await task.runToCompletion({
      autoVerify: false,
      approvalHandler(request) { requests.push(request.kind); return { approved: false, reason: "Symbol owner rejected expansion." }; },
    });
    expect(requests).toContain("symbol");
    expect(result.diff.files).toHaveLength(0);
    expect(result.review.findings.some((item) => item.ruleId === "intent.no-implementation")).toBe(true);
    await task.discard();
  });

  test("supports custom governed tools without losing write attribution", async () => {
    const root = await fixture("custom-tool");
    const adapter = createMockAdapter(async (tools) => {
      const output = await tools.get("team_update_readme")!.execute("custom", { title: "Governed Catalog" });
      if (output.isError) throw new Error(output.content[0]?.text);
    });
    const pilot = new PatchPilot({ adapter, dataDirectory: taskData(root) });
    pilot.registerTool({
      name: "team_update_readme",
      label: "Update README title",
      description: "A team tool that uses PatchPilot's governed mutation context.",
      parameters: {},
      async execute(_id, params: { title: string }, context) {
        const diff = await context.editFile("README.md", "# Catalog", `# ${params.title}`, "Update the requested README title.");
        return { content: [{ type: "text", text: "Updated README." }], details: { diff } };
      },
    });
    const task = await pilot.createTask({ cwd: root, requirement: "Rename the README title" });
    await task.understand();
    await task.confirmIntent({ allowedFiles: ["README.md"], verificationCommands: [] });
    const result = await task.runToCompletion({ autoVerify: false });
    expect(result.diff.files.map((file) => file.path)).toEqual(["README.md"]);
    expect(result.review.findings.some((item) => item.ruleId === "governance.unattributed-write")).toBe(false);
    await task.discard();
  });

  test("continues the same governed session, resolves findings, and reverts one file", async () => {
    const root = await fixture("follow-up");
    const adapter = createStatefulAdapter();
    const task = await new PatchPilot({ adapter, dataDirectory: taskData(root) }).createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    const initial = await task.runToCompletion({ autoVerify: false });
    expect(initial.diff.patch).toContain("min = 0");
    await task.abort("Pause for host review.");
    expect(task.phase).toBe("aborted");
    const revised = await task.followUp("Use a minimum default of 1 instead.", { autoVerify: false });
    expect(revised.diff.patch).toContain("min = 1");
    const minimized = await task.minimize({ autoVerify: false });
    expect(minimized.diff.patch).toContain("min = 1");
    const apiFinding = minimized.review.findings.find((item) => item.ruleId === "api.signature");
    expect(apiFinding).toBeDefined();
    task.dismissFinding(apiFinding!.id, "The requirement explicitly approves extending this API.");
    expect(minimized.review.findings.find((item) => item.id === apiFinding!.id)?.status).toBe("dismissed");
    const reverted = await task.revertFile("src/catalog.js");
    expect(reverted.diff.files).toHaveLength(0);
    expect(reverted.review.findings.some((item) => item.ruleId === "intent.no-implementation")).toBe(true);
    await task.discard();
  });

  test("persists task state and immutable audit events for recovery", async () => {
    const root = await fixture("persistence");
    const dataDirectory = taskData(root);
    const pilot = new PatchPilot({ adapter: createMockAdapter(implementMinimumPrice), dataDirectory });
    const task = await pilot.createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: [] });
    await task.runToCompletion({ autoVerify: false });

    const replacement = new PatchPilot({ adapter: createMockAdapter(), dataDirectory });
    expect(replacement.listTasks().map((item) => item.id)).toContain(task.id);
    const restored = await replacement.loadTask(task.id);
    expect(restored.phase).toBe("reviewed");
    expect(restored.result?.diff.files.length).toBe(2);
    expect(replacement.getAuditLog(task.id).some((event) => event.type === "review.completed")).toBe(true);
    await restored.discard();
  });

  test("inspects working, untracked, and staged changes without an agent", async () => {
    const root = await fixture("static-inspect");
    const source = await readFile(join(root, "src", "catalog.js"), "utf8");
    await writeFile(join(root, "src", "catalog.js"), source.replace("products, max", "products, maximum"), "utf8");
    await writeFile(join(root, "src", "extra.js"), "export const unusedHelper = () => 1;\n", "utf8");
    const pilot = new PatchPilot({ dataDirectory: taskData(root) });
    const working = await pilot.inspect({ cwd: root, requirement: "Rename max" });
    expect(working.diff.files.map((file) => file.path)).toContain("src/extra.js");
    expect(working.review.metrics.changedSymbols).toBeGreaterThan(0);
    expect(working.review.findings.some((item) => item.ruleId === "api.signature")).toBe(true);
    expect(working.review.findings.some((item) => item.ruleId === "abstraction.unused")).toBe(true);
    expect(working.review.markdown).toContain("Behavior before / after");

    await git(root, "add", "src/catalog.js");
    const staged = await pilot.inspect({ cwd: root, requirement: "Rename max", staged: true });
    expect(staged.diff.files.map((file) => file.path)).toEqual(["src/catalog.js"]);
  });

  test("does not follow an untracked symlink outside the repository", async () => {
    const root = await fixture("symlink-inspect");
    const outside = join(dirname(root), `${basename(root)}-outside-secret.txt`);
    dataDirectories.push(outside);
    await writeFile(outside, "must-not-enter-the-patch\n", "utf8");
    try {
      await symlink(outside, join(root, "src", "outside-link.txt"), "file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return;
      throw error;
    }

    const result = await new PatchPilot({ dataDirectory: taskData(root) }).inspect({ cwd: root, requirement: "Inspect the link" });
    expect(result.diff.files.map((file) => file.path)).toContain("src/outside-link.txt");
    expect(result.diff.patch).toContain(outside);
    expect(result.diff.patch).not.toContain("must-not-enter-the-patch");
  });
});

function createStatefulAdapter(): AgentAdapter {
  return {
    manifest: {
      id: "stateful", name: "Stateful test adapter", version: "1", protocolVersion: "1", governanceLevel: "controlled-write",
      capabilities: { streaming: true, steering: true, customTools: true, controlledWrites: true, readOnlyAnalysis: true },
    },
    async detect() { return { available: true, authenticated: true, detail: "test" }; },
    async createSession(input: AdapterSessionInput): Promise<AgentSession> {
      let executeTurns = 0;
      return {
        id: crypto.randomUUID(),
        async run() {
          if (input.mode === "understand") return JSON.stringify({
            summary: "Support minimum price", goals: ["Add minimum"], nonGoals: [], assumptions: [], ambiguities: [],
            acceptanceCriteria: ["Minimum is enforced"], invariants: [], likelyFiles: ["src/catalog.js"], repositorySignals: [], confidence: 1,
          });
          if (input.mode === "review") return JSON.stringify({ summary: "Price range updated", executionFlow: [], dataFlow: [], unchanged: [], reviewerQuestions: [], oralBrief: "Price range updated." });
          const tools = new Map<string, AgentTool>(input.tools.map((tool) => [tool.name, tool]));
          executeTurns += 1;
          if (executeTurns === 1) {
            await tools.get("pp_edit_file")!.execute("initial", {
              path: "src/catalog.js",
              old_text: "export function inPriceRange(products, max) {\n  return products.filter((product) => product.price <= max);\n}",
              new_text: "export function inPriceRange(products, max, min = 0) {\n  return products.filter((product) => product.price >= min && product.price <= max);\n}",
              reason: "Add the requested minimum price.",
            });
          } else {
            await tools.get("pp_edit_file")!.execute("follow-up", {
              path: "src/catalog.js", old_text: "min = 0", new_text: "min = 1", reason: "Apply the host's follow-up default.",
            });
          }
          return "done";
        },
        async steer() {}, async abort() {}, async dispose() {},
      };
    },
  };
}
