# vim

The `vim` bundle (`vim.js`): vim mode in a textarea or an input. Behavior is in `docs/design/keys.md`.
The key grammar is the engine in `src/shared/vim_edit/`.

- `main.ts`: registers the handler of each `vim.*` command and the mode's sink. Maps a command's args to the engine's keys.
- `session.ts`: the engine state, the box it works on and the path from a key to a landed edit.
- `direct_adapter.ts`: reads the box for the engine and lands one edit with `execCommand`.
- `typed_text.ts`: the block on typed characters, and `as_own_edit`, which lets the mode's own edit past it.

Rules across files:

- Never write the value with `.value =` or `setRangeText`. Both clear the page's undo stack.
- Behavior and the load of the bundle are in `docs/design/keys.md`, section "Vim mode".
