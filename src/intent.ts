import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentAdapter, IntentContract } from "./types.js";
import type { RepositorySnapshot } from "./workspace.js";

const SOURCE_PATTERN = /(^|\/)(src|app|lib|packages|test|tests)\//;

function parseJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(candidate);
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizeIntent(value: unknown, requirement: string, repository: RepositorySnapshot): IntentContract {
  const data = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const likely = asStrings(data.likelyFiles).filter((file) => repository.files.includes(file));
  const ambiguities = Array.isArray(data.ambiguities) ? data.ambiguities.flatMap((item, index) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.question !== "string") return [];
    return [{
      id: typeof row.id === "string" ? row.id : `ambiguity-${index + 1}`,
      question: row.question,
      whyItMatters: typeof row.whyItMatters === "string" ? row.whyItMatters : "The answer changes observable behavior.",
      options: asStrings(row.options),
      ...(typeof row.recommended === "string" ? { recommended: row.recommended } : {}),
      blocking: row.blocking === true,
    }];
  }) : [];
  return {
    summary: typeof data.summary === "string" ? data.summary : requirement,
    goals: asStrings(data.goals).length ? asStrings(data.goals) : [requirement],
    nonGoals: asStrings(data.nonGoals),
    assumptions: asStrings(data.assumptions),
    ambiguities,
    acceptanceCriteria: asStrings(data.acceptanceCriteria).length ? asStrings(data.acceptanceCriteria) : [`The requested behavior works: ${requirement}`],
    invariants: asStrings(data.invariants),
    likelyFiles: likely.length ? likely : fallbackFiles(repository),
    repositorySignals: asStrings(data.repositorySignals),
    confidence: typeof data.confidence === "number" ? Math.max(0, Math.min(1, data.confidence)) : 0.5,
  };
}

function fallbackFiles(repository: RepositorySnapshot): string[] {
  const source = repository.files.filter((file) => SOURCE_PATTERN.test(file) && !/node_modules|dist|vendor/.test(file));
  return source.slice(0, 12);
}

export async function understandRequirement(adapter: AgentAdapter, repository: RepositorySnapshot, requirement: string, emit: (type: string, data: Record<string, unknown>, raw?: unknown) => void): Promise<IntentContract> {
  let packageSummary = "";
  const packagePath = join(repository.root, "package.json");
  try { packageSummary = (await readFile(packagePath, "utf8")).slice(0, 8_000); } catch { /* not a Node project */ }
  const session = await adapter.createSession({
    cwd: repository.root,
    mode: "understand",
    tools: [],
    readTools: ["read", "grep", "glob", "find", "ls", "lsp"],
    systemPrompt: [
      "You are PatchPilot's read-only intent analyst.",
      "Inspect the repository before interpreting the request.",
      "Ask only ambiguities that change business-visible behavior; do not ask the user which file to edit.",
      "Prefer existing patterns and minimal scope. Do not modify files or run mutating commands.",
      "Return only one JSON object with keys: summary, goals, nonGoals, assumptions, ambiguities, acceptanceCriteria, invariants, likelyFiles, repositorySignals, confidence.",
      "ambiguities items have: id, question, whyItMatters, options, recommended, blocking.",
    ].join("\n"),
    onEvent: (event) => emit(event.type, event.data, event.raw),
  });
  try {
    const output = await session.run([
      `Repository: ${basename(repository.root)}`,
      `Requirement: ${requirement}`,
      `Tracked files:\n${repository.files.slice(0, 500).join("\n")}`,
      packageSummary ? `package.json:\n${packageSummary}` : "",
      "Explore relevant code, then return the intent JSON.",
    ].filter(Boolean).join("\n\n"));
    return normalizeIntent(parseJson(output), requirement, repository);
  } catch (error) {
    emit("notice", { message: `Agent intent analysis failed; using repository-derived fallback: ${String(error)}` });
    return normalizeIntent({}, requirement, repository);
  } finally {
    await session.dispose();
  }
}
