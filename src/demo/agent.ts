import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, AgentRequest, AgentResult } from "../agents/agent.js";
import type { Plan } from "../core/types.js";

const plan: Plan = {
  summary:
    "Add an optional percentage discount to cartTotal. Totals stay whole cents, so the discounted amount has to be rounded.",
  steps: [
    "Accept an options object with discountPercent in cartTotal",
    "Apply the discount to the subtotal and round to whole cents",
    "Cover the discount in test/cart.test.js",
  ],
  files: ["src/cart.js", "test/cart.test.js"],
  tests: ["10% off 1999 cents is 1799 cents", "No discount leaves the total unchanged"],
  risks: ["The task does not say what to do with a discount above 100%"],
};

const cart = (body: string) => `/** Total in whole cents. */
export function cartTotal(items, { discountPercent = 0 } = {}) {
${body}
}
`;
const SUBTOTAL =
  "  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);";
const VERSIONS = {
  unrounded: cart(`${SUBTOTAL}\n  return subtotal * (1 - discountPercent / 100);`),
  rounded: cart(`${SUBTOTAL}\n  return Math.round(subtotal * (1 - discountPercent / 100));`),
  validated: cart(`  if (!(discountPercent >= 0 && discountPercent <= 100)) {
    throw new RangeError("discountPercent must be between 0 and 100");
  }
${SUBTOTAL}
  return Math.round(subtotal * (1 - discountPercent / 100));`),
};
const DISCOUNT_TEST = `
test("applies a percentage discount in whole cents", () => {
  assert.equal(cartTotal([{ price: 1999, quantity: 1 }], { discountPercent: 10 }), 1799);
});
`;
const RANGE_TEST = `
test("rejects a discount outside 0 to 100", () => {
  for (const discountPercent of [-1, 101, Number.NaN]) {
    assert.throws(() => cartTotal([], { discountPercent }), RangeError);
  }
});
`;

/**
 * Scripted stand-in for a model. It makes two realistic mistakes, so the demo shows both gates.
 * Everything around it is real: git worktrees, test runs, the state machine and the database.
 */
export class DemoAgent implements Agent {
  readonly name = "scripted demo agent";
  constructor(private readonly delayMs = 1500) {}

  async run<T>(request: AgentRequest<T>): Promise<AgentResult<T>> {
    const say = async (message: string) => {
      request.onActivity(message);
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      request.signal.throwIfAborted();
    };
    const source = readFileSync(join(request.cwd, "src/cart.js"), "utf8");
    const answer = (data: unknown, text = ""): AgentResult<T> => ({
      text,
      data: data as T,
      usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 },
    });

    await say("Read src/cart.js");
    if (request.role === "planner") {
      await say("Read test/cart.test.js");
      return answer(revise(request.prompt));
    }
    if (request.role === "reviewer") {
      await say("Checking the diff against the task");
      return answer(review(source));
    }

    const next = nextVersion(source);
    await say("Edit src/cart.js");
    writeFileSync(join(request.cwd, "src/cart.js"), VERSIONS[next]);
    const test = next === "unrounded" ? DISCOUNT_TEST : next === "validated" ? RANGE_TEST : null;
    if (test) {
      await say("Edit test/cart.test.js");
      const path = join(request.cwd, "test/cart.test.js");
      writeFileSync(path, readFileSync(path, "utf8") + test);
    }
    return answer(undefined, `Wrote the ${next} version of cartTotal.`);
  }
}

/** Shows that feedback reaches the planner, without pretending that a script understood it. */
function revise(prompt: string): Plan {
  const feedback = /Address it:\n<feedback>\n([\s\S]*)\n<\/feedback>/.exec(prompt)?.[1];
  if (!feedback) return plan;
  const previous = /<previous_plan>\nRevision (\d+)/.exec(prompt)?.[1] ?? "1";
  return {
    ...plan,
    summary: `Revision ${Number(previous) + 1}, a scripted answer to your feedback: "${feedback}". ${plan.summary}`,
    risks: [
      "This demo agent is scripted. A real one would work your feedback into the steps, this one writes the same code either way",
      ...plan.risks,
    ],
  };
}

function nextVersion(source: string): keyof typeof VERSIONS {
  if (source === VERSIONS.unrounded) return "rounded";
  if (source === VERSIONS.rounded) return "validated";
  return "unrounded";
}

function review(source: string) {
  if (source === VERSIONS.validated) {
    return {
      summary: "Matches the task. The discount is rounded, validated and tested.",
      findings: [
        {
          severity: "nit",
          file: "src/cart.js",
          line: 1,
          title: "Document discountPercent",
          detail: "The comment does not mention the new option.",
        },
      ],
    };
  }
  return {
    summary: "The happy path is right, but the discount is not validated.",
    findings: [
      {
        severity: "major",
        file: "src/cart.js",
        line: 4,
        title: "A discount above 100% makes the total negative",
        detail:
          "cartTotal(items, { discountPercent: 150 }) returns a negative amount, so checkout would owe the customer money. Reject values outside 0 to 100.",
      },
    ],
  };
}
