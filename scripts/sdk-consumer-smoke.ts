import { PatchPilot, validateAdapterManifest } from "../dist/index.js";
import { createOmpAdapter } from "../dist/omp.js";

const adapter = createOmpAdapter();
validateAdapterManifest(adapter.manifest);
const pilot = new PatchPilot({ adapter });

if (!(pilot instanceof PatchPilot)) throw new Error("Built package entry point is not consumable.");
console.log(JSON.stringify({ passed: true, package: "@patchpilot/sdk", adapter: adapter.manifest.id, exports: ["PatchPilot", "validateAdapterManifest", "createOmpAdapter"] }));
