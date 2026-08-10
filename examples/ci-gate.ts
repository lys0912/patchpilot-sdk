import { PatchPilot } from "../src/index.js";
import type { AgentAdapter } from "../src/types.js";

// The CI host supplies its chosen controlled-write adapter. PatchPilot itself
// has no UI and does not care whether this runs in GitHub Actions, Jenkins, or a service.
export async function runGovernedTask(adapter: AgentAdapter, repository: string, requirement: string) {
  const task = await new PatchPilot({ adapter }).createTask({ cwd: repository, requirement });
  const intent = await task.understand();
  if (intent.ambiguities.some((item) => item.blocking)) throw new Error("Human intent confirmation is required before CI execution.");
  await task.confirmIntent();
  const result = await task.runToCompletion({ approvalHandler: () => ({ approved: false, reason: "CI cannot expand scope." }) });
  if (result.review.readiness !== "ready") throw new Error(result.review.markdown);
  return result;
}
