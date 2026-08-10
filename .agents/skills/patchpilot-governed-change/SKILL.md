---
name: patchpilot-governed-change
description: Implement or review a small, evidence-backed code change with PatchPilot governance. Use when a user asks for a minimal or safety-critical patch, a change contract, file/symbol/budget enforcement, protected-path controls, isolated verification, PatchPilot Gate inspection, or a review-ready change narrative.
---

# PatchPilot Governed Change

Turn a request into a narrow change contract, make only justified edits, verify repository code with explicit isolation evidence, and inspect the actual diff with PatchPilot Gate.

This skill supplies a disciplined workflow. It does not itself create an operating-system boundary. Use PatchPilot's controlled-write SDK path for pre-write enforcement and its Docker verification sandbox for system isolation.

## Establish the contract

1. Read the repository instructions, requirement or PRD, relevant code, tests, and current Git status. Preserve unrelated user changes.
2. State the intended behavior, non-goals, invariants, likely files and symbols, protected paths, and acceptance checks.
3. Create a temporary JSON contract using the schema and examples in `references/contract-and-gate.md`. Do not commit the contract unless repository policy requests it.
4. Choose the smallest credible file and line budget. Never inflate a budget merely to make the current patch pass.
5. Validate the contract before editing:

   `node <skill-dir>/scripts/validate-contract.mjs <contract.json>`

   Use `bun` in place of `node` when Bun is the repository's available JavaScript runtime.

Stop for user approval if the requirement is materially ambiguous, a protected path must change, or the necessary work exceeds the confirmed contract.

## Choose the enforcement path

- For PatchPilot-run agent work, use a `controlled-write` adapter. Deny scope expansion by default and require explicit approval for each expansion.
- For an existing local diff or edits made by the current host agent, use the contract as a working constraint and run PatchPilot Gate afterward. Be explicit that this detects violations after the edit; it does not retroactively provide pre-write enforcement.
- Never describe an `observe-only` or post-diff workflow as prevention.

## Make the change

1. Edit only allowed files and, when specified, allowed symbols.
2. Keep public behavior, APIs, dependencies, generated files, and formatting unchanged unless the requirement explicitly includes them.
3. Add the smallest focused test that proves the requested behavior and preserves named invariants.
4. Re-check the diff after each meaningful edit. Revert incidental churn rather than expanding the contract around it.
5. Treat new dependencies, lockfile changes, migrations, CI files, secrets, and release configuration as separate approval boundaries.

## Verify with truthful isolation

Treat repository test and build commands as untrusted code.

- For an untrusted or team-controlled repository, use an approved POSIX OCI image pinned by digest, pass `--require-sandbox`, and keep Docker networking disabled. First run `patchpilot sandbox-check`.
- If required isolation is unavailable, stop and report the missing runtime or image. Do not silently execute the command on the host.
- Permit host verification only when the user or repository policy explicitly accepts it. Report it as `host-process`, not sandboxed.
- Never inject host credentials, home directories, Docker sockets, package-registry tokens, or broad environment inheritance into the verification container.

Use exact allowlisted commands. Do not use shell operators, command substitution, or dynamically constructed command strings.

## Inspect the real diff

Run PatchPilot Gate against the correct Git surface:

- working tree for local uncommitted work;
- `--staged` for a commit candidate;
- `--base <ref> --head <ref>` for a branch or pull request.

Pass the requirement and contract. Attach each verification command with its isolation configuration. Fail the gate at the team's chosen severity, normally `high`.

Address open findings by reducing or correcting the patch. Dismiss a finding only with a concrete owner-approved reason. Re-run verification and Gate after any code change.

## Report evidence

Finish with:

- behavior before and after;
- changed files and symbols;
- contract and budget result;
- verification commands, exit results, and isolation provider/network/image;
- remaining risks, unverified behavior, and open or dismissed findings;
- Git commit or pull request status only if those actions actually succeeded.

Never claim “safe,” “secure,” or “fully isolated” from passing tests alone. State the enforced boundary and its remaining trusted components.
