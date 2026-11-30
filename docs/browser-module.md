# The browser module

The browser module is an optional Linux part of DesertFox. It is a set of small scripts that you install yourself, with administrator rights, into the folder where Firefox loads its own startup scripts. DesertFox never installs or loads it. Without it, DesertFox works as the README describes, except on the pages where Firefox blocks extensions.

This page is the user guide: install, uninstall, what it unlocks, its settings and how to recover. For what the module sends and reads, see [the privacy policy](privacy.md#the-optional-browser-module). For how it works, see [the design](design/browser_module.md).

## What you need

- Linux and a Firefox install folder that root can write to. The default is `/usr/lib/firefox`. Set `DESERTFOX_FIREFOX_DIR` to use another folder.
- DesertFox 1.0.3, or a beta after 1.0.2.88. An older DesertFox refuses the module's hello (its first message) as too large.
- A loader that is already in place. The module needs two things from it: Firefox AutoConfig (an `autoconfig.js` file in `defaults/pref` that names a `mozilla.cfg` file) and a `mozilla.cfg` that runs every `*.js` file in the `chrome.d` folder once per browser window. This repository does not ship a loader. `install.sh` never makes one, never touches `mozilla.cfg` and never creates `chrome.d`. Oasis Dots is one optional source of such a loader. Any loader with the same contract works.
- The `chrome.d` folder must be a real folder, owned by root and not writable by group or others. The loader skips a folder that anyone else can write, and `install.sh` refuses it too.

## Install

From a checkout of the repository, run:

```
sudo browser_module/install.sh
```

Run it again, and restart Firefox, after every pull that changes `browser_module/`. The script copies each `desertfox-*.js` file into `chrome.d` as root with mode 0644, and it removes installed `desertfox-*.js` files that the checkout no longer has.

Then turn on both switches and restart Firefox:

1. In `about:config`, set `desertfox.browser_module.enabled` to true. Create it as a Boolean if it does not exist. Unset means off. This is the kill switch.
2. In DesertFox, turn on the setting `browser_module` on the settings page or with `:set browser_module true`. It is off by default. It is a consent setting, so a config import cannot turn it on.

The module does nothing until both are on. `browser_module_pages` is on by default and works once `browser_module` is on. It is a consent setting too, so a config import cannot turn it on.

While the pref `desertfox.browser_module.enabled` is on, the module also accepts Firefox's hidden-tabs notice (Keep Tabs Hidden) for DesertFox only, so the workspace keys open no notice. That choice stays in Firefox when you turn the pref off.

## Uninstall

```
sudo browser_module/install.sh --uninstall
```

This removes every `desertfox-*.js` file from `chrome.d` and leaves other files alone. Restart Firefox.

## What it unlocks

On a locked page (an `about:` page, the PDF viewer, Reader View, `view-source:`, the JSON viewer, a `blob:` page, an error page, a restricted site such as addons.mozilla.org, or a tab that is still loading) the module takes the keys before the page sees them. The default keys are in [the keymap](keymap.md).

- Tab and scroll keys. They work at once on locked pages and on a tab that has not started loading.
- Page keys on locked pages: insert mode, pass-next, ignore, registers and paste, marks and the jump list, page search, macros, the which-key panel, the command line in a panel, headings with `sh`, and copying the page address, links and text (`yL`, `yl`, `;yt`, `;yh`, `;yc`). Site rules can name an `about:` page, for example `about:config`.
- Hints on locked pages, and `;c`, which labels the controls of Firefox itself: toolbars, tabs, menus, permission prompts, the downloads panel, dialogs, the Library, Page Info, address bar results and sidebar rows. A hint that grants something only marks the control, and you type Enter yourself.
- Page code in the PDF viewer, Reader View (also `gr`), `view-source:`, the JSON viewer and `blob:` pages, with `browser_module_pages`. Hints, caret and visual mode and item mode work there. In the PDF viewer, DesertFox keys override the viewer's own keys, such as `j` and `k`. `<S-Escape>` turns on ignore mode for the tab, and the viewer gets its own keys back.
- Zoom in the PDF viewer: `zi`, `zo`, `zm`, `zr` and `z=`. The viewer zooms in its own steps, and `z=` returns to its automatic fit. `zI`, `zO` and a given level are refused there. Run `install.sh` again after an update, or the zoom keys show a notice.
- Caret and visual mode, and item mode, on locked `about:` pages and restricted hosts.
- Sidebar keys: walk rows, counts, hints and which-key for prefixes. In the vertical tab strip, find, mark, move, container keys and ranges. On the Customize page of the sidebar, `j`, `k`, `gg` and `G` move between its controls.
- Workspaces: the module hides the strip label of a tab group whose tabs are all hidden. It also moves the hidden workspaces of a window into another window when you close the window by other means, such as Firefox's own close button.
- DevTools: `j`, `k`, `h` and `l` in trees, hints, visual mode with `y` to copy, the command line and focus on a bottom-docked DevTools.
- Menus, panels, select lists, the Library, Page Info, Picture-in-Picture and the print dialog walk with `j`, `k`, `h`, `l`, `G`, `gg` and Enter.
- Panes (splits): split, unsplit, close both, resize, equal widths and move the focus between the sidebar, page, other pane and DevTools.
- A status bar in the Firefox window, and a colored edge on the focused region.

## Settings

The settings page and `:set` show the full help text of each one.

| Setting                  | Default                          | What it does                                                                                                                 |
| ------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `browser_module`         | `false`                          | Lets DesertFox share state with the module and lets the module take keys on locked pages.                                    |
| `browser_module_pages`   | `true`                           | Needs `browser_module`. Runs DesertFox page code in the PDF viewer, Reader View, view-source, JSON viewer and `blob:` pages. |
| `browser_bar`            | `true`                           | The status bar in the Firefox window. Needs the module.                                                                      |
| `browser_bar_left`       | `["mode","pending","recording"]` | Items at the left. Choices: mode, pending, recording, container, scroll, tabs, url.                                          |
| `browser_bar_right`      | `["container","scroll","tabs"]`  | Items at the right. Same choices. The url is off by default.                                                                 |
| `browser_bar_border`     | `none`                           | Bar border: none, auto, square, round or chamfer.                                                                            |
| `browser_bar_mode_style` | `text`                           | Show the mode as text or as a badge.                                                                                         |
| `browser_focus_edge`     | `true`                           | A colored edge on the focused sidebar, vertical tab strip or docked DevTools. Needs the module and the bar.                  |

Other settings, such as the font, item mode and `focus_on_load`, work without the module. The settings page documents them.

## Recovery

Work from the lightest step to the heaviest. Stop at the first one that fixes the problem.

1. Turn the features off in DesertFox. Turn off `browser_module`, `browser_module_pages` and `browser_bar`. This works while the extension works.
2. Turn off the kill switch. If Firefox starts, set `desertfox.browser_module.enabled` to false in `about:config` and restart. If Firefox does not start, add this line to `user.js` in your profile folder, which Firefox reads when it loads the profile:

   ```
   user_pref("desertfox.browser_module.enabled", false);
   ```

   Remove that line once Firefox works again. Firefox applies `user.js` at each start, so the line keeps the module off.

3. Remove the module files. Safe mode does not turn off AutoConfig, so only removing files helps. Run `sudo browser_module/install.sh --uninstall` from the checkout, or delete them by hand:

   ```
   sudo rm -f /usr/lib/firefox/chrome.d/desertfox-*.js
   ```

   Use your Firefox install folder if it is not `/usr/lib/firefox`. This leaves other files in `chrome.d` alone. A failed install can leave hidden `.desertfox-*.js.part` files, which the loader skips.
4. Remove the loader. Do this only if the loader itself is the problem. Delete `defaults/pref/autoconfig.js` in the Firefox install folder first, then `mozilla.cfg`. Never delete `mozilla.cfg` alone: Firefox refuses to start when `autoconfig.js` names a `mozilla.cfg` that is missing.

## Known gaps

- The Browser Toolbox and the sidebar of another add-on get no keys.
- Hints run only on a fixed list of `about:` pages, such as `about:preferences`, `about:addons`, `about:config` and `about:downloads`. Every other `about:` page shows "Hints do not run on this page". Examples are `about:memory`, `about:crashes`, `about:profiling`, `about:protections`, `about:logins` and `about:certificate`.
- The loader does not check who owns the module files. Install them with `install.sh`, which sets root as the owner.
- If the status bar fails to draw, every bar stays off until you restart Firefox.
- Panes are tested on Firefox 161. Firefox 153 to 160 are not tested.
- An older module with a newer DesertFox shows a toast that asks you to run the install script again.
