# Switching to DesertFox

This guide is for people who come from Tridactyl, Vimium, Vimium C, Surfingkeys, qutebrowser or plain Vim. Each tool has its own section with the keys that stay, the keys that move, what works differently, what DesertFox does not have and how to move a config.

The tables compare default keys only. The other tools' defaults were read from their source in December 2026 (see [Sources](#sources)). [keymap.md](keymap.md) lists every DesertFox default key. DesertFox runs in desktop Firefox 153 and later.

- [For everyone](#for-everyone)
- [Vim editing in text boxes](#vim-editing-in-text-boxes)
- [From Tridactyl](#from-tridactyl)
- [From Vimium](#from-vimium)
- [From Surfingkeys](#from-surfingkeys)
- [From qutebrowser](#from-qutebrowser)
- [From Vim](#from-vim)
- [Where the config lives](#where-the-config-lives)

## For everyone

### Keys that are the same

| Key | What it does |
| --- | --- |
| `j` `k` `h` `l` | Scroll |
| `gg` `G` | Top and bottom of the page |
| `f` | Label links and buttons, then type a label to click |
| `H` `L` | Back and forward (Surfingkeys uses `S` and `D`) |
| `gu` | Up one level in the address |
| `[[` `]]` | Previous and next page |
| `/` | Search the page (Tridactyl leaves `/` to Firefox's quick find) |
| `:` | Command line (released Vimium and Vimium C bind no `:`) |

### Keys that surprise on the first day

- `J` is the next tab and `K` is the previous tab. Vimium, Vimium C and Tridactyl have them the other way round, and qutebrowser has them the DesertFox way. `gt` and `gT` also go to the next and previous tab.
- `d`, `r`, `x` and `t` start a group of keys. Close a tab with `dd` or `xx`, reload with `rr` and open an address in a new tab with `tt`.
- `u` reopens what you closed last. It does not scroll up.
- `w` starts the workspace keys and `W` starts the window keys. `WW` opens an address in a new window. `wo` closes every other workspace, so do not use it to open a window.
- `<C-f>` finds text on the page. It does not page down.
- When a `/` search lands on a link, a button or anything else `f` can click, the `Enter` that ends the search clicks nothing. Press `Enter` again to click it, or `Shift+Enter` to open a link in a background tab. An element that only takes the focus, such as a whole panel, and text on a disabled button count as plain text.

To swap `J` and `K` back, put this in [`keymap.toml`](#where-the-config-lives):

```toml
[normal]
J = "tab.prev"
K = "tab.next"
```

### Also built in

- Item mode. Press `I` on a page with a list or a grid. `j` and `k` move from item to item, `h` and `l` move across a grid, and `Enter` opens the item. See the [item mode guide](item_mode.md).
- Keyboard drag and drop. `;gg` grabs an element and asks for the drop target. `;Gg` grabs one and moves it with `h` `j` `k` `l`.
- [Vim editing in text boxes](#vim-editing-in-text-boxes).
- A popup for the keys you forget. Press a key that starts a sequence, such as `g`, and wait. Press `<A-?>` for the top-level keys of the mode.
- A Practice page with 15 lessons. It reads your own keymap, so it stays right after you rebind.
- Workspaces. `wn` makes one, `ww` opens one, `w1` to `w9` switch by number and `wl` goes back. Each hides the tabs of the others.
- List mode. Press `T` for the tab list, then `Tab`. `Space` marks rows, `x` closes the marked tabs at once, `ga` groups them and `wm` moves them to a workspace.
- The optional [browser module](browser-module.md). Firefox blocks extensions on `about:` pages, the PDF viewer, Reader View and addons.mozilla.org, so plain keys do not work there without it. It is for Linux only, it installs with `sudo` and it is off until you turn it on.

## Vim editing in text boxes

Press `<A-n>` while you type in a text box. The box takes Vim commands and the text stays in the page's own box. `i`, `a` and `o` type again, `Escape` returns from that insert to normal mode, and a second `Escape` leaves the box. To start it with `Escape` too, run `:set vim_on_escape true`, or set it for one site in a [site rule](#where-the-config-lives).

- **Where it works.** Plain text fields, rich text boxes, Slate editors such as Discord's message box, Lexical, CodeMirror 5 and 6, Ace, Monaco and DesertFox's command line. With the browser module it also works in places such as the PDF viewer and other add-ons' panels.
- **What works.** Motions, counts, operators, text objects such as `iw`, `i"` and `ip`, registers, `"+y` and `"+p` for the clipboard, `.`, `u` and `<C-r>`, `v`, `V`, `<C-v>`, `R`, and macros with `q` and `@`.
- **What is missing.** There is no `:`, `/`, `gu`, `>>` or marks in a box. To indent, select with `V` and press `>`. The command line has no macros, visual block or indent.
- **Limits.** Draft.js editors are not supported. Google Docs is not supported or tested. An editor that runs its own Vim keeps its keys. Slate and Lexical support depends on internal names in those libraries and can break when they change. Password fields, and pages that refill a field after a delay, can still lose text on undo.

[keymap.md](keymap.md#vim) lists every key. To write in your own editor instead, press `<C-o>` while you type. That needs the Linux [native host](native-host.md#use-your-own-editor).

## From Tridactyl

### Keys that move

| Tridactyl | DesertFox | Note |
| --- | --- | --- |
| `J` `K` | `K` `J` | Previous and next tab are swapped |
| `d` | `dd` or `xx` | Close tab |
| `r` | `rr` | Reload |
| `x` | `xp` | Stop loading |
| `t` | `tt` or `O` | Open an address in a new tab |
| `O` | `ge` | Edit the current address |
| `T` | `gE` | Edit the current address, open in a new tab |
| `w` | `WW` | Open an address in a new window |
| `p` | `pp` | Open the clipboard |
| `b` | `T` | Pick a tab from a list |
| `B` | `T` | Tabs of every window need `:set completion_all_windows true`. In DesertFox `B` opens a bookmark in a new tab |
| `a` `A` | `ba` `bA` | Add a bookmark |
| `g^` | `g0` | First tab |
| `zz` | `z=` | Reset zoom. In DesertFox `zz` centers the focus |
| `g?` | none | In DesertFox `g?` opens help |
| `gI` | `;i` | Hint the inputs |
| `<C-i>` in a text field | `<C-o>` in a text field | Edit in your own editor (needs the native host) |
| `/` (Firefox quick find) | `/` `?` `n` `N` `*` `#` | DesertFox's own page search. Tridactyl's `:find` has no default key |
| `W` | `Ww` | Edit the current address, open in a new window |
| `<C-f>` `<C-b>` | none | Full page down and up. In DesertFox `<C-f>` finds text |
| `<A-p>` | `tp` | Pin tab |
| `<C-6>` | `gl` | Last used tab |
| `s` `S` | `s` or `S`, then an engine letter | Web search. You give each engine its letter in [`[search_keys]`](#where-the-config-lives) |

### Keys that stay the same

`j` `k` `h` `l`, `gg` `G`, `$` `^`, `<C-d>` `<C-u>`, `H` `L`, `<C-o>` `<C-i>` (jump list), `f` `F`, `o`, `yy` `ys` `yc` `ym` `yo` `yt`, `gh` `gH`, `P`, `D`, `gx0` `gx$`, `<<` `>>`, `u` `U`, `R`, `gi`, `gt` `gT`, `g0` `g$`, `ga`, `gr`, `gu` `gU`, `]]` `[[`, `]c` `[c`, `<C-a>` `<C-x>`, `M`, `m` and `` ` ``, `.`, `zi` `zo` `zm` `zr` `zI` `zO`, `<A-m>`, `<F1>`, `<C-v>` and `<S-Escape>`.

### Hint flags become keys

In Tridactyl a hint variant is a flag on the `hint` command. In DesertFox it is a key under `;`, and the popup lists them when you press `;` and wait.

| Tridactyl | DesertFox |
| --- | --- |
| `F`, `;b` (`hint -b`) | `F` |
| `;y` (`hint -y`) | `;yl` |
| `;p` (`hint -p`) | `;yt` |
| `;I` (`hint -I`) | `;I` |
| `;k` (`hint -k`) | `;x`, then a letter for which elements |
| `;s` (`hint -s`) | `;d`, then a letter for which elements |
| `;w` (`hint -w`) | `Wh` |
| `;;` (`hint -;`) | `;f`, then a letter for which elements |
| `gF` (`hint -qb`) | `;r`, then a letter |

Tridactyl's `;g` rapid hints are `;r` and a letter here.

`;r`, `;B`, `;n`, `;d`, `;o`, `;h`, `;f`, `;x`, `;2`, `;c`, `;g`, `;G` and `;:` are modifiers. Each one changes what the hint does, and the next letter picks which elements get labels. In that order they mean: stay open, background tab, new window, download, inspect, hover, focus, delete, double-click, context menu, grab and drop, grab and move, and edit in the command line.

Some `;` keys that you know do something else:

| Key | In DesertFox |
| --- | --- |
| `;s` | Swipe a carousel or slider |
| `;t` | Click text |
| `;v` | Start caret mode at the text you pick |
| `;i` | Hint the inputs |
| `;h` | Hover |
| `;b` | Click a button |
| `gF` | Focus the top page |
| `;a` | Click any element (Tridactyl: save as) |
| `;S` | Screenshot an element (Tridactyl: save an image) |
| `;m` | Play or pause media (Tridactyl: Google Lens) |
| `;d` | Download, then a letter (Tridactyl: open in a discarded tab) |
| `;o` | Inspect, then a letter (Tridactyl: open in this tab) |
| `;r` | Stay open, then a letter (Tridactyl: read aloud) |
| `;g` | Grab, then a letter (Tridactyl: the prefix of its rapid hints, such as `;gb`) |

### What works differently

- Keys live in `keymap.toml` and settings in `settings.toml`. A misspelled command or setting is an error that names the file and the key, and a TOML syntax error also gives the line and column.
- `v` puts a caret in the page. `V` starts a selection at once.
- Page search has default keys. `[h` and `]h` step through headings.
- A key popup is built in.
- Hints reach inside frames from other sites, such as sign-in boxes and embeds. See [compatibility.md](compatibility.md).
- `<C-i>` in Tridactyl opens an external editor. DesertFox also [edits in the box itself](#vim-editing-in-text-boxes).

### What DesertFox does not have

- `:js` and `:jsb`. Your own commands are snippets: JavaScript files from your own config folder, or an import you accept.
- `:exclaim`, `:nativeopen` and hints that run a shell command (`hint -W`, so no `;v` for mpv). The native host takes a fixed set of requests and has no shell.
- `:bind`, `:source` and a `tridactylrc`.
- `:guiset` and other changes to Firefox's own interface.
- View source (`gf`), the QR code (`yq`) and reading text aloud (`;r`).
- `<C-e>` and `<C-y>` line scrolling, and a default `ZZ`.
- A native host for macOS and Windows. The DesertFox host is Linux only.

### Moving your config

No import tool exists. Move it by hand:

1. Each `bind` line becomes one line in `keymap.toml` under the mode's section. `bind J tabnext` becomes `J = "tab.next"` under `[normal]`. The command line on `:` completes command names.
2. Each `set` line becomes a line in `settings.toml`, or a `:set` in the browser. Setting names differ. The settings page (`,s`) lists them all.
3. Each `seturl` and `bindurl` line becomes a site rule:

   ```toml
   [[site_rules]]
   site = "*://github.com/*"
   bind = { Q = "tab.duplicate" }
   ```

4. `searchurls` entries go in `search_engines.toml`.
5. Rewrite each `js` binding as a snippet, or drop it.

## From Vimium

### Keys that stay the same

`j` `k` `h` `l`, `gg` `G`, `R`, `yy`, `P`, `gi`, `[[` `]]`, `gu` `gU`, `i`, `v`, `f`, `F`, `gF`, `/` `n` `N`, `o` `O`, `T`, `B`, `ge` `gE`, `H` `L`, `gt` `gT`, `<<` `>>`, `g0` `g$`, `<A-m>`, `zi` `zo`, `m` and `` ` ``.

### Keys that move

| Vimium | DesertFox | Note |
| --- | --- | --- |
| `J` `K` | `K` `J` | Previous and next tab are swapped |
| `d` `u` | `<C-d>` `<C-u>` | Half a page down and up |
| `x` | `xx` or `dd` | Close tab |
| `X` | `u` | Reopen a closed tab |
| `r` | `rr` | Reload |
| `t` | `tt` | New tab. DesertFox asks for an address |
| `yt` | `td` | Duplicate tab. In DesertFox `yt` copies the page title |
| `W` | `WD` | Move the tab to a new window |
| `^` | `gl` | Last used tab. In DesertFox `^` scrolls to the left edge |
| `p` | `pp` | Open the clipboard |
| `b` | `bb` | Open a bookmark |
| `<a-p>` | `tp` | Pin tab |
| `<a-f>` | `;r`, then a letter | Click several links in a row |
| `yf` | `;yl` | Copy a link address |
| `gf` | `;ff` | Focus a frame. You pick it by its label and do not cycle |
| `V` | `V`, then `V` again | Vimium's `V` is visual line mode. DesertFox's `V` selects characters first |
| `zH` `zL` | `^` `$` | Scroll to the left and right edge |
| `z0` | `z=` | Reset zoom |
| `?` | `g?` | Help. In DesertFox `?` searches backward |
| `gs` | none | View source |
| `<c-e>` `<c-y>` | none | Scroll down and up by a step. `j` and `k` scroll |

### What works differently

- `:` opens a command line with completion that takes flags and values.
- The config is in files, with settings per site as well as keys per site.
- `o` completes bookmarks and history, `T` lists tabs and `bb` bookmarks. `,,` searches all of them in one list.
- Macros, registers (`"ayy`), `.`, containers, tab sessions, tab groups and media keys are built in.
- Text boxes take [Vim editing](#vim-editing-in-text-boxes).

### What DesertFox does not have

- Chrome and Edge support. DesertFox runs in desktop Firefox only.
- `map` lines on an options page. Keys live in `keymap.toml`, which you can edit on the settings page.

### Vimium C

Vimium C has most of Vimium's defaults, so the tables above are the place to start. It binds no `:`, and its `W` moves the tab to the next window. It also differs on a few other defaults, such as `zi` and `zo`, which it does not bind. Vimium C's command options on a `map` line are not built in. Look for a flag on the DesertFox command instead.

### Moving your config

No import tool exists. Each `map <key> <command>` line becomes one line in `keymap.toml` under `[normal]`, so `map J nextTab` becomes `J = "tab.next"`. Each `unmap <key>` becomes `<key> = ""`. Custom search engines go in `search_engines.toml`. Excluded sites and pass keys become site rules:

```toml
[[site_rules]]
site = "*://mail.example.org/*"
pass = "j k"    # give these keys to the page; use off = true for every key
```

## From Surfingkeys

Surfingkeys binds many keys differently from the other tools here, so expect to relearn more.

### Keys that stay the same

`j` `k` `h` `l`, `0` `$`, `gg` `G`, `f`, `gi`, `T`, `yy`, `/`, `n` `N`, `.`, `:`, `[[` `]]`, `gu` `gU`, `<<` `>>`, `gx0` `gx$`, `zi` `zo` and `<A-m>`.

### Keys that move

| Surfingkeys | DesertFox | Note |
| --- | --- | --- |
| `e` or `u`, `d` | `<C-u>` `<C-d>` | Half a page up and down. In DesertFox `u` reopens what you closed |
| `B` `F` | none | Back and forward in tab history. In DesertFox `B` opens a bookmark and `F` opens a link in a background tab. `gl` is the last used tab |
| `'` | `go` | Jump to a saved page. In DesertFox `'` jumps to a mark on the page |
| `gp` | `ga` | Go to the tab that plays sound. In DesertFox `gp` goes to the other split pane |
| `ys` | none | Copy the page source. In DesertFox `ys` copies a short address |
| `yY` | `yT` | Copy the addresses of all tabs. Surfingkeys `yT` duplicates a tab in the background |
| `U` `P` | none | No default full-page keys. In DesertFox `U` reopens a closed window |
| `E` `R` | `K` `J` | Tab to the left and to the right |
| `S` `D` | `H` `L` | Back and forward. In DesertFox `S` starts the search keys |
| `gT` `gt` | none | First and last used tab. In DesertFox they are the previous and next tab |
| `<Ctrl-6>` | `gl` | Last used tab |
| `x` | `xx` or `dd` | Close tab |
| `gxx` | `do` | Close all other tabs |
| `X` | `u` | Reopen a closed tab |
| `W` | `Wa` or `WD` | Move the tab to a window you pick, or to a new one |
| `r` | `rr` | Reload |
| `t` | `O` or `tt` | Open an address in a new tab |
| `go` | `o` | Open an address in this tab. In DesertFox `go` opens a quickmark |
| `on` | `tt` | New tab |
| `b` | `bb` | Open a bookmark |
| `yt` | `td` | Duplicate tab. In DesertFox `yt` copies the page title |
| `yl` | `yt` | Copy the page title. In DesertFox `yl` copies the links in view |
| `gf` | `F` | Open a link in a background tab |
| `cf` | `;r`, then a letter | Open several links |
| `ya` | `;yl` | Copy a link address |
| `yv` | `;yt` | Copy the text of an element |
| `i` | `;i` | Hint the inputs |
| `q` | `;b` or `;a` | Click a button, or any element. In DesertFox `q` records a macro |
| `I`, `<Ctrl-i>` | `<C-o>` in a text field | Edit in your own editor (needs the native host) |
| `w` | `;ff` | Focus a frame |
| `;w` | `gF` | Focus the top page |
| `zr` | `z=` | Reset zoom |
| `<Alt-p>` | `tp` | Pin tab |
| `m` | `M` | Save the page under a key. In DesertFox `m` marks a place on the page |
| `;u` | `gE` | Edit the current address, open in a new tab |
| `;e` | `,s` | Settings |
| `?` | `g?` | Help |
| `<Alt-s>` | toolbar popup | Disable DesertFox on this site |
| `<Alt-i>` | `<S-Escape>` | Pass every key to the page, and `<S-Escape>` comes back |
| `p` | `<C-v>` | Pass keys to the page for a moment. `<C-v>` passes one key |
| `ga`, `gd` and the other page keys (Chrome build only) | `,fa`, `,fd` and the other `,f` keys | Open the browser's own pages. Without the native host they copy the address |

### What works differently

- The config is TOML and is checked. It is not a JavaScript file.
- The popup and the help page are built from the same command definitions, so a rebind shows up in both.
- Vim editing happens [in the page's own box](#vim-editing-in-text-boxes), not in an editor opened over the page.
- Keyboard drag is built in.
- Macros and registers are built in.

### What DesertFox does not have

- A JavaScript settings file. `mapkey` with a function becomes a snippet, and a snippet is a separate file.
- The editor that opens over the page, with its `:` commands.
- Markdown preview, proxy switching, translation and LLM chat.
- Chrome and Safari support. DesertFox runs in desktop Firefox only.

### Moving your config

No import tool exists. A `map(new, old)` line becomes a `keymap.toml` line that binds the new key to the DesertFox command for the old one. A `mapkey` with a function becomes a snippet. `settings.*` lines become `settings.toml` lines where a matching setting exists. `addSearchAlias` lines go in `search_engines.toml`. A rule that keeps only a few keys on a site looks like this:

```toml
[[site_rules]]
site = "*://docs.example.org/*"
only = "f G"
```

## From qutebrowser

qutebrowser is a whole browser, and DesertFox is an add-on inside Firefox. Many keys are close. The limits differ.

### Keys that stay the same

`j` `k` `h` `l`, `gg` `G`, `<Ctrl-D>` `<Ctrl-U>`, `H` `L`, `J` `K` (the same way round), `f` `F`, `D`, `gi`, `o` `O`, `R`, `u` `U`, `i`, `v`, `/` `?` `n` `N`, `:`, `yy` `yt` `ym`, `pp`, `q` and `@`, `.`, `'`, `g0` `g$`, `[[` `]]`, `gu`, `<Ctrl-A>` `<Ctrl-X>`, `T` and `<Alt-m>`.

### Keys that move

| qutebrowser | DesertFox | Note |
| --- | --- | --- |
| `wo` | `WW` | Open an address in a new window. **In DesertFox `wo` closes every other workspace** |
| `wO` | `Ww` | Edit the current address, open in a new window |
| `wf` | `Wh` | Open a link in a new window |
| `d` | `dd` or `xx` | Close tab |
| `co` | `do` | Close all other tabs |
| `r` | `rr` | Reload |
| `<Ctrl-s>` | `xp` | Stop loading |
| `go` `gO` | `ge` `gE` | Edit the current address |
| `;b` | `F` | Open a link in a background tab, as qutebrowser's `F` does by default |
| `V` | `V`, then `V` again | qutebrowser's `V` selects lines. DesertFox's `V` selects characters first |
| `;y` | `;yl` | Copy a link address |
| `;i` `;I` | `;I` | Open an image |
| `;h` | `;h`, then a letter | Hover |
| `;d` | `;d`, then a letter | Download |
| `;r` | `;r`, then a letter | Several links in a row |
| `;t` | `;i` | Hint the inputs |
| `m` | `M` | Save a quickmark. In DesertFox `m` sets a mark |
| `b` `B` | `go` `gn` | Open a quickmark, here or in a new tab |
| `M` | `ba` | Add a bookmark |
| `gb` `gB` | `bb` `B` | Open a bookmark, here or in a new tab |
| `` ` `` | `m` | Set a mark. `'` jumps in both |
| `gt` | `T` | Pick a tab from a list. In DesertFox `gt` is the next tab |
| `ga` | `tt` | New tab. In DesertFox `ga` goes to the tab that plays sound |
| `gC` | `td` | Duplicate tab |
| `gm` | `tm` | Move tab |
| `gK` `gJ` | `<<` `>>` | Move the tab left and right |
| `Pp` | `P` | Open the clipboard in a new tab |
| `wp` | `pw` | Open the clipboard in a new window |
| `gD` | `WD` | Move the tab to a new window |
| `<Ctrl-^>` | `gl` | Last used tab |
| `g^` | `g0` | First tab |
| `tl` `th` | none | Forward and back in a new tab. In DesertFox `tl` is the last used tab |
| `wl` | none | Forward in a new window. In DesertFox `wl` switches to the previous workspace |
| `+` `-` `=` | `zi` `zo` `z=` | Zoom |
| `gU` | none | DesertFox `gU` goes to the site root |
| `<Ctrl-p>` | `tp` | Pin tab |
| `<Ctrl-V>` | `<S-Escape>` | Pass every key to the page. In DesertFox `<C-v>` passes one key |
| `<Ctrl-E>` in a text field | `<C-o>` in a text field | Edit in your own editor (needs the native host) |
| `wi` | `;o`, then a letter | Developer tools. DesertFox opens the inspector on the element you pick |
| `ss`, `sk` | `:set`, `keymap.toml` | Change a setting, bind a key |
| `Sb`, `Sh` | `bb`, `,,` | Bookmarks and history |
| `<Ctrl-F>` `<Ctrl-B>` | none | Full page down and up. In DesertFox `<C-f>` finds text |
| `gf`, `ZZ` | none | View source and quit |

### What works differently

- Firefox extensions run beside DesertFox, such as uBlock Origin, a password manager and Dark Reader. Sync and containers are Firefox's own.
- Firefox blocks extensions on `about:` pages, the PDF viewer, Reader View and addons.mozilla.org. Without the [browser module](browser-module.md), plain keys do not work there, though a few `Alt` chords such as `<A-j>` and `<A-k>` (next and previous tab) do. With it, most keys work there.
- Item mode and keyboard drag are built in.
- Text boxes take [Vim editing](#vim-editing-in-text-boxes) as well as an external editor.

### What DesertFox does not have

- `config.py`. The config is TOML and holds no code.
- Its `tsh` family of keys that turn JavaScript, images and cookies on or off per site.
- Userscripts, `:spawn` and `:jseval`. Your own commands are snippets. On Linux, the [`desertfox` shell command](../README.md#-the-desertfox-shell-command) lets a script run a list of allowed commands from outside.
- Full control of the browser's own interface. The browser module adds a status bar and keys for toolbars, tabs, menus and the downloads panel, on Linux only.

### Moving your config

No import tool exists. Each `config.bind('<key>', '<command>')` line becomes a `keymap.toml` line with the matching DesertFox command. Each `c.<setting> = <value>` line becomes a `settings.toml` line where a matching setting exists. `c.url.searchengines` goes in `search_engines.toml`, with `%s` where qutebrowser has `{}`. Quickmarks go in `quickmarks.toml`, where each has a key of one letter or digit, not a name. A setting with a URL pattern becomes a site rule, for the settings that can be set per site:

```toml
[[site_rules]]
site = "*://example.com/*"
vim_on_escape = true
```

## From Vim

DesertFox is modal and has counts, registers, marks, macros and `.`. On a page there is no text to edit, so many keys mean something else. In a text box, [Vim editing](#vim-editing-in-text-boxes) behaves much closer to Vim.

### Keys on a page

| Key | In Vim | On a page in DesertFox |
| --- | --- | --- |
| `j` `k` `h` `l` | Move the cursor | Scroll |
| `gg` `G` | First and last line | Top and bottom |
| `0` `^` `$` | Line start and end | Scroll to the left and right edge |
| `<C-d>` `<C-u>` | Half a page | Half a page |
| `<C-f>` `<C-b>` | A full page | `<C-f>` finds text, `<C-b>` has no default |
| `/` `?` `n` `N` `*` `#` | Search | Search the page |
| `<C-o>` `<C-i>` | Jump list | Jump list |
| `m` `'` `` ` `` | Marks | Marks |
| `q` `@` | Macros | Macros |
| `.` | Repeat the change | Repeat the last command or typed text |
| `u` `<C-r>` | Undo, redo | Reopen what you closed, close it again |
| `yy` | Yank the line | Copy the page address |
| `p` | Put | Starts the page keys. `pp` opens the clipboard |
| `o` `O` | Open a line | Open an address, here or in a new tab |
| `J` `K` | Join, help | Next and previous tab |
| `gi` | Insert where you left | Focus a text box |
| `zt` `zz` `zb` | Place the cursor line | Place the focused element |
| `v` `V` | Visual by character or line | `v` puts a caret in the page. `V` starts a selection by character, and `V` again selects lines |
| `:` | Ex commands | DesertFox's own commands, with completion |

### What works differently

- Modes are tied to the page. `i` passes keys to the page and `Escape` comes back. `<S-Escape>` passes every key to the page, `Escape` included, until you press it again. `<A-o>` still runs one command.
- Registers work before a command, so `"ayy` copies the page address into register `a`, `"ay` in visual mode copies the selection into it and `"app` opens it.
- To copy text from a page, press `v` for a caret, move with Vim motions, press `v` again to select, then `y`.

### What DesertFox does not have

- Ex commands. There are no ranges, `:s` or vimscript.
- In text boxes, `:`, `/`, `gu`, `>>` and marks.

### Moving your config

A `vimrc` does not carry over. Rebind keys in `keymap.toml`, under `[normal]` for pages and `[vim]` for text boxes.

## Where the config lives

Change settings with `:set` or on the settings page (`,s`), rebind keys there, edit the TOML files in its files editor, or import a zip. With the Linux [native host](native-host.md#keep-your-config-in-files), the files can live in `~/.config/desertfox/`, and `,r` applies an edit.

| File | Holds |
| --- | --- |
| `keymap.toml` | Keys, by mode. `""` removes a default |
| `settings.toml` | Settings and `[[site_rules]]` |
| `search_engines.toml` | Search engines |
| `quickmarks.toml` | Quickmarks |

A search engine with its own key, so that `sa` searches it and `Sa` searches it in a new tab:

```toml
# search_engines.toml
arch = { url = "https://wiki.archlinux.org/index.php?search=%s", label = "Arch Linux wiki" }

# keymap.toml
[search_keys]
a = "arch"
```

[site_rows.md](site_rows.md#write-your-own-rule) says more about site rules.

## Sources

Default keys of the other tools, read on 2026-12-29:

- Tridactyl: [src/lib/config.ts](https://github.com/tridactyl/tridactyl/blob/master/src/lib/config.ts).
- Vimium 2.4.2: [background_scripts/commands.js](https://github.com/philc/vimium/blob/v2.4.2/background_scripts/commands.js).
- Vimium C: [background/key_mappings.ts](https://github.com/gdh1995/vimium-c/blob/master/background/key_mappings.ts), for `:`, `W` and zoom and find keys only.
- Surfingkeys: [default.js](https://github.com/brookhong/Surfingkeys/blob/master/src/content_scripts/common/default.js), [normal.js](https://github.com/brookhong/Surfingkeys/blob/master/src/content_scripts/common/normal.js) and, for its features, the [README](https://github.com/brookhong/Surfingkeys/blob/master/README.md).
- qutebrowser: [qutebrowser/config/configdata.yml](https://github.com/qutebrowser/qutebrowser/blob/main/qutebrowser/config/configdata.yml).

Built-in keyboard drag comes from the [README comparison](../README.md#-how-it-compares).
