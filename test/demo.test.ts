import { afterEach, beforeEach, expect, it } from "vitest";
import { findCatches } from "../src/core/catches.js";
import { DemoAgent } from "../src/demo/agent.js";
import { createDemoRepo, DEMO_TASK } from "../src/demo/repo.js";
import { Actions } from "../src/engine/actions.js";
import { Pipeline } from "../src/engine/pipeline.js";
import { Worker } from "../src/engine/worker.js";
import { type Connection, connect } from "../src/store/db.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import { tempDir } from "./helpers.js";

let conn: Connection;
let store: Store;
let worker: Worker;
let id: string;

beforeEach(async () => {
  conn = await connect();
  store = new Store(conn.db);
  const root = tempDir();
  const workspaces = new Map([["demo-shop", new Workspace(createDemoRepo(root), root)]]);
  worker = new Worker(store, new Pipeline(store, new DemoAgent(0), workspaces));
  ({ id } = await store.createTask({ repo: "demo-shop", ...DEMO_TASK }));
});
afterEach(() => conn.close());

async function settle() {
  while (await worker.tick()) {}
  return store.getTask(id);
}
async function expectThreeAttempts() {
  await new Actions(store).approve(id);
  expect(await settle()).toMatchObject({ status: "done", attempt: 3, reason: null });
  const gates = (await store.listRuns(id)).filter((r) => r.kind === "check" || r.kind === "review");
  expect(gates.map((r) => `${r.kind} ${r.status}`)).toEqual([
    "check failed",
    "check succeeded",
    "review succeeded",
    "check succeeded",
    "review succeeded",
  ]);
  expect(findCatches(gates)).toEqual([
    { runId: gates[0]?.id, gate: "check", attempt: 1, title: "test" },
    {
      runId: gates[2]?.id,
      gate: "review",
      attempt: 2,
      title: "A discount above 100% makes the total negative",
    },
  ]);
}

it("demo passes both gates on the third attempt", async () => {
  await settle();
  await expectThreeAttempts();
});

it("demo answers feedback with a new plan each time and says that it is scripted", async () => {
  const original = (await settle())?.plan;
  const seen = [original];
  for (const feedback of ["Reject discounts above 100%", "Same again", "Same again"]) {
    await new Actions(store).requestChanges(id, feedback);
    const plan = (await settle())?.plan;
    expect(plan?.summary).toContain(`"${feedback}"`);
    expect(plan?.summary).toContain("scripted");
    expect(seen).not.toContainEqual(plan);
    seen.push(plan);
  }
  await expectThreeAttempts();
});
