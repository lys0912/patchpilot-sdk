import type { AgentAdapter, ChangeContract, DiffSnapshot, Finding, PatchInspector, ReviewReport, VerificationEvidence } from "./types.js";
import { deterministicFindings } from "./policy.js";

function extractJson(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed: unknown = JSON.parse(candidate);
  return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function calculateReadiness(findings: Finding[], verification: VerificationEvidence[]) {
  const failed = verification.some((item) => item.exitCode !== 0);
  const blocker = findings.some((item) => item.severity === "blocker");
  const high = findings.some((item) => item.severity === "high");
  const deductions = findings.reduce((sum, item) => sum + ({ blocker: 40, high: 20, medium: 8, low: 3, info: 0 }[item.severity]), 0) + (failed ? 35 : 0);
  return {
    readiness: blocker || failed ? "blocked" as const : high || findings.some((item) => item.severity === "medium") ? "needs-attention" as const : "ready" as const,
    score: Math.max(0, 100 - deductions),
  };
}

export async function createReview(input: {
  adapter: AgentAdapter;
  cwd: string;
  requirement: string;
  contract: ChangeContract;
  diff: DiffSnapshot;
  changes: Map<string, string>;
  verification: VerificationEvidence[];
  inspectors: PatchInspector[];
  emit(type: string, data: Record<string, unknown>, raw?: unknown): void;
}): Promise<ReviewReport> {
  const findings = deterministicFindings(input.diff, input.contract);
  for (const inspector of input.inspectors) {
    const produced = await inspector.inspect({ requirement: input.requirement, contract: input.contract, diff: input.diff, verification: input.verification });
    findings.push(...produced.map((item) => ({ ...item, ruleId: item.ruleId || inspector.id })));
  }
  const unattributed = input.diff.files.filter((file) => !input.changes.has(file.path));
  if (unattributed.length) {
    findings.push({
      id: crypto.randomUUID(), ruleId: "governance.unattributed-write", severity: "blocker",
      title: "A file change bypassed governed write tools",
      description: "The final diff contains files with no PatchPilot write evidence.",
      evidence: unattributed.map((file) => file.path),
      recommendation: "Reject the patch and fix the adapter tool allowlist before rerunning the agent.",
    });
  }
  for (const evidence of input.verification.filter((item) => item.exitCode !== 0)) {
    findings.push({
      id: crypto.randomUUID(), ruleId: "verification.failed", severity: "blocker",
      title: "Verification failed", description: `${evidence.command} exited with ${evidence.exitCode}.`,
      evidence: [evidence.output.slice(-2_000)], recommendation: "Fix the implementation and rerun the failing verification.",
    });
  }
  let narrative: Record<string, unknown> = {};
  const session = await input.adapter.createSession({
    cwd: input.cwd,
    mode: "review",
    tools: [],
    readTools: ["read", "grep", "glob", "find", "ls", "lsp"],
    systemPrompt: [
      "You are an independent code-change reviewer. You did not implement this patch.",
      "Use the repository and actual diff as evidence. Explain behavior and data flow, not a file-by-file paraphrase.",
      "Do not invent tests or claims. Identify unverified behavior and likely unnecessary complexity.",
      "Return only JSON: summary, executionFlow (string[]), unchanged (string[]), reviewerQuestions (string[]), oralBrief.",
    ].join("\n"),
    onEvent: (event) => input.emit(event.type, event.data, event.raw),
  });
  try {
    const output = await session.run([
      `Requirement: ${input.requirement}`,
      `Contract: ${JSON.stringify(input.contract)}`,
      `Verification: ${JSON.stringify(input.verification)}`,
      `Diff:\n${input.diff.patch.slice(-60_000)}`,
    ].join("\n\n"));
    narrative = extractJson(output);
  } catch (error) {
    input.emit("notice", { message: `Independent narrative review fell back to deterministic evidence: ${String(error)}` });
  } finally {
    await session.dispose();
  }
  const status = calculateReadiness(findings, input.verification);
  const changedFiles = input.diff.files.map((file) => ({ path: file.path, reason: input.changes.get(file.path) ?? "Changed by the coding agent for the confirmed requirement." }));
  const summary = typeof narrative.summary === "string"
    ? narrative.summary
    : `${input.diff.files.length} files changed (+${input.diff.additions}/-${input.diff.deletions}) for: ${input.requirement}`;
  const executionFlow = strings(narrative.executionFlow).length
    ? strings(narrative.executionFlow)
    : changedFiles.map((file) => `${file.path}: ${file.reason}`);
  const unchanged = strings(narrative.unchanged).length ? strings(narrative.unchanged) : input.contract.mustNotChange;
  const reviewerQuestions = strings(narrative.reviewerQuestions);
  const oralBrief = typeof narrative.oralBrief === "string" ? narrative.oralBrief : summary;
  const report: ReviewReport = {
    ...status, summary, executionFlow, changedFiles, unchanged, findings,
    verification: input.verification, reviewerQuestions, oralBrief, markdown: "",
  };
  report.markdown = renderMarkdown(report, input.requirement, input.diff);
  return report;
}

function renderMarkdown(report: ReviewReport, requirement: string, diff: DiffSnapshot): string {
  const lines = [
    "# PatchPilot Change Report", "", "## Requirement", "", requirement, "",
    "## Readiness", "", `**${report.readiness} · ${report.score}/100**`, "", report.summary, "",
    "## Execution flow", "", ...report.executionFlow.map((item) => `- ${item}`), "",
    "## Changed files", "", ...report.changedFiles.map((item) => `- \`${item.path}\` — ${item.reason}`), "",
    "## Confirmed unchanged", "", ...(report.unchanged.length ? report.unchanged.map((item) => `- ${item}`) : ["- No explicit invariants were recorded."]), "",
    "## Findings", "", ...(report.findings.length ? report.findings.map((item) => `- **${item.severity} · ${item.ruleId}** — ${item.title}: ${item.recommendation}`) : ["- No policy findings."]), "",
    "## Verification", "", ...(report.verification.length ? report.verification.map((item) => `- ${item.exitCode === 0 ? "PASS" : "FAIL"} \`${item.command}\` (${item.durationMs}ms)`) : ["- No verification evidence."]), "",
    "## Diff size", "", `${diff.files.length} files, +${diff.additions}/-${diff.deletions}`, "",
    "## CR oral brief", "", report.oralBrief, "",
  ];
  return lines.join("\n");
}
