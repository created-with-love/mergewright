import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Connection, connect } from "../src/store/db.js";
import { tasks } from "../src/store/schema.js";
import { Store } from "../src/store/store.js";

let conn: Connection;
let store: Store;
const input = { repo: "app", title: "t", description: "d" };

beforeAll(async () => {
  conn = await connect(process.env.TEST_DATABASE_URL);
  store = new Store(conn.db);
});
beforeEach(async () => {
  await conn.db.delete(tasks);
});
afterAll(() => conn.close());

describe("Store", () => {
  it("never leases one task to two workers", async () => {
    for (let i = 0; i < 5; i++) await store.createTask(input);
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, i) => store.claim(`w${i}`, 60_000)),
    );
    const ids = claims.flatMap((t) => (t ? [t.id] : []));
    expect(new Set(ids).size).toBe(ids.length);
    // SKIP LOCKED may return nothing to a racing worker. It must never hand out duplicates.
    while (await store.claim("late", 60_000)) ids.push("late");
    expect(ids).toHaveLength(5);
  });

  it("hands a task over once its lease expired", async () => {
    await store.createTask(input);
    const first = await store.claim("crashed", 1);
    await new Promise((r) => setTimeout(r, 20));
    const second = await store.claim("healthy", 60_000);
    expect(second?.id).toBe(first?.id);
    if (!first) throw new Error("unreachable");
    expect(await store.heartbeat(first, "crashed", 60_000)).toBe(false);
    expect(
      await store.transition(first.id, "preparing", "planning", {}, { owner: "crashed" }),
    ).toBe(undefined);
  });

  it("stops the heartbeat of a cancelled task and drops its result", async () => {
    await store.createTask(input);
    const task = await store.claim("w", 60_000);
    if (!task) throw new Error("unreachable");
    await store.transition(task.id, "preparing", "cancelled");
    expect(await store.heartbeat(task, "w", 60_000)).toBe(false);
    expect(
      await store.transition(task.id, "preparing", "planning", {}, { owner: "w" }),
    ).toBeUndefined();
    expect((await store.getTask(task.id))?.status).toBe("cancelled");
  });

  it("does not hand tasks waiting for a human to workers", async () => {
    const task = await store.createTask(input);
    await store.transition(task.id, "preparing", "needs_human", { reason: "why" });
    expect(await store.claim("w", 60_000)).toBeUndefined();
  });

  it("rejects illegal transitions", async () => {
    const task = await store.createTask(input);
    await expect(store.transition(task.id, "preparing", "done")).rejects.toThrow(/Illegal/);
  });

  it("sums cost over failed runs too", async () => {
    const task = await store.createTask(input);
    const a = await store.startRun(task.id, "plan", 0);
    await store.finishRun(a, { status: "succeeded", costUsd: 0.5, durationMs: 1000 });
    const b = await store.startRun(task.id, "implement", 1);
    await store.finishRun(b, { status: "failed", costUsd: 0.25, durationMs: 500 });
    expect(await store.usage(task.id)).toEqual({ costUsd: 0.75, activeMs: 1500 });
  });
});
