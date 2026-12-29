import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type ExecOptions = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLine?: (line: string) => void;
};
export type ExecResult = {
  exitCode: number | null;
  stdout: string;
  /** Tail of stdout and stderr in arrival order. */
  output: string;
  timedOut: boolean;
};

const TAIL = 20_000;
const KILL_GRACE_MS = 3_000;
const live = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of live) killGroup(child, "SIGKILL");
});

/** Runs a program in its own process group, so that stopping it also stops what it started. */
export function exec(file: string, args: string[], options: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    live.add(child);
    let stdout = "";
    let output = "";
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;

    const stop = () => {
      killGroup(child, "SIGTERM");
      killTimer ??= setTimeout(() => killGroup(child, "SIGKILL"), KILL_GRACE_MS);
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, options.timeoutMs)
      : undefined;
    options.signal?.addEventListener("abort", stop, { once: true });
    const cleanup = () => {
      live.delete(child);
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", stop);
    };

    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      output = (output + chunk).slice(-TAIL);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output = (output + chunk).slice(-TAIL);
    });
    if (options.onLine) createInterface({ input: child.stdout }).on("line", options.onLine);
    child.stdin.on("error", () => {}); // The program may exit without reading its input.
    child.stdin.end(options.input ?? "");

    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    // Leftover children would keep the pipes open and "close" would never fire.
    child.on("exit", () => killGroup(child, "SIGKILL"));
    child.on("close", (exitCode) => {
      cleanup();
      if (options.signal?.aborted) reject(options.signal.reason);
      else resolve({ exitCode, stdout, output, timedOut });
    });
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone.
  }
}

const BASE_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR", "TERM"];

/** Child processes get named variables only. DATABASE_URL and other secrets stay here. */
export function pickEnv(extra: string[] = [], set: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [...BASE_ENV, ...extra]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { ...env, ...set };
}
