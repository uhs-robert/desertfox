// The browser module's levels and the minimum level of each feature it says in its hello. Data only. Behavior: docs/design/browser_module.md, "Files".

// One line per level, so two branches that both raise the level conflict here. The hello's `level` counts these lines.
export const MODULE_LEVELS: readonly string[] = [
  "The hello states its level and the parts that do not run. One bad row of the key tree or a DevTools table costs that row only.",
  "The panel of another add-on reports its mode and keys to the status bar and the which-key lists, and the which-key table may grow to 64 KB.",
  "The strip's range table may hold 64 rows, so the extension sends a module of this level the keys of every container.",
  "This is the first level with page code in the toolbar popup of another add-on. Its which-key lists show the keys of the popup's own set.",
  "The which-key panel reads its look from the packaged ui_styles file of the style the state names.",
  "M in the vertical tab strip drops the selected tabs beside the focused tab, and the module sends that tab's id with the key.",
  "The module opens the sidebar panel of any add-on by its id and lists the add-ons that have one.",
  "The module hands the selected text to the chatbot that Firefox has set, with one of its prompts.",
  "The module opens about:cache from the Firefox page list.",
  "The which-key panel draws the terminal look, so the extension names that style in the state only for a module of this level.",
  "The which-key panel draws the modern look, so the extension names that style in the state only for a module of this level.",
  "The module opens Firefox's own context menu at a point of a web page, and a page hint on a locked page takes the context menu action.",
  "The module zooms the PDF viewer without the private FullZoom methods that Firefox 163 hides, so a module of an older level no longer zooms a PDF there.",
  "The status bar draws the parts of a vim session in a text box (VIM [N], VIM [I], VIM [V], VIM [VL]), and the locked pages feature loads the vim bundle of the extension. A module of an older level draws the session as normal or insert mode, and refuses the bundle on the PDF viewer and Reader View.",
  "The status bar draws Replace mode of a vim session (VIM [R]). A module of an older level draws it as VIM [I].",
  "Caret mode started by v or gV over a selection on a parent-process about: page starts visual mode on that selection. A module of an older level starts caret mode and drops the selection.",
  "A typed :mode caret, visual, visual_line, insert or ignore line runs on an about: page, through the mode.start request.",
  "The status bar draws block visual mode of a vim session (VIM [VB]). A module of an older level draws it as VIM [V].",
  "An insert mode sequence such as jk, bound to a leave, send-Escape or which-key command, runs in a text field on a locked page. The state's insert table may hold sequence rows and the wait of `timeout`.",
  "The command line panel over a locked page or DevTools opens at the top, the center or the bottom, as the style and the cmdline_position setting say, as the line of a web page does.",
  "The media mode's key list is the root list of `which_key.keymap_modes.media`. A module of an older level draws no media key list, and `?` goes to the page.",
  "The status bar draws the strip look (`browser_bar_look` strip): joined colored sections with powerline separators. A module of an older level ignores the look and draws the flat bar.",
  "The which-key panel sizes each key box to its own key and shows a > on the selected row in the terminal look. A module of an older level fetches the same style file and draws the > too, but keeps the boxes at the 3ch minimum with ragged labels.",
  "The module finds the page of Firefox's AI chatbot sidebar, loads DesertFox's bundles into it by name and hides the browser's caret there. The page code of a locked page hides that caret too, in an email or number field in vim mode. A module of an older level shows two carets in such a field, and refuses the three chatbot page requests.",
  "The command line panel over a locked page or DevTools keeps Firefox from closing it on Escape once its page is alive, so the line's own Escape runs, and vim mode works in the line. A module of an older level closes the panel on Escape, and the line has no vim mode.",
  "Vim mode works in the search boxes of the history and bookmarks sidebars: the module sends the keys with the box's text to the extension and lands the edit it answers. A module of an older level has no vim mode there.",
  "The module jumps a tab's session history by a counted back or forward, clamped to its first and last entry, on every page. A module of an older level leaves the count to the page code, which does nothing past the end, or to single steps.",
  "The module holds every key typed while the command line panel opens, and the line's page asks for them once it can take keys itself. A module of an older level hands over only the text typed before the panel shows, and the keys typed until the page takes keys are lost.",
  "The module holds the keys typed right after a key of the strip's tab range that opens the command line. A module of an older level runs them in the strip or loses them.",
  "The module numbers each tab of the strip with its distance from the current one. A module of an older level ignores the setting and shows no number.",
];
// The computed constants here are marked pure, so a bundle that imports the protocol but reads no level, such as locked_shim.js under its size guard, drops this file.
export const MODULE_LEVEL = /* @__PURE__ */ (() => MODULE_LEVELS.length)();

// Each part of the module (desertfox-<part>.js), with the features it says and the lowest level that has each. The core's MODULE_PARTS lists the same parts.
// What each feature tells the extension:
// `bar` says the module built its status bar. `devtools_hints` says it runs hints in DevTools, so it may get the `hints.start` row. `devtools_visual` says it runs visual mode there, so it may get the `visual.start` row and the visual table. `bar_message` says the bar draws the `toast` of a tab, so a module without it keeps the desktop notice. `devtools_search` says it runs the Inspector search keys, so it may get the `search.` rows. `devtools_tools` says it runs the tool and tab keys there, so it may get the `tool.prefix`, `tab.next` and `tab.prev` rows. `page_hints` says it runs hints on Firefox's own pages. `firefox_pages` says it answers `firefox_page.open`. `pane_moves` says it answers `pane.move`. `pane_focus_down` says `pane.focus_direction` takes `down`. `which_key_root` says it shows the which-key root list.
// `hint_mode_keys`: the chrome and page sessions send each key as a token and the targets' texts (`chrome_hints.texts`).
// `hint_filters`: a page session takes the `buttons`, `every`, `prose`, `inputs`, `scrollable`, `headings` and `swipeable` filters and the `focus` action.
// `hint_states`: a page session takes the `hover`, `double_click` and `download` actions. The last two always wait for the user's Enter.
// `hint_texts`: a page session takes the `copy_text`, `copy_html` and `copy_selector` actions, each with the `every` filter, and `copy_image` with the `images` filter. A pick copies at most 64 KB of UTF-8, or a picture of at most 8 MB as PNG, to the clipboard and tells the extension only whether it worked.
// `visual_mode`: the module runs caret and visual mode on a parent-process about: page (`mode.caret`, `mode.visual`), so it may get the `mode.set` leaves for them and sends `visual.report`.
// `hint_links`: a page session takes the `filter` and `rapid` of `page_hints.collect`, the `window` action and a session that stays after a pick, and `page_links.read` answers the scope `picked:<session>`.
// `rapid_toggle`: a page session of a `background` or `yank` action takes `rapid` (0 or 1) on `chrome_hints.pick`, which says whether this pick leaves the session open, and on `chrome_hints.draw`, which says whether the key line shows "Space: rapid" or "Space: stop rapid". The session is then open for a Space toggle. A `tab` action is out: its pick selects the new tab, and that ends a page session.
// `mode_start`: the module answers `mode.start`, so a typed `:mode` line for caret, visual, visual line, insert or ignore mode starts that mode on a locked page.
// `insert_seq`: the state's `insert_keys` may hold rows with `keys`, a sequence of 2 to 4 tokens, and `insert_timeout_ms`. The module holds the first keys of a sequence back from a text field, and types them when the sequence breaks or the wait ends. The extension sends sequence rows only to a module with it, because an older module drops the whole table over a row without `key`.
// `caret_keep`: `mode.caret` takes `keep` 1, which starts visual mode on a selection that stands (a drag), the way v and gV do on a web page. Nothing gates on it: a module without it ignores the arg and starts caret mode.
// `caret_keys`: caret and visual mode on a parent-process about: page take their keys from the state's `caret_keys` tables, so the extension writes them.
// `hint_inspect`: with `hint_frames`, a page session takes the `inspect` action on the `frames` filter, and a pick opens the DevTools inspector on the picked frame element. The module refuses when DevTools is off or locked out for a page of the system.
// `hint_frames`: a page session takes the `frames` filter (the page's `iframe` and `<browser>` elements) with `focus`, `hover` and `yank`, and the module runs `frame.exit`. A frame pick moves the focus into the frame, sends a pointer move to the frame element only, or copies the frame's web address.
// `visual_hints`: a page session takes the `caret` and `visual` actions, each with the `prose` filter, on a parent-process about: page. A pick starts caret or visual mode on the picked element (`mode.caret`, `mode.visual`), so the extension sends them only to a module that also says `visual_mode`.
// `hint_media`: a page session takes the `media` filter (the page's `video` and `audio` elements) with `follow`, which plays or pauses the picked element, and `yank`, which copies its web address.
// `hint_media_mode`: the module runs the media mode on a locked page: `media.act` with `enter` and the actions of the mode, the state's `media_keys` table, and the `media_mode` page hint action on the `media` filter (`;M`).
// `media_which_key`: the media mode takes the `which_key` row action. Only a module with `hint_media_mode` says it.
// `media_which_key_root`: the media mode's key list is the root of `which_key.keymap_modes.media`. The extension sends no other copy, so a module without it draws no list and `?` goes to the page.
// `media_info`: the media mode takes the `info` action, and `notice.show` and the answer of `media.apply` carry the list `ns` for the notice `media_info`. Only a module with `hint_media_mode` says it.
// `hint_grab`: a page session takes the `grab` action, first with the `draggable` filter, whose pick holds the source and answers with the token of the target pass, then with the `drop` filter, whose pick waits for the user's Enter and drags the source onto the target.
// `hint_grab_move`: a page session takes the `grab_move` action, and `grab` and `grab_move` take every filter of GRAB_SOURCE_FILTERS for the source. A `grab_move` pick holds the source in the module's grab mode, which takes h j k l, [ and ], drops on Enter and cancels on Escape, and moves by the state's `grab_step_px`.
// `which_key_256`: the module takes up to MAX_WHICH_KEY_PANELS (256) panels in the which-key table. A module without it takes LEGACY_MAX_WHICH_KEY_PANELS and drops the whole table over that, so the extension trims to that count for it.
// `devtools_cmdline`: the module runs the `:` key in DevTools (`devtools_cmdline.ask`), so it may get the `cmdline.open` row.
// `cmdline_place`: `cmdline_panel.open` takes `place` (`bottom`, `top` or `center`). A module without it refuses the unknown arg as a wrong shape, so the extension sends no `place` to it and its line stays at the bottom. It sits in the `commands` part, not `devtools`: the panel file reports no part, and a failed DevTools part must not force a line to the bottom.
// `strip_find`: `/` in the vertical tab strip opens the command line as an incremental find of the strip's tabs (`strip_find.ask`, then `strip_find.search` on each key, Enter and Escape), and n and N move between the matches (`strip_find.report`). The extension sends the `sidebar.find_next` and `sidebar.find_prev` rows only to a module with this feature.
// `strip_tab_keys`: in the vertical tab strip `sidebar.duplicate` copies the focused tab in the background, next to it, and `sidebar.inert` takes its key and does nothing there and in the panels. In a tab range a key bound to `sidebar.move_down`, `sidebar.move_up` or `sidebar.inert` keeps the range. The extension sends the `sidebar.duplicate` rows only to a module with this feature. An older module gets the default `d` as `sidebar.close_item`, the meaning it had there, and no other duplicate row.
// `strip_marks`: in the vertical tab strip Space selects the focused tab in Firefox's own tab selection, and J and K move the focused tab or the selected tabs (`sidebar.select`, `sidebar.move_down`, `sidebar.move_up`). The extension sends those rows only to a module with this feature.
// `strip_drop`: in the vertical tab strip `sidebar.drop` moves the tabs selected with Space beside the focused row, through `tab_range.start` with the focused tab's id (`focus_tab_id`). The extension sends the `sidebar.drop` row only to a module with this feature, so an older module keeps `M` as `quickmark.add`.
// `strip_line_hold`: the module holds the keys typed after a tab range row marked `line`. Nothing gates on it: an older module skips the mark, and the extension sends it either way.
// `cmdline_hints`: the module answers `page_hints.start_line`, so the typed line `hint` (`;;`) starts a page hint session on a locked page.
// `item_mode`: the module runs item mode on its own about: pages: the `item` page hint action on the `lists` filter (`I`), `mode.item`, the state's `item_keys` tables and the `item` and `item_visual` modes of `visual.report`.
// `item_keys_2`: the module takes the item mode key rows of the tree keys (`za`, `zc`, `zo`) as dead keys, aligns downloads rows on `zt`, `zz` and `zb`, and redraws the box when the browser moves. The extension sends the tree key rows only to a module with this feature.
// `item_ranges`: item mode on the module's about: pages runs `open_background`, `open_range` and `toggle_range`. A module without it answers those keys with the `item_not_here` notice, and the extension sends the same rows to both.
// `popup_keymap`: the module walks Firefox's menus and panels by the state's `keymap_modes.popup` rows and draws `which_key.keymap_modes.popup`. A keymap mode with a feature has one of its own, so a module that runs one such surface on rows gets no rows for another.
// `macro_replay_stop`: on a tab the state's `replay` lists, the module holds the keys the tree binds until the replay ends and sends Escape as `macro.replay_stop`. Without it a replay on a locked page runs to its end or its first refusal.
// `macro_mode_keys`: the module answers `macro.mode_replay_step`, so a macro replayed on a locked page runs a key of the mode the module holds the tab in (the media mode first). Without it such a step stops the replay with "needs a page DesertFox runs on". A module reports mode keys while a macro records (`macro.mode_step`) with no feature, because an older extension drops a kind it does not know.
// `macro_replay`: the module answers `macro.replay_step`, so a macro replayed on a locked page runs its native steps (the scrolls, the marks, the page keys) there. Without it such a step stops the replay with "needs a page DesertFox runs on".
// `addon_panels`: the module answers `sidebar_panel.toggle_addon` and `sidebar_panel.list`, so `sidebar_panel.toggle` takes an add-on id and the command line completes over the add-ons that have a sidebar panel.
// `chat_ask`: the module answers `ai_chat.ask`, so the visual-mode key `ga` sends the selected text to the chatbot Firefox has set.
// `cmdline_escape`: the module sets `ignorekeys` on the command line panel when its page first reports its size, so Escape reaches the page and the page closes the panel itself. Vim mode in the line needs it.
// `cmdline_keys`: the module answers `cmdline_panel.take_keys` with the keys typed while the command line panel opened, so the page of the line asks for them.
// `vim_field`: the module sends `vim_field.keys` and `vim_field.end` for a vim session in a search box of the history or bookmarks sidebar, and shows its mode.
// `chat_page`: the module answers `chat_page.find`, `chat_page.load` and `chat_page.caret` for the page of the AI chatbot sidebar.
// `firefox_page_cache`: the module opens `cache` from the page list. A module without it refuses the name as a wrong shape, so the extension keeps the request from it.
// `which_key_ui_style_terminal`: the which-key panel knows the `terminal` ui style. A module without it would read that name as unknown and draw Reticle, so the extension leaves `ui_style` out of the state for it when the style is `terminal`.
// `which_key_ui_style_modern`: the which-key panel knows the `modern` ui style, with the same fallback as the terminal feature above.
// `hint_reload`: a chrome hint session or a page session reads its targets again, on `chrome_hints.reload` or on its own after a rapid pick, and sends them with their `read` number on `chrome_hints.targets` and `chrome_hints.texts`. A draw then names its read (`read`, 0 when left out), a key names the read that shows (a DevTools session that reads again on `devtools_hints.reload` names read 0 too, since a module can have this feature without that kind), and `reload: 1` on a draw puts "r: reload" in the key line.
// `context_menu`: the module answers `context_menu.open`, which opens Firefox's own context menu at a point of a web page, in the frame that holds the point.
// `hint_context_menu`: a page session on a locked page takes the `context_menu` action. A pick opens Firefox's own context menu at the target's center, with an event the module sends itself.
// `pdf_zoom`: the module answers `zoom.apply` with its own check for the PDF viewer and its own message to pdf.js. An older module calls `FullZoom._isPDFViewer` and `FullZoom.sendMessageToPDFViewer`, which Firefox 163 made private, so it does nothing on a PDF there. The extension sends the request either way.
// `bar_vim`: the bar knows the modes `vim`, `vim_insert`, `vim_visual` and `vim_visual_line` that a vim session reports, and draws VIM [N], VIM [I], VIM [V] and VIM [VL]. The extension names them in the state only for a module with it. For an older module the state says insert mode in place of any of them, because its bar skips a mode it does not know and would keep the old one.
// `bar_vim_replace`: the bar knows the mode `vim_replace` and draws VIM [R]. For a module with `bar_vim` and no `bar_vim_replace`, the state says `vim_insert` for Replace mode, because its bar skips a mode it does not know and would keep the last.
// `bar_vim_block`: the bar knows the mode `vim_visual_block` and draws VIM [VB]. For a module with `bar_vim` and no `bar_vim_block`, the state says `vim_visual` for block visual mode, because its bar skips a mode it does not know and would keep the last.
// `bar_strip`: the bar draws the strip look that `bar.look` names and reads the optional theme roles `bg_mantle`, `selection` and `fg_muted`. An older bar ignores both and draws the flat bar. Nothing gates on it: the extension sends the field either way.
// `relative_tab_numbers`: the module draws the numbers while the state's `relative_tab_numbers` is true. Nothing gates on it: an older module ignores the field, and the extension sends it either way. The row makes the update notice ask.
// `history_jump`: the module answers `page_history.go`, so a count above 1 on `page.back` and `page.forward` goes exactly that far through the tab's history on every page, and stops at the first or last entry. Without it the extension keeps the page code's jump and then single steps.
export const MODULE_FEATURES = {
  "chat-page": { chat_page: 24 },
  "chrome-hints": { page_hints: 1, cmdline_hints: 1, hint_mode_keys: 1, hint_links: 1, hint_filters: 1, hint_states: 1, hint_texts: 1, hint_frames: 1, hint_inspect: 1, hint_media: 1, rapid_toggle: 1, hint_reload: 1, visual_hints: 1, hint_context_menu: 12 },
  commands: { mode_keys: 1, macro_replay: 1, macro_mode_keys: 1, macro_replay_stop: 1, mode_start: 17, insert_seq: 19, cmdline_place: 20, cmdline_escape: 25, cmdline_keys: 28 },
  "context-menu": { context_menu: 12 },
  devtools: { devtools_tools: 1, devtools_cmdline: 1, devtools_search: 1, devtools_hints: 1, devtools_visual: 1 },
  "firefox-pages": { firefox_pages: 1, firefox_page_cache: 9 },
  grab: { hint_grab: 1, hint_grab_move: 1 },
  history: { history_jump: 27 },
  item: { item_mode: 1, item_keys_2: 1, item_ranges: 1 },
  media: { hint_media_mode: 1, media_which_key: 1, media_info: 1, media_which_key_root: 21 },
  panes: { pane_moves: 1, pane_focus_down: 1, addon_panels: 7, chat_ask: 8 },
  "popup-walk": { popup_keymap: 1 },
  sidebar: { strip_marks: 1, strip_tab_keys: 1, strip_find: 1, strip_range_rows: 3, strip_drop: 6, strip_line_hold: 29 },
  statusbar: { bar: 1, bar_message: 1, bar_vim: 14, bar_vim_replace: 15, bar_vim_block: 18, bar_strip: 22 },
  "tab-numbers": { relative_tab_numbers: 30 },
  visual: { visual_mode: 1, caret_keys: 1, caret_keep: 16 },
  "vim-field": { vim_field: 26 },
  whichkey: { which_key_root: 1, which_key_256: 1, which_key_ui_style: 5, which_key_ui_style_terminal: 10, which_key_ui_style_modern: 11, which_key_key_box: 23 },
  zoom: { pdf_zoom: 13 },
} as const satisfies Record<string, Record<string, number>>;
export type ModulePart = keyof typeof MODULE_FEATURES;
export type HelloFeature = { [part in ModulePart]: keyof (typeof MODULE_FEATURES)[part] }[ModulePart];

// The level this build needs for every feature: the highest minimum above. The notice, the settings line and the update page name it.
export const NEEDED_MODULE_LEVEL = /* @__PURE__ */ (() => Math.max(...Object.values(MODULE_FEATURES).flatMap((row) => Object.values(row))))();
