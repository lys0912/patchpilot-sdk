import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PatchPilot } from "../src/index.js";
import { createOmpAdapter } from "../src/omp.js";
import { git, runCommand } from "../src/process.js";

const artifactRoot = resolve("artifacts", `omp-e2e-${Date.now()}`);
const repository = join(artifactRoot, "catalog-app");
await mkdir(join(repository, "src"), { recursive: true });
await mkdir(join(repository, "tests"), { recursive: true });
await writeFile(join(repository, "src", "catalog.ts"), [
  "export type Product = { id: string; price: number };",
  "", "export function filterProducts(products: Product[], maximumPrice?: number): Product[] {",
  "  if (maximumPrice === undefined) return products;",
  "  return products.filter((product) => product.price <= maximumPrice);",
  "}", "",
].join("\n"));
await writeFile(join(repository, "tests", "catalog.test.ts"), [
  "import { expect, test } from 'bun:test';",
  "import { filterProducts } from '../src/catalog';", "",
  "test('keeps the existing maximum price behavior', () => {",
  "  const products = [{ id: 'a', price: 10 }, { id: 'b', price: 30 }];",
  "  expect(filterProducts(products, 20)).toEqual([{ id: 'a', price: 10 }]);",
  "});", "",
].join("\n"));
await writeFile(join(repository, "package.json"), JSON.stringify({ name: "patchpilot-catalog-e2e", private: true, type: "module" }, null, 2));
await git(repository, "init");
await git(repository, "config", "user.email", "patchpilot@example.invalid");
await git(repository, "config", "user.name", "PatchPilot E2E");
await git(repository, "add", ".");
await git(repository, "commit", "-m", "catalog fixture");

const adapter = createOmpAdapter();
const status = await adapter.detect();
if (!status.authenticated) throw new Error(`OMP is not ready: ${status.detail}`);

const audit: Array<{ type: string; data: Record<string, unknown> }> = [];
const task = await new PatchPilot({
  adapter,
  dataDirectory: join(artifactRoot, "patchpilot-data"),
  onEvent(event) { audit.push({ type: event.type, data: event.data }); },
}).createTask({
  cwd: repository,
  requirement: "商品列表增加可选的最低价格筛选，保留现有最高价格筛选和返回顺序。",
});

const intent = await task.understand();
const answers = Object.fromEntries(intent.ambiguities.filter((item) => item.blocking).map((item) => [item.id, item.recommended ?? item.options[0] ?? "保持现有行为并采用最小改动"]));
await task.confirmIntent({
  answers,
  allowedFiles: ["src/**", "tests/**"],
  protectedFiles: ["package.json", "**/package.json", "**/*lock*", ".env*"],
  budget: { files: 2, additions: 80, deletions: 30 },
  verificationCommands: [`"${process.execPath}" test`],
});

const result = await task.runToCompletion({
  approvalHandler(request) {
    const approved = /^(src|tests)\//.test(request.target);
    return { approved, reason: approved ? "E2E host allows source and test files." : "E2E host denies non-source scope." };
  },
});

if (!result.diff.files.length) throw new Error("OMP produced no implementation diff.");
if (result.diff.files.some((file) => !/^(src|tests)\//.test(file.path))) throw new Error(`OMP changed an unexpected file: ${result.diff.files.map((file) => file.path).join(", ")}`);
const governedWrites = audit.filter((event) => event.type === "change.applied");
if (governedWrites.length < result.diff.files.length) throw new Error(`Governance attestation failed: ${governedWrites.length} governed writes for ${result.diff.files.length} changed files.`);
const forbiddenTools = audit
  .filter((event) => event.type === "tool.started")
  .map((event) => String(event.data.tool ?? ""))
  .filter((tool) => ["bash", "edit", "write", "ast_edit", "eval", "task", "hub"].includes(tool));
if (forbiddenTools.length) throw new Error(`OMP activated a forbidden mutation tool: ${[...new Set(forbiddenTools)].join(", ")}`);
if (!result.verification.some((item) => item.exitCode === 0)) throw new Error("No passing verification evidence was captured.");
if (!result.review.executionFlow.length || !result.review.oralBrief) throw new Error("The independent CR narrative is incomplete.");
for (const finding of result.review.findings.filter((item) => (item.status ?? "open") === "open" && item.ruleId === "api.signature")) {
  task.dismissFinding(finding.id, "The E2E requirement explicitly adds an optional filter parameter to this API.");
}
if (result.review.readiness === "blocked") throw new Error(`Governed review blocked the patch:\n${result.review.markdown}`);
if (result.review.readiness !== "ready") throw new Error(`Governed review still needs attention:\n${result.review.markdown}`);

await task.apply();
const appliedTest = await runCommand(process.execPath, ["test"], repository);
if (appliedTest.exitCode !== 0) throw new Error(`Applied repository tests failed:\n${appliedTest.stdout}\n${appliedTest.stderr}`);

const report = {
  passed: true,
  adapter: { manifest: adapter.manifest, status },
  taskId: task.id,
  repository,
  intent,
  contract: task.contract,
  diff: result.diff,
  verification: result.verification,
  review: result.review,
  auditSummary: Object.fromEntries([...new Set(audit.map((event) => event.type))].map((type) => [type, audit.filter((event) => event.type === type).length])),
  activeToolSets: audit.filter((event) => event.type === "notice" && Array.isArray(event.data.activeTools)).map((event) => ({ mode: event.data.governance, tools: event.data.activeTools })),
  toolCallSummary: Object.fromEntries([...new Set(audit.filter((event) => event.type === "tool.started").map((event) => String(event.data.tool)))].map((tool) => [tool, audit.filter((event) => event.type === "tool.started" && String(event.data.tool) === tool).length])),
  governedWriteCount: governedWrites.length,
  appliedVerification: { exitCode: appliedTest.exitCode, output: `${appliedTest.stdout}${appliedTest.stderr}`.trim() },
};
const reportPath = join(artifactRoot, "e2e-report.json");
await writeFile(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ passed: true, reportPath, model: status.model, files: result.diff.files, readiness: result.review.readiness, score: result.review.score }, null, 2));
