# Architecture

```mermaid
flowchart TB
  Panel[Web panel] --> API
  CLI --> API
  Agent[Other agents] --> MCP[MCP server] --> API
  API[Fastify API] --> Store
  Worker --> Store[(PostgreSQL)]
  Worker --> Pipeline
  Pipeline --> Adapter[Agent adapter] --> Claude[Claude Code]
  Pipeline --> Workspace[Git worktrees and checks]
```

| Directory                                 | Responsibility                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `src/core`                                | Rules without I/O: state machine, limits, diff guard, catches, prompts, report   |
| `src/engine`                              | `Pipeline` runs one step, `Worker` leases tasks, `Actions` holds human decisions |
| `src/store`                               | Tables, migrations and every query                                               |
| `src/workspace`                           | Child processes, git and checks                                                  |
| `src/agents`                              | The `Agent` interface and the Claude Code adapter                                |
| `src/server`, `src/cli`, `src/mcp`, `web` | Ways in. None of them contains pipeline logic                                    |

## One step at a time

A task's status names the step that has to run next. The worker

1. leases the oldest task with work to do, using `FOR UPDATE SKIP LOCKED`,
2. calls `Pipeline.step`, which returns the next status and the fields to change,
3. writes both in one compare-and-set on the old status and the lease.

`src/core/machine.ts` lists every allowed move. The store rejects all others.

## Leases, cancelling and crashes

A lease lasts 20 seconds and is renewed every 2 seconds while a step runs. The renewal only succeeds
if the task still has the same status and owner, so one mechanism covers three cases:

- **Cancelled.** The status changed, the renewal fails, and the worker kills the agent's process
  group. The late result can't be written, because the compare-and-set fails too.
- **Crashed.** Nobody renews. After at most 20 seconds another worker leases the task and runs the
  same step again.
- **Shut down.** The worker stops its steps and releases the leases at once.

A run that was stopped by any of these is stored as `interrupted`, not as `failed`.

Running a step again is safe because every step starts from a checkpoint. A successful
implementation is committed and its hash stored as `headSha`. Before each step the worktree is reset
to that commit, which discards half-written edits. The reviewer, the checks and the push all use
`headSha`, so what is published is exactly what was reviewed.

Ignored files, such as `node_modules`, survive that reset, because agents read them. They don't
reach the checks: every check run gets a new worktree of the checkpoint and runs `setup` in it.
Cleaning the old one would not be enough. Ignored files, nested repositories and flags in the git
index can all hide something that no diff shows.

Known limits:

- A run that was cut off reports no cost, so the total can be too low after a crash or a
  cancellation.
- If the server is killed with SIGKILL, an agent process can outlive it for a moment. Its uncommitted
  edits are normally discarded by the next reset.
- A command that starts a process in its own session, as some build daemons do, can't take that
  process down with it. The command still ends on time, and its late output is dropped.

## The two gates

**Checks** run in a clean tree: the checkpoint commit, then `setup`, then the checks. A failed setup
counts as a failed check. The checks all run, even after a failure, so that one attempt can fix everything. Their output goes
back to the implementer. A base branch that is already failing stops the task before any agent
runs.

**Review** returns findings with severity, file and line, validated against a schema. The pipeline,
not the reviewer, turns them into a verdict: blockers and majors go back, the rest is passed on to
the human. A finding about a file outside the diff is marked, but it still counts, because dropping a
real blocker is worse than one unnecessary attempt. A diff over 200,000 characters goes to a human
instead of being cut.

A **catch** is a failed check or a blocking finding: something a gate stopped. The panel lists them on
the task and adds them up in the gate record, together with a few first times. Both are computed from
the stored runs in `src/core/catches.ts`, using the last finished run of each gate in an attempt.
Baseline checks don't count. A finding can be wrong, so the panel says "caught" and never claims that
a bug was prevented.

The **diff guard** reports deleted or disabled tests, lost assertions, suppressed errors, and changes
to tooling, manifests, protected paths and secret files. It works on patterns, so it can miss things
and it can flag legitimate changes. That is why it informs the reviewer and the human and doesn't
block.
