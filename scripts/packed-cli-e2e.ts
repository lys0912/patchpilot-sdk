import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCommand } from "../src/process.js";

const root = resolve(".");
const temporary = await mkdtemp(join(tmpdir(), "patchpilot-packed-e2e-"));
const packed = join(temporary, "packed");
const extracted = join(temporary, "extracted");

try {
  await mkdir(packed, { recursive: true });
  await mkdir(extracted, { recursive: true });
  const pack = await runCommand(process.execPath, ["pm", "pack", "--destination", packed, "--quiet"], root);
  if (pack.exitCode !== 0) throw new Error(`Package creation failed: ${pack.stderr}`);
  const tarballs = (await readdir(packed)).filter((name) => name.endsWith(".tgz"));
  if (tarballs.length !== 1) throw new Error(`Expected one packed tarball, found: ${tarballs.join(", ")}`);
  const extract = await runCommand("tar", ["-xzf", join(packed, tarballs[0]!), "-C", extracted], root);
  if (extract.exitCode !== 0) throw new Error(`Package extraction failed: ${extract.stderr}`);

  const packageRoot = join(extracted, "package");
  const cli = join(packageRoot, "dist", "cli.js");
  const source = await readFile(cli, "utf8");
  if (/from\s+["']arktype["']|require\(["']arktype["']\)/.test(source)) throw new Error("Packed CLI still imports arktype at runtime.");
  const version = await runCommand("node", [cli, "--version"], temporary);
  if (version.exitCode !== 0 || !version.stdout.includes("PatchPilot CLI")) throw new Error(`Packed CLI smoke failed: ${version.stderr}`);

  console.log(JSON.stringify({ passed: true, packedCliBytes: Buffer.byteLength(source), version: version.stdout.trim() }, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
