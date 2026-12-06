# Firefox Beta canary

A daily job runs the browser module key tests against the current Firefox Beta. A Firefox change that breaks the module shows up before it reaches release.

## What it runs

- The pieces `test/key/p54_*` to `test/key/p57_*`, not the full key suite.
- Code: the canary worktree, a detached checkout reset to `origin/main` before each run.
- Firefox: the Beta tarball from Mozilla, cached per version under `~/.cache/desertfox/beta-canary/` and unpacked fresh for each run. `KEY_TEST_FIREFOX_SRC` hands the unpacked folder to `test/key/run.mjs`, which copies it like `/usr/lib/firefox` and installs the loader.
- Locks: one canary run at a time (a lock of its own in the state folder, held until the issue update ends). The job waits up to 2 hours for `/tmp/desertfox-key-test.lock`, then runs `just key-test`, which gets the same wait through `KEY_TEST_LOCK_WAIT_S`.
- Dependencies: after each reset the canary runs `npm ci` when `package-lock.json` changed since the last install. A failed install is a setup error.
- Other `KEY_TEST_*` settings of the machine, such as `KEY_TEST_RENDER_NODE`, reach the run. The canary sets its own pieces, Firefox, report file, deadline and lock wait.

## Install

```
just beta-canary-install
```

This needs a `main` that holds the canary. It creates the worktree `desertfox-worktrees/beta-canary` beside the main checkout, copies the units in `tools/beta_canary/` to `~/.config/systemd/user/` and enables `desertfox-beta-canary.timer`. The timer runs daily with a random delay of up to 2 hours and catches up after a missed run. The job needs `just`, `gh` (logged in), `notify-send`, `flock` and `tar`.

`just beta-canary` runs the job once now. A run with `--pieces` or `--ref` tests that choice only and never changes the issue or its saved state. Only a default run opens, comments on or closes the issue.

`just beta-canary --dry-run` prints the notification and the `gh` calls instead of sending them. It skips only GitHub and the notifications. It still downloads Beta, resets the canary worktree to the ref and runs the key tests.

## How it decides

1. Run the pieces on Beta. All pass: green.
2. Rerun the failing pieces once on Beta. All pass: green, and the log names the flaky pieces.
3. Run the pieces that still fail on release Firefox. A piece that passes there is a Beta break. A piece that fails there too is a break of `main`. A Beta that fails to start the key tests at all, while release passes, is a Beta break named "Beta did not start the key tests".

## Reading a report

- A failure sends a critical desktop notification.
- One GitHub issue with the `beta-canary` label tracks the failures. It opens on the first failure. It gets a comment only when the failing set or the Beta build changes, and the `main-break` label follows the latest comment. It closes after a green run.
- A setup error (download, unpack, worktree, no key-test report) and an inconclusive run (the release check fails as a whole, so Beta and main cannot be told apart) send a notification and leave the issue alone. Fix the cause and run `just beta-canary`.
- Exit code: 0 green, 1 a failure, 2 a setup error.
- Logs and reports of each stage are in `~/.local/state/desertfox/beta-canary/`, and the last 30 days stay. The timer's output is in `journalctl --user -u desertfox-beta-canary.service`.

## Machine settings

The unit reads the optional file `~/.config/desertfox/beta-canary.env`. Put settings that describe the machine there, one `NAME=value` per line, for example `KEY_TEST_RENDER_NODE=/dev/dri/renderD129`. The canary passes every `KEY_TEST_*` variable on, except the ones it sets itself (pieces, Firefox, report file, deadline and lock wait). Restart nothing: the next run reads the file.
