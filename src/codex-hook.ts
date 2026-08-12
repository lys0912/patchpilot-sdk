#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { codexHookOutput, evaluatePreToolUse, recordHookDecision, type AgentHookInput } from "./hooks.js";

try {
  const raw = readFileSync(0, "utf8").replace(/^\uFEFF/, "");
  const input = JSON.parse(raw) as AgentHookInput;
  const decision = evaluatePreToolUse(input);
  recordHookDecision(input, decision);
  const output = codexHookOutput(decision);
  if (output) console.log(output);
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.log(codexHookOutput({
    allowed: false,
    reason: `PatchPilot could not evaluate this tool call safely: ${detail}`,
  }));
}
