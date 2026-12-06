# ui_styles

Look sheets, one folder per `ui_style` name. The list is `src/shared/ui_style_names.ts`. Code keeps the structure of a surface. A style holds the look.

- `neovim/`: the look DesertFox had before Reticle. `panels.css` styles the in-page panels and the item box. `cmdline.css` styles the command line page.
- `reticle/`: the Reticle look, with `panels.css`, `cmdline.css`, `pages.css` and its `fonts/`.
- `terminal/`: a tmux look with `panels.css`, `cmdline.css` and `pages.css`, in system monospace faces.
- `modern/`: rounded floating cards with `panels.css`, `cmdline.css`, `pages.css` and its `fonts/` (Geist). Its command line opens at the center.

Rules:

- A style holds `panels.css` and `cmdline.css`. `pages.css` is optional. A page of a style with none links the Reticle layer. The popup always links Reticle's.
- The background stores `panels.css` in the theme record. Every panel draws it after its structure sheet and before the theme and user sheets.
- The command line page links `cmdline.css` by the stored name.
- Every arm of every `panels.css` selector starts with `:where(...)`. The surface class adds no weight, so a `style.css` rule that names the same inner classes wins by order.
- `panels.css` targets only the classes in `test/ui_styles_contract.test.ts` and declares no `--desertfox-<role>` token.
- A bundled face is listed in `src/shared/ui_style_fonts.ts`. `panels.css` names its private family first, then an installed copy, then a system face, and declares no font rule.
- Every style declares `--primary` and `--label-text` on `.desertfox-hints`. The active hint label swaps them inline.

Add a style:

1. Make `src/ui_styles/<name>/` with `panels.css` and `cmdline.css`.
   Add `pages.css` for its own page look, and `fonts/` with an OFL text per font. Link fonts by the relative path `fonts/`.
2. Add the name to `UI_STYLE_NAMES` in `src/shared/ui_style_names.ts`, and to `UI_STYLES_WITH_PAGES` if it has a `pages.css`.
   Edit the copy of the list in `browser_module/sources/whichkey.js` too, then run `just browser-module` and `just settings-defaults`.
3. Run `just test`. `test/ui_styles_contract.test.ts` checks the file set, the `:where()` scoping, the class contract and the size limits.
   `test/shared_ui_style.test.ts` checks the name list against the folders.

- Behavior is in `docs/design/interfaces_pages.md` and `docs/design/config.md`.
