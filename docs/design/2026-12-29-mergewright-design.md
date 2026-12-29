# Mergewright: design

**Intent.** Turn a written task into a pull request a human can trust, using a
coding agent for the work and deterministic code for the decisions. It is also a
portfolio project: every rule should be explainable in one sentence.

## Goals

- Pipeline: prepare → plan → human approval → implement → checks → review → publish.
- "Ready" is decided by exit codes and structured findings, never by the agent's prose.
- An independent reviewer that sees the task and the diff, not the implementer's reasoning.
- Hard limits on attempts, active time and cost. Hitting one hands over to a human.
- Changes that weaken tests or tooling are always called out.
- A crashed process resumes from the last finished step.
- Web panel, CLI and MCP server over one HTTP API. Demo mode without keys.

## Non-goals (v1)

Merging, multi-tenant hosting, and a security sandbox for the checks.

## Approaches considered

1. **Own orchestrator (chosen).** Most code, but owns state, limits and recovery.
2. CLI only. Easier to explain, no durable state or live view.
3. GitHub Actions bundle. Quickest, little control over the loop.

## Constraints

- TypeScript, Node.js 22+, Fastify, PostgreSQL with Drizzle, React.
- Agents sit behind an adapter; Claude Code is the first one.
- Loopback only. Only repositories registered at start-up can be targeted.
- Pushing is opt-in per repository. No code path merges.
