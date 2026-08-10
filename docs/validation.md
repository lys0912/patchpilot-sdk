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
- team write guards and post-diff inspectors;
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

The final local run used `deepseek/deepseek-v4-flash`, changed two files (`+17/-3`), captured two governed mutations, ran three passing behavior tests, generated a CR narrative, applied the patch, and passed the post-apply test. Its persisted active-tool evidence was:

- understand/review: `read`, `grep`, `glob`, `lsp`;
- execute: the same read tools plus `pp_edit_file`, `pp_write_file`, `pp_delete_file`, `pp_run_verification`, and `pp_read_diff`;
- no built-in `edit`, `write`, `bash`, `eval`, `task`, or `hub` call.

The quality analyzer also identifies when test growth is disproportionate to the production change instead of treating all passing-test volume as automatically ideal.
