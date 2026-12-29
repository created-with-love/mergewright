import type { Limits } from "./types.js";

/** Cheap runs are common, and "$0.00" would read as if no model had been used. */
export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}

export type Usage = { attempt: number; costUsd: number; activeMs: number };

/** Why a task may not start more agent work, or null when it may. */
export function exceededLimit(usage: Usage, limits: Limits): string | null {
  if (usage.costUsd >= limits.maxCostUsd) {
    return `Cost limit reached: ${formatCost(usage.costUsd)} of ${formatCost(limits.maxCostUsd)}`;
  }
  if (usage.activeMs >= limits.maxActiveMinutes * 60_000) {
    return `Time limit reached: ${limits.maxActiveMinutes} active minutes`;
  }
  return null;
}

export function attemptsLeft(usage: Usage, limits: Limits): boolean {
  return usage.attempt < limits.maxAttempts;
}

/** A human retry grants exactly one more allowance on top of what was already used. */
export function extendLimits(usage: Usage, current: Limits, allowance: Limits): Limits {
  return {
    maxAttempts: Math.max(current.maxAttempts, usage.attempt + allowance.maxAttempts),
    maxCostUsd: Math.max(current.maxCostUsd, usage.costUsd + allowance.maxCostUsd),
    maxActiveMinutes: Math.max(
      current.maxActiveMinutes,
      Math.ceil(usage.activeMs / 60_000) + allowance.maxActiveMinutes,
    ),
  };
}
