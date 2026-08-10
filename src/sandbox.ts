import { basename, isAbsolute, resolve } from "node:path";
import { runCommand, type CommandResult } from "./process.js";
import type { SandboxCommandInput, SandboxCommandResult, SandboxStatus, VerificationSandbox } from "./types.js";

export interface SandboxCommandRunner {
  (command: string, args: string[], cwd: string, signal?: AbortSignal): Promise<CommandResult>;
}

export interface DockerVerificationSandboxOptions {
  /** A host-approved image containing the project's test runtime. */
  image: string;
  dockerPath?: string;
  /** Defaults to false so verification cannot silently download code. */
  allowImagePull?: boolean;
  /** Require an immutable image reference such as image@sha256:.... */
  requireImageDigest?: boolean;
  /** Defaults to none. Set a named Docker network only when tests require it. */
  network?: string;
  memoryMb?: number;
  cpus?: number;
  pidsLimit?: number;
  tmpfsMb?: number;
  timeoutMs?: number;
  user?: string;
  environment?: Record<string, string>;
  /** Trusted injection point for tests or a host-specific Docker transport. */
  runner?: SandboxCommandRunner;
}

/**
 * Runs verification in an ephemeral, network-denied Docker container.
 * Only the isolated task worktree is mounted. The original repository,
 * host environment, Docker socket, credentials, and home directory are not.
 */
export class DockerVerificationSandbox implements VerificationSandbox {
  readonly id = "docker";
  readonly options: Readonly<DockerVerificationSandboxOptions>;
  readonly #runner: SandboxCommandRunner;

  constructor(options: DockerVerificationSandboxOptions) {
    if (!options.image.trim()) throw new Error("Docker sandbox image is required.");
    this.options = { ...options };
    this.#runner = options.runner ?? runCommand;
  }

  async detect(): Promise<SandboxStatus> {
    const docker = this.options.dockerPath ?? "docker";
    if (this.options.requireImageDigest && !/@sha256:[a-f0-9]{64}$/i.test(this.options.image)) {
      return {
        available: false,
        provider: this.id,
        detail: `Sandbox image must be pinned by sha256 digest: ${this.options.image}`,
        image: this.options.image,
      };
    }
    try {
      const version = await this.#runner(docker, ["version", "--format", "{{.Server.Version}}"], process.cwd());
      if (version.exitCode !== 0) return { available: false, provider: this.id, detail: version.stderr.trim() || "Docker daemon is unavailable.", image: this.options.image };
      const image = await this.#runner(docker, ["image", "inspect", this.options.image, "--format", "{{.Id}}"], process.cwd());
      if (image.exitCode !== 0 && !this.options.allowImagePull) {
        return { available: false, provider: this.id, detail: `Sandbox image ${this.options.image} is not installed and image pulls are disabled.`, image: this.options.image };
      }
      return {
        available: true,
        provider: this.id,
        detail: image.exitCode === 0
          ? `Docker ${version.stdout.trim()} with local image ${this.options.image}.`
          : `Docker ${version.stdout.trim()}; image ${this.options.image} may be pulled by explicit host policy.`,
        image: image.stdout.trim() || this.options.image,
      };
    } catch (error) {
      return { available: false, provider: this.id, detail: error instanceof Error ? error.message : String(error), image: this.options.image };
    }
  }

  async run(input: SandboxCommandInput): Promise<SandboxCommandResult> {
    const status = await this.detect();
    if (!status.available) throw new Error(`PatchPilot Docker sandbox is unavailable: ${status.detail}`);
    const cwd = resolve(input.cwd);
    if (cwd.includes(",")) throw new Error("Docker sandbox workspace paths cannot contain commas.");
    const docker = this.options.dockerPath ?? "docker";
    const containerName = `patchpilot-${crypto.randomUUID().slice(0, 12)}`;
    const network = this.options.network ?? "none";
    const executable = containerExecutable(input.executable);
    const user = this.options.user ?? defaultContainerUser();
    const args = [
      "run", "--rm", "--init", "--name", containerName,
      "--pull", this.options.allowImagePull ? "missing" : "never",
      "--network", network,
      "--read-only",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges:true",
      "--pids-limit", String(this.options.pidsLimit ?? 256),
      "--memory", `${this.options.memoryMb ?? 1024}m`,
      "--cpus", String(this.options.cpus ?? 2),
      "--ulimit", "nofile=1024:1024",
      "--tmpfs", `/tmp:rw,noexec,nosuid,nodev,size=${this.options.tmpfsMb ?? 256}m`,
      "--user", user,
      "--mount", `type=bind,src=${cwd},dst=/input,readonly`,
      "--mount", "type=volume,dst=/workspace,volume-nocopy",
      "--workdir", "/workspace",
      "--env", "CI=1",
      "--env", "HOME=/tmp",
      "--env", "TMPDIR=/tmp",
      ...environmentArgs(this.options.environment ?? {}),
      "--entrypoint", "/bin/sh",
      status.image ?? this.options.image,
      "-c", "cp -a /input/. /workspace/ && exec \"$@\"",
      "patchpilot-sandbox",
      executable,
      ...input.args,
    ];
    const controller = new AbortController();
    const onAbort = () => controller.abort(input.signal?.reason);
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error(`Sandbox verification exceeded ${this.options.timeoutMs ?? 600_000}ms.`)), this.options.timeoutMs ?? 600_000);
    try {
      const result = await this.#runner(docker, args, cwd, controller.signal);
      if (result.exitCode === 125) throw new Error(`Docker could not start the verification sandbox: ${result.stderr.trim()}`);
      return {
        ...result,
        isolation: {
          sandboxed: true,
          provider: this.id,
          network: network === "none" ? "none" : "restricted",
          detail: `Ephemeral container; host workspace mounted read-only and copied to an anonymous volume; read-only root; capabilities dropped; no-new-privileges; ${this.options.memoryMb ?? 1024}MB memory; ${this.options.cpus ?? 2} CPUs; ${this.options.pidsLimit ?? 256} PIDs.`,
          image: status.image ?? this.options.image,
        },
      };
    } catch (error) {
      try { await this.#runner(docker, ["rm", "-f", containerName], cwd); } catch { /* best-effort cleanup */ }
      throw error;
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }
}

function containerExecutable(value: string): string {
  if (!isAbsolute(value)) return value;
  return basename(value).replace(/\.exe$/i, "");
}

function defaultContainerUser(): string {
  if (process.platform !== "win32" && process.getuid && process.getgid) return `${process.getuid()}:${process.getgid()}`;
  return "1000:1000";
}

function environmentArgs(environment: Record<string, string>): string[] {
  return Object.entries(environment).flatMap(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid sandbox environment variable name: ${key}`);
    if (value.includes("\0")) throw new Error(`Sandbox environment variable ${key} contains a null byte.`);
    return ["--env", `${key}=${value}`];
  });
}
