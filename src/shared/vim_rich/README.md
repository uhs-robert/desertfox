# vim_rich

The contenteditable box of vim mode, shared so a host other than a web page can run it. Behavior is in `docs/design/keys.md`, section "Vim mode".
The measured Firefox behavior is in `docs/firefox-behavior.md`, "Edits and undo in contenteditable boxes".

- `box.ts`: the box the `vim` bundle edits through: flat text, selection, caret scroll and edit commands (`execCommand`, Ctrl+Z or Ctrl+Y `keydown` for undo). `cuts_of` picks what an edit replaces.
- `edit_order.ts`: the order in which the boxes of a page were edited, which says whose the next undo step is. Open it for a `u` that is refused or lands in another box.
- `retype.ts`: `u` and `<C-r>` by typing the older or newer text, for a box below edits that no undo takes out. Only DesertFox's `vim_rich` bundle imports it.
- `text.ts`: the flat text of one editing host, the map between a flat boundary and a DOM point, and `writable_text`. The caret bundle's `text_model.ts` is another model: it drops editable text.

Rules across files:

- Read no page global. Every function takes the host document's `window` as its first argument, because the caller may run in a window other than the global one.
- Never write the DOM (a scroll position is no part of it). Each edit is the page's own editing command, so a framework that owns the DOM stays in step.
- Never build or write HTML, which could bring inert text of the page to life. DesertBird runs this code on mail with browser privileges.
- Never write the placeholder of an image or a chip (U+FFFC). The text model holds it, so a register can hold it too.

For a host with a box of its own in place of `create_rich_box`:

- `run_command` reads `value`, the selection, `stale_` and `edge_at_` of the box, and calls its `setSelectionRange`.
- Return the point of `edge_at_` as `build_rich_text` gives it: `J` reads its `block`.
- Every line of `build_rich_text` has a point. It leaves out the line feed that ends a `pre` before another block, so do not take that one out again.
- Keep the text model until the DOM changes. `run_command` asks for every point before its first edit.
- `run_command` writes `refusal_` on the box, the reason when it refuses a join or gives one up, or an undo step that is another box's.
- It also writes `sure_steps_`, the browser's undo steps that surely take back the joins it made. The session reads it at each step, so hand it the live value.
- It writes `landed_cuts_` too, the cuts of the last command. The session's undo reads it (see the design, "Vim mode").
- `edit_order.ts` holds one order for its whole script, so feed it the boxes of one window only.
- A host with several boxes calls its `before_edit` and `after_edit` for each `beforeinput` and `input` event. Without them no step is ever refused.
- Set `writable_: writable_text` on the box, and on each box that shares its registers, such as a subject line.
- Set `rich_: true` on the box too, but not on a plain box that shares its registers.
