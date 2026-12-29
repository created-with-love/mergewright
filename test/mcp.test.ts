import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { Client } from "../src/client.js";
import { createMcpServer } from "../src/mcp/server.js";

async function connectTo(url: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new McpClient({ name: "test", version: "0" });
  await Promise.all([createMcpServer(new Client(url)).connect(a), mcp.connect(b)]);
  return mcp;
}

it("does not offer the human's decisions to agents", async () => {
  const mcp = await connectTo("http://127.0.0.1:1");
  const { tools } = await mcp.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "cancel_task",
    "create_task",
    "get_task",
    "list_tasks",
  ]);
});

it("says how to start the server when it is not running", async () => {
  const mcp = await connectTo("http://127.0.0.1:1");
  const result = await mcp.callTool({ name: "list_tasks", arguments: {} });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toContain("mergewright serve");
});
