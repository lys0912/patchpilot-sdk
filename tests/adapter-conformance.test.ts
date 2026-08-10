import { expect, test } from "bun:test";
import { inspectAdapter, validateAdapterManifest } from "../src/adapter-conformance.js";
import { createMockAdapter } from "./helpers.js";

test("accepts an honestly declared controlled-write adapter", async () => {
  const adapter = createMockAdapter();
  expect((await inspectAdapter(adapter)).status.authenticated).toBe(true);
});

test("rejects a controlled adapter that cannot intercept writes", () => {
  const manifest = structuredClone(createMockAdapter().manifest);
  manifest.capabilities.customTools = false;
  expect(() => validateAdapterManifest(manifest)).toThrow("custom tools");
});
