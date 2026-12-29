import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Agent } from "../agents/agent.js";
import { Pipeline } from "../engine/pipeline.js";
import { Worker } from "../engine/worker.js";
import { connect } from "../store/db.js";
import { Store } from "../store/store.js";
import { Workspace } from "../workspace/git.js";
import { createApp } from "./app.js";

export type ServeOptions = {
  agent: Agent;
  repos: string[];
  port: number;
  home?: string;
  /** postgres:// URL. Embedded PostgreSQL under `home` is used when it is missing. */
  databaseUrl?: string;
  concurrency?: number;
  demo?: boolean;
};

export async function serve(options: ServeOptions): Promise<{ url: string; store: Store }> {
  const home = options.home ?? join(homedir(), ".mergewright");
  mkdirSync(home, { recursive: true });
  // Embedded PostgreSQL has no protection against a second process opening the same files.
  const unlock = options.databaseUrl ? () => {} : lock(join(home, "server.pid"));

  const workspaces = new Map<string, Workspace>();
  for (const repo of options.repos.map((r) => resolve(r))) {
    const name = basename(repo);
    if (workspaces.has(name)) throw new Error(`Two repositories are named "${name}"`);
    const workspace = new Workspace(repo, join(home, "worktrees"));
    await workspace.resolveBase(); // Fails early on a missing or invalid config.
    workspaces.set(name, workspace);
  }

  const connection = await connect(options.databaseUrl ?? join(home, "data"));
  const store = new Store(connection.db);
  const worker = new Worker(store, new Pipeline(store, options.agent, workspaces), {
    concurrency: options.concurrency,
  });
  const app = createApp({
    store,
    workspaces,
    agentName: options.agent.name,
    demo: options.demo,
  });
  const url = await app.listen({ port: options.port, host: "127.0.0.1" });
  worker.start();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await worker.stop();
    await app.close();
    await connection.close();
    unlock();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  return { url, store };
}

function lock(path: string): () => void {
  try {
    const pid = Number(readFileSync(path, "utf8"));
    if (isRunning(pid)) throw new Error(`Mergewright is already running (process ${pid})`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  writeFileSync(path, String(process.pid));
  return () => rmSync(path, { force: true });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
