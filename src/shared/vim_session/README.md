# vim_session

The vim session of one text box, with no page behind it. A host supplies the box. Behavior is in `docs/design/keys.md`, "Vim mode".
This folder imports only `src/shared`.

- `session.ts`: engine state, the box, and the path from a key to a landed edit. Register reads wait here. The host gives the hooks in `SessionDeps`. `save` and `saved` store it between keys.
- `direct_adapter.ts`: reads the box for the engine, lands one edit with `execCommand`, and walks the box's undo and redo.
- `own_edit.ts`: `as_own_edit` and `is_own_edit`, the flag that lets the mode's own edit past the block on typed characters.
- `key_loop.ts`: the key flow with no content script: the session's sink, then the `vim` keymap section, then engine keys. The command line page and the background use it.
- `command_keys.ts`: the table from the args of a `vim.*` command to engine keys.

Rule: never write the value with `.value =` or `setRangeText`. Both clear the page's undo stack.
