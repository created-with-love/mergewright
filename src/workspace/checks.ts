import type { CheckResult, RepoConfig } from "../core/types.js";
import { exec, pickEnv } from "./exec.js";

/** Runs every check, even after a failure, so that one fix attempt can address all of them. */
export async function runChecks(
  worktree: string,
  checks: RepoConfig["checks"],
  signal?: AbortSignal,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const { name, command, timeoutSec } of checks) {
    const started = Date.now();
    const { exitCode, timedOut, output } = await exec("/bin/sh", ["-c", command], {
      cwd: worktree,
      env: pickEnv([], { CI: "true" }),
      timeoutMs: timeoutSec * 1000,
      signal,
    });
    results.push({
      name,
      command,
      ok: exitCode === 0 && !timedOut,
      exitCode,
      timedOut,
      durationMs: Date.now() - started,
      output: output.slice(-8000),
    });
  }
  return results;
}

/** Setup stops at the first failure: later commands depend on earlier ones. */
export async function runSetup(
  worktree: string,
  commands: string[],
  signal?: AbortSignal,
): Promise<CheckResult | null> {
  for (const command of commands) {
    const check = { name: "setup", command, timeoutSec: 900 };
    const [result] = await runChecks(worktree, [check], signal);
    if (result && !result.ok) return result;
  }
  return null;
}
