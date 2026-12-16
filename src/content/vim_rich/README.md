# vim_rich

The `vim_rich` bundle (`vim_rich.js`): vim mode in a contenteditable box, such as a chat page's message field. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in contenteditable boxes".

- `main.ts`: sets `window.desertfox_rich` for the `vim` bundle and answers `vim_rich.ready`, the call that loads this bundle.
- `box.ts`: the box the `vim` bundle edits through: the flat text, the selection in flat indexes, and the edit commands (`execCommand`, and a Ctrl+Z or Ctrl+Y `keydown` for undo and redo). An edit over several rows that keeps the row count lands one row at a time, last row first. It also gives the DOM point of a flat index, so `vim_block` can draw a block.
- `text.ts`: the flat text of one editing host and the map between a flat boundary and a DOM point. It is not the caret bundle's `text_model.ts`, which drops editable text and merges empty lines.

Rules across files:

- Import nothing from the `vim` bundle: `vim/main.ts` reads this bundle through the window property, and the shapes on both sides match by their types.
- Never write the DOM. Each edit is the page's own editing command, so a framework that owns the DOM stays in step.
