import { describe, expect, it } from "vitest";
import { exceededLimit, extendLimits, formatCost } from "../src/core/limits.js";
import { canTransition } from "../src/core/machine.js";
import { reviewPrompt } from "../src/core/prompts.js";
import { RepoConfigSchema, TASK_STATUSES } from "../src/core/types.js";

const limits = { maxAttempts: 3, maxCostUsd: 5, maxActiveMinutes: 60 };

describe("state machine", () => {
  it("cannot reach publishing without passing review, except by a human retry", () => {
    const sources = TASK_STATUSES.filter((s) => canTransition(s, "publishing"));
    expect(sources).toEqual(["reviewing", "needs_human"]);
  });

  it("cannot start implementing before a human approved the plan", () => {
    expect(canTransition("planning", "implementing")).toBe(false);
    expect(canTransition("awaiting_approval", "implementing")).toBe(true);
  });

  it("treats done and cancelled as final", () => {
    for (const to of TASK_STATUSES) {
      expect(canTransition("done", to)).toBe(false);
      expect(canTransition("cancelled", to)).toBe(false);
    }
  });
});

describe("limits", () => {
  it("stops at the cost and time limits", () => {
    expect(exceededLimit({ attempt: 1, costUsd: 4.99, activeMs: 0 }, limits)).toBeNull();
    expect(exceededLimit({ attempt: 1, costUsd: 5, activeMs: 0 }, limits)).toMatch(/Cost limit/);
    expect(exceededLimit({ attempt: 1, costUsd: 0, activeMs: 3_600_000 }, limits)).toMatch(/Time/);
  });

  it("grants one more allowance on retry", () => {
    const used = { attempt: 3, costUsd: 5.5, activeMs: 90_000 };
    expect(extendLimits(used, limits, limits)).toEqual({
      maxAttempts: 6,
      maxCostUsd: 10.5,
      maxActiveMinutes: 62,
    });
  });
});

describe("formatCost", () => {
  it("never shows a real cost as zero", () => {
    expect(formatCost(0)).toBe("$0.00");
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(0.0099)).toBe("<$0.01");
    expect(formatCost(0.01)).toBe("$0.01");
    expect(formatCost(1.239)).toBe("$1.24");
  });
});

describe("repository config", () => {
  it("fills in defaults", () => {
    const config = RepoConfigSchema.parse({ checks: [{ name: "test", command: "npm test" }] });
    expect(config).toMatchObject({ baseBranch: "main", publish: "local", limits });
  });

  it("rejects a config without checks and unknown keys", () => {
    expect(RepoConfigSchema.safeParse({ checks: [] }).success).toBe(false);
    const typo = { check: [], checks: [{ name: "t", command: "t" }] };
    expect(RepoConfigSchema.safeParse(typo).success).toBe(false);
  });
});

it("tells the reviewer that a wrong result goes back, however rare or small", () => {
  const task = { title: "T", description: "D" };
  const prompt = reviewPrompt({ task, diff: "", flags: [], checks: [] }).replace(/\s+/g, " ");
  expect(prompt).toContain('"major" is a wrong result');
  expect(prompt).toContain("A rare input or a small error is still major");
  expect(prompt).toContain("Don't lower a severity because you could not run it");
});
