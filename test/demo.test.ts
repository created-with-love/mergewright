import { expect, it } from "vitest";
import { DemoAgent } from "../src/demo/agent.js";
import { createDemoRepo, DEMO_TASK } from "../src/demo/repo.js";
import { Actions } from "../src/engine/actions.js";
import { Pipeline } from "../src/engine/pipeline.js";
import { Worker } from "../src/engine/worker.js";
import { connect } from "../src/store/db.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import { tempDir } from "./helpers.js";

it("demo passes both gates on the third attempt", async () => {
  const conn = await connect();
  const store = new Store(conn.db);
  const root = tempDir();
  const workspaces = new Map([["demo-shop", new Workspace(createDemoRepo(root), root)]]);
  const worker = new Worker(store, new Pipeline(store, new DemoAgent(0), workspaces));
  const { id } = await store.createTask({ repo: "demo-shop", ...DEMO_TASK });
  while (await worker.tick()) {}
  await new Actions(store).approve(id);
  while (await worker.tick()) {}
  const task = await store.getTask(id);
  expect(task).toMatchObject({ status: "done", attempt: 3, reason: null });
  const gates = (await store.listRuns(id)).filter((r) => r.kind === "check" || r.kind === "review");
  expect(gates.map((r) => `${r.kind} ${r.status}`)).toEqual([
    "check failed",
    "check succeeded",
    "review succeeded",
    "check succeeded",
    "review succeeded",
  ]);
  await conn.close();
});
