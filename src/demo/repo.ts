import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FILES: Record<string, string> = {
  "package.json": `${JSON.stringify({ name: "demo-shop", type: "module", private: true }, null, 2)}\n`,
  "src/cart.js": `/** Total in whole cents. */
export function cartTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}
`,
  "test/cart.test.js": `import assert from "node:assert/strict";
import { test } from "node:test";
import { cartTotal } from "../src/cart.js";

test("adds up prices and quantities", () => {
  assert.equal(cartTotal([{ price: 500, quantity: 2 }, { price: 99, quantity: 1 }]), 1099);
});
`,
  "mergewright.config.json": `${JSON.stringify(
    {
      checks: [
        { name: "syntax", command: "node --check src/cart.js" },
        { name: "test", command: "node --test" },
      ],
    },
    null,
    2,
  )}\n`,
};

export const DEMO_TASK = {
  title: "Add percentage discounts to the cart",
  description:
    "cartTotal should accept an optional discountPercent. Prices are whole cents, and the total has to stay in whole cents.",
};

/** Creates a small shop repository with real tests and returns its path. */
export function createDemoRepo(root: string): string {
  const repo = join(root, "demo-shop");
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git(
    ...["-c", "user.name=Demo", "-c", "user.email=demo@localhost", "-c", "commit.gpgsign=false"],
    ...["commit", "--quiet", "--message", "Initial shop"],
  );
  return repo;
}
