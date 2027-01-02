# 🦊 DesertFox

<p align="center"><img src="./src/icons/desertfox.svg" height="128" alt="DesertFox logo"/></p>

<hr/>

<p align="center">
  <a href="https://github.com/uhs-robert/desertfox/stargazers"><img src="https://img.shields.io/github/stars/uhs-robert/desertfox?style=for-the-badge&logo=github&colorA=3b2416&colorB=e0b97a" alt="Stars"/></a>
  <a href="https://github.com/uhs-robert/desertfox/issues"><img src="https://img.shields.io/github/issues/uhs-robert/desertfox?style=for-the-badge&logo=github&colorA=3b2416&colorB=c8664a" alt="Issues"/></a>
  <a href="https://github.com/uhs-robert/desertfox/graphs/contributors"><img src="https://img.shields.io/github/contributors/uhs-robert/desertfox?style=for-the-badge&logo=github&colorA=3b2416&colorB=d9822b" alt="Contributors"/></a>
  <a href="https://github.com/uhs-robert/desertfox/forks"><img src="https://img.shields.io/github/forks/uhs-robert/desertfox?style=for-the-badge&logo=github&colorA=3b2416&colorB=8a6a9e" alt="Forks"/></a>
</p>

<p align="center"><i>Desert the mouse. Browse the web with your keyboard. The keys teach themselves.</i></p>
<p align="center"><img src="./docs/images/demo.gif" width="800" alt="A project board worked from the keyboard in DesertFox. f and g open the board, ;Gg and a grab the card “Fix the slow login page”, l moves it to Doing and Enter drops it. f and h open the card to edit it, Esc starts Vim's normal mode, ciw changes slow to broken, Esc twice leaves the box, and f and g save the card."/></p>
<p align="center"><b>Vim keys for Firefox:</b> link hints, command line, Vim editing in text boxes, drag and drop, and a popup that shows what every key does.</p>

## 🦊 What it is

DesertFox puts Vim keys in Firefox. Press `f` and a short label appears next to every link and button. Type the label to click it. Press `j` and `k` to scroll, `/` to search the page, and `:` to run any command by name, with completion.

If you know Vim, you already know DesertFox. Modes, `hjkl`, `gg` and `G`, `yy`, counts, registers, marks, macros and `.` work as you expect. And if you don't know Vim, [the first day needs only five keys to get started](#-try-it). If you're coming from another keyboard tool for the browser, see [Switching to DesertFox](docs/switching.md).

**The keys teach themselves.** Press a key that starts a longer sequence, such as `g` (the "Go" command), and wait. A which-key popup (a popup that lists which keys can follow next and what each one does) opens after a short pause. Press `<A-?>` from almost any mode to open it and see every keybind for that mode. A Quick Start page opens when you first install DesertFox, and a Practice page has 15 short lessons that teach you how to use it. Press `g?` to open the help page to see every key and edit your settings.

<p align="center"><img src="./docs/images/which-key.gif" width="800" alt="On a project board, g is pressed, and after a short pause the which-key popup lists the keys that can follow, such as u for Parent URL. u then goes up from the board to the project's overview page."/></p>

**Edit text with Vim keys.** Press `<A-n>` in a text box to activate vim text editing such as: `ciw`, `.`, macros, visual block and the rest. The text stays in the page's own box. [How it works](#-edit-text-with-vim-keys).

**Drag and drop from the keyboard.** Press `;Gg`, type the label on a slider or a card, and move it with `h` `j` `k` `l`. Press `;gg` to pick an element and then pick the place to drop it.

<p align="center"><img src="./docs/images/drag.gif" width="800" alt="On a project board, ;Gg labels the cards and a grabs “Fix the slow login page”. l moves it from To do to Doing, and Enter drops it there."/></p>

**Walk a page one item at a time.** Press `I` on a page with a list or a grid, such as search results. `j` and `k` move to the next and previous item, and `h` and `l` move across a grid. `Enter` opens the item's link and `Escape` goes back to normal mode. Press `v` to mark several items and `Ctrl+Enter` to open them all in background tabs. [Item mode guide](docs/item_mode.md).

<p align="center"><img src="./docs/images/item_brave_images.gif" width="800" alt="Brave image results for desertfox in item mode. l twice, j and then h move a box from picture to picture across the grid."/></p>

<p align="center"><img src="./docs/images/item_ddg.gif" width="800" alt="DuckDuckGo results for can foxes climb trees in item mode. j twice moves to the second result, v starts marking, j twice more marks three results, and Ctrl+Enter opens all three in new tabs."/></p>

## 🏆 Why DesertFox

- **It stays light on every page.** The script on each page is small, and the heavy parts load on first use.
- **It is always ready.** A page gets its keys within milliseconds of starting to load.
- **It grows with you.** Day 1 requires just a few keys to get started. Macros, per-site rules and your own commands can wait until you want them. See [Features](#-features).
- **It is safe by design.** DesertFox never runs the keys, commands or config lines you type as code, and its optional helper program takes a fixed set of requests. It has no account, telemetry or analytics ([privacy policy](docs/privacy.md)).
- **It is tested with real key presses.** A test suite presses real keys in a real Firefox and checks daily for issues in Firefox Beta.
- **It checks what you give it.** A typo is always an error with a message.

## 🔍 How it compares

**🙎 You don't have to pick which features to give up.** Tridactyl has containers, a command line, and a config file, but no popup that shows you the keys. Surfingkeys has the popup, but no macros. qutebrowser has both, but you leave Firefox and your add-ons behind. DesertFox gives you all of it without compromise.

**💁 You also get what none of the others have:**

- **Drag and drop** from the keyboard.
- **Vim text editing** right inside the page's own text boxes with modes and macros.
- **[Item mode](docs/item_mode.md)** to step through grids, posts and search results.
- **Ready-made keys** for specific sites.

| Feature                                                                            | DesertFox                | Vimium    | Vimium C      | Surfingkeys                                     | Tridactyl                          | qutebrowser (a whole browser, not an extension) |
| ---------------------------------------------------------------------------------- | ------------------------ | --------- | ------------- | ----------------------------------------------- | ---------------------------------- | ----------------------------------------------- |
| Hints with modifiers                                                               | ✅                       | 🟡        | ✅            | ✅                                              | ✅                                 | ✅                                              |
| Hint filters                                                                       | ✅                       | 🟡        | ✅            | ✅                                              | ✅                                 | ✅                                              |
| Built-in keyboard drag (`;Gg`, `;gg`)                                              | ✅                       | ❌        | ❌            | ❌                                              | ❌                                 | ❌                                              |
| Vim editing of text boxes                                                          | ✅ in the page's own box | ❌        | ❌            | 🟡 in an editor it opens over the page          | 🟡 in an external editor           | 🟡 in an external editor                        |
| Step through a page's items with `j` and `k` (item mode)                           | ✅                       | ❌        | ❌            | ❌                                              | ❌                                 | ❌                                              |
| [Built-in key integrations for specific sites](docs/compatibility.md)              | ✅                       | ❌        | ❌            | ❌                                              | ❌                                 | ❌                                              |
| [Works in frames from other sites (sign-in popups, embeds)](docs/compatibility.md) | ✅                       | 🟡        | 🟡            | 🟡                                              | ❌                                 | not checked                                     |
| Hints for open menus and tooltips on very large pages                              | ✅                       | ✅        | 🟡 skips them | not checked                                     | ✅                                 | ✅                                              |
| Key popup (which-key)                                                              | ✅                       | ❌        | ❌            | ✅                                              | ❌                                 | ✅                                              |
| Generated help                                                                     | ✅                       | 🟡        | 🟡            | ✅                                              | ✅                                 | ✅                                              |
| Command line with completion                                                       | ✅                       | 🟡        | 🟡            | 🟡                                              | ✅                                 | ✅                                              |
| Caret mode                                                                         | ✅                       | 🟡        | 🟡            | ✅                                              | ❌                                 | ✅                                              |
| Visual mode                                                                        | ✅                       | ✅        | ✅            | ✅                                              | 🟡                                 | ✅                                              |
| Page search                                                                        | ✅                       | ✅        | ✅            | ✅                                              | 🟡 own `:find`, unbound by default | ✅                                              |
| Macros                                                                             | ✅                       | ❌        | ❌            | ❌                                              | ❌                                 | ✅                                              |
| Per-site keys and settings                                                         | ✅                       | keys only | 🟡            | keys and settings                               | ✅                                 | ✅                                              |
| Containers                                                                         | ✅                       | ❌        | 🟡            | 🟡                                              | ✅                                 | ❌                                              |
| Config file                                                                        | ✅                       | ❌        | ❌            | 🟡                                              | ✅                                 | ✅                                              |
| Helper program outside the browser                                                 | optional, fixed requests | ❌        | ❌            | optional, runs Neovim and reads a settings file | optional, runs shell commands      | n/a                                             |
| Works with other Firefox add-ons                                                   | ✅                       | ✅        | ✅            | ✅                                              | ✅                                 | ❌                                              |
| Script loaded on every page and frame                                              | 28 KB                    | 254 KB    | 94 KB         | 162 KB                                          | 1.5 MB (top page only)             | n/a                                             |

✅ yes · ❌ no · 🟡 partial

<details>
<summary><b>📚 Sources</b></summary>

Read in November 2026: each project's documentation, source code and shipped add-on. Script sizes, containers and text editing were read again on 25 December 2026. Tridactyl's page search was read on 29 December 2026.

- Vimium: [README](https://github.com/philc/vimium/blob/master/README.md) and its [command list](https://github.com/philc/vimium/blob/master/background_scripts/all_commands.js).
- Vimium C: [README](https://github.com/gdh1995/vimium-c/blob/master/README.md), its [command descriptions](https://github.com/gdh1995/vimium-c/blob/master/i18n/en/help_dialog.json) and the 2.13.3 add-on.
- Surfingkeys: [README](https://github.com/brookhong/Surfingkeys/blob/master/README.md), its [API](https://github.com/brookhong/Surfingkeys/blob/master/docs/API.md), its [default keys](https://github.com/brookhong/Surfingkeys/blob/master/src/content_scripts/common/default.js) and the 1.19.5 add-on from addons.mozilla.org.
- Tridactyl: [command source](https://github.com/tridactyl/tridactyl/blob/master/src/excmds.ts) (`bindurl`, `seturl`, `exclaim`, `editor`, `find`), [default config](https://github.com/tridactyl/tridactyl/blob/master/src/lib/config.ts) and [README](https://github.com/tridactyl/tridactyl/blob/master/readme.md) (find mode).
- qutebrowser: [command reference](https://github.com/qutebrowser/qutebrowser/blob/main/doc/help/commands.asciidoc).

</details>

<details>
<summary><b>🧭 Where another tool fits better</b></summary>

- **You use Chrome, Edge or Safari:** Vimium, Vimium C or Surfingkeys. DesertFox runs on desktop Firefox only.
- **You want to control the whole browser from the keyboard:** qutebrowser is built for that, but you give up Firefox add-ons. On Linux, DesertFox's optional [browser module](#browser-module-optionallinux-only) gives you nearly the same control inside Firefox, and you keep your password manager, Dark Reader and everything else.
- **You want to run shell commands from the browser:** Tridactyl. DesertFox chooses not to, so a bad page or config can't use it to run programs on your computer.
- **You only want link hints and scrolling:** Vimium has fewer keys to learn, but you learn them from its help page, and on some sites, such as Google Maps, [they don't work](docs/compatibility.md). DesertFox shows you the keys as you go.

</details>

<a id="switching-from-tridactyl-vimium-or-vim"></a>

### 🔀 Switching from another keyboard tool

[Switching to DesertFox](docs/switching.md) has key tables for Tridactyl, Vimium, Surfingkeys, qutebrowser and Vim.

## 📦 Install

DesertFox runs in Firefox 153 and later on desktop. The optional native host and browser module are Linux only.

> [!NOTE]
> **On Firefox 161 and later:** Turn on the local files switch for DesertFox. Without it, no DesertFox key works on `file:///` pages.
>
> Open `about:addons`, select DesertFox and find the switch for local files in its permissions.

### From addons.mozilla.org

Open the [DesertFox listing](https://addons.mozilla.org/en-US/firefox/addon/465571e2162d4af9894a/) and select `Add to Firefox`. Firefox will update the add-on itself.

### Beta

For all the latest features and bug fixes, a beta build is built nightly from `main`, signed by Mozilla, and updates itself. You may experience some bugs if you opt-in to the beta but you will also get the latest features without having to wait for the next stable release.

<details>
<summary><b>📦 Install the Beta</b></summary>

You only have to do this once and then you'll receive automatic beta updates.

1. Open the [latest beta](https://github.com/uhs-robert/desertfox/releases?q=prerelease%3Atrue) release
2. Open the `desertfox-<version>.xpi` file under Assets in Firefox.
3. Firefox will ask you to confirm the permissions, then adds the add-on. If Firefox asks for a restart, restart it.

</details>

<details>
<summary><b>🚮 Uninstall the Beta / Going back to Stable</b></summary>

#### Removing the beta

1. In DesertFox, open Settings and go to "Advanced: back up and restore".
2. Press `Export settings`. If you use snippets or saved sessions, press `Export snippets` and `Export sessions` too.
3. In `about:addons`, remove DesertFox.
4. Install it again from addons.mozilla.org.
5. Go back to "Advanced: back up and restore". If you exported snippets, import them first, because your keys may use them: press `Import a zip`, pick the snippets zip, tick `Accept` for each snippet you want and press `Import`. Then import the settings zip the same way: check the list and press `Import`. Use `Import sessions` for the sessions.

Marks, registers, recorded macros and workspaces have no export, so they are lost. If you use the native host, run `:native.install` and press `Allow it`. You do not need to run the command again. If you use the browser module, the shell command or automatic native host updates, turn their settings on again.

</details>

### Native host (optional/Linux only)

The native host connects DesertFox to the rest of your computer. Firefox keeps extensions inside the browser, so they cannot open your editor, read your config files or take commands from a terminal.

With this small Linux helper, DesertFox can:

- **Open your own editor:** press `<C-o>` while you type in a text field to edit the text there.
- **Read your config from files:** keep it in `~/.config/desertfox/`, and run `:config.reload` after you edit one.
- **Open Firefox's own pages with a key:** `,fs` opens the settings, `,fa` the add-ons, `,fd` the downloads, etc.
- **Take commands from a terminal, script, or AI agent:** see [The desertfox shell command](#-the-desertfox-shell-command).

<details>
<summary><b>📦 Install the native host</b></summary>

1. Run `:native.install` in DesertFox.
2. Press `Allow it` and confirm the permission in Firefox.
3. Copy the command on the page and run it in a terminal.
4. _Optional: press `Install and keep the native host updated` to get host updates automatically._
5. To use your own editor, name it in `~/.config/desertfox/editor.toml`. For Neovim in kitty:

   ```toml
   argv = ["kitty", "nvim", "{file}"]
   ```

</details>

<details>
<summary><b>🚮 Uninstall the native host</b></summary>

1. Run this in a terminal:

   ```sh
   rm -f ~/.mozilla/native-messaging-hosts/desert{fox,bird}_{host,bridge}.json
   rm -f "${XDG_DATA_HOME:-$HOME/.local/share}"/desertfox/{desertfox-host,desertfox-bridge,desertfox,update.lock}
   [ -L ~/.local/bin/desertfox ] && rm ~/.local/bin/desertfox
   ```

2. Restart Firefox.

Your config in `~/.config/desertfox/` stays. If you use DesertBird in Thunderbird, this removes its native host too.

</details>

To set up your editor, keep your config in files or update it, see [the native host guide](docs/native-host.md).

### Browser module (optional/Linux only)

The browser module makes your keys work everywhere in Firefox, not only on web pages. Firefox blocks extensions on its own pages, so without the module a key like `J` does nothing on the settings page, in a PDF or on addons.mozilla.org.

With the browser module, you can:

- **Use your keys on locked pages and add-ons:** switch tabs, scroll, search and follow hints on `about:` pages, in PDFs, in Reader View and on addons.mozilla.org.
- **Press Firefox's own buttons:** `;C` labels the toolbars, tabs, menus, dialogs, add-ons, and the downloads panel. Type a label to press that button.
- **Walk Firefox's own lists:** `j` and `k` move through the sidebar, vertical tabs, menus, the Library, DevTools trees and the print dialog.
- **Work in splits:** `en` opens a split, `eu` closes it, and `e<` and `e>` resize it. `<A-h>`, `<A-j>`, `<A-k>` and `<A-l>` move between the page, the other pane, the sidebar and DevTools.
- **See your mode in a status bar:** a Vim-like bar replaces the mode badge, and a colored edge marks the part of Firefox that has the focus.

> [!NOTE]
> It needs `sudo`, because it installs into the Firefox folder.

<details>
<summary><b>📦 Install the browser module</b></summary>

1. Run `:browser_module.install` in DesertFox.
2. Copy the command on the page and run it in a terminal.
3. In `about:config`, set `desertfox.browser_module.enabled` to `true`. If it does not exist, create it as a Boolean.
4. Run `:set browser_module true` in DesertFox.
5. Restart Firefox.

</details>

<details>
<summary><b>🚮 Uninstall the browser module</b></summary>

1. Run `:browser_module.install` in DesertFox and copy the command.
2. Paste it in a terminal, but do not run it yet. Add `--uninstall` after `bash install.sh`, before the last quote.
3. Run the command.
4. Restart Firefox.

</details>

To update it or fix a problem, see [the browser module guide](docs/browser-module.md).

### From source

Run `npm ci && npm run build` in a clone (Node 24 or later), then open `about:debugging#/runtime/this-firefox`, choose `Load Temporary Add-on…` and pick `dist/manifest.json`. Firefox removes it when it restarts.

## 🚀 Try it

After you install DesertFox, the Quick Start page opens. It teaches basic usage with the actual keys from your keymap configuration.

You can also access the Practice page from the help sidebar for the full course: it has 15 short lessons. Think of it as your vim tutor!

The first day only needs five keys: `j` and `k` to scroll, `f` to click, `:` for the command line and `g?` for help. As a bonus, press `<A-?>` to see every top-level key from almost any mode to continue learning.

Some privileged pages, such as an `about:` page or the PDF viewer, block DesertFox keys. You can [install the browser module on Linux](#browser-module-optionallinux-only) to bypass those restrictions. For those who do not install it, you can press `<A-j>` or `<A-k>` to switch to the next or previous tab.

## ✨ Features

- Click anything with `f`, and scroll, search, select text and drag without the mouse.
- Edit text boxes with [built-in Vim text editing](#-edit-text-with-vim-keys), or in your own editor.
- Run any command by name with `:`, with completion for every flag and value.
- Manage tabs, bookmarks, history, containers and tab sessions.
- Walk a page's lists and grids one item at a time with `I`, `j` and `k`. [Item mode guide](docs/item_mode.md).
- Repeat yourself with `.`, macros, registers and marks.
- Control video and audio from the keyboard.
- Set keys and settings per site, and keep your config in files.

Open a group for the details. [docs/keymap.md](docs/keymap.md) lists every default key.

<details>
<summary><b>🖱️ Move and click</b></summary>

- Click anything: press `f`, then type the short label next to a link, button, input or image. `F` opens a link in a background tab.
- Narrow the labels by link text: press `/` in hint mode and type part of the text.
- Do more with a label: the `;` keys copy a link, a picture, an element's text, its CSS selector or its HTML, download a file, hover, double-click, open the context menu (Firefox's own menu needs the browser module, and without it only menus a page draws itself open), focus, inspect in DevTools, or focus a frame.
- Drag and drop: `;Gg` grabs an element and moves it with `h` `j` `k` `l`, `;gg` grabs one and drops it on a target you pick, and `;s` swipes a carousel.
- Scroll with `j` and `k`, jump with `gg` and `G`, and go back and forward with `H` and `L`.
- Jump between headings with `sh`, and to the next or previous page with `]]` and `[[`. On a page that loads more as you scroll, `]]` loads more when the page shows at least three stacked items and has no next-page control: it clicks a load-more button below the list, or scrolls to the end of a list that fills the page.

</details>

<details>
<summary><b>🔍 Find, select and copy</b></summary>

- Search the page: `/` finds text as you type, with regular expressions, and `n` and `N` move between matches. In normal and item mode, `Enter` then clicks the link, button or anything else `f` can click that the match is in, and `Shift+Enter` opens a link in a background tab. Text in a box that `f` can click as a whole, such as a card, clicks the box, and a ring shows it first. An element that only takes the focus, such as a whole panel, and text on a disabled button count as plain text.
- Select text without the mouse: `v` puts a caret in the page and `V` starts a selection, both with Vim motions.
- Copy the page address with `yy`, or every link on the page with `yL`. Tracking parameters are dropped from copied addresses.
- Keep text in registers: `"ayy` copies the page address into register `a`, `"ay` in visual mode copies the selection into it, and `"app` opens it.

</details>

<details>
<summary><b>🗂️ Tabs and windows</b></summary>

- Switch, move, pin, mute, close and reopen tabs. `T` lists your tabs and filters as you type.
- Group tabs: `w1` to `w9` switch workspaces and hide the tabs of the others, and the `tg` keys name, color and collapse Firefox's tab groups.
- Find anything: `,,` searches open tabs, bookmarks, history, quickmarks and closed tabs in one list.
- Save and reopen sets of tabs: `ts` saves the window as a named session and `tS` opens one.
- Free memory: unload tabs you are not using and load them again later.
- Reopen a page in a Firefox container, with keys you bind to your own containers.

</details>

<details>
<summary><b>⌨️ Commands and search</b></summary>

- Run commands by name: `:` opens a line that completes commands, flags, tabs, bookmarks, history and search engines.
- Open a page or search with `o`, or in a new tab with `O`.
- Search the web: bind a key to any search engine. An engine can read the page you are on, for example to search inside the current GitHub repository.
- Open Firefox's own pages, such as settings, add-ons and downloads, with the `,f` keys. They need the native host or the browser module (see [Install](#-install)). Without either, DesertFox copies the address for you to paste.
- Open bookmarks, add them and file them in folders from the keyboard.

</details>

<details>
<summary><b>🔁 Repeat and remember</b></summary>

- Repeat the last command or typed text with `.`.
- Record a macro with `q` and a letter, and replay it with `@`, on a page or in a text box.
- Mark a place on a page with `m` and return with `'`. A capital letter marks a page you can jump to from any tab.
- Save a page under one key with `M`, and open it with `go` or `gn`.

</details>

<details>
<summary><b>🎬 Media</b></summary>

- Play, pause, seek, change speed and volume, toggle captions, fullscreen and picture-in-picture from the keyboard.
- Press `aa` for a media mode with one-key controls. It starts by itself when a video goes fullscreen.
- Pick the video quality on sites whose player DesertFox knows. The `media_quality` setting sets a level for every site or for chosen sites, and it applies when a video loads. The default, `auto`, leaves the player to the site.

</details>

<details>
<summary><b>🎨 Make it yours</b></summary>

- Per-site rules: turn DesertFox off on a site, give some keys back to the page, bind keys for one site, or set zoom and other settings per site. DesertFox already ships rows for Google Sheets, Maps and Drive, and for result lists on Google, DuckDuckGo, Bing, Hacker News, Wikipedia and more, where `j` and `k` step through the results and `gg` and `G` go to the first and last. Add a row name to `default_site_rows_off` to turn one off. [docs/site_rows.md](docs/site_rows.md) lists them all.
- Change settings in the browser with `:set` or on the settings page.
- Keep your keys, search engines and settings in TOML files. Edit them on the settings page or import a zip. With the native host, you can also keep them in `~/.config/desertfox/` and apply an edit with `config.reload`. DesertFox checks them and applies an edit with no restart.
- Add your own commands as snippets (JavaScript files from your own config folder, or an import you accept).
- Pick one of the built-in color themes, write your own, or restyle every surface with CSS.
- Firefox Color themes in the Oasis palettes live in [oasis.nvim](https://github.com/uhs-robert/oasis.nvim). For deeper desktop integration, see [oasis-dots](https://github.com/uhs-robert/oasis-dots), the setup for an Arch Linux Hyprland workstation.
- Use the new tab page for a clock, links, recent tabs and bookmarks.

</details>

## 📝 Edit text with Vim keys

<p align="center"><img src="./docs/images/vim.gif" width="800" alt="Vim keys in a text box holding a weekend list. qa starts a macro, I types “- [ ]” before the first line, Esc, j and q end it, and 3@a adds the same checkbox to the other three lines."/></p>

Press `<A-n>` while you type in a text box to start Vim editing. `i` types again, `Escape` returns to Vim's normal mode, and a second `Escape` leaves the box. To start it with `Escape` too, run `:set vim_on_escape true`, or set that for one site in a site rule.

<details>
<summary><b>📖 Where it works, macros and what is missing</b></summary>

- **Where it works.** Plain text fields, rich text boxes such as a chat message, Slate editors such as Discord's message box, CodeMirror, Ace and Monaco editors, and DesertFox's own command line. Draft.js editors are not supported. An editor that runs its own Vim keeps its keys.
- **What works.** Motions, counts, operators, text objects such as `iw`, `i"` and `ip`, registers, `.`, `u` and `<C-r>`. `v`, `V` and `<C-v>` select, `R` replaces, and `"+y` and `"+p` use the clipboard. The command line has no macros, visual block or indent. [Every key](docs/keymap.md#vim).
- **Macros.** Press `q` and a letter to record what you do in the box, `q` to stop, and `@` with the letter to play it back. `3@a` plays it three times, and one `u` undoes a whole replay.
- **Long lines.** In plain and rich text boxes, `j` and `k` move by the rows you see. A count (`2j`), an operator (`dj`) and a `V` or `<C-v>` selection still go by whole lines, and `gj` and `gk` always go by row. Run `:set vim_wrapped_rows false` to move by whole lines, as Vim does.
- **What is missing.** There is no `:`, `/`, `gu` or `>>` inside a box. To indent, select with `V` and press `>`.

</details>

For everything else, press `<C-o>` while you type to open the text in your own editor, such as Neovim. This needs the [native host](#native-host-optionallinux-only) and an `editor.toml` that names your editor.

## 💻 The `desertfox` shell command

`desertfox` is a command-line program that the native host installs. Scripts, other programs and agents use it to drive Firefox through DesertFox.

```sh
desertfox run tab.next          # run one DesertFox command in the focused window
desertfox tabs --json           # list the open tabs
desertfox capture               # save tab thumbnails and print their paths
desertfox state --json          # print the current mode and window
desertfox events                # stream mode and tab events, one JSON line each
desertfox theme oasis_moonlight # set the theme (with theme = "desktop")
```

Run `desertfox list` for the commands a program may run, and `desertfox --help` for every verb.

It is off by default and safe by design.

<details>
<summary><b>📦 Turn it on (Linux only)</b></summary>

1. [Install the native host](#native-host-optionallinux-only).
2. Run `:set bridge true` in DesertFox.
3. To let programs list, switch, capture and close your tabs, run `:set bridge_share_tabs true` too.

</details>

<details>
<summary><b>🔒 What a program can and cannot do</b></summary>

- It needs `bridge = true` and the `nativeMessaging` permission. Tab verbs such as `tabs`, `capture` and `close` also need `bridge_share_tabs`.
- Each command carries a `bridge` flag. A program can run a command only when the flag is true, and DesertFox checks every argument with the same validator as the keys.
- A fixed never-list wins over the flag. It covers config, settings, sessions, the clipboard, debugging, the native host, permissions, page reload and save, the hint picker and replaying macros or repeats, among others. Snippets never run from outside.
- Private tabs and their ids are never shared. A private window shows only its mode.
- The bridge has no shell verb. Its socket is readable only by your user.

</details>

## 🏜️ Known limits

### Without the [browser module](#browser-module-optionallinux-only)

- **Firefox's own pages:** most keys do not work on `about:` pages, in PDFs, in Reader View or on addons.mozilla.org. You can still switch tabs with `<A-j>` and `<A-k>`, or type `df` and a command in the address bar, such as `df tab.next`.
- **Tabs that have not started loading:** a key such as `J` does nothing there. Use `<A-j>` and `<A-k>`.
- **Pages of other add-ons:** DesertFox keys do not work there.

### With the browser module

- **A few `about:` pages have no hints.** DesertFox tells you when you are on one.
- **Two places get no keys:** the Browser Toolbox, and another add-on's options inside `about:addons`.
- **Sidebar panels and popups of other add-ons** have a smaller set of keys.

### Always

- **Keyboard drag:** some pages may accept only a real mouse and ignore it. You cannot drag out of a frame, a tab or a window.
- **Local files:** On Firefox 160 and earlier, DesertFox cannot open a `file://` link so you must copy the address and paste it into the address bar. On Firefox 161 and later, keys do work on local files but only after you [turn on the local files switch](#-install).

## 💛 Support

DesertFox is free. If it saves you time, you can sponsor its development on [GitHub Sponsors](https://github.com/sponsors/uhs-robert).

## 🧭 Docs

- [docs/keymap.md](docs/keymap.md): every default key.
- [docs/switching.md](docs/switching.md): coming from Tridactyl, Vimium, Surfingkeys, qutebrowser or Vim.
- [docs/native-host.md](docs/native-host.md): the optional native host: your own editor, config files, updates and safety.
- [docs/browser-module.md](docs/browser-module.md): the optional browser module: what you get, risks, update, settings, limits and recovery.
- [docs/privacy.md](docs/privacy.md): what the add-on sends and stores.
- [docs/item_mode.md](docs/item_mode.md): walk a page's lists and comments one item at a time.
- [docs/site_rows.md](docs/site_rows.md): the keys DesertFox adds on named sites.

Contributing: start with [AGENTS.md](AGENTS.md#where-to-look), which maps the design docs and the code.

## License

[MPL 2.0](LICENSE).
