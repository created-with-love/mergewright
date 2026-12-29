# Decisions

### 1. The pipeline decides, the agent proposes

Agents return code, a plan or findings. They never return "approved" or "done". Every transition
depends on exit codes, parsed data or a human, so it can be tested without a model.

### 2. The implementer has no shell

It can read and edit files, and the pipeline runs the commands. This gives one trusted source for
check results and a much smaller attack surface. The price is a slower loop, and an agent that can't
install packages or generate files. Tasks that need this have to be prepared by a human.

### 3. PostgreSQL is the queue

Task state and queue have to change together. With a separate broker they could disagree after a
crash. `SKIP LOCKED` and leases are enough for steps that take seconds to minutes.

### 4. Embedded PostgreSQL by default

PGlite runs the same SQL and migrations without a server, so trying the project takes one command.
It allows only one process. For more, pass `--database-url`.

### 5. The plan needs approval, the code needs a merge

A wrong plan is cheapest to fix before code exists. Between the two human decisions the pipeline
works alone. The MCP server has no tool for these decisions, no agent role gets a way to take them, and
no code path merges. This is not a security boundary yet: the API has no login, so code that the agent
wrote and the checks run could call it. See [security.md](security.md).

### 6. The reviewer can read the repository

It doesn't get the author's plan or summary, because they would argue for the change. It does get
read access to the code around the diff. Without it, it can't tell whether a caller breaks.

### 7. The gate record counts catches, nothing else

It shows what the gates stopped, because that is what they are for. There are no points, streaks or
approval times: those would reward approving quickly, weak checks and lenient reviews. No catches is
shown as a plain fact, not as a perfect score.

### 8. The panel reads events from the database

Server-sent events are fed by polling the events table. It costs a small query every 400 ms per open
task. In return it survives reconnects and shows work done by other processes.
