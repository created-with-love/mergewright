import { z } from "zod";

export const TASK_STATUSES = [
  "preparing",
  "planning",
  "awaiting_approval",
  "implementing",
  "checking",
  "reviewing",
  "publishing",
  "done",
  "needs_human",
  "cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const RUN_KINDS = ["prepare", "plan", "implement", "check", "review", "publish"] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export type RunStatus = "running" | "succeeded" | "failed" | "interrupted";

export const PlanSchema = z.object({
  summary: z.string().describe("What will change and why, in two or three sentences"),
  steps: z.array(z.string()).min(1).describe("Ordered implementation steps"),
  files: z.array(z.string()).describe("Repository-relative paths expected to change"),
  tests: z.array(z.string()).describe("Behaviours that tests must prove"),
  risks: z.array(z.string()).describe("Risks and open questions for the human approving this"),
});
export type Plan = z.infer<typeof PlanSchema>;
/** `revised` is set when a human sent the previous plan back. */
export type PlanOutput = Plan & { revised: boolean };

export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const FindingSchema = z.object({
  severity: z.enum(SEVERITIES),
  file: z.string().describe("Repository-relative path"),
  line: z.number().int().min(1).describe("Line number in the new version of the file"),
  title: z.string(),
  detail: z.string().describe("The failure scenario and what to do about it"),
});
export const ReviewSchema = z.object({
  summary: z.string(),
  findings: z.array(FindingSchema),
});
export type Finding = z.infer<typeof FindingSchema>;
/** `anchored` is false when the cited file is not part of the diff. */
export type AnchoredFinding = Finding & { anchored: boolean };
export type ReviewOutput = {
  summary: string;
  findings: AnchoredFinding[];
  /** Set by a gate that asked a human instead of sending the work back once more. */
  handedOver?: boolean;
};

export type CheckResult = {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Tail of combined stdout and stderr. */
  output: string;
};
export type GuardFlag = { rule: string; file: string; line?: number; message: string };
export type CheckOutput = { checks: CheckResult[]; flags: GuardFlag[]; handedOver?: boolean };

export const RepoConfigSchema = z
  .object({
    baseBranch: z.string().default("main"),
    /** Runs in every new worktree and again before the checks of each attempt, for example "pnpm install --frozen-lockfile". */
    setup: z.array(z.string()).default([]),
    checks: z
      .array(
        z.object({
          name: z.string(),
          command: z.string(),
          timeoutSec: z.number().positive().default(600),
        }),
      )
      .min(1, "at least one check is required: checks decide when a task is ready"),
    /** Extra path prefixes that are flagged when a task touches them. */
    protectedPaths: z.array(z.string()).default([]),
    /** "local" leaves a branch behind. "github" pushes it and opens a pull request. */
    publish: z.enum(["local", "github"]).default("local"),
    limits: z
      .object({
        maxAttempts: z.number().int().min(1).default(3),
        maxCostUsd: z.number().positive().default(5),
        maxActiveMinutes: z.number().positive().default(60),
      })
      .prefault({}),
  })
  .strict();
export type RepoConfig = z.infer<typeof RepoConfigSchema>;
export type Limits = RepoConfig["limits"];
