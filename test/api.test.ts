import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { type Connection, connect } from "../src/store/db.js";
import type { TaskEvent } from "../src/store/schema.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import { createRepo, git, tempDir, write } from "./helpers.js";

let conn: Connection;
let store: Store;
let app: FastifyInstance;
let repo: string;
const body = { repo: "app", title: "Add a thing", description: "Because" };

beforeAll(async () => {
  conn = await connect(process.env.TEST_DATABASE_URL);
  store = new Store(conn.db);
  repo = createRepo();
  const workspaces = new Map([["app", new Workspace(repo, tempDir())]]);
  app = createApp({ store, workspaces, agentName: "fake" });
  await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  streams.abort();
  await app.close();
  await conn.close();
});
const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload, headers: { host: "localhost:4141", ...headers } });
const get = (url: string) => app.inject({ url, headers: { host: "127.0.0.1:4141" } });

const streams = new AbortController();
/** Injected requests only return finished responses, so this one goes through a real port. */
async function openEvents(id: string, headers: Record<string, string> = {}) {
  const { port } = app.server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/tasks/${id}/events`, {
    headers,
    signal: streams.signal,
  });
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  const next = async (): Promise<TaskEvent> => {
    for (;;) {
      const match = /data: (.+)\n\n/.exec(buffer);
      if (match?.[1]) {
        buffer = buffer.slice(match.index + match[0].length);
        return JSON.parse(match[1]);
      }
      const chunk = await reader?.read();
      if (!chunk || chunk.done) throw new Error("The stream ended without an event");
      buffer += chunk.value;
    }
  };
  return { response, next };
}

describe("API", () => {
  it("creates and returns a task", async () => {
    const created = await post("/api/tasks", body);
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    const got = await get(`/api/tasks/${id}`);
    expect(got.json()).toMatchObject({ task: { status: "preparing" }, runs: [], repoPath: repo });
  });

  it("only accepts registered repositories", async () => {
    const response = await post("/api/tasks", { ...body, repo: "/etc" });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("Registered: app");
  });

  it("rejects invalid input, unknown ids and moves that do not fit the status", async () => {
    expect((await post("/api/tasks", { ...body, title: "" })).statusCode).toBe(400);
    expect((await post("/api/tasks/nope/approve")).statusCode).toBe(404);
    const { id } = await store.createTask(body);
    const response = await post(`/api/tasks/${id}/approve`);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatch(/but it is preparing/);
  });

  it("blocks other websites and rebound hosts", async () => {
    const evil = await post("/api/tasks", body, { origin: "https://evil.example" });
    expect(evil.statusCode).toBe(403);
    const rebound = await post("/api/tasks", body, { host: "evil.example" });
    expect(rebound.statusCode).toBe(403);
    const own = await post("/api/tasks", body, { origin: "http://localhost:4141" });
    expect(own.statusCode).toBe(201);
  });

  it("explains invalid input in plain sentences that name the field", async () => {
    const blank = await post("/api/tasks", { ...body, title: "  ", description: " " });
    expect(blank.json().error).toBe(
      "The title needs at least 3 characters. The description is empty: say what should change.",
    );
    expect((await post("/api/tasks", { repo: "app" })).json().error).toBe(
      "The title is missing. The description is missing.",
    );
    const { id } = await store.createTask(body);
    const feedback = await post(`/api/tasks/${id}/request-changes`, { feedback: " " });
    expect(feedback.json().error).toBe("The feedback is empty.");
  });

  it("can't be shown in a frame, whatever the answer is", async () => {
    const { id } = await store.createTask(body);
    const responses = [
      await get("/"),
      await get("/api/meta"),
      await get("/nowhere"),
      await get("/api/tasks/nope"),
      await post("/api/tasks", body, { origin: "https://evil.example" }),
    ];
    for (const { headers } of responses) {
      expect(headers["x-frame-options"]).toBe("DENY");
      expect(headers["content-security-policy"]).toBe("frame-ancestors 'none'");
    }
    const { response } = await openEvents(id);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("passes the human's advice on when a task is retried", async () => {
    const { id } = await store.createTask(body);
    await store.transition(id, "preparing", "needs_human", { resumeStatus: "planning" });
    expect((await post(`/api/tasks/${id}/retry`, { feedback: "Use X" })).statusCode).toBe(200);
    const task = await store.getTask(id);
    expect(task).toMatchObject({ status: "planning", feedback: "From the human:\nUse X" });
    const events = await store.listEvents(id);
    expect(events.map((e) => `${e.type} ${e.message}`)).toContain("feedback Use X");
  });

  it("returns the diff between the base and the last checkpoint", async () => {
    const { id } = await store.createTask(body);
    expect((await get(`/api/tasks/${id}/diff`)).json()).toEqual({ diff: "" });
    const baseSha = git(repo, "rev-parse", "HEAD");
    write(repo, { "value.txt": "good again\n" });
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "x");
    const headSha = git(repo, "rev-parse", "HEAD");
    await store.transition(id, "preparing", "planning", { baseSha, headSha });
    expect((await get(`/api/tasks/${id}/diff`)).json().diff).toContain("+good again");
  });

  it("adds up what the gates caught across tasks", async () => {
    const { id } = await store.createTask(body);
    const before = (await get("/api/gate-record")).json();
    const runId = await store.startRun(id, "check", 1);
    const output = { checks: [{ name: "test", ok: false }], flags: [] };
    await store.finishRun(runId, { status: "failed", output });
    const after = (await get("/api/gate-record")).json();
    expect(after.caught).toEqual({ ...before.caught, check: before.caught.check + 1 });
    expect(after.marks.map((m: { kind: string }) => m.kind)).toContain("check");
  });

  it("streams events, continuing after the last one the client saw", async () => {
    const { id } = await store.createTask(body);
    const first = await openEvents(id);
    const created = await first.next();
    expect(created).toMatchObject({ type: "status", message: "Task created" });
    await store.addEvent(id, "agent", "Read a.ts");
    expect((await first.next()).message).toBe("Read a.ts");
    const second = await openEvents(id, { "last-event-id": String(created.id) });
    expect((await second.next()).message).toBe("Read a.ts");
  });
});
