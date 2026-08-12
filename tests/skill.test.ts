import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runCommand } from "../src/process.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("official PatchPilot skill", () => {
  test("contains finished discoverable metadata", async () => {
    const skill = await readFile(".agents/skills/patchpilot-governed-change/SKILL.md", "utf8");
    const metadata = await readFile(".agents/skills/patchpilot-governed-change/agents/openai.yaml", "utf8");

    expect(skill).toStartWith("---\nname: patchpilot-governed-change\n");
    expect(skill).not.toContain("TODO");
    expect(skill).toContain("Never copy, clone, mirror, or reinitialize");
    expect(skill).toContain("only `patchpilot apply` may promote");
    expect(metadata).toContain("$patchpilot-governed-change");
  });

  test("accepts a narrow contract and rejects a policy-bypassing contract", async () => {
    const root = resolve(".tmp", `skill-contract-${crypto.randomUUID()}`);
    roots.push(root);
    await mkdir(root, { recursive: true });
    const valid = resolve(root, "valid.json");
    const invalid = resolve(root, "invalid.json");
    await writeFile(valid, JSON.stringify({
      requirement: "Add optional minimum-price filtering",
      allowedFiles: ["src/catalog/**", "tests/catalog/**"],
      allowedSymbols: ["filterProducts"],
      protectedFiles: [".env*", ".git/**", "**/*lock*"],
      mustNotChange: ["Keep result ordering"],
      budget: { files: 3, additions: 80, deletions: 20 },
      verificationCommands: ["bun test tests/catalog.test.ts"],
      approvedFiles: [],
      approvedSymbols: [],
    }));
    await writeFile(invalid, JSON.stringify({
      allowedFiles: ["**/*"],
      protectedFiles: [],
      mustNotChange: [],
      budget: { files: 0, additions: 10, deletions: -1 },
      verificationCommands: ["bun test && whoami"],
      approvedFiles: ["src/secret.ts"],
    }));
    const script = resolve(".agents/skills/patchpilot-governed-change/scripts/validate-contract.mjs");

    const accepted = await runCommand(process.execPath, [script, valid], process.cwd());
    const rejected = await runCommand(process.execPath, [script, invalid], process.cwd());

    expect(accepted.exitCode).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({ valid: true, allowedFiles: 2, invariants: 1 });
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("allowedFiles is too broad");
    expect(rejected.stderr).toContain("shell operator");
  });
});
