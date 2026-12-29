import { useEffect, useState } from "react";
import type { TaskStatus } from "../../src/core/types.js";
import { type ListedTask, type Meta, usePoll } from "./api.js";
import { NewTask } from "./NewTask.js";
import { TaskView } from "./TaskView.js";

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
const FINAL: TaskStatus[] = ["done", "cancelled"];

export const waitsForHuman = (status: TaskStatus) =>
  status === "awaiting_approval" || status === "needs_human";

export function tone(status: TaskStatus): string {
  if (waitsForHuman(status)) return "human";
  if (status === "done") return "pass";
  return status === "cancelled" ? "idle" : "busy";
}

function useHash(): string {
  const [hash, setHash] = useState(location.hash.slice(1));
  useEffect(() => {
    const update = () => setHash(location.hash.slice(1));
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return hash;
}

export function App() {
  const { data: meta } = usePoll<Meta>("/meta", 60_000);
  const { data: tasks, error, refresh } = usePoll<ListedTask[]>("/tasks", 1500);
  const hash = useHash();
  const selected = hash === "new" ? undefined : hash || tasks?.[0]?.id;

  const groups: [string, ListedTask[]][] = [
    ["Waiting for you", (tasks ?? []).filter((t) => waitsForHuman(t.status))],
    [
      "In progress",
      (tasks ?? []).filter((t) => !waitsForHuman(t.status) && !FINAL.includes(t.status)),
    ],
    ["Finished", (tasks ?? []).filter((t) => FINAL.includes(t.status))],
  ];

  return (
    <div className="layout">
      <aside className="sidebar">
        <header className="brand">
          <h1>Mergewright</h1>
          <a className="button" href="#new">
            New task
          </a>
        </header>
        <nav aria-label="Tasks">
          {groups.map(
            ([name, items]) =>
              items.length > 0 && (
                <section key={name}>
                  <h2>{name}</h2>
                  {items.map((t) => (
                    <a
                      key={t.id}
                      href={`#${t.id}`}
                      className="task-link"
                      aria-current={t.id === selected ? "page" : undefined}
                    >
                      <span className="task-title">{t.title}</span>
                      <span className="task-meta">
                        <span className={`status ${tone(t.status)}`}>{STATUS_TEXT[t.status]}</span>
                        <span>{t.repo}</span>
                      </span>
                    </a>
                  ))}
                </section>
              ),
          )}
        </nav>
        {meta && (
          <footer>
            {meta.demo
              ? "Demo: the agent is scripted. Git, tests and the pipeline are real."
              : `Agent: ${meta.agent}`}
          </footer>
        )}
      </aside>
      <main>
        {error && (
          <p className="notice" role="alert">
            Can't reach the server. Showing the last known state.
          </p>
        )}
        {selected ? (
          <TaskView key={selected} id={selected} onChange={refresh} />
        ) : (
          tasks && <NewTask repos={meta?.repos ?? []} demo={meta?.demo} onCreated={refresh} />
        )}
      </main>
    </div>
  );
}
