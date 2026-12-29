import { existsSync } from "node:fs";
import { type Agent, AgentError, type AgentRequest, type AgentResult } from "../agents/agent.js";
import { inspectDiff, parseDiff } from "../core/guard.js";
import { attemptsLeft, exceededLimit } from "../core/limits.js";
import { isBlocking } from "../core/machine.js";
import {
  checkFeedback,
  implementPrompt,
  planPrompt,
  reviewFeedback,
  reviewPrompt,
} from "../core/prompts.js";
import { renderReport } from "../core/report.js";
import {
  type CheckOutput,
  type PlanOutput,
  PlanSchema,
  type ReviewOutput,
  ReviewSchema,
  type RunKind,
  type TaskStatus,
} from "../core/types.js";
import type { Task } from "../store/schema.js";
import type { RunResult, Store } from "../store/store.js";
import { runChecks, runSetup } from "../workspace/checks.js";
import type { Workspace } from "../workspace/git.js";

export type Outcome = { to: TaskStatus; patch?: Partial<Task> };

/** A reviewer that saw half a diff would approve code nobody read. */
const MAX_DIFF_CHARS = 200_000;
const MAX_STEP_MS = 30 * 60_000;

export class Pipeline {
  constructor(
    private readonly store: Store,
    private readonly agent: Agent,
    private readonly workspaces: ReadonlyMap<string, Workspace>,
  ) {}

  /**
   * Runs one step and says where the task goes next. A step starts from the last checkpoint and
   * its effects are repeatable, so running it again after a crash is safe.
   */
  async step(task: Task, signal: AbortSignal): Promise<Outcome> {
    switch (task.status) {
      case "preparing":
        return this.prepare(task, signal);
      case "planning":
        return this.plan(task, signal);
      case "implementing":
        return this.implement(task, signal);
      case "checking":
        return this.check(task, signal);
      case "reviewing":
        return this.review(task, signal);
      case "publishing":
        return this.publish(task);
      default:
        throw new Error(`Nothing to do for a task that is ${task.status}`);
    }
  }

  async removeWorktree(task: Task): Promise<void> {
    if (task.worktree) await this.workspace(task).removeWorktree(task.worktree);
  }

  private async prepare(task: Task, signal: AbortSignal): Promise<Outcome> {
    const workspace = this.workspace(task);
    return this.record(task, "prepare", signal, async () => {
      const { baseSha, config } = await workspace.resolveBase();
      const branch = branchName(task);
      await this.store.setWorktree(task.id, workspace.worktreePath(task.id));
      const worktree = await workspace.createWorktree(task.id, branch, baseSha);
      const setup = await runSetup(worktree, config.setup, signal);
      const checks = setup ? [setup] : await runChecks(worktree, config.checks, signal);
      const failed = checks.filter((c) => !c.ok);
      const patch: Partial<Task> = {
        config,
        limits: task.limits ?? config.limits,
        branch,
        worktree,
        baseSha,
        headSha: baseSha,
      };
      const output: CheckOutput = { checks, flags: [] };
      if (failed.length > 0) {
        // An agent can't be judged by checks that were failing before it started.
        const reason = `The base branch is already failing: ${failed.map((c) => c.name).join(", ")}`;
        return {
          run: { status: "failed", output, error: reason },
          outcome: handOver("preparing", reason, patch),
        };
      }
      return { run: { status: "succeeded", output }, outcome: { to: "planning", patch } };
    });
  }

  private plan(task: Task, signal: AbortSignal): Promise<Outcome> {
    return this.withAgent(
      task,
      "plan",
      {
        role: "planner",
        prompt: planPrompt(task, task.plan, task.feedback),
        schema: PlanSchema,
        signal,
      },
      async ({ data }) => ({
        output: { ...data, revised: Boolean(task.plan && task.feedback) } satisfies PlanOutput,
        outcome: { to: "awaiting_approval", patch: { plan: data, feedback: null } },
      }),
    );
  }

  private implement(task: Task, signal: AbortSignal): Promise<Outcome> {
    const plan = required(task.plan, "plan");
    return this.withAgent(
      task,
      "implement",
      { role: "implementer", prompt: implementPrompt(task, plan, task.feedback), signal },
      async ({ text }, worktree) => {
        const attempt = task.attempt + 1;
        const headSha = await this.workspace(task).commit(
          worktree,
          `${task.title}\n\nMergewright task ${task.id}, attempt ${attempt}`,
        );
        if (!headSha) {
          const reason = `The agent changed nothing. It said: ${text.slice(0, 800)}`;
          return { output: { text }, outcome: handOver("implementing", reason) };
        }
        return {
          output: { text, headSha },
          outcome: { to: "checking", patch: { headSha, attempt } },
        };
      },
    );
  }

  private async check(task: Task, signal: AbortSignal): Promise<Outcome> {
    const config = required(task.config, "config");
    return this.record(task, "check", signal, async () => {
      const worktree = await this.freshWorktree(task);
      const diff = await this.diff(task);
      const flags = inspectDiff(diff, config.protectedPaths);
      const setup = await runSetup(worktree, config.setup, signal);
      const checks = setup ? [setup] : await runChecks(worktree, config.checks, signal);
      if (checks.every((c) => c.ok)) {
        return {
          run: { status: "succeeded", output: { checks, flags } satisfies CheckOutput },
          outcome: { to: "reviewing", patch: { feedback: null } },
        };
      }
      const outcome = this.sendBack(task, checkFeedback(checks), "Checks still fail");
      const output: CheckOutput = { checks, flags, handedOver: outcome.to === "needs_human" };
      return { run: { status: "failed", output }, outcome };
    });
  }

  private async review(task: Task, signal: AbortSignal): Promise<Outcome> {
    const { checks, flags } = await this.latest<CheckOutput>(task, "check");
    const diff = await this.diff(task);
    if (diff.length > MAX_DIFF_CHARS) {
      return handOver("reviewing", "The diff is too large for a reliable agent review");
    }
    const changed = new Set(parseDiff(diff).map((f) => f.path));
    return this.withAgent(
      task,
      "review",
      {
        role: "reviewer",
        prompt: reviewPrompt({ task, diff, flags, checks }),
        schema: ReviewSchema,
        signal,
      },
      async ({ data }) => {
        const findings = data.findings.map((f) => ({ ...f, anchored: changed.has(f.file) }));
        const blocking = findings.filter(isBlocking);
        const outcome: Outcome =
          blocking.length === 0
            ? { to: "publishing" }
            : this.sendBack(task, reviewFeedback(blocking), "Review findings remain");
        const handedOver = outcome.to === "needs_human";
        const output: ReviewOutput = { summary: data.summary, findings, handedOver };
        return { output, outcome };
      },
    );
  }

  private async publish(task: Task): Promise<Outcome> {
    const workspace = this.workspace(task);
    const config = required(task.config, "config");
    const report = renderReport({
      description: task.description,
      plan: required(task.plan, "plan"),
      check: await this.latest<CheckOutput>(task, "check"),
      review: await this.latest<ReviewOutput>(task, "review"),
      attempts: task.attempt,
      costUsd: (await this.store.usage(task.id)).costUsd,
    });
    return this.record(task, "publish", undefined, async () => {
      const prUrl =
        config.publish === "github"
          ? await workspace.openPullRequest({
              branch: required(task.branch, "branch"),
              sha: required(task.headSha, "headSha"),
              base: config.baseBranch,
              title: task.title,
              body: report,
            })
          : null;
      if (task.worktree) await workspace.removeWorktree(task.worktree);
      return {
        run: { status: "succeeded", output: { report, prUrl } },
        outcome: { to: "done", patch: { prUrl, worktree: null } },
      };
    });
  }

  private sendBack(task: Task, feedback: string, exhausted: string): Outcome {
    const limits = required(task.limits, "limits");
    if (attemptsLeft({ attempt: task.attempt, costUsd: 0, activeMs: 0 }, limits)) {
      return { to: "implementing", patch: { feedback } };
    }
    return handOver("implementing", `${exhausted} after attempt ${task.attempt}`, { feedback });
  }

  /** Enforces limits, records cost for good and bad runs, and turns agent errors into a hand-over. */
  private async withAgent<T>(
    task: Task,
    kind: RunKind,
    request: Pick<AgentRequest<T>, "role" | "prompt" | "schema" | "signal">,
    finish: (
      result: AgentResult<T>,
      worktree: string,
    ) => Promise<{ output: unknown; outcome: Outcome }>,
  ): Promise<Outcome> {
    const limits = required(task.limits, "limits");
    const usage = await this.store.usage(task.id);
    const exceeded = exceededLimit({ ...usage, attempt: task.attempt }, limits);
    if (exceeded) return handOver(task.status, exceeded);

    const cwd = await this.checkout(task, request.signal);
    return this.record(task, kind, request.signal, async () => {
      let result: AgentResult<T>;
      try {
        result = await this.agent.run({
          ...request,
          cwd,
          budgetUsd: limits.maxCostUsd - usage.costUsd,
          timeoutMs: Math.min(MAX_STEP_MS, limits.maxActiveMinutes * 60_000 - usage.activeMs),
          onActivity: (message) => {
            this.store.addEvent(task.id, "agent", message).catch(() => {});
          },
        });
      } catch (error) {
        if (!(error instanceof AgentError)) throw error;
        return {
          run: { status: "failed", ...error.usage, error: error.message },
          outcome: handOver(task.status, error.message),
        };
      }
      const { output, outcome } = await finish(result, cwd);
      return { run: { status: "succeeded", ...result.usage, output }, outcome };
    });
  }

  private async record(
    task: Task,
    kind: RunKind,
    signal: AbortSignal | undefined,
    body: () => Promise<{ run: RunResult; outcome: Outcome }>,
  ): Promise<Outcome> {
    const attempt = kind === "implement" ? task.attempt + 1 : task.attempt;
    const runId = await this.store.startRun(task.id, kind, attempt);
    const started = Date.now();
    try {
      const { run, outcome } = await body();
      await this.store.finishRun(runId, { ...run, durationMs: Date.now() - started });
      return outcome;
    } catch (error) {
      await this.store.finishRun(runId, {
        status: signal?.aborted ? "interrupted" : "failed",
        durationMs: Date.now() - started,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  /** The worktree at exactly the last checkpoint. Recreates it when somebody deleted it. */
  private async checkout(task: Task, signal: AbortSignal): Promise<string> {
    const worktree = required(task.worktree, "worktree");
    if (existsSync(worktree)) {
      await this.workspace(task).reset(worktree, required(task.headSha, "headSha"));
      return worktree;
    }
    const path = await this.freshWorktree(task);
    const failed = await runSetup(path, required(task.config, "config").setup, signal);
    if (failed) throw new Error(`Setup failed: ${failed.command}\n${failed.output.slice(-800)}`);
    return path;
  }

  /**
   * A new worktree of the last checkpoint. Cleaning the old one is not enough before the checks:
   * ignored files, nested repositories and flags in the git index can all hide what an agent left.
   * Setup has to run before the worktree can be used.
   */
  private freshWorktree(task: Task): Promise<string> {
    const sha = required(task.headSha, "headSha");
    return this.workspace(task).createWorktree(task.id, required(task.branch, "branch"), sha);
  }

  private diff(task: Task): Promise<string> {
    return this.workspace(task).diff(
      required(task.baseSha, "baseSha"),
      required(task.headSha, "headSha"),
    );
  }

  private async latest<T>(task: Task, kind: RunKind): Promise<T> {
    const runs = await this.store.listRuns(task.id);
    const run = runs.findLast((r) => r.kind === kind && r.status === "succeeded");
    return required(run?.output as T | undefined, `${kind} result`);
  }

  private workspace(task: Task): Workspace {
    const workspace = this.workspaces.get(task.repo);
    if (!workspace) throw new Error(`Repository "${task.repo}" is not registered on this server`);
    return workspace;
  }
}

function handOver(resumeStatus: TaskStatus, reason: string, patch: Partial<Task> = {}): Outcome {
  return { to: "needs_human", patch: { ...patch, reason, resumeStatus } };
}

function branchName(task: Task): string {
  const slug = task.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return `mergewright/${slug ? `${slug}-` : ""}${task.id.slice(0, 8)}`;
}

function required<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) throw new Error(`Task has no ${name}`);
  return value;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
