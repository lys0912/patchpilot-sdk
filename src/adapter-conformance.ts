import type { AdapterManifest, AgentAdapter } from "./types.js";

export function validateAdapterManifest(manifest: AdapterManifest): void {
  if (!manifest.id || !/^[a-z0-9][a-z0-9._-]*$/.test(manifest.id)) throw new Error("Adapter manifest id must be stable and URL-safe.");
  if (manifest.protocolVersion !== "1") throw new Error(`Unsupported adapter protocol: ${manifest.protocolVersion}`);
  if (manifest.governanceLevel === "controlled-write" && (!manifest.capabilities.customTools || !manifest.capabilities.controlledWrites)) {
    throw new Error("A controlled-write adapter must support custom tools and controlledWrites.");
  }
  if (manifest.capabilities.controlledWrites && manifest.governanceLevel !== "controlled-write") {
    throw new Error("controlledWrites capability requires controlled-write governance level.");
  }
}

export async function inspectAdapter(adapter: AgentAdapter) {
  validateAdapterManifest(adapter.manifest);
  const status = await adapter.detect();
  return { manifest: adapter.manifest, status };
}
