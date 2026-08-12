# Contributing

Keep PatchPilot headless and CLI-first. New UI examples are welcome, but UI frameworks, databases, and vendor-specific behavior must not enter the CLI or core SDK.

CLI changes must preserve the versioned JSON envelope and exit-code meanings, avoid shell invocation for wrapped Agent arguments, keep runtime state under `.patchpilot/`, and include black-box coverage when they affect the installed entry point. Security-boundary descriptions must distinguish Git worktree isolation, Docker verification isolation, and host-process permissions.

Adapter pull requests must state their honest governance level and include conformance tests. A controlled-write adapter also needs a real end-to-end test proving that vendor mutation and shell tools are disabled and that every changed file has PatchPilot evidence.

Run before submitting:

```bash
bun run check
```

Run `bun run e2e:omp` separately when changing the optional real-model controlled-write adapter. Run a live Docker smoke test on a Docker-equipped release runner when changing sandbox behavior.
