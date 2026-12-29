import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { initConfig } from "../src/cli/init.js";
import { git, tempDir, write } from "./helpers.js";

const manifest = { "package.json": JSON.stringify({ scripts: { test: "x", start: "y" } }) };

it("writes a config for the current branch and the scripts that exist", () => {
  const repo = tempDir();
  write(repo, manifest);
  git(repo, "init", "-q", "-b", "master");
  const result = initConfig(repo);
  expect(result).toMatchObject({ baseBranch: "master", checks: ["test"] });
  expect(JSON.parse(readFileSync(result.path, "utf8"))).toMatchObject({
    baseBranch: "master",
    checks: [{ name: "test", command: "npm run test" }],
  });
});

it("falls back to main when there is no current branch", () => {
  const repo = tempDir();
  write(repo, manifest);
  expect(initConfig(repo).baseBranch).toBe("main");
});
