import { matchesAny } from "./glob.js";
import type { ChangeContract, DiffSnapshot, Finding } from "./types.js";

export type PathDecision = { allowed: true } | { allowed: false; protected: boolean; reason: string };

export function evaluatePath(path: string, contract: ChangeContract): PathDecision {
  if (contract.approvedFiles.includes(path)) return { allowed: true };
  if (matchesAny(path, contract.protectedFiles)) {
    return { allowed: false, protected: true, reason: `${path} matches a protected-file rule.` };
  }
  if (!matchesAny(path, contract.allowedFiles)) {
    return { allowed: false, protected: false, reason: `${path} is outside the confirmed change scope.` };
  }
  return { allowed: true };
}

export function budgetViolation(diff: DiffSnapshot, contract: ChangeContract): string | undefined {
  if (diff.files.length > contract.budget.files) return `File budget exceeded (${diff.files.length}/${contract.budget.files}).`;
  if (diff.additions > contract.budget.additions) return `Addition budget exceeded (${diff.additions}/${contract.budget.additions}).`;
  if (diff.deletions > contract.budget.deletions) return `Deletion budget exceeded (${diff.deletions}/${contract.budget.deletions}).`;
  return undefined;
}

export function deterministicFindings(diff: DiffSnapshot, contract: ChangeContract): Finding[] {
  const findings: Finding[] = [];
  if (diff.files.length === 0) findings.push(finding("intent.no-implementation", "blocker", "No implementation was produced", ["The governed diff is empty."], "Implement and verify the confirmed requirement."));
  const budget = budgetViolation(diff, contract);
  if (budget) findings.push(finding("scope.budget", "blocker", "Change budget exceeded", [budget], "Reduce the patch or explicitly revise the contract."));
  for (const file of diff.files) {
    const decision = evaluatePath(file.path, contract);
    if (!decision.allowed) findings.push({ ...finding("scope.file", "blocker", "Changed file is outside policy", [decision.reason], "Remove the change or approve a contract update."), path: file.path });
  }
  const dependencyEvidence = dependencyChangeEvidence(diff);
  if (dependencyEvidence) {
    findings.push(finding("dependency.changed", "high", "Dependency graph changed", [dependencyEvidence], "Confirm the dependency change is required and review supply-chain impact."));
  }
  const added = diff.patch.split(/\r?\n/).filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  const defensive = added.filter((line) => /catch\s*\(|fallback|retry|silently|defaultValue|try\s*\{/i.test(line));
  if (defensive.length >= 3) findings.push(finding("quality.defensive-code", "medium", "Possible defensive logic expansion", defensive.slice(0, 6), "Verify each fallback or catch branch is required by the stated behavior."));
  const sourceChanged = diff.files.some((file) => /(^|\/)(src|lib|app)\//.test(file.path));
  const testsChanged = diff.files.some((file) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./.test(file.path));
  if (sourceChanged && !testsChanged) findings.push(finding("verification.no-test-change", "medium", "Production code changed without test changes", ["Source files changed but no test file changed."], "Add focused coverage or document why existing tests are sufficient."));
  const sourceAdditions = diff.files.filter((file) => /(^|\/)(src|lib|app)\//.test(file.path)).reduce((sum, file) => sum + file.additions, 0);
  const testAdditions = diff.files.filter((file) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./.test(file.path)).reduce((sum, file) => sum + file.additions, 0);
  if (testAdditions > 40 && testAdditions > Math.max(1, sourceAdditions) * 3) {
    findings.push(finding(
      "quality.test-expansion",
      "low",
      "Test expansion is disproportionate to the implementation",
      [`${testAdditions} test lines were added for ${sourceAdditions} source lines.`],
      "Check for repeated fixtures or overlapping cases that can be expressed as a focused table-driven test.",
    ));
  }
  const fixtureChurn = testFixtureChurnEvidence(diff);
  if (fixtureChurn.length >= 3) {
    findings.push(finding(
      "quality.test-fixture-churn",
      "high",
      "Existing test fixtures were rewritten outside the focused addition",
      fixtureChurn.slice(0, 8),
      "Restore unrelated test literals, or explicitly review and approve why the fixture rewrite is required.",
    ));
  }
  return findings;
}

function testFixtureChurnEvidence(diff: DiffSnapshot): string[] {
  const evidence: string[] = [];
  let testFile = false;
  const removed: string[] = [];
  const added: string[] = [];
  const flush = () => {
    if (!testFile || removed.length === 0 || added.length === 0) {
      removed.length = 0;
      added.length = 0;
      return;
    }
    const removedLiterals = removed.flatMap(stringLiterals);
    const addedLiterals = new Set(added.flatMap(stringLiterals));
    for (const literal of removedLiterals) {
      if (!addedLiterals.has(literal)) evidence.push(`Removed existing test literal ${JSON.stringify(literal)} while adding different fixture data.`);
    }
    removed.length = 0;
    added.length = 0;
  };
  for (const line of diff.patch.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      flush();
      const match = / b\/(.+)$/.exec(line);
      testFile = Boolean(match && /(^|\/)(test|tests|__tests__)\/|\.(test|spec)(?:\.[^.]+)?$|(?:^|\/)test\.[^.]+$/.test(match[1]!));
      continue;
    }
    if (line.startsWith("@@")) {
      flush();
      continue;
    }
    if (line.startsWith("-") && !line.startsWith("---")) removed.push(line.slice(1));
    if (line.startsWith("+") && !line.startsWith("+++")) added.push(line.slice(1));
  }
  flush();
  return evidence;
}

function stringLiterals(line: string): string[] {
  const values: string[] = [];
  const pattern = /(['"])((?:\\.|(?!\1).)*)\1/g;
  for (const match of line.matchAll(pattern)) {
    const value = match[2]!;
    if (value.length > 0 && !/^[A-Za-z_$][\w$.-]*$/.test(value)) values.push(value);
  }
  return values;
}

function dependencyChangeEvidence(diff: DiffSnapshot): string | undefined {
  const lockfile = diff.files.find((file) => /(^|\/)(package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock)$/.test(file.path));
  if (lockfile) return `Lockfile ${lockfile.path} changed.`;
  if (!diff.files.some((file) => /(^|\/)package\.json$/.test(file.path))) return undefined;
  let packageManifest = false;
  for (const line of diff.patch.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      packageManifest = / b\/(?:.+\/)?package\.json(?:\s|$)/.test(line);
      continue;
    }
    if (packageManifest && /^[+-](?![+-])\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies|overrides|resolutions|trustedDependencies)"\s*:/.test(line)) {
      return "A package manifest dependency section changed.";
    }
  }
  return undefined;
}

function finding(ruleId: string, severity: Finding["severity"], title: string, evidence: string[], recommendation: string): Finding {
  return { id: crypto.randomUUID(), ruleId, severity, title, description: title, evidence, recommendation };
}
