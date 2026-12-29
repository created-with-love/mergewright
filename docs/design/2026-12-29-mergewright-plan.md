# Mergewright implementation plan

**Goal:** a durable pipeline from task to reviewed pull request.
**Spec:** [design](2026-12-29-mergewright-design.md)

## Review focus

1. Process dies mid-implementation → half-written edits are discarded, step reruns.
2. Task cancelled while the agent runs → agent is killed, result is not recorded as progress.
3. Base branch already red → stop before spending on an agent.
4. Agent edits the check configuration → checks still come from the base commit, change is flagged.
5. Agent fails or overspends → its cost still counts towards the budget.

## Tasks

| #   | Deliverable                              | Files                                | Proven by                                         |
| --- | ---------------------------------------- | ------------------------------------ | ------------------------------------------------- |
| 1   | State machine, limits, schemas           | `src/core/{types,machine,limits}.ts` | `test/core.test.ts`                               |
| 2   | Diff guard                               | `src/core/guard.ts`                  | `test/guard.test.ts`                              |
| 3   | Store: tasks, runs, events, leases       | `src/store/*`                        | `test/store.test.ts`                              |
| 4   | Process runner, git workspace, checks    | `src/workspace/*`                    | `test/workspace.test.ts`                          |
| 5   | Agent interface, Claude Code adapter     | `src/agents/*`                       | `test/claude-code.test.ts` with a fake binary     |
| 6   | Pipeline and worker                      | `src/engine/*`                       | `test/pipeline.test.ts`, real git and real checks |
| 7   | HTTP API with SSE                        | `src/server/*`                       | `test/api.test.ts`                                |
| 8   | CLI, MCP server, demo                    | `src/{cli,mcp,demo}/*`               | `test/mcp.test.ts`, manual run                    |
| 9   | Web panel                                | `web/*`                              | browser run against the demo                      |
| 10  | README, architecture, ADRs, security, CI | `docs/*`, `.github/*`                | commands in the README executed                   |
