import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { gateRecord } from "../core/catches.js";
import { Actions, NotFoundError } from "../engine/actions.js";
import type { Task } from "../store/schema.js";
import type { Store } from "../store/store.js";
import type { Workspace } from "../workspace/git.js";

export type AppOptions = {
  store: Store;
  workspaces: ReadonlyMap<string, Workspace>;
  agentName: string;
  demo?: boolean;
};

const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const Params = z.object({ id: z.uuid() });
const Feedback = z.object({
  feedback: z
    .string("The feedback is missing.")
    .trim()
    .min(1, "The feedback is empty.")
    .max(20_000, "The feedback is longer than 20,000 characters."),
});
const NewTask = z.object({
  repo: z.string("The repository is missing."),
  title: z
    .string("The title is missing.")
    .trim()
    .min(3, "The title needs at least 3 characters.")
    .max(120, "The title is longer than 120 characters."),
  description: z
    .string("The description is missing.")
    .trim()
    .min(1, "The description is empty: say what should change.")
    .max(50_000, "The description is longer than 50,000 characters."),
});
/** A website that shows the panel in a frame could trick a human into clicking "Approve plan". */
const NO_FRAMES = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
};

export function createApp({ store, workspaces, agentName, demo }: AppOptions): FastifyInstance {
  const app = Fastify({ forceCloseConnections: true });
  const actions = new Actions(store);

  // This API starts programs on the user's machine, and any website can send requests to
  // localhost. The Host check stops DNS rebinding, the Origin check stops cross-site posts.
  app.addHook("onRequest", async (request, reply) => {
    reply.headers(NO_FRAMES);
    const { host, origin } = request.headers;
    const hostname = host?.replace(/:\d+$/, "") ?? "";
    const foreign = origin !== undefined && origin !== `http://${host}`;
    if (!LOOPBACK.has(hostname) || foreign) {
      return reply.code(403).send({ error: "Only same-origin requests to localhost are allowed" });
    }
  });
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: error.issues.map((i) => i.message).join(" ") });
    }
    const status = error.statusCode ?? 500;
    if (status >= 500) console.error(error);
    return reply.code(status).send({ error: status >= 500 ? "Internal error" : error.message });
  });

  const load = async (params: unknown): Promise<Task> => {
    const parsed = Params.safeParse(params);
    const task = parsed.success ? await store.getTask(parsed.data.id) : undefined;
    if (!task) throw new NotFoundError("Task not found");
    return task;
  };

  app.get("/api/meta", () => ({ repos: [...workspaces.keys()], agent: agentName, demo: !!demo }));

  app.get("/api/tasks", async () => {
    const tasks = await store.listTasks();
    const usage = await store.usageByTask(tasks.map((t) => t.id));
    return tasks.map((t) => ({ ...t, usage: usage.get(t.id) ?? { costUsd: 0, activeMs: 0 } }));
  });

  app.get("/api/gate-record", async () => gateRecord(await store.listGateRuns()));

  app.post("/api/tasks", async (request, reply) => {
    const input = NewTask.parse(request.body);
    if (!workspaces.has(input.repo)) {
      const known = [...workspaces.keys()].join(", ");
      return reply.code(400).send({ error: `Unknown repository. Registered: ${known}` });
    }
    return reply.code(201).send(await store.createTask(input));
  });

  app.get("/api/tasks/:id", async ({ params }) => {
    const task = await load(params);
    const [runs, usage] = await Promise.all([store.listRuns(task.id), store.usage(task.id)]);
    return { task, runs, usage, repoPath: workspaces.get(task.repo)?.repoPath ?? null };
  });

  app.get("/api/tasks/:id/diff", async ({ params }) => {
    const { repo, baseSha, headSha } = await load(params);
    const workspace = workspaces.get(repo);
    if (!workspace || !baseSha || !headSha || baseSha === headSha) return { diff: "" };
    return { diff: await workspace.diff(baseSha, headSha) };
  });

  app.post("/api/tasks/:id/approve", async ({ params }) =>
    actions.approve((await load(params)).id),
  );
  app.post("/api/tasks/:id/cancel", async ({ params }) => actions.cancel((await load(params)).id));
  app.post("/api/tasks/:id/request-changes", async ({ params, body }) =>
    actions.requestChanges((await load(params)).id, Feedback.parse(body).feedback),
  );
  app.post("/api/tasks/:id/retry", async ({ params, body }) =>
    actions.retry((await load(params)).id, Feedback.partial().parse(body ?? {}).feedback),
  );

  /** Reads from the database, so it also shows work done by a worker in another process. */
  app.get("/api/tasks/:id/events", async (request, reply) => {
    const task = await load(request.params);
    let last = Number(request.headers["last-event-id"]) || 0;
    reply.hijack();
    reply.raw.writeHead(200, {
      ...NO_FRAMES,
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    reply.raw.write(": connected\n\n");
    let open = true;
    reply.raw.on("close", () => {
      open = false;
    });
    while (open) {
      try {
        for (const event of await store.listEvents(task.id, last)) {
          last = event.id;
          reply.raw.write(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
        }
      } catch {
        break; // The client reconnects with Last-Event-ID.
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    reply.raw.end();
  });

  if (existsSync(webRoot)) app.register(fastifyStatic, { root: webRoot });
  else app.get("/", () => "The web panel is not built. Run: pnpm build:web");
  return app;
}
