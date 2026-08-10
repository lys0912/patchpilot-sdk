# Security policy

Please report suspected governance bypasses privately to the repository maintainers before opening a public issue.

Examples include path escape, unexpected active mutation tools, unattributed diffs that are not blocked, command allowlist bypass, stale patch application, or sensitive event leakage.

PatchPilot is not an OS sandbox. See [docs/security-model.md](docs/security-model.md) before running agents or repository test commands on untrusted code.
