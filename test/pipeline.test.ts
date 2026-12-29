import { existsSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentError } from "../src/agents/agent.js";
import type { CheckOutput, ReviewOutput } from "../src/core/types.js";
import { Actions } from "../src/engine/actions.js";
import { Pipeline } from "../src/engine/pipeline.js";
import { Worker } from "../src/engine/worker.js";
import { type Connection, connect } from "../src/store/db.js";
import { type Task, tasks } from "../src/store/schema.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import {
  approved,
  createRepo,
  edit,
  FakeAgent,
  git,
  major,
  plan,
  tempDir,
  write,
} from "./helpers.js";

let conn: Connection;
let store: Store;
let actions: Actions;

beforeAll(async () => {
  conn = await connect(process.env.TEST_DATABASE_URL);
  store = new Store(conn.db);
  actions = new Actions(store);
});
beforeEach(async () => {
  await conn.db.delete(tasks);
});
afterAll(() => conn.close());

async function setup(agent: FakeAgent, repo = createRepo(), leaseMs = 60_000) {
  const workspace = new Workspace(repo, tempDir());
  const pipeline = new Pipeline(store, agent, new Map([["app", workspace]]));
  const worker = new Worker(store, pipeline, { leaseMs });
  const { id } = await store.createTask({ repo: "app", title: "Change value", description: "d" });
  const current = async (): Promise<Task> => {
    const task = await store.getTask(id);
    if (!task) throw new Error("task vanished");
    return task;
  };
  /** Works until the task waits for a person or is finished. */
  const settle = async () => {
    while (await worker.tick()) {}
    return current();
  };
  return { id, repo, worker, settle, current };
}
const output = async <T>(id: string, kind: string) =>
  (await store.listRuns(id)).findLast((r) => r.kind === kind)?.output as T;

describe("pipeline", () => {
  it("goes from task to branch, looping through failed checks and review", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [
        edit({ "value.txt": "bad\n" }),
        edit({ "value.txt": "good 1\n" }),
        edit({ "value.txt": "good 2\n" }),
      ],
      reviewer: [() => major(), () => approved],
    });
    const { id, repo, settle } = await setup(agent);

    const waiting = await settle();
    expect(waiting.status).toBe("awaiting_approval");
    expect(agent.prompts.map((p) => p.role)).toEqual(["planner"]);

    await actions.approve(id);
    const done = await settle();
    expect(done).toMatchObject({ status: "done", attempt: 3, prUrl: null, worktree: null });
    const [, first, second, , third] = agent.prompts;
    expect(first?.prompt).not.toContain("<feedback>");
    expect(second?.prompt).toContain('Check "value"');
    expect(third?.prompt).toContain("[major] value.txt:1 Wrong value");

    expect(git(repo, "show", `${done.branch}:value.txt`)).toBe("good 2");
    expect(git(repo, "show", "main:value.txt")).toBe("good");
    expect((await output<{ report: string }>(id, "publish")).report).toContain("3 attempts");
    expect((await store.usage(id)).costUsd).toBeCloseTo(0.6);
  });

  it("stops before spending anything when the base branch is red", async () => {
    const agent = new FakeAgent({});
    const { settle } = await setup(agent, createRepo({}, { "value.txt": "bad\n" }));
    const task = await settle();
    expect(task).toMatchObject({ status: "needs_human", resumeStatus: "preparing" });
    expect(task.reason).toMatch(/already failing: value/);
    expect(agent.prompts).toEqual([]);
  });

  it("hands over after the last attempt and resumes with the human's advice", async () => {
    const bad = (n: number) => edit({ "value.txt": `bad ${n}\n` });
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [bad(1), bad(2), edit({ "value.txt": "good!\n" })],
      reviewer: [() => approved],
    });
    const { id, settle } = await setup(agent, createRepo({ limits: { maxAttempts: 2 } }));
    await settle();
    await actions.approve(id);
    const stuck = await settle();
    expect(stuck).toMatchObject({ status: "needs_human", attempt: 2 });
    expect(stuck.reason).toBe("Checks still fail after attempt 2");

    await actions.retry(id, "Write good");
    expect((await settle()).status).toBe("done");
    expect(agent.prompts.at(-2)?.prompt).toMatch(/Check "value"[\s\S]*From the human:\nWrite good/);
  });

  it("stops at the cost limit, counting failed runs", async () => {
    const agent = new FakeAgent({
      planner: [
        () => {
          throw new AgentError("overloaded", { costUsd: 0.5, inputTokens: 0, outputTokens: 0 });
        },
      ],
    });
    const { id, settle } = await setup(agent, createRepo({ limits: { maxCostUsd: 0.4 } }));
    expect((await settle()).reason).toBe("overloaded");
    expect((await store.usage(id)).costUsd).toBe(0.5);
    await conn.db.update(tasks).set({ status: "planning" });
    expect((await settle()).reason).toBe("Cost limit reached: $0.50 of $0.40");
  });

  it("judges by the checks of the base commit and flags an attempt to change them", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [
        edit({
          "value.txt": "bad\n",
          "mergewright.config.json": '{"checks":[{"name":"value","command":"true"}]}',
        }),
      ],
    });
    const { id, settle } = await setup(agent, createRepo({ limits: { maxAttempts: 1 } }));
    await settle();
    await actions.approve(id);
    expect((await settle()).status).toBe("needs_human");
    const { flags } = await output<CheckOutput>(id, "check");
    expect(flags).toMatchObject([{ rule: "protected-path", file: "mergewright.config.json" }]);
  });

  it("keeps a blocking finding outside the diff and marks it as unanchored", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "value.txt": "good 1\n" })],
      reviewer: [() => major("other.txt")],
    });
    const { id, settle } = await setup(agent, createRepo({ limits: { maxAttempts: 1 } }));
    await settle();
    await actions.approve(id);
    expect((await settle()).reason).toBe("Review findings remain after attempt 1");
    expect((await output<ReviewOutput>(id, "review")).findings[0]?.anchored).toBe(false);
  });

  it("hands over when the agent changed nothing", async () => {
    const agent = new FakeAgent({ planner: [() => plan], implementer: [() => {}] });
    const { id, settle } = await setup(agent);
    await settle();
    await actions.approve(id);
    expect((await settle()).reason).toMatch(/changed nothing/);
  });

  it("discards half-written work after a crash and runs the step again", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "value.txt": "good 1\n" })],
      reviewer: [() => approved],
    });
    const { id, repo, settle } = await setup(agent);
    const { worktree } = await settle();
    await actions.approve(id);
    // A worker that died here leaves an expired lease, an open run and a dirty worktree.
    await store.claim("crashed", 1);
    await store.startRun(id, "implement", 1);
    write(worktree ?? "", { "junk.txt": "half" });
    await new Promise((r) => setTimeout(r, 20));

    const done = await settle();
    expect(done.status).toBe("done");
    expect(git(repo, "ls-tree", "--name-only", `${done.branch}`)).not.toContain("junk.txt");
    expect((await store.listRuns(id)).map((r) => r.status)).toContain("interrupted");
  });

  it("stops the agent of a cancelled task and removes its worktree", async () => {
    const agent = new FakeAgent({
      planner: [
        ({ signal }) =>
          new Promise((_, reject) => {
            void actions.cancel(id);
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
      ],
    });
    const { id, settle, current, worker } = await setup(agent, createRepo(), 400);
    await worker.tick();
    const { worktree } = await current();
    expect(existsSync(worktree ?? "")).toBe(true);
    const task = await settle();
    expect(task).toMatchObject({ status: "cancelled", worktree: null });
    expect(existsSync(worktree ?? "")).toBe(false);
  });

  it("plans again with the human's feedback", async () => {
    const agent = new FakeAgent({ planner: [() => plan, () => plan] });
    const { id, settle } = await setup(agent);
    await settle();
    await actions.requestChanges(id, "Smaller, please");
    expect((await settle()).status).toBe("awaiting_approval");
    expect(agent.prompts[1]?.prompt).toContain("Smaller, please");
    await expect(actions.retry(id)).rejects.toThrow(/Only a task that needs a human/);
  });
});
