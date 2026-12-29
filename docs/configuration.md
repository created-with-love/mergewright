# Configuration

## `mergewright.config.json`

The file has to be committed to the base branch. Mergewright reads it from the base commit of each
task, so uncommitted edits and changes on the agent's branch have no effect.

```json
{
  "baseBranch": "main",
  "setup": ["pnpm install --frozen-lockfile"],
  "checks": [
    { "name": "typecheck", "command": "pnpm typecheck", "timeoutSec": 120 },
    { "name": "test", "command": "pnpm test" }
  ],
  "protectedPaths": ["migrations/"],
  "publish": "github",
  "limits": { "maxAttempts": 3, "maxCostUsd": 5, "maxActiveMinutes": 60 }
}
```

| Key                   | Default   | Meaning                                                                                           |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------- |
| `checks`              | required  | Commands that decide whether a change is ready. Exit code 0 passes                                |
| `checks[].timeoutSec` | `600`     | A check that takes longer fails, and its process tree is killed                                   |
| `setup`               | `[]`      | Runs in every new worktree, and again before the checks of every attempt                          |
| `baseBranch`          | `"main"`  | Where tasks start from and where pull requests go                                                 |
| `protectedPaths`      | `[]`      | Path prefixes to flag when a task touches them. Tooling configs and `.github/` are always flagged |
| `publish`             | `"local"` | `"local"` leaves a branch. `"github"` pushes it and opens a pull request with `gh`                |
| `limits`              | see above | Per task. A human retry grants the same allowance once more                                       |

Before the checks of every attempt, everything that is not in the commit is removed, ignored files
included, and `setup` runs again. This keeps an agent from faking a pass through a file that git
ignores. It costs one `setup` per attempt, and that time counts towards `maxActiveMinutes`. A package
manager with a cache outside the worktree, such as pnpm, keeps it short.

Commands run with `sh -c` in the worktree, with `CI=true` and only basic environment variables. If a
check needs a variable, set it in the command or load it from a file.

## `mergewright serve`

| Option                   | Default               | Meaning                                                        |
| ------------------------ | --------------------- | -------------------------------------------------------------- |
| `--repo <path...>`       | current directory     | Repositories that tasks may target                             |
| `--port <port>`          | `4141`                | Port on 127.0.0.1                                              |
| `--concurrency <n>`      | `2`                   | Tasks worked on at the same time                               |
| `--model <model>`        | Claude Code's default | Model for planning and implementing                            |
| `--review-model <model>` | same as `--model`     | Model for review                                               |
| `--database-url <url>`   | embedded              | PostgreSQL server. Also read from `DATABASE_URL`               |
| `--home <dir>`           | `~/.mergewright`      | Worktrees and embedded data. Also read from `MERGEWRIGHT_HOME` |

The other commands talk to `http://127.0.0.1:4141`. Change that with `--url` or `MERGEWRIGHT_URL`.
