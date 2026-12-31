# AGENTS.md

Guidance for coding agents in this repository. `CLAUDE.md` points here. Keep the content in this file.

## Overview

DesertFox is a keyboard-first Firefox extension built around one command registry. Every command is defined once, and keys, the command line, completion, help and which-key all read that definition. It works on its own. Oasis Dots integration is optional, through a native host. A second optional tier, the browser module, is a script that the user installs with sudo into Firefox's own startup folder. The script adds a loader only when no AutoConfig loader exists. It takes the tab and scroll keys on pages an extension cannot reach.

## Where to look

Read the design for an area before you change it. Read a folder's README before you change or research code in that folder. The README is a code map. The behavior it points to is in the design.

| Topic                                                            | File                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| Architecture, scope, not yet built, the map of design area files | [`docs/design.md`](docs/design.md)                     |
| Design by area: config, keys, hints, host and the rest           | [`docs/design/`](docs/design.md#where-each-area-lives) |
| The default keys, generated                                      | [`docs/keymap.md`](docs/keymap.md)                     |
| Measured Firefox behavior                                        | [`docs/firefox-behavior.md`](docs/firefox-behavior.md) |
| Code map, one line per source folder                             | [`src/README.md`](src/README.md)                       |
| Task checklists                                                  | [`docs/tasks.md`](docs/tasks.md)                       |
| Privacy policy, what the add-on sends                            | [`docs/privacy.md`](docs/privacy.md)                   |
| The browser module as a user sees it: install, recovery          | [`docs/browser-module.md`](docs/browser-module.md)     |
| The addons.mozilla.org listing                                   | [`amo/README.md`](amo/README.md)                       |

If the behavior of the code and the design disagree, stop and ask the maintainer. Do not change the design to match the code without the maintainer's approval. Where only a number or a path is stale, fix it in the same PR.

## Architecture rules

- Define each command once, in the registry. Keymaps, the command line, help and which-key reference commands and never define behavior.
- Make a page-side `onMessage` listener answer only its own message types and return `undefined` for the rest. The help and newtab pages load `content.js` and the bundles, so those listeners hear every message that a content script sends the background. An answer to a type the listener does not own replaces the background's answer.
- Check args only in the one validator. Keys, the command line, the native host and snippets all pass through it.
- Keep the content script within the size guard and admission rule in "Content script size", with no runtime dependency. Load anything else on first use.
- Do not evaluate strings. Snippets from the user's own config are the only exception.
- Give the native host a fixed set of verbs. Never add a shell or eval verb.
- Keep the browser module a second optional tier beside the native host. It is not in the xpi, and the extension and the host never install, download or load it. The extension shows a command that the user pastes into a terminal. Root copies the download, checks the hash of that copy and only then runs it. It stays off until the consent setting `browser_module` is on. Send it only typed, validated requests: a fixed command enum with checked arguments, defined in `src/shared/browser_module_protocol.ts`. Never send code, eval strings, selectors or URLs for it to run or load with browser privileges. A kind may name a page from a fixed list that the module holds, such as a Firefox settings page. The module builds the address from its own table, and the request carries no address, query or fragment. A page joins the list only when opening it changes nothing, and it joins every copy in one PR. The module is a thin executor and the extension stays the engine. Write no compatibility code for an older or newer module. A change that needs a newer module adds a level in `browser_module_levels.ts`. The extension gates on it and tells the user to run `:browser_module.update`. Bump `v` only for a breaking change, with a release note that tells users to run `:browser_module.update`. Read its input, the hello and the from-module message list, as foreign input: a size cap, only the fields it reads, a rate limit.
- With the browser module on, every DesertFox key works on every page unless Firefox itself blocks it. A gap that needs module code is unfinished work, and without the browser module, Firefox's add-on limits stand.
- A clash with a site's own shortcut is never a cost of a default binding. Users reach a site's keys through insert mode, pass-next (`<C-v>`), ignore mode or a site rule. Only a clash with Firefox's own keys, where Firefox takes the key before DesertFox, counts against a binding.
- DesertFox's page code on a locked page (`browser_module_pages`, `src/content/locked_shim.ts`) keeps the module a thin executor. Chrome code relays the JSON text of a page message as opaque and never parses it to pick an action, address or selector. The sandbox that receives it runs with the page's and DesertFox's own principal, as a content script does, never the system principal, so the page code runs only on the PDF viewer, Reader View, view-source: of a web or file page, the JSON viewer, a blob: page that a web page made, and another add-on's tab page, sidebar panel or toolbar popup while the setting `browser_module_addons` is on, and DesertFox's own toolbar popup (`popup.html`, only in a popup). The AI chatbot's page in Firefox's sidebar is a web page where Firefox runs `content.js` itself. The module makes no sandbox there. With `browser_module_pages` on, it only asks Firefox to add a bundle, by name from its fixed list, to that content script, in the top document of the browser it found itself. It also hides the field caret there with one fixed style sheet.
- Put no test hooks in `src/`. Tests drive the extension through its public surface. The exceptions are the `data-desertfox-tree-read-ms`, `data-desertfox-mode` and `data-desertfox-whichkey*` attributes, which the key test reads (the first as the signal that the content script is ready). They exist only in the key-test build (`just build-key-test`), behind `KEY_TEST_BUILD` from `src/shared/key_test_build.ts`, so a page cannot read them in a release.
- Keep no state only in memory. Store it, so a later move to Manifest V3 stays small. A copy of stored state may sit in memory when it refills from storage and drops on `storage.onChanged` (see `src/background/keymap_source.ts`).
- Write a migration for every change to stored data: extension storage, config files and exported zips. An installed copy keeps working after an update.
- Set each command line name by hand. Never derive it from the id. The registry rejects duplicate names.
- Express flags that exclude each other as one `enum` param with preset flags. `when`, the conditional `default`, `value_when` (which values of an enum a sibling's value allows) and `pattern_arms` (which text pattern a string takes per sibling value) are the only conditions; the last three reuse the syntax of `when`. Split a command that needs more.
- Keep imports between `src` folders one way. `src/shared` imports only `src/shared`. `src/content`, each page folder (`help`, `newtab`, `popup`, `devtools`, `cmdline`) and `src/commands` import their own folder and `src/shared`. `src/commands` also imports `src/background`. `src/cmdline/host.ts` also imports `src/content`. `src/background` imports `src/commands` only in `command_modules.ts` and `main.ts`. A module that two runtimes need goes in `src/shared`. Within `src/content`, a bundle folder imports only itself, the content root files, `src/content/lib` and `src/shared`. `lib` imports the root and `src/shared`. The root imports no bundle folder. `src/cmdline/host.ts` stays the one other importer. `src/content/handlers/` is core content code, so the root can import it. `media` imports `quality` as the one permanent exception. Type imports count. `test/import_boundaries.test.ts` fails on any other import. It lists only the permanent `media` to `quality` edges.
- Keep every static argument rule in the param schema, checked by the one validator. A command handler reports runtime failures only, never a bad argument value. Throw runtime failures as `RuntimeRefusal`. A test fails when a handler refuses args the schema accepts.

## Content script size

`content.js` loads in every frame of every page. Docs: [`docs/design.md`](docs/design.md), "Content script size".

- Admission rule: code goes in `content.js` only if one of these holds. Everything else goes in an on-demand bundle. `test/content_sources.ts` lists every source file in `content.js` with the clause that admits it, and `just test` fails on a file not listed.
  - It runs before the first key or decides what happens to a key.
  - It serves a key pressed on most pages in most frames (scrolling).
  - The bundles need it to load (the bundle host and its proxies).
  - It must work while the page navigates, when a bundle injection can go unanswered: `xp` (`page.stop`) and `<A-,>` (`focus_page`) matter most on a loading page. A command that only needs a loaded page does not qualify.
- Guard: 28 KB (28672 bytes) in `MAX_BYTES["content.js"]` of `tools/build.mjs`. The build fails above it.
- Ceiling: 32 KB (32768 bytes), `CONTENT_CEILING_BYTES`. The build fails when the guard is set above it. Size does not delay the first key below about 64 KB, so the ceiling bounds the memory cost (about 2.4 KB of heap per KB, in every frame).
- Raise the guard only as the last step: the new code passes the admission rule (the commit names the clause), code that fails the rule has moved out first, the step is 512 bytes, and the commit names the feature. Passing the ceiling needs the maintainer's decision and a fresh run of `tools/measure/`.

## Public repo rules

This repository is public.

- Do not name other vim-style browser extensions in code, docs, commits or PRs. The exceptions are `README.md`, which can name them in a sourced, factual comparison and in its intro, and any doc under `docs/`, which can name them in a sourced, factual comparison. Commit and PR text for a change to those docs can name them too. Do not copy their code, because copied code brings its license with it.
  - Carve-out: `tools/measure/rivals/` names the rival extensions it benchmarks (store ids, version pins, hint selectors). This applies to that folder only. Every other file, the `just` recipe name and commit and PR text outside that folder keep the rule.
- Public files (docs, READMEs, code comments, commit and PR text) never mention who owns the project, anyone's approvals or internal planning.
- Never commit private config or personal data, for example personal site helpers or snippets.
- Never assume a personal toolset (Oasis, Hyprland, a particular terminal). Oasis features stay optional behind the native host or the browser module.

## Code style

- Carry meaning in names. Comment only what a name cannot say: why this approach, a skipped obvious option, a trap.
- Put the reasoning behind a change in the commit message, not in a comment.
- The build shortens every object property whose name ends in `_`, in every bundle (background, help, popup and newtab included). Use the suffix only on a property that never leaves the extension scripts. Never put it on a name that crosses storage, a message or the native host. Never put it on a name in the DOM, the manifest, CSS, a page or browser API, or JSON. Do not put it on variables, functions or parameters. One exception: a variable or parameter that feeds a shorthand property, or comes from a destructure, keeps the suffix, because it shares the property's name.
- Never leave a promise floating: `await` it, or put `void` before it when its result is not needed. The lint (`no-floating-promises`, `no-misused-promises`, src and tools) fails otherwise. Never write a silent `.catch` inline (the lint fails it, `no-restricted-syntax`). Name the reason with a helper from `src/shared/swallow.ts`: `ignore_refusal` for a refusal the browser is expected to give (stale tab, window or container id), `best_effort` for a message to a tab or frame that may have no listener, `keep_chain` for a queue tail whose real error reaches the caller, `refused_as(promise, fallback)` for a read with a stated fallback, and `warn_and_go(label)` as the handler where our own bug could hide.
- Do not use emoji in code.

## Folder READMEs

A folder README is a code map. It does not hold behavior specs.

- One line per file, at most 200 characters: what the file owns and when to open it.
- Add the rules that span files: what the folder must not import, which file owns a thing, where to start.
- Point to the design for the behavior. Do not copy behavior, size figures or history into a README.
- A trap at one call site is a comment there. Other behavior goes in the design area files whose header names the folder (a folder can map to several areas), listed in `docs/design.md`.
- Pattern folders (every file the same shape) get one line in the parent's map.

## Commands

```bash
just build       # bundle the extension
just test        # docs, themes, settings defaults and setting completion checks, the promise lint (`npm run lint`), the TypeScript typecheck (`npm run typecheck`), the build scans (the `content.js` allow list, the settings schema kept out of `content.js` and the command line page, storage key uniqueness, bundle handler ids) and every `test/**/*.test.ts` file. It runs the Python host tests first. It does not build: run `just build` to check the size guards
just docs-gen    # regenerate the tables in docs/keymap.md
just themes      # regenerate src/shared/themes.ts from themes/*.toml, then src/shared/setting_completion.ts
just settings-defaults  # regenerate src/shared/default_settings.ts from src/shared/settings_table.ts and src/shared/setting_completion.ts from src/shared/settings_schema.ts
just host-test   # Python unit tests of the native host and install.sh, with a temporary HOME and a stubbed curl
just key-test    # real key presses in a nested Hyprland, about 6 to 8 minutes on 8 shards, one run at a time (the recipe takes /tmp/desertfox-key-test.lock itself, so never wrap it in `flock`)
just key-test-flakes [n=10]    # loop key-test n times and append one line to ~/.local/state/desertfox/key-test-flakes.jsonl; run it when you suspect a flaky test
just readme-demo    # record the README stills into docs/images, or stills and demo GIFs into DEMO_OUT_DIR; the README GIFs are cut from the launch video (needs wf-recorder, ffmpeg and grim; takes the key-test lock)
just test-all    # `just test` and `just key-test` at once, about as long as key-test alone; exit 1 if either fails
just sign        # sign as unlisted on addons.mozilla.org
just source_archive  # write the source archive for Mozilla's reviewers from HEAD (BUILD.md at its root gives the npm-only build steps)
just sign_listed # PUBLIC and one-way: submit the version in src/manifest.json to the listed channel with amo/metadata.json and the source archive; the manual entry and the recovery after a failed `release` submit (takes the notes kept in release-assets/ for that version); steps in amo/README.md; after the submit it runs the listing sync of `just amo_listing`, and a failed sync only prints the step and that command
just amo_listing # PUBLIC: sync the privacy policy (docs/privacy.md) and the previews (amo/previews.json) of the AMO listing, each step only when the live listing differs; safe to rerun, and the rerun after a failed sync in `release` or `sign_listed`; reads the AMO key from rbw when unset; never in CI (tools/amo_listing.ts, steps in amo/README.md)
just install     # install through the Firefox policy file (needs sudo)
just release [minor] # stable x.y.z to the AMO listing (no argument or `patch` bumps the last number, `minor` bumps the middle one and resets the last to 0, 1.0.3 to 1.1.0; any other argument is refused first), from a clean non-main branch, with text under "# Next release" in RELEASE.md of the main checkout (git-ignored; refused before anything else when missing, empty, without an intro paragraph before its first heading or with an intro over the AMO cap; reset to an empty section only after the listed submit succeeds): bump the version, commit and push the bump, create the GitHub release that carries the native host and the module tar (no xpi) with that whole section as its body (no length cap), then submit the listed version with only the intro paragraph plus a link to that release, built by tools/amo_notes.mjs, and the source archive; signs no unlisted xpi and installs nothing (install the approved version from AMO; the nightly `attach-listed` workflow adds its xpi to the release); leave the beta to the nightly after the release PR merges (needs a logged-in gh), reading the AMO key from rbw when unset; after the submit it runs the listing sync of `just amo_listing`, and a failed sync does not fail the release; after a failure see Recovery in amo/README.md and never rerun it; it refuses first, before anything changes, when the version in package.json, package-lock.json or src/manifest.json differs from origin/main's (or the fetch fails); RELEASE_DRY_RUN=1 rehearses it (bumps and commits locally, pushes, publishes and submits nothing, needs no key, leaves RELEASE.md alone, then takes its own bump commit back with `git reset --keep`, and exits 1 without removing anything when HEAD is not exactly that commit)
just beta        # build main as pushed and publish it as a beta: start the CI beta workflow on main and watch its run (needs a logged-in gh); run it after a release PR merges to get the matching beta at once, as the nightly builds it a day later; the run publishes only when AMO approves within 15 minutes, else the next nightly publishes it; a failed run is started again, not rerun
just release_beta # CI only: the beta in src/manifest.json (stamp it first with tools/stamp_beta_manifest.ts): `release_beta_build` (hash the hosts, build), sign and wait for approval, then create the prerelease with the xpi; CI runs those as separate jobs and does not wait: it uploads with `sign_only unlisted_nowait`, and a fetch job (`tools/amo_signed.ts`) publishes the newest approved, unpublished version; never bumps or writes package.json; RELEASE_DRY_RUN=1 skips sign and release
just install-profile <dir>  # install into one Firefox profile directory
just build-config [dir]     # lint the user config (writes nothing Firefox reads; apply an edit with `config.reload`, see tools/build-config/README.md)
just check-user-config [dir]   # opt-in: fail on a which-key label that two different bindings of the user config share (default ~/.config/desertfox); `just test` skips it
just owner-test [worktree] [':set ...']... [--installed-host] [--empty-config]   # open a real Firefox window on the maintainer's desktop with the worktree's build, one window per worktree (see tools/owner_test/README.md); it runs the worktree's host on a scratch config unless `--installed-host`
just owner-test-reload [worktree]            # rebuild and reload that window in place
just owner-test-status [worktree]            # check that the window shows this worktree's build, not the beta, and which host and config it uses
just owner-test-close [worktree]             # close that window and delete its profile, private HOME and scratch config
```

Before any hands-on maintainer test, open the window with `just owner-test` (the `owner-test` skill) and give the maintainer exact steps and `:set` commands. Reload it with `just owner-test-reload` after each fix. Close it with `just owner-test-close` once the maintainer is done. Never launch Firefox for the maintainer any other way.

After `just build`, reload the add-on in Firefox. A rebuilt `dist/` under a loaded add-on runs old and new scripts together.

Reproduce a visual bug and record it, at 60 fps so flicker shows, before you ask the maintainer or build a fix.

`docs/keymap.md` is generated between its markers from `src/shared/keys/default_keymap.ts`. Edit it, then run `just docs-gen`. `just test` fails when the doc is stale.

`just test` gives each run its own `TMPDIR` under `/tmp/desertfox-test-run.*`, removes it at the end, and fails naming anything a test left in it. JS tests make scratch dirs with `make_tmp_dir` from `test/support/tmp_dir.ts`.

Name a test file by where it sits: `test/<folder>/<name>.test.ts`, or at `test/` root `<folder>_<topic>.test.ts` or `<src file stem>.test.ts`. `<folder>` is a directory name under `src/` or `tools/` (also `key` and `support` as subfolders). `test/tools_test_naming.test.ts` fails on any other test file. It lists the older misfits, which only shrink.

Run `just test` before every commit. `just test-all` runs `just test` and the full `just key-test` at once and needs labwc, Hyprland, dbus-daemon and python3. A PR does not need `just test-all`. `test/key/session.mjs` starts the nested session. It runs on demand only. Read [`test/key/README.md`](test/key/README.md) before you run it.

A PR needs a passing `just test` and the key test pieces of the areas it changes, on its final head. A PR that changes only `.css` files under `src/`, docs or help text needs `just test` and screenshots of the change, and no key test pieces, except `docs/search_engines.md` and `themes/NOTICE.md`. The build reads both, so a change to either one runs its key pieces. Take the screenshots from the `just owner-test` window, for example with `grim`. CSS inside a TypeScript style module, such as `src/shared/whichkey/style.ts`, and CSS under `test/` count as code, and so does any diff that mixes code with CSS. A CSS-only change that renames a selector or an animation, or changes a value that a key piece asserts, still runs that piece. The author picks those pieces (`KEY_TEST_PIECES`) and names them in the PR body, which also says that no full run was made. `just key-test-changed [base]` picks pieces from the diff. It is an optional tool, not a requirement, because it selects about 140 of 164 pieces on average. A piece that fails in a run and passes alone twice on the same head does not hold the PR: name its failure in the PR body. A failure that main also shows does not hold the PR. The full `just key-test` blocks no merge. It runs on the maintainer's word and once before a release (a version bump). A red full run goes to the maintainer. Run the serial reverse run (`KEY_TEST_ORDER=reverse KEY_TEST_DEADLINE_S=4500`) only when the shared test machinery changes: the harness, run, session, server or keyboard files in `test/key/`.

## Planning

`.plans/` holds the trackers for work in progress and `.logs/` holds evidence: check output, review notes, PR bodies. Git ignores both. At the end of a topic, move anything durable into the repo, then delete them. A status goes into the docs. A decision's reason goes beside the code it explains.

## Git

- Write commit messages as Conventional Commits, with a body that explains why.
- Work on a branch, never on `main`.
- Put worktrees in a `desertfox-worktrees/` folder beside the main checkout.
