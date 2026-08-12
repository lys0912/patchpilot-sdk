import { expect, test } from "bun:test";
import { deterministicFindings } from "../src/policy.js";
import { analyzeChanges } from "../src/analysis.js";
import type { ChangeContract, DiffSnapshot } from "../src/types.js";

const contract: ChangeContract = {
  requirement: "small feature", allowedFiles: ["src/**", "tests/**"], allowedSymbols: [], protectedFiles: [], mustNotChange: [], approvedFiles: [], approvedSymbols: [],
  budget: { files: 8, additions: 300, deletions: 180 }, verificationCommands: [],
};

test("flags disproportionately expanded tests without blocking the patch", () => {
  const diff: DiffSnapshot = {
    patch: "", additions: 64, deletions: 3,
    files: [
      { path: "src/catalog.ts", status: "modified", additions: 11, deletions: 3 },
      { path: "tests/catalog.test.ts", status: "modified", additions: 53, deletions: 0 },
    ],
  };
  const finding = deterministicFindings(diff, contract).find((item) => item.ruleId === "quality.test-expansion");
  expect(finding?.severity).toBe("low");
  expect(finding?.evidence[0]).toContain("53 test lines");
});

test("does not label ordinary package metadata as a dependency change", () => {
  const diff: DiffSnapshot = {
    patch: [
      "diff --git a/package.json b/package.json",
      "--- a/package.json",
      "+++ b/package.json",
      "@@ -1,5 +1,5 @@",
      " {",
      "-  \"version\": \"0.2.0\",",
      "+  \"version\": \"0.3.0\",",
      "   \"scripts\": {",
      "-    \"test\": \"bun test\"",
      "+    \"test\": \"bun test tests/*.test.ts\"",
      "   }",
    ].join("\n"),
    additions: 2,
    deletions: 2,
    files: [{ path: "package.json", status: "modified", additions: 2, deletions: 2 }],
  };

  expect(deterministicFindings(diff, contract).some((item) => item.ruleId === "dependency.changed")).toBe(false);
});

test("flags lockfiles and dependency-section changes", () => {
  const manifest: DiffSnapshot = {
    patch: [
      "diff --git a/package.json b/package.json",
      "--- a/package.json",
      "+++ b/package.json",
      "@@ -6,3 +6,6 @@",
      "+  \"dependencies\": {",
      "+    \"left-pad\": \"1.3.0\"",
      "+  }",
    ].join("\n"),
    additions: 3,
    deletions: 0,
    files: [{ path: "package.json", status: "modified", additions: 3, deletions: 0 }],
  };
  const lock: DiffSnapshot = {
    patch: "",
    additions: 1,
    deletions: 1,
    files: [{ path: "bun.lock", status: "modified", additions: 1, deletions: 1 }],
  };

  expect(deterministicFindings(manifest, contract).find((item) => item.ruleId === "dependency.changed")?.evidence[0]).toContain("dependency section");
  expect(deterministicFindings(lock, contract).find((item) => item.ruleId === "dependency.changed")?.evidence[0]).toContain("Lockfile bun.lock");
});

test("blocks broad rewrites of existing test fixture literals", () => {
  const diff = {
    patch: [
      "diff --git a/test.js b/test.js",
      "--- a/test.js",
      "+++ b/test.js",
      "@@ -1,4 +1,4 @@",
      "-queue.enqueue('🦄');",
      "-queue.enqueue('🌈');",
      "-expect(queue.dequeue()).toBe('❤️');",
      "+queue.enqueue('a');",
      "+queue.enqueue('b');",
      "+expect(queue.dequeue()).toBe('c');",
    ].join("\n"),
    files: [{ path: "test.js", additions: 3, deletions: 3, status: "modified" as const }],
    additions: 3,
    deletions: 3,
  };

  const findings = deterministicFindings(diff, contract);
  expect(findings.some((item) => item.ruleId === "quality.test-fixture-churn" && item.severity === "high")).toBe(true);
});

test("accepts an API signature explicitly written in the requirement", async () => {
  const before = "export function slugify(value) { return value; }\n";
  const after = "export function slugify(value, maxLength) { return value.slice(0, maxLength); }\n";
  const explicitContract: ChangeContract = {
    ...contract,
    requirement: "Add optional maxLength to slugify(value, maxLength)",
    allowedFiles: ["slugify.js"],
  };
  const result = await analyzeChanges({
    diff: {
      patch: "diff --git a/slugify.js b/slugify.js\n--- a/slugify.js\n+++ b/slugify.js\n",
      files: [{ path: "slugify.js", additions: 1, deletions: 1, status: "modified" }],
      additions: 1,
      deletions: 1,
    },
    contract: explicitContract,
    changes: new Map(),
    verification: [],
    readBefore: async () => before,
    readAfter: async () => after,
  });

  expect(result.findings.some((item) => item.ruleId === "api.signature")).toBe(false);
});
