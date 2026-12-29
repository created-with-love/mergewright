import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentRequest } from "../src/agents/agent.js";
import { ClaudeCodeAgent } from "../src/agents/claude-code.js";
import { ReviewSchema } from "../src/core/types.js";
import { tempDir } from "./helpers.js";

/** Stands in for the `claude` binary: stores its input and prints prepared stream-json. */
function fakeClaude(events: object[]) {
  const dir = tempDir();
  const command = join(dir, "claude");
  writeFileSync(join(dir, "out.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));
  writeFileSync(
    command,
    `#!/bin/sh\nfor a in "$@"; do echo "$a"; done > "${dir}/args"\ncat > "${dir}/stdin"\ncat "${dir}/out.jsonl"\n`,
  );
  chmodSync(command, 0o755);
  return {
    dir,
    agent: new ClaudeCodeAgent({ command, model: "writer", reviewModel: "critic" }),
    args: () => readFileSync(join(dir, "args"), "utf8").split("\n"),
    stdin: () => readFileSync(join(dir, "stdin"), "utf8"),
  };
}
const usage = {
  input_tokens: 1,
  cache_creation_input_tokens: 20,
  cache_read_input_tokens: 300,
  output_tokens: 7,
};
const success = {
  type: "result",
  subtype: "success",
  is_error: false,
  total_cost_usd: 0.12,
  usage,
};
const request = (cwd: string, over: Partial<AgentRequest> = {}): AgentRequest => ({
  role: "implementer",
  prompt: "Do it",
  cwd,
  budgetUsd: 1.5,
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  onActivity: () => {},
  ...over,
});

describe("ClaudeCodeAgent", () => {
  it("returns validated structured output, usage and activity", async () => {
    const review = { summary: "ok", findings: [] };
    const fake = fakeClaude([
      { type: "system", subtype: "init" },
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", name: "Read", input: { file_path: "/repo/src/a.ts" } }],
        },
      },
      { ...success, result: "", structured_output: review },
    ]);
    const activity: string[] = [];
    const result = await fake.agent.run(
      request(fake.dir, {
        role: "reviewer",
        schema: ReviewSchema,
        onActivity: (m) => activity.push(m),
      }),
    );
    expect(result.data).toEqual(review);
    expect(result.usage).toEqual({ costUsd: 0.12, inputTokens: 321, outputTokens: 7 });
    expect(activity[0]).toMatch(/^Read .*src\/a\.ts$/);
    expect(fake.stdin()).toBe("Do it");
    expect(fake.args()).toEqual(expect.arrayContaining(["critic", "Read,Glob,Grep", "1.50"]));
  });

  it("never gives the implementer a shell", async () => {
    const fake = fakeClaude([{ ...success, result: "done" }]);
    await fake.agent.run(request(fake.dir));
    const args = fake.args();
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep,Edit,Write");
    expect(args).toContain("--restricted");
  });

  it("keeps the cost of a failed run", async () => {
    const fake = fakeClaude([{ ...success, subtype: "error_max_budget_usd", is_error: true }]);
    await expect(fake.agent.run(request(fake.dir))).rejects.toMatchObject({
      name: "AgentError",
      usage: { costUsd: 0.12 },
    });
  });

  it("reports an expired login, which arrives as subtype success", async () => {
    const result = "Failed to authenticate";
    const fake = fakeClaude([{ ...success, is_error: true, total_cost_usd: 0, result }]);
    await expect(fake.agent.run(request(fake.dir))).rejects.toThrow(/Failed to authenticate/);
  });

  it("rejects an answer of the wrong shape", async () => {
    const fake = fakeClaude([{ ...success, result: "", structured_output: { summary: 1 } }]);
    await expect(fake.agent.run(request(fake.dir, { schema: ReviewSchema }))).rejects.toThrow(
      /wrong shape/,
    );
  });

  it("explains a missing binary", async () => {
    const agent = new ClaudeCodeAgent({ command: "claude-does-not-exist" });
    await expect(agent.run(request(tempDir()))).rejects.toThrow(/not found/);
  });
});
