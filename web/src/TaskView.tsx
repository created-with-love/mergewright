import { type ReactNode, useEffect, useRef, useState } from "react";
import { formatCost } from "../../src/core/limits.js";
import type { Plan } from "../../src/core/types.js";
import { STATUS_TEXT, tone } from "./App.js";
import { api, type Details, useEvents, usePoll } from "./api.js";
import { duration, Ledger } from "./Ledger.js";

export function TaskView({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, error, refresh } = usePoll<Details>(`/tasks/${id}`, 1000);
  const [failure, setFailure] = useState<string>();
  if (!data) return error ? <p className="notice">{error}</p> : null;
  const { task, runs, usage } = data;

  const act = async (action: string, feedback?: string) => {
    try {
      await api(`/tasks/${id}/${action}`, { feedback });
      setFailure(undefined);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    }
    await refresh();
    onChange();
  };
  const active = task.status !== "done" && task.status !== "cancelled";

  return (
    <article className="task">
      <header className="task-header">
        <div>
          <h2>{task.title}</h2>
          <p className={`status ${tone(task.status)}`} aria-live="polite">
            {STATUS_TEXT[task.status]}
          </p>
        </div>
        {active && (
          <button
            type="button"
            onClick={() => confirm("Stop this task and remove its worktree?") && act("cancel")}
          >
            Cancel task
          </button>
        )}
      </header>

      <dl className="facts">
        <Fact name="Repository">{task.repo}</Fact>
        {task.branch && <Fact name="Branch">{task.branch}</Fact>}
        <Fact name="Agent cost">
          {formatCost(usage.costUsd)}
          {task.limits && ` of ${formatCost(task.limits.maxCostUsd)}`}
        </Fact>
        <Fact name="Active time">{duration(usage.activeMs) || "0 s"}</Fact>
      </dl>

      {failure && (
        <p className="notice" role="alert">
          {failure}
        </p>
      )}

      {task.status === "awaiting_approval" && task.plan && (
        <Decision
          title="Approve this plan?"
          confirm="Approve plan"
          revise="Send back"
          placeholder="What should change in the plan?"
          onConfirm={() => act("approve")}
          onRevise={(text) => act("request-changes", text)}
        >
          <PlanView plan={task.plan} />
        </Decision>
      )}
      {task.status === "needs_human" && (
        <Decision
          title="The pipeline stopped"
          confirm="Retry"
          revise="Retry with advice"
          placeholder="What should the agent know?"
          onConfirm={() => act("retry")}
          onRevise={(text) => act("retry", text)}
        >
          <p className="reason">{task.reason}</p>
          <p className="quiet">
            A retry continues from the last checkpoint and grants one more allowance of attempts,
            time and cost.
            {task.worktree && (
              <>
                {" "}
                The work so far is in <code>{task.worktree}</code>.
              </>
            )}
          </p>
        </Decision>
      )}
      {task.status === "done" && (
        <p className="done">
          {task.prUrl ? (
            <a href={task.prUrl}>Open the pull request</a>
          ) : (
            <>
              The change is on branch <code>{task.branch}</code>.
            </>
          )}{" "}
          Merging is up to you.
        </p>
      )}

      <Ledger runs={runs} />
      <Diff id={id} headSha={task.headSha} />
      {task.plan && task.status !== "awaiting_approval" && (
        <details className="block">
          <summary>Plan</summary>
          <PlanView plan={task.plan} />
        </details>
      )}
      <details className="block">
        <summary>Task description</summary>
        <p className="prose">{task.description}</p>
      </details>
      <Log id={id} />
    </article>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Decision(props: {
  title: string;
  confirm: string;
  revise: string;
  placeholder: string;
  children: ReactNode;
  onConfirm: () => Promise<void>;
  onRevise: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    await action();
    setBusy(false);
  };
  return (
    <section className="decision">
      <h3>{props.title}</h3>
      {props.children}
      <textarea
        rows={2}
        value={text}
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={busy || text.trim() !== ""}
          onClick={() => run(props.onConfirm)}
        >
          {props.confirm}
        </button>
        <button
          type="button"
          disabled={busy || text.trim() === ""}
          onClick={() => run(() => props.onRevise(text))}
        >
          {props.revise}
        </button>
      </div>
    </section>
  );
}

function PlanView({ plan }: { plan: Plan }) {
  const lists: [string, string[]][] = [
    ["Tests must prove", plan.tests],
    ["Risks", plan.risks],
    ["Files", plan.files],
  ];
  return (
    <div className="plan">
      <p>{plan.summary}</p>
      <ol>
        {plan.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      {lists.map(
        ([name, items]) =>
          items.length > 0 && (
            <div key={name}>
              <h4>{name}</h4>
              <ul>
                {items.map((i) => (
                  <li key={i}>{name === "Files" ? <code>{i}</code> : i}</li>
                ))}
              </ul>
            </div>
          ),
      )}
    </div>
  );
}

function Diff({ id, headSha }: { id: string; headSha: string | null }) {
  const [diff, setDiff] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new checkpoint means a new diff
  useEffect(() => {
    let current = true;
    api<{ diff: string }>(`/tasks/${id}/diff`)
      .then((r) => current && setDiff(r.diff))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [id, headSha]);
  if (!diff) return null;
  const files = diff.split(/^(?=diff --git )/m).filter(Boolean);
  return (
    <section>
      <h3>Changes</h3>
      {files.map((file) => {
        const [head = "", ...lines] = file.trimEnd().split("\n");
        const body = lines.slice(
          Math.max(
            0,
            lines.findIndex((l) => l.startsWith("@@")),
          ),
        );
        return (
          <details key={head} className="file" open={files.length <= 6}>
            <summary>
              <code>{head.replace(/^diff --git a\/(.+) b\/\1$/, "$1")}</code>
            </summary>
            <pre className="diff">
              {body.map((line, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity
                <span key={i} className={DIFF_CLASS[line[0] ?? ""]}>
                  {`${line}\n`}
                </span>
              ))}
            </pre>
          </details>
        );
      })}
    </section>
  );
}
const DIFF_CLASS: Record<string, string> = { "+": "add", "-": "del", "@": "hunk" };

function Log({ id }: { id: string }) {
  const events = useEvents(id);
  const end = useRef<HTMLOListElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a line arrives
  useEffect(() => {
    end.current?.scrollTo({ top: end.current.scrollHeight });
  }, [events.length]);
  return (
    <section>
      <h3>Log</h3>
      <ol className="log" ref={end}>
        {events.map((e) => (
          <li key={e.id} className={e.type}>
            <time>{new Date(e.createdAt).toLocaleTimeString()}</time>
            <span>{e.message}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
