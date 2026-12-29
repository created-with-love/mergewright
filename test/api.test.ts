import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { type Connection, connect } from "../src/store/db.js";
import { Store } from "../src/store/store.js";
import { Workspace } from "../src/workspace/git.js";
import { createRepo, tempDir } from "./helpers.js";

let conn: Connection;
let store: Store;
let app: FastifyInstance;
const body = { repo: "app", title: "Add a thing", description: "Because" };

beforeAll(async () => {
  conn = await connect(process.env.TEST_DATABASE_URL);
  store = new Store(conn.db);
  const workspaces = new Map([["app", new Workspace(createRepo(), tempDir())]]);
  app = createApp({ store, workspaces, agentName: "fake" });
});
afterAll(async () => {
  await app.close();
  await conn.close();
});
const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload, headers: { host: "localhost:4141", ...headers } });

describe("API", () => {
  it("creates and returns a task", async () => {
    const created = await post("/api/tasks", body);
    expect(created.statusCode).toBe(201);
    const { id } = created.json();
    const headers = { host: "127.0.0.1:4141" };
    const got = await app.inject({ url: `/api/tasks/${id}`, headers });
    expect(got.json()).toMatchObject({ task: { status: "preparing" }, runs: [] });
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
});
