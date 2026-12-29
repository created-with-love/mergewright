import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Agent, AgentRequest, AgentResult, AgentRole } from "../src/agents/agent.js";
import type { Plan, ReviewOutput } from "../src/core/types.js";

export const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "mergewright-test-")));

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** Puts a `gh` on the PATH that knows one pull request after `pr create` was called. */
export function fakeGh(): string {
  const dir = tempDir();
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
echo "$@" >> "${dir}/calls"
if [ "$2" = "list" ]; then cat "${dir}/url" 2>/dev/null; exit 0; fi
cat > "${dir}/body"
echo "https://github.com/o/r/pull/7" | tee "${dir}/url"
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  process.env.PATH = `${dir}:${process.env.PATH}`;
  return dir;
}

/** Gives the repository an `origin` that already has the main branch. */
export function addRemote(repo: string): string {
  const remote = tempDir();
  git(remote, "init", "-q", "--bare", "-b", "main");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "main");
  return remote;
}

/** A repository whose only check passes while value.txt says "good". */
export function createRepo(config: object = {}, files: Record<string, string> = {}): string {
  const repo = tempDir();
  write(repo, {
    "value.txt": "good\n",
    "mergewright.config.json": JSON.stringify({
      checks: [{ name: "value", command: "grep -q good value.txt" }],
      ...config,
    }),
    ...files,
  });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  return repo;
}

export const plan: Plan = { summary: "Do it", steps: ["edit"], files: [], tests: [], risks: [] };
export const approved = { summary: "Looks right", findings: [] };
export const major = (
  file = "value.txt",
): Omit<ReviewOutput, "findings"> & { findings: object[] } => ({
  summary: "Needs work",
  findings: [{ severity: "major", file, line: 1, title: "Wrong value", detail: "Breaks X" }],
});

type Turn = (request: AgentRequest) => unknown | Promise<unknown>;

/** Plays scripted turns per role and records the prompts it was given. */
export class FakeAgent implements Agent {
  readonly name = "fake";
  readonly prompts: { role: AgentRole; prompt: string }[] = [];
  constructor(
    private readonly script: Partial<Record<AgentRole, Turn[]>>,
    private readonly costUsd = 0.1,
  ) {}

  async run<T>(request: AgentRequest<T>): Promise<AgentResult<T>> {
    this.prompts.push({ role: request.role, prompt: request.prompt });
    const turn = this.script[request.role]?.shift();
    if (!turn) throw new Error(`Unexpected ${request.role} turn`);
    const data = await turn(request as AgentRequest);
    const usage = { costUsd: this.costUsd, inputTokens: 10, outputTokens: 5 };
    return { text: "summary", data: data as T, usage };
  }
}

export const edit = (files: Record<string, string>) => (r: AgentRequest) => write(r.cwd, files);

export async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await condition())) await new Promise((resolve) => setTimeout(resolve, 20));
}
