import type { z } from "zod";

export type AgentRole = "planner" | "implementer" | "reviewer";

export type AgentRequest<T = unknown> = {
  role: AgentRole;
  prompt: string;
  /** The task's worktree. Only the implementer may change files in it. */
  cwd: string;
  /** When set, the agent has to answer with data that matches. */
  schema?: z.ZodType<T>;
  budgetUsd: number;
  timeoutMs: number;
  signal: AbortSignal;
  onActivity: (message: string) => void;
};

export type AgentUsage = { costUsd: number; inputTokens: number; outputTokens: number };
export type AgentResult<T = unknown> = { text: string; data: T; usage: AgentUsage };

export interface Agent {
  readonly name: string;
  run<T>(request: AgentRequest<T>): Promise<AgentResult<T>>;
}

/** A failed run still costs money, so the usage travels with the error. */
export class AgentError extends Error {
  constructor(
    message: string,
    readonly usage: AgentUsage = { costUsd: 0, inputTokens: 0, outputTokens: 0 },
  ) {
    super(message);
    this.name = "AgentError";
  }
}
