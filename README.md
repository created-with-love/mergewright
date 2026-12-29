# Mergewright

Mergewright takes a coding task to a checked and reviewed pull request. Coding agents write the
code. Exit codes, structured review findings and hard limits decide what happens next. A human
approves the plan and does the merge.

![A task that was sent back by a failing test, then by the reviewer, and passed on the third attempt](docs/panel.jpg)

## Why

A coding agent will tell you that it is done. That is a claim, not evidence. Mergewright is built
around the things that go wrong when you trust the claim:

| What goes wrong                                   | What Mergewright does                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| "All tests pass", but they were never run         | Runs the checks itself, in a clean tree. Only exit codes count                         |
| The agent skips or weakens a test to get to green | Inspects every diff and puts such changes at the top of the report                     |
| The agent edits the rules it is judged by         | Reads the checks from the base commit, not from the agent's branch                     |
| The author reviews its own work                   | Uses a separate review run that sees the task and the diff, not the author's reasoning |
| It loops for hours                                | Limits attempts, active time and cost, then hands over to a human                      |
| The process dies halfway                          | Resumes from the last checkpoint commit                                                |

## Try it

The demo needs no API key. The agent is scripted and makes two realistic mistakes. Everything
around it is real: git worktrees, test runs, the state machine and the database.

You need Node.js 22 or newer, pnpm and git.

```bash
git clone https://github.com/created-with-love/mergewright.git
cd mergewright
pnpm install
pnpm demo
```

Open http://127.0.0.1:4141 and approve the plan, or send it back with feedback first. The panel then shows
what each gate caught, with the evidence.

## Use it on your repository

You need [Claude Code](https://code.claude.com/docs) installed and signed in. For pull requests you
also need the [GitHub CLI](https://cli.github.com).

```bash
pnpm build && npm link          # makes the mergewright command available

cd ~/code/my-app
mergewright init                # writes mergewright.config.json from your package.json scripts
git add mergewright.config.json && git commit -m "Add Mergewright config"
mergewright serve
```

Create tasks in the panel, from the terminal, or from another agent:

```bash
mergewright add "Reject expired coupons" -d "Checkout accepts coupons after their end date. ..."
mergewright list
mergewright approve <id>
claude mcp add mergewright -- mergewright mcp
```

The MCP server lets an agent create, follow and cancel tasks. It can't approve a plan or grant a
retry, because those decisions belong to a human.

By default the result is a local branch. Set `"publish": "github"` to push it and open a pull
request. All options are in [docs/configuration.md](docs/configuration.md).

## How it works

```mermaid
flowchart LR
  T([Task]) --> P[Prepare<br/>worktree, baseline checks]
  P --> L[Plan]
  L --> A{{Human approves}}
  A -- feedback --> L
  A --> I[Implement]
  I --> C[Checks]
  C -- failed --> I
  C --> R[Agent review]
  R -- blocker or major --> I
  R --> U[Publish]
  U --> M([Human merges])
  I & C & R -. limit reached .-> H{{Needs a human}}
  H -. retry with advice .-> I
```

All state lives in PostgreSQL. A worker leases a task, runs one step and stores the result together
with the next status. [docs/architecture.md](docs/architecture.md) explains leases, checkpoints and
recovery, and [docs/decisions.md](docs/decisions.md) records why it is built this way.

**Stack:** TypeScript, Node.js, Fastify, PostgreSQL with Drizzle (embedded through PGlite by
default), React, MCP, Vitest.

## Security

The checks run code that an agent has just written, with your user's permissions. A git worktree
keeps your checkout clean, but **it is not a sandbox**. Read [docs/security.md](docs/security.md)
before you point Mergewright at a repository with tasks from people you don't trust.

## Status

Version 0.1, an early project. The pipeline, recovery and publishing are covered by tests that use
real git repositories and real PostgreSQL. In those tests the Claude Code and GitHub command line
tools are replaced by stand-ins. Of the panel, only a few pure
functions are tested: there are no browser tests yet.

The first run with a real model (Claude Haiku 5.5, on the demo repository) took two attempts, 91
seconds and $0.02. Attempt 1 passed every check. The reviewer sent it back because 4.35% off 3000
cents came out one cent wrong through floating-point error, and attempt 2 fixed it with a test.
The first live run on this repository opened
[pull request #1](https://github.com/created-with-love/mergewright/pull/1), which updates the
actions used by CI.

Next steps, in order:

1. **Sandboxed checks.** Run setup and checks in a container without network or credentials.
2. **Pull request follow-up.** Turn human review comments and failed CI into another attempt.
3. **Evals.** Replay past tasks against new prompts and models, and compare the attempts, cost and
   findings that humans confirmed.
4. **More agents.** The adapter is one method, see [`src/agents/agent.ts`](src/agents/agent.ts).
5. **Task sources.** GitHub Issues and Linear.

## Development

```bash
pnpm check       # lint, types and tests
pnpm dev demo    # server from source
pnpm dev:web     # panel with hot reload, next to a running server
```

Tests use embedded PostgreSQL. Set `TEST_DATABASE_URL` to an **empty** database to run them against a
server: they delete all tasks in it.

This project was built with coding agents. The design came first and is in
[docs/design](docs/design).

## License

[MIT](LICENSE)
