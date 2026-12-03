# shared/whichkey

The pure parts of the which-key panel. The `whichkey` bundle in `src/content/whichkey/` and the browser module's which-key bundle (`browser_module/sources/whichkey.js`) draw with them.

Behavior is in `docs/design/interfaces_pages.md`, section "Which-key files for the which-key panel".

- `render.ts`: the panel's element tree in a given document, text only.
- `style.ts`: the panel's structure sheet (`STYLE`): place, rows, clipping and the corner shapes. The look is in `src/ui_styles/<name>/panels.css`. Pure text with no imports.
- `layout.ts`: the column count and the title fit. Pure, with no imports.
- `timer.ts`: starts the panel after a pause in a half-typed sequence.
- `rows.ts`: the rows of a panel from a keymap tree: labels, display order and the title chain. The background reads it for `list_keys`.

Rules across files:

- `style.ts` and `layout.ts` import nothing, so DesertBird can vendor both.
- No file here reads a page global, because `browser_module/sources/whichkey.js` bundles them into chrome code.
