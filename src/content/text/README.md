# text

The `text` bundle (`text.js`): records the text typed in one insert session and types it back for `.`. It also records the insert keys of a vim session for a macro.
The background injects it on the first input event in a text field, and `vim.start` loads it.

Behavior is in `docs/design/interfaces_caret_search_marks.md`, section "Text files for the text bundle".

- `main.ts`: registers `text.input`, `text.flush`, `text.settle`, `text.insert` and `register.paste`, and gives the page's events to `vim_insert_record.ts` in `src/shared/vim_session/`.
- `recorder.ts`: the session: takes the field's text, and records what an edit put in. Pure.

Rules across files:

- `window.desertfox_insert` is the `vim` bundle's word on the insert of its session. While one is open, a macro gets its keys and the typed text goes to `.` alone.
- `../main.ts` keeps two hooks that must not wait for this bundle: the `beforeinput` listener and the flush.
- `main.ts` and the `editor` bundle call `is_secret_field`, and the `editor` bundle and the hint keys call `type_at_caret` in `field_writer.ts`. Both live in `../lib/`.
- The text for `.` goes to `storage.session` only, never `storage.local`.
