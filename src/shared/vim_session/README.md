# vim_session

The vim session of one text box, with no page behind it. A host supplies the box. Behavior is in `docs/design/keys.md`, "Vim mode".
This folder imports only `src/shared`.

- `session.ts`: engine state, the box, and the path from a key to a landed edit. Register reads wait here. The host gives the hooks in `SessionDeps`. `save` and `saved` store it between keys.
- `direct_adapter.ts`: reads the box for the engine, lands one edit with `execCommand`, and walks the box's undo and redo.
- `vim_history.ts`: the undo history of one field, a list of the texts between commands, and the walk of the page's own history from one to the next. Open it for what one `u` takes.
- `payload.ts`: what a host keeps beside the text of a register (images, links), over its two hooks `capture` and `put`. Only such a host imports it.
- `yank_message.ts`: the `register_yank` message for what one key wrote, the same for every host.
- `own_edit.ts`: `as_own_edit` and `is_own_edit`, the flag that lets the mode's own edit past the block on typed characters.
- `key_loop.ts`: the key flow with no content script: the session's sink, then the `vim` keymap section, then engine keys. The command line page and the background use it.
- `vim_macro.ts`: the `vim.keys` macro step: its format, what a recording keeps, `q` and `@` in visual mode, and the replay. The `vim` bundle wires it to the session, and the recorder joins its steps.
- `vim_insert_record.ts`: what a macro keeps of an insert: the keys, or the text that a paste, an IME or an editor put in. The `text` bundle feeds it the page's events.
- `vim_insert_replay.ts`: runs one such key in the open insert, as an edit or a move of the caret.
- `vim_replay_undo.ts`: makes one entry of that history of all that a macro replay did in a field. The `vim` bundle tells it when a replay begins and ends.
- `command_keys.ts`: the table from the args of a `vim.*` command to engine keys.

A build for plain fields alone can define `__VIM_PLAIN_BOXES__` as true (`tools/build.mjs`), which leaves the parts for the other boxes out.

Options for a host whose editor is not a plain field. The behavior is in `docs/design/keys.md`, "Vim mode":

- `accept_changed_: true` in `SessionDeps`: an edit that lands with more or fewer blanks or line breaks between words stands, and the command goes on from the box. Any other is undone and refused.
- `payloads_: payload_port({ capture, put })` in `SessionDeps`: a register carries a payload beside its text.
- `writable_(text, in_block)` on a `TextBox`: the part of a text that can be typed into the box. What stays out is told through `show_toast_`, and the register keeps it.
- A refused edit in a box that has it is undone also without `accept_changed_`.
- `rich_: true` on a `TextBox`: its text has formats, so an undo that finds no way back puts the text from before the key back, not the wanted text. A plain box with `writable_` leaves it out.
- `form_` and `own_history_` on a `TextBox`: the markup, which tells a step that only formats, and whether the page's editor keeps a history of its own.
- `turn_` on a `TextBox`: grows with each edit in another box on the browser's shared undo history, so a walk that steps into one ends.
- `retype_(history, is_undo, walk)` on a `TextBox`: takes one `u` or `<C-r>` in place of the walk, which it tries first. `retype` of `vim_rich` types the text where the page's undo cannot lead to it.
- `refusal_` on a `TextBox`: the reason for an edit, an undo or a redo the box did not take, for the toast. `run_command` of `vim_rich` sets it.

Rule: never write the value with `.value =` or `setRangeText`. Both clear the page's undo stack.
