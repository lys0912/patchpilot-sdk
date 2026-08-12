import { isAbsolute } from "node:path";
import type { ChangeContract } from "./types.js";

export interface ContractIssue {
  level: "error" | "warning";
  code: string;
  field: string;
  message: string;
}

export interface ContractValidation {
  valid: boolean;
  errors: ContractIssue[];
  warnings: ContractIssue[];
}

export function validateChangeContract(value: unknown): ContractValidation {
  const issues: ContractIssue[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return result([{ level: "error", code: "contract.type", field: "$", message: "Contract must be a JSON object." }]);
  }
  const contract = value as Record<string, unknown>;
  const requirement = contract.requirement;
  if (typeof requirement !== "string" || !requirement.trim()) error("requirement", "contract.requirement", "Requirement must be a non-empty string.");
  const allowedFiles = strings("allowedFiles", false);
  strings("allowedSymbols", true);
  const protectedFiles = strings("protectedFiles", false);
  const mustNotChange = strings("mustNotChange", false);
  const verificationCommands = strings("verificationCommands", true);
  const approvedFiles = strings("approvedFiles", true);
  const approvedSymbols = strings("approvedSymbols", true);

  for (const [field, paths] of [["allowedFiles", allowedFiles], ["protectedFiles", protectedFiles], ["approvedFiles", approvedFiles]] as const) {
    for (const path of paths) {
      if (isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path)) error(field, "contract.path.absolute", `${field} contains an absolute path: ${path}`);
      if (path.split(/[\\/]/).includes("..")) error(field, "contract.path.traversal", `${field} contains path traversal: ${path}`);
      if (path.includes("\\")) warning(field, "contract.path.separator", `${field} should use POSIX-style separators: ${path}`);
    }
  }
  for (const path of allowedFiles) {
    if (["*", "**", "**/*", ".", "./**"].includes(path)) error("allowedFiles", "contract.scope.broad", `Allowed file scope is too broad: ${path}`);
    if (path === ".git" || path.startsWith(".git/")) error("allowedFiles", "contract.scope.git", `Git metadata cannot be in allowedFiles: ${path}`);
  }
  if (approvedFiles.length || approvedSymbols.length) error("approvedFiles", "contract.approvals.present", "CLI contracts must start with empty approvedFiles and approvedSymbols; approvals require a session audit record.");
  if (!mustNotChange.length) error("mustNotChange", "contract.invariants.empty", "At least one observable invariant is required.");
  for (const command of verificationCommands) {
    if (/[;&|><`$\r\n]/.test(command)) error("verificationCommands", "contract.command.shell", `Verification command contains a shell operator: ${command}`);
    if (!command.trim()) error("verificationCommands", "contract.command.empty", "Verification commands cannot be empty.");
  }

  const budget = contract.budget;
  if (!budget || typeof budget !== "object" || Array.isArray(budget)) {
    error("budget", "contract.budget.type", "Budget must be an object.");
  } else {
    positive((budget as Record<string, unknown>).files, "budget.files", false);
    positive((budget as Record<string, unknown>).additions, "budget.additions", false);
    positive((budget as Record<string, unknown>).deletions, "budget.deletions", true);
  }
  return result(issues);

  function strings(field: string, allowEmpty: boolean): string[] {
    const candidate = contract[field];
    if (!Array.isArray(candidate) || candidate.some((item) => typeof item !== "string")) {
      error(field, "contract.array", `${field} must be an array of strings.`);
      return [];
    }
    if (!allowEmpty && candidate.length === 0) error(field, "contract.array.empty", `${field} must not be empty.`);
    if (new Set(candidate).size !== candidate.length) error(field, "contract.array.duplicate", `${field} contains duplicate entries.`);
    return candidate as string[];
  }
  function positive(candidate: unknown, field: string, allowZero: boolean): void {
    if (!Number.isInteger(candidate) || Number(candidate) < (allowZero ? 0 : 1)) {
      error(field, "contract.budget.value", `${field} must be ${allowZero ? "a non-negative" : "a positive"} integer.`);
    }
  }
  function error(field: string, code: string, message: string): void { issues.push({ level: "error", code, field, message }); }
  function warning(field: string, code: string, message: string): void { issues.push({ level: "warning", code, field, message }); }
}

export function assertValidChangeContract(value: unknown): asserts value is ChangeContract {
  const validation = validateChangeContract(value);
  if (!validation.valid) throw new Error(`Invalid PatchPilot contract:\n${validation.errors.map((item) => `- ${item.message}`).join("\n")}`);
}

function result(issues: ContractIssue[]): ContractValidation {
  return {
    valid: !issues.some((item) => item.level === "error"),
    errors: issues.filter((item) => item.level === "error"),
    warnings: issues.filter((item) => item.level === "warning"),
  };
}
