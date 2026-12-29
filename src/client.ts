import type { Run, Task } from "./store/schema.js";
import type { TaskUsage } from "./store/store.js";

export type TaskDetails = {
  task: Task;
  runs: Run[];
  usage: TaskUsage;
  /** Null when this server does not know the task's repository. */
  repoPath: string | null;
};

/** HTTP client shared by the CLI and the MCP server. */
export class Client {
  constructor(private readonly baseUrl: string) {}

  meta(): Promise<{ repos: string[]; agent: string; demo: boolean }> {
    return this.request("/api/meta");
  }
  list(): Promise<(Task & { usage: TaskUsage })[]> {
    return this.request("/api/tasks");
  }
  create(input: { repo: string; title: string; description: string }): Promise<Task> {
    return this.request("/api/tasks", input);
  }
  get(id: string): Promise<TaskDetails> {
    return this.request(`/api/tasks/${encodeURIComponent(id)}`);
  }
  act(
    id: string,
    action: "approve" | "cancel" | "retry" | "request-changes",
    feedback?: string,
  ): Promise<Task> {
    return this.request(`/api/tasks/${encodeURIComponent(id)}/${action}`, { feedback });
  }

  private async request<T>(path: string, body?: object): Promise<T> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.baseUrl), {
        ...(body && {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
    } catch {
      throw new Error(`No server at ${this.baseUrl}. Start one with: mergewright serve`);
    }
    const data = await response.json();
    if (!response.ok) throw new Error((data as { error?: string }).error ?? response.statusText);
    return data as T;
  }
}
