import { type FormEvent, useState } from "react";
import { api, type Task } from "./api.js";

type Props = { repos: string[]; demo?: boolean; onCreated: () => void };

export function NewTask({ repos, demo, onCreated }: Props) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const task = await api<Task>("/tasks", Object.fromEntries(new FormData(event.currentTarget)));
      onCreated();
      location.hash = task.id;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form className="new-task" onSubmit={submit}>
      <h2>New task</h2>
      {demo && (
        <p className="quiet">
          The demo agent is scripted: it implements the cart discount whatever you ask for.
        </p>
      )}
      <label>
        Repository
        <select name="repo" required>
          {repos.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input name="title" required minLength={3} maxLength={120} />
        <small>Becomes the commit and pull request title.</small>
      </label>
      <label>
        What should change
        <textarea name="description" required rows={8} />
        <small>Describe the behaviour you want, constraints and edge cases.</small>
      </label>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        Create task
      </button>
    </form>
  );
}
