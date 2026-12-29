import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CONFIG_FILE } from "../workspace/git.js";

const LOCKFILES = {
  "pnpm-lock.yaml": ["pnpm", "pnpm install --frozen-lockfile"],
  "yarn.lock": ["yarn", "yarn install --immutable"],
  "bun.lock": ["bun", "bun install --frozen-lockfile"],
  "package-lock.json": ["npm", "npm ci"],
} as const;

/** Writes a config from the scripts the repository already has. */
export function initConfig(repo: string): {
  path: string;
  baseBranch: string;
  checks: string[];
} {
  const path = join(repo, CONFIG_FILE);
  if (existsSync(path)) throw new Error(`${CONFIG_FILE} already exists`);
  const manifest = join(repo, "package.json");
  if (!existsSync(manifest)) {
    throw new Error(
      `No package.json here. Write ${CONFIG_FILE} by hand, see docs/configuration.md`,
    );
  }
  const { scripts } = z
    .object({ scripts: z.record(z.string(), z.string()).default({}) })
    .parse(JSON.parse(readFileSync(manifest, "utf8")));
  const checks = ["typecheck", "lint", "test", "build"].filter((name) => scripts[name]);
  if (checks.length === 0) {
    throw new Error("package.json has no typecheck, lint, test or build script to use as a check");
  }
  const lockfile = Object.entries(LOCKFILES).find(([file]) => existsSync(join(repo, file)));
  const [manager, install] = lockfile?.[1] ?? ["npm", "npm install"];
  const baseBranch = currentBranch(repo) ?? "main";
  const config = {
    baseBranch,
    setup: [install],
    checks: checks.map((name) => ({ name, command: `${manager} run ${name}` })),
    publish: "local",
  };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  return { path, baseBranch, checks };
}

function currentBranch(repo: string): string | null {
  try {
    const args = ["symbolic-ref", "--short", "HEAD"];
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return null; // Not a repository, or no branch is checked out.
  }
}
