import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertValidChangeContract, validateChangeContract } from "./contract.js";
import { PatchPilot } from "./patchpilot.js";
import { commandAvailable, git, runInteractiveCommand, runCommand } from "./process.js";
import { recalculateReview, renderReviewMarkdown } from "./review.js";
import { DockerVerificationSandbox } from "./sandbox.js";
import { CliSessionStore, DEFAULT_CLI_CONFIG, loadCliConfig, type CliSessionState, type PatchPilotCliConfig } from "./cli-state.js";
import type { ChangeContract, FindingSeverity, InspectionResult, VerificationEvidence, VerificationSandbox } from "./types.js";
import { runVerification } from "./verification.js";
import { inspectRepository, IsolatedWorkspace } from "./workspace.js";

export interface CliIO {
  cwd: string;
  stdout(value: string): void;
  stderr(value: string): void;
  runAgent(command: string, args: string[], cwd: string, environment: Record<string, string>, input?: string): Promise<number>;
  agentAvailable?(command: string, cwd: string): boolean | Promise<boolean>;
}

export const defaultCliIO: CliIO = {
  cwd: process.cwd(),
  stdout: (value) => console.log(value),
  stderr: (value) => console.error(value),
  runAgent: (command, args, cwd, environment, input) => runInteractiveCommand(command, args, cwd, { environment, ...(input === undefined ? {} : { input }) }),
  agentAvailable: (command, cwd) => commandAvailable(command, cwd),
};

interface CommandResult {
  exitCode: number;
  data?: unknown;
  text?: string;
}

class CliUsageError extends Error {}

const BUNDLED_SKILL_NAME = "patchpilot-governed-change";
type SkillInstallTarget = "codex" | "claude" | "all";

export async function runCli(argv: string[], io: CliIO = defaultCliIO): Promise<number> {
  const first = argv[0];
  const command = first && (!first.startsWith("-") || ["--help", "-h", "--version", "-v"].includes(first)) ? first : "help";
  const values = command === "help" && first?.startsWith("-") ? argv : argv.slice(1);
  const delimiter = argv.indexOf("--");
  const patchPilotArgv = delimiter < 0 ? argv : argv.slice(0, delimiter);
  const format = optionPreview(patchPilotArgv, "--format") ?? "text";
  const quiet = patchPilotArgv.includes("--quiet");
  try {
    const result = await dispatch(command, values, io);
    if (!quiet) renderSuccess(command, result, format, io);
    return result.exitCode;
  } catch (error) {
    const exitCode = error instanceof CliUsageError ? 2 : 2;
    const message = error instanceof Error ? error.message : String(error);
    if (format === "json") io.stdout(JSON.stringify({ schemaVersion: 1, ok: false, command, exitCode, error: { code: error instanceof CliUsageError ? "usage" : "runtime", message } }, null, 2));
    else io.stderr(message);
    return exitCode;
  }
}

async function dispatch(command: string, values: string[], io: CliIO): Promise<CommandResult> {
  if (["help", "--help", "-h"].includes(command)) return { exitCode: 0, text: usage() };
  if (command === "version" || command === "--version" || command === "-v") return { exitCode: 0, text: "PatchPilot CLI 0.5.0" };
  if (command === "init") return initCommand(values, io);
  if (command === "work") return workCommand(values, io);
  if (command === "skill") return skillCommand(values, io);
  if (command === "contract") return contractCommand(values, io);
  if (command === "begin") return beginCommand(values, io);
  if (command === "run") return runCommandWrapper(values, io);
  if (command === "status") return statusCommand(values, io);
  if (command === "list") return listCommand(values, io);
  if (command === "diff") return diffCommand(values, io);
  if (command === "verify") return verifyCommand(values, io);
  if (command === "gate" || command === "ci") return gateCommand(values, io, command === "ci");
  if (command === "approve") return approveCommand(values, io, true);
  if (command === "unapprove") return approveCommand(values, io, false);
  if (command === "apply") return applyCommand(values, io);
  if (command === "discard") return discardCommand(values, io);
  if (command === "inspect" || command === "explain") return inspectCommand(command, values, io);
  if (command === "sandbox-check") return sandboxCheckCommand(values, io);
  throw new CliUsageError(`Unknown PatchPilot command: ${command}\n\n${usage()}`);
}

async function initCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format"], ["--force", "--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const configPath = join(root, ".patchpilot.json");
  if (existsSync(configPath) && !parsed.has("--force")) throw new CliUsageError(`${configPath} already exists. Pass --force to replace it.`);
  await writeFile(configPath, `${JSON.stringify(DEFAULT_CLI_CONFIG, null, 2)}\n`, "utf8");
  const ignorePath = join(root, ".gitignore");
  const ignore = existsSync(ignorePath) ? await readFile(ignorePath, "utf8") : "";
  if (!ignore.split(/\r?\n/).includes(".patchpilot/")) await writeFile(ignorePath, `${ignore}${ignore && !ignore.endsWith("\n") ? "\n" : ""}.patchpilot/\n`, "utf8");
  return { exitCode: 0, data: { repositoryRoot: root, configPath, ignoredRuntime: ".patchpilot/" }, text: `Initialized PatchPilot CLI.\nConfig: ${configPath}\nRuntime state: ${join(root, ".patchpilot")} (Git-ignored)` };
}

async function skillCommand(values: string[], _io: CliIO): Promise<CommandResult> {
  const action = values[0] && !values[0].startsWith("-") ? values[0] : undefined;
  if (action !== "install") throw new CliUsageError("Use `patchpilot skill install [--target codex|claude|all] [--force]`.");
  const parsed = parse(values.slice(1), ["--format", "--target"], ["--force", "--quiet"]);
  const target = parsed.one("--target") ?? "all";
  if (!(["codex", "claude", "all"] as string[]).includes(target)) throw new CliUsageError(`Unknown Skill target: ${target}. Use codex, claude, or all.`);
  const installed = await installBundledSkill(homedir(), target as SkillInstallTarget, parsed.has("--force"));
  return {
    exitCode: 0,
    data: { skill: BUNDLED_SKILL_NAME, target, installed },
    text: [`Installed $${BUNDLED_SKILL_NAME}:`, ...installed.map((path) => `- ${path}`), "It is available to newly started Agent sessions."].join("\n"),
  };
}

export async function installBundledSkill(home: string, target: SkillInstallTarget = "all", force = false): Promise<string[]> {
  const source = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".agents", "skills", BUNDLED_SKILL_NAME);
  if (!existsSync(join(source, "SKILL.md"))) throw new Error(`Bundled Skill is missing from this PatchPilot installation: ${source}`);
  const roots = target === "all"
    ? [join(home, ".agents", "skills"), join(home, ".claude", "skills")]
    : [target === "codex" ? join(home, ".agents", "skills") : join(home, ".claude", "skills")];
  const destinations = roots.map((root) => join(root, BUNDLED_SKILL_NAME));
  const existing = destinations.filter((path) => existsSync(path));
  if (existing.length && !force) throw new CliUsageError(`Skill already exists at ${existing.join(", ")}. Pass --force to replace the installed copy.`);
  for (const destination of destinations) {
    if (existsSync(destination)) await rm(destination, { recursive: true, force: true });
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
  }
  return destinations;
}

async function workCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const delimiter = values.indexOf("--");
  const optionValues = delimiter < 0 ? values : values.slice(0, delimiter);
  const customAgent = delimiter < 0 ? [] : values.slice(delimiter + 1);
  const positionalRequirement = optionValues[0] && !optionValues[0]!.startsWith("-") ? optionValues[0] : undefined;
  const options = positionalRequirement ? optionValues.slice(1) : optionValues;
  const parsed = parse(options,
    ["--cwd", "--format", "--config", "--contract", "--requirement", "--agent", "--model", "--resume", "--allow", "--symbol", "--protect", "--invariant", "--verify", "--budget-files", "--budget-additions", "--budget-deletions", "--fail-on", "--sandbox-image"],
    ["--quiet", "--review-only", "--no-verify", "--allow-no-verification", "--require-sandbox", "--allow-image-pull", "--require-image-digest"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  await ensureRuntimeIgnored(root);
  const requestedRequirement = (parsed.one("--requirement") ?? positionalRequirement)?.trim();
  if (customAgent.length && parsed.one("--agent")) throw new CliUsageError("Use either --agent PROFILE or a custom command after `--`, not both.");
  if (delimiter >= 0 && !customAgent.length) throw new CliUsageError("A custom Agent command is required after `--`.");

  const store = new CliSessionStore(root);
  assertNoActiveSession(store);
  const config = loadCliConfig(root, parsed.one("--config"));
  const dirtyPaths = await workingPaths(root);
  const trackedFiles = (await git(root, "ls-files")).split(/\r?\n/).filter(Boolean).map(normalizeRepositoryPath);
  const explicitContract = parsed.one("--contract");
  const loadedContract = explicitContract ? await loadContract(resolve(root, explicitContract)) : undefined;
  const requirement = requestedRequirement ?? loadedContract?.requirement;
  if (!requirement) throw new CliUsageError("work requires a plain-language requirement, for example: patchpilot work \"Add order pagination\".");
  const contract = loadedContract ?? await createAutomaticContract(root, requirement, dirtyPaths, trackedFiles, config, parsed);
  const profile = parsed.one("--agent") ?? (customAgent.length ? "custom" : "codex");
  if (profile === "none" && parsed.one("--resume")) throw new CliUsageError("--resume requires the Codex Agent profile.");
  const briefing = agentBriefing(contract, dirtyPaths.length > 0);
  const invocation = profile === "none" ? undefined : agentInvocation(profile, customAgent, briefing, parsed.one("--resume"), parsed.one("--model"));
  if (invocation && io.agentAvailable && !(await io.agentAvailable(invocation.command, root))) {
    throw new CliUsageError(`Cannot find Agent command '${invocation.command}'. Install it or choose another --agent profile before PatchPilot moves any in-progress work.`);
  }
  const id = crypto.randomUUID();
  const contractPath = resolve(root, ".patchpilot", "sessions", id, "contract.json");
  await mkdir(dirname(contractPath), { recursive: true });
  await writeFile(contractPath, `${JSON.stringify(contract, null, 2)}\n`, "utf8");

  let adoption: CliSessionState["adoption"];
  let workspace: IsolatedWorkspace | undefined;
  try {
    if (dirtyPaths.length) adoption = await stashForAdoption(root, id, dirtyPaths);
    const repository = await inspectRepository(root);
    workspace = await IsolatedWorkspace.create(repository, store.runtimeRoot, id);
    if (adoption) {
      const restored = await runCommand("git", ["stash", "apply", "--index", adoption.stashOid], workspace.path);
      if (restored.exitCode !== 0) throw new Error(`Could not restore the in-progress work inside the governed workspace: ${restored.stderr.trim()}`);
    }
    const now = new Date().toISOString();
    const briefingPath = resolve(root, ".patchpilot", "sessions", id, "briefing.md");
    await writeFile(briefingPath, briefing, "utf8");
    const state: CliSessionState = {
      schemaVersion: 1, id, requirement: contract.requirement, repository, workspacePath: workspace.path,
      contractPath, contract, phase: "active", createdAt: now, updatedAt: now, verification: [], approvedRules: {},
      briefingPath, ...(adoption ? { adoption } : {}),
    };
    store.save(state);
    store.setActive(id);
    store.appendEvent(id, adoption ? "session.adopted" : "session.started", {
      requirement, workspacePath: workspace.path, contractPath, allowedFiles: contract.allowedFiles,
      ...(adoption ? { stashOid: adoption.stashOid, adoptedPaths: adoption.paths } : {}),
    });
    if (!parsed.has("--quiet")) {
      io.stderr(`PatchPilot: ${adoption ? `adopted ${adoption.paths.length} in-progress path(s)` : "started from a clean baseline"}.`);
      io.stderr(`PatchPilot: allowed scope ${contract.allowedFiles.join(", ")}; budget ${contract.budget.files} files, +${contract.budget.additions}/-${contract.budget.deletions}.`);
      io.stderr(`PatchPilot: workspace ${workspace.path}`);
    }

    if (profile === "none") {
      return {
        exitCode: 0,
        data: { session: publicSession(state), contract, briefingPath, adopted: Boolean(adoption), recoveryStash: adoption?.stashOid },
        text: `Governed workspace ready: ${workspace.path}\nBriefing: ${briefingPath}\nOpen your Agent in the workspace. PatchPilot has not changed the original repository.`,
      };
    }
    if (!parsed.has("--quiet")) io.stderr(`PatchPilot: launching ${profile}; verification and Gate will run when it exits.`);
    const result = await executeWorkAgent(root, state, parsed, io, invocation!, !parsed.has("--review-only"), briefing);
    return result;
  } catch (error) {
    if (!store.activeId()) {
      if (workspace) await workspace.dispose().catch(() => {});
      if (adoption) await restoreAdoptedWork(root, adoption.stashOid).catch(() => {});
    }
    throw error;
  }
}

async function createAutomaticContract(
  root: string,
  requirement: string,
  dirtyPaths: string[],
  trackedFiles: string[],
  config: PatchPilotCliConfig,
  parsed: ParsedArgs,
): Promise<ChangeContract> {
  const explicitAllowed = parsed.all("--allow");
  const inferredPaths = dirtyPaths.length ? adoptionScopePaths(dirtyPaths, trackedFiles) : trackedFiles;
  const allowedFiles = explicitAllowed.length ? explicitAllowed : inferAllowedFiles(inferredPaths, dirtyPaths.length > 0);
  if (!allowedFiles.length) throw new CliUsageError("PatchPilot could not infer a safe code scope. Add one or more --allow PATH_OR_GLOB options.");
  const requestedVerification = parsed.all("--verify");
  const detected = requestedVerification.length
    ? requestedVerification
    : config.verificationCommands.length ? config.verificationCommands : await detectVerificationCommands(root);
  const verificationCommands = detected.length ? detected : ["git diff --check"];
  const contract: ChangeContract = {
    requirement,
    allowedFiles,
    allowedSymbols: parsed.all("--symbol"),
    protectedFiles: unique([...config.protectedFiles, ...parsed.all("--protect")]),
    mustNotChange: parsed.all("--invariant").length ? parsed.all("--invariant") : ["Preserve behavior outside the stated requirement."],
    budget: {
      files: numberOption(parsed.one("--budget-files"), config.budget.files, "--budget-files"),
      additions: numberOption(parsed.one("--budget-additions"), config.budget.additions, "--budget-additions"),
      deletions: numberOption(parsed.one("--budget-deletions"), config.budget.deletions, "--budget-deletions", true),
    },
    verificationCommands,
    approvedFiles: [],
    approvedSymbols: [],
  };
  assertValidChangeContract(contract);
  return contract;
}

function inferAllowedFiles(paths: string[], includeRootFiles: boolean): string[] {
  const conventional = new Set(["src", "test", "tests", "app", "apps", "lib", "cmd", "internal", "pkg", "packages", "docs"]);
  const scopes = new Set<string>();
  const normalized = paths.map(normalizeRepositoryPath).filter((path) => path && !path.startsWith("."));
  const rootFiles: string[] = [];
  for (const path of normalized) {
    const parts = path.split("/");
    if (parts.length === 1) {
      if (isSafeRootProjectFile(path)) rootFiles.push(path);
      if (includeRootFiles && isSafeRootProjectFile(path)) scopes.add(path);
      continue;
    }
    const top = parts[0]!;
    if (top === "packages" || top === "apps") scopes.add(parts.length > 2 ? `${top}/${parts[1]}/**` : `${top}/**`);
    else if (conventional.has(top)) scopes.add(`${top}/**`);
  }
  if (!scopes.size) for (const path of rootFiles) scopes.add(path);
  if (!scopes.size) {
    for (const path of normalized) {
      if (!path.includes("/")) continue;
      const top = path.split("/")[0]!;
      if (top && !["node_modules", "vendor", "dist", "build", "coverage"].includes(top)) scopes.add(`${top}/**`);
      if (scopes.size >= 8) break;
    }
  }
  return [...scopes].sort();
}

function adoptionScopePaths(dirtyPaths: string[], trackedFiles: string[]): string[] {
  const selected = new Set(dirtyPaths.map(normalizeRepositoryPath));
  const dirtyTop = new Set([...selected].filter((path) => path.includes("/")).map((path) => path.split("/")[0]!));
  const companionRoots = new Set<string>();
  const sourceRoots = ["src", "lib", "app", "cmd", "internal", "pkg"];
  const testRoots = ["test", "tests"];
  if (sourceRoots.some((root) => dirtyTop.has(root))) for (const root of [...testRoots, "docs"]) companionRoots.add(root);
  if (testRoots.some((root) => dirtyTop.has(root))) for (const root of sourceRoots) companionRoots.add(root);

  for (const path of trackedFiles.map(normalizeRepositoryPath)) {
    const top = path.split("/")[0]!;
    if (path.includes("/") && companionRoots.has(top)) selected.add(path);
  }

  const rootCodeInProgress = [...selected].some((path) => !path.includes("/") && isRootCodeFile(path));
  if (rootCodeInProgress) {
    for (const path of trackedFiles.map(normalizeRepositoryPath)) {
      if (!path.includes("/") && isSafeRootProjectFile(path)) selected.add(path);
    }
  }
  return [...selected];
}

function isRootCodeFile(path: string): boolean {
  return /\.(?:[cm]?[jt]sx?|py|rb|php|go|rs|java|kt|kts|swift|cs)$/i.test(path);
}

function isSafeRootProjectFile(path: string): boolean {
  return isRootCodeFile(path) || /^(?:readme(?:\.[^.]+)?|changelog(?:\.[^.]+)?|contributing(?:\.[^.]+)?)$/i.test(path);
}

function normalizeRepositoryPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

async function workingPaths(root: string): Promise<string[]> {
  const status = await runCommand("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], root);
  if (status.exitCode !== 0) throw new Error(`Could not inspect existing work: ${status.stderr.trim()}`);
  const entries = status.stdout.split("\0").filter(Boolean);
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const code = entry.slice(0, 2);
    const path = normalizeRepositoryPath(entry.slice(3));
    if (path && !path.startsWith(".patchpilot/")) paths.push(path);
    if (code.includes("R") || code.includes("C")) {
      const previous = normalizeRepositoryPath(entries[index + 1] ?? "");
      if (previous && !previous.startsWith(".patchpilot/")) paths.push(previous);
      index += 1;
    }
  }
  return unique(paths);
}

async function ensureRuntimeIgnored(root: string): Promise<void> {
  const gitPath = await git(root, "rev-parse", "--git-path", "info/exclude");
  const excludePath = resolve(root, gitPath);
  await mkdir(dirname(excludePath), { recursive: true });
  const current = existsSync(excludePath) ? await readFile(excludePath, "utf8") : "";
  if (!current.split(/\r?\n/).includes(".patchpilot/")) {
    await appendFile(excludePath, `${current && !current.endsWith("\n") ? "\n" : ""}.patchpilot/\n`, "utf8");
  }
}

function assertNoActiveSession(store: CliSessionStore): void {
  const activeId = store.activeId();
  if (!activeId) return;
  const active = store.load(activeId);
  if (["active", "agent-failed", "gated"].includes(active.phase)) {
    throw new CliUsageError(`Session ${active.id} is still ${active.phase}. Run patchpilot status, then apply or discard it before starting new work.`);
  }
}

async function stashForAdoption(root: string, id: string, paths: string[]): Promise<NonNullable<CliSessionState["adoption"]>> {
  const stashMessage = `patchpilot recovery ${id}`;
  const stashed = await runCommand("git", ["stash", "push", "--include-untracked", "--message", stashMessage], root);
  if (stashed.exitCode !== 0) throw new Error(`Could not create a recovery stash for existing work: ${stashed.stderr.trim()}`);
  const stashOid = await git(root, "rev-parse", "refs/stash");
  return { stashOid, stashMessage, paths, createdAt: new Date().toISOString() };
}

async function restoreAdoptedWork(root: string, stashOid: string): Promise<void> {
  const dirty = await git(root, "status", "--porcelain");
  if (dirty) throw new Error("The original repository changed while PatchPilot was setting up; recovery stash was retained.");
  const restored = await runCommand("git", ["stash", "apply", "--index", stashOid], root);
  if (restored.exitCode !== 0) throw new Error(`Automatic recovery failed. Your work remains in stash ${stashOid}: ${restored.stderr.trim()}`);
  await dropStashByOid(root, stashOid);
}

async function dropStashByOid(root: string, stashOid: string): Promise<void> {
  const listed = await runCommand("git", ["stash", "list", "--format=%gd%x09%H"], root);
  if (listed.exitCode !== 0) return;
  const reference = listed.stdout.split(/\r?\n/).map((line) => line.split("\t")).find(([, oid]) => oid === stashOid)?.[0];
  if (reference) await runCommand("git", ["stash", "drop", reference], root);
}

function agentBriefing(contract: ChangeContract, adopted: boolean): string {
  return [
    "You are working inside a PatchPilot governed Git worktree.",
    adopted ? "The workspace already contains the user's in-progress changes. Preserve and continue them." : "The workspace starts from the user's clean repository baseline.",
    "Implement the requirement completely, but stay inside the contract below.",
    "Do not edit protected or out-of-scope paths. Do not broaden the contract or run PatchPilot yourself.",
    "Preserve unrelated lines and existing test fixtures byte-for-byte; do not normalize encoding, reformat, or replace sample data unless the requirement needs it.",
    "If the contract is insufficient, stop and explain the missing scope instead of editing outside it.",
    "Keep the patch focused, run useful checks when practical, and finish with a concise summary.",
    "",
    "PATCHPILOT CHANGE CONTRACT",
    "```json",
    JSON.stringify(contract, null, 2),
    "```",
  ].join("\n");
}

function agentInvocation(profile: string, customAgent: string[], briefing: string, resume?: string, model?: string): { command: string; args: string[]; input?: string } {
  if (profile === "custom") {
    if (!customAgent.length) throw new CliUsageError("Custom Agent mode requires a command after `--`.");
    if (model) throw new CliUsageError("--model is supported only by named Agent profiles; pass custom Agent model flags after `--`.");
    return { command: customAgent[0]!, args: customAgent.slice(1) };
  }
  if (resume && profile !== "codex") throw new CliUsageError("--resume is currently supported only by the Codex profile.");
  if (profile === "codex") {
    const options = ["exec", ...(model ? ["--model", model] : []), "--sandbox", "workspace-write"];
    if (resume) {
      const selector = resume === "last" ? ["--last", "--all"] : [resume];
      return { command: "codex", args: [...options, "resume", ...selector, "-"], input: briefing };
    }
    return { command: "codex", args: [...options, "-"], input: briefing };
  }
  if (profile === "claude") return { command: "claude", args: ["-p", ...(model ? ["--model", model] : []), briefing] };
  if (profile === "aider") return { command: "aider", args: [...(model ? ["--model", model] : []), "--message", briefing] };
  throw new CliUsageError(`Unknown Agent profile: ${profile}. Use codex, claude, aider, none, or a custom command after \`--\`.`);
}

async function executeWorkAgent(
  root: string,
  state: CliSessionState,
  parsed: ParsedArgs,
  io: CliIO,
  invocation: { command: string; args: string[]; input?: string },
  autoApply: boolean,
  briefing: string,
): Promise<CommandResult> {
  const store = new CliSessionStore(root);
  const startedAt = new Date().toISOString();
  let agentExit: number;
  try {
    agentExit = await io.runAgent(invocation.command, invocation.args, state.workspacePath, {
      PATCHPILOT_SESSION_ID: state.id,
      PATCHPILOT_CONTRACT: state.contractPath,
      PATCHPILOT_WORKSPACE: state.workspacePath,
      PATCHPILOT_BRIEFING: briefing,
      ...(state.briefingPath ? { PATCHPILOT_BRIEFING_FILE: state.briefingPath } : {}),
    }, invocation.input);
  } catch (error) {
    state.phase = "agent-failed";
    state.agent = { command: [invocation.command, ...invocation.args], exitCode: -1, startedAt, completedAt: new Date().toISOString(), isolation: "git-worktree-host-process" };
    store.save(state);
    store.appendEvent(state.id, "agent.failed", { command: state.agent.command, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  state.agent = { command: [invocation.command, ...invocation.args], exitCode: agentExit, startedAt, completedAt: new Date().toISOString(), isolation: "git-worktree-host-process" };
  if (agentExit !== 0) state.phase = "agent-failed";
  store.save(state);
  store.appendEvent(state.id, "agent.completed", { command: state.agent.command, exitCode: agentExit, isolation: state.agent.isolation });
  const gate = await gateActiveSession(root, state, parsed, io);
  const passed = agentExit === 0 && gate.exitCode === 0;
  if (autoApply && passed) await applySession(root, state);
  const snapshot = state.gate?.result.diff;
  const recovery = state.adoption ? `\nRecovery stash retained: ${state.adoption.stashOid}` : "";
  const outcome = passed
    ? autoApply ? "PASS — the exact reviewed patch was applied." : "PASS — review-only mode kept the patch isolated."
    : `BLOCKED — the original repository was not modified. Inspect session ${state.id}.`;
  return {
    exitCode: passed ? 0 : 1,
    data: {
      outcome: passed ? "passed" : "blocked", applied: passed && autoApply, adopted: Boolean(state.adoption),
      session: publicSession(state), contract: state.contract, agent: state.agent, gate: gate.data,
      diff: snapshot ? summary(snapshot) : undefined, recoveryStash: state.adoption?.stashOid,
    },
    text: `${outcome}\n${snapshot ? `${snapshot.files.length} files, +${snapshot.additions}/-${snapshot.deletions}` : "No patch produced."}${recovery}`,
  };
}

async function contractCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const action = values[0] && !values[0].startsWith("-") ? values[0] : "show";
  const rest = action === "show" && values[0]?.startsWith("-") ? values : values.slice(1);
  if (action === "create") return createContract(rest, io);
  if (action === "validate") return validateContractCommand(rest, io);
  if (action === "show") return showContract(rest, io);
  throw new CliUsageError(`Unknown contract action: ${action}. Use create, validate, or show.`);
}

async function createContract(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values,
    ["--cwd", "--format", "--config", "--output", "--requirement", "--allow", "--symbol", "--protect", "--invariant", "--verify", "--budget-files", "--budget-additions", "--budget-deletions"],
    ["--force", "--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const config = loadCliConfig(root, parsed.one("--config"));
  const requirement = parsed.one("--requirement")?.trim();
  if (!requirement) throw new CliUsageError("contract create requires --requirement TEXT.");
  const allowedFiles = parsed.all("--allow");
  if (!allowedFiles.length) throw new CliUsageError("contract create requires at least one --allow PATH_OR_GLOB.");
  const verificationCommands = parsed.all("--verify");
  const contract: ChangeContract = {
    requirement,
    allowedFiles,
    allowedSymbols: parsed.all("--symbol"),
    protectedFiles: unique([...config.protectedFiles, ...parsed.all("--protect")]),
    mustNotChange: parsed.all("--invariant").length ? parsed.all("--invariant") : ["Preserve behavior outside the stated requirement."],
    budget: {
      files: numberOption(parsed.one("--budget-files"), config.budget.files, "--budget-files"),
      additions: numberOption(parsed.one("--budget-additions"), config.budget.additions, "--budget-additions"),
      deletions: numberOption(parsed.one("--budget-deletions"), config.budget.deletions, "--budget-deletions", true),
    },
    verificationCommands: verificationCommands.length ? verificationCommands : config.verificationCommands.length ? config.verificationCommands : await detectVerificationCommands(root),
    approvedFiles: [],
    approvedSymbols: [],
  };
  assertValidChangeContract(contract);
  const output = resolve(root, parsed.one("--output") ?? ".patchpilot/contract.json");
  if (existsSync(output) && !parsed.has("--force")) throw new CliUsageError(`${output} already exists. Pass --force to replace it.`);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(contract, null, 2)}\n`, "utf8");
  return { exitCode: 0, data: { path: output, contract }, text: `Created and validated change contract: ${output}` };
}

async function validateContractCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--contract"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const path = resolve(root, parsed.one("--contract") ?? ".patchpilot/contract.json");
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  const validation = validateChangeContract(value);
  return {
    exitCode: validation.valid ? 0 : 1,
    data: { path, ...validation },
    text: validation.valid ? `Contract is valid: ${path}${validation.warnings.length ? `\n${validation.warnings.map((item) => `WARN ${item.code}: ${item.message}`).join("\n")}` : ""}` : validation.errors.map((item) => `ERROR ${item.code}: ${item.message}`).join("\n"),
  };
}

async function showContract(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--contract"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const path = resolve(root, parsed.one("--contract") ?? ".patchpilot/contract.json");
  const contract: unknown = JSON.parse(await readFile(path, "utf8"));
  assertValidChangeContract(contract);
  return { exitCode: 0, data: { path, contract }, text: JSON.stringify(contract, null, 2) };
}

async function beginCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--contract"], ["--quiet"]);
  const cwd = parsed.one("--cwd") ?? io.cwd;
  const root = await repositoryRoot(cwd);
  const contractPath = resolve(root, parsed.one("--contract") ?? ".patchpilot/contract.json");
  const contract: unknown = JSON.parse(await readFile(contractPath, "utf8"));
  assertValidChangeContract(contract);
  const repository = await inspectRepository(root);
  const store = new CliSessionStore(root);
  const activeId = store.activeId();
  if (activeId) {
    const active = store.load(activeId);
    if (["active", "agent-failed", "gated"].includes(active.phase)) throw new CliUsageError(`Session ${active.id} is still ${active.phase}. Apply, discard, or pass --session to inspect it.`);
  }
  const id = crypto.randomUUID();
  const workspace = await IsolatedWorkspace.create(repository, store.runtimeRoot, id);
  const now = new Date().toISOString();
  const state: CliSessionState = {
    schemaVersion: 1,
    id,
    requirement: contract.requirement,
    repository,
    workspacePath: workspace.path,
    contractPath,
    contract,
    phase: "active",
    createdAt: now,
    updatedAt: now,
    verification: [],
    approvedRules: {},
  };
  store.save(state);
  store.setActive(id);
  store.appendEvent(id, "session.started", { requirement: state.requirement, workspacePath: state.workspacePath, contractPath });
  return { exitCode: 0, data: publicSession(state), text: `Started PatchPilot session ${id}.\nWorkspace: ${workspace.path}\nRun your Agent in that workspace, then execute: patchpilot gate` };
}

async function runCommandWrapper(values: string[], io: CliIO): Promise<CommandResult> {
  const delimiter = values.indexOf("--");
  if (delimiter < 0 || delimiter === values.length - 1) throw new CliUsageError("run requires an Agent command after `--`.");
  const options = values.slice(0, delimiter);
  const agent = values.slice(delimiter + 1);
  const parsed = parse(options, ["--cwd", "--format", "--contract", "--config", "--fail-on", "--sandbox-image"], ["--quiet", "--no-verify", "--allow-no-verification", "--require-sandbox", "--allow-image-pull", "--require-image-digest", "--apply"]);
  const begun = await beginSessionForWrapper(parsed, io);
  const root = begun.repository.root;
  const store = new CliSessionStore(root);
  const state = begun;
  const startedAt = new Date().toISOString();
  let exitCode: number;
  try {
    exitCode = await io.runAgent(agent[0]!, agent.slice(1), state.workspacePath, {
      PATCHPILOT_SESSION_ID: state.id,
      PATCHPILOT_CONTRACT: state.contractPath,
      PATCHPILOT_WORKSPACE: state.workspacePath,
    });
  } catch (error) {
    state.phase = "agent-failed";
    state.agent = { command: agent, exitCode: -1, startedAt, completedAt: new Date().toISOString(), isolation: "git-worktree-host-process" };
    store.save(state);
    store.appendEvent(state.id, "agent.failed", { command: agent, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  state.agent = { command: agent, exitCode, startedAt, completedAt: new Date().toISOString(), isolation: "git-worktree-host-process" };
  if (exitCode !== 0) state.phase = "agent-failed";
  store.save(state);
  store.appendEvent(state.id, "agent.completed", { command: agent, exitCode, isolation: "git-worktree-host-process" });
  const gate = await gateActiveSession(root, state, parsed, io);
  if (parsed.has("--apply") && exitCode === 0 && gate.exitCode === 0) await applySession(root, state);
  return {
    exitCode: exitCode === 0 ? gate.exitCode : 1,
    data: { session: publicSession(state), agent: state.agent, gate: gate.data, applied: parsed.has("--apply") && exitCode === 0 && gate.exitCode === 0 },
    text: `${gate.text ?? ""}\n\nAgent exited ${exitCode}. Session: ${state.id}${parsed.has("--apply") && exitCode === 0 && gate.exitCode === 0 ? "\nPatch applied." : `\nReview workspace: ${state.workspacePath}`}`.trim(),
  };
}

async function beginSessionForWrapper(parsed: ParsedArgs, io: CliIO): Promise<CliSessionState> {
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const contractPath = resolve(root, parsed.one("--contract") ?? ".patchpilot/contract.json");
  const contract: unknown = JSON.parse(await readFile(contractPath, "utf8"));
  assertValidChangeContract(contract);
  const repository = await inspectRepository(root);
  const store = new CliSessionStore(root);
  const active = store.activeId();
  if (active) {
    const existing = store.load(active);
    if (["active", "agent-failed", "gated"].includes(existing.phase)) throw new CliUsageError(`Session ${existing.id} is still ${existing.phase}. Apply or discard it before starting another wrapper run.`);
  }
  const id = crypto.randomUUID();
  const workspace = await IsolatedWorkspace.create(repository, store.runtimeRoot, id);
  const now = new Date().toISOString();
  const state: CliSessionState = { schemaVersion: 1, id, requirement: contract.requirement, repository, workspacePath: workspace.path, contractPath, contract, phase: "active", createdAt: now, updatedAt: now, verification: [], approvedRules: {} };
  store.save(state); store.setActive(id);
  store.appendEvent(id, "session.started", { requirement: state.requirement, workspacePath: state.workspacePath, contractPath });
  return state;
}

async function statusCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const store = new CliSessionStore(root);
  const state = parsed.one("--session") ? store.load(parsed.one("--session")!) : store.loadActive();
  const snapshot = ["applied", "discarded"].includes(state.phase)
    ? state.gate?.result.diff ?? { patch: "", files: [], additions: 0, deletions: 0 }
    : await (await sessionWorkspace(state)).snapshot();
  const data = { ...publicSession(state), diff: summary(snapshot), active: store.activeId() === state.id };
  return { exitCode: 0, data, text: renderStatus(data) };
}

async function listCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const store = new CliSessionStore(root);
  const sessions = store.list().map((state) => ({ ...publicSession(state), active: store.activeId() === state.id }));
  return { exitCode: 0, data: { sessions }, text: sessions.length ? sessions.map((item) => `${item.active ? "*" : " "} ${item.id}  ${item.phase}  ${item.requirement}`).join("\n") : "No PatchPilot CLI sessions." };
}

async function diffCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session"], ["--quiet", "--stat"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const state = loadSelectedSession(root, parsed.one("--session"));
  const snapshot = ["applied", "discarded"].includes(state.phase)
    ? state.gate?.result.diff ?? { patch: "", files: [], additions: 0, deletions: 0 }
    : await (await sessionWorkspace(state)).snapshot();
  return { exitCode: 0, data: { sessionId: state.id, diff: snapshot }, text: parsed.has("--stat") ? `${snapshot.files.length} files, +${snapshot.additions}/-${snapshot.deletions}\n${snapshot.files.map((item) => `${item.status.padEnd(8)} ${item.path}`).join("\n")}` : snapshot.patch || "No changes." };
}

async function verifyCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session", "--config", "--sandbox-image"], ["--quiet", "--require-sandbox", "--allow-image-pull", "--require-image-digest"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const state = loadSelectedSession(root, parsed.one("--session"));
  const evidence = await verifySession(root, state, parsed);
  const passed = evidence.every((item) => item.exitCode === 0);
  return { exitCode: passed ? 0 : 1, data: { sessionId: state.id, passed, verification: evidence }, text: renderVerification(evidence) };
}

async function gateCommand(values: string[], io: CliIO, ci = false): Promise<CommandResult> {
  const parsed = parse(values,
    ["--cwd", "--format", "--session", "--config", "--contract", "--requirement", "--base", "--head", "--fail-on", "--sandbox-image", "--verify"],
    ["--quiet", "--staged", "--no-session", "--no-verify", "--allow-no-verification", "--require-sandbox", "--allow-image-pull", "--require-image-digest"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  if (ci && !parsed.one("--contract")) throw new CliUsageError("patchpilot ci requires a committed --contract FILE.");
  const stateless = ci || parsed.has("--no-session") || parsed.has("--staged") || Boolean(parsed.one("--base") || parsed.one("--head"));
  const store = new CliSessionStore(root);
  if (!stateless && (parsed.one("--session") || store.activeId())) {
    const state = loadSelectedSession(root, parsed.one("--session"));
    return gateActiveSession(root, state, parsed, io);
  }
  return gateStateless(root, parsed);
}

async function gateActiveSession(root: string, state: CliSessionState, parsed: ParsedArgs, _io: CliIO): Promise<CommandResult> {
  const config = loadCliConfig(root, parsed.one("--config"));
  const threshold = severity(parsed.one("--fail-on") ?? config.gate.failOn);
  const workspace = await sessionWorkspace(state);
  const before = await workspace.snapshot();
  const currentHash = patchHash(before.patch);
  if (!parsed.has("--no-verify")) await verifySession(root, state, parsed);
  const snapshot = await workspace.snapshot();
  const hash = patchHash(snapshot.patch);
  const verificationCurrent = state.verificationPatchHash === hash;
  const result = await new PatchPilot().inspect({ cwd: state.workspacePath, requirement: state.requirement, contract: state.contract, verification: verificationCurrent ? state.verification : [] });
  applyRuleApprovals(result, state);
  const reasons = gateReasons(result, threshold, state.contract.verificationCommands, verificationCurrent ? state.verification : [], config.gate.requireVerification && !parsed.has("--allow-no-verification"));
  const originalStatus = await git(root, "status", "--porcelain");
  if (originalStatus) reasons.push("The original repository changed during the governed session; restore or move those changes before rerunning the Gate.");
  if (state.agent && state.agent.exitCode !== 0) reasons.push(`Wrapped Agent exited with ${state.agent.exitCode}; its patch remains quarantined.`);
  if (before.patch !== snapshot.patch && currentHash !== hash) reasons.push("Verification changed the governed patch; inspect and rerun the Gate.");
  state.gate = { passed: reasons.length === 0, threshold, patchHash: hash, reviewedAt: new Date().toISOString(), result, reasons };
  state.phase = "gated";
  const store = new CliSessionStore(root);
  store.save(state);
  store.appendEvent(state.id, "gate.completed", { passed: state.gate.passed, threshold, patchHash: hash, reasons });
  return { exitCode: reasons.length ? 1 : 0, data: state.gate, text: `${result.review.markdown}${reasons.length ? `\n## Gate decision\n\n${reasons.map((item) => `- FAIL: ${item}`).join("\n")}\n` : "\n## Gate decision\n\n- PASS\n"}` };
}

async function gateStateless(root: string, parsed: ParsedArgs): Promise<CommandResult> {
  const config = loadCliConfig(root, parsed.one("--config"));
  const contractPath = parsed.one("--contract");
  const contract = contractPath ? await loadContract(resolve(root, contractPath)) : undefined;
  const requirement = parsed.one("--requirement") ?? contract?.requirement;
  const commands = parsed.all("--verify").length ? parsed.all("--verify") : contract?.verificationCommands ?? config.verificationCommands;
  const sandbox = sandboxFrom(config, parsed);
  const verification: VerificationEvidence[] = [];
  if (!parsed.has("--no-verify")) {
    for (const command of commands) verification.push(await runVerification(root, command, "PatchPilot stateless Gate verification", { ...(sandbox ? { sandbox } : {}), requireSandbox: parsed.has("--require-sandbox") || config.sandbox.required }));
  }
  const result = await new PatchPilot().inspect({
    cwd: root,
    ...(requirement ? { requirement } : {}),
    ...(contract ? { contract } : {}),
    ...(parsed.has("--staged") ? { staged: true } : {}),
    ...(parsed.one("--base") ? { base: parsed.one("--base")! } : {}),
    ...(parsed.one("--head") ? { head: parsed.one("--head")! } : {}),
    ...(verification.length ? { verification } : {}),
  });
  const threshold = severity(parsed.one("--fail-on") ?? config.gate.failOn);
  const reasons = gateReasons(result, threshold, commands, verification, config.gate.requireVerification && !parsed.has("--allow-no-verification"));
  return { exitCode: reasons.length ? 1 : 0, data: { passed: !reasons.length, threshold, result, reasons }, text: `${result.review.markdown}${reasons.length ? `\n## Gate decision\n\n${reasons.map((item) => `- FAIL: ${item}`).join("\n")}\n` : "\n## Gate decision\n\n- PASS\n"}` };
}

async function approveCommand(values: string[], io: CliIO, approve: boolean): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session", "--rule", "--reason"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const state = loadSelectedSession(root, parsed.one("--session"));
  const rule = parsed.one("--rule");
  if (!rule) throw new CliUsageError(`${approve ? "approve" : "unapprove"} requires --rule RULE_ID.`);
  if (approve) {
    const reason = parsed.one("--reason")?.trim();
    if (!reason) throw new CliUsageError("approve requires --reason TEXT for the audit record.");
    if (!state.gate) throw new CliUsageError("Run patchpilot gate before approving a review finding.");
    const matching = state.gate.result.review.findings.filter((item) => item.ruleId === rule && (item.status ?? "open") === "open");
    if (!matching.length) throw new CliUsageError(`No open finding exists for rule ${rule}.`);
    if (matching.some((item) => item.severity === "blocker")) throw new CliUsageError("Blocker findings cannot be approved. Correct the patch or contract instead.");
    state.approvedRules[rule] = { reason, approvedAt: new Date().toISOString() };
  } else delete state.approvedRules[rule];
  delete state.gate;
  const store = new CliSessionStore(root);
  store.save(state);
  store.appendEvent(state.id, approve ? "finding.approved" : "finding.unapproved", { rule, ...(parsed.one("--reason") ? { reason: parsed.one("--reason") } : {}) });
  return { exitCode: 0, data: { sessionId: state.id, approvedRules: state.approvedRules }, text: approve ? `Approved rule ${rule}; rerun patchpilot gate.` : `Removed approval for ${rule}; rerun patchpilot gate.` };
}

async function applyCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const state = loadSelectedSession(root, parsed.one("--session"));
  const snapshot = await applySession(root, state);
  return { exitCode: 0, data: { sessionId: state.id, applied: true, diff: summary(snapshot) }, text: `Applied session ${state.id} to ${root}.\n${snapshot.files.length} files, +${snapshot.additions}/-${snapshot.deletions}` };
}

async function applySession(root: string, state: CliSessionState) {
  if (!state.gate?.passed) throw new CliUsageError("A passing PatchPilot Gate is required before apply.");
  const workspace = await sessionWorkspace(state);
  const snapshot = await workspace.snapshot();
  if (patchHash(snapshot.patch) !== state.gate.patchHash) throw new CliUsageError("The patch changed after the passing Gate. Rerun `patchpilot gate`.");
  await workspace.apply(state.gate.result.diff.patch);
  await workspace.dispose();
  state.phase = "applied";
  const store = new CliSessionStore(root);
  store.save(state); store.clearActive(state.id); store.appendEvent(state.id, "patch.applied", { patchHash: state.gate.patchHash });
  return snapshot;
}

async function discardCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--session"], ["--quiet"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const state = loadSelectedSession(root, parsed.one("--session"));
  let restoredAdoptedWork = false;
  if (state.adoption && !["applied", "discarded"].includes(state.phase)) {
    await restoreAdoptedWork(root, state.adoption.stashOid);
    restoredAdoptedWork = true;
  }
  if (!["applied", "discarded"].includes(state.phase)) await (await sessionWorkspace(state)).dispose();
  state.phase = "discarded";
  const store = new CliSessionStore(root); store.save(state); store.clearActive(state.id); store.appendEvent(state.id, "patch.discarded", { restoredAdoptedWork });
  return {
    exitCode: 0,
    data: { sessionId: state.id, discarded: true, restoredAdoptedWork, recoveryStash: state.adoption?.stashOid },
    text: restoredAdoptedWork
      ? `Discarded session ${state.id}. The user's original in-progress work was restored; Agent changes were not applied.`
      : `Discarded session ${state.id}. The original repository was not modified.`,
  };
}

async function inspectCommand(command: string, values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--contract", "--requirement", "--base", "--head", "--fail-on", "--sandbox-image", "--verify", "--config"], ["--quiet", "--staged", "--require-sandbox", "--allow-image-pull", "--require-image-digest"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const config = loadCliConfig(root, parsed.one("--config"));
  const contract = parsed.one("--contract") ? await loadContract(resolve(root, parsed.one("--contract")!)) : undefined;
  const commands = parsed.all("--verify");
  const sandbox = sandboxFrom(config, parsed);
  const verification: VerificationEvidence[] = [];
  for (const verify of commands) verification.push(await runVerification(root, verify, "PatchPilot CLI inspection verification", { ...(sandbox ? { sandbox } : {}), requireSandbox: parsed.has("--require-sandbox") || config.sandbox.required }));
  const result = await new PatchPilot().inspect({ cwd: root, ...(parsed.one("--requirement") || contract?.requirement ? { requirement: parsed.one("--requirement") ?? contract!.requirement } : {}), ...(parsed.one("--base") ? { base: parsed.one("--base")! } : {}), ...(parsed.one("--head") ? { head: parsed.one("--head")! } : {}), ...(parsed.has("--staged") ? { staged: true } : {}), ...(contract ? { contract } : {}), ...(verification.length ? { verification } : {}) });
  const failOn = parsed.one("--fail-on");
  const failed = failOn ? hasSeverity(result.review.findings, severity(failOn)) : false;
  return { exitCode: failed ? 1 : 0, data: result, text: command === "explain" || parsed.one("--format") === "markdown" ? result.review.markdown : result.review.markdown };
}

async function sandboxCheckCommand(values: string[], io: CliIO): Promise<CommandResult> {
  const parsed = parse(values, ["--cwd", "--format", "--config", "--sandbox-image"], ["--quiet", "--allow-image-pull", "--require-image-digest"]);
  const root = await repositoryRoot(parsed.one("--cwd") ?? io.cwd);
  const config = loadCliConfig(root, parsed.one("--config"));
  const sandbox = sandboxFrom(config, parsed);
  if (!sandbox) throw new CliUsageError("sandbox-check requires --sandbox-image IMAGE or sandbox.image in .patchpilot.json.");
  const status = await sandbox.detect();
  return { exitCode: status.available ? 0 : 2, data: status, text: JSON.stringify(status, null, 2) };
}

async function verifySession(root: string, state: CliSessionState, parsed: ParsedArgs): Promise<VerificationEvidence[]> {
  const config = loadCliConfig(root, parsed.one("--config"));
  const commands = state.contract.verificationCommands;
  const sandbox = sandboxFrom(config, parsed);
  const evidence: VerificationEvidence[] = [];
  for (const command of commands) evidence.push(await runVerification(state.workspacePath, command, "PatchPilot CLI session verification", { ...(sandbox ? { sandbox } : {}), requireSandbox: parsed.has("--require-sandbox") || config.sandbox.required }));
  const snapshot = await (await sessionWorkspace(state)).snapshot();
  state.verification = evidence;
  state.verificationPatchHash = patchHash(snapshot.patch);
  delete state.gate;
  const store = new CliSessionStore(root);
  store.save(state);
  store.appendEvent(state.id, "verification.completed", { patchHash: state.verificationPatchHash, commands: evidence.map((item) => ({ command: item.command, exitCode: item.exitCode, isolation: item.isolation })) });
  return evidence;
}

function sandboxFrom(config: PatchPilotCliConfig, parsed: ParsedArgs): VerificationSandbox | undefined {
  const image = parsed.one("--sandbox-image") ?? config.sandbox.image;
  if (!image) {
    if (parsed.has("--require-sandbox") || config.sandbox.required) throw new CliUsageError("Verification sandbox is required but no sandbox image is configured.");
    return undefined;
  }
  return new DockerVerificationSandbox({
    image,
    allowImagePull: parsed.has("--allow-image-pull") || config.sandbox.allowImagePull,
    requireImageDigest: parsed.has("--require-image-digest") || config.sandbox.requireImageDigest,
    network: config.sandbox.network,
  });
}

function gateReasons(result: InspectionResult, threshold: FindingSeverity, commands: string[], evidence: VerificationEvidence[], requireVerification: boolean): string[] {
  const reasons: string[] = [];
  const open = result.review.findings.filter((item) => (item.status ?? "open") === "open" && severityRank(item.severity) >= severityRank(threshold));
  if (open.length) reasons.push(`${open.length} open finding(s) at or above ${threshold}: ${unique(open.map((item) => item.ruleId)).join(", ")}`);
  const failed = evidence.filter((item) => item.exitCode !== 0);
  if (failed.length) reasons.push(`Verification failed: ${failed.map((item) => item.command).join(", ")}`);
  if (requireVerification && commands.length === 0) reasons.push("No verification commands are defined. Add commands or pass --allow-no-verification explicitly.");
  const missing = commands.filter((command) => !evidence.some((item) => item.command === command));
  if (commands.length && missing.length) reasons.push(`Verification evidence is missing or stale: ${missing.join(", ")}`);
  return reasons;
}

function applyRuleApprovals(result: InspectionResult, state: CliSessionState): void {
  for (const finding of result.review.findings) {
    const approval = state.approvedRules[finding.ruleId];
    if (!approval) continue;
    finding.status = "dismissed";
    finding.resolution = { reason: approval.reason, resolvedAt: approval.approvedAt };
  }
  recalculateReview(result.review);
  result.review.markdown = renderReviewMarkdown(result.review, state.requirement, result.diff);
}

function loadSelectedSession(root: string, id?: string): CliSessionState {
  const store = new CliSessionStore(root);
  return id ? store.load(id) : store.loadActive();
}

function sessionWorkspace(state: CliSessionState): Promise<IsolatedWorkspace> {
  return IsolatedWorkspace.attach(state.repository.root, state.workspacePath, state.repository.head);
}

async function loadContract(path: string): Promise<ChangeContract> {
  const contract: unknown = JSON.parse(await readFile(path, "utf8"));
  assertValidChangeContract(contract);
  return contract;
}

async function repositoryRoot(cwd: string): Promise<string> {
  const result = await runCommand("git", ["rev-parse", "--show-toplevel"], cwd);
  if (result.exitCode !== 0) throw new CliUsageError(`Not a Git repository: ${cwd}`);
  return resolve(result.stdout.trim());
}

async function detectVerificationCommands(root: string): Promise<string[]> {
  try {
    const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string>; packageManager?: string };
    const declared = packageJson.packageManager?.split("@")[0];
    const manager = declared === "bun" || declared === "pnpm" || declared === "yarn" || declared === "npm"
      ? declared
      : existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb")) ? "bun"
        : existsSync(join(root, "pnpm-lock.yaml")) ? "pnpm"
          : existsSync(join(root, "yarn.lock")) ? "yarn"
            : existsSync(join(root, "package-lock.json")) || existsSync(join(root, "npm-shrinkwrap.json")) ? "npm"
              : ["npm", "pnpm", "bun", "yarn"].find((candidate) => commandAvailable(candidate, root)) ?? "npm";
    const runner = manager === "yarn" ? "yarn" : `${manager} run`;
    return ["test", "typecheck", "lint", "build"].filter((name) => packageJson.scripts?.[name]).map((name) => {
      const script = packageJson.scripts![name]!;
      const executable = /^\s*([^\s"']+)/.exec(script)?.[1];
      const direct = executable && !/[;&|><`$\r\n]/.test(script) && commandAvailable(executable, root);
      return direct ? script.trim() : `${runner} ${name}`;
    });
  } catch { return []; }
}

function renderSuccess(command: string, result: CommandResult, format: string, io: CliIO): void {
  if (format === "json") io.stdout(JSON.stringify({ schemaVersion: 1, ok: result.exitCode === 0, command, exitCode: result.exitCode, data: result.data ?? null }, null, 2));
  else io.stdout(result.text ?? (result.data === undefined ? "" : JSON.stringify(result.data, null, 2)));
}

function publicSession(state: CliSessionState) {
  return { id: state.id, phase: state.phase, requirement: state.requirement, repositoryRoot: state.repository.root, workspacePath: state.workspacePath, createdAt: state.createdAt, updatedAt: state.updatedAt, agent: state.agent, briefingPath: state.briefingPath, adopted: Boolean(state.adoption), recoveryStash: state.adoption?.stashOid, gate: state.gate ? { passed: state.gate.passed, threshold: state.gate.threshold, reviewedAt: state.gate.reviewedAt, reasons: state.gate.reasons } : undefined };
}

function summary(diff: { files: unknown[]; additions: number; deletions: number }) { return { files: diff.files.length, additions: diff.additions, deletions: diff.deletions }; }
function patchHash(patch: string): string { return createHash("sha256").update(patch).digest("hex"); }
function renderVerification(items: VerificationEvidence[]): string { return items.length ? items.map((item) => `${item.exitCode === 0 ? "PASS" : "FAIL"} ${item.command} (${item.durationMs}ms, ${item.isolation.provider}, network=${item.isolation.network})`).join("\n") : "No verification commands configured."; }
function renderStatus(data: ReturnType<typeof publicSession> & { diff: ReturnType<typeof summary>; active: boolean }): string { return [`Session: ${data.id}${data.active ? " (active)" : ""}`, `Phase: ${data.phase}`, `Requirement: ${data.requirement}`, `Repository: ${data.repositoryRoot}`, `Workspace: ${data.workspacePath}`, `Diff: ${data.diff.files} files, +${data.diff.additions}/-${data.diff.deletions}`, `Gate: ${data.gate ? data.gate.passed ? "PASS" : "FAIL" : "not run"}`].join("\n"); }
function unique<T>(values: T[]): T[] { return [...new Set(values)]; }
function optionPreview(values: string[], name: string): string | undefined { const index = values.lastIndexOf(name); return index >= 0 ? values[index + 1] : undefined; }
function severity(value: string): FindingSeverity { if (!["blocker", "high", "medium", "low", "info"].includes(value)) throw new CliUsageError(`Unsupported severity: ${value}`); return value as FindingSeverity; }
function severityRank(value: FindingSeverity): number { return ({ blocker: 4, high: 3, medium: 2, low: 1, info: 0 })[value]; }
function hasSeverity(findings: Array<{ severity: FindingSeverity; status?: string }>, threshold: FindingSeverity): boolean { return findings.some((item) => (item.status ?? "open") === "open" && severityRank(item.severity) >= severityRank(threshold)); }
function numberOption(value: string | undefined, fallback: number, label: string, allowZero = false): number { if (value === undefined) return fallback; const parsed = Number(value); if (!Number.isInteger(parsed) || parsed < (allowZero ? 0 : 1)) throw new CliUsageError(`${label} must be ${allowZero ? "a non-negative" : "a positive"} integer.`); return parsed; }

interface ParsedArgs { one(name: string): string | undefined; all(name: string): string[]; has(name: string): boolean; }
function parse(values: string[], valueOptions: string[], booleanOptions: string[]): ParsedArgs {
  const map = new Map<string, string[]>();
  const bool = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (booleanOptions.includes(value)) { bool.add(value); continue; }
    if (!valueOptions.includes(value)) throw new CliUsageError(`Unknown option or argument: ${value}`);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) throw new CliUsageError(`Missing value after ${value}`);
    map.set(value, [...(map.get(value) ?? []), next]);
    index += 1;
  }
  const format = map.get("--format")?.at(-1);
  if (format && !["text", "json", "markdown"].includes(format)) throw new CliUsageError(`Unsupported format: ${format}`);
  return { one: (name) => map.get(name)?.at(-1), all: (name) => map.get(name) ?? [], has: (name) => bool.has(name) };
}

function usage(): string {
  return `PatchPilot CLI-first code-change governance

Usage:
  patchpilot work "REQUIREMENT" [--agent codex|claude|aider] [--model NAME] [--review-only]
                  [--allow GLOB] [--verify COMMAND] [--resume ID|last]
  patchpilot work "REQUIREMENT" -- <custom-agent> [args...]
  patchpilot skill install [--target codex|claude|all] [--force]
  patchpilot init [--force]
  patchpilot contract create --requirement TEXT --allow GLOB [--allow GLOB ...]
                             [--symbol NAME] [--protect GLOB] [--invariant TEXT]
                             [--verify COMMAND] [--output FILE]
  patchpilot contract validate|show [--contract FILE]
  patchpilot begin [--contract FILE]
  patchpilot run [lifecycle options] -- <agent-command> [args...]
  patchpilot status|diff|verify|gate|apply|discard [--session ID]
  patchpilot approve --rule RULE_ID --reason TEXT
  patchpilot unapprove --rule RULE_ID
  patchpilot list
  patchpilot gate [--staged | --base REF --head REF] [--contract FILE]
                  [--fail-on SEVERITY] [--no-verify | --allow-no-verification]
  patchpilot inspect|explain [--staged | --base REF --head REF]
  patchpilot sandbox-check --sandbox-image IMAGE

Common options:
  --cwd PATH                 Repository or child path
  --format text|json|markdown
  --quiet                    Suppress successful output
  --config FILE              Alternate .patchpilot.json
  --require-sandbox          Fail closed if isolated verification is unavailable
  --sandbox-image IMAGE      Approved POSIX OCI image

Lifecycle:
  Simple:   patchpilot work "what you want changed"
  Skill:    patchpilot skill install
  contract -> begin/run -> verify -> gate -> apply|discard

Exit codes:
  0 success or passing Gate
  1 policy, verification, or wrapped-Agent failure
  2 usage, configuration, runtime, or sandbox availability error`;
}
