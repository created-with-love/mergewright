import { useEffect, useState } from "react";
import { type ListedTask, type Meta, usePoll } from "./api.js";
import { GateRecord } from "./GateRecord.js";
import { NewTask } from "./NewTask.js";
import { defaultTask, isFinal, pageTitle, STATUS_TEXT, tone, waitsForHuman } from "./status.js";
import { TaskView } from "./TaskView.js";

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
  const selected = hash === "new" ? undefined : hash;

  // The choice goes into the address once. Otherwise a new task would replace the one being read,
  // and an approval could hit a plan that nobody has seen.
  useEffect(() => {
    if (tasks && hash === "") location.replace(`#${defaultTask(tasks) ?? "new"}`);
  }, [tasks, hash]);
  useEffect(() => {
    if (tasks) document.title = pageTitle(tasks);
  }, [tasks]);

  const groups: [string, ListedTask[]][] = [
    ["Waiting for you", (tasks ?? []).filter((t) => waitsForHuman(t.status))],
    ["In progress", (tasks ?? []).filter((t) => !waitsForHuman(t.status) && !isFinal(t.status))],
    ["Finished", (tasks ?? []).filter((t) => isFinal(t.status))],
  ];

  return (
    <div className="layout">
      <aside className="sidebar">
        <header className="brand">
          <h1>Mergewright</h1>
          <a className="button" href="#new">
            New task
          </a>
          <p>Coding agents write the change. Checks, a review and you decide if it is ready.</p>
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
        <footer>
          {tasks && <GateRecord version={tasks.map((t) => t.updatedAt).join()} />}
          {meta && (
            <p>
              {meta.demo
                ? "Demo: the agent is scripted. Git, tests and the pipeline are real."
                : `Agent: ${meta.agent}`}
            </p>
          )}
        </footer>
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
          hash === "new" && (
            <NewTask repos={meta?.repos ?? []} demo={meta?.demo} onCreated={refresh} />
          )
        )}
      </main>
    </div>
  );
}
