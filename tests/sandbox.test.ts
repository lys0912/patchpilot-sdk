import { afterEach, describe, expect, test } from "bun:test";
import { PatchPilot } from "../src/patchpilot.js";
import { DockerVerificationSandbox } from "../src/sandbox.js";
import { runVerification } from "../src/verification.js";
import type { SandboxCommandRunner } from "../src/sandbox.js";
import type { VerificationSandbox } from "../src/types.js";
import { createFixture, createMockAdapter, implementMinimumPrice, removeFixture } from "./helpers.js";

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeFixture(root);
});

describe("Docker verification sandbox", () => {
  test("uses a read-only input mount and an ephemeral writable volume", async () => {
    const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
    const runner: SandboxCommandRunner = async (command, args, cwd) => {
      calls.push({ command, args, cwd });
      if (args[0] === "version") return { exitCode: 0, stdout: "27.5.1\n", stderr: "" };
      if (args[0] === "image") return { exitCode: 0, stdout: "sha256:abc123\n", stderr: "" };
      return { exitCode: 0, stdout: "tests passed\n", stderr: "" };
    };
    const sandbox = new DockerVerificationSandbox({ image: "oven/bun:1.3.14", runner });

    const result = await sandbox.run({ cwd: process.cwd(), executable: process.execPath, args: ["test"] });
    const invocation = calls.find((call) => call.args[0] === "run");

    expect(invocation).toBeDefined();
    expect(invocation!.args).toContain("none");
    expect(invocation!.args).toContain("--read-only");
    expect(invocation!.args).toContain("ALL");
    expect(invocation!.args).toContain("no-new-privileges:true");
    expect(invocation!.args).toContain("type=bind,src=" + process.cwd() + ",dst=/input,readonly");
    expect(invocation!.args).toContain("type=volume,dst=/workspace,volume-nocopy");
    expect(invocation!.args).not.toContain("type=bind,src=" + process.cwd() + ",dst=/workspace,rw");
    expect(invocation!.args).toContain("cp -a /input/. /workspace/ && exec \"$@\"");
    expect(invocation!.args).toContain("sha256:abc123");
    expect(result.isolation).toMatchObject({ sandboxed: true, provider: "docker", network: "none", image: "sha256:abc123" });
  });

  test("rejects mutable images when digest pinning is required", async () => {
    let called = false;
    const sandbox = new DockerVerificationSandbox({
      image: "oven/bun:latest",
      requireImageDigest: true,
      runner: async () => { called = true; return { exitCode: 0, stdout: "", stderr: "" }; },
    });

    const status = await sandbox.detect();

    expect(status.available).toBe(false);
    expect(status.detail).toContain("pinned by sha256 digest");
    expect(called).toBe(false);
  });

  test("does not inherit arbitrary host environment variables", async () => {
    let runArgs: string[] = [];
    const sandbox = new DockerVerificationSandbox({
      image: "test@sha256:" + "a".repeat(64),
      environment: { PATCHPILOT_TEST: "yes" },
      runner: async (_command, args) => {
        if (args[0] === "version") return { exitCode: 0, stdout: "27\n", stderr: "" };
        if (args[0] === "image") return { exitCode: 0, stdout: "sha256:def456\n", stderr: "" };
        runArgs = args;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    await sandbox.run({ cwd: process.cwd(), executable: "bun", args: ["test"] });

    const environments = runArgs.flatMap((arg, index) => arg === "--env" ? [runArgs[index + 1]] : []);
    expect(environments).toEqual(["CI=1", "HOME=/tmp", "TMPDIR=/tmp", "PATCHPILOT_TEST=yes"]);
  });
});

describe("verification fail-closed behavior", () => {
  const unavailable: VerificationSandbox = {
    id: "unavailable-test",
    async detect() { return { available: false, provider: this.id, detail: "runtime not installed" }; },
    async run() { throw new Error("must not run"); },
  };

  test("refuses host execution when sandboxing is required", async () => {
    await expect(runVerification(process.cwd(), "definitely-not-a-real-command", "secure verification", {
      sandbox: unavailable,
      requireSandbox: true,
    })).rejects.toThrow("sandbox is required but unavailable");
  });

  test("refuses host execution when no required provider is configured", async () => {
    await expect(runVerification(process.cwd(), "definitely-not-a-real-command", "secure verification", {
      requireSandbox: true,
    })).rejects.toThrow("no sandbox provider was configured");
  });

  test("never retries on the host after a sandbox start failure", async () => {
    const failing: VerificationSandbox = {
      id: "failing-test",
      async detect() { return { available: true, provider: this.id, detail: "ready" }; },
      async run() { throw new Error("container start failed"); },
    };

    await expect(runVerification(process.cwd(), "definitely-not-a-real-command", "sandbox failure", {
      sandbox: failing,
      requireSandbox: false,
    })).rejects.toThrow("container start failed");
  });

  test("labels an explicitly allowed host fallback", async () => {
    const evidence = await runVerification(process.cwd(), "git --version", "developer fallback", {
      sandbox: unavailable,
      requireSandbox: false,
    });

    expect(evidence.exitCode).toBe(0);
    expect(evidence.isolation).toMatchObject({ sandboxed: false, provider: "host-process", network: "host" });
    expect(evidence.isolation.detail).toContain("host fallback");
  });

  test("routes automatic task verification through the configured sandbox", async () => {
    const root = await createFixture("sandbox-task");
    fixtures.push(root);
    const executed: string[] = [];
    const sandbox: VerificationSandbox = {
      id: "test-sandbox",
      async detect() { return { available: true, provider: this.id, detail: "isolated test backend" }; },
      async run(input) {
        executed.push([input.executable, ...input.args].join(" "));
        return {
          exitCode: 0,
          stdout: "sandbox verification passed",
          stderr: "",
          isolation: { sandboxed: true, provider: this.id, network: "none", detail: "test isolation" },
        };
      },
    };
    const task = await new PatchPilot({
      adapter: createMockAdapter(implementMinimumPrice),
      verificationSandbox: sandbox,
      requireVerificationSandbox: true,
    }).createTask({ cwd: root, requirement: "Support a minimum price" });
    await task.understand();
    await task.confirmIntent({ verificationCommands: ["bun test tests/catalog.test.js"] });

    const result = await task.runToCompletion();

    expect(executed).toEqual(["bun test tests/catalog.test.js"]);
    expect(result.verification[0]?.isolation).toMatchObject({ sandboxed: true, provider: "test-sandbox", network: "none" });
    await task.discard();
  });
});
