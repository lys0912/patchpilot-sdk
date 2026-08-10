import { expect, test } from "bun:test";
import { runVerification } from "../src/verification.js";

test("rejects shell operators instead of invoking a shell", async () => {
  await expect(runVerification(process.cwd(), "git status && whoami", "injection attempt")).rejects.toThrow("Shell operators are not allowed");
});
