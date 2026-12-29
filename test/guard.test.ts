import { describe, expect, it } from "vitest";
import { inspectDiff, parseDiff } from "../src/core/guard.js";

function diff(path: string, removed: string[], added: string[], mode = ""): string {
  return [
    `diff --git a/${path} b/${path}`,
    ...(mode ? [mode] : []),
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -10,${removed.length} +10,${added.length} @@`,
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    "",
  ].join("\n");
}
const rules = (d: string, extra?: string[]) => inspectDiff(d, extra).map((f) => f.rule);

describe("inspectDiff", () => {
  it("passes an ordinary change with a new test", () => {
    const d =
      diff("src/a.ts", ["return 1;"], ["return 2;"]) +
      diff("src/a.test.ts", [], ["expect(a()).toBe(2);"], "new file mode 100644");
    expect(inspectDiff(d)).toEqual([]);
  });

  it("flags skipped and focused tests with their line", () => {
    const d = diff("src/a.test.ts", [], ["ok();", "it.skip('works', () => {})", "xit('b')"]);
    expect(inspectDiff(d)).toMatchObject([
      { rule: "test-disabled", line: 11 },
      { rule: "test-disabled", line: 12 },
    ]);
  });

  it("flags a net loss of assertions but not a rewrite", () => {
    expect(rules(diff("test/a.ts", ["expect(a).toBe(1)"], ["run()"]))).toEqual([
      "assertions-removed",
    ]);
    expect(rules(diff("test/a.ts", ["expect(a).toBe(1)"], ["expect(a).toBe(2)"]))).toEqual([]);
  });

  it("flags deleted tests, suppressions, tooling, manifests, secrets and protected paths", () => {
    expect(rules(diff("a.spec.ts", ["x"], [], "deleted file mode 100644"))).toEqual([
      "test-deleted",
    ]);
    expect(rules(diff("src/a.ts", [], ["// @ts-ignore"]))).toEqual(["check-suppressed"]);
    expect(rules(diff("mergewright.config.json", ["a"], ["b"]))).toEqual(["protected-path"]);
    expect(rules(diff("web/vite.config.ts", ["a"], ["b"]))).toEqual(["protected-path"]);
    expect(rules(diff("src/vite.config-reader.ts", ["a"], ["b"]))).toEqual([]);
    expect(rules(diff(".npmrc", ["a"], ["b"]))).toEqual(["protected-path"]);
    expect(rules(diff("package.json", ["a"], ["b"]))).toEqual(["manifest-changed"]);
    expect(rules(diff(".env.local", [], ["KEY=1"], "new file mode 100644"))).toEqual([
      "secret-file",
    ]);
    expect(rules(diff(".env.example", [], ["KEY="], "new file mode 100644"))).toEqual([]);
    expect(rules(diff("infra/main.tf", ["a"], ["b"]), ["infra/"])).toEqual(["protected-path"]);
  });
});

describe("parseDiff", () => {
  it("reads paths that git quotes", () => {
    const quoted = 'test/a \\"b\\"\\tc.test.ts';
    const d = `${diff("src/a.ts", ["a"], ["b"])}diff --git "a/${quoted}" "b/${quoted}"
deleted file mode 100644
--- "a/${quoted}"
+++ /dev/null
@@ -1 +0,0 @@
-expect(1).toBe(1);
`;
    expect(parseDiff(d).map((f) => f.path)).toEqual(["src/a.ts", 'test/a "b"\tc.test.ts']);
    expect(rules(d)).toEqual(["test-deleted"]);
  });

  it("is not fooled by content that looks like a diff header", () => {
    const d = diff("src/a.ts", ["-- a/x"], ["++ b/x", "diff --git a/y b/y"]);
    const files = parseDiff(d);
    expect(files.map((f) => f.path)).toEqual(["src/a.ts"]);
    expect(files[0]?.lines).toHaveLength(3);
  });
});
