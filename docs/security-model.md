# Security model

PatchPilot is a code-change governance boundary, not a complete operating-system sandbox.

## Enforced by the OMP adapter

- coding sessions do not receive OMP's built-in edit, write, shell, eval, or delegation tools;
- host write tools canonicalize paths and reject workspace escapes;
- protected paths and confirmed file scope are checked before mutation;
- file and AST symbol scope expansion becomes an approval request;
- change-budget violations roll back the latest write;
- agent-selected verification commands are rejected unless the exact command is in the confirmed contract;
- verification processes are started without a shell;
- the final diff must reconcile with governed-write evidence;
- patches are created in detached Git worktrees;
- apply refuses a changed HEAD or dirty original repository.

## Host responsibilities

- run untrusted repositories in an OS/container sandbox: approved test scripts are repository code and may execute arbitrary behavior;
- protect model credentials and redact sensitive event data before persistence;
- decide which repositories and verification commands are trusted;
- archive or replicate the included local JSON/JSONL audit storage when remote durability is required;
- implement authorization around approvals and `apply()`;
- add read isolation if agents must not see every tracked file. The current OMP read tools can inspect the governed worktree.

## Explicit non-goals for 0.1

- malware containment;
- secret scanning or data-loss prevention by default;
- network egress filtering;
- multi-tenant isolation;
- guaranteed semantic correctness of model-generated code.

Team `writeGuards`, `inspectors`, and custom tool implementations are trusted host code. Custom tools should mutate only through the supplied governed context; in-process JavaScript extensions cannot be sandboxed from deliberately importing filesystem APIs. These extensions do not replace process isolation.
