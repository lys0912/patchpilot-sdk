import ts from "typescript";
import { deterministicFindings } from "./policy.js";
import type { AnalysisMetrics, ChangeContract, DiffSnapshot, Finding, VerificationEvidence } from "./types.js";

const CODE_EXTENSIONS = new Set(["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"]);

interface SymbolInfo {
  name: string;
  kind: string;
  line: number;
  signature: string;
  body: string;
  exported: boolean;
}

export interface SymbolChange {
  name: string;
  kind: string;
  line?: number;
  type: "added" | "removed" | "modified";
  exported: boolean;
}

export interface ChangeAnalysisInput {
  diff: DiffSnapshot;
  contract: ChangeContract;
  changes: ReadonlyMap<string, string>;
  verification: ReadonlyArray<VerificationEvidence>;
  readBefore(path: string): Promise<string>;
  readAfter(path: string): Promise<string>;
  requireGovernedEvidence?: boolean;
}

export interface ChangeAnalysis {
  findings: Finding[];
  metrics: AnalysisMetrics;
}

export async function analyzeChanges(input: ChangeAnalysisInput): Promise<ChangeAnalysis> {
  const findings = deterministicFindings(input.diff, input.contract).map(normalizeFinding);
  let changedSymbolCount = 0;
  let renamedSymbols = 0;
  let newBranches = 0;
  let newAbstractions = 0;

  for (const evidence of input.verification.filter((item) => item.exitCode !== 0)) {
    findings.push(finding(
      "verification.failed", "blocker", "verification", "Verification failed",
      `${evidence.command} exited with ${evidence.exitCode}.`,
      [evidence.output.slice(-2_000) || `exit ${evidence.exitCode}`],
      "Fix the implementation and rerun the failing verification.", undefined, undefined, 1,
    ));
  }

  for (const file of input.diff.files) {
    if (input.requireGovernedEvidence !== false && !input.changes.has(file.path)) {
      findings.push(finding(
        "governance.unattributed-write", "blocker", "attribution", "A file change bypassed governed write tools",
        "The final diff contains a file with no PatchPilot write evidence.", [file.path],
        "Reject the patch and fix the adapter tool allowlist before rerunning the agent.", file.path, undefined, 1,
      ));
    }

    let before = "";
    let after = "";
    try { [before, after] = await Promise.all([input.readBefore(file.path), input.readAfter(file.path)]); } catch { /* binary or unavailable */ }
    if (before.length > 600_000 || after.length > 600_000) continue;

    if (before !== after && before.replace(/\s+/g, "") === after.replace(/\s+/g, "")) {
      findings.push(finding(
        "formatting.only", "low", "formatting", "File contains formatting-only changes",
        `${file.path} has no non-whitespace content change.`, [`+${file.additions}/-${file.deletions}`],
        "Revert formatting unrelated to the requirement.", file.path, undefined, 1,
      ));
    }

    const addedLines = parseAddedLines(input.diff.patch, file.path);
    const defensiveLines = addedLines.filter((item) => /\btry\b|\bcatch\b|\bretry\b|\bfallback\b|\?\?|\?\.[A-Za-z_$]|\bdefault\b|if\s*\(\s*!/i.test(item.text));
    const requirementAllowsDefense = /兜底|容错|重试|异常|错误处理|空值|null|undefined|超时|fallback|retry|invalid|error/i.test(input.contract.requirement);
    if (defensiveLines.length && !requirementAllowsDefense) {
      findings.push(finding(
        "defensive.unrequested", defensiveLines.length >= 3 ? "medium" : "low", "defensive", "Unrequested defensive logic was added",
        `${defensiveLines.length} possible fallback, retry, null guard, or exception branch was added without a matching requirement.`,
        defensiveLines.slice(0, 4).map((item) => item.text.trim()),
        "Remove defensive branches that have no requirement or test evidence.", file.path, defensiveLines[0]?.line, .78,
      ));
    }

    const branches = addedLines.filter((item) => /\b(if|switch|case|catch|for|while)\b|\?.*:/i.test(item.text));
    newBranches += branches.length;
    if (branches.length >= 4) {
      findings.push(finding(
        "complexity.branches", "medium", "complexity", "Many control-flow branches were added",
        `${file.path} adds ${branches.length} control-flow branches.`, branches.slice(0, 4).map((item) => item.text.trim()),
        "Reuse the existing flow or remove special cases that are not required.", file.path, branches[0]?.line, .74,
      ));
    }

    if (!isCodePath(file.path)) continue;
    const beforeSymbols = extractSymbols(before, file.path);
    const afterSymbols = extractSymbols(after, file.path);
    const beforeByName = new Map(beforeSymbols.map((symbol) => [symbolKey(symbol), symbol]));
    const afterByName = new Map(afterSymbols.map((symbol) => [symbolKey(symbol), symbol]));
    const removed = beforeSymbols.filter((symbol) => !afterByName.has(symbolKey(symbol)));
    const added = afterSymbols.filter((symbol) => !beforeByName.has(symbolKey(symbol)));
    const modified = afterSymbols.filter((symbol) => {
      const previous = beforeByName.get(symbolKey(symbol));
      return previous && (previous.signature !== symbol.signature || previous.body !== symbol.body);
    });
    changedSymbolCount += removed.length + added.length + modified.length;

    for (const oldSymbol of removed) {
      const candidate = added
        .filter((symbol) => symbol.kind === oldSymbol.kind)
        .map((symbol) => ({
          symbol,
          similarity: tokenSimilarity(stripDeclaredName(oldSymbol.body, oldSymbol.name), stripDeclaredName(symbol.body, symbol.name)),
          nameSimilarity: identifierSimilarity(oldSymbol.name, symbol.name),
        }))
        .sort((left, right) => right.similarity - left.similarity)[0];
      if (candidate && (candidate.similarity >= .6 || (candidate.similarity >= .35 && candidate.nameSimilarity >= .45))) {
        renamedSymbols += 1;
        findings.push(finding(
          "symbol.rename", oldSymbol.exported ? "high" : "medium", oldSymbol.exported ? "api" : "rename",
          oldSymbol.exported ? "A public symbol may have been renamed" : "A symbol may have been renamed",
          `${oldSymbol.name} appears to have become ${candidate.symbol.name}.`, [`${oldSymbol.name} -> ${candidate.symbol.name}`],
          "Restore the original name unless the contract explicitly requires a rename.", file.path, candidate.symbol.line, .86,
        ));
      } else if (oldSymbol.exported) {
        findings.push(finding(
          "api.removed", "high", "api", "A public symbol was removed",
          `Exported ${oldSymbol.kind} ${oldSymbol.name} no longer exists.`, [oldSymbol.signature],
          "Restore the public symbol or explicitly approve the API break.", file.path, oldSymbol.line, .96,
        ));
      }
    }

    for (const symbol of modified.filter((item) => item.exported)) {
      const previous = beforeByName.get(symbolKey(symbol));
      if (previous && previous.signature !== symbol.signature && !requirementNamesSignature(input.contract.requirement, symbol.name)) {
        findings.push(finding(
          "api.signature", "high", "api", "A public API signature changed",
          `${symbol.name} has a different exported signature.`, [`${previous.signature} -> ${symbol.signature}`],
          "Keep the original signature or record the API change in the contract.", file.path, symbol.line, .97,
        ));
      }
    }

    const allowedSymbols = [...input.contract.allowedSymbols, ...input.contract.approvedSymbols];
    if (allowedSymbols.length) {
      for (const symbol of [...removed, ...added, ...modified]) {
        if (!allowedSymbols.some((pattern) => symbolMatches(symbol.name, pattern))) {
          findings.push(finding(
            "symbol.outside", "blocker", "scope", "A changed symbol is outside the contract",
            `${symbol.kind} ${symbol.name} is not in the approved symbol scope.`, [symbol.name],
            "Revert the symbol change or request explicit symbol approval.", file.path, symbol.line, .94,
          ));
        }
      }
    }

    for (const symbol of added.filter((item) => ["function", "class", "interface", "type"].includes(item.kind))) {
      newAbstractions += 1;
      const references = countIdentifier(after, symbol.name);
      if (references <= 1) {
        findings.push(finding(
          "abstraction.unused", "medium", "abstraction", "A new abstraction has no caller",
          `${symbol.kind} ${symbol.name} appears only ${references} time(s).`, [symbol.signature],
          "Remove the unused abstraction or demonstrate its use in the current requirement.", file.path, symbol.line, .9,
        ));
      }
    }
  }

  return {
    findings: deduplicateFindings(findings),
    metrics: {
      files: input.diff.files.length,
      additions: input.diff.additions,
      deletions: input.diff.deletions,
      changedSymbols: changedSymbolCount,
      renamedSymbols,
      newBranches,
      newAbstractions,
      attributedFiles: input.diff.files.filter((file) => input.changes.has(file.path)).length,
    },
  };
}

function requirementNamesSignature(requirement: string, symbol: string): boolean {
  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9_$])${escaped}\\s*\\(`).test(requirement);
}

export function changedSymbols(before: string, after: string, path: string): SymbolChange[] {
  if (!isCodePath(path)) return [];
  const previous = new Map(extractSymbols(before, path).map((symbol) => [symbolKey(symbol), symbol]));
  const next = new Map(extractSymbols(after, path).map((symbol) => [symbolKey(symbol), symbol]));
  const result: SymbolChange[] = [];
  for (const symbol of previous.values()) {
    const current = next.get(symbolKey(symbol));
    if (!current) result.push({ name: symbol.name, kind: symbol.kind, line: symbol.line, type: "removed", exported: symbol.exported });
    else if (current.signature !== symbol.signature || current.body !== symbol.body) result.push({ name: current.name, kind: current.kind, line: current.line, type: "modified", exported: current.exported });
  }
  for (const symbol of next.values()) {
    if (!previous.has(symbolKey(symbol))) result.push({ name: symbol.name, kind: symbol.kind, line: symbol.line, type: "added", exported: symbol.exported });
  }
  return result;
}

export function symbolMatches(name: string, pattern: string): boolean {
  if (pattern === "*") return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(name);
}

function isCodePath(path: string): boolean {
  return CODE_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");
}

function extractSymbols(source: string, path: string): SymbolInfo[] {
  if (!source.trim()) return [];
  const scriptKind = path.endsWith("x") ? ts.ScriptKind.TSX : /\.(?:js|mjs|cjs)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKind);
  const symbols: SymbolInfo[] = [];
  const visit = (node: ts.Node): void => {
    const named = symbolName(node);
    if (named && isGovernedDeclaration(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      const text = node.getText(file);
      symbols.push({
        name: named.name,
        kind: named.kind,
        line,
        signature: symbolSignature(node, named.kind, named.name, text),
        body: normalizeCode(text),
        exported: hasExportModifier(node),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return deduplicateSymbols(symbols);
}

function isGovernedDeclaration(node: ts.Node): boolean {
  if (ts.isMethodDeclaration(node)) return Boolean(node.parent && ts.isClassLike(node.parent));
  if (ts.isVariableDeclaration(node)) return Boolean(node.parent?.parent?.parent && ts.isSourceFile(node.parent.parent.parent));
  return Boolean(node.parent && ts.isSourceFile(node.parent));
}

function symbolName(node: ts.Node): { name: string; kind: string } | undefined {
  if (ts.isFunctionDeclaration(node) && node.name) return { name: node.name.text, kind: "function" };
  if (ts.isClassDeclaration(node) && node.name) return { name: node.name.text, kind: "class" };
  if (ts.isInterfaceDeclaration(node)) return { name: node.name.text, kind: "interface" };
  if (ts.isTypeAliasDeclaration(node)) return { name: node.name.text, kind: "type" };
  if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) return { name: node.name.text, kind: "method" };
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) return { name: node.name.text, kind: "function" };
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) return { name: node.name.text, kind: "variable" };
  return undefined;
}

function symbolSignature(node: ts.Node, kind: string, name: string, text: string): string {
  if (kind === "variable") return name;
  if (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
    return normalizeCode(`${name}(${node.initializer.parameters.map((parameter) => parameter.getText()).join(",")})`);
  }
  return normalizeCode(text.split("{")[0]?.split("=>")[0] ?? text);
}

function hasExportModifier(node: ts.Node | undefined): boolean {
  let current = node;
  while (current && !ts.isSourceFile(current)) {
    if (ts.canHaveModifiers(current) && ts.getModifiers(current)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return true;
    current = current.parent;
  }
  return false;
}

function symbolKey(symbol: Pick<SymbolInfo, "kind" | "name">): string { return `${symbol.kind}:${symbol.name}`; }
function normalizeCode(value: string): string { return value.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/\s+/g, " ").trim(); }
function stripDeclaredName(source: string, name: string): string { return source.replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, "g"), "__DECLARED_SYMBOL__"); }
function countIdentifier(source: string, name: string): number { return source.match(new RegExp(`\\b${escapeRegExp(name)}\\b`, "g"))?.length ?? 0; }
function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function tokenSimilarity(leftValue: string, rightValue: string): number {
  const left = new Set(leftValue.match(/[A-Za-z_$][\w$]*|\d+|[^\s\w]/g) ?? []);
  const right = new Set(rightValue.match(/[A-Za-z_$][\w$]*|\d+|[^\s\w]/g) ?? []);
  if (!left.size && !right.size) return 1;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  return intersection / new Set([...left, ...right]).size;
}

function identifierSimilarity(leftValue: string, rightValue: string): number {
  const split = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[_\-\s]+/).map((part) => part.toLowerCase()).filter(Boolean);
  const left = split(leftValue);
  const right = split(rightValue);
  if (!left.length || !right.length) return 0;
  return left.filter((part) => right.includes(part)).length / Math.max(left.length, right.length);
}

function deduplicateSymbols(symbols: SymbolInfo[]): SymbolInfo[] {
  const seen = new Set<string>();
  return symbols.filter((symbol) => {
    const key = `${symbolKey(symbol)}:${symbol.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseAddedLines(patch: string, path: string): Array<{ line: number; text: string }> {
  const section = patch.split(/(?=diff --git )/).find((part) => part.includes(` b/${path}\n`) || part.includes(` b/${path}\r\n`));
  if (!section) return [];
  let line = 0;
  const result: Array<{ line: number; text: string }> = [];
  for (const value of section.split(/\r?\n/)) {
    const hunk = value.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (value.startsWith("+") && !value.startsWith("+++")) { result.push({ line, text: value.slice(1) }); line += 1; continue; }
    if (!value.startsWith("-") && !value.startsWith("diff ") && !value.startsWith("index ") && !value.startsWith("---") && !value.startsWith("+++")) line += 1;
  }
  return result;
}

function normalizeFinding(item: Finding): Finding {
  return { ...item, category: item.category ?? "custom", confidence: item.confidence ?? 1, status: item.status ?? "open" };
}

function finding(
  ruleId: string,
  severity: Finding["severity"],
  category: NonNullable<Finding["category"]>,
  title: string,
  description: string,
  evidence: string[],
  recommendation: string,
  path?: string,
  line?: number,
  confidence = .8,
): Finding {
  return {
    id: crypto.randomUUID(), ruleId, severity, category, title, description, evidence, recommendation,
    confidence, status: "open", ...(path ? { path } : {}), ...(line === undefined ? {} : { line }),
  };
}

function deduplicateFindings(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((item) => {
    const key = `${item.ruleId}:${item.path ?? ""}:${item.line ?? ""}:${item.title}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
