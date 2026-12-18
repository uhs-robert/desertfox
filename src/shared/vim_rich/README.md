# vim_rich

The contenteditable box of vim mode, shared so a host other than a web page can run it. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in contenteditable boxes".

- `box.ts`: the box the `vim` bundle edits through: flat text, selection and edit commands (`execCommand`, a Ctrl+Z or Ctrl+Y `keydown` for undo). Edits over rows land row by row.
- `text.ts`: the flat text of one editing host and the map between a flat boundary and a DOM point. It is not the caret bundle's `text_model.ts`, which drops editable text and merges empty lines.

Rules across files:

- Read no page global. Every function takes the host document's `window` as its first argument, because the caller may run in a window other than the global one.
- Never write the DOM. Each edit is the page's own editing command, so a framework that owns the DOM stays in step.
