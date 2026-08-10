import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { git } from "../src/process.js";
import type { AdapterSessionInput, AgentAdapter, AgentSession, AgentTool } from "../src/types.js";

export async function createFixture(name: string): Promise<string> {
  const root = resolve(".tmp", `${name}-${crypto.randomUUID()}`);
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await writeFile(join(root, "src", "catalog.js"), [
    "export function inPriceRange(products, max) {",
    "  return products.filter((product) => product.price <= max);",
    "}", "",
  ].join("\n"));
  await writeFile(join(root, "tests", "catalog.test.js"), [
    "import { expect, test } from 'bun:test';",
    "import { inPriceRange } from '../src/catalog.js';",
    "test('keeps products under max', () => {",
    "  expect(inPriceRange([{ price: 2 }, { price: 7 }], 5)).toEqual([{ price: 2 }]);",
    "});", "",
  ].join("\n"));
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module" }, null, 2));
  await writeFile(join(root, "README.md"), "# Catalog\n");
  await git(root, "init");
  await git(root, "config", "user.email", "patchpilot@example.invalid");
  await git(root, "config", "user.name", "PatchPilot Test");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "fixture");
  return root;
}

export async function removeFixture(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

type ExecuteBehavior = (tools: Map<string, AgentTool>, input: AdapterSessionInput) => Promise<void>;

export function createMockAdapter(executeBehavior?: ExecuteBehavior): AgentAdapter {
  return {
    manifest: {
      id: "mock-controlled", name: "Mock controlled adapter", version: "1.0.0", protocolVersion: "1", governanceLevel: "controlled-write",
      capabilities: { streaming: true, steering: true, customTools: true, controlledWrites: true, readOnlyAnalysis: true },
    },
    async detect() { return { available: true, authenticated: true, detail: "test adapter" }; },
    async createSession(input: AdapterSessionInput): Promise<AgentSession> {
      return {
        id: crypto.randomUUID(),
        async run() {
          input.onEvent({ type: "turn.started", data: {} });
          if (input.mode === "understand") return JSON.stringify({
            summary: "Add minimum price filtering while preserving maximum filtering.",
            goals: ["Support an optional minimum price"], nonGoals: ["Do not change product shape"], assumptions: [], ambiguities: [],
            acceptanceCriteria: ["Products below min are excluded", "Existing max behavior stays unchanged"],
            invariants: ["Keep the function name and return shape"],
            likelyFiles: ["src/catalog.js", "tests/catalog.test.js"], repositorySignals: ["Existing filter function and node:test suite"], confidence: 0.96,
          });
          if (input.mode === "execute") await executeBehavior?.(new Map(input.tools.map((tool) => [tool.name, tool])), input);
          if (input.mode === "review") return JSON.stringify({
            summary: "The existing filter now applies the confirmed lower bound before retaining the original upper bound.",
            behaviorBefore: "The filter only enforced the maximum price.",
            behaviorAfter: "The filter enforces an optional minimum and the existing maximum price.",
            executionFlow: ["Caller supplies products, max, and optional min", "The filter keeps prices between min and max", "Focused tests cover the new lower bound"],
            dataFlow: ["min and max flow into the existing Array.filter predicate"],
            unchanged: ["Product objects and output order are unchanged"], reviewerQuestions: ["Should min greater than max intentionally return an empty list?"],
            designChoices: ["Extended the existing predicate instead of adding a new abstraction"],
            risks: [], reviewFocus: ["Confirm the public function signature change"], unverified: [],
            oralBrief: "I extended the existing predicate with an optional lower bound and added one focused test; no unrelated APIs changed.",
          });
          return "done";
        },
        async steer() {}, async abort() {}, async dispose() {},
      };
    },
  };
}

export const implementMinimumPrice: ExecuteBehavior = async (tools) => {
  const sourceResult = await tools.get("pp_edit_file")!.execute("1", {
    path: "src/catalog.js",
    old_text: "export function inPriceRange(products, max) {\n  return products.filter((product) => product.price <= max);\n}",
    new_text: "export function inPriceRange(products, max, min = 0) {\n  return products.filter((product) => product.price >= min && product.price <= max);\n}",
    reason: "Add the confirmed lower bound to the existing predicate.",
  });
  if (sourceResult.isError) throw new Error(sourceResult.content[0]?.text);
  const testResult = await tools.get("pp_edit_file")!.execute("2", {
    path: "tests/catalog.test.js",
    old_text: "});\n",
    new_text: "});\n\ntest('excludes products below min', () => {\n  expect(inPriceRange([{ price: 2 }, { price: 7 }], 10, 5)).toEqual([{ price: 7 }]);\n});\n",
    reason: "Cover the new lower-bound behavior.",
  });
  if (testResult.isError) throw new Error(testResult.content[0]?.text);
};
