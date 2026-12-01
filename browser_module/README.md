# browser_module

The browser module: plain scripts that Firefox loads with browser privileges from `chrome.d` in its install folder. It takes DesertFox's tab and scroll keys on pages a content script misses. Behavior: [docs/design/browser_module.md](../docs/design/browser_module.md). The channel it reads: `src/shared/browser_module_protocol.ts`.

- `desertfox-browser.js`: the core. The state, the hello, the message lists, the guards (fields, DevTools, modes, liveness, private windows), the window keys, the report frame script and the surface feature files use. Start here.
- `desertfox-tabs-scroll.js`: the tab and scroll feature. It defines `tab.next`, `tab.prev` and the four scroll commands, and holds the scroll frame script.
- `desertfox-page-keys.js`: the page keys (`]i ]l ]h } zt gi ,b`), the heading list of `sh`, the paste of `<C-r>` and the marks and jumps (`m ' ]' <C-o>`). Its frame script runs in every tab.
- `desertfox-devtools.js`: the DevTools feature, docked, in a DevTools window or in a toolbox tab: the keymap's `devtools` mode (tree keys as arrow keys, first and last row), hints from its own target table, visual mode with copy, and the one-shot walk for `<A-o>` and `e`.
- `desertfox-panes.js`: the pane feature. It answers the extension's `pane.*` requests (split, unsplit, close both, resize, equal widths, focus a region or a side), runs the window keys, lists the panes inside DevTools and answers the `sidebar_panel.*` requests.
- `desertfox-popup-walk.js`: the popup walk. The popup mode's rows (or its fixed rows) type arrow keys, Home, End and Enter in open menus and panels and in the Library, Page Info and Picture-in-Picture windows. Open it for the op table and the gates.
- `desertfox-print-dialog.js`: the normal keys of Firefox's print dialog, and its settings and preview as panes. Open it for the surface checks, the scroll target or the hint starts.
- `desertfox-cmdline-panel.js`: the command line panel. It answers `cmdline_panel.open` with DesertFox's own `cmdline.html` in a panel over the selected tab.
- `desertfox-firefox-pages.js`: Firefox's own pages. It answers `firefox_page.open` from its own frozen page table, in the asking tab's window. Open it for the dedupe, the rate limit or the entry points.
- `desertfox-selection.js`: the page selection of a locked page, in the parent for an about: page and through its own small frame script for a page in a content process. It answers `selection.read` with the cleaned, capped text. Open it for what it reads and when it refuses.
- `desertfox-find.js`: find through Firefox's Finder. It answers `find.search` and `find.again` and keeps each window's last search for n and N. Open it for the refusals.
- `desertfox-zoom.js`: zoom on the PDF viewer. It answers `zoom.apply` with Firefox's own zoom messages to pdf.js on the selected tab. Open it for the refusals.
- `desertfox-page-links.js`: the links of a page for `yL` and `yl`. It answers `page_links.read` with capped `[address, text]` pairs, reads parent-process about: pages itself and asks the content hints route for the rest (the PDF viewer and Reader View too). Open it for the caps and the refusals.
- `desertfox-page-box.js`: the size of a page with no page code, for `pC`. It answers `page_box.read` with four numbers, in the parent or through its own frame script. Open it for the pages it refuses.
- `desertfox-visual.js`: generated from `sources/visual.js`, never edited. Caret and visual mode on a parent-process about: page. Runs `mode.caret` and `mode.visual` and owns the caret-browsing pref.
- `sources/visual.js`: the source of `desertfox-visual.js`. It bundles `src/shared/text_motion.ts` and `src/shared/text_object.ts`, and `sources/visual_text.js` reads the page into the text those motions run on.
- `desertfox-item.js`: generated from `sources/item.js`, never edited. Item mode on Firefox's own about: pages, from its own row table, and on the restricted hosts through its frame script. It runs `mode.item`, lends its lists for `I` (`share_item_lists`) and draws the row's box in chrome. Open it for the table, the key claim or the mode's ends.
- `sources/item.js`: the source of `desertfox-item.js`. Its frame script `sources/item_frame.js` holds the lists and the cursor on a restricted host, and reads the content hints frame script's page rule on the frame scripts' shared global. Both bundle the web item mode's `step_from`.
- `desertfox-locked-pages.js`: DesertFox's own page code on the page kinds of `page_kind_of`. Open it for the attach rule, the sandbox, the transport or the rule that says where hints cannot run now.
- `desertfox-commands.js`: generated from `sources/commands.js`, never edited. Key sequences and counts on locked pages, the hint key notice and page hint start, the insert, ignore and pass-next modes, the keys a field takes (`field_key`), the one-shot walk behind the core's `key_walk`, the locked page's own `<A-o>`, `page.stop` and the address bar opener. It lends the keymap mode matcher (`share_keymap_modes`).
- `sources/commands.js`: the source of `desertfox-commands.js`. It imports the matcher and the token from `src/shared`. Rebuild with `just browser-module`.
- `desertfox-whichkey.js`: generated from `sources/whichkey.js`, never edited. The which-key panel on locked pages, drawn from the state's table. It runs in each window and never loads into the core's sandbox.
- `sources/whichkey.js`: the source of `desertfox-whichkey.js`. It imports the page panel's sheet, layout, element tree and timer from `src/content/whichkey`. Rebuild with `just browser-module`.
- `desertfox-sidebar.js`: the sidebar keys. It runs the extension's sidebar table in the vertical tab strip and the history, bookmarks, open tabs and synced tabs panels, and Escape goes back to the page. A panel's search box takes `<A-?>` and a remapped Escape. It also starts `gB` hints over the history, synced tabs and open tabs rows and from the strip. It holds the keys for the one sequence after `<A-o>` there, which the commands feature's walk reads (`key_walk`), starts that walk for a key its table does not bind, routes the keys of a tab range that `v` starts in the strip, and marks and moves strip tabs with Space, `J` and `K`. It attaches to browser windows itself.
- `desertfox-statusbar.js`: the status bar and the focus edge (a mark on the region that holds the focus). It runs in each window, draws from the state and never loads into the core's sandbox. Behavior: the design's status bar section.
- `desertfox-workspaces.js`: one fixed user sheet per window that hides a tab group with no shown tab, so a workspace's hidden tabs leave no label on the strip. It runs in each window while the module is on and never loads into the core's sandbox. While the pref `desertfox.browser_module.enabled` is on it also accepts Firefox's "Keep Tabs Hidden" notice for DesertFox's own id only, and turning the pref off leaves that choice as it is. It also accepts it when the add-on installs later or is enabled again.
- `desertfox-workspace-close.js`: the close move. On `SSWindowClosing` it moves the tabs DesertFox hid into the open window used last and hides them again. It runs in each window and never loads into the core's sandbox.
- `desertfox-chrome-hints.js`: hints over Firefox's UI, panels, prompts, dialogs, the Library, Page Info and the allowlisted about: pages: collect, draw, pick, a grant's Enter, `hint.browser`, and the drawing DevTools hints share.
- `desertfox-content-hints.js`: hints on the hosts of Firefox's restricted list, in a content process: the page rule, the frame script that collects, picks and reads links there, and its transport.
- `desertfox-media.js`: generated from `sources/media.js`, never edited. The one-shot media keys (`media.act`), the media mode and its key claim, and `media.apply` on the selected tab's top frame. Open it for the reply checks, the notices and the mode's ends.
- `sources/media.js`: the source of `desertfox-media.js`. Its frame script `sources/media_frame.js` imports the extension's media code and goes into the file as text. `sources/frame_timers.js` gives every bundled frame script its timers.
- `desertfox-grab.js`: generated from `sources/grab.js`, never edited. The drag of `;gg` and the hold of `;Gg`, lent to chrome hints (`core.grab()`), the grab mode's keys, and the frame script that lends the drag and the hold to the content hints frame script. Open it for what the drop reports.
- `sources/grab.js`: the source of `desertfox-grab.js`. `sources/grab_drag.js` holds the one drag both ends run, and `sources/grab_frame.js` is the frame script, with the web grab's drag code inside.
- `loader/`: the loader that install.sh adds when no AutoConfig loader exists. `mozilla.cfg` runs `chrome.d`, `autoconfig.js` names it. Behavior: the design's "The loader".
- `install.sh`: `sudo browser_module/install.sh [--uninstall] [--no-loader] [--run-existing]` copies or removes every `desertfox-*.js` file here, and adds or removes the loader.

Rules:

- This folder stays outside `src/` and `dist/`, so the xpi never holds it. Nothing in `src/` or `host/` installs, downloads or loads it.
- A new feature is a new `desertfox-<feature>.js` file that sorts after `desertfox-browser.js`. `install.sh` and the key test's Firefox copy (`test/key/firefox_copy.mjs`) take every file of that pattern.
- The core keeps a copy of the protocol's key names, version, limits and kind lists. `test/browser_module/core.test.ts` fails when the copy drifts. A new kind goes in both.
- A file in `sources/` is bundled by `tools/build_browser_module.ts` into a committed `desertfox-*.js`. `install.sh` builds nothing, and `just test` fails when the committed file is stale.
- No network request, no code from storage and no test hook. Tests read `status()`, which holds counts and names only, never page data.

## Manual test notes

- Set `desertfox.browser_module.enabled` to `true` in about:config and turn on the setting `browser_module`, then restart Firefox. The settings page shows the module's hello.
- In a private window the module acts only when DesertFox has private window access (about:addons, DesertFox, "Run in Private Windows"). Without that, J and the scroll keys do nothing on about:privatebrowsing, about:newtab and about:home there. That is intended.
- about:preferences and about:config put the focus in their search box when they open, so J types there. Turn on the setting `blur_on_load` to take the focus out of the box on load and on each switch to the tab (after a module reinstall), or click the page first.
- In the PDF viewer `j` and `k` scroll and never reach pdf.js, which uses them for the next and previous page. Shift+Escape gives every key to the page in that tab until it is pressed again or the page loads.
