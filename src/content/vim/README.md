# vim

The `vim` bundle (`vim.js`): vim mode in a textarea or an input. Behavior is in `docs/design/keys.md`.
The key grammar is the engine in `src/shared/vim_edit/`.

- `main.ts`: registers the handler of each `vim.*` command and the mode's sink. Maps a command's args to the engine's keys.
- `session.ts`: the engine state, the box it works on and the path from a key to a landed edit. Register reads wait here.
- `direct_adapter.ts`: reads the box for the engine, lands one edit with `execCommand`, and walks the page's undo and redo.
- `registers.ts`: reads and writes the register store by message.
- `typed_text.ts`: the block on typed characters, and `as_own_edit`, which lets the mode's own edit past it.

An email or a number input has no caret API. For one, `main.ts` takes the box and the edit command from the `vim_virtual` bundle (`window.desertfox_virtual`), and `vim.start` loads that bundle first.
Block visual mode (Ctrl-V) works the same way through the `vim_block` bundle (`window.desertfox_block`), loaded as `docs/design/bundles.md` says.
A contenteditable box has no `selectionStart` at all. It works the same way through the `vim_rich` bundle (`window.desertfox_rich`).
A code editor that keeps its own text works through the `vim_editor` bundle (`window.desertfox_editor`), which `main.ts` picks by the editor root around the field.

Rules across files:

- Never write the value with `.value =` or `setRangeText`. Both clear the page's undo stack. The `vim_virtual` bundle is the one exception, because its fields have no other way in.
- Edits in a contenteditable box go through the page's editing commands only.
- Behavior, the register store and the load of the bundle are in `docs/design/keys.md`, section "Vim mode".
