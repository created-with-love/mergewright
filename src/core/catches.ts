import { isBlocking } from "./machine.js";
import type { CheckOutput, ReviewOutput, RunKind, RunStatus } from "./types.js";

export type Gate = "check" | "review";
/** A failed check or a blocking finding. "Caught" says nothing about whether the finding is right. */
export type Catch = { runId: string; gate: Gate; attempt: number; title: string };

/** A one-time mark: `plan` is a plan a human sent back, `handover` a gate that asked a human. */
export type MarkKind = Gate | "plan" | "handover";
export type GateRecord = {
  caught: Record<Gate, number>;
  marks: { kind: MarkKind; taskId: string }[];
};

/** The part of a stored run that catches are read from. */
export type GateRun = {
  id: string;
  taskId: string;
  kind: RunKind;
  attempt: number;
  status: RunStatus;
  output: unknown;
};

/** What the gates of one task caught. `runs` has to be in the order in which they started. */
export function findCatches(runs: readonly GateRun[]): Catch[] {
  return verdicts(runs).flatMap(catchesIn);
}

/** Totals and first times over all tasks. Counts the gates' work, never a person's speed. */
export function gateRecord(runs: readonly GateRun[]): GateRecord {
  const record: GateRecord = { caught: { check: 0, review: 0 }, marks: [] };
  const mark = (kind: MarkKind, taskId: string) => {
    if (!record.marks.some((m) => m.kind === kind)) record.marks.push({ kind, taskId });
  };
  const planned = new Set<string>();
  const counted = new Set(verdicts(runs));
  for (const run of runs) {
    if (run.kind === "plan" && run.status === "succeeded") {
      // A finished plan is only made again when a human sent it back.
      if (planned.has(run.taskId)) mark("plan", run.taskId);
      planned.add(run.taskId);
    }
    if (!counted.has(run)) continue;
    for (const { gate } of catchesIn(run)) {
      record.caught[gate]++;
      mark(gate, run.taskId);
    }
    if ((run.output as CheckOutput | ReviewOutput).handedOver) mark("handover", run.taskId);
  }
  return record;
}

/** The last finished run of each gate in each attempt. A step can repeat after a crash or retry. */
function verdicts(runs: readonly GateRun[]): GateRun[] {
  const last = new Map<string, GateRun>();
  for (const run of runs) {
    const gate = run.kind === "check" || run.kind === "review";
    const finished = run.status === "succeeded" || run.status === "failed";
    if (gate && finished && run.output) last.set(`${run.taskId} ${run.kind} ${run.attempt}`, run);
  }
  return runs.filter((run) => last.get(`${run.taskId} ${run.kind} ${run.attempt}`) === run);
}

function catchesIn(run: GateRun): Catch[] {
  const found = (gate: Gate, title: string): Catch => {
    return { runId: run.id, gate, attempt: run.attempt, title };
  };
  if (run.kind === "check") {
    const { checks } = run.output as CheckOutput;
    return checks.filter((c) => !c.ok).map((c) => found("check", c.name));
  }
  const { findings } = run.output as ReviewOutput;
  return findings.filter(isBlocking).map((f) => found("review", f.title));
}
