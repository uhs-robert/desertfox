# Notes and sources for the comparison table

These notes belong to the table under [How it compares](../README.md#-how-it-compares) in the README. [Sources](#sources) says where each claim comes from and when it was read. [Switching to DesertFox](switching.md) has the key tables.

## Vim editing of text boxes

Surfingkeys opens the text in a built-in Vim editor (Ace), or in Neovim, and writes it back when you save. That editor has `:` commands, which DesertFox's text boxes do not. Tridactyl and qutebrowser open an external editor, as DesertFox does with `<C-o>`. Vimium and Vimium C document no Vim editing of text boxes.

## Item mode

None of the five documents a command that steps through a page's list items, comments or sections. The closest keys are the `n` and `N` keys of Vimium and Surfingkeys for find matches, Tridactyl's `hint -c` to hint chosen elements, and qutebrowser's caret moves by block of text. This comes from reading each project's docs and command source, not from running each one. See the [item mode guide](item_mode.md).

## Page search

Tridactyl has its own `:find` and `:findnext`, but binds no key to them by default, so `/` opens Firefox's quick find.

## Script size

The last row of the README table shows size, not page speed. The sizes are as shipped. DesertFox, Vimium C and Surfingkeys are minified, and Vimium and Tridactyl are not. DesertFox defers loading hint and caret code to first use.

## Sources

Read in November 2026: each project's documentation, source code and shipped add-on. Script sizes, containers and text editing were read again on 25 December 2026. Tridactyl's page search was read on 29 December 2026.

- Vimium: [README](https://github.com/philc/vimium/blob/master/README.md) and its [command list](https://github.com/philc/vimium/blob/master/background_scripts/all_commands.js).
- Vimium C: [README](https://github.com/gdh1995/vimium-c/blob/master/README.md), its [command descriptions](https://github.com/gdh1995/vimium-c/blob/master/i18n/en/help_dialog.json) and the 2.13.3 add-on.
- Surfingkeys: [README](https://github.com/brookhong/Surfingkeys/blob/master/README.md), its [API](https://github.com/brookhong/Surfingkeys/blob/master/docs/API.md), its [default keys](https://github.com/brookhong/Surfingkeys/blob/master/src/content_scripts/common/default.js) and the 1.19.5 add-on from addons.mozilla.org.
- Tridactyl: [command source](https://github.com/tridactyl/tridactyl/blob/master/src/excmds.ts) (`bindurl`, `seturl`, `exclaim`, `editor`, `find`), [default config](https://github.com/tridactyl/tridactyl/blob/master/src/lib/config.ts) and [README](https://github.com/tridactyl/tridactyl/blob/master/readme.md) (find mode).
- qutebrowser: [command reference](https://github.com/qutebrowser/qutebrowser/blob/main/doc/help/commands.asciidoc).
- Speed, coverage and drag checks: [performance comparison](../tools/measure/rivals/README.md).
