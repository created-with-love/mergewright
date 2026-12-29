import type { ReactNode } from "react";
import type { Catch } from "../../src/core/catches.js";
import type { CheckOutput, ReviewOutput, RunKind } from "../../src/core/types.js";
import type { Details } from "./api.js";
import { Catches } from "./Catches.js";
import { FindingList, FlagList } from "./Ledger.js";
import { inspectCommand } from "./status.js";

type Props = { details: Details; catches: Catch[]; onShow: (runId: string) => void };

/** What a human needs to decide on the merge. It never offers to merge. */
export function Done({ details: { task, runs, repoPath }, catches, onShow }: Props) {
  const latest = <T,>(kind: RunKind) =>
    runs.findLast((r) => r.kind === kind && r.status === "succeeded")?.output as T | undefined;
  const { checks = [], flags = [] } = latest<CheckOutput>("check") ?? {};
  const { findings = [] } = latest<ReviewOutput>("review") ?? {};
  return (
    <section className="done">
      <p>
        {task.prUrl ? (
          <a href={task.prUrl}>Open the pull request</a>
        ) : (
          <>
            The change is on branch <code>{task.branch}</code>.
          </>
        )}{" "}
        Merging is up to you.
      </p>
      <dl className="evidence">
        <Row name="Checks passed">{checks.map((c) => c.name).join(", ")}</Row>
        <Row name="Guard">
          {flags.length > 0 ? <FlagList flags={flags} /> : "No change was flagged."}
        </Row>
        <Row name="Review notes">
          {findings.length > 0 ? <FindingList findings={findings} /> : "None are open."}
        </Row>
        <Row name="Catches">
          <Catches catches={catches} final onShow={onShow} />
        </Row>
        {!task.prUrl && task.branch && task.config && (
          <Row name="See the change">
            <code className="command">
              {inspectCommand(repoPath, task.config.baseBranch, task.branch)}
            </code>
          </Row>
        )}
      </dl>
    </section>
  );
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
