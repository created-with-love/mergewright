import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Workspace } from "../src/workspace/git.js";
import { addRemote, createRepo, fakeGh, git, tempDir, write } from "./helpers.js";

const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
});

it("pushes the reviewed commit and opens one pull request, even when repeated", async () => {
  const gh = fakeGh();
  const repo = createRepo({ publish: "github" });
  const remote = addRemote(repo);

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
