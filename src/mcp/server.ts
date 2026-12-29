import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Client } from "../client.js";

/**
 * Lets another agent hand work over and follow it. Approving a plan and granting a retry are left
 * out on purpose: they are the human's decisions, and an agent must not take them for itself.
 */
export function createMcpServer(client: Client): McpServer {
  const server = new McpServer({ name: "mergewright", version: "0.1.0" });
  const reply = async (work: Promise<unknown>) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(await work, null, 2) }] };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { content: [{ type: "text" as const, text }], isError: true };
    }
  };

  server.registerTool(
    "create_task",
    {
      description:
        "Queue a coding task. Mergewright plans it, then waits for a human to approve the plan.",
      inputSchema: {
        repo: z.string().describe("Name of a registered repository, see list_tasks"),
        title: z.string().describe("Imperative, becomes the commit and pull request title"),
        description: z.string().describe("Wanted behaviour, constraints and edge cases"),
      },
    },
    (input) => reply(client.create(input).then(({ id, status }) => ({ id, status }))),
  );
  server.registerTool(
    "list_tasks",
    {
      description: "List registered repositories and recent tasks with their status",
      annotations: { readOnlyHint: true },
    },
    () =>
      reply(
        Promise.all([client.meta(), client.list()]).then(([{ repos }, tasks]) => ({
          repos,
          tasks: tasks.map(({ id, repo, title, status, reason, prUrl }) => {
            return { id, repo, title, status, reason, prUrl };
          }),
        })),
      ),
  );
  server.registerTool(
    "get_task",
    {
      description: "Get the plan, check results and review findings of one task",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    ({ id }) => reply(client.get(id)),
  );
  server.registerTool(
    "cancel_task",
    { description: "Stop a task and remove its worktree", inputSchema: { id: z.string() } },
    ({ id }) => reply(client.act(id, "cancel").then(({ status }) => ({ id, status }))),
  );
  return server;
}
