# Working on Mergewright

- `pnpm check` has to pass. Add a test that fails without your change.
- `src/core` has no I/O. Keep decisions there and side effects in `engine` and `workspace`.
- A pipeline step must be safe to run twice. Start from `headSha`.
- New status or transition: change `src/core/machine.ts` first, then its test.
- Schema change: edit `src/store/schema.ts` and run `pnpm db:generate`. Never edit a migration.
- Never add a way for an agent to approve, retry or merge.
