# vim_virtual

The `vim_virtual` bundle (`vim_virtual.js`): vim mode in an email or a number input, which has no caret API. Behavior is in `docs/design/keys.md`, section "Vim mode".
The bundle keeps a virtual caret: a caret and a selection per field that the bundle keeps and draws, because Firefox lets a script neither read nor place its own there.

- `main.ts`: sets `window.desertfox_virtual` for the `vim` bundle, routes the events of an insert of the session to `box.ts` and hides the browser's caret by `field_caret`.
- `box.ts`: the kept caret and the box the `vim` bundle edits through: one value write per edit, the history, the typing of an insert and the `change` at the end.
- `draw.ts`: draws the kept caret or selection in a popover host, over any modal dialog, measured with a hidden mirror of the text.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".
