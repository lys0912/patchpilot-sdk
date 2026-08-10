# Validation

The SDK has three validation layers.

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

## Build checks

`bun run check` runs strict TypeScript, the complete test suite, and declaration/JavaScript compilation.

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
