import { extendLimits } from "../core/limits.js";
import type { TaskStatus } from "../core/types.js";
import type { Task } from "../store/schema.js";
import type { Store } from "../store/store.js";

/** What people can do to a task. The API, CLI and MCP server all end up here. */
export class Actions {
  constructor(private readonly store: Store) {}

  approve(id: string): Promise<Task> {
    return this.move(id, "awaiting_approval", "implementing");
  }

  requestChanges(id: string, feedback: string): Promise<Task> {
    return this.move(id, "awaiting_approval", "planning", { feedback });
  }

  /** Resumes a handed-over task with one more allowance, and optionally with advice. */
  async retry(id: string, feedback?: string): Promise<Task> {
    const task = await this.get(id);
    if (task.status !== "needs_human" || !task.resumeStatus) {
      throw new ConflictError(`Only a task that needs a human can be retried, not ${task.status}`);
    }
    const usage = { ...(await this.store.usage(id)), attempt: task.attempt };
    const combined = [task.feedback, feedback && `From the human:\n${feedback}`]
      .filter(Boolean)
      .join("\n\n");
    // Advice is for the author, so it goes through another implementation round.
    const pastCode = ["checking", "reviewing", "publishing"].includes(task.resumeStatus);
    return this.move(id, "needs_human", feedback && pastCode ? "implementing" : task.resumeStatus, {
      reason: null,
      resumeStatus: null,
      feedback: combined || null,
      limits: task.limits && task.config && extendLimits(usage, task.limits, task.config.limits),
    });
  }

  async cancel(id: string): Promise<Task> {
    const { status } = await this.get(id);
    if (status === "done" || status === "cancelled") {
      throw new ConflictError(`Task is already ${status}`);
    }
    return this.move(id, status, "cancelled");
  }

  private async move(
    id: string,
    from: TaskStatus,
    to: TaskStatus,
    patch: Partial<Task> = {},
  ): Promise<Task> {
    const moved = await this.store.transition(id, from, to, patch);
    if (moved) return moved;
    const { status } = await this.get(id);
    throw new ConflictError(`Expected the task to be ${from}, but it is ${status}`);
  }

  private async get(id: string): Promise<Task> {
    const task = await this.store.getTask(id);
    if (!task) throw new NotFoundError("Task not found");
    return task;
  }
}

export class ConflictError extends Error {
  readonly statusCode = 409;
}
export class NotFoundError extends Error {
  readonly statusCode = 404;
}
