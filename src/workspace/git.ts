import { rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { type RepoConfig, RepoConfigSchema } from "../core/types.js";
import { exec, pickEnv } from "./exec.js";

export const CONFIG_FILE = "mergewright.config.json";
const REMOTE_ENV = ["SSH_AUTH_SOCK", "GH_TOKEN", "GITHUB_TOKEN", "GH_HOST"];

/** Git access to one registered repository and the worktrees created from it. */
export class Workspace {
  constructor(
    readonly repoPath: string,
    private readonly worktreeRoot: string,
  ) {}

  /** Resolves the base commit and reads the config from it, not from anybody's working copy. */
  async resolveBase(): Promise<{ baseSha: string; config: RepoConfig }> {
    const { baseBranch, publish } = await this.readConfig("HEAD");
    let ref = `refs/heads/${baseBranch}`;
    if (publish === "github") {
      await this.git(["fetch", "--quiet", "origin", baseBranch]);
      ref = "FETCH_HEAD";
    }
    const baseSha = (await this.git(["rev-parse", "--verify", `${ref}^{commit}`])).trim();
    return { baseSha, config: await this.readConfig(baseSha) };
  }

  private async readConfig(ref: string): Promise<RepoConfig> {
    let raw: string;
    try {
      raw = await this.git(["show", `${ref}:${CONFIG_FILE}`]);
    } catch {
      throw new Error(`${CONFIG_FILE} is not committed at ${ref} in ${this.repoPath}`);
    }
    const parsed = RepoConfigSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      throw new Error(`Invalid ${CONFIG_FILE}: ${issues.join("; ")}`);
    }
    return parsed.data;
  }

  worktreePath(taskId: string): string {
    return join(this.worktreeRoot, taskId);
  }

  /** Safe to repeat: leftovers of an interrupted attempt are replaced. */
  async createWorktree(taskId: string, branch: string, sha: string): Promise<string> {
    const path = this.worktreePath(taskId);
    await this.removeWorktree(path);
    await this.git(["worktree", "add", "--quiet", "-B", branch, path, sha]);
    return path;
  }

  async removeWorktree(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true });
    await this.git(["worktree", "prune"]);
  }

  /**
   * Drops everything after a checkpoint. Ignored files such as node_modules stay unless `ignored`
   * is set: an agent can write to them, and neither the diff nor the reviewer would show it.
   */
  async reset(worktree: string, sha: string, { ignored = false } = {}): Promise<void> {
    await this.inWorktree(worktree, ["reset", "--quiet", "--hard", sha]);
    await this.inWorktree(worktree, ["clean", ignored ? "-ffdxq" : "-fdq"]);
    if (!ignored) return;
    // Git never cleans `.git`, but a check that calls git would follow whatever is there.
    const link = join(worktree, ".git");
    await rm(link, { recursive: true, force: true });
    await writeFile(link, `gitdir: ${await this.gitDir(worktree)}\n`);
  }

  /** Commits all changes and returns the new head, or null when there is nothing to commit. */
  async commit(worktree: string, message: string): Promise<string | null> {
    await this.inWorktree(worktree, ["add", "--all"]);
    const status = await this.inWorktree(worktree, ["status", "--porcelain"]);
    if (!status.trim()) return null;
    await this.inWorktree(worktree, [
      ...["-c", "user.name=Mergewright", "-c", "user.email=mergewright@localhost"],
      ...["-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message],
    ]);
    return (await this.inWorktree(worktree, ["rev-parse", "HEAD"])).trim();
  }

  diff(from: string, to: string): Promise<string> {
    return this.git([
      ...["-c", "core.quotePath=false", "diff", "--no-renames", "--no-ext-diff"],
      ...["--no-textconv", "--no-color", from, to],
    ]);
  }

  /** Pushes the reviewed commit and opens a pull request, or finds the one already open. */
  async openPullRequest(input: {
    branch: string;
    sha: string;
    base: string;
    title: string;
    body: string;
  }): Promise<string> {
    await this.git(["push", "--quiet", "origin", `${input.sha}:refs/heads/${input.branch}`]);
    const existing = await this.gh([
      ...["pr", "list", "--head", input.branch, "--state", "open"],
      ...["--json", "url", "--jq", ".[0].url // empty"],
    ]);
    if (existing.trim()) return existing.trim();
    const created = await this.gh(
      [
        ...["pr", "create", "--head", input.branch, "--base", input.base],
        ...["--title", input.title, "--body-file", "-"],
      ],
      input.body,
    );
    const url = created.trim().split("\n").at(-1);
    if (!url?.startsWith("https://")) throw new Error(`gh returned no URL: ${created}`);
    return url;
  }

  private git(args: string[], env: Record<string, string> = {}): Promise<string> {
    // Hooks could run code the agent has just written.
    return this.run("git", ["-c", "core.hooksPath=/dev/null", ...args], env);
  }

  /**
   * Names the git directory explicitly. An agent can overwrite the worktree's `.git` file, and
   * following it would load a git config, and with it commands, of the agent's choosing.
   */
  private async inWorktree(worktree: string, args: string[]): Promise<string> {
    return this.git(args, { GIT_DIR: await this.gitDir(worktree), GIT_WORK_TREE: worktree });
  }

  private async gitDir(worktree: string): Promise<string> {
    const common = (await this.git(["rev-parse", "--git-common-dir"])).trim();
    return join(resolve(this.repoPath, common), "worktrees", basename(worktree));
  }

  private gh(args: string[], input?: string): Promise<string> {
    return this.run("gh", args, {}, input);
  }

  private async run(file: string, args: string[], env: Record<string, string>, input?: string) {
    const result = await exec(file, args, {
      cwd: env.GIT_WORK_TREE ?? this.repoPath,
      env: pickEnv(REMOTE_ENV, { GIT_TERMINAL_PROMPT: "0", ...env }),
      timeoutMs: 120_000,
      input,
    });
    if (result.exitCode !== 0) {
      const command = args.filter((a) => a !== "-c" && !a.includes("=")).slice(0, 2);
      throw new Error(`${file} ${command.join(" ")} failed: ${result.output.trim().slice(-500)}`);
    }
    return result.stdout;
  }
}
