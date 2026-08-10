import { expect, test } from "bun:test";
import { runVerification } from "../src/verification.js";

test("rejects shell operators instead of invoking a shell", async () => {
  await expect(runVerification(process.cwd(), "git status && whoami", "injection attempt")).rejects.toThrow("Shell operators are not allowed");
});

test("records when verification ran without system isolation", async () => {
  const evidence = await runVerification(process.cwd(), "git --version", "host verification");
  expect(evidence.exitCode).toBe(0);
  expect(evidence.isolation).toEqual({
    sandboxed: false,
    provider: "host-process",
    network: "host",
    detail: "No verification sandbox was configured.",
  });
});
