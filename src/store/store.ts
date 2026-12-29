import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { GateRun } from "../core/catches.js";
import { canTransition, WORKER_STATUSES } from "../core/machine.js";
import type { RunKind, TaskStatus } from "../core/types.js";
import type { Db } from "./db.js";
import { events, type Run, runs, type Task, type TaskEvent, tasks } from "./schema.js";

type TaskPatch = Partial<Omit<Task, "id" | "status" | "leaseOwner" | "leaseUntil" | "createdAt">>;
export type RunResult = Partial<
  Pick<Run, "costUsd" | "inputTokens" | "outputTokens" | "durationMs" | "output" | "error">
> & { status: "succeeded" | "failed" | "interrupted" };
export type TaskUsage = { costUsd: number; activeMs: number };

export class Store {
  constructor(private readonly db: Db) {}

  async createTask(input: Pick<Task, "repo" | "title" | "description">): Promise<Task> {
    const [task] = await this.db.insert(tasks).values(input).returning();
    if (!task) throw new Error("insert returned no row");
    await this.addEvent(task.id, "status", "Task created");
    return task;
  }

  async getTask(id: string): Promise<Task | undefined> {
    const [task] = await this.db.select().from(tasks).where(eq(tasks.id, id));
    return task;
  }

  listTasks(limit = 100): Promise<Task[]> {
    return this.db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(limit);
  }

  /**
   * Leases the oldest task that has work to do. SKIP LOCKED lets workers in several processes
   * claim side by side, and an expired lease makes a crashed worker's task available again.
   * Cancelled tasks are claimed once more so that their worktree gets removed.
   */
  async claim(owner: string, leaseMs: number): Promise<Task | undefined> {
    const next = this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          or(
            inArray(tasks.status, [...WORKER_STATUSES]),
            and(eq(tasks.status, "cancelled"), isNotNull(tasks.worktree)),
          ),
          or(isNull(tasks.leaseUntil), lt(tasks.leaseUntil, sql`now()`)),
        ),
      )
      .orderBy(asc(tasks.updatedAt))
      .limit(1)
      .for("update", { skipLocked: true });
    const [task] = await this.db
      .update(tasks)
      .set({ leaseOwner: owner, leaseUntil: leaseExpiry(leaseMs) })
      .where(eq(tasks.id, sql`(${next})`))
      .returning();
    return task;
  }

  /** Extends the lease. False means the step must stop: it was cancelled or taken over. */
  async heartbeat(task: Task, owner: string, leaseMs: number): Promise<boolean> {
    const rows = await this.db
      .update(tasks)
      .set({ leaseUntil: leaseExpiry(leaseMs) })
      .where(and(eq(tasks.id, task.id), eq(tasks.leaseOwner, owner), eq(tasks.status, task.status)))
      .returning({ id: tasks.id });
    return rows.length === 1;
  }

  /** Saved before the directory exists, so that a cancelled or crashed preparation is cleaned up. */
  async setWorktree(id: string, worktree: string): Promise<void> {
    await this.db.update(tasks).set({ worktree }).where(eq(tasks.id, id));
  }

  async release(id: string, owner: string, patch: TaskPatch = {}): Promise<void> {
    await this.db
      .update(tasks)
      .set({ ...patch, leaseOwner: null, leaseUntil: null })
      .where(and(eq(tasks.id, id), eq(tasks.leaseOwner, owner)));
  }

  /**
   * Compare-and-set on the status, and on the lease when a worker calls it. Returns undefined
   * when somebody else moved the task first, in which case nothing is written. `said` is what a
   * human wrote along with a decision. It goes into the history, because the task only keeps it
   * until it was answered.
   */
  async transition(
    id: string,
    from: TaskStatus,
    to: TaskStatus,
    patch: TaskPatch = {},
    { owner, said }: { owner?: string; said?: string } = {},
  ): Promise<Task | undefined> {
    if (!canTransition(from, to)) throw new Error(`Illegal transition ${from} -> ${to}`);
    return this.db.transaction(async (tx) => {
      const [task] = await tx
        .update(tasks)
        .set({
          ...patch,
          status: to,
          updatedAt: sql`now()`,
          ...(owner ? { leaseOwner: null, leaseUntil: null } : {}),
        })
        .where(
          and(
            eq(tasks.id, id),
            eq(tasks.status, from),
            owner ? eq(tasks.leaseOwner, owner) : undefined,
          ),
        )
        .returning();
      if (task) {
        if (said) await tx.insert(events).values({ taskId: id, type: "feedback", message: said });
        const reason = patch.reason ? `: ${patch.reason}` : "";
        await tx.insert(events).values({ taskId: id, type: "status", message: `${to}${reason}` });
      }
      return task;
    });
  }

  async startRun(taskId: string, kind: RunKind, attempt: number): Promise<string> {
    const [run] = await this.db
      .insert(runs)
      .values({ taskId, kind, attempt })
      .returning({ id: runs.id });
    if (!run) throw new Error("insert returned no row");
    return run.id;
  }

  async finishRun(id: string, result: RunResult): Promise<void> {
    await this.db.update(runs).set(result).where(eq(runs.id, id));
  }

  /** Marks runs left open by a crashed worker, so that history never shows them as live. */
  async interruptOpenRuns(taskId: string): Promise<number> {
    const rows = await this.db
      .update(runs)
      .set({ status: "interrupted" })
      .where(and(eq(runs.taskId, taskId), eq(runs.status, "running")))
      .returning({ id: runs.id });
    return rows.length;
  }

  listRuns(taskId: string): Promise<Run[]> {
    return this.db.select().from(runs).where(eq(runs.taskId, taskId)).orderBy(asc(runs.createdAt));
  }

  /** Finished runs of all tasks that the gate record is computed from. */
  listGateRuns(): Promise<GateRun[]> {
    const { id, taskId, kind, attempt, status, output } = runs;
    return this.db
      .select({ id, taskId, kind, attempt, status, output })
      .from(runs)
      .where(
        and(
          inArray(runs.kind, ["plan", "check", "review"]),
          inArray(runs.status, ["succeeded", "failed"]),
        ),
      )
      .orderBy(asc(runs.createdAt));
  }

  async usage(taskId: string): Promise<TaskUsage> {
    const [row] = await this.db
      .select({
        costUsd: sql<number>`coalesce(sum(${runs.costUsd}), 0)::float8`,
        activeMs: sql<number>`coalesce(sum(${runs.durationMs}), 0)::float8`,
      })
      .from(runs)
      .where(eq(runs.taskId, taskId));
    return row ?? { costUsd: 0, activeMs: 0 };
  }

  async usageByTask(ids: string[]): Promise<Map<string, TaskUsage>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({
        id: runs.taskId,
        costUsd: sql<number>`sum(${runs.costUsd})::float8`,
        activeMs: sql<number>`sum(${runs.durationMs})::float8`,
      })
      .from(runs)
      .where(inArray(runs.taskId, ids))
      .groupBy(runs.taskId);
    return new Map(rows.map(({ id, ...usage }) => [id, usage]));
  }

  async addEvent(taskId: string, type: string, message: string): Promise<void> {
    await this.db.insert(events).values({ taskId, type, message: message.slice(0, 2000) });
  }

  listEvents(taskId: string, after = 0, limit = 500): Promise<TaskEvent[]> {
    return this.db
      .select()
      .from(events)
      .where(and(eq(events.taskId, taskId), gt(events.id, after)))
      .orderBy(asc(events.id))
      .limit(limit);
  }
}

function leaseExpiry(leaseMs: number) {
  return sql`now() + ${leaseMs} * interval '1 millisecond'`;
}
