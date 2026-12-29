import {
  bigserial,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { Limits, Plan, RepoConfig, RunKind, RunStatus, TaskStatus } from "../core/types.js";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repo: text("repo").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    status: text("status").$type<TaskStatus>().notNull().default("preparing"),
    /** Where a retry resumes after needs_human. */
    resumeStatus: text("resume_status").$type<TaskStatus>(),
    reason: text("reason"),
    /** Read from the base commit, so an agent can't change the rules it is judged by. */
    config: jsonb("config").$type<RepoConfig>(),
    limits: jsonb("limits").$type<Limits>(),
    plan: jsonb("plan").$type<Plan>(),
    /** What the next planning or implementing step has to address. */
    feedback: text("feedback"),
    attempt: integer("attempt").notNull().default(0),
    branch: text("branch"),
    worktree: text("worktree"),
    baseSha: text("base_sha"),
    /** Last checkpoint commit. Every step starts from exactly this state. */
    headSha: text("head_sha"),
    prUrl: text("pr_url"),
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("tasks_queue_idx").on(t.status, t.createdAt)],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    kind: text("kind").$type<RunKind>().notNull(),
    attempt: integer("attempt").notNull(),
    status: text("status").$type<RunStatus>().notNull().default("running"),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    output: jsonb("output").$type<unknown>(),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("runs_task_idx").on(t.taskId, t.createdAt)],
);

export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    message: text("message").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("events_task_idx").on(t.taskId, t.id)],
);

export type Task = typeof tasks.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type TaskEvent = typeof events.$inferSelect;
