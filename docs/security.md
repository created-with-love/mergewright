# Security model

Mergewright runs on your machine for you. It assumes that you trust the registered repositories and
the people who write tasks. It does **not** assume that the agent behaves.

## What is protected

| Risk                                                   | Measure                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| The agent runs commands                                | No role gets a shell. Claude Code runs in `--restricted` mode with a fixed tool list |
| The agent changes its own checks                       | Checks are read from the base commit                                                 |
| The agent fakes a pass through an uncommitted file     | The checks of every attempt run in a new worktree of the commit, after `setup`       |
| The agent redirects git through a replaced `.git` file | Git is always called with an explicit git directory, and hooks are off               |
| A website sends requests to the local API              | The server listens on 127.0.0.1 and checks `Host` and `Origin`                       |
| A website shows the panel in a frame to steal a click  | Every response forbids framing                                                       |
| A task targets any folder                              | Only repositories passed to `serve` are accepted                                     |
| Secrets leak into checks                               | Child processes get a short list of environment variables, without `DATABASE_URL`    |
| Unreviewed code is published                           | The reviewed commit is pushed by hash                                                |

## What is not protected

- **Checks are not sandboxed.** `pnpm test` runs code the agent wrote, as your user, with network
  access and your home directory. Text in a repository or a task can try to steer the agent into
  writing harmful code. Run Mergewright in a VM or container if this matters to you. Sandboxed checks
  are first on the roadmap.
- **A clean tree is not proof.** It leaves behind what the agent put on disk next to the commit. Code in
  the commit still runs inside the checks and can influence their result while they run, or change
  files elsewhere on your machine, such as a package manager's cache. The diff shows that code, so
  read it.
- **The API has no login.** Any program running as any user on your machine can call it. That includes
  the code that the checks run, so a test written by the agent could approve a plan or retry a task.
  Sandboxed checks without network access will close this.
- **Review by an agent is not a security audit.** Read the diff before you merge.
- **Code is sent to the model provider** that your Claude Code installation uses.
