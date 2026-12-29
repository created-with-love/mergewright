import type { TaskStatus } from "../../src/core/types.js";

export const STATUS_TEXT: Record<TaskStatus, string> = {
  preparing: "Preparing the worktree",
  planning: "Planning",
  awaiting_approval: "Approve the plan",
  implementing: "Implementing",
  checking: "Running checks",
  reviewing: "In review",
  publishing: "Publishing",
  done: "Ready to merge",
  needs_human: "Needs your help",
  cancelled: "Cancelled",
};

type Listed = { id: string; status: TaskStatus };

export const isFinal = (status: TaskStatus) => status === "done" || status === "cancelled";
export const waitsForHuman = (status: TaskStatus) =>
  status === "awaiting_approval" || status === "needs_human";

export function tone(status: TaskStatus): string {
  if (waitsForHuman(status)) return "human";
  if (status === "done") return "pass";
  return status === "cancelled" ? "idle" : "busy";
}

/** The task to open when the address names none. `tasks` starts with the newest. */
export function defaultTask(tasks: readonly Listed[]): string | undefined {
  return (tasks.find((t) => waitsForHuman(t.status)) ?? tasks[0])?.id;
}

export function pageTitle(tasks: readonly Listed[]): string {
  const waiting = tasks.filter((t) => waitsForHuman(t.status)).length;
  return waiting > 0 ? `(${waiting}) Mergewright` : "Mergewright";
}

/** Status events are stored as "needs_human: reason", which is not what the page calls it. */
export function eventText({ type, message }: { type: string; message: string }): string {
  if (type === "feedback") return `Feedback: ${message}`;
  if (type !== "status") return message;
  return message.replace(/^[a-z_]+/, (name) => STATUS_TEXT[name as TaskStatus] ?? name);
}

/** Shows what the task changed since it left the base branch. */
export function inspectCommand(repoPath: string | null, base: string, branch: string): string {
  const range = quote(`${base}...${branch}`);
  return repoPath ? `git -C ${quote(repoPath)} diff ${range}` : `git diff ${range}`;
}

function quote(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}
