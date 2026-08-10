import { analyzeChanges } from "./analysis.js";
import type { AgentAdapter, ChangeContract, DiffSnapshot, Finding, PatchInspector, ReviewReport, VerificationEvidence } from "./types.js";

function extractJson(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed: unknown = JSON.parse(candidate);
  return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function recalculateReview(report: ReviewReport): ReviewReport {
  const open = report.findings.filter((item) => (item.status ?? "open") === "open");
  const failed = report.verification.some((item) => item.exitCode !== 0);
  const blocker = open.some((item) => item.severity === "blocker");
  const high = open.some((item) => item.severity === "high");
  const medium = open.some((item) => item.severity === "medium");
  const deductions = open.reduce((sum, item) => sum + ({ blocker: 40, high: 20, medium: 8, low: 3, info: 0 }[item.severity]), 0) + (failed ? 35 : 0);
  report.readiness = blocker || failed ? "blocked" : high || medium ? "needs-attention" : "ready";
  report.score = Math.max(0, 100 - deductions);
  return report;
}

export async function createReview(input: {
  adapter?: AgentAdapter;
  cwd: string;
  requirement: string;
  contract: ChangeContract;
  diff: DiffSnapshot;
  changes: Map<string, string>;
  verification: VerificationEvidence[];
  inspectors: PatchInspector[];
  readBefore(path: string): Promise<string>;
  readAfter(path: string): Promise<string>;
  requireGovernedEvidence?: boolean;
  emit(type: string, data: Record<string, unknown>, raw?: unknown): void;
}): Promise<ReviewReport> {
  const analysis = await analyzeChanges({
    diff: input.diff,
    contract: input.contract,
    changes: input.changes,
    verification: input.verification,
    readBefore: input.readBefore,
    readAfter: input.readAfter,
    ...(input.requireGovernedEvidence === undefined ? {} : { requireGovernedEvidence: input.requireGovernedEvidence }),
  });
  const findings = [...analysis.findings];
  for (const inspector of input.inspectors) {
    const produced = await inspector.inspect({ requirement: input.requirement, contract: input.contract, diff: input.diff, verification: input.verification });
    findings.push(...produced.map((item) => ({
      ...item,
      ruleId: item.ruleId || inspector.id,
      category: item.category ?? "custom" as const,
      confidence: item.confidence ?? 1,
      status: item.status ?? "open" as const,
    })));
  }

  let narrative: Record<string, unknown> = {};
  if (input.adapter) {
    let session: Awaited<ReturnType<AgentAdapter["createSession"]>> | undefined;
    try {
      session = await input.adapter.createSession({
        cwd: input.cwd,
        mode: "review",
        tools: [],
        readTools: ["read", "grep", "glob", "find", "ls", "lsp"],
        systemPrompt: [
          "You are an independent code-change reviewer. You did not implement this patch.",
          "Use the repository, contract, actual diff, policy findings, and verification as evidence.",
          "Explain observable behavior, execution flow, and data flow. Never invent verification.",
          "Return only JSON with: summary, behaviorBefore, behaviorAfter, executionFlow, dataFlow, unchanged, designChoices, risks, reviewFocus, reviewerQuestions, oralBrief, unverified.",
        ].join("\n"),
        onEvent: (event) => input.emit(event.type, event.data, event.raw),
      });
      const output = await session.run([
        `Requirement: ${input.requirement}`,
        `Contract: ${JSON.stringify(input.contract)}`,
        `Verification: ${JSON.stringify(input.verification)}`,
        `Policy findings: ${JSON.stringify(findings)}`,
        `Diff:\n${input.diff.patch.slice(-80_000)}`,
      ].join("\n\n"));
      narrative = extractJson(output);
    } catch (error) {
      input.emit("notice", { message: `Independent narrative review fell back to deterministic evidence: ${String(error)}` });
    } finally {
      await session?.dispose();
    }
  }

  const changedFiles = input.diff.files.map((file) => ({
    path: file.path,
    reason: input.changes.get(file.path) ?? "Changed for the inspected requirement; no governed write reason was supplied.",
  }));
  const summary = typeof narrative.summary === "string"
    ? narrative.summary
    : `${input.diff.files.length} files changed (+${input.diff.additions}/-${input.diff.deletions}) for: ${input.requirement}`;
  const executionFlow = strings(narrative.executionFlow).length ? strings(narrative.executionFlow) : changedFiles.map((file) => `${file.path}: ${file.reason}`);
  const dataFlow = strings(narrative.dataFlow);
  const unchanged = strings(narrative.unchanged).length ? strings(narrative.unchanged) : input.contract.mustNotChange;
  const risks = strings(narrative.risks).length ? strings(narrative.risks) : findings.filter((item) => (item.status ?? "open") === "open").map((item) => item.title);
  const unverified = strings(narrative.unverified).length
    ? strings(narrative.unverified)
    : input.verification.length ? [] : ["No verification command evidence was provided."];
  const report: ReviewReport = {
    readiness: "ready",
    score: 100,
    summary,
    behaviorBefore: typeof narrative.behaviorBefore === "string" ? narrative.behaviorBefore : "The repository behavior before this patch is represented by the base revision.",
    behaviorAfter: typeof narrative.behaviorAfter === "string" ? narrative.behaviorAfter : summary,
    executionFlow,
    dataFlow,
    changedFiles,
    unchanged,
    designChoices: strings(narrative.designChoices),
    risks,
    reviewFocus: strings(narrative.reviewFocus).length ? strings(narrative.reviewFocus) : findings.map((item) => item.recommendation),
    unverified,
    findings,
    verification: input.verification,
    reviewerQuestions: strings(narrative.reviewerQuestions),
    oralBrief: typeof narrative.oralBrief === "string" ? narrative.oralBrief : summary,
    metrics: analysis.metrics,
    generatedAt: new Date().toISOString(),
    markdown: "",
  };
  recalculateReview(report);
  report.markdown = renderReviewMarkdown(report, input.requirement, input.diff);
  return report;
}

export function renderReviewMarkdown(report: ReviewReport, requirement: string, diff: DiffSnapshot): string {
  const activeFindings = report.findings.filter((item) => (item.status ?? "open") === "open");
  const section = (title: string, items: string[], empty: string) => [`## ${title}`, "", ...(items.length ? items.map((item) => `- ${item}`) : [`- ${empty}`]), ""];
  return [
    "# PatchPilot Change Report", "", "## Requirement", "", requirement, "",
    "## Readiness", "", `**${report.readiness} · ${report.score}/100**`, "", report.summary, "",
    "## Behavior before / after", "", `- **Before:** ${report.behaviorBefore}`, `- **After:** ${report.behaviorAfter}`, "",
    ...section("Execution flow", report.executionFlow, "No execution flow was inferred."),
    ...section("Data flow", report.dataFlow, "No distinct data-flow step was inferred."),
    "## Changed files", "", ...report.changedFiles.map((item) => `- \`${item.path}\` — ${item.reason}`), "",
    ...section("Confirmed unchanged", report.unchanged, "No explicit invariants were recorded."),
    ...section("Design choices", report.designChoices, "No separate design choice was recorded."),
    ...section("Risks", report.risks, "No risk was identified."),
    "## Findings", "", ...(activeFindings.length ? activeFindings.map((item) => `- **${item.severity} · ${item.ruleId}** — ${item.title}: ${item.recommendation}`) : ["- No open policy findings."]), "",
    "## Verification", "", ...(report.verification.length ? report.verification.map((item) => `- ${item.exitCode === 0 ? "PASS" : "FAIL"} \`${item.command}\` (${item.durationMs}ms)`) : ["- No verification evidence."]), "",
    ...section("Unverified", report.unverified, "Nothing remains explicitly unverified."),
    ...section("Review focus", report.reviewFocus, "No special review focus."),
    ...section("Suggested reviewer questions", report.reviewerQuestions, "No additional reviewer question."),
    "## Diff size", "", `${diff.files.length} files, +${diff.additions}/-${diff.deletions}`, "",
    "## CR oral brief", "", report.oralBrief, "",
  ].join("\n");
}
