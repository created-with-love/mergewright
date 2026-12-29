import type { AnchoredFinding, TaskStatus } from "./types.js";

/** The only moves a task can make. Anything else is a bug and is rejected by the store. */
const TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  preparing: ["planning", "needs_human", "cancelled"],
  planning: ["awaiting_approval", "needs_human", "cancelled"],
  awaiting_approval: ["implementing", "planning", "cancelled"],
  implementing: ["checking", "needs_human", "cancelled"],
  checking: ["reviewing", "implementing", "needs_human", "cancelled"],
  reviewing: ["publishing", "implementing", "needs_human", "cancelled"],
  publishing: ["done", "needs_human", "cancelled"],
  needs_human: [
    "preparing",
    "planning",
    "implementing",
    "checking",
    "reviewing",
    "publishing",
    "cancelled",
  ],
  done: [],
  cancelled: [],
};

/** Statuses a worker picks up. The rest wait for a person or are final. */
export const WORKER_STATUSES = [
  "preparing",
  "planning",
  "implementing",
  "checking",
  "reviewing",
  "publishing",
] as const satisfies readonly TaskStatus[];
export type WorkerStatus = (typeof WORKER_STATUSES)[number];

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Only blockers and majors send work back. Minor findings and nits go to the human. */
export function isBlocking(finding: AnchoredFinding): boolean {
  return finding.severity === "blocker" || finding.severity === "major";
}
