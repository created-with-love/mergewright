#!/usr/bin/env node
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Command } from "commander";
import { ClaudeCodeAgent } from "../agents/claude-code.js";
import { Client } from "../client.js";
import { formatCost } from "../core/limits.js";
import type { ReviewOutput } from "../core/types.js";
import { DemoAgent } from "../demo/agent.js";
import { createDemoRepo, DEMO_TASK } from "../demo/repo.js";
import { createMcpServer } from "../mcp/server.js";
import { serve } from "../server/serve.js";
import { initConfig } from "./init.js";

const DEFAULT_URL = process.env.MERGEWRIGHT_URL ?? "http://127.0.0.1:4141";
const program = new Command("mergewright")
  .description("From task to checked and reviewed pull request")
  .version("0.1.0")
  .option("--url <url>", "server to talk to", DEFAULT_URL);
const client = () => new Client(program.opts<{ url: string }>().url);

program
  .command("init")
  .description("write mergewright.config.json for the current repository")
  .action(() => {
    const { path, baseBranch, checks } = initConfig(process.cwd());
    console.log(
      `Wrote ${path}\nBase branch: ${baseBranch}\nChecks: ${checks.join(", ")}\nReview it and commit it.`,
    );
  });

program
  .command("serve")
  .description("start the worker, the API and the web panel")
  .option("-r, --repo <path...>", "repositories that tasks may target", ["."])
  .option("-p, --port <port>", "port on 127.0.0.1", "4141")
  .option("-c, --concurrency <n>", "tasks worked on at the same time", "2")
  .option("--model <model>", "Claude model for planning and implementing")
  .option("--review-model <model>", "Claude model for review")
  .option("--database-url <url>", "PostgreSQL, embedded when omitted", process.env.DATABASE_URL)
  .option("--home <dir>", "where worktrees and embedded data live", process.env.MERGEWRIGHT_HOME)
  .action(async (o) => {
    const { url } = await serve({
      agent: new ClaudeCodeAgent({ model: o.model, reviewModel: o.reviewModel }),
      repos: o.repo,
      port: Number(o.port),
      concurrency: Number(o.concurrency),
      databaseUrl: o.databaseUrl,
      home: o.home,
    });
    console.log(`Mergewright is running at ${url}`);
  });

program
  .command("demo")
  .description("run the pipeline on a sample repository with a scripted agent, no keys needed")
  .option("-p, --port <port>", "port on 127.0.0.1", "4141")
  .action(async (o) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "mergewright-demo-")));
    const { url, store } = await serve({
      agent: new DemoAgent(),
      repos: [createDemoRepo(home)],
      port: Number(o.port),
      home,
      demo: true,
    });
    await store.createTask({ repo: "demo-shop", ...DEMO_TASK });
    console.log(`Demo is running at ${url}\nOpen it and approve the plan. Ctrl+C stops it.`);
  });

program
  .command("add <title>")
  .description("queue a task")
  .requiredOption("-d, --description <text>", "wanted behaviour, constraints and edge cases")
  .option("-r, --repo <name>", "needed when several repositories are registered")
  .action(async (title, o) => {
    const { repos } = await client().meta();
    const repo = o.repo ?? (repos.length === 1 ? repos[0] : undefined);
    if (!repo) throw new Error(`Choose one with --repo: ${repos.join(", ")}`);
    const task = await client().create({ repo, title, description: o.description });
    console.log(task.id);
  });

program
  .command("list")
  .description("list tasks")
  .action(async () => {
    for (const t of await client().list()) {
      console.log(
        `${t.id}  ${t.status.padEnd(17)}  ${formatCost(t.usage.costUsd).padStart(6)}  ${t.title}`,
      );
    }
  });

program
  .command("show <id>")
  .description("show one task")
  .action(async (id) => {
    const { task, runs, usage } = await client().get(id);
    console.log(`${task.title}\n${task.status}${task.reason ? `: ${task.reason}` : ""}`);
    console.log(`attempt ${task.attempt}, ${formatCost(usage.costUsd)}, branch ${task.branch}`);
    if (task.prUrl) console.log(task.prUrl);
    if (task.plan) console.log(`\nPlan: ${task.plan.summary}`);
    for (const run of runs) console.log(`  ${run.kind.padEnd(10)} ${run.status}`);
    const review = runs.findLast((r) => r.kind === "review")?.output as ReviewOutput | undefined;
    for (const f of review?.findings ?? []) {
      console.log(`  [${f.severity}] ${f.file}:${f.line} ${f.title}`);
    }
  });

for (const [name, description] of [
  ["approve", "approve the plan and start implementing"],
  ["cancel", "stop a task"],
] as const) {
  program
    .command(`${name} <id>`)
    .description(description)
    .action(async (id) => console.log((await client().act(id, name)).status));
}
program
  .command("revise <id> <feedback>")
  .description("send the plan back with feedback")
  .action(async (id, text) =>
    console.log((await client().act(id, "request-changes", text)).status),
  );
program
  .command("retry <id> [feedback]")
  .description("resume a task that needs a human, with one more allowance")
  .action(async (id, text) => console.log((await client().act(id, "retry", text)).status));

program
  .command("mcp")
  .description("run the MCP server on stdio")
  .action(async () => {
    await createMcpServer(client()).connect(new StdioServerTransport());
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
