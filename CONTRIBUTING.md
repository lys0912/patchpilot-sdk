# Contributing

Keep PatchPilot headless. New UI examples are welcome, but UI frameworks, databases, and vendor-specific behavior must not enter the core SDK.

Adapter pull requests must state their honest governance level and include conformance tests. A controlled-write adapter also needs a real end-to-end test proving that vendor mutation and shell tools are disabled and that every changed file has PatchPilot evidence.

Run before submitting:

```bash
bun run check
```
