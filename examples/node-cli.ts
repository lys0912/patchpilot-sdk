import { resolve } from "node:path";
import { PatchPilot, type ApprovalRequest } from "../src/index.js";
import { createOmpAdapter } from "../src/omp.js";

const [repository, ...requirementParts] = process.argv.slice(2);
if (!repository || !requirementParts.length) {
  console.error('Usage: bun examples/node-cli.ts <repository> "<requirement>"');
  process.exit(1);
}

const pilot = new PatchPilot({
  adapter: createOmpAdapter(),
  onEvent(event) {
    if (["change.applied", "policy.blocked", "verification.completed"].includes(event.type)) {
      console.log(`[${event.type}]`, event.data);
    }
  },
});
const task = await pilot.createTask({ cwd: resolve(repository), requirement: requirementParts.join(" ") });
const intent = await task.understand();
console.log("\nIntent contract:\n", JSON.stringify(intent, null, 2));

// A real host should show these business ambiguities to a user. This CLI example
// accepts the analyst's recommended answer to stay non-interactive.
const answers = Object.fromEntries(intent.ambiguities.filter((item) => item.blocking).map((item) => [item.id, item.recommended ?? item.options[0] ?? "Keep existing behavior"]));
await task.confirmIntent({ answers });
const result = await task.runToCompletion({ approvalHandler: approveRelatedSourceOrTests });
console.log("\n", result.review.markdown);
console.log("\nThe original repository is unchanged. Call task.apply() only after review.");

function approveRelatedSourceOrTests(request: ApprovalRequest) {
  const approved = /^(src|app|lib|test|tests)\//.test(request.target);
  return { approved, reason: approved ? "Allowed by this example host." : "Outside this example's source/test policy." };
}
