# Validation

The Windows acceptance run also exercises a real globally installed package with Codex CLI: an intentional relative `apply_patch` against the original repository is denied before execution, while absolute edits under the governed workspace pass; the Agent then runs `patchpilot retry --apply`, the Gate passes, the exact patch is promoted, and the fixture's Node tests pass in the original repository. This caught and fixed real compatibility issues in matcher syntax, Hook document shape, worktree metadata access, launcher quoting, and post-Apply panel behavior that protocol-only tests did not expose.

PatchPilot has deterministic CLI/SDK tests, black-box CLI validation, an optional real-model SDK test, package validation, and environment-specific Docker validation.

## Unit and integration suite

`bun run test` verifies:

- adapter manifest conformance;
- exact and recursive file-scope matching;
- full understand/confirm/run/review/apply lifecycle;
- original-repository isolation before apply;
- out-of-scope approval events;
- immediate rollback on budget violation;
- final-diff blocking when an adapter bypasses governed write tools;
- path-traversal rejection before filesystem mutation;
- dirty-repository rejection before task execution;
- verification shell-operator rejection;
- Docker sandbox argument hardening, read-only host input, anonymous execution storage, environment allowlisting, and immutable-image policy;
- fail-closed verification with no host retry when isolation is required or container startup fails;
- automatic task verification routing through the configured isolation provider;
- truthful host-fallback isolation evidence when fallback is explicitly allowed;
- automatic worktree cleanup after adapter failure;
- refusal to apply after concurrent user changes appear;
- team write guards and post-diff inspectors;
- symbol-scope rejection before a write is accepted;
- custom tools using the governed mutation context;
- follow-up turns, finding resolution, and single-file revert;
- restart recovery and append-only audit parsing;
- working-tree, untracked-file, and staged static inspection;
- AST metrics and rich CR report fields;
- disproportionate test-expansion detection;
- passing verification evidence and CR narrative generation.
- contract validation for path traversal, catch-all scopes, pre-filled approvals, invalid budgets, and shell operators;
- CLI initialization, contract creation, session persistence, arbitrary Agent wrapping, and durable audit events;
- non-zero Agent quarantine, scope/budget blocking, blocker-approval refusal, and audited non-blocker exceptions;
- patch-hash binding for verification and Gate evidence;
- exact reviewed-patch application and stale-patch rejection;
- stateless CI's explicit-contract requirement and stable JSON/exit-code behavior;
- symlink-safe working-tree inspection that does not follow an untracked link outside the repository.
- one-command clean-repository work with complete contract prompt injection;
- automatic adoption of tracked/staged/untracked WIP through a retained recovery stash;
- exact WIP restoration when an adopted session is discarded;
- Codex exec continuation argument construction and review-only retention;
- runtime bootstrapping through Git's local exclude without creating tracked configuration.
- safe companion-scope inference for conventional and root-level projects;
- npm, pnpm, Yarn, and Bun verification-runner selection;
- Agent executable preflight before WIP is moved;
- parameter-safe Windows launch construction for Store aliases and `.cmd` shims;
- standard-input Codex briefing delivery and explicit model selection;
- bundled Skill installation into Codex and Claude user-level discovery directories.
- high-severity detection of broad, unrelated test-fixture literal rewrites.
- idempotent Codex Hook installation that preserves unrelated user Hook groups;
- synchronous pre-tool rejection for original-repository, workspace-escape, protected, and out-of-contract writes;
- live original-repository mutation detection and wrapped-Agent abort signaling;
- human-readable protection panels with blocking reasons and one next action;
- orphaned-session recovery and fresh verification/Gate/apply retry;
- combined Skill/Hook setup and environment doctor output.

## Build checks

`bun run check` runs strict TypeScript, the complete test suite, declaration/JavaScript compilation, and the real CLI black-box fixture.

`bun run e2e:package` creates the actual package tarball in a temporary directory, extracts it away from repository dependencies, asserts that the bundled CLI has no runtime `arktype` import, and executes its version command from the unrelated directory. This catches global-install dependency-hoisting failures that source-tree tests cannot reveal.

## Real CLI end to end

`bun run e2e:cli` builds the published entry point and invokes `dist/cli.js` as an external process. It creates a clean temporary repository and exercises one-command `work`, automatic contract creation, a wrapped external process, verification, Gate, exact-patch apply, and historical status. It checks the JSON protocol, process exit codes, original-repository result, durable terminal session, and unexpected changes before removing the fixture.

This test is deterministic and does not require an Agent account or network access.

## Live installed-Agent acceptance

Release acceptance also installs the packed `.tgz` through the user's global package runner, installs the bundled Skill at user scope, clones an unrelated public Git project, establishes its original test baseline, creates realistic in-progress work, and lets an authenticated external Agent continue the task through `patchpilot work`. The acceptance checks WIP recovery, inferred scope, prompt contract injection, project-native verification, Gate evidence, exact-patch application, and the final repository tests. A second run explicitly invokes the globally installed Skill from Codex to cover active-Agent mode.

The 2026-08-12 Windows acceptance used `codex-cli 0.142.5` with `gpt-5.4` against a fresh clone of `sindresorhus/yocto-queue`. PatchPilot adopted an in-progress `dequeueMany` change, launched the real authenticated Codex process, applied only the passing reviewed patch, and the project's native `npm test` completed with 11 passing tests. Review of the real patch also exposed unrelated rewrites of existing test literals; that finding produced the new high-severity `quality.test-fixture-churn` rule, after which the unrelated fixture churn was removed and the five intended files still passed all 11 tests.

The global Skill was then installed into both the Codex and Claude user discovery directories and explicitly invoked from Codex in a separate clean Node project. Codex created a package-manager store in the original project and dependency artifacts in the governed workspace despite the Skill instructions. PatchPilot did not apply the patch: the Gate reported protected-file, dependency-graph, stale-verification, and original-repository-change failures. The session was discarded and the original project returned to a clean state with its baseline test passing. This failure-closed result directly added tool-level original-repository dirtiness detection, direct execution of safe existing package scripts, stronger no-install/no-mirror Skill rules, and local-clone fallback for Windows worktree ownership failures.

Claude Code was not installed on that machine, so its user-level Skill layout and CLI profile are covered structurally but a live authenticated Claude execution is not claimed. The Codex default configured model was not supported by the installed older CLI; acceptance therefore used the explicit `--model gpt-5.4` passthrough rather than silently substituting a model.

This live acceptance is environment-dependent and is reported separately from deterministic CI. An unavailable Agent is recorded as not covered, never as a pass.

## Real OMP end to end

`bun run e2e:omp` creates a clean catalog repository and sends this intentionally short requirement to a locally authenticated OMP model:

> 商品列表增加可选的最低价格筛选，保留现有最高价格筛选和返回顺序。

The test fails unless all of the following are true:

- intent analysis identifies relevant repository files;
- the implementation changes only `src/**` and `tests/**`;
- every changed file has governed-write evidence;
- no built-in OMP mutation, shell, eval, or delegation tool runs;
- the confirmed two-file and line budgets are respected;
- repository tests pass in the isolated worktree;
- the independent review contains an execution flow and oral CR brief;
- the reviewed patch applies cleanly to the original repository;
- tests pass again after apply.

A release validation run using `deepseek/deepseek-v4-flash` changed only the intended source and test files, captured governed mutations for both files, passed focused behavior tests, generated a CR narrative, applied the patch, and passed the post-apply test. Exact line and test counts vary because the real model run is intentionally nondeterministic. Its persisted active-tool evidence was:

- understand/review: `read`, `grep`, `glob`, `lsp`;
- execute: the same read tools plus `pp_edit_file`, `pp_write_file`, `pp_delete_file`, `pp_run_verification`, and `pp_read_diff`;
- no built-in `edit`, `write`, `bash`, `eval`, `task`, or `hub` call.

The quality analyzer also identifies when test growth is disproportionate to the production change instead of treating all passing-test volume as automatically ideal.

## Companion Skill validation

The repository Skill at `.agents/skills/patchpilot-governed-change` is scaffolded and validated with the official Codex `skill-creator` workflow. Its deterministic contract validator is tested with both a valid narrow contract and an invalid contract containing a catch-all scope, pre-filled approvals, invalid budgets, missing invariants, and shell operators. The invalid case must exit with status 2.

The local development machine used for this release does not have Docker or WSL installed, so Docker command construction and fail-closed behavior are covered with an injected runner rather than a live daemon. A Docker-equipped release runner must additionally execute `patchpilot sandbox-check` and a real containerized fixture before claiming live-container validation.
