#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

const path = process.argv[2];
if (!path || process.argv.includes("--help")) {
  console.error("Usage: node validate-contract.mjs <contract.json>");
  process.exit(path ? 0 : 2);
}

let contract;
try {
  contract = JSON.parse(await readFile(path, "utf8"));
} catch (error) {
  fail(`Cannot read valid JSON from ${path}: ${message(error)}`);
}

const errors = [];
const warnings = [];
if (!contract || typeof contract !== "object" || Array.isArray(contract)) errors.push("contract must be a JSON object");
if (typeof contract?.requirement !== "string" || !contract.requirement.trim()) errors.push("requirement must be a non-empty string");

const allowedFiles = stringArray("allowedFiles", { required: true });
const protectedFiles = stringArray("protectedFiles", { required: true });
const mustNotChange = stringArray("mustNotChange", { required: true });
const verificationCommands = stringArray("verificationCommands", { required: true, allowEmpty: true });
stringArray("allowedSymbols", { allowEmpty: true });
const approvedFiles = stringArray("approvedFiles", { allowEmpty: true });
const approvedSymbols = stringArray("approvedSymbols", { allowEmpty: true });

for (const [field, values] of [["allowedFiles", allowedFiles], ["protectedFiles", protectedFiles], ["approvedFiles", approvedFiles]]) {
  for (const value of values) {
    if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) errors.push(`${field} contains an absolute path: ${value}`);
    if (value.split(/[\\/]/).includes("..")) errors.push(`${field} contains path traversal: ${value}`);
    if (value.includes("\\")) warnings.push(`${field} should use POSIX-style separators: ${value}`);
  }
}

for (const value of allowedFiles) {
  if (["*", "**", "**/*", ".", "./**"].includes(value)) errors.push(`allowedFiles is too broad: ${value}`);
  if (value === ".git" || value.startsWith(".git/")) errors.push(`allowedFiles must not include Git metadata: ${value}`);
}

if (approvedFiles.length || approvedSymbols.length) errors.push("initial approvedFiles and approvedSymbols must be empty; record approvals only after confirmation");
if (!mustNotChange.length) errors.push("mustNotChange must name at least one observable invariant");

for (const command of verificationCommands) {
  if (/[;&|><`$\r\n]/.test(command)) errors.push(`verificationCommands contains a shell operator: ${command}`);
  if (!command.trim()) errors.push("verificationCommands contains an empty command");
}

const budget = contract?.budget;
if (!budget || typeof budget !== "object" || Array.isArray(budget)) {
  errors.push("budget must be an object");
} else {
  positiveInteger(budget.files, "budget.files");
  positiveInteger(budget.additions, "budget.additions");
  nonNegativeInteger(budget.deletions, "budget.deletions");
}

if (errors.length) {
  for (const error of errors) console.error(`ERROR: ${error}`);
  for (const warning of warnings) console.error(`WARN: ${warning}`);
  process.exit(2);
}

console.log(JSON.stringify({
  valid: true,
  requirement: contract.requirement,
  allowedFiles: allowedFiles.length,
  protectedFiles: protectedFiles.length,
  invariants: mustNotChange.length,
  verificationCommands: verificationCommands.length,
  budget,
  warnings,
}, null, 2));

function stringArray(field, options = {}) {
  const value = contract?.[field];
  if (value === undefined && !options.required) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    errors.push(`${field} must be an array of strings`);
    return [];
  }
  if (!options.allowEmpty && value.length === 0) errors.push(`${field} must not be empty`);
  if (new Set(value).size !== value.length) errors.push(`${field} contains duplicates`);
  return value;
}

function positiveInteger(value, field) {
  if (!Number.isInteger(value) || value <= 0) errors.push(`${field} must be a positive integer`);
}

function nonNegativeInteger(value, field) {
  if (!Number.isInteger(value) || value < 0) errors.push(`${field} must be a non-negative integer`);
}

function fail(value) {
  console.error(`ERROR: ${value}`);
  process.exit(2);
}

function message(error) {
  return error instanceof Error ? error.message : String(error);
}
