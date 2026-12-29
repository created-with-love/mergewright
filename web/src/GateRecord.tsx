import { useEffect } from "react";
import type { MarkKind, GateRecord as Totals } from "../../src/core/catches.js";
import { usePoll } from "./api.js";

const MARKS: Record<MarkKind, string> = {
  check: "First catch by a check",
  review: "First catch by a review",
  plan: "First plan sent back",
  handover: "First hand-over to a human",
};

/** What the gates caught over all tasks. `version` changes when a task has moved. */
export function GateRecord({ version }: { version: string }) {
  const { data, refresh } = usePoll<Totals>("/gate-record", 60_000);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a move can add a catch
  useEffect(() => {
    void refresh();
  }, [version, refresh]);
  if (!data) return null;
  const { caught, marks } = data;
  return (
    // Closed on a phone, where it would push the task further down.
    <details className="record" open={matchMedia("(min-width: 50.01rem)").matches}>
      <summary>Gate record</summary>
      {caught.check + caught.review === 0 ? (
        <p>The gates have caught nothing yet.</p>
      ) : (
        <p>
          Caught by checks: {caught.check}
          <br />
          Caught by review: {caught.review}
        </p>
      )}
      {marks.length > 0 && (
        <ul>
          {marks.map((m) => (
            <li key={m.kind}>
              <a href={`#${m.taskId}`}>{MARKS[m.kind]}</a>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
