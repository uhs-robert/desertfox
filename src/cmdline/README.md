# cmdline

The command line: press `:` and a bar opens at the bottom, the top or the center. Type a command, press Enter, it runs.

- `host.ts`: the `cmdline` bundle (`cmdline.js`): mounts the page in an iframe at its place, holds early keys and sends the parsed command to the background. In a subframe or panel it is a remote end.
- `style.ts`: the page's structure sheet (`CMDLINE_STYLE`): layout per place, rows and icon masks. The look is in `ui_styles/<name>/cmdline.css`. Pure text, so DesertBird can vendor it.
- `cmdline.html`: the page in the iframe. `tools/build.mjs` puts `CMDLINE_STYLE` in at the `<!--cmdline-style-->` marker.
- `page.ts`: the page (`cmdline_page.js`), in the iframe or top-level in the browser module's panel: its own matcher over the stored keymap, and Enter parses the line with `parse_command_line`.
- `session.ts`: the text, the inline message, the completion list, the history walk and list mode, apart from the DOM. Pure.
- `list_kinds.ts`: what list mode knows about each kind of row (name, keymap mode, verb commands, target args). A new kind registers here, and `session.ts` holds no per-kind logic.
- Completion: what the list offers is in `src/shared/completion/` (see its README), because the omnibox in the background builds the same rows.
- `keys_panel.ts`: the keys panel of list mode, a lazy chunk (`cmdline_keys.js`): `?` shows the row kind's keys, a held prefix shows the keys that follow it. Draws with `src/shared/whichkey/`.
- `keys_loader.ts`: adds the chunk's script tag on first use and keeps what the page wants shown until it arrives.
- `chunk_loader.ts`: the loader both lazy chunks use: adds the script tag on first read, tells the page when it lands or fails.
- `setting_completion_loader.ts`, `setting_completion_chunk.ts`, `setting_completion_types.ts`: the lazy chunk of setting rows (`cmdline_settings.js`) and its loader.
- `finder_loader.ts`, `finder_chunk.ts`, `finder_types.ts`: the lazy chunk of finder (`,,`) ranking (`cmdline_finder.js`) and its loader.
- `keys_panel_types.ts`: the hand-off between the page and the chunk: the global's name and the shapes both read.
- `list.ts`: draws the list rows as a window that follows the selection.
- `status.ts`: the labels and the security state of the status widgets (`status_widgets`). Pure.
- `key_input.ts`: one key token to an effect, or to text when no key is bound. A step that `waits` (the session's `waits_for_rows`) comes back as a hold with the steps left. Pure.
- `wheel.ts`: turns wheel events into whole list rows. Trackpad pixel deltas add up until they pass one row, and a mouse notch moves 3 rows.
- `history_cursor.ts`: Up and Down over the history with the draft kept. Pure.
- `protocol.ts`: the message shapes between the host and the page. Only `ready` and `start` use the page's window.

The detail of the host, the page, the list and the keys is in "Command line files for the command line page" in `docs/design/interfaces_cmdline.md`.
