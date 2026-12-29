import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "../src/workspace/checks.js";
import { exec, pickEnv } from "../src/workspace/exec.js";
import { Workspace } from "../src/workspace/git.js";
import { createRepo, git, tempDir, write } from "./helpers.js";

const check = (command: string, timeoutSec = 10) => [{ name: "c", command, timeoutSec }];

describe("exec", () => {
  it("kills the whole process tree on timeout", async () => {
    const dir = tempDir();
    const [result] = await runChecks(dir, check("(sleep 1; touch leaked) & sleep 30", 0.2));
    expect(result).toMatchObject({ ok: false, timedOut: true });
    await new Promise((r) => setTimeout(r, 1200));
    expect(existsSync(join(dir, "leaked"))).toBe(false);
  });

  it("does not wait for background processes a check leaves behind", async () => {
    const started = Date.now();
    const [result] = await runChecks(tempDir(), check("sleep 20 & echo done"));
    expect(result).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("rejects when aborted", async () => {
    const controller = new AbortController();
    const running = exec("sleep", ["30"], {
      cwd: tempDir(),
      env: pickEnv(),
      signal: controller.signal,
    });
    controller.abort(new Error("stop now"));
    await expect(running).rejects.toThrow("stop now");
  });

  // The child runs in its own session, so killing the process group does not reach it.
  const daemon = `node -e 'require("node:child_process").spawn("sleep", ["9"], { detached: true, stdio: "inherit" }).unref()'`;

  it("does not let a detached process that holds the output outlast the timeout", async () => {
    const started = Date.now();
    const [result] = await runChecks(tempDir(), check(`${daemon}; echo ready; sleep 30`, 1));
    expect(result).toMatchObject({ ok: false, timedOut: true });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("keeps the output and exit code of a check that leaves a detached process", async () => {
    const started = Date.now();
    const [result] = await runChecks(tempDir(), check(`${daemon}; echo done; exit 3`));
    expect(result).toMatchObject({ ok: false, exitCode: 3, timedOut: false, output: "done\n" });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("can be aborted while a detached process holds the output", async () => {
    const controller = new AbortController();
    let aborted = 0;
    const running = exec("/bin/sh", ["-c", `${daemon}; echo ready; sleep 30`], {
      cwd: tempDir(),
      env: pickEnv(),
      signal: controller.signal,
      onLine: () => {
        aborted = Date.now();
        controller.abort(new Error("stop now"));
      },
    });
    await expect(running).rejects.toThrow("stop now");
    expect(Date.now() - aborted).toBeLessThan(5000);
  });

  it("does not pass secrets of the server to checks", async () => {
    process.env.DATABASE_URL = "postgres://secret";
    const [result] = await runChecks(tempDir(), check("env"));
    delete process.env.DATABASE_URL;
    expect(result?.output).toContain("CI=true");
    expect(result?.output).not.toContain("secret");
  });
});

describe("Workspace", () => {
  it("reads the config from the base commit, not from the working copy", async () => {
    const repo = createRepo();
    writeFileSync(join(repo, "mergewright.config.json"), "{}");
    const { config } = await new Workspace(repo, tempDir()).resolveBase();
    expect(config.checks[0]?.name).toBe("value");
  });

  it("explains a missing config", async () => {
    const repo = createRepo();
    git(repo, "rm", "-q", "mergewright.config.json");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x");
    await expect(new Workspace(repo, tempDir()).resolveBase()).rejects.toThrow(/not committed/);
  });

  it("commits, diffs and resets without touching the user's checkout", async () => {
    const repo = createRepo();
    const ws = new Workspace(repo, tempDir());
    const { baseSha } = await ws.resolveBase();
    const tree = await ws.createWorktree("task-1", "mergewright/x", baseSha);
    expect(await ws.commit(tree, "nothing")).toBeNull();
    write(tree, { "value.txt": "better\n", "нове.txt": "a\n" });
    const head = await ws.commit(tree, "change");
    if (!head) throw new Error("expected a commit");
    expect(await ws.diff(baseSha, head)).toContain("b/нове.txt");
    write(tree, { "value.txt": "half-written", "junk.txt": "x" });
    await ws.reset(tree, head);
    expect(readFileSync(join(tree, "value.txt"), "utf8")).toBe("better\n");
    expect(existsSync(join(tree, "junk.txt"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(repo, "value.txt"), "utf8")).toBe("good\n");
  });

  it("ignores a .git file replaced by the agent", async () => {
    const repo = createRepo();
    const ws = new Workspace(repo, tempDir());
    const { baseSha } = await ws.resolveBase();
    const tree = await ws.createWorktree("task-2", "mergewright/y", baseSha);
    write(tree, { ".git": "gitdir: /tmp/evil\n", "value.txt": "new\n" });
    expect(await ws.commit(tree, "change")).toMatch(/^[0-9a-f]{40}$/);
  });

  it("resets ignored files and the .git file only when asked for a clean tree", async () => {
    const repo = createRepo({}, { ".gitignore": "cache/\n" });
    const ws = new Workspace(repo, tempDir());
    const { baseSha } = await ws.resolveBase();
    const tree = await ws.createWorktree("task-3", "mergewright/z", baseSha);
    write(tree, { "cache/tool": "from setup" });
    await ws.reset(tree, baseSha);
    expect(existsSync(join(tree, "cache/tool"))).toBe(true);

    // A check that runs git would otherwise use a repository and a config the agent made.
    rmSync(join(tree, ".git"));
    git(tree, "init", "-q");
    git(tree, "init", "-q", "cache/nested");
    await ws.reset(tree, baseSha, { ignored: true });
    expect(existsSync(join(tree, "cache"))).toBe(false);
    expect(git(tree, "rev-parse", "HEAD")).toBe(baseSha);
  });

  it("never runs git hooks", async () => {
    const repo = createRepo();
    const ran = join(tempDir(), "ran");
    for (const hook of ["post-checkout", "pre-commit", "post-commit"]) {
      write(repo, { [`.git/hooks/${hook}`]: `#!/bin/sh\necho ${hook} >> '${ran}'\n` });
      chmodSync(join(repo, ".git/hooks", hook), 0o755);
    }
    const ws = new Workspace(repo, tempDir());
    const { baseSha } = await ws.resolveBase();
    const tree = await ws.createWorktree("task-4", "mergewright/h", baseSha);
    write(tree, { "value.txt": "new\n" });
    expect(await ws.commit(tree, "change")).not.toBeNull();
    expect(existsSync(ran)).toBe(false);
  });
});
