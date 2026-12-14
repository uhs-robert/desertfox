# vim_virtual

The `vim_virtual` bundle (`vim_virtual.js`): vim mode in an email or a number input, which has no caret API. Behavior is in `docs/design/keys.md`, section "Vim mode".
The bundle keeps a virtual caret: a caret and a selection per field that the bundle keeps and draws, because Firefox lets a script neither read nor place its own there.

- `main.ts`: sets `window.desertfox_virtual` for the `vim` bundle, owns the typing in an insert of the session and hides the browser's caret by the `field_caret` message.
- `box.ts`: the kept caret and the box the `vim` bundle edits through. Each edit is one value write with `beforeinput` and `input`, and the history and the `change` at the end live here.
- `draw.ts`: draws the kept caret or selection over the field, measured with a hidden mirror of the field's text.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in text fields".
