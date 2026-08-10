import { expect, test } from "bun:test";
import { deterministicFindings } from "../src/policy.js";
import type { ChangeContract, DiffSnapshot } from "../src/types.js";

const contract: ChangeContract = {
  requirement: "small feature", allowedFiles: ["src/**", "tests/**"], protectedFiles: [], mustNotChange: [], approvedFiles: [],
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
