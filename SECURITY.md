# Security policy

Please report suspected governance bypasses privately to the repository maintainers before opening a public issue.

Examples include path escape, unexpected active mutation tools, unattributed diffs that are not blocked, command allowlist bypass, stale patch application, or sensitive event leakage.

PatchPilot's CLI worktree isolates repository changes, not the wrapped Agent from the host. Docker sandboxing applies to configured verification commands, not automatically to the Agent process. See [docs/security-model.md](docs/security-model.md) before running agents or repository commands on untrusted code.
