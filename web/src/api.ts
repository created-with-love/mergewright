import { useCallback, useEffect, useState } from "react";
import type { TaskDetails } from "../../src/client.js";
import type { Run, Task, TaskEvent } from "../../src/store/schema.js";
import type { TaskUsage } from "../../src/store/store.js";

export type { Run, Task, TaskEvent, TaskUsage };
export type ListedTask = Task & { usage: TaskUsage };
export type Details = TaskDetails;
export type Meta = { repos: string[]; agent: string; demo: boolean };

export async function api<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? response.statusText);
  return data;
}

/** Loads a resource and keeps it fresh. The last good data stays on screen when a poll fails. */
export function usePoll<T>(path: string, everyMs: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const refresh = useCallback(async () => {
    try {
      setData(await api<T>(path));
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [path]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, everyMs);
    return () => clearInterval(timer);
  }, [refresh, everyMs]);
  return { data, error, refresh };
}

export function useEvents(taskId: string): TaskEvent[] {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    const source = new EventSource(`/api/tasks/${taskId}/events`);
    source.onmessage = (message) => {
      const event: TaskEvent = JSON.parse(message.data);
      setEvents((all) => (all.some((e) => e.id === event.id) ? all : [...all, event]));
    };
    return () => source.close();
  }, [taskId]);
  return events;
}
