import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Workspace } from "../src/workspace/git.js";
import { createRepo, git, tempDir, write } from "./helpers.js";

const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
});

/** A `gh` that knows one pull request after `pr create` was called. */
function fakeGh(): string {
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
  process.env.PATH = `${dir}:${path}`;
  return dir;
}

it("pushes the reviewed commit and opens one pull request, even when repeated", async () => {
  const gh = fakeGh();
  const remote = tempDir();
  git(remote, "init", "-q", "--bare", "-b", "main");
  const repo = createRepo({ publish: "github" });
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "main");

  const ws = new Workspace(repo, tempDir());
  const { baseSha, config } = await ws.resolveBase();
  const tree = await ws.createWorktree("task-pr", "mergewright/pr", baseSha);
  write(tree, { "value.txt": "good 2\n" });
  const sha = await ws.commit(tree, "change");
  if (!sha) throw new Error("expected a commit");
  // Anything written after the review must not be published.
  write(tree, { "value.txt": "unreviewed\n" });

  const input = { branch: "mergewright/pr", sha, base: config.baseBranch, title: "T", body: "B" };
  expect(await ws.openPullRequest(input)).toBe("https://github.com/o/r/pull/7");
  expect(await ws.openPullRequest(input)).toBe("https://github.com/o/r/pull/7");

  expect(git(remote, "rev-parse", "refs/heads/mergewright/pr")).toBe(sha);
  expect(git(remote, "rev-parse", "refs/heads/main")).toBe(baseSha);
  expect(existsSync(join(gh, "body")) && readFileSync(join(gh, "body"), "utf8")).toBe("B");
  const calls = readFileSync(join(gh, "calls"), "utf8");
  expect(calls.match(/pr create/g)).toHaveLength(1);
  expect(calls).not.toContain("merge ");
});
