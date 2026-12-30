# The browser module

The browser module is an optional Linux part of DesertFox. It is a set of small scripts that you install yourself, with administrator rights, into the folder where Firefox loads its own startup scripts. DesertFox never installs or loads it. Without it, DesertFox works as the README describes, except on the pages where Firefox blocks extensions.

This page is the user guide: install, uninstall, what it unlocks, its settings and how to recover. For what the module sends and reads, see [the privacy policy](privacy.md#the-optional-browser-module). For how it works, see [the design](design/browser_module.md).

## What you need

- Linux and a Firefox install folder that root can write to. The default is `/usr/lib/firefox`. Set `DESERTFOX_FIREFOX_DIR` to use another folder (see Install).
- DesertFox 1.0.3, or a beta whose settings page shows the level of the module. An older DesertFox leaves most features of the module off.
- A loader, which is the part that makes Firefox run the module files. If Firefox has none, the install script adds one. See "What the script sets up" below.
- The Firefox install folder, `defaults/pref` and `chrome.d` must be real folders, owned by root and not writable by group or others. The script refuses any other folder, and the loader that `install.sh` adds runs nothing from a `chrome.d` that anyone else can write. Check that for any other loader.

## Install

Run `:browser_module.install`. The page shows one command. Copy it and run it in a terminal. `sudo` asks for your password. The command downloads the module of your DesertFox version from GitHub. Root stores the download in a private folder and compares its hash with the hash in the signed add-on. If they differ, nothing from it runs.

The page also says where to put an option such as `--no-loader`, and where to name another Firefox folder.

From a checkout of the repository, run this instead:

```
sudo browser_module/install.sh
```

For another folder, name the variable after `sudo`, because `sudo` can drop the one from your shell:

```
sudo DESERTFOX_FIREFOX_DIR=/path/to/firefox browser_module/install.sh
```

The script copies each `desertfox-*.js` file into `chrome.d` and removes installed ones that the new version no longer has.

To update, run `:browser_module.update`, run the command it shows and restart Firefox at once. Until the restart, new windows can mix old and new module files. From a checkout, run the script again after every pull that changes `browser_module/`.

Then turn on both switches and restart Firefox:

1. In `about:config`, set `desertfox.browser_module.enabled` to true. Create it as a Boolean if it does not exist. Unset means off. This is the kill switch.
2. In DesertFox, turn on the setting `browser_module` on the settings page or with `:set browser_module true`. It is off by default. It is a consent setting, so a config import cannot turn it on.

The module takes no keys until both are on. `browser_module_pages` and `browser_module_addons` are on by default and work once `browser_module` is on. They are consent settings too, so a config import cannot turn any of the three on.

While the pref `desertfox.browser_module.enabled` is on, the module also accepts Firefox's hidden-tabs notice (Keep Tabs Hidden) for DesertFox only, so the workspace keys open no notice. That choice stays in Firefox when you turn the pref off.

### What the script sets up

The script copies the module files into `chrome.d` in the Firefox install folder. When Firefox has no loader, it also writes `mozilla.cfg` in that folder and `defaults/pref/autoconfig.js`. Together they make Firefox run every `*.js` file in `chrome.d` in each browser window, with full browser rights.

This affects every user of the machine. The Firefox install folder is shared, so the loader runs those files for every user and every profile. The module stays off until both switches above are on in a profile. Any other script in `chrome.d` has no switch and runs in every window.

To copy the module files and nothing else, use the option `--no-loader`. Then you own the loader. `chrome.d` must exist already and a loader of yours must run it, or the module never starts.

A Firefox update that replaces the install folder drops the loader and the module. Run the command of `:browser_module.install` again. It refuses a read-only install folder, such as a Snap install.

### When the script stops

The script checks everything before it writes. When a check fails, it changes nothing and says why. If a write fails, fix the cause and run the same command again. Three cases need you:

- Another tool owns `mozilla.cfg` or sets `general.config` prefs. The script adds no loader of its own then. It installs only the module files when that loader already reads `chrome.d`. Otherwise it stops. Make that loader read `chrome.d`, or run again with `--no-loader` and set it up yourself.
- `chrome.d` already holds `*.js` files that the script did not write. Nothing runs them today, and the new loader would run them in every window. The script lists them and stops. Read each file. If you trust them all, run again with `--run-existing`. Otherwise move them out, or use `--no-loader`.
- A pref file it cannot read for certain, or a folder that is a link, not owned by root or writable by others. Fix the folder or the file the message names.

## Uninstall

Run the command of `:browser_module.install` with the option `--uninstall`, as the page says. From a checkout, run:

```
sudo browser_module/install.sh --uninstall
```

This removes every `desertfox-*.js` file from `chrome.d`. It also removes `autoconfig.js`, then `mozilla.cfg`, but only when the script wrote both, you changed neither and no other `*.js` file is left in `chrome.d`. Otherwise it keeps the loader and says why. It never touches another file and leaves the `chrome.d` folder in place. Restart Firefox.

## What it unlocks

On a locked page (an `about:` page, the PDF viewer, Reader View, `view-source:`, the JSON viewer, a `blob:` page, an error page, a restricted site such as addons.mozilla.org, or a tab that is still loading) the module takes the keys before the page sees them. The default keys are in [the keymap](keymap.md).

- Tab and scroll keys. They work at once on locked pages and on a tab that has not started loading.
- Page keys on locked pages: insert mode, pass-next, ignore, registers and paste, marks and the jump list, page search, macros, the which-key panel, the command line in a panel, headings with `sh`, and copying the page address, links and text (`yL`, `yl`, `;yt`, `;yh`, `;yc`). Site rules can name an `about:` page, for example `about:config`.
- Hints on locked pages, and `;C`, which labels the controls of Firefox itself: toolbars, tabs, menus, permission prompts, the downloads panel, dialogs, the Library, Page Info, address bar results and sidebar rows. A hint that grants something only marks the control, and you type Enter yourself.
- Page code in the PDF viewer, Reader View (also `gr`), `view-source:`, the JSON viewer and `blob:` pages, with `browser_module_pages`. Hints, caret and visual mode, item mode, and Vim editing with its macros in text fields work there. In the PDF viewer, DesertFox keys override the viewer's own keys, such as `j` and `k`. `<S-Escape>` turns on ignore mode for the tab, and the viewer gets its own keys back.
- Counted back and forward (`3H`, `3L`): the count goes exactly that many pages through the tab's history, on every page, and stops at the oldest or newest page. If the module is older than this feature, a count keeps its old behavior: it jumps on pages with DesertFox's page code, but does nothing past the end there, and steps one page at a time elsewhere.
- Zoom in the PDF viewer: `zi`, `zo`, `zm`, `zr` and `z=`. The viewer zooms in its own steps, and `z=` returns to its automatic fit. `zI`, `zO` and a given level are refused there. If the module is older than this feature, the zoom keys show a notice.
- Page code on the tab page, sidebar panel and toolbar popup of another add-on, with `browser_module_addons`. On a tab page, hints, scrolling, caret mode, find and the command line work as on a web page, a password manager's page included. A sidebar panel has keys of its own: scrolling, hints, caret and visual mode, copying from the panel, fields, links and headings, insert and ignore mode, find (`/`, `?`, `*`, `#`, `n` and `N`), and the keys that focus a pane. Which-key (`,?`) lists these alone, over the page, and a key that you rebind to one of their commands works. In caret and visual mode a panel shows no list of keys. The status bar shows the panel's mode while the panel has the focus. The panel itself draws no list of keys and no mode. Escape with nothing to end leaves the panel for the page. A key of any other background command acts on the selected tab, as from Firefox's own sidebar, and shows its notice there. So `J`, `gt` and `dd` act on tabs and keep the focus in the panel, and `yy` copies the address of the tab, which it keeps as on that tab. The bare `:`, `/` and `?` open DesertFox's line over the page, not in the panel. `:` acts on the selected tab, and `/` and `?` search the panel. Keys typed before the line has the focus do nothing. Every other key does nothing in a panel: each key that asks for a value (`o`, `T`, `tga`) and each key that opens the line with text in it (`;u`, `A`, `sh`, `tM`), `.`, macros, marks, the jump list keys (`<C-o>`, `<C-i>`, `[j`, `]j`), screenshots, media keys, item mode, grabs, frames, snippets, the external editor, `;C`, `]]` and `[[`, and a key of yours that mixes a panel's command with one of the tab. Keys typed after one of these, such as an address after `o`, run as keys. While a macro records, a key in a panel runs and is left out of the macro. A toolbar popup has a smaller set of keys of its own: the panel's set, less `:`, the keys that focus a pane, and the hint picks into a background tab (`F` and `;B`). So a popup takes scrolling, hints, caret and visual mode, copying from the popup, fields, links and headings, insert and ignore mode, and find (`/`, `?`, `*`, `#`, `n` and `N`). Which-key (`,?`) lists exactly these keys over the page, and no key that does nothing in a popup. A key that you rebind to one of their commands works. `/` and `?` open DesertFox's line over the page and search the popup. Every other key does nothing in a popup, with no notice, and the popup's page does not get it: `:`, `F`, `;B`, every key that acts on a tab, each key that asks for a value or opens the line with text in it, and a key of yours that mixes a popup's command with another. The status bar shows the popup's mode while the popup has the focus. The popup draws no list of keys and no mode. In caret and visual mode a popup shows no list of keys. The first Escape ends a mode that Escape ends (insert, caret, visual or hints) and keeps the popup open. Any other Escape closes the popup, also one that comes with a half-typed key, a count, `<C-v>` or a search highlight. DesertFox's own toolbar popup gets the same popup keys from the module, so hints and scrolling work there too. `browser_module_addons` covers it too, so with that setting off it gets no keys. Its tab pages (help and new tab) have these keys without the module. An options page inside `about:addons` gets none of this, and neither does a privileged add-on. If the module is older than this setting, run `:browser_module.update`.
- Caret and visual mode, and item mode, on locked `about:` pages and restricted hosts.
- Ask the chatbot: `ga` in visual mode sends the selected text to the chatbot you chose in Firefox, with its explain prompt. `visual.act ask --prompt=quiz` takes another prompt (summarize, explain, quiz or proofread). It works on the module's own visual mode too. It refuses in a private window and when the selection is over 8192 characters, and says why. This needs a module of level 8 or newer.
- Firefox's own pages: `:open about:cache` and `:firefox cache --where=here` open about:cache in the current tab through the module. `:firefox cache` alone opens it in a tab. This needs a module of level 9 or newer. An older module refuses it with a hint to run `:browser_module.update`, and a new tab still opens through the native host.
- The command line on locked pages and over DevTools opens where it does on a web page: at the top, in the center or at the bottom, as the `ui_style` and the `cmdline_position` setting say. A find line stays at the bottom. This needs a module of level 20 or newer. An older module keeps the line at the bottom.
- The key list of the media mode on a locked page: `?` in the media mode shows the mode's keys. This needs a module of level 21 or newer. A module of an older level draws no list, and `?` goes to the page.
- The strip look of the status bar: `:set browser_bar_look strip` draws the bar as joined colored sections with arrow separators, after NeoVim lualine. The mode is a block in its mode color, the typed keys and the macro register sit in a section beside it, and the tab place is a block at the right edge. The arrows are drawn with CSS, so they need no special font. This needs a module of level 22 or newer. An older module draws the flat bar.
- Sidebar panels by key: `Eb`, `Eh`, `Es`, `Eo` and `Ea` open the panels of Firefox, and `EE` opens the command line to pick the sidebar panel of another add-on by name. A key can open one add-on's panel by its id, for example `sidebar_panel.toggle name@domain`. This needs a module of level 7 or newer.
- Sidebar keys: walk rows, counts, hints and which-key for prefixes. In the vertical tab strip, find, select, move, drop the selected tabs beside the focused one (`M`), duplicate (`d`), close (`x`), container keys and ranges. On the Customize page of the sidebar, `j`, `k`, `gg` and `G` move between its controls.
- Vim editing in the search boxes of the history and bookmarks sidebars: `<A-n>`, or Escape with `vim_on_escape` on, starts it in `VIM [N]`, a second Escape goes to the list and a third to the page. The status bar shows the mode, and with the bar off the box gets a colored outline. If DesertFox does not answer within a second, the box types normally. This needs a module of level 26 or newer.
- Workspaces: the module hides the strip label of a tab group whose tabs are all hidden. It also moves the hidden workspaces of a window into another window when you close the window by other means, such as Firefox's own close button.
- DevTools: `j`, `k`, `h` and `l` in trees, hints, visual mode with `y` to copy, the command line and focus on a bottom-docked DevTools.
- Menus, panels, select lists, the Library, Page Info, Picture-in-Picture and the print dialog walk with `j`, `k`, `h`, `l`, `G`, `gg` and Enter.
- Panes (splits): split, unsplit, close both, grow or shrink the pane with the focus (`e<`, `e>`, `e-` and `e+`), equal widths and move the focus between the sidebar, page, other pane, DevTools and the panes inside DevTools. `<A-h>`, `<A-j>`, `<A-k>` and `<A-l>` move the focus the same way from anywhere in the window, text fields and the address bar included. In the print dialog the settings and the preview are two panes, and `]]` and `[[` move one sheet of the preview.
- A status bar in the Firefox window, and a colored edge on the focused region.

## Settings

The settings page and `:set` show the full help text of each one.

| Setting                  | Default                          | What it does                                                                                                                 |
| ------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `browser_module`         | `false`                          | Lets DesertFox share state with the module and lets the module take keys on locked pages.                                    |
| `browser_module_pages`   | `true`                           | Needs `browser_module`. Runs DesertFox page code in the PDF viewer, Reader View, view-source, JSON viewer and `blob:` pages, and loads hints, caret mode and Vim editing into the AI chatbot sidebar. |
| `browser_module_addons`  | `true`                           | Needs `browser_module` and `browser_module_pages`. Runs DesertFox page code on the tab page, sidebar panel and toolbar popup of another add-on, and in DesertFox's own toolbar popup. |
| `browser_bar`            | `true`                           | The status bar in the Firefox window. Needs the module.                                                                      |
| `browser_bar_left`       | `["mode","pending","recording"]` | Items at the left. Choices: mode, pending, recording, container, scroll, tabs, url.                                          |
| `browser_bar_right`      | `["container","scroll","tabs"]`  | Items at the right. Same choices. The url is off by default.                                                                 |
| `browser_bar_border`     | `none`                           | Bar border: none, auto, square, round or chamfer.                                                                            |
| `browser_bar_mode_style` | `text`                           | Show the mode as text or as a badge.                                                                                         |
| `browser_bar_look`       | `bar`                            | `strip` draws joined colored sections with arrow separators. Run `:browser_module.update` for it. |
| `browser_focus_edge`     | `true`                           | A colored edge on the focused sidebar, vertical tab strip or docked DevTools. Needs the module and the bar.                  |
| `browser_relative_tab_numbers` | `false`                    | Number each tab with the steps `J` or `K` take to reach it. Needs the module only. Run `:browser_module.update` for it.       |

Other settings, such as the font, item mode and `focus_on_load`, work without the module. The settings page documents them.

## Recovery

Work from the lightest step to the heaviest. Stop at the first one that fixes the problem.

1. Turn the features off in DesertFox. Turn off `browser_module`, `browser_module_pages`, `browser_module_addons` and `browser_bar`. This works while the extension works.
2. Turn off the kill switch. If Firefox starts, set `desertfox.browser_module.enabled` to false in `about:config` and restart. If Firefox does not start, add this line to `user.js` in your profile folder:

   ```
   user_pref("desertfox.browser_module.enabled", false);
   ```

   Remove that line once Firefox works again. Firefox applies `user.js` at each start, so the line keeps the module off.

3. Remove the module files. Safe mode does not turn off AutoConfig, so only removing files helps. Run the command of `:browser_module.install` with `--uninstall`, or `sudo browser_module/install.sh --uninstall` from a checkout, or delete them by hand. The script also removes the loader when it can (step 4):

   ```
   sudo sh -c 'rm -f /usr/lib/firefox/chrome.d/desertfox-*.js'
   ```

   Use your Firefox install folder if it is not `/usr/lib/firefox`. This leaves other files in `chrome.d` alone.

4. Remove the loader. Do this only if the loader itself is the problem, and only if the script wrote it. Another tool can need those files. Delete `defaults/pref/autoconfig.js` in the Firefox install folder first, then `mozilla.cfg`, in that order. Never delete `mozilla.cfg` alone: Firefox refuses to start when `autoconfig.js` names a `mozilla.cfg` that is missing.

## Known gaps

- The Browser Toolbox gets no keys. The options page of another add-on inside `about:addons` gets none of DesertFox's page code.
- Hints run only on a fixed list of `about:` pages. It covers most pages, such as `about:preferences`, `about:addons`, `about:config`, `about:downloads`, `about:memory`, `about:logins` and `about:cache`. A page that is not on the list shows "Hints do not run on this page". Some pages stay off the list. They have buttons that restore a session, delete a profile, restart Firefox or crash a process. Others only show text, such as `about:license`. Others are not reviewed yet, and `about:compat` belongs to an add-on. Pages that a later Firefox adds start off the list too.
- Where you want arrow keys on a control, an OS-level tool such as `keyd` can turn a held Tab into an arrow-key modifier, for example so that Tab with `h`, `j`, `k` and `l` sends the arrow keys.
- The loader does not check who owns the module files. Install them with the command of `:browser_module.install` or with `install.sh`. Both set root as the owner.
- If the status bar fails to draw, every bar stays off until you restart Firefox.
- Panes are verified only on Firefox 161.
- With an older module, the features that it lacks stay off. DesertFox shows one notice for each new level it needs, and the settings page says the same.
