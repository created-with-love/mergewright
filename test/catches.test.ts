import { expect, it } from "vitest";
import { findCatches, type GateRun, gateRecord } from "../src/core/catches.js";
import type { RunKind, RunStatus, Severity } from "../src/core/types.js";

let next = 0;
const run = (
  kind: RunKind,
  attempt: number,
  output: unknown = null,
  status: RunStatus = "succeeded",
  taskId = "t1",
): GateRun => ({ id: `r${next++}`, taskId, kind, attempt, status, output });

const checks = (...names: string[]) => ({
  checks: ["lint", "test"].map((name) => ({ name, ok: !names.includes(name) })),
  flags: [],
});
const findings = (...severities: Severity[]) => ({
  summary: "",
  findings: severities.map((severity) => ({ severity, title: `a ${severity}` })),
});
const titles = (runs: GateRun[]) =>
  findCatches(runs).map((c) => `${c.gate} ${c.attempt}: ${c.title}`);

it("counts each failed check and each blocking finding, not minor ones", () => {
  const failed = run("check", 1, checks("lint", "test"), "failed");
  const review = run("review", 2, findings("major", "minor", "blocker", "nit"));
  const runs = [failed, run("check", 2, checks()), review];
  expect(titles(runs)).toEqual([
    "check 1: lint",
    "check 1: test",
    "review 2: a major",
    "review 2: a blocker",
  ]);
  expect(findCatches(runs).map((c) => c.runId)).toEqual([
    failed.id,
    failed.id,
    review.id,
    review.id,
  ]);
});

it("counts a repeated run once, by its last result", () => {
  const failed = () => run("check", 1, checks("test"), "failed");
  expect(titles([failed(), failed()])).toEqual(["check 1: test"]);
  expect(titles([failed(), run("check", 1, checks())])).toEqual([]);
});

it("ignores runs without a result, but not the result before them", () => {
  const interrupted = run("check", 1, null, "interrupted");
  const crashed = run("review", 1, null, "failed");
  expect(titles([interrupted, crashed])).toEqual([]);
  expect(titles([run("check", 1, checks("test"), "failed"), interrupted])).toEqual([
    "check 1: test",
  ]);
  expect(
    titles([run("check", 1, checks("test"), "failed"), run("check", 1, null, "running")]),
  ).toHaveLength(1);
});

it("does not count the baseline: a red base branch is not the agent's problem", () => {
  expect(titles([run("prepare", 0, checks("test"), "failed")])).toEqual([]);
});

it("has an empty record for an empty history", () => {
  expect(findCatches([])).toEqual([]);
  expect(gateRecord([])).toEqual({ caught: { check: 0, review: 0 }, marks: [] });
});

it("adds up all tasks and gives each mark once, to the first task that earned it", () => {
  const record = gateRecord([
    run("plan", 0, {}, "succeeded", "a"),
    run("plan", 0, {}, "succeeded", "b"),
    run("check", 1, checks("test"), "failed", "b"),
    run("plan", 0, { revised: true }, "succeeded", "a"),
    run("plan", 0, { revised: true }, "succeeded", "b"),
    run("review", 1, findings("major"), "succeeded", "a"),
    run("check", 1, checks("test"), "failed", "a"),
    run("check", 2, { ...checks("lint"), handedOver: true }, "failed", "a"),
  ]);
  expect(record).toEqual({
    caught: { check: 3, review: 1 },
    marks: [
      { kind: "check", taskId: "b" },
      { kind: "plan", taskId: "a" },
      { kind: "review", taskId: "a" },
      { kind: "handover", taskId: "a" },
    ],
  });
});

it("does not take a repeated planning run for a plan that was sent back", () => {
  const plans = [
    run("plan", 0, null, "failed"),
    run("plan", 0, null, "interrupted"),
    run("plan", 0, { revised: false }),
    run("plan", 0, { revised: false }),
  ];
  expect(gateRecord(plans).marks).toEqual([]);
});
