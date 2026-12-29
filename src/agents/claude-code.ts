import { relative } from "node:path";
import { z } from "zod";
import { exec, pickEnv } from "../workspace/exec.js";
import {
  type Agent,
  AgentError,
  type AgentRequest,
  type AgentResult,
  type AgentRole,
  type AgentUsage,
} from "./agent.js";

/** No role gets a shell. Commands are run by the pipeline, from the repository's config. */
const TOOLS: Record<AgentRole, string> = {
  planner: "Read,Glob,Grep",
  implementer: "Read,Glob,Grep,Edit,Write",
  reviewer: "Read,Glob,Grep",
};
const AUTH_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
];

const count = z.number().catch(0);
const ResultEvent = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().catch(""),
  structured_output: z.unknown().optional(),
  total_cost_usd: count,
  usage: z
    .object({
      input_tokens: count,
      cache_creation_input_tokens: count,
      cache_read_input_tokens: count,
      output_tokens: count,
    })
    .optional(),
});
const AssistantEvent = z.object({
  type: z.literal("assistant"),
  message: z.object({
    content: z.array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
        name: z.string().optional(),
        input: z.record(z.string(), z.unknown()).optional(),
      }),
    ),
  }),
});

export type ClaudeCodeOptions = {
  command?: string;
  model?: string;
  /** A different model for review avoids an author grading its own work. */
  reviewModel?: string;
};

export class ClaudeCodeAgent implements Agent {
  readonly name = "claude-code";
  constructor(private readonly options: ClaudeCodeOptions = {}) {}

  async run<T>(request: AgentRequest<T>): Promise<AgentResult<T>> {
    let result: z.infer<typeof ResultEvent> | undefined;
    const onLine = (line: string) => {
      const event = parseJson(line);
      const parsed = ResultEvent.safeParse(event);
      if (parsed.success) result = parsed.data;
      const assistant = AssistantEvent.safeParse(event);
      if (!assistant.success) return;
      for (const block of assistant.data.message.content) {
        const message = describe(block, request.cwd);
        if (message) request.onActivity(message);
      }
    };

    const command = this.options.command ?? "claude";
    const run = await exec(command, this.args(request), {
      cwd: request.cwd,
      env: pickEnv(AUTH_ENV),
      input: request.prompt,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
      onLine,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw new AgentError(`"${command}" not found. Install Claude Code and sign in first.`);
    });

    const usage = toUsage(result);
    if (run.timedOut) throw new AgentError("Agent timed out", usage);
    if (!result) {
      throw new AgentError(
        `Agent exited with code ${run.exitCode} and no result: ${run.output.trim().slice(-500)}`,
      );
    }
    if (result.is_error || result.subtype !== "success") {
      const kind = result.subtype === "success" ? "" : ` (${result.subtype})`;
      throw new AgentError(`Agent failed${kind}: ${result.result}`, usage);
    }
    if (!request.schema) return { text: result.result, data: undefined as T, usage };
    const data = request.schema.safeParse(result.structured_output);
    if (!data.success) {
      throw new AgentError(`Agent answer has the wrong shape: ${data.error.message}`, usage);
    }
    return { text: result.result, data: data.data, usage };
  }

  private args(request: AgentRequest): string[] {
    const model =
      request.role === "reviewer"
        ? (this.options.reviewModel ?? this.options.model)
        : this.options.model;
    const args = [
      ...["--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence"],
      // Ignores settings from the repository and the user, and confines file tools to the cwd.
      ...["--restricted", "--strict-mcp-config"],
      ...["--tools", TOOLS[request.role]],
      ...["--permission-mode", request.role === "implementer" ? "acceptEdits" : "dontAsk"],
      ...["--max-budget-usd", Math.max(request.budgetUsd, 0.01).toFixed(2)],
    ];
    if (model) args.push("--model", model);
    if (request.schema) {
      const { $schema: _, ...schema } = z.toJSONSchema(request.schema);
      args.push("--json-schema", JSON.stringify(schema));
    }
    return args;
  }
}

function toUsage(result: z.infer<typeof ResultEvent> | undefined): AgentUsage {
  const usage = result?.usage;
  return {
    costUsd: result?.total_cost_usd ?? 0,
    inputTokens: usage
      ? usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens
      : 0,
    outputTokens: usage?.output_tokens ?? 0,
  };
}

function describe(
  block: z.infer<typeof AssistantEvent>["message"]["content"][number],
  cwd: string,
): string | null {
  if (block.type === "text") return block.text?.trim().slice(0, 500) || null;
  if (block.type !== "tool_use" || !block.name || block.name === "StructuredOutput") return null;
  const target = block.input?.file_path ?? block.input?.pattern;
  if (typeof target !== "string") return block.name;
  return `${block.name} ${target.startsWith("/") ? relative(cwd, target) : target}`;
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
