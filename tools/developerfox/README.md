# developerfox

Runs main's DesertFox in the owner's own Firefox while AMO holds the signed betas. This is a stopgap. Remove it when the signed betas flow again.

```
just developerfox            # rebuild, then start Firefox with web-ext
just developerfox-build      # rebuild only; a running DeveloperFox reloads the add-on
just developerfox-install    # desktop entry "DeveloperFox" and a daily systemd user timer for the build
just developerfox-uninstall  # remove both, the build worktree and the reload stamp; the build folder stays
```

## How it works

- `developerfox.sh build` resets the worktree `desertfox-worktrees/developerfox` (made on first run) to `origin/main` and builds it per `BUILD.md`. It stamps the manifest and hosts with the version of the DesertFox installed in the default profile, so the host reads the build as current. It then swaps the result, without `*.map`, into `~/.local/share/developerfox` and writes `~/.local/share/developerfox.reload`.
- `developerfox.sh run` builds, then starts `web-ext run` from the build worktree on the default profile (the `[Install...]` default of `profiles.ini`). It uses `--keep-profile-changes` and watches only the `.reload` file, so a rebuild reloads the add-on and a half-swapped folder never does.
- It refuses to start when Firefox already runs on that profile, and checks again after the build. With several `[Install...]` sections in `profiles.ini`, the first wins. Set `DEVELOPERFOX_INSTALL_HASH` to the hash of the install to launch.
- One build runs at a time (a lock beside the output folder). A second build exits with a message. A failed run from the timer or the desktop entry sends a notification.
- `install` points the timer and the entry at the script in the main checkout, never at a branch worktree, and refuses when it is missing there.
- `DEVELOPERFOX_BUILD_WORKTREE` is refused when it is the main checkout or another worktree of the repository.
- `DEVELOPERFOX_DIR` replaces the output folder. `DEVELOPERFOX_BUILD_WORKTREE`, `DEVELOPERFOX_PROFILES_INI` and `DEVELOPERFOX_VERSION` replace the other inputs. `DEVELOPERFOX_DRY_RUN=1` builds and prints the web-ext command instead of running it.
- The desktop entry and the unit files here are templates. `install` fills in the script path and copies them to `~/.local/share/applications` and `~/.config/systemd/user`.

## Risks

- web-ext opens a remote debugging port while Firefox runs. Any local process can reach it.
- web-ext writes its own prefs into the real profile, and they stay there.
- Firefox closes when web-ext dies.
- The add-on is temporary: it does not survive a restart outside this launcher.
