import type { Ref } from "react";
import type { Catch } from "../../src/core/catches.js";
import { isBlocking } from "../../src/core/machine.js";
import type {
  AnchoredFinding,
  CheckOutput,
  CheckResult,
  GuardFlag,
  ReviewOutput,
  RunKind,
} from "../../src/core/types.js";
import type { Run } from "./api.js";
import { Catches } from "./Catches.js";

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

type Props = {
  runs: Run[];
  /** Left out where the page already lists them. */
  catches?: Catch[];
  openId: string | undefined;
  onOpen: (runId: string | undefined) => void;
  onShow: (runId: string) => void;
  evidence: Ref<HTMLDivElement>;
};

/** One row per attempt. Reading down shows what each gate caught and when it was satisfied. */
export function Ledger({ runs, catches, openId, onOpen, onShow, evidence }: Props) {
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
          onClick={() => onOpen(run.id === openId ? undefined : run.id)}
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
        <>
          {catches && <Catches catches={catches} final={false} onShow={onShow} />}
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
        </>
      )}
      {open && (
        <div ref={evidence} tabIndex={-1} className="evidence-of-run">
          <h4>
            {COLUMNS.find((c) => c.kind === open.kind)?.name}, attempt {open.attempt}
          </h4>
          <RunDetails run={open} />
        </div>
      )}
    </section>
  );
}

function RunDetails({ run }: { run: Run }) {
  if (run.error) return <pre className="output">{run.error}</pre>;
  if (!run.output) return <p className="quiet">Nothing recorded yet.</p>;
  if (run.kind === "check") {
    const { checks, flags } = run.output as CheckOutput;
    return (
      <div className="run-details">
        <FlagList flags={flags} />
        <CheckList checks={checks} />
      </div>
    );
  }
  if (run.kind === "review") {
    const { summary, findings } = run.output as ReviewOutput;
    return (
      <div className="run-details">
        <p>{summary}</p>
        <FindingList findings={findings} />
      </div>
    );
  }
  return <p className="run-details">{(run.output as { text?: string }).text}</p>;
}

/** Why a gate or the preparation stopped the task: only what failed, with its output. */
export function StopEvidence({ run }: { run: Run | undefined }) {
  if (!run?.output) return null;
  if (run.kind === "check" || run.kind === "prepare") {
    const failed = (run.output as CheckOutput).checks.filter((c) => !c.ok);
    return failed.length > 0 ? <CheckList checks={failed} /> : null;
  }
  if (run.kind !== "review") return null;
  const blocking = (run.output as ReviewOutput).findings.filter(isBlocking);
  return blocking.length > 0 ? <FindingList findings={blocking} /> : null;
}

function CheckList({ checks }: { checks: CheckResult[] }) {
  return (
    <div className="checks">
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

export function FlagList({ flags }: { flags: GuardFlag[] }) {
  if (flags.length === 0) return null;
  return (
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
  );
}

export function FindingList({ findings }: { findings: AnchoredFinding[] }) {
  if (findings.length === 0) return null;
  return (
    <ul className="findings">
      {findings.map((f) => (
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
  );
}

export function duration(ms: number): string {
  if (ms === 0) return "";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
