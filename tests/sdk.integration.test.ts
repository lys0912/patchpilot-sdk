import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PatchPilot } from "../src/index.js";
import { createFixture, createMockAdapter, implementMinimumPrice, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeFixture(root);
});

async function fixture(name: string) {
  const root = await createFixture(name);
  fixtures.push(root);
  return root;
}

describe("headless governed task", () => {
  test("understands, controls, verifies, reviews, and applies a patch", async () => {
    const root = await fixture("full-lifecycle");
    const task = await new PatchPilot({ adapter: createMockAdapter(implementMinimumPrice), dataDirectory: join(root, "..", "pilot-data") })
      .createTask({ cwd: root, requirement: "Support a minimum price" });
    const intent = await task.understand();
    expect(intent.likelyFiles).toEqual(["src/catalog.js", "tests/catalog.test.js"]);
    await task.confirmIntent({ verificationCommands: [`"${process.execPath}" test`] });
    const result = await task.runToCompletion();
    expect(result.diff.files.map((file) => file.path)).toEqual(["src/catalog.js", "tests/catalog.test.js"]);
    expect(result.verification[0]?.exitCode).toBe(0);
    expect(result.review.readiness).toBe("ready");
    expect(result.review.executionFlow.length).toBeGreaterThan(1);
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).not.toContain("min = 0");
    await task.apply();
    expect(await readFile(join(root, "src", "catalog.js"), "utf8")).toContain("min = 0");
  });

  test("turns an out-of-scope write into a host approval", async () => {
    const root = await fixture("approval");
    const adapter = createMockAdapter(async (tools) => {
      await tools.get("pp_edit_file")!.execute("scope", { path: "README.md", old_text: "# Catalog", new_text: "# Product Catalog", reason: "Clarify the sample title." });
    });
    const task = await new PatchPilot({ adapter, dataDirectory: join(root, "..", "pilot-data") }).createTask({ cwd: root, requirement: "Clarify title" });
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
    const task = await new PatchPilot({ adapter, dataDirectory: join(root, "..", "pilot-data") }).createTask({ cwd: root, requirement: "Small change" });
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
      dataDirectory: join(root, "..", "pilot-data"),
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
});
