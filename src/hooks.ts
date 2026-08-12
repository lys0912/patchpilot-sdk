import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesAny, normalizePath } from "./glob.js";
import { CliSessionStore, type CliSessionState } from "./cli-state.js";

export interface AgentHookInput {
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: unknown;
}

export interface HookDecision {
  allowed: boolean;
  reason?: string;
  sessionId?: string;
}

interface LocatedSession {
  state: CliSessionState;
  runtimeRoot: string;
}

const CODEX_HOOK_STATUS = "PatchPilot is checking this tool call";

export function evaluatePreToolUse(input: AgentHookInput, environment: NodeJS.ProcessEnv = process.env): HookDecision {
  const cwd = resolve(input.cwd || process.cwd());
  const located = locateActiveSession(cwd, environment);
  if (!located || !["active", "agent-failed", "gated"].includes(located.state.phase)) return { allowed: true };

  const state = located.state;
  const tool = String(input.tool_name || "");
  const toolInput = objectValue(input.tool_input);
  const effectiveCwd = resolve(String(toolInput.cwd || toolInput.workdir || cwd));
  const inWorkspace = isWithin(state.workspacePath, effectiveCwd);
  const session = { sessionId: state.id };

  if (tool === "Bash") {
    const command = String(toolInput.command || "").trim();
    if (!inWorkspace && !isSafeOriginalCommand(command)) {
      return {
        allowed: false,
        ...session,
        reason: `PatchPilot blocked a command in the original repository while session ${state.id} is active. Run it in ${state.workspacePath}, or use patchpilot status/gate/apply/discard.`,
      };
    }
    return { allowed: true, ...session };
  }

  const editTool = /^(?:apply_patch|Edit|Write)$/i.test(tool) || /(?:write|edit|delete|remove|move|rename|create)/i.test(tool);
  if (!editTool) return { allowed: true, ...session };
  const paths = tool === "apply_patch" || /^(?:Edit|Write)$/i.test(tool)
    ? patchPaths(String(toolInput.command || ""))
    : structuredPaths(toolInput);
  if (!paths.length) {
    return {
      allowed: false,
      ...session,
      reason: `PatchPilot could not prove the target of ${tool || "the write tool"}; the call was denied before execution.`,
    };
  }
  for (const path of paths) {
    const target = canonicalTarget(resolve(effectiveCwd, path));
    const workspace = canonicalTarget(state.workspacePath);
    if (!isWithin(workspace, target)) {
      return { allowed: false, ...session, reason: `PatchPilot blocked a write outside the governed workspace: ${path}. Use an absolute path under ${state.workspacePath} when the Agent session itself is attached to the original repository.` };
    }
    const repositoryPath = normalizePath(relative(workspace, target));
    if (matchesAny(repositoryPath, state.contract.protectedFiles)) {
      return { allowed: false, ...session, reason: `PatchPilot blocked protected path ${repositoryPath} before the write ran.` };
    }
    if (!matchesAny(repositoryPath, state.contract.allowedFiles) && !state.contract.approvedFiles.includes(repositoryPath)) {
      return { allowed: false, ...session, reason: `PatchPilot blocked out-of-contract path ${repositoryPath} before the write ran.` };
    }
  }
  return { allowed: true, ...session };
}

export function codexHookOutput(decision: HookDecision): string {
  if (decision.allowed) return "";
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason,
    },
  });
}

export function recordHookDecision(input: AgentHookInput, decision: HookDecision, environment: NodeJS.ProcessEnv = process.env): void {
  if (decision.allowed || !decision.sessionId) return;
  const located = locateActiveSession(resolve(input.cwd || process.cwd()), environment);
  if (!located || located.state.id !== decision.sessionId) return;
  new CliSessionStore(located.state.repository.root).appendEvent(located.state.id, "hook.denied", {
    tool: String(input.tool_name || "unknown"),
    reason: decision.reason || "Ungoverned tool call denied.",
  });
}

export async function installCodexHook(home: string): Promise<string> {
  const path = join(resolve(home), ".codex", "hooks.json");
  await mkdir(dirname(path), { recursive: true });
  const document = readHookDocument(path);
  if (document.hooks !== undefined && (!document.hooks || typeof document.hooks !== "object" || Array.isArray(document.hooks))) throw new Error(`Codex hooks field must be an object: ${path}`);
  const hooks = objectValue(document.hooks) as Record<string, unknown>;
  if (hooks.PreToolUse !== undefined && !Array.isArray(hooks.PreToolUse)) throw new Error(`Codex PreToolUse hooks must be an array: ${path}`);
  const existing = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  const hookCommand = installHookLauncher(resolve(home));
  hooks.PreToolUse = [
    ...removePatchPilotGroups(existing),
    {
      // Keep the interception surface explicit. Released Codex clients can
      // execute a broad regex group but fail to associate its deny decision
      // with internal apply_patch calls on Windows.
      matcher: "^(?:Bash|apply_patch|Edit|Write|mcp__.*)$",
      hooks: [{
        type: "command",
        command: hookCommand.posix,
        commandWindows: hookCommand.windows,
        // Windows can spend several seconds starting a signed runtime under
        // Codex's sandbox. A short timeout turns a valid deny decision into a
        // Hook failure, and Codex deliberately continues after Hook failures.
        timeout: 30,
        statusMessage: CODEX_HOOK_STATUS,
      }],
    },
  ];
  delete document.description;
  document.hooks = hooks;
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  return path;
}

export function codexHookInstalled(home: string): boolean {
  const path = join(resolve(home), ".codex", "hooks.json");
  if (!existsSync(path)) return false;
  try {
    const document = readHookDocument(path);
    const groups = objectValue(document.hooks).PreToolUse;
    return Array.isArray(groups) && groups.some(groupContainsPatchPilot);
  } catch { return false; }
}

function locateActiveSession(cwd: string, environment: NodeJS.ProcessEnv): LocatedSession | undefined {
  const contractPath = environment.PATCHPILOT_CONTRACT;
  if (contractPath) {
    const statePath = join(dirname(resolve(contractPath)), "state.json");
    const state = readState(statePath);
    if (state) return { state, runtimeRoot: dirname(dirname(dirname(statePath))) };
  }

  let cursor = resolve(cwd);
  while (true) {
    for (const runtimeRoot of [join(cursor, ".patchpilot"), basename(cursor) === ".patchpilot" ? cursor : ""]) {
      if (!runtimeRoot) continue;
      const activePath = join(runtimeRoot, "active.json");
      if (!existsSync(activePath)) continue;
      try {
        const id = String((JSON.parse(readFileSync(activePath, "utf8")) as { id?: string }).id || "");
        const state = readState(join(runtimeRoot, "sessions", id, "state.json"));
        if (state) return { state, runtimeRoot };
      } catch { /* keep looking */ }
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return undefined;
}

function readState(path: string): CliSessionState | undefined {
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as CliSessionState;
    return state.schemaVersion === 1 ? state : undefined;
  } catch { return undefined; }
}

function patchPaths(command: string): string[] {
  return [...command.matchAll(/^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/gm), ...command.matchAll(/^\*\*\* Move to:\s*(.+)$/gm)]
    .map((match) => match[1]!.trim())
    .filter(Boolean);
}

function structuredPaths(value: unknown, key = ""): string[] {
  if (typeof value === "string" && /(?:path|file|target|destination|output)/i.test(key)) return [value];
  if (Array.isArray(value)) return value.flatMap((item) => structuredPaths(item, key));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([childKey, child]) => structuredPaths(child, childKey));
}

function isSafeOriginalCommand(command: string): boolean {
  if (!command) return false;
  const normalized = command.replace(/\s+/g, " ").trim();
  if (/^patchpilot\s+(?:status|panel|list|audit|diff|verify|gate|apply|discard|retry|recover|doctor)(?:\s|$)/i.test(normalized)) return true;
  if (/^git\s+(?:status|diff|log|show|rev-parse|ls-files|worktree\s+list|branch\s+--show-current)(?:\s|$)/i.test(normalized)) return true;
  if (/^(?:pwd|ls|dir|rg|grep|cat|head|tail|Get-Content|Get-ChildItem|Select-String|Test-Path|Resolve-Path|where(?:\.exe)?)(?:\s|$)/i.test(normalized) && !/[;&|><`$]/.test(normalized)) return true;
  return false;
}

function isWithin(root: string, candidate: string): boolean {
  const value = relative(resolve(root), resolve(candidate));
  return value === "" || (!value.startsWith("..") && !isAbsolute(value));
}

function canonicalTarget(path: string): string {
  let cursor = resolve(path);
  const missing: string[] = [];
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) return resolve(path);
    missing.unshift(basename(cursor));
    cursor = parent;
  }
  return resolve(realpathSync(cursor), ...missing);
}

function objectValue(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

function readHookDocument(path: string): Record<string, any> {
  if (!existsSync(path)) return { hooks: {} };
  const value = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Codex hooks file must contain a JSON object: ${path}`);
  return value as Record<string, any>;
}

function removePatchPilotGroups(groups: unknown[]): unknown[] {
  return groups.filter((group) => !groupContainsPatchPilot(group));
}

function groupContainsPatchPilot(group: unknown): boolean {
  const handlers = objectValue(group).hooks;
  return Array.isArray(handlers) && handlers.some((handler) => {
    const value = objectValue(handler);
    return value.statusMessage === CODEX_HOOK_STATUS || value.status_message === CODEX_HOOK_STATUS;
  });
}

function installHookLauncher(home: string): { posix: string; windows: string } {
  const directory = dirname(fileURLToPath(import.meta.url));
  const built = resolve(directory, "codex-hook.js");
  const entry = existsSync(built) ? built : resolve(directory, "codex-hook.ts");
  const launcherDirectory = join(home, ".patchpilot", "bin");
  mkdirSync(launcherDirectory, { recursive: true });
  const windowsPath = join(launcherDirectory, "codex-hook.cmd");
  const posixPath = join(launcherDirectory, "codex-hook.sh");
  writeFileSync(windowsPath, `@echo off\r\n${quoteCommandPart(process.execPath)} ${quoteCommandPart(entry)}\r\nexit /b %ERRORLEVEL%\r\n`, "utf8");
  writeFileSync(posixPath, `#!/bin/sh\nexec ${quoteShellPart(process.execPath)} ${quoteShellPart(entry)}\n`, "utf8");
  if (process.platform !== "win32") chmodSync(posixPath, 0o700);
  return { posix: quoteCommandPart(posixPath), windows: quoteWindowsCommand(windowsPath) };
}

function quoteCommandPart(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

function quoteShellPart(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function quoteWindowsCommand(value: string): string {
  return /\s/.test(value) ? quoteCommandPart(value) : value;
}
