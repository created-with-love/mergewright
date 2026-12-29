import type { GuardFlag } from "./types.js";

type DiffLine = { kind: "add" | "del"; line: number; text: string };
export type FileDiff = {
  path: string;
  status: "added" | "deleted" | "modified";
  lines: DiffLine[];
};

/** The path in a `diff --git` line. Git quotes a path that contains quotes or control characters. */
export function headerPath(line: string): string | undefined {
  const plain = /^diff --git a\/(.+) b\/\1$/.exec(line);
  if (plain) return plain[1];
  const quoted = /^diff --git "a\/((?:[^"\\]|\\.)+)" "b\/\1"$/.exec(line);
  return quoted?.[1]?.replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
    code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : (ESCAPES[code] ?? code),
  );
}
const ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  t: "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
};

/** Parses `git diff --no-renames` output. Hunk headers bound the body, so content can't spoof it. */
export function parseDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | undefined;
  let oldLine = 0;
  let newLine = 0;
  let oldLeft = 0;
  let newLeft = 0;

  for (const raw of diff.split("\n")) {
    if (file && (oldLeft > 0 || newLeft > 0)) {
      const text = raw.slice(1);
      if (raw.startsWith("+")) {
        file.lines.push({ kind: "add", line: newLine++, text });
        newLeft--;
      } else if (raw.startsWith("-")) {
        file.lines.push({ kind: "del", line: oldLine++, text });
        oldLeft--;
      } else if (!raw.startsWith("\\")) {
        oldLine++;
        newLine++;
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const path = headerPath(raw);
    if (path) {
      file = { path, status: "modified", lines: [] };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (raw.startsWith("new file mode")) file.status = "added";
    else if (raw.startsWith("deleted file mode")) file.status = "deleted";
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLine = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
    }
  }
  return files;
}

const TEST_FILE = /(^|\/)(__tests__|tests?|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const DISABLED_TEST =
  /\b(?:describe|it|test|suite)\.(?:skip|only|todo|skipIf|fixme)\b|\bx(?:it|describe|test)\s*\(/;
const ASSERTION = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(/;
const SUPPRESSION =
  /@ts-(?:ignore|nocheck|expect-error)|eslint-disable|biome-ignore|(?:istanbul|c8|v8) ignore/;
const TOOLING = [
  /^mergewright\.config\.json$/,
  /^\.github\//,
  /^\.husky\//,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)vite\.config\.[^/]+$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)(?:\.?eslint|biome|vitest|jest|playwright|\.prettier)[^/]*$/,
];
const SECRET_FILE = /(^|\/)\.env(?!\.example$)(\.|$)|\.(pem|key|p12)$/;

/**
 * Finds changes that could make the checks pass without making the code right.
 * Flags inform the reviewer and the human. They do not judge: deleting a test can be correct.
 */
export function inspectDiff(diff: string, protectedPaths: readonly string[] = []): GuardFlag[] {
  const flags: GuardFlag[] = [];
  for (const file of parseDiff(diff)) {
    const { path } = file;
    const added = file.lines.filter((l) => l.kind === "add");
    const removed = file.lines.filter((l) => l.kind === "del");

    if (TEST_FILE.test(path)) {
      if (file.status === "deleted") {
        flags.push({ rule: "test-deleted", file: path, message: "Test file deleted" });
      } else {
        const lost =
          removed.filter((l) => ASSERTION.test(l.text)).length -
          added.filter((l) => ASSERTION.test(l.text)).length;
        if (lost > 0) {
          flags.push({
            rule: "assertions-removed",
            file: path,
            message: `${lost} fewer assertion${lost === 1 ? "" : "s"} than before`,
          });
        }
      }
      for (const l of added.filter((l) => DISABLED_TEST.test(l.text))) {
        flags.push({
          rule: "test-disabled",
          file: path,
          line: l.line,
          message: `Test skipped or focused: ${l.text.trim().slice(0, 100)}`,
        });
      }
    }
    for (const l of added.filter((l) => SUPPRESSION.test(l.text))) {
      flags.push({
        rule: "check-suppressed",
        file: path,
        line: l.line,
        message: `Check suppressed: ${l.text.trim().slice(0, 100)}`,
      });
    }
    if (TOOLING.some((re) => re.test(path)) || protectedPaths.some((p) => path.startsWith(p))) {
      flags.push({ rule: "protected-path", file: path, message: "Protected file changed" });
    }
    if (/(^|\/)package\.json$/.test(path) && file.status === "modified") {
      flags.push({
        rule: "manifest-changed",
        file: path,
        message: "Scripts or dependencies may have changed",
      });
    }
    if (SECRET_FILE.test(path) && file.status !== "deleted") {
      flags.push({ rule: "secret-file", file: path, message: "File usually holds secrets" });
    }
  }
  return flags;
}
