import { expect, it } from "vitest";
import type { TaskStatus } from "../src/core/types.js";
import { defaultTask, eventText, inspectCommand, pageTitle } from "../web/src/status.js";

const list = (...statuses: TaskStatus[]) => statuses.map((status, i) => ({ id: `${i}`, status }));

it("opens the newest task that waits for a human, otherwise the newest", () => {
  expect(defaultTask(list("implementing", "needs_human", "awaiting_approval"))).toBe("1");
  expect(defaultTask(list("done", "implementing"))).toBe("0");
  expect(defaultTask([])).toBeUndefined();
});

it("counts the waiting tasks in the tab title", () => {
  expect(pageTitle(list("done", "implementing"))).toBe("Mergewright");
  expect(pageTitle(list("needs_human", "awaiting_approval", "done"))).toBe("(2) Mergewright");
});

it("writes status events in the words of the page and leaves other events alone", () => {
  const status = (message: string) => eventText({ type: "status", message });
  expect(status("awaiting_approval")).toBe("Approve the plan");
  expect(status("needs_human: Agent timed out")).toBe("Needs your help: Agent timed out");
  expect(status("Task created")).toBe("Task created");
  expect(eventText({ type: "agent", message: "done" })).toBe("done");
  expect(eventText({ type: "feedback", message: "Smaller" })).toBe("Feedback: Smaller");
});

it("offers a command that survives a path with spaces and quotes", () => {
  expect(inspectCommand("/code/app", "main", "mergewright/x-1")).toBe(
    "git -C /code/app diff main...mergewright/x-1",
  );
  expect(inspectCommand("/My Code/it's", "main", "b")).toBe(
    "git -C '/My Code/it'\\''s' diff main...b",
  );
  expect(inspectCommand(null, "main", "b")).toBe("git diff main...b");
});
