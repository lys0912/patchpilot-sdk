import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type } from "arktype";
import { budgetViolation, evaluatePath } from "./policy.js";
import { runVerification } from "./verification.js";
import type { IsolatedWorkspace } from "./workspace.js";
import type { AgentTool, ApprovalDecision, ApprovalRequest, ChangeContract, VerificationEvidence, WriteGuard } from "./types.js";

export interface ToolRuntime {
  workspace: IsolatedWorkspace;
  contract: ChangeContract;
  changes: Map<string, string>;
  verification: VerificationEvidence[];
  writeGuards: WriteGuard[];
  emit(type: string, data: Record<string, unknown>): void;
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

const editParameters = type({ path: "string", old_text: "string", new_text: "string", reason: "string" });
const writeParameters = type({ path: "string", content: "string", reason: "string" });
const deleteParameters = type({ path: "string", reason: "string" });
const verifyParameters = type({ command: "string", reason: "string" });
const emptyParameters = type({});

function result(text: string, details: Record<string, unknown> = {}, isError = false) {
  return { content: [{ type: "text" as const, text }], details, isError };
}

async function authorize(runtime: ToolRuntime, path: string, reason: string): Promise<{ absolute: string; relative: string }> {
  const target = runtime.workspace.resolveInside(path);
  await runtime.workspace.assertNoSymlinkEscape(target.absolute);
  runtime.emit("change.proposed", { path: target.relative, reason });
  const decision = evaluatePath(target.relative, runtime.contract);
  if (!decision.allowed) {
    const request: ApprovalRequest = {
      id: crypto.randomUUID(),
      kind: decision.protected ? "protected-file" : "scope",
      target: target.relative,
      reason,
      policyReason: decision.reason,
      createdAt: new Date().toISOString(),
    };
    runtime.emit("approval.requested", { request });
    const approval = await runtime.requestApproval(request);
    runtime.emit("approval.resolved", { request, decision: approval });
    if (!approval.approved) {
      runtime.emit("policy.blocked", { path: target.relative, reason: approval.reason ?? decision.reason });
      throw new Error(`PatchPilot denied the write to ${target.relative}: ${approval.reason ?? decision.reason}`);
    }
    if (!runtime.contract.approvedFiles.includes(target.relative)) runtime.contract.approvedFiles.push(target.relative);
  }
  for (const guard of runtime.writeGuards) {
    const result = await guard.evaluate({ path: target.relative, reason, contract: runtime.contract });
    if (result.action === "allow") continue;
    if (result.action === "deny") {
      runtime.emit("policy.blocked", { path: target.relative, ruleId: guard.id, reason: result.reason });
      throw new Error(`PatchPilot guard ${guard.id} denied ${target.relative}: ${result.reason}`);
    }
    const customRequest: ApprovalRequest = {
      id: crypto.randomUUID(), kind: "custom-policy", target: target.relative, reason,
      policyReason: `${guard.id}: ${result.reason}`, createdAt: new Date().toISOString(),
    };
    runtime.emit("approval.requested", { request: customRequest });
    const customApproval = await runtime.requestApproval(customRequest);
    runtime.emit("approval.resolved", { request: customRequest, decision: customApproval });
    if (!customApproval.approved) throw new Error(`PatchPilot guard ${guard.id} approval was denied for ${target.relative}.`);
  }
  return target;
}

async function mutate(runtime: ToolRuntime, path: string, reason: string, operation: () => Promise<void>) {
  const target = await authorize(runtime, path, reason);
  const existed = await runtime.workspace.exists(target.absolute);
  const previous = existed ? await readFile(target.absolute) : Buffer.alloc(0);
  try {
    await operation();
    const diff = await runtime.workspace.snapshot();
    const violation = budgetViolation(diff, runtime.contract);
    if (violation) throw new Error(violation);
    runtime.changes.set(target.relative, reason);
    runtime.emit("change.applied", { path: target.relative, reason, diff });
    return diff;
  } catch (error) {
    await runtime.workspace.restoreFile(target.relative, existed, previous);
    runtime.emit("policy.blocked", { path: target.relative, reason: String(error) });
    throw new Error(`PatchPilot rolled back ${target.relative}: ${String(error)}`);
  }
}

export function createGovernedTools(runtime: ToolRuntime): AgentTool[] {
  const edit: AgentTool<{ path: string; old_text: string; new_text: string; reason: string }> = {
    name: "pp_edit_file",
    label: "Edit governed file",
    description: "Replace exactly one text segment after PatchPilot scope validation. Prefer this for minimal changes.",
    parameters: editParameters,
    strict: true,
    async execute(_id, params) {
      try {
        const target = runtime.workspace.resolveInside(params.path);
        const diff = await mutate(runtime, params.path, params.reason, async () => {
          const current = await readFile(target.absolute, "utf8");
          const newline = current.includes("\r\n") ? "\r\n" : "\n";
          const comparable = current.replaceAll("\r\n", "\n");
          const oldText = params.old_text.replaceAll("\r\n", "\n");
          const newText = params.new_text.replaceAll("\r\n", "\n");
          const first = comparable.indexOf(oldText);
          if (first < 0) throw new Error(`Text to replace was not found in ${target.relative}.`);
          if (first !== comparable.lastIndexOf(oldText)) throw new Error(`Text appears more than once in ${target.relative}; the edit is ambiguous.`);
          const next = comparable.slice(0, first) + newText + comparable.slice(first + oldText.length);
          await writeFile(target.absolute, newline === "\r\n" ? next.replaceAll("\n", "\r\n") : next, "utf8");
        });
        return result(`Edited ${target.relative}.`, { diff });
      } catch (error) { return result(String(error), { blocked: true }, true); }
    },
  };

  const write: AgentTool<{ path: string; content: string; reason: string }> = {
    name: "pp_write_file",
    label: "Write governed file",
    description: "Create or replace one file after PatchPilot scope and change-budget validation.",
    parameters: writeParameters,
    strict: true,
    async execute(_id, params) {
      try {
        const target = runtime.workspace.resolveInside(params.path);
        const diff = await mutate(runtime, params.path, params.reason, async () => {
          await mkdir(dirname(target.absolute), { recursive: true });
          await writeFile(target.absolute, params.content, "utf8");
        });
        return result(`Wrote ${target.relative}.`, { diff });
      } catch (error) { return result(String(error), { blocked: true }, true); }
    },
  };

  const remove: AgentTool<{ path: string; reason: string }> = {
    name: "pp_delete_file",
    label: "Delete governed file",
    description: "Delete one file after PatchPilot scope and change-budget validation.",
    parameters: deleteParameters,
    strict: true,
    async execute(_id, params) {
      try {
        const target = runtime.workspace.resolveInside(params.path);
        const diff = await mutate(runtime, params.path, params.reason, async () => rm(target.absolute, { force: false }));
        return result(`Deleted ${target.relative}.`, { diff });
      } catch (error) { return result(String(error), { blocked: true }, true); }
    },
  };

  const verify: AgentTool<{ command: string; reason: string }> = {
    name: "pp_run_verification",
    label: "Run approved verification",
    description: "Run one command from the confirmed verification allowlist without a shell.",
    parameters: verifyParameters,
    strict: true,
    async execute(_id, params, onUpdate, _context, signal) {
      if (!runtime.contract.verificationCommands.includes(params.command)) {
        runtime.emit("policy.blocked", { command: params.command, reason: "Command is not in the contract allowlist." });
        return result(`PatchPilot denied command: ${params.command}`, { blocked: true }, true);
      }
      runtime.emit("verification.started", { command: params.command, reason: params.reason });
      const evidence = await runVerification(runtime.workspace.path, params.command, params.reason, signal);
      const existing = runtime.verification.findIndex((item) => item.command === evidence.command);
      if (existing >= 0) runtime.verification.splice(existing, 1, evidence); else runtime.verification.push(evidence);
      runtime.emit("verification.completed", { evidence });
      const output = result(`${evidence.exitCode === 0 ? "Passed" : "Failed"}: ${params.command}\n${evidence.output}`, { evidence }, evidence.exitCode !== 0);
      onUpdate?.(output);
      return output;
    },
  };

  const diff: AgentTool<Record<string, never>> = {
    name: "pp_read_diff",
    label: "Read governed diff",
    description: "Read the current isolated diff and its size.",
    parameters: emptyParameters,
    strict: true,
    async execute() {
      const snapshot = await runtime.workspace.snapshot();
      return result(snapshot.patch.slice(-40_000), { diff: snapshot });
    },
  };
  return [edit, write, remove, verify, diff];
}
