import { formatCost } from "./limits.js";
import type { CheckOutput, Plan, ReviewOutput } from "./types.js";

/** Pull request description: what the human needs in order to decide on the merge. */
export function renderReport(input: {
  description: string;
  plan: Plan;
  check: CheckOutput;
  review: ReviewOutput;
  attempts: number;
  costUsd: number;
}): string {
  const { plan, check, review } = input;
  const sections = [plan.summary];
  if (check.flags.length > 0) {
    sections.push(
      `## ⚠️ Look at these first\n\n${check.flags
        .map((f) => `- \`${f.file}${f.line ? `:${f.line}` : ""}\` ${f.message} (${f.rule})`)
        .join("\n")}`,
    );
  }
  sections.push(
    `## Checks\n\n${check.checks
      .map((c) => `- ${c.ok ? "✅" : "❌"} ${c.name}: \`${c.command}\``)
      .join("\n")}`,
    `## Agent review\n\n${review.summary}${review.findings
      .map((f) => `\n- **${f.severity}** \`${f.file}:${f.line}\` ${f.title}`)
      .join("")}`,
    `<details><summary>Original task</summary>\n\n${input.description}\n\n</details>`,
    `Written by a coding agent through Mergewright in ${input.attempts} attempt${
      input.attempts === 1 ? "" : "s"
    }, agent cost ${formatCost(input.costUsd)}. A human has to review and merge.`,
  );
  return sections.join("\n\n");
}
