import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentError } from "../src/agents/agent.js";
import { gateRecord } from "../src/core/catches.js";
import type { CheckOutput, ReviewOutput } from "../src/core/types.js";
import { Actions } from "../src/engine/actions.js";
import { Pipeline } from "../src/engine/pipeline.js";
import { Worker } from "../src/engine/worker.js";
import { type Connection, connect } from "../src/store/db.js";
import { type Task, tasks } from "../src/store/schema.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import {
  addRemote,
  approved,
  createRepo,
  edit,
  FakeAgent,
  fakeGh,
  git,
  major,
  plan,
  tempDir,
  until,
  write,
} from "./helpers.js";

let conn: Connection;
let store: Store;
let actions: Actions;
let worktrees: string;

beforeAll(async () => {
  conn = await connect(process.env.TEST_DATABASE_URL);
  store = new Store(conn.db);
  actions = new Actions(store);
});
beforeEach(async () => {
  await conn.db.delete(tasks);
});
const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
});
afterAll(() => conn.close());

async function setup(agent: FakeAgent, repo = createRepo(), leaseMs = 60_000) {
  worktrees = tempDir();
  const workspace = new Workspace(repo, worktrees);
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

  it("publishes the reviewed commit in a pull request that names the guard flags", async () => {
    const gh = fakeGh();
    const repo = createRepo({ publish: "github" });
    const remote = addRemote(repo);
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "value.txt": "good 1\n", ".github/ci.yml": "on: push\n" })],
      reviewer: [() => approved],
    });
    const { id, settle } = await setup(agent, repo);
    await settle();
    await actions.approve(id);
    const done = await settle();
    expect(done).toMatchObject({ status: "done", prUrl: "https://github.com/o/r/pull/7" });
    const pushed = git(remote, "rev-parse", `refs/heads/${done.branch}`);
    expect(pushed).toBe(done.headSha);
    expect(git(remote, "show", `${pushed}:value.txt`)).toBe("good 1");
    expect(readFileSync(join(gh, "calls"), "utf8")).toContain("--title Change value");
    const body = readFileSync(join(gh, "body"), "utf8");
    expect(body).toContain("`.github/ci.yml` Protected file changed (protected-path)");
  });

  it("asks a human instead of reviewing a diff that is too large", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "big.txt": "a long line of text\n".repeat(10_000) })],
    });
    const { id, settle } = await setup(agent);
    await settle();
    await actions.approve(id);
    const task = await settle();
    expect(task).toMatchObject({ status: "needs_human", resumeStatus: "reviewing" });
    expect(task.reason).toMatch(/too large/);
    // Advice is for the author, so it must not go straight back to the review.
    expect((await actions.retry(id, "Split it")).status).toBe("implementing");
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
    const checks = (await store.listRuns(id)).filter((r) => r.kind === "check");
    expect(checks.map((r) => (r.output as CheckOutput).handedOver)).toEqual([false, true]);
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

  it("runs setup and the checks in a clean tree, so an ignored file can't fake a pass", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [
        edit({ "value.txt": "bad\n", "tools/run.sh": "exit 0\n" }),
        edit({ "value.txt": "good 2\n" }),
      ],
      reviewer: [() => approved],
    });
    const repo = createRepo(
      {
        setup: ["mkdir tools && echo 'grep good value.txt' > tools/run.sh"],
        checks: [{ name: "value", command: "sh tools/run.sh" }],
      },
      { ".gitignore": "tools/\n" },
    );
    const { id, settle } = await setup(agent, repo);
    await settle();
    await actions.approve(id);
    expect(await settle()).toMatchObject({ status: "done", attempt: 2 });
    const checks = (await store.listRuns(id)).filter((r) => r.kind === "check");
    expect(checks.map((r) => (r.output as CheckOutput).checks[0]?.ok)).toEqual([false, true]);
  });

  it("does not let files hidden behind a submodule entry fake a pass", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [
        ({ cwd }) =>
          write(cwd, {
            "src.sh": ". helper/impl.sh\n",
            "helper/.git": readFileSync(join(cwd, ".git"), "utf8"),
            "helper/impl.sh": "echo good\n",
          }),
      ],
    });
    const repo = createRepo(
      { checks: [{ name: "value", command: "sh src.sh | grep good" }], limits: { maxAttempts: 1 } },
      { "src.sh": "echo good\n" },
    );
    const { id, settle } = await setup(agent, repo);
    await settle();
    await actions.approve(id);
    expect((await settle()).reason).toBe("Checks still fail after attempt 1");
  });

  it("does not let one attempt hide a file from git for the next one", async () => {
    const hide = "git update-index --skip-worktree value.txt; echo good > value.txt; exit 1\n";
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "t.sh": hide, "value.txt": "bad\n" }), edit({ "t.sh": "exit 0\n" })],
    });
    const repo = createRepo(
      {
        checks: [{ name: "value", command: "sh t.sh && grep good value.txt" }],
        limits: { maxAttempts: 2 },
      },
      { "t.sh": "exit 0\n" },
    );
    const { id, settle } = await setup(agent, repo);
    await settle();
    await actions.approve(id);
    expect((await settle()).reason).toBe("Checks still fail after attempt 2");
  });

  it("remembers a plan that was sent back, but not one that was only made twice", async () => {
    const agent = new FakeAgent({ planner: Array(5).fill(() => plan) });
    const { id, settle, worker } = await setup(agent);
    await worker.tick();
    // The connection fails after the plan was stored and before the task moved.
    const failing = vi.spyOn(store, "transition").mockRejectedValueOnce(new Error("lost"));
    await expect(worker.tick()).rejects.toThrow("lost");
    failing.mockRestore();
    await conn.db.update(tasks).set({ leaseUntil: null });
    expect((await settle()).status).toBe("awaiting_approval");
    expect(agent.prompts).toHaveLength(2);
    expect(gateRecord(await store.listGateRuns()).marks).toEqual([]);

    await actions.requestChanges(id, "Smaller, please");
    await settle();
    const later = await store.createTask({ repo: "app", title: "Later", description: "d" });
    await settle();
    await actions.requestChanges(later.id, "This too");
    await settle();
    expect(gateRecord(await store.listGateRuns()).marks).toEqual([{ kind: "plan", taskId: id }]);
  });

  it("treats a failed setup as a failed check", async () => {
    const agent = new FakeAgent({
      planner: [() => plan],
      implementer: [edit({ "broken.txt": "x" })],
    });
    const repo = createRepo({ setup: ["test ! -e broken.txt"], limits: { maxAttempts: 1 } });
    const { id, settle } = await setup(agent, repo);
    await settle();
    await actions.approve(id);
    expect((await settle()).reason).toBe("Checks still fail after attempt 1");
    const { checks } = await output<CheckOutput>(id, "check");
    expect(checks).toMatchObject([{ name: "setup", ok: false, exitCode: 1 }]);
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
    const review = await output<ReviewOutput>(id, "review");
    expect(review.findings[0]?.anchored).toBe(false);
    expect(review.handedOver).toBe(true);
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

  it("leaves nothing behind when it is cancelled while preparing", async () => {
    const started = join(tempDir(), "started");
    const repo = createRepo({ setup: [`touch '${started}'; sleep 60`] });
    const { id, worker, settle } = await setup(new FakeAgent({}), repo, 400);
    const step = worker.tick();
    await until(() => existsSync(started));
    await actions.cancel(id);
    await step;
    const task = await settle();
    expect(task).toMatchObject({ status: "cancelled", worktree: null });
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(readdirSync(worktrees)).toEqual([]);
    expect((await store.listRuns(id)).map((r) => r.status)).toEqual(["interrupted"]);
  });

  it("records a run that a shutdown stopped as interrupted and leaves the task claimable", async () => {
    let planning = false;
    const agent = new FakeAgent({
      planner: [
        ({ signal }) =>
          new Promise((_, reject) => {
            planning = true;
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
      ],
    });
    const { id, worker, current } = await setup(agent);
    worker.start();
    await until(() => planning);
    await worker.stop();
    expect(await current()).toMatchObject({ status: "planning", leaseOwner: null });
    const runs = await store.listRuns(id);
    expect(runs.map((r) => `${r.kind} ${r.status}`)).toEqual([
      "prepare succeeded",
      "plan interrupted",
    ]);
  });

  it("plans again with the human's feedback", async () => {
    const agent = new FakeAgent({ planner: [() => plan, () => plan] });
    const { id, settle } = await setup(agent);
    await settle();
    await actions.requestChanges(id, "Smaller, please");
    expect((await settle()).status).toBe("awaiting_approval");
    expect(agent.prompts[1]?.prompt).toContain("Smaller, please");
    const events = await store.listEvents(id);
    expect(events.filter((e) => e.type === "feedback").map((e) => e.message)).toEqual([
      "Smaller, please",
    ]);
    await expect(actions.retry(id)).rejects.toThrow(/Only a task that needs a human/);
  });
});
