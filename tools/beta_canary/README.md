# tools/beta_canary

Daily check of the browser module key tests (p54 to p57) against Firefox Beta. Read `docs/beta-canary.md` first.

- `canary.mjs`: the job. Resolves and unpacks Beta, resets the canary worktree, runs the pieces with a rerun and a release check, then notifies and updates the rolling issue.
- `desertfox-beta-canary.service`: the systemd user service. `just beta-canary-install` fills in its `@WORKTREE@` and `@PATH@`.
- `desertfox-beta-canary.timer`: the daily timer for the service.

The tests are in `test/tools/beta_canary.test.ts`.
