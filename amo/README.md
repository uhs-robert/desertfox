# amo

What the addons.mozilla.org listing needs from this repository. `just release` submits every stable version to it, and `just sign_listed` is the manual and recovery entry.

- `metadata.json`: the listing fields in the shape of the AMO add-on API (v5), passed to `web-ext sign --amo-metadata`. Name, summary (at most 250 characters), description, categories, homepage, support URL, the version license (`MPL-2.0`), a neutral release notes line and the notes for Mozilla's reviewers. The release notes line is a placeholder: `just release` converts the text of `RELEASE.md` to plain text (`tools/amo_notes.mjs`) and writes it into a temporary copy of this file for the submit, so the committed line never changes. A manual `just sign_listed` with no kept notes submits the placeholder. The category slugs `tabs` and `appearance` come from `GET /api/v5/addons/categories/` (Firefox, extension). The reviewer notes (at most 3000 characters, checked by `release_listed_lint`) carry the permission reasons and the answers about user snippets and the native host, so keep them true when a permission, a request or the host changes. The API ignores a field it does not know, so check `support_url` on the listing page after the first submit.
- `icon.png`: the 128 px listing icon, rendered from `src/icons/desertfox.svg` by `tools/render_promo.sh`. The manifest icon is an SVG, and the API takes a PNG for the listing icon.

Two things are not part of the version submit. `tools/amo_listing.ts` keeps them in line with the repository after each submit:

- The privacy policy: the text of `docs/privacy.md`, sent as it is. AMO drops Markdown headings, so they show as plain lines. It reads the live source and writes only when it differs.
- The previews: `amo/previews.json` is the one list of the stills, in order, each with its caption. The files are in `docs/images` (1280x800 PNG). Not `demo.gif`: previews are static images. The tool reads the live previews and replaces them only when the count, the ordered captions or the image sizes differ. It uploads the new set, sets each caption and position and waits until AMO reports the image size of every new preview (AMO resizes in a background task). Only then does it delete the old previews it read at the start, so the listing never shows none. A failure before the deletes removes the new previews again and leaves the old set. Each step loads its own input, so a missing image fails the previews step and the privacy policy step still runs.

The listing icon (`icon.png`) is still set by hand.

The source archive for the submit comes from `just source_archive`. Its `BUILD.md` is the root `BUILD.md` of this repository.

## Order of a submission

`just release` runs steps 1 to 5 on a clean release branch with the release text under "# Next release" in `RELEASE.md`. Only stable (three-number) versions go to the listing. Betas (four numbers) stay unlisted and self-hosted.

1. Before anything changes, it checks that `RELEASE.md` is non-empty and has an intro paragraph, the text before the first heading under `# Next release` (`tools/amo_notes.mjs` fails on a missing intro or on intro plus link over 3000 characters, the limit the AMO API answers with: its docs state none; the full notes have no cap), that `amo/metadata.json` lints and that the source archive builds within AMO's 200 MB limit. An intro over the cap stops the run here, before anything is public. Shorten the intro until the check passes.
2. It bumps the version (`just release` raises the last number, `just release minor` the middle one and resets the last to 0, so 1.0.3 becomes 1.1.0; any other argument is refused before anything else runs), stamps and hashes the hosts, builds, runs `web-ext lint` on `dist/`, and commits and pushes the bump.
3. It publishes the GitHub release with the hosts, the module tar and the whole `RELEASE.md` text as the body. The add-on's install command points at this release, so it comes before the submit.
4. It submits the listed version (`release_submit_listed`): stamp, build, source archive, then the AMO notes (the intro plus a link to this GitHub release) in a temporary metadata copy. Last, it resets `RELEASE.md`. The reset waits for the submit on purpose: after a failed submit the text is still in `RELEASE.md` and in `release-assets/release-notes-<version>.md`.
5. After the submit and the reset, it syncs the listing (`release_sync_listing`: privacy policy and previews, with the local AMO key). The submit is done and cannot be undone, so a failed sync does not fail the release. It prints the step that failed and the command to run again, `just amo_listing`. `just sign_listed` runs the same sync after its submit.
6. Mozilla reviews the version, which takes days or weeks. The edits of step 5 need no approval. No unlisted xpi is signed for a stable version and nothing is installed locally: install the approved version from AMO.
7. After approval, the `attach-listed` workflow (`.github/workflows/attach-listed.yml`, nightly and on demand, `tools/attach_listed.ts`) adds the approved xpi to the GitHub release. It reads AMO anonymously and holds no AMO key. For each stable release from v1.0.3 up that lacks `desertfox-<version>.xpi`, it reads the version detail (404 means still in review, so it does nothing and exits 0), downloads the file, checks that its sha256 equals the hash AMO gives and that its manifest has the add-on id, the version and no `update_url`, and uploads it without `--clobber`. A hash or manifest mismatch uploads nothing for that version and fails the run. Other releases still attach. v1.0.2 has no xpi by decision.
8. Point the README at the listing.

## Dry run

`RELEASE_DRY_RUN=1 just release` (or `... just release minor`) rehearses the flow. It still bumps the version and commits the bump locally (undo with `git reset --hard HEAD~1`), and it builds, lints and makes the source archive. It pushes nothing, creates no GitHub release, submits nothing to AMO, needs no AMO key and leaves `RELEASE.md` alone.

## Recovery

AMO signs a version number once, so never run `just release` (with any argument) again after it bumped: it bumps a second version. Find the failed step and resume from it.

- The push or the GitHub release failed: the bump is committed or local, and nothing is on AMO. Fix the cause, then `just release_commit_push`, `just release_publish <version> "" release-assets/release-notes-<version>.md`, `just sign_listed` and `just release_notes_reset <version>`.
- The submit failed after the GitHub release: open the AMO developer hub first. If it lists the version, the number is burned. Open the version page and check that it has the source archive: the upload creates the version first and attaches the archive in a later request. If the archive is missing, upload `release-assets/desertfox-<version>-source.zip` there by hand, because a reviewer cannot rebuild without it. Then run `just release_notes_reset <version>`. If it does not, fix the cause and run `just sign_listed`, which takes the notes kept in `release-assets/` for the version in `src/manifest.json`, then `just release_notes_reset <version>`.
- Mozilla rejects the version: the number stays burned, and `just release` already reset `RELEASE.md`. Put the notes back before the next run: open `release-assets/release-notes-<version>.md`, copy its text without the `# DesertFox <version>` title line, and paste it under `# Next release` in `RELEASE.md`, above or merged with anything written since. Fix the cause, then run `just release` (or `just release minor`) for the next version.
- The listing sync failed or stopped half way: run `just amo_listing`. Each step compares with the live listing first, so it is safe to run again, and a half-replaced set of previews ends as exactly the wanted set. It reads the AMO key from rbw like `just release`.
- The nightly attach failed on a hash or manifest mismatch: the run is red and nothing was uploaded. Look at the version page on AMO, then start the workflow again (`gh workflow run attach-listed.yml`). To attach by hand, download the xpi from the version page, check that its manifest has no `update_url`, then `gh release upload v<version> desertfox-<version>.xpi` (no `--clobber`).
- `just release_notes_reset <version>` leaves `RELEASE.md` alone when it changed since the release took its text, and says so.

The AMO key stays in unexported shell variables, as in `just release`. `just sign_listed` and `just amo_listing` refuse to run in CI.
