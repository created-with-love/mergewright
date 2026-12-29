import { useState } from "react";
import { isBlocking } from "../../src/core/machine.js";
import type { CheckOutput, ReviewOutput, RunKind } from "../../src/core/types.js";
import type { Run } from "./api.js";

type Verdict = { tone: "pass" | "back" | "fail" | "busy" | "idle"; text: string };

function verdict(run: Run): Verdict {
  if (run.status === "running") return { tone: "busy", text: "Running" };
  if (run.status === "interrupted") return { tone: "idle", text: "Interrupted" };
  if (run.kind === "check" && run.output) {
    const { checks, flags } = run.output as CheckOutput;
    const failed = checks.filter((c) => !c.ok);
    if (failed.length > 0) {
      return { tone: "back", text: `Sent back: ${failed.map((c) => c.name).join(", ")} failed` };
    }
    const flagged = flags.length > 0 ? `, ${flags.length} flagged` : "";
    return { tone: "pass", text: `${checks.length} passed${flagged}` };
  }
  if (run.status === "failed") return { tone: "fail", text: "Failed" };
  if (run.kind === "review") {
    const { findings } = run.output as ReviewOutput;
    const blocking = findings.filter(isBlocking).length;
    if (blocking > 0) return { tone: "back", text: `Sent back: ${blocking} to fix` };
    const notes = findings.length;
    return { tone: "pass", text: notes > 0 ? `Approved, ${notes} to note` : "Approved" };
  }
  return { tone: "pass", text: run.kind === "implement" ? "Committed" : "Done" };
}

const COLUMNS: { kind: RunKind; name: string }[] = [
  { kind: "implement", name: "Implement" },
  { kind: "check", name: "Checks" },
  { kind: "review", name: "Review" },
];

/** One row per attempt. Reading down shows what each gate caught and when it was satisfied. */
export function Ledger({ runs }: { runs: Run[] }) {
  const [openId, setOpenId] = useState<string>();
  const attempts = [...new Set(runs.filter((r) => r.attempt > 0).map((r) => r.attempt))];
  const open = runs.find((r) => r.id === openId);

  const cell = (run: Run | undefined, key: string) => {
    if (!run) return <td key={key} />;
    const { tone, text } = verdict(run);
    return (
      <td key={key}>
        <button
          type="button"
          className={`cell ${tone}`}
          aria-expanded={run.id === openId}
          onClick={() => setOpenId(run.id === openId ? undefined : run.id)}
        >
          <span>{text}</span>
          <small>{duration(run.durationMs)}</small>
        </button>
      </td>
    );
  };

  return (
    <section>
      <h3>Attempts</h3>
      {attempts.length === 0 ? (
        <p className="quiet">No code yet. Attempts appear here once the plan is approved.</p>
      ) : (
        <div className="scroll">
          <table className="ledger">
            <thead>
              <tr>
                <th scope="col">Attempt</th>
                {COLUMNS.map((c) => (
                  <th scope="col" key={c.kind}>
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {attempts.map((n) => (
                <tr key={n}>
                  <th scope="row">{n}</th>
                  {COLUMNS.map(({ kind }) =>
                    cell(
                      runs.findLast((r) => r.kind === kind && r.attempt === n),
                      kind,
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <RunDetails run={open} />}
    </section>
  );
}

export function RunDetails({ run }: { run: Run }) {
  if (run.error) return <pre className="output">{run.error}</pre>;
  if (!run.output) return <p className="quiet">Nothing recorded yet.</p>;
  if (run.kind === "check" || run.kind === "prepare") {
    const { checks, flags } = run.output as CheckOutput;
    return (
      <div className="run-details">
        {flags.length > 0 && (
          <ul className="findings">
            {flags.map((f) => (
              <li key={`${f.rule}${f.file}${f.line}`}>
                <strong className="severity flag">flagged</strong>
                <div>
                  <p>{f.message}</p>
                  <code>
                    {f.file}
                    {f.line ? `:${f.line}` : ""}
                  </code>
                </div>
              </li>
            ))}
          </ul>
        )}
        {checks.map((c) => (
          <details key={c.name} open={!c.ok}>
            <summary>
              <span className={`status ${c.ok ? "pass" : "back"}`}>{c.name}</span>{" "}
              <code>{c.command}</code> {c.timedOut ? "timed out" : `exit ${c.exitCode}`}
            </summary>
            <pre className="output">{c.output || "No output"}</pre>
          </details>
        ))}
      </div>
    );
  }
  if (run.kind === "review") return <Findings review={run.output as ReviewOutput} />;
  return <p className="run-details">{(run.output as { text?: string }).text}</p>;
}

export function Findings({ review }: { review: ReviewOutput }) {
  return (
    <div className="run-details">
      <p>{review.summary}</p>
      <ul className="findings">
        {review.findings.map((f) => (
          <li key={`${f.file}${f.line}${f.title}`}>
            <strong className={`severity ${f.severity}`}>{f.severity}</strong>
            <div>
              <p>
                <b>{f.title}</b>
              </p>
              <p>{f.detail}</p>
              <code>
                {f.file}:{f.line}
              </code>
              {!f.anchored && <small> This file is not in the diff, so double-check it.</small>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function duration(ms: number): string {
  if (ms === 0) return "";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
