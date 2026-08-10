#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { PatchPilot } from "./patchpilot.js";
import { DockerVerificationSandbox } from "./sandbox.js";
import type { ChangeContract, FindingSeverity } from "./types.js";
import { runVerification } from "./verification.js";

const args = process.argv.slice(2);
const command = args[0] && !args[0].startsWith("-") ? args.shift()! : "inspect";

if (command === "--help" || command === "help") {
  usage();
  process.exit(0);
}

if (command !== "inspect" && command !== "explain" && command !== "sandbox-check") {
  console.error(`Unknown PatchPilot command: ${command}`);
  usage();
  process.exit(2);
}

try {
  const options = parseArgs(args);
  const sandbox = options.sandboxImage ? new DockerVerificationSandbox({
    image: options.sandboxImage,
    allowImagePull: options.allowImagePull,
    requireImageDigest: options.requireImageDigest,
  }) : undefined;
  if (command === "sandbox-check") {
    if (!sandbox) throw new Error("sandbox-check requires --sandbox-image IMAGE.");
    const status = await sandbox.detect();
    console.log(JSON.stringify(status, null, 2));
    if (!status.available) process.exitCode = 2;
  } else {
    const cwd = options.cwd ?? process.cwd();
    const verification = [];
    for (const verify of options.verify) {
      verification.push(await runVerification(cwd, verify, "PatchPilot Gate CLI verification", {
        ...(sandbox ? { sandbox } : {}),
        requireSandbox: options.requireSandbox,
      }));
    }
    const contract = options.contractPath
      ? JSON.parse(await readFile(options.contractPath, "utf8")) as Partial<Omit<ChangeContract, "requirement">>
      : undefined;
    const result = await new PatchPilot().inspect({
      cwd,
      ...(options.requirement ? { requirement: options.requirement } : {}),
      ...(options.base ? { base: options.base } : {}),
      ...(options.head ? { head: options.head } : {}),
      ...(options.staged ? { staged: true } : {}),
      ...(contract ? { contract } : {}),
      ...(verification.length ? { verification } : {}),
    });
    if (options.format === "json") console.log(JSON.stringify(result, null, 2));
    else console.log(result.review.markdown);
    if (options.failOn && hasSeverity(result.review.findings, options.failOn)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}

interface CliOptions {
  cwd?: string;
  requirement?: string;
  base?: string;
  head?: string;
  staged: boolean;
  format: "text" | "json" | "markdown";
  failOn?: FindingSeverity;
  verify: string[];
  contractPath?: string;
  sandboxImage?: string;
  requireSandbox: boolean;
  allowImagePull: boolean;
  requireImageDigest: boolean;
}

function parseArgs(values: string[]): CliOptions {
  const parsed: CliOptions = { staged: false, format: "text", verify: [], requireSandbox: false, allowImagePull: false, requireImageDigest: false };
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (value === "--staged") { parsed.staged = true; continue; }
    if (value === "--require-sandbox") { parsed.requireSandbox = true; continue; }
    if (value === "--allow-image-pull") { parsed.allowImagePull = true; continue; }
    if (value === "--require-image-digest") { parsed.requireImageDigest = true; continue; }
    if (value === "--help") { usage(); process.exit(0); }
    const next = values[index + 1];
    if (!next) throw new Error(`Missing value after ${value}`);
    index += 1;
    if (value === "--cwd") parsed.cwd = next;
    else if (value === "--requirement") parsed.requirement = next;
    else if (value === "--base") parsed.base = next;
    else if (value === "--head") parsed.head = next;
    else if (value === "--verify") parsed.verify.push(next);
    else if (value === "--contract") parsed.contractPath = next;
    else if (value === "--sandbox-image") parsed.sandboxImage = next;
    else if (value === "--format") {
      if (!["text", "json", "markdown"].includes(next)) throw new Error(`Unsupported format: ${next}`);
      parsed.format = next as "text" | "json" | "markdown";
    } else if (value === "--fail-on") {
      if (!["blocker", "high", "medium", "low", "info"].includes(next)) throw new Error(`Unsupported severity: ${next}`);
      parsed.failOn = next as FindingSeverity;
    } else throw new Error(`Unknown option: ${value}`);
  }
  return parsed;
}

function hasSeverity(findings: Array<{ severity: FindingSeverity; status?: string }>, threshold: FindingSeverity): boolean {
  const rank: Record<FindingSeverity, number> = { blocker: 4, high: 3, medium: 2, low: 1, info: 0 };
  return findings.some((item) => (item.status ?? "open") === "open" && rank[item.severity] >= rank[threshold]);
}

function usage(): void {
  console.log(`PatchPilot Gate

Usage:
  patchpilot inspect [--cwd PATH] [--staged | --base REF --head REF]
                     [--requirement TEXT] [--contract FILE] [--format text|json]
                     [--verify COMMAND] [--sandbox-image IMAGE --require-sandbox]
                     [--require-image-digest] [--allow-image-pull]
                     [--fail-on SEVERITY]
  patchpilot explain [same options] [--format markdown|json]
  patchpilot sandbox-check --sandbox-image IMAGE [--require-image-digest]
                           [--allow-image-pull]
`);
}
