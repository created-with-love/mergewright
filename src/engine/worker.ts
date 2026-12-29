import { randomUUID } from "node:crypto";
import type { Task } from "../store/schema.js";
import type { Store } from "../store/store.js";
import { errorMessage, type Outcome, type Pipeline } from "./pipeline.js";

export type WorkerOptions = { leaseMs?: number; pollMs?: number; concurrency?: number };

/** Claims tasks and runs one step at a time. All state is in the database between steps. */
export class Worker {
  private readonly owner: string = randomUUID();
  private readonly stopping = new AbortController();
  private readonly leaseMs: number;
  private readonly pollMs: number;
  private readonly concurrency: number;
  private loops: Promise<void>[] = [];

  constructor(
    private readonly store: Store,
    private readonly pipeline: Pipeline,
    options: WorkerOptions = {},
  ) {
    this.leaseMs = options.leaseMs ?? 20_000;
    this.pollMs = options.pollMs ?? 500;
    this.concurrency = options.concurrency ?? 2;
  }

  start(): void {
    this.loops = Array.from({ length: this.concurrency }, (_, i) =>
      this.loop(`${this.owner}:${i}`),
    );
  }

  /** Stops running steps and gives their leases back, so another worker can resume at once. */
  async stop(): Promise<void> {
    this.stopping.abort(new Error("Worker is shutting down"));
    await Promise.all(this.loops);
  }

  private async loop(owner: string): Promise<void> {
    while (!this.stopping.signal.aborted) {
      let worked = false;
      try {
        worked = await this.tick(owner);
      } catch (error) {
        console.error("Worker error:", errorMessage(error));
      }
      if (!worked) await sleep(this.pollMs, this.stopping.signal);
    }
  }

  /** Runs one step of one task. Returns false when there is nothing to do. */
  async tick(owner = this.owner): Promise<boolean> {
    const task = await this.store.claim(owner, this.leaseMs);
    if (!task) return false;
    if (task.status === "cancelled") {
      await this.pipeline.removeWorktree(task).catch(() => {});
      await this.store.release(task.id, owner, { worktree: null });
      return true;
    }
    if ((await this.store.interruptOpenRuns(task.id)) > 0) {
      await this.store.addEvent(task.id, "recovery", `Resuming ${task.status} after a crash`);
    }
    await this.runStep(task, owner);
    return true;
  }

  private async runStep(task: Task, owner: string): Promise<void> {
    const lost = new AbortController();
    const heartbeat = setInterval(
      () => {
        this.store
          .heartbeat(task, owner, this.leaseMs)
          .then((held) => {
            if (!held) lost.abort(new Error("Task was cancelled or taken over"));
          })
          .catch(() => {}); // A database hiccup: the lease outlives several missed beats.
      },
      Math.min(this.leaseMs / 4, 2_000),
    );

    let outcome: Outcome;
    try {
      const signal = AbortSignal.any([lost.signal, this.stopping.signal]);
      outcome = await this.pipeline.step(task, signal);
    } catch (error) {
      if (lost.signal.aborted || this.stopping.signal.aborted) {
        await this.store.release(task.id, owner);
        return;
      }
      outcome = {
        to: "needs_human",
        patch: { reason: errorMessage(error), resumeStatus: task.status },
      };
    } finally {
      clearInterval(heartbeat);
    }
    const moved = await this.store.transition(
      task.id,
      task.status,
      outcome.to,
      outcome.patch,
      owner,
    );
    // Cancelled in the last moment: free the lease so that the clean-up can run.
    if (!moved) await this.store.release(task.id, owner);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
