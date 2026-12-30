// DesertFox browser module, the core. Firefox loads it with browser privileges from its drop-in folder (`chrome.d`), once per browser window. See docs/design/browser_module.md.
// It takes DesertFox keys in the browser window on pages the extension cannot reach. It reads what to take from the extension's own `storage.session` (src/shared/browser_module_protocol.ts).
// It writes only its hello and the from-module message list, and reads the extension's requests from the from-extension list.
// Feature files (`desertfox-tabs-scroll.js` and later ones) run the commands. The core decides whether a key is DesertFox's to take here, and the feature that defined the key's command runs it.
//
// The file runs in two places. In a browser window it only hands the window to the core. The first window loads this same file into a system sandbox, which builds the core once per process.
// The core lives in the sandbox so that no listener the process keeps holds a closed window alive.
//
// The surface for feature files, on `Services.desertfox_browser_module` (a feature file sorts after this one in name order, so the core exists when it loads):
//   adopt(file_url)            In a window: load the feature file into the core sandbox, once per process. Only a file beside this one is taken.
//   define_command(id, spec)   In the sandbox: run command `id` when a key row names it. spec = { args: { name: { type: "int" | "optional_int" | "number" | "enum", values? } }, run(context), skips_live_page?(browser) }.
//                              The core checks every arg against `args` before `run`, and a row whose args fail is not taken.
//                              Where `skips_live_page` is true for a page DesertFox's own page code serves, a key walk from outside the page (the sidebar, DevTools) has no leaf of the command.
//                              context = { window, browser, tab, args, repeat, instant? }. `instant` (a macro replay) scrolls at once as a repeat does, but the step still counts as a first press.
//   add_frame_script(fn)       In the sandbox: load `fn` as a frame script into every tab, once, when the module turns on. The script stays loaded for the session, so it checks the pref itself.
//   add_frame_script_text(text)  The same for the text of a script, for a feature that tools/build_browser_module.ts generated: the bundled code is no one function. The text is the feature file's own, never from storage or a page.
//   add_process_script(fn)     In the sandbox: load `fn` as a process script into every content process, once, when the module turns on. A frame of another site runs in a process of its own, where no frame script of the tab runs. The script stays loaded for the session, so it checks the pref itself.
//   register_kind(kind, fn)    In the sandbox: answer the extension's requests of `kind`, a kind on the copy of EXTENSION_TO_MODULE_KINDS below.
//                              fn(args) gets checked args and returns { ok, error?, value? } or a promise of it. `value` is text, copied into the reply. A throw or a rejection replies with a fixed error.
//   send(kind, args, on_reply) In the sandbox: start a call to the extension, a kind on the copy of MODULE_TO_EXTENSION_KINDS. Returns { ok: true, id } or { ok: false, problem }.
//                              on_reply(reply), optional, hears the extension's checked reply { reply_to, ok, error?, value? } once. A reply that never comes is forgotten after MAX_AWAITED_REPLIES newer calls.
//   claim_devtools_keys(fn)    In the sandbox: the one feature that may take keys while the focus is in DevTools, docked or in its own window. Every other key there stays DevTools'.
//                              fn({ window, event, token }) runs only where the module may act (the pref, DesertFox, private access, the toolbar switch) and returns true when it took the key.
//                              From then on the core also attaches every DevTools toolbox window.
//   claim_mode_keys(fn, { remote? })  In the sandbox: a feature that runs a mode with keys of its own on a page (caret and visual mode, the media mode). fn({ window, browser, document, event, token }) sees a key before the rows and the taker, and returns true when it took the key, "page" to leave it to the page with no row or walk, anything else to pass it on.
//                              The claims are asked in the order they were made, and the first that takes the key wins. Each runs only where the module may act, with no text field focused and no feature holding the window's keys, and only on a page document in this process unless made with `remote: true`. For a page of another process `document` is null.
//   enter_mode(win, owner, leave, { holds_keys_of? })  In the sandbox: the feature named `owner` now runs the mode of `win`. The feature that ran it before gets its `leave()` called, so one mode holds a window at a time. Returns false for a bad owner or leave.
//                              `holds_keys_of`, a tab's <browser>: no normal key row runs in that tab until the mode ends, whatever mode the state shows.
//   leave_mode(win, owner)     In the sandbox: `owner`'s mode of `win` ended. A call by another owner does nothing.
//   mode_owner(win)            In the sandbox: the owner whose mode holds `win`, or undefined.
//   on_hello(fn)               In the sandbox: run `fn` each time the module says a new hello to a DesertFox (not a rewrite for a part that goes on or off), before that DesertFox can push anything, so a feature drops what an earlier DesertFox pushed.
//   watch_session(keys, fn)    In the sandbox: fn(key, value) on each change of one of `keys` in DesertFox's storage.session, through the core's one storage listener. Any number of features may watch the same key. `value` is undefined once the key is removed.
//   copy_text(text, win)       Copies text to the clipboard through the clipboard helper. A private window's copy is marked sensitive, which Firefox treats as private data.
//   private_load_context(win)  The window's nsILoadContext when the window is private, else null. `Transferable.init` takes it, so a clipboard copy from a private window is marked private. `win` is a chrome window or a page's window.
//   define_window_op(op, run)  In the sandbox: run a window key of `op` (WINDOW_KEY_OPS below), in a browser window or a DevTools window. run(win, direction) gives { ok } or { ok: false, notice }, at once, with a checked direction. The first one per op stays. While no feature defines the op of a row, its chord keeps what Firefox does with it.
//   on_window_key(fn)          In the sandbox: fn(win) runs when the core takes a window key in `win`, before it acts. The feature drops what it holds half typed there, and returns true to keep the window's keys: the chord is then spent and moves nothing.
//   log_once(text)             One line in the browser console per distinct text.
//   set_hello_flag(part, on)   Anywhere: say whether a part on MODULE_PARTS below runs. The core writes the hello, so it keeps one writer. Returns false for another name or a value that is not a boolean, and never throws. The name stays: a window opened between an update and the restart calls the old core from the new status bar and which-key files.
//   watch_commands(fn)         In the sandbox: fn(id, args, context) runs before each command a key ran, with the args checked, and a throw is logged. A feature that has to act first (the jump list notes the place a jump leaves) uses it.
//   take_keys(taker)           In the sandbox: the one feature that matches keys itself (desertfox-commands.js). taker = { key(context), field_key(context)?, reset(win?), pending(win), claim_line_keys(win, options)?, take_cancelled_line(win)?, hold_line_keys(win, options)?, line_key(win, event)?, ignores(browser)?, passes_next(browser)?, holds_line(win)?, replays(win)?, walk(context, options)? }. walk backs key_walk below. claim_line_keys and take_cancelled_line back the calls of those names, hold_line_keys backs send_key, and line_key takes a key of a window with a hold and returns whether it did. passes_next says the tab's next key goes to the page, and holds_line that the window's keys wait for a command line: a window key leaves both alone. replays says a macro replay holds the selected tab's keys, and then a window key is spent. ignores says the tab passes every key to the page, so a taker with no field_key leaves Escape alone there.
//                              key gets every key the module may take on a page, after the guards, while no text field has the focus: context = { window, browser, tab, event, tree, row_runs, in_field, insert_keys }, `tree` the state's raw tree or undefined,
//                              `row_runs` whether a single-key row would run the key, `in_field` false here, `insert_keys` the state's insert table as a Map of key token to command id, or undefined. It returns true when it took the key (the core then stops it), false to leave it to the page, undefined to let the rows decide.
//                              field_key gets the same context, with `in_field` true, for a key typed while a text field has the focus (the one predicate is in_field below). It is the one place that decides which keys a field does not give the page. It returns true to take the key and anything else to leave it to the page, and the rows never run in a field.
//                              `insert_seqs` is the state's insert sequences as a list of { keys, id } (empty without any) and `insert_timeout_ms` the wait of `timeout`, or undefined.
//                              The core does not reset the taker for a key in a field: field_key does that itself. A taker with no field_key keeps the old rule: the core resets it, passes every key in a field, and blurs the field on a plain Escape itself.
//                              reset(win) drops what the taker holds half typed in `win`, or in every window with no `win`: the core calls it for a key a guard refused and when the module or the toolbar switch goes off.
//   run_command(id, args, context)  In the sandbox: run a command a feature defined, with its args checked as for a row. Returns false when no feature defines it or the args do not fit, the promise its run returned when it returned one ({ ok, error? } when it settles), else true.
//   module_pending(win)        Anywhere: the keys the taker holds half typed in that window's selected tab, as { keys, count?, held? }, else the keys of set_pending_keys, or undefined. The which-key feature reads it.
//   watch_pending(fn)          Anywhere: fn(win) after each key the taker saw and each reset, with `win` undefined for a reset of every window, so a feature can follow module_pending. Returns the call that stops it.
//   set_pending_keys(win, source, keys, { held? })  In the sandbox: the keys a feature that matches its own table holds half typed in `win`, so the which-key panel lists what can follow. `source` is one of PENDING_SOURCES below and picks the panel set, `keys` a token list, or undefined to clear that source's keys only.
//                              Setting keys resets the taker's walk in `win`, so the newer keys win. module_pending gives them as { keys, source, held? } while the taker holds no keys there and the selected tab is the one they were set on. A key the taker sees in the window drops them. Returns false for a source or keys it refuses.
//                              A listener that throws is logged and the key goes on.
//   watch_root_list(fn)        Anywhere: fn(win, shown, which) when `win` should show the which-key root list (`shown` true) or hide it (false), and returns true when it drew the list (show_root_list returns whether any watcher did). A key that ran `help.whichkey` shows it. The core defines that command itself for the which-key feature to answer. Returns the call that stops it.
//   show_root_list(win, which) In the sandbox: show the root list in `win` (with `which` "hint", the hint mode key list, `keymap:<mode>` that keymap mode's root list), as the key does, for a feature that opens it outside the key walk (a hint session, a one-shot prefix). The next keydown in `win` closes it.
//   hide_root_list(win)        In the sandbox: hide it again, for a caller that closes it before a key does.
//   key_walk(win, { group?, on_reply?, on_line_end?, hint_leaves?, once?, return_focus_to?, run_native?, forward?, hint_start?, hint_paths?, modes?, root_list?, covers_page? })  In the sandbox: one key sequence of the selected tab's tree (its site rules' tree first), for a feature that holds the window's keys itself. It shows the which-key root list until the first key, unless `group` is set or `root_list` is false. Undefined when the module may not act, DesertFox is off there or the taker has no walk.
//                              Returns the taker's { feed(event), end() } (see `once_walk` in browser_module/sources/commands.js). `group` is a prefix the walk starts inside, `on_reply` hears the reply to a forwarded leaf, `on_line_end` is send_key's, for a line key.
//                              `hint_leaves: true` makes the hint keys act as they do on the tab's page, for a walk the page's own keys started. `return_focus_to` is the element that had the focus: the focus goes back to it after the leaf, by the one rule every one-shot shares.
//                              `run_native`, `forward`, `hint_start` and `hint_paths` let a caller outside the page run the native, forward and hint leaves on its own target, and `modes` lets the tab's modes take a key first (see `once_walk`). The print dialog feature uses them. It also sets `covers_page`: its walk keeps the commands that `skips_live_page` leaves out, because it runs `page.follow` on its own preview.
//                              The which-key panels follow it: the root list shows at once when there is no group, until the first key or the end.
//   send_key(win, kind, args, { opens_line?, event?, on_reply?, on_line_end? })  In the sandbox: `send` for a key typed in `win`, and the one way to send a key that can open the command line. With `opens_line` true every later key of `win` is held for the line, from before the send until the reply, so none runs as a command. `event` is the key's own keydown, which such a key must have: the hold drops its auto-repeats, and a key typed in another place the user moved the focus to ends the hold and goes there.
//                              The hold ends as claim_line_keys says, and at once when the send fails. The opener of the line takes it over. `on_reply` runs after it is settled. `on_line_end(why)` is for a caller that holds the window's keys itself: "taken" when a line in the page took the text, "escape" when Escape cancelled the line. Returns what `send` returns.
//   claim_line_keys(win, { from?, on_escape?, keeps? })  In the sandbox: for the opener of the line. Every key of `win` is now held for it, as a list of key tokens, with the keys held since the key that asked for it (send_key). `from` is the window that key was typed in, when it is another one.
//                              Returns { take(), end() }: take gives the tokens once and ends the hold, end drops them. The hold also ends on its time limit, a tab switch, the window closing or losing the focus, Escape (on_escape() runs then) and a key for which keeps(event) is false. Without on_escape, Escape cancels the line that was asked for.
//   take_cancelled_line(win)   In the sandbox: the opener of a line asks it first. True, once for each, when Escape cancelled a line that `win` asked for, so the opener opens none.
//   tab_of_toolbox_address(address, win)  In the sandbox: the tab of `win` that a toolbox opened as a tab inspects, from its address `about:devtools-toolbox?type=tab&id=<browser id>`, or undefined. Only the parameters `type` and `id` count, so a remote target (`remoteId`) maps to nothing, and only a tab of `win` itself.
//   may_act(win)               In the sandbox: whether the module may act in `win` at all (the pref, DesertFox running, private access, a valid state with the switch on), short of a page.
//   on_shut_down(fn)           In the sandbox: run `fn` when the module turns off for the session, so a feature takes its own listeners down.
//   sidebar_row(win, keys)     In the sandbox: the sidebar table's row for `keys` (one or two key tokens) as { id }, { prefix: true } when they begin a longer row, else undefined. Undefined too whenever may_act(win) is false.
//   insert_row(win, token)     In the sandbox: the command id the state's insert table binds to the key `token` (as the taker's field_key reads it), else undefined. Undefined with no insert table, and whenever may_act(win) is false.
//   tab_range_row(win, keys)   In the sandbox: the strip's tab range table's row for `keys`, as sidebar_row gives it, with { kind } in place of { id }, and `line: true` for a key that opens the command line.
//   keymap_mode_rows(win, mode)  In the sandbox: the state's frozen rows [{ keys, op }] of the keymap mode `mode` (KEYMAP_MODE_OPS below), each op one of that mode's list. Undefined when the state has no good table for it, and whenever may_act(win) is false: the surface then keeps its fixed keys.
//   sidebar_keys_for(win, id)  In the sandbox: the keys of the sidebar table's first row that runs the command `id`, or undefined, and undefined whenever may_act(win) is false.
//   tab_range_end(win)         In the sandbox: the keys of the range table's first `end` row, or undefined, and undefined whenever may_act(win) is false.
//   scope_tree(win)            In the sandbox: the state's raw tree of the keys a locked page runs, or undefined, and undefined whenever may_act(win) is false. A feature reads it as data, never trusting its shape.
//   module_once(win)           Anywhere: true while a key_walk started with `once` waits for its one command in that window. The status bar shows the return mode in parentheses then.
//   walk_tree(win)             In the sandbox: the raw tree key_walk walks in `win` now without `covers_page`, the selected tab's site rule tree first, or undefined where key_walk gives no walk for the tree. Read as data, as scope_tree.
//   normal_once_keys(win)      In the sandbox: the chords bound to the one-shot normal prefix, or [] whenever may_act(win) is false.
//   pane_groups(win)           In the sandbox: the one-key prefixes that open the pane group, from the state, or ["e"] when it names none.
//   sidebar_groups(win)        In the sandbox: the one-key prefixes of container keys the vertical tab strip walks on the focused tab, from the state, or [] when it names none.
//   focus_keys(win)            In the sandbox: the tree's key paths whose command moves the focus on purpose, or [] whenever may_act(win) is false.
//   chrome_hint_keys(win)      In the sandbox: the key token lists of the `hint.browser` bindings, or [] whenever may_act(win) is false.
//   hint_mode_keys(win)        In the sandbox: a Map of the hint mode keys a session acts on itself, key token to "escape" or "whichkey". Undefined when the extension does not run hint mode keys or may_act(win) is false.
//   token_of(event)            In the sandbox: the key token of a key event, as a key row names it, or null for a modifier alone.
//   is_field(element)          In the sandbox: whether `element` is a text field, the rule the core's own key gate uses.
//   deep_active(doc)           In the sandbox: the element with the focus in `doc`, followed into shadow roots.
//   focused_element(win)       In the sandbox: the element with the focus in `win`, followed into shadow roots and frames of this process.
//   toolbox_place(win, element)  In the sandbox: where `element` sits in DevTools short of a window of its own: "docked" (under a toolbox frame, a DevTools window's too), "tab" (a toolbox opened as a tab) or undefined.
//   blur_field(context)        In the sandbox: drop the focus from the text field a key of `context` (as the taker gets it) was typed in, as a plain Escape does. Returns whether a field was blurred: false for design mode, a field in an iframe of a remote page and a subdialog, which keep their Escape.
//   send_escape(context)       In the sandbox: send the page an Escape keydown and keyup, from the focused element, as `page.send_key` does. They are trusted on a system page, so `on_key` skips them while the module sends. Returns whether it was sent.
//   ime_in_field(win)          In the sandbox: whether the window's input state says a text field has the focus, which covers a field in a page of another process.
//   type_key(win, key, still_holds, { menu_owns_keys })  In the sandbox: type `key` (an arrow key, Home, End or Enter) into `win` once the current key event is over, if `still_holds()` is then true.
//                              Returns false and types nothing for another key, or with the focus in a text field or DevTools.
//                              `menu_owns_keys: true` asks to type with the focus in a field while a menu that takes keys is open, as such a menu takes the field's keys anyway. The core checks for the menu itself, at the call and again when it types.
//   hold_keys(win, owner)      In the sandbox: claim every key of `win` for the feature named `owner`, and return true. Returns false and claims nothing while another owner holds the window.
//                              A feature's key listener leaves a key alone while another owner holds its window.
//                              Listener order cannot settle this, because Firefox calls the newest window watcher first.
//   release_keys(win, owner)   In the sandbox: end `owner`'s hold on `win`. A release by another owner does nothing.
//   keys_held_by(win)          In the sandbox: the owner holding the keys of `win`, or undefined.
//   walking_panel(panel)       In the sandbox: whether the popup walk takes the keys of this open panel (the multi-view panels, the downloads list, the sidebar's More tools). The sidebar feature reads the same rule, so the two cannot differ.
//   share_hint_drawing(drawing)  In the sandbox: chrome hints lend their label drawing (the layer, the label checks, a whole draw from its parts) and their reads (the target numbers, the reload on `r`), so other hints draw and reload alike. The first one stays.
//   hint_drawing()             In the sandbox: that drawing, or undefined while no feature lent one.
//   open_focus_turn(win, { place, owns, opened_tabs_keep_focus?, event? })  In the sandbox: a command typed in the sidebar started. A tab switch before the returned function runs (the command's answer) gives the focus back to the element that had it. `place` names the place, `owns(element)` says whether an element is in it. `event` is the key now in hand, which is the command's own and ends nothing.
//   end_focus_turn(win)        In the sandbox: the focus moves on purpose now, so no tab switch takes it back.
//   share_locked_page_rule(rule)  In the sandbox: the locked pages feature lends its page rule, rule = { hint_notice(browser, win) }, so the key taker knows where hints cannot run now or run as page hints. The first one stays.
//   locked_page_rule()         In the sandbox: that rule, or undefined while no feature lent one.
//   share_page_hints(entry)    In the sandbox: chrome hints lend their start on Firefox's own pages, entry = { handles(browser), start({ window, browser, event, keys, count }), start_sidebar({ window, event, keys }), match_binding(bindings, held, event), press(win, element), open_link(win, element, where), grants(win, element), press_content(win, browser, box, remote), open_content_link(win, browser, address, where) }, so the key taker can start hints there and the sidebar feature can start them from its panels and the strip. `press` lets item mode click an element of its item as a pick does, an element that grants waiting for the user's Enter. `open_link` opens the web link `element` in a background tab or here, and `grants` says whether a pick of the element waits for the user's Enter, for item mode's range keys. `press_content` and `open_content_link` do the same for a restricted host's row, which its frame script holds. The first one stays.
//   page_hints()               In the sandbox: that entry, or undefined while no feature lent one.
//   hint_reload_wanted(win)    In the sandbox: whether the state says the extension takes a second read of a hint session's targets, and false whenever may_act(win) is false.
//   page_hints_wanted(win)     In the sandbox: whether the state says the extension answers a page hint start, and false whenever may_act(win) is false.
//   share_content_pages(route)  In the sandbox: the content hints feature lends its route to pages in a content process, route = { labels(browser), refuses(browser), collect(win, browser, action), links(browser, scope), excluded_host(host), web_address(text) }, so chrome hints and the locked page rule reach them. The first one stays.
//   content_pages()            In the sandbox: that route, or undefined while no feature lent one.
//   share_print_panes(panes)   In the sandbox: the print dialog feature lends panes(win, browser), the panes of the print dialog that shows over a tab's browser as [{ root, focus() }], the settings first, or undefined with none. focus says whether the pane took the focus. The first one stays.
//   print_panes(win, browser)  In the sandbox: those panes, or undefined with no print dialog there or while no feature lent them.
//   share_grab(grab)           In the sandbox: the grab feature lends its drag, grab = { drag(source, target), hold(win, browser, element), hold_remote(win, browser, inner) }, so chrome hints drop on a page of this process and hand a `;Gg` pick to the grab mode.
//                              `drag` gives a promise of whether the page took the drop. `hold` presses an element of this process, `hold_remote` takes over the element a tab's frame script pressed, and each answers { ok, error? }. The first one stays.
//   grab()                     In the sandbox: that drag, or undefined while no feature lent one.
//   share_item_lists(lists)    In the sandbox: the item feature lends its row table's lists, lists = { lists(doc), content_lists(win, browser) }, the list roots of a page of its table and a promise of a restricted host's lists from its frame script, so chrome hints label them for `I`. The first one stays.
//   item_lists()               In the sandbox: those lists, or undefined while no feature lent them.
//   share_sidebar_lists(lists)  In the sandbox: the sidebar feature lends its panel focus, lists = { focus(win), drop(win) }, so the pane feature opens a panel on its list. `focus` moves the focus from the panel's search box to the list, now or when the list renders, and answers false for a panel it does not know. `drop` ends such a wait. The first one stays.
//   sidebar_lists()            In the sandbox: that focus, or undefined while no feature lent one.
//   share_vim_field(field)     In the sandbox: the vim field feature lends key(win, event, token), the vim session of a search box in the history or bookmarks sidebar, so the sidebar feature hands it a key typed in a panel's text field before its own field keys. It returns true when it took the key. The first one stays.
//   vim_field()                In the sandbox: that field, or undefined while no feature lent one.
//   vim_field_keys(win)        In the sandbox: the state's keys of such a session, frozen { escape, enter, leave, chords }, or undefined with none, and whenever may_act(win) is false.
//   share_chat_ask(ask)       In the sandbox: the pane feature lends ask(prompt, text), the ask of `ai_chat.ask` for a feature that has the selected text itself (visual mode on a locked page). It gives a promise of { ok: true } or { ok: false, error, code }, `code` the place of the refusal in CHAT_REFUSALS of the pane feature. The first one stays.
//   chat_ask()                In the sandbox: that ask, or undefined while no feature lent one.
//   share_workspace_ask(ask)   In the sandbox: the workspace rows feature lends ask(win, on_rows), which asks the extension once for the live workspace rows of `win` and calls on_rows(rows) with the checked rows, a Map of slot to { text, current, muted }, only on a good reply. The first one stays.
//   workspace_ask()            Anywhere: that ask, or undefined while no feature lent one. The which-key feature reads it.
//   share_keymap_modes(matcher)  In the sandbox: the commands feature lends the shared matcher for the keymap modes, matcher = { feed(win, mode, event), reset(win, mode?) }, so a surface walks the state's rows of its mode.
//                              feed gives { op } for a row the key ends, { pending: true } for keys that begin a longer row, and undefined for a key no row takes or a mode with no rows. It reports the half-typed keys itself (set_pending_keys with the source `keymap:<mode>`), and starts again when another source took the pending keys.
//                              reset drops what `win` holds half typed, of `mode` only when given. A surface calls it when its surface opens or closes. The first one stays.
//   keymap_modes()             In the sandbox: that matcher, or undefined while no feature lent one.
//   share_macro_report(report)  In the sandbox: the commands feature lends its macro reporter, report(win, browser, mode, keys, count, event), which sends a key of a mode (MACRO_MODES below) as `macro.mode_step` while a macro records in the window's privacy. The first one stays.
//   macro_report(win, browser, mode, keys, count, event)  In the sandbox: a mode's own key ran: `keys` the tokens of its row, `count` the typed count or 0, `event` the keydown. Nothing without a lent reporter.
//   define_mode_replay(owner, { modes, run })  In the sandbox: the feature `owner` (as enter_mode names it) replays a macro step in its `modes`. run({ window, browser, tab, rows, count }) gets a Map of each of its modes to the key tokens of the row that runs the step there, runs the row of the mode it holds the window in, and gives { ok, error? } or its promise. The first one per owner stays.
//   mode_replays()             In the sandbox: a Map of owner to { modes, run }, for the commands feature's `macro.mode_replay_step`.
//   keep_picked_links(tag, pairs, tab)  In the sandbox: a copy pick of a page hint session leaves its [address, text] pairs here, under the session's number and the tab it was picked in. A later call replaces them.
//   take_picked_links(tag, tab)  In the sandbox: those pairs once, for `page_links.read` with the scope `picked:<tag>`, only for the same session and tab, or undefined.
// A feature file either lets an error in its start throw, and the core then turns the module off for the session, or undoes its own start and stays off alone. Either way no half of a feature takes keys.
//
// It never makes a network request and never runs code it reads from storage: a key row names a command from the fixed list the feature files define, with checked args.

(function desertfox_browser_module_core(scope) {
  "use strict";
  // Where every window and feature file finds the core. `Services` is one object for the whole parent process.
  const HOLDER = "desertfox_browser_module";
  const OFF = "off";
  const LOG_PREFIX = "DesertFox browser module: ";

  // Startup safety: nothing here may throw into the loader, and one failure turns the module off for the session.
  const turn_off = (error) => {
    try {
      const core = Services[HOLDER];
      Services[HOLDER] = OFF;
      if (typeof core === "object" && core !== null) core.shut_down();
      Components.utils.reportError(`${LOG_PREFIX}turned off for this session: ${error}`);
    } catch (_) {
      // Nothing is left to report with.
    }
  };

  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      if (Services[HOLDER] === undefined) {
        const sandbox = Components.utils.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { sandboxName: "DesertFox browser module", wantGlobalProperties: ["ChromeUtils", "TextEncoder"] });
        Services.scriptloader.loadSubScriptWithOptions(own_file_url(), { target: sandbox, ignoreCache: true, allowUnsafeURL: true });
      }
      const core = Services[HOLDER];
      if (typeof core === "object" && core !== null) core.attach(scope);
    } catch (error) {
      turn_off(error);
    }
    return;
  }

  try {
    Services[HOLDER] = build_core(scope);
  } catch (error) {
    turn_off(error);
  }

  // A loader can name a file `a -> b` when it chains loads. The last part is this file.
  function own_file_url() {
    return Components.stack.filename.split(" -> ").pop();
  }

  function build_core(sandbox) {
    // A copy of the names, the version, the limits and the kind lists in src/shared/browser_module_protocol.ts. test/browser_module/core.test.ts keeps them equal.
    const EXTENSION_ID = "desertfox@uhs-robert";
    const PROTOCOL_VERSION = 1;
    const STATE_STORAGE_KEY = "desertfox_browser_module_state";
    const HELLO_STORAGE_KEY = "desertfox_browser_module_hello";
    const FROM_EXTENSION_STORAGE_KEY = "desertfox_browser_module_from_extension";
    const FROM_MODULE_STORAGE_KEY = "desertfox_browser_module_from_module";
    const MAX_KEY_ROWS = 32;
    // The range table (`tab_range_keys`) holds more: every action key and a row per container key. The extension sends this many from module level 3 on.
    const MAX_TAB_RANGE_ROWS = 64;
    const MAX_SIDEBAR_KEY_TOKENS = 2;
    const MAX_NORMAL_ONCE_KEYS = 4;
    const MAX_FOCUS_KEYS = 64;
    const DEFAULT_PANE_GROUPS = ["e"];
    const MAX_PANE_GROUPS = 4;
    const MAX_SIDEBAR_GROUPS = 4;
    const MAX_SEQUENCE_KEYS = 8;
    const MAX_INSERT_KEY_ROWS = 8;
    const MAX_INSERT_SEQUENCE_KEYS = 4;
    const MAX_INSERT_TIMEOUT_MS = 10000;
    const INSERT_SEQUENCE_COMMAND_IDS = ["mode.escape", "page.send_key", "help.whichkey"];
    const INSERT_KEY_COMMAND_IDS = ["mode.escape", "page.send_key", "help.whichkey", "register.paste"];
    const MAX_CHROME_HINT_BINDINGS = 4;
    const MAX_CHROME_HINT_KEY_TOKENS = 4;
    const HINT_MODE_KEY_OPS = ["escape", "whichkey"];
    const MAX_HINT_MODE_KEYS = 16;
    const MAX_STATE_TABS = 1024;
    const MAX_ADDRESS_TREES = 8;
    const MAX_ADDRESS_TREE_SITES = 32;
    const MAX_MESSAGES = 16;
    const MAX_MESSAGE_LIST_BYTES = 4096;
    const MAX_ERROR_CHARS = 120;
    const DEFAULT_MAX_AGE_MS = 2000;
    const MAX_KIND_BYTES = 65536;
    const MESSAGE_ENVELOPE_BYTES = 512;
    const MAX_RESIZE_STEPS = 20;
    const PANE_REGIONS = ["sidebar", "page", "split", "devtools"];
    const SIDEBAR_PANELS = ["bookmarks", "history", "synced_tabs", "open_tabs", "ai_chat"];
    const MAX_ADDON_ID_CHARS = 128;
    const ADDON_ID_PATTERN = "^(\\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\\}|[A-Za-z0-9._-]*@[A-Za-z0-9._-]+)$";
    const DOCUMENT_UUID_PATTERN = "^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$";
    const BUNDLE_NAMES = ["hints", "caret", "whichkey", "cmdline", "ui", "page", "text", "editor", "site_actions", "grab", "vim", "item", "item_act", "tree", "next_page", "vim_virtual", "vim_rich", "vim_block", "vim_editor"];
    const CHAT_PROMPTS = ["summarize", "explain", "quiz", "proofread"];
    const MAX_CHAT_TEXT_CHARS = 8192;
    const PANE_FOCUS_DIRECTIONS = ["left", "right", "up", "down"];
    const PANE_RESIZE_AXES = ["width", "height"];
    const DEVTOOLS_ACTIONS = ["tree.down", "tree.up", "tree.collapse", "tree.expand", "hints.start", "visual.start", "search.focus", "search.next", "search.prev", "tool.prefix", "tab.next", "tab.prev", "cmdline.open"];
    const MAX_DEVTOOLS_KEY_ROWS = 16;
    const DEVTOOLS_VISUAL_OPS = ["char.back", "char.forward", "line.down", "line.up", "word.forward", "word.back", "line.start", "line.end", "copy"];
    const MAX_DEVTOOLS_VISUAL_ROWS = 16;
    const PAGE_HINT_ACTIONS = ["follow", "tab", "background", "yank", "window", "focus", "hover", "double_click", "download", "copy_text", "copy_html", "copy_selector", "copy_image", "caret", "visual", "inspect", "grab", "media_mode", "grab_move", "item", "context_menu"];
    const PAGE_HINT_FILTERS = ["links", "images", "buttons", "every", "prose", "inputs", "scrollable", "headings", "swipeable", "frames", "media", "draggable", "drop", "lists"];
    const MODULE_FIREFOX_PAGES = ["settings", "settings-general", "settings-home", "settings-search", "settings-privacy", "settings-sync", "addons", "downloads", "config", "profiles", "support", "debugging", "processes", "memory", "policies", "crashes", "protections", "cache", "addons-shortcuts"];
    const FIREFOX_PAGE_WHERE = ["tab", "here"];
    const POSITION_OPS = ["mark.set", "mark.jump", "mark.next", "mark.prev", "jump.push", "jump.older", "jump.newer"];
    const VISUAL_REPORT_MODES = ["normal", "caret", "visual", "visual_line", "item", "item_visual"];
    const START_MODES = ["caret", "visual", "visual_line", "insert", "ignore"];
    const MACRO_MODES = ["caret", "visual", "visual_line", "item", "item_visual", "media"];
    const MODULE_NOTICE_IDS = ["copied_chars", "media_playing", "media_paused", "media_speed", "media_volume", "media_volume_muted", "media_seek", "media_pip_on", "media_pip_off", "media_fullscreen_on", "media_fullscreen_off", "media_none", "media_no_video", "media_play_blocked", "media_pip_refused", "media_fullscreen_refused", "media_failed", "media_no_next", "media_no_previous", "media_count_refused", "grab_dropped", "grab_ignored", "media_muted", "media_unmuted", "media_loop_on", "media_loop_off", "media_captions_on", "media_captions_off", "media_no_captions", "media_frame", "media_no_quality", "media_mode_on", "media_info", "grab_keys", "grab_step", "grab_step_range", "item_not_here", "item_no_link", "item_range_refused", "pane_none_left", "pane_none_right", "pane_none_up", "pane_none_down", "pane_stayed", "page_no_next", "page_no_previous", "chat_too_long", "chat_refused"];
    const ZOOM_STEPS = ["in", "out", "reset"];
    const MAX_ZOOM_TIMES = 10;
    const MAX_HISTORY_STEPS = 999999;
    const VIM_FIELD_PLACES = ["history", "bookmarks"];
    const VIM_FIELD_OPS = ["keys", "back"];
    const MAX_VIM_FIELD_KEYS = 16;
    const MAX_VIM_FIELD_TEXT = 1000;
    const MODULE_MEDIA_ACTIONS = ["play_pause", "speed", "volume", "seek", "pip", "fullscreen", "skip", "enter", "mute", "loop", "captions", "frame", "info"];
    const MODULE_MEDIA_VALUES = ["up", "down", "reset", "end", "percent", "next", "previous"];
    const MAX_NOTICE_COUNT = 1000000;
    const MAX_NOTICE_COUNTS = 6;
    const TAB_RANGE_KEY_KINDS = ["move", "act", "end"];
    const WINDOW_KEY_OPS = ["pane.focus_toward"];
    const MAX_WINDOW_KEYS = 16;
    const KEYMAP_MODE_OPS = { popup: ["down", "up", "left", "right", "first", "last", "activate", "close", "which_key"], devtools: ["down", "up", "collapse", "expand", "first", "last", "hints", "visual", "search_focus", "search_next", "search_prev", "tool_next", "tool_prev", "tab_next", "tab_prev", "cmdline", "which_key"] };
    const EXTENSION_TO_MODULE_KINDS = {
      page_push: { args: { tab_id: "int", document_id: "optional_int", message: "text", surface: "optional_int" }, reply: true, max_bytes: 65536, max_age_ms: 10000 },
      "pane.split_new_tab": { args: {}, reply: true, max_bytes: 256 },
      "pane.split_next_tab": { args: {}, reply: true, max_bytes: 256 },
      "pane.unsplit": { args: {}, reply: true, max_bytes: 256 },
      "pane.close_both": { args: {}, reply: true, max_bytes: 256 },
      "pane.resize": { args: { steps: "step" }, reply: true, max_bytes: 256 },
      "pane.resize_focused": { args: { axis: "resize_axis", steps: "step" }, reply: true, max_bytes: 256 },
      "pane.focus_region": { args: { region: "region" }, reply: true, max_bytes: 256 },
      "pane.focus_direction": { args: { direction: "direction" }, reply: true, max_bytes: 256 },
      "pane.focus_toward": { args: { direction: "focus_direction" }, reply: true, max_bytes: 256 },
      "pane.equalize": { args: {}, reply: true, max_bytes: 256 },
      "pane.move": { args: { direction: "move_direction" }, reply: true, max_bytes: 256 },
      "sidebar_panel.toggle": { args: { panel: "sidebar_panel" }, reply: true, max_bytes: 256 },
      "sidebar_panel.close": { args: {}, reply: true, max_bytes: 256 },
      "sidebar_panel.toggle_addon": { args: { addon: "addon_id" }, reply: true, max_bytes: 512 },
      "sidebar_panel.list": { args: {}, reply: true, max_bytes: 16384 },
      "ai_chat.ask": { args: { prompt: "chat_prompt", text: "chat_text", tab_id: "optional_int" }, reply: true, max_bytes: 33792 },
      "chat_page.find": { args: { document: "document_uuid" }, reply: true, max_bytes: 256 },
      "chat_page.load": { args: { document: "document_uuid", bundle: "bundle", retry: "optional_int" }, reply: true, max_bytes: 256 },
      "chat_page.caret": { args: { document: "document_uuid", hidden: "int" }, reply: true, max_bytes: 256 },
      "address_bar.open": { args: { text: "text", tab_id: "optional_int" }, reply: true, max_bytes: 4096 },
      "cmdline_panel.open": { args: { tab_id: "int", strip: "optional_int", place: "optional_text" }, reply: true, max_bytes: 256 },
      "cmdline_panel.take_keys": { args: { panel: "document_uuid" }, reply: true, max_bytes: 2048, scrub: true },
      "chrome_hints.collect": { args: { session: "int", window_id: "int", colors: "text" }, reply: true, max_bytes: 1024 },
      "chrome_hints.collect_here": { args: { session: "int", start: "int", colors: "text" }, reply: true, max_bytes: 1024 },
      "chrome_hints.draw": { args: { session: "int", gen: "int", part: "int", parts: "int", typed: "text", labels: "text", query: "optional_text", active: "optional_int", key_line: "optional_int", rapid: "optional_int", read: "optional_int", reload: "optional_int" }, reply: false, max_bytes: 4096 },
      "chrome_hints.pick": { args: { session: "int", id: "int", rapid: "optional_int" }, reply: true, max_bytes: 256 },
      "chrome_hints.clear": { args: { session: "int" }, reply: false, max_bytes: 256 },
      "chrome_hints.reload": { args: { session: "int", read: "int" }, reply: true, max_bytes: 256 },
      "page_hints.collect": { args: { session: "int", start: "int", action: "page_hint_action", colors: "text", filter: "page_hint_filter", rapid: "optional_int" }, reply: true, max_bytes: 1024 },
      "page_hints.start_line": { args: { tab_id: "int" }, reply: true, max_bytes: 256 },
      "mode.start": { args: { tab_id: "int", mode: "start_mode" }, reply: true, max_bytes: 256 },
      "devtools.keys": { args: { keys: "devtools_keys" }, reply: false, max_bytes: 1024, max_age_ms: 86400000 },
      "devtools_hints.collect": { args: { session: "int", ask: "int", colors: "text" }, reply: true, max_bytes: 1024 },
      "devtools_hints.draw": { args: { session: "int", gen: "int", part: "int", parts: "int", typed: "text", labels: "text", query: "optional_text", active: "optional_int", key_line: "optional_int", rapid: "optional_int", read: "optional_int", reload: "optional_int" }, reply: false, max_bytes: 4096 },
      "devtools_hints.pick": { args: { session: "int", id: "int", rapid: "optional_int" }, reply: true, max_bytes: 256 },
      "devtools_hints.clear": { args: { session: "int" }, reply: false, max_bytes: 256 },
      "devtools_hints.reload": { args: { session: "int", read: "int" }, reply: true, max_bytes: 256 },
      "devtools.visual_keys": { args: { keys: "devtools_visual_keys" }, reply: false, max_bytes: 1024, max_age_ms: 86400000 },
      "firefox_page.open": { args: { page: "firefox_page", where: "optional_open_where", tab_id: "optional_int" }, reply: true, max_bytes: 256 },
      "selection.read": { args: { tab_id: "int" }, reply: true, max_bytes: 8192 },
      "sidebar.normal_once": { args: {}, reply: true, max_bytes: 256 },
      "held_keys.take": { args: {}, reply: true, max_bytes: 256, scrub: true },
      "page_links.read": { args: { tab_id: "int", scope: "text" }, reply: true, max_bytes: 65536 },
      "page_box.read": { args: { tab_id: "int", session: "optional_int", id: "optional_int" }, reply: true, max_bytes: 256 },
      "context_menu.open": { args: { tab_id: "int", frame_id: "int", x: "number", y: "number" }, reply: true, max_bytes: 256, max_age_ms: 1000 },
      "find.search": { args: { tab_id: "int", text: "text", backwards: "int" }, reply: true, max_bytes: 2048 },
      "find.again": { args: { tab_id: "int", reverse: "int" }, reply: true, max_bytes: 256 },
      "strip_find.search": { args: { tab_id: "int", text: "text", step: "int" }, reply: true, max_bytes: 2048 },
      "page_headings.read": { args: { tab_id: "int" }, reply: true, max_bytes: 49152 },
      "page_heading.go": { args: { tab_id: "int", index: "int" }, reply: true, max_bytes: 256 },
      "media.apply": { args: { tab_id: "int", action: "media_action", value: "media_value", times: "optional_int", gesture: "optional_int" }, reply: true, max_bytes: 256 },
      "zoom.apply": { args: { tab_id: "int", step: "zoom_step", times: "zoom_times" }, reply: true, max_bytes: 256 },
      "page_history.go": { args: { tab_id: "int", steps: "history_steps" }, reply: true, max_bytes: 256 },
      "macro.replay_step": { args: { tab_id: "int", keys: "text", count: "int" }, reply: true, max_bytes: 512 },
      "macro.mode_replay_step": { args: { tab_id: "int", rows: "text", count: "int" }, reply: true, max_bytes: 1024 },
    };
    const MODULE_TO_EXTENSION_KINDS = {
      page_call: { args: { tab_id: "int", document_id: "int", message: "text", addon: "optional_int", surface: "optional_int", surface_kind: "optional_int", surface_private: "optional_int", address: "optional_text" }, reply: true, max_bytes: 65536, max_age_ms: 10000 },
      page_gone: { args: { tab_id: "int", document_id: "int", surface: "optional_int" }, reply: false, max_bytes: 256, max_age_ms: 60000 },
      run: { args: { keys: "text", count: "int", repeat: "optional_int" }, reply: true, max_bytes: 512 },
      "chrome_hints.targets": { args: { session: "int", part: "int", parts: "int", targets: "text", read: "optional_int", first: "optional_int" }, reply: false, max_bytes: 4096 },
      "chrome_hints.key": { args: { session: "int", seq: "int", key: "text", token: "optional_text", read: "optional_int" }, reply: false, max_bytes: 256 },
      "chrome_hints.texts": { args: { session: "int", part: "int", parts: "int", texts: "text", read: "optional_int" }, reply: false, max_bytes: 4096 },
      "chrome_hints.end": { args: { session: "int", empty: "optional_int" }, reply: false, max_bytes: 256 },
      "chrome_hints.want": { args: { start: "int" }, reply: true, max_bytes: 256 },
      "devtools_hints.ask": { args: { ask: "int" }, reply: true, max_bytes: 256 },
      "devtools_cmdline.ask": { args: { tab_id: "optional_int" }, reply: true, max_bytes: 256 },
      "strip_find.ask": { args: { tab_id: "int" }, reply: true, max_bytes: 256 },
      "strip_find.report": { args: { tab_id: "int", result: "int", current: "int", total: "int" }, reply: false, max_bytes: 256 },
      "tab_close.ask": { args: { tab_id: "int" }, reply: true, max_bytes: 256 },
      "page_hints.want": { args: { start: "int", keys: "text", count: "int" }, reply: true, max_bytes: 512 },
      "visual.report": { args: { tab_id: "int", mode: "visual_mode" }, reply: false, max_bytes: 256 },
      "notice.show": { args: { tab_id: "int", notice: "module_notice", n: "notice_count", ns: "notice_counts" }, reply: false, max_bytes: 256 },
      "tab_range.start": { args: { keys: "text", focus_tab_id: "optional_int", focus_label: "optional_int" }, reply: true, max_bytes: 512 },
      "tab_range.key": { args: { keys: "text" }, reply: true, max_bytes: 512 },
      "register.read": { args: { tab_id: "int", name: "text" }, reply: true, max_bytes: 10240 },
      page_position: { args: { tab_id: "int", op: "position_op", key: "optional_text", steps: "optional_int", left: "int", top: "int" }, reply: true, max_bytes: 512 },
      "macro.step": { args: { keys: "text", count: "int", tab_id: "int" }, reply: false, max_bytes: 512 },
      "macro.mode_step": { args: { mode: "macro_mode", keys: "text", count: "int", tab_id: "int" }, reply: false, max_bytes: 512 },
      "macro.replay_stop": { args: { tab_id: "int" }, reply: true, max_bytes: 256 },
      "workspaces.read": { args: { tab_id: "int" }, reply: true, max_bytes: 12288 },
      "vim_field.keys": { args: { tab_id: "int", place: "vim_field_place", session: "int", seq: "int", op: "vim_field_op", keys: "vim_field_keys", text: "vim_field_text", start: "int", end: "int", backward: "int", max_length: "int" }, reply: true, max_bytes: 6144, max_age_ms: 1000, scrub: true },
      "vim_field.end": { args: { session: "int" }, reply: false, max_bytes: 256, max_age_ms: 60000, scrub: true },
    };
    const MODULE_VERSION = "1.0.0";
    // The hello's `level`, MODULE_LEVEL in src/shared/browser_module_levels.ts. test/browser_module/core.test.ts keeps them equal.
    const MODULE_LEVEL = 30;
    // The kill switch. The module takes keys only while it is true, so a broken extension or module can be turned off from about:config.
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const REPORT_MESSAGE = "desertfox-browser-module:report";
    const REPORT_NOW_MESSAGE = "desertfox-browser-module:report-now";
    const BLUR_MESSAGE = "desertfox-browser-module:blur";
    const SEND_ESCAPE_MESSAGE = "desertfox-browser-module:send-escape";
    const DEVTOOLS_WINDOW_TYPE = "devtools:toolbox";

    const Ci = Components.interfaces;
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { ExtensionStorage, extensionStorageSession } = ChromeUtils.importESModule("resource://gre/modules/ExtensionStorage.sys.mjs");
    const { Management } = ChromeUtils.importESModule("resource://gre/modules/Extension.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

    const own_dir_url = own_file_url().replace(/[^/]*$/, "");
    const windows = new Map();
    const commands = new Map();
    const frame_scripts = [];
    const process_scripts = [];
    const adopted = new Set();
    const logged = new Set();
    // The newest report of each tab's frame script, by its <browser>. A WeakMap, so a closed tab's report goes with it.
    // Emptied when the pref goes off: the frame scripts stop reporting then, so a report from before is stale when it comes back on.
    let reports = new WeakMap();
    let active = false;
    let shut = false;
    let cached = { extension: undefined, holder: undefined, state: undefined };
    let hello_for = new WeakSet();
    const hello_listeners = [];

    const log_once = (text) => {
      if (logged.has(text)) return;
      logged.add(text);
      Components.utils.reportError(LOG_PREFIX + text);
    };

    const enabled_by_pref = () => {
      try {
        return Services.prefs.getBoolPref(ENABLED_PREF, false);
      } catch (error) {
        log_once(`${ENABLED_PREF} is not true or false, so the module stays idle`);
        return false;
      }
    };

    const desertfox = () => ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);

    // ---- The channel: the state the extension writes, the hello the module writes.

    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

    // The extension fills and checks every arg through its command schema, so the module checks the shape only. A row it cannot run (a command no feature defined, an arg of the wrong shape) is skipped, not fatal: a newer extension can send rows an older module does not know.
    function checked_args(spec, args) {
      if (!is_record(args)) return undefined;
      const out = {};
      for (const [name, rule] of Object.entries(spec.args ?? {})) {
        const value = Object.hasOwn(args, name) ? args[name] : undefined;
        if (rule.type === "optional_int" && value === undefined) continue;
        const fits =
          rule.type === "enum" ? rule.values.includes(value) : typeof value === "number" && Number.isFinite(value) && (rule.type !== "int" && rule.type !== "optional_int" || Number.isInteger(value));
        if (!fits) return undefined;
        out[name] = value;
      }
      return out;
    }

    // Accepts unknown fields. Claims nothing (undefined) when `v` differs, a limit is passed or a field it reads has the wrong shape, as validate_module_state does.
    // A row is the exception: one it cannot run is skipped, so a newer extension can send rows an older module does not know.
    function read_state_value(value) {
      if (!is_record(value) || value.v !== PROTOCOL_VERSION || typeof value.enabled !== "boolean") return undefined;
      if (!Array.isArray(value.keys) || value.keys.length > MAX_KEY_ROWS) return undefined;
      if (value.blur_on_load !== undefined && typeof value.blur_on_load !== "boolean") return undefined;
      if (value.tabs !== undefined && !is_record(value.tabs)) return undefined;
      // The taker checks the tree itself, with the extension's own validator bundled in.
      const tree = is_record(value.tree) ? value.tree : undefined;
      const keys = new Map();
      for (const row of value.keys) {
        if (!is_record(row) || typeof row.key !== "string" || !KEY_TOKEN.test(row.key) || typeof row.id !== "string" || keys.has(row.key)) continue;
        keys.set(row.key, { id: row.id, args: row.args });
      }
      const given_tabs = value.tabs ?? {};
      const tab_ids = Object.keys(given_tabs);
      if (tab_ids.length > MAX_STATE_TABS) return undefined;
      const tabs = new Map();
      for (const id of tab_ids) {
        const tab = given_tabs[id];
        if (!/^\d{1,10}$/.test(id) || !is_record(tab) || typeof tab.mode !== "string" || typeof tab.live !== "boolean") return undefined;
        tabs.set(id, { mode: tab.mode, live: tab.live });
      }
      return { enabled: value.enabled, keys, tabs, blur_on_load: value.blur_on_load === true, tree, address_trees: read_address_trees(value.address_trees), sidebar_keys: read_sidebar_keys(value.sidebar_keys), chrome_hint_keys: read_chrome_hint_keys(value.chrome_hint_keys), page_hints: value.page_hints === true, hint_reload: value.hint_reload === true, normal_once_keys: read_key_list(value.normal_once_keys, MAX_NORMAL_ONCE_KEYS, 1), focus_keys: read_key_list(value.focus_keys, MAX_FOCUS_KEYS, MAX_SEQUENCE_KEYS), pane_groups: read_key_list(value.pane_groups, MAX_PANE_GROUPS, 1), sidebar_groups: read_key_list(value.sidebar_groups, MAX_SIDEBAR_GROUPS, 1), ...insert_fields(value), hint_mode_keys: read_hint_mode_keys(value.hint_mode_keys), tab_range_keys: read_key_rows(value.tab_range_keys, (row) => (TAB_RANGE_KEY_KINDS.includes(row.kind) ? { kind: row.kind, ...(row.line === true && { line: true }) } : undefined), MAX_TAB_RANGE_ROWS), keymap_modes: read_keymap_modes(value.keymap_modes), window_keys: read_window_keys(value.window_keys), vim_field: read_vim_field(value.vim_field) };
    }

    // keymap_modes_of: per mode, rows of 1 to MAX_SEQUENCE_KEYS key tokens with an op of that mode's own list, frozen, so a feature that gets them cannot change the state. A row with an op this version does not know is skipped. A bad table leaves that mode out, and its surface keeps the fixed keys. A name not on the list is ignored.
    function read_keymap_modes(value) {
      const modes = new Map();
      if (!is_record(value)) return modes;
      for (const [name, ops] of Object.entries(KEYMAP_MODE_OPS)) {
        const given = value[name];
        if (!Array.isArray(given) || given.length > MAX_KEY_ROWS) continue;
        const rows = [];
        const fits = given.every((row) => {
          const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
          if (typeof row?.op !== "string" || keys.length === 0 || keys.length > MAX_SEQUENCE_KEYS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return false;
          if (ops.includes(row.op)) rows.push(Object.freeze({ keys: Object.freeze([...keys]), op: row.op }));
          return true;
        });
        const joined = rows.map((row) => row.keys.join(" "));
        if (fits && !joined.some((keys, index) => joined.some((other, other_index) => other_index !== index && (other === keys || other.startsWith(`${keys} `))))) modes.set(name, Object.freeze(rows));
      }
      return modes;
    }

    // address_trees_of: an entry that fails is left out and its pages keep `tree`, as with an extension that sends none. The taker checks each tree itself.
    const ABOUT_SITE = /^about:([a-z0-9][a-z0-9._-]*)(\*?)$/;
    function read_address_trees(value) {
      if (!Array.isArray(value)) return [];
      return value.slice(0, MAX_ADDRESS_TREES).flatMap((entry) => {
        const fits = is_record(entry) && is_record(entry.tree) && Array.isArray(entry.sites) && entry.sites.length > 0 && entry.sites.length <= MAX_ADDRESS_TREE_SITES;
        return fits && entry.sites.every((site) => typeof site === "string" && ABOUT_SITE.test(site)) ? [{ sites: entry.sites, tree: entry.tree, off: entry.off === true }] : [];
      });
    }

    // The entry of the site rules for the address a tab shows: the longest pattern that covers it, an exact one before a prefix one of the same length, `about:name` with a fragment allowed or `about:name*` as a prefix, as `matches_about_pattern` does. None in a private window, where no rule applies.
    function address_entry(state, win, browser) {
      const address = browser.currentURI?.spec;
      if (state.address_trees.length === 0 || typeof address !== "string" || PrivateBrowsingUtils.isWindowPrivate(win)) return undefined;
      let best;
      let best_length = -1;
      let best_exact = false;
      for (const entry of state.address_trees) {
        for (const site of entry.sites) {
          const prefix = site.endsWith("*");
          const base = prefix ? site.slice(0, -1) : site;
          const covers = prefix ? address.startsWith(base) : address === base || address.startsWith(`${base}#`);
          if (covers && (base.length > best_length || (base.length === best_length && !prefix && !best_exact))) [best, best_length, best_exact] = [entry, base.length, !prefix];
        }
      }
      return best;
    }

    // normal_once_keys_of and focus_keys_of: a list of key paths of at most `max_tokens` tokens each. A bad list is [] and the rest of the state stays.
    function read_key_list(value, max_items, max_tokens) {
      if (!Array.isArray(value) || value.length > max_items) return [];
      const fits = (path) => typeof path === "string" && path.split(" ").length <= max_tokens && path.split(" ").every((key) => KEY_TOKEN.test(key));
      return value.every(fits) ? [...value] : [];
    }

    // vim_field_keys_of: the keys of a vim session in a sidebar search box, frozen, or undefined when any part is bad. Without them no session starts.
    const MAX_VIM_FIELD_STATE_KEYS = 16;
    const vim_field_key_list = (value) => (Array.isArray(value) && value.length <= MAX_VIM_FIELD_STATE_KEYS && value.every((key) => typeof key === "string" && KEY_TOKEN.test(key)) ? Object.freeze([...value]) : undefined);
    function read_vim_field(value) {
      if (!is_record(value) || typeof value.escape !== "boolean") return undefined;
      const [enter, leave, chords] = [vim_field_key_list(value.enter), vim_field_key_list(value.leave), vim_field_key_list(value.chords)];
      return enter && leave && chords ? Object.freeze({ escape: value.escape, enter, leave, chords }) : undefined;
    }

    // read_insert_keys: a bad table is undefined, and the plain Escape stays. A row with a command this version does not know is skipped, so a newer extension can add rows. `keys` maps a one-token key to its command, and `seqs` lists the sequences (rows with `keys` of 2 to 4 tokens) as { keys, id }. No path may equal or begin another.
    function read_insert_keys(value) {
      if (!Array.isArray(value) || value.length > MAX_INSERT_KEY_ROWS) return undefined;
      const keys = new Map();
      const seqs = [];
      const paths = [];
      for (const row of value) {
        if (!is_record(row) || typeof row.id !== "string" || (row.keys !== undefined && row.key !== undefined)) return undefined;
        const tokens = row.keys === undefined ? [row.key] : row.keys;
        if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > MAX_INSERT_SEQUENCE_KEYS || !tokens.every((token) => typeof token === "string" && KEY_TOKEN.test(token))) return undefined;
        const path = tokens.join(" ");
        if (paths.some((other) => other === path || other.startsWith(`${path} `) || path.startsWith(`${other} `))) return undefined;
        paths.push(path);
        if (!INSERT_KEY_COMMAND_IDS.includes(row.id)) continue;
        if (tokens.length === 1) keys.set(tokens[0], row.id);
        else if (INSERT_SEQUENCE_COMMAND_IDS.includes(row.id)) seqs.push({ keys: [...tokens], id: row.id });
      }
      return { keys, seqs };
    }

    // The insert table as the state keeps it: `insert_keys` (undefined for a bad table), the sequences, and the wait of `timeout` (undefined when off).
    function insert_fields(value) {
      const insert = read_insert_keys(value.insert_keys);
      const wait = value.insert_timeout_ms;
      return { insert_keys: insert?.keys, insert_seqs: insert?.seqs ?? [], insert_timeout_ms: Number.isInteger(wait) && wait >= 0 && wait <= MAX_INSERT_TIMEOUT_MS ? wait : undefined };
    }

    // chrome_hint_keys_of: a bad list leaves chrome focus without the hint start and the rest of the state alone.
    function read_chrome_hint_keys(value) {
      if (!Array.isArray(value) || value.length > MAX_CHROME_HINT_BINDINGS) return [];
      if (!value.every((keys) => Array.isArray(keys) && keys.length > 0 && keys.length <= MAX_CHROME_HINT_KEY_TOKENS && keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key)))) return [];
      const joined = value.map((keys) => keys.join(" "));
      if (joined.some((keys, index) => joined.some((other, other_index) => other_index !== index && (other === keys || other.startsWith(`${keys} `))))) return [];
      return value.map((keys) => [...keys]);
    }

    // hint_mode_keys_of: a bad table leaves sessions to labels and plain Escape, and the rest of the state alone.
    function read_hint_mode_keys(value) {
      if (!Array.isArray(value) || value.length > MAX_HINT_MODE_KEYS) return undefined;
      const rows = new Map();
      for (const row of value) {
        if (!is_record(row) || typeof row.key !== "string" || !KEY_TOKEN.test(row.key) || !HINT_MODE_KEY_OPS.includes(row.op) || rows.has(row.key)) return undefined;
        rows.set(row.key, row.op);
      }
      return rows;
    }

    // window_keys_of: a bad table takes no chord and leaves the rest of the state alone. A row with an op or a direction this version does not know is skipped, so a newer extension can send more.
    const WINDOW_CHORD = /^<(?:AC?|C)S?-[^\s\p{Cc}\p{Cf}]{1,20}>$/u;
    function read_window_keys(value) {
      const rows = new Map();
      if (!Array.isArray(value) || value.length > MAX_WINDOW_KEYS) return rows;
      const seen = new Set();
      for (const row of value) {
        if (!is_record(row) || typeof row.key !== "string" || !WINDOW_CHORD.test(row.key) || seen.has(row.key)) return new Map();
        seen.add(row.key);
        if (WINDOW_KEY_OPS.includes(row.op) && PANE_FOCUS_DIRECTIONS.includes(row.direction)) rows.set(row.key, Object.freeze({ op: row.op, direction: row.direction }));
      }
      return rows;
    }

    // sidebar_keys_of: a bad table leaves the sidebar without keys and the rest of the state alone. Each row's key prefix maps to { prefix: true }.
    const read_sidebar_keys = (value) => read_key_rows(value, (row) => (typeof row.id === "string" ? { id: row.id } : undefined));

    // sidebar_keys_of and tab_range_keys_of: rows of one or two key tokens, each with what `entry_of` reads of it. A bad row empties the table.
    function read_key_rows(value, entry_of, max_rows = MAX_KEY_ROWS) {
      const rows = new Map();
      if (!Array.isArray(value) || value.length > max_rows) return rows;
      for (const row of value) {
        const keys = is_record(row) && Array.isArray(row.keys) ? row.keys : [];
        const entry = is_record(row) ? entry_of(row) : undefined;
        if (!entry || keys.length === 0 || keys.length > MAX_SIDEBAR_KEY_TOKENS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return new Map();
        const joined = keys.join(" ");
        if (rows.has(joined) || (keys.length > 1 && rows.has(keys[0]) && !rows.get(keys[0]).prefix)) return new Map();
        if (keys.length > 1) rows.set(keys[0], { prefix: true });
        rows.set(joined, entry);
      }
      return rows;
    }

    // The read is synchronous. The bucket keeps the holder the extension wrote until the next write, so the same holder means the same state.
    // An extension reload makes a new extension object with an empty bucket, so the module claims nothing until the extension writes the state again.
    function current_state(extension) {
      const holder = extensionStorageSession.get(extension, [STATE_STORAGE_KEY])[STATE_STORAGE_KEY];
      if (holder === undefined) return undefined;
      if (cached.extension === extension && cached.holder === holder) return cached.state;
      cached = { extension, holder, state: read_state_value(deserialized(holder)) };
      return cached.state;
    }

    const deserialized = (holder) => (typeof holder?.deserialize === "function" ? holder.deserialize(sandbox, true) : holder);
    const write_session = (extension, key, value) => extensionStorageSession.set(extension, { [key]: ExtensionStorage.serialize(key, key, value) });

    // The parts the hello's `off` can name. A part is off until it calls set_hello_flag with its name. A missing file, a start that returned early and a start that failed all read as off.
    // They are the keys of MODULE_FEATURES in src/shared/browser_module_levels.ts, which test/browser_module/core.test.ts keeps equal.
    const MODULE_PARTS = ["chat-page", "chrome-hints", "commands", "context-menu", "devtools", "firefox-pages", "grab", "history", "item", "media", "panes", "popup-walk", "sidebar", "statusbar", "tab-numbers", "visual", "vim-field", "whichkey", "zoom"];
    const parts_on = new Set();
    // The features that run a window key, by op, and those that hear of one.
    const window_ops = new Map();
    const window_key_listeners = [];

    // The hello goes once to each extension object, only while the module is on, and again when a part goes on or off. The extension reads it as foreign input.
    function say_hello(extension, again = false) {
      if (!active || !extension || (hello_for.has(extension) && !again) || !enabled_by_pref()) return;
      hello_for.add(extension);
      const off = MODULE_PARTS.filter((part) => !parts_on.has(part));
      // A rewrite for a part is no new hello: the extension sends the DevTools table once per matched hello, so a feature must keep what it has.
      if (!again) for (const fn of hello_listeners) fn();
      write_session(extension, HELLO_STORAGE_KEY, { v: PROTOCOL_VERSION, module_version: MODULE_VERSION, level: MODULE_LEVEL, ...(off.length > 0 && { off }) });
    }

    function take_back_hello() {
      const extension = desertfox();
      hello_for = new WeakSet();
      if (extension) extensionStorageSession.remove(extension, [HELLO_STORAGE_KEY]);
    }

    // ---- Where the key is and whether DesertFox is live there.

    const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead", "Unidentified", "Process"]);
    const is_letter = (char) => char.toLowerCase() !== char.toUpperCase();

    // A copy of event_to_token in src/shared/keys/token.ts, so a key row and a key event meet in one form. test/browser_module/core.test.ts compares the two.
    function token_of(event) {
      let key = event.key;
      if (MODIFIER_KEYS.has(key)) return null;
      if (key === " ") key = "Space";
      const is_single_char = [...key].length === 1;
      const has_command_modifier = event.ctrlKey || event.altKey || event.metaKey;
      let shift = event.shiftKey;
      if (is_single_char) {
        if (has_command_modifier && is_letter(key) && !/^[a-z]$/i.test(key)) {
          const code_letter = /^Key([A-Z])$/.exec(event.code);
          if (code_letter) key = code_letter[1];
        }
        if (is_letter(key)) {
          if (has_command_modifier) key = key.toLowerCase();
          else shift = false;
        } else {
          shift = false;
        }
      }
      const mods = (event.altKey ? "A" : "") + (event.ctrlKey ? "C" : "") + (event.metaKey ? "M" : "") + (shift ? "S" : "");
      return mods === "" && key.length > 1 ? `<${key}>` : mods === "" ? key : `<${mods}-${key}>`;
    }

    // The tab browser that gets the key, or null when the key is not for a page: the browser UI, DevTools (docked, in a tab or its panels), a sidebar or a popup.
    // A remote page's key targets its <browser>. A page in this process (about:preferences) has its own document, and its top browsing context names the browser that holds it.
    function page_of(win, target) {
      const gBrowser = win.gBrowser;
      if (target?.localName === "browser" && gBrowser.getTabForBrowser(target)) return { browser: target, document: null };
      const doc = target?.ownerDocument;
      if (!doc || doc === win.document) return null;
      const context = doc.defaultView?.browsingContext;
      if (!context?.isContent) return null;
      // A toolbox opened in a tab is a content document of that tab, but its keys are DevTools'.
      if (key_in_devtools(win, target)) return null;
      const browser = context.top.embedderElement;
      return browser && gBrowser.getTabForBrowser(browser) ? { browser, document: doc } : null;
    }

    const TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;
    const is_field = (node) =>
      !!node?.localName &&
      (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || (node.localName === "input" && TEXT_INPUT.test(node.type || "text")));

    function deep_active(doc) {
      let active_element = doc?.activeElement;
      while (active_element?.shadowRoot?.activeElement) active_element = active_element.shadowRoot.activeElement;
      return active_element;
    }

    // A text field has the focus, or the document is editable as a whole.
    const field_has_focus = (doc) => is_field(deep_active(doc)) || doc.designMode === "on";

    // A page in this process is read directly. A remote page is read from its frame script's report, and the widget's input state covers a key that comes before the report: Firefox sets it when a text field takes the focus.
    function in_field(win, page, event) {
      // A remote <browser> inside the page (an add-on's options in about:addons) shows as the active element, and its field is read from the widget's input state.
      if (page.document) return is_field(event.originalTarget) || field_has_focus(page.document) || (deep_active(page.document)?.isRemoteBrowser === true && ime_in_field(win));
      const report = reports.get(page.browser);
      if (report?.inner === page.browser.innerWindowID && report.field) return true;
      return ime_in_field(win);
    }

    function ime_in_field(win) {
      const ime = win.windowUtils.IMEStatus;
      return ime === Ci.nsIDOMWindowUtils.IME_STATUS_ENABLED || ime === Ci.nsIDOMWindowUtils.IME_STATUS_PASSWORD;
    }

    // DesertFox handles the key itself where its content script is live: a listener in the shown document (the report for the current inner window), or the live mark the extension sets for the tab, which covers the time before a report.
    function desertfox_live(browser, tab_state) {
      const report = reports.get(browser);
      if (report?.inner === browser.innerWindowID && report.listeners > 0) return true;
      return tab_state?.live === true;
    }

    // The raw tree, `address` its site rules' entry if any, for a walk of the selected tab from outside its page.
    // Over a page DesertFox serves itself, a command that only means something on other pages is left out, and so is a prefix that leads only to it. Its keys then go on as keys the tree does not bind.
    function outside_tree(state, address, win, browser) {
      const tree = address?.tree ?? state.tree;
      const skipped = new Set([...commands].filter(([, spec]) => spec.skips_live_page?.(browser) === true).map(([id]) => id));
      if (skipped.size === 0 || !is_record(tree) || !desertfox_live(browser, state.tabs.get(String(tab_id_of(win.gBrowser.getTabForBrowser(browser)))))) return tree;
      return tree_without(tree, skipped);
    }

    // The tree is raw, so a node of another shape stays as it is for the check of the walk.
    function tree_without(node, skipped, depth = 0) {
      if (!is_record(node) || !is_record(node.children) || depth > MAX_SEQUENCE_KEYS) return node;
      const children = Object.entries(node.children).flatMap(([token, child]) => {
        if (is_record(child) && skipped.has(child.native)) return [];
        const kept = tree_without(child, skipped, depth + 1);
        const emptied = kept !== child && Object.keys(kept.children).length === 0 && Object.keys(child.children).length > 0;
        return emptied ? [] : [[token, kept]];
      });
      return { ...node, children: Object.fromEntries(children) };
    }

    function tab_id_of(tab) {
      return ExtensionParent.apiManager.global.tabTracker.getId(tab);
    }

    // ---- The key.

    // The state when the module may act in this window at all: the pref, DesertFox running, private window access and the toolbar switch.
    function state_for(win) {
      if (!enabled_by_pref()) return undefined;
      const extension = desertfox();
      if (!extension) return undefined;
      if (PrivateBrowsingUtils.isWindowPrivate(win) && !extension.privateBrowsingAllowed) return undefined;
      const state = current_state(extension);
      return state?.enabled ? state : undefined;
    }

    // A tab with no record is in normal mode and DesertFox is not live there: a page it cannot reach never reports.
    // Item mode keeps the normal keys it binds no row for, as on a web page, so its two modes count as normal here.
    const NORMAL_KEY_MODES = new Set(["normal", "item", "item_visual"]);
    function left_to_module(win, state, browser, tab) {
      const tab_state = state.tabs.get(String(tab_id_of(tab)));
      return takes_normal_keys(win, browser, tab_state) && !desertfox_live(browser, tab_state);
    }

    // Only the module runs caret, visual and line mode on a page in its own process, so its record decides there. The state's copy of those modes comes through the extension and lags each change of mode.
    // An unknown `isRemoteBrowser` keeps the state's answer.
    // An older visual file names no browser in its record, so until a record names one the state's answer stands: the old rule, never normal keys inside a mode.
    const MODULE_HELD_MODES = new Set(["caret", "visual", "visual_line"]);
    let records_name_browsers = false;
    function takes_normal_keys(win, browser, tab_state) {
      if (mode_owners.get(win)?.holds_keys_of === browser) return false;
      if (tab_state === undefined || NORMAL_KEY_MODES.has(tab_state.mode)) return true;
      return records_name_browsers && browser.isRemoteBrowser === false && MODULE_HELD_MODES.has(tab_state.mode);
    }

    // The toolbox page that Firefox opens in a tab (about:devtools-toolbox). The system principal keeps a web page from passing as it, and any error counts as no.
    function is_toolbox_document(doc) {
      try {
        return /^about:devtools-toolbox(?![\w-])/i.test(doc.documentURI) && doc.nodePrincipal.isSystemPrincipal === true;
      } catch {
        return false;
      }
    }

    // Where `target` sits in DevTools, short of a window of its own: "docked" under a toolbox frame (the one DevTools docks in a tab, and also the frame of a DevTools window, so the caller checks the window kind), "tab" in a toolbox opened as a tab (its document or a panel under it), else undefined.
    // A docked toolbox's own document is about:devtools-toolbox too, so a toolbox document says "tab" only when no docking frame lies above it.
    function toolbox_place(win, target) {
      let doc = target?.ownerDocument;
      let in_toolbox_document = false;
      for (let depth = 0; doc && doc !== win.document && depth < 8; depth++) {
        if (is_toolbox_document(doc)) in_toolbox_document = true;
        // frameElement is null across the <browser> that holds a docked toolbox, so its embedder names that frame.
        const frame = doc.defaultView?.frameElement ?? doc.defaultView?.browsingContext?.embedderElement;
        if (!frame) break;
        if (frame.classList?.contains("devtools-toolbox-iframe")) return "docked";
        doc = frame.ownerDocument;
      }
      return in_toolbox_document ? "tab" : undefined;
    }

    const is_devtools_window = (win) => win.document.documentElement?.getAttribute("windowtype") === DEVTOOLS_WINDOW_TYPE;

    // The focus is in DevTools: a window of its own, or a place `toolbox_place` names.
    function key_in_devtools(win, target) {
      return is_devtools_window(win) || toolbox_place(win, target) !== undefined;
    }

    // The DevTools guard. No key row is ever taken there. Only the feature that claimed DevTools keys sees the key.
    function on_devtools_key(win, event) {
      if (!devtools_claim || !key_in_devtools(win, event.originalTarget ?? event.target) || !state_for(win)) return;
      if (devtools_claim({ window: win, event, token: token_of(event) }) !== true) return;
      event.preventDefault();
      event.stopPropagation();
    }

    // A frame of another process inside the page, such as an extension's options in about:addons, may hold a field this process cannot see, so a key typed there counts as typed in a field.
    const is_remote_frame = (node) => node?.isRemoteBrowser === true;

    // A web page runs in another process and so has no `page.document` here: only a claim made with `remote` sees its keys, and the field check reads the page's frame script report.
    // The claims are asked in the order they were made, and the first that takes the key wins. "page" leaves the key to the page, so no row and no walk runs it either.
    function claims_mode_key(win, page, state, event) {
      if (mode_claims.length === 0 || key_holders.has(win) || in_field(win, page, event)) return false;
      if (page.document && (is_remote_frame(event.originalTarget) || is_remote_frame(deep_active(page.document)))) return false;
      // The row path's guards, short of the tab's mode: while caret, visual or line mode holds the tab, `left_to_module` refuses every key of it.
      const tab_state = state.tabs.get(String(tab_id_of(win.gBrowser.getTabForBrowser(page.browser))));
      if (desertfox_live(page.browser, tab_state) || key_taker?.ignores?.(page.browser) === true || key_taker?.pending?.(win) !== undefined) return false;
      const context = { window: win, browser: page.browser, document: page.document, event, token: token_of(event) };
      // A claim reports its half-typed keys with set_pending_keys while it takes the key. The reset after the take ends the taker's own state and the older outside keys, so the keys set during this key are put back.
      const before = outside_pending.get(win);
      for (const claim of mode_claims) {
        if (!page.document && !claim.remote) continue;
        const taken = claim.fn(context);
        if (taken !== true && taken !== "page") continue;
        const reported = outside_pending.get(win);
        key_taker?.reset(win);
        if (reported !== undefined && reported !== before) {
          outside_pending.set(win, reported);
          after_pending(win);
        }
        if (taken === true) {
          event.preventDefault();
          event.stopPropagation();
        }
        return true;
      }
      return false;
    }

    // True while send_escape_to_page dispatches in this process: a system-principal page makes the event trusted, and the module must not take its own Escape again.
    let sending_escape = false;

    function on_key(win, event) {
      if (sending_escape || !event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (MODIFIER_KEYS.has(event.key)) return;
      // A DevTools window has no tab browser, so no key there is for a page.
      const page = win.gBrowser ? page_of(win, event.target) : null;
      if (!page) {
        // A feature that holds the window's keys owns the sequence under way, such as the DevTools one-shot walk, which a reset would end.
        if (!key_holders.has(win)) key_taker?.reset(win);
        return on_devtools_key(win, event);
      }
      const state = state_for(win);
      // A key the module may not take here ends a half-typed sequence, as a key DesertFox does not see ends it in a page.
      if (!state) return void key_taker?.reset(win);
      const address = address_entry(state, win, page.browser);
      // Site rules turned DesertFox off on this about: page: no key of the module runs there, Escape included.
      if (address?.off) return void key_taker?.reset(win);
      if (escape_blurs_field(win, page, state, event)) return;
      if (claims_mode_key(win, page, state, event)) return;
      const row = state.keys.get(token_of(event));
      const command = row && commands.get(row.id);
      const args = command && checked_args(command, row.args);
      if (key_taker) {
        const taken = offer_key(win, page, state, event, args !== undefined, address?.tree ?? state.tree);
        if (taken !== undefined) return;
      }
      if (!args || in_field(win, page, event)) return;
      const tab = win.gBrowser.getTabForBrowser(page.browser);
      if (!left_to_module(win, state, page.browser, tab)) return;
      // The command runs first, so one that throws leaves the key to the page.
      run_watched(row.id, command, { window: win, browser: page.browser, tab, args, repeat: event.repeat });
      event.preventDefault();
      event.stopPropagation();
    }

    // ---- The window keys: the chords of the state's `window_keys`, taken from the page, text fields, Firefox's own UI, the sidebar, docked DevTools and a DevTools window alike.

    // On macOS Option types a character (Option+H is a dot), or a dead key, so the letter or digit of an Option chord comes from the key's place. A character of ASCII is text the user types, such as the @ of Option+L on a German keyboard.
    const MAC_OPTION_KEY = /^(?:Key([A-Z])|Digit(\d))$/;
    function window_token(event) {
      const place = event.altKey && !/^[ -~]$/.test(event.key) && Services.appinfo?.OS === "Darwin" ? MAC_OPTION_KEY.exec(event.code) : null;
      if (!place) return token_of(event);
      const { code, shiftKey, ctrlKey, altKey, metaKey } = event;
      return token_of({ key: place[1]?.toLowerCase() ?? place[2], code, shiftKey, ctrlKey, altKey, metaKey });
    }

    // The page with the focus asked for its keys: ignore mode, pass-next on a page the module handles, and an about: page whose site rules turn DesertFox off. Such a page must have a way to get every key.
    function page_keeps_keys(win, state, page) {
      const tab = win.gBrowser.getTabForBrowser(page.browser);
      if (state.tabs.get(String(tab_id_of(tab)))?.mode === "ignore" || address_entry(state, win, page.browser)?.off) return true;
      return key_taker?.ignores?.(page.browser) === true || key_taker?.passes_next?.(page.browser) === true;
    }

    // The element a key was typed in, then each shadow host and frame around it.
    function* nodes_around(target) {
      for (let node = target, depth = 0; node && depth < 16; depth++) {
        yield node;
        node = node.getRootNode?.()?.host ?? node.ownerDocument?.defaultView?.browsingContext?.embedderElement;
      }
    }

    // A prompt of Firefox (a login, an alert) keeps the focus until it is answered, so no chord moves the focus behind one. A tab's prompts mark its browser, and a sidebar's own prompt holds the focus.
    // The print dialog over the selected tab is no such prompt: its settings and its preview are panes.
    function prompt_has_keys(win, target) {
      const browser = win.gBrowser?.selectedBrowser;
      if (win.gDialogBox?.isOpen === true || (browser?.hasAttribute?.("tabDialogShowing") === true && !print_panes_of(win, browser))) return true;
      return !in_print_dialog(win, target) && [...nodes_around(target)].some((node) => node.ownerDocument === win.document && node.closest?.(".dialogFrame"));
    }

    const print_panes_of = (win, browser) => (typeof print_panes === "function" ? print_panes(win, browser) : undefined);

    function in_print_dialog(win, target) {
      if (!win.gBrowser) return false;
      const roots = (print_panes_of(win, win.gBrowser.selectedBrowser) ?? []).map(({ root }) => root);
      return [...nodes_around(target)].some((node) => roots.some((root) => root === node || root.contains?.(node)));
    }

    // An open menu or walking panel takes the window's keys wherever the focus is. Any other panel (the module's command line, an add-on's popup) has them while it holds the focus.
    function popup_has_keys(win, target) {
      if ([...nodes_around(target)].some((node) => node.closest?.("panel, menupopup"))) return true;
      for (const doc of new Set([win.document, target?.ownerDocument])) {
        for (const popup of doc?.querySelectorAll?.("menupopup, panel") ?? []) {
          if ((popup.state === "open" || popup.state === "showing") && (popup.localName === "menupopup" ? !leaves_keys_to_field(popup) : walking_panel(popup))) return true;
        }
      }
      return false;
    }

    // Ends every sequence half typed in the window, so a key after the move starts anew. Returns whether a feature keeps the window's keys: a hint session, a mode.
    const DEVTOOLS_MODE_OWNERS = ["devtools_once", "devtools_hints", "devtools_visual", "devtools_rows"];
    function ends_half_typed(win, event) {
      key_taker?.reset(win);
      let kept = false;
      for (const listener of window_key_listeners) {
        try {
          if (listener(win) === true) kept = true;
        } catch (error) {
          log_once(`a feature failed to drop its keys for a window key: ${error}`);
        }
      }
      // A held prefix, a one-shot walk, the hints and visual mode in DevTools end on a chord that reaches their feature. With no token no row and no chord of it answers.
      const holder = key_holders.get(win);
      const devtools_waits = DEVTOOLS_MODE_OWNERS.includes(holder) || (holder === undefined && key_in_devtools(win, event.originalTarget ?? event.target));
      if (devtools_claim && devtools_waits && event.key !== "Escape") devtools_claim({ window: win, event, token: null });
      return kept || key_holders.has(win);
    }

    // The chord is spent but goes on with its default prevented, so neither the page nor a Firefox shortcut or menu acts on it. Firefox's menu bar must see a key after Alt, or it reads Alt as pressed alone and opens.
    // Where a feature keeps the window's keys the chord is spent too: the Firefox shortcut under it would switch tabs there.
    function on_window_key(win, event) {
      if (window_ops.size === 0 || !event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 || (!win.gBrowser && !is_devtools_window(win))) return;
      if (!event.ctrlKey && !event.altKey) return;
      const token = window_token(event);
      const state = token === null ? undefined : state_for(win);
      const row = state?.window_keys.get(token);
      const run = row && window_ops.get(row.op);
      if (!run) return;
      const target = event.originalTarget ?? event.target;
      const page = win.gBrowser ? page_of(win, event.target) : null;
      // The tab's modes hold in the print dialog over it too.
      const page_at_key = page ?? (in_print_dialog(win, target) ? { browser: win.gBrowser.selectedBrowser } : null);
      if (page_at_key && page_keeps_keys(win, state, page_at_key)) return;
      if (event.repeat || key_taker?.holds_line?.(win) === true || key_taker?.replays?.(win) === true || popup_has_keys(win, target) || ends_half_typed(win, event) || prompt_has_keys(win, target)) return event.preventDefault();
      if (toolbox_place(win, target) !== undefined) {
        event.preventDefault();
        return after_keydown(win, () => notice_refusal(win, run(win, row.direction)));
      }
      const macro_tab_id = page ? recording_tab_id(win, page.browser) : undefined;
      const result = run(win, row.direction);
      // After the move, so one that throws leaves the chord to what it ran before.
      event.preventDefault();
      if (result?.ok === true && macro_tab_id !== undefined) send_or_log("macro.step", { keys: token, count: 0, tab_id: macro_tab_id });
      notice_refusal(win, result);
    }

    function notice_refusal(win, result) {
      if (result?.ok !== true) show_window_key_notice(win, MODULE_NOTICE_IDS.includes(result?.notice) ? result.notice : "pane_stayed");
    }

    // A DevTools window shows no notice of its own, so it goes to the browser window the user had last.
    function show_window_key_notice(win, notice) {
      const browser_window = win.gBrowser ? win : Services.wm.getMostRecentWindow("navigator:browser");
      if (browser_window?.gBrowser && state_for(browser_window)) send_or_log("notice.show", { tab_id: tab_id_of(browser_window.gBrowser.selectedTab), notice });
    }

    // The console's editor takes the focus back when it loses it before its own keydown listener ran, even for a prevented key. The system group comes last in the same dispatch, also after a stopped key, so no later key overtakes the move. A timer gives no such order.
    function after_keydown(win, move) {
      const move_or_log = () => {
        try {
          move();
        } catch (error) {
          log_once(`a window key moved nothing after an error: ${error}`);
        }
      };
      win.windowRoot.addEventListener("keydown", move_or_log, { mozSystemGroup: true, once: true });
    }

    function send_or_log(kind, args) {
      const sent = core.send(kind, args);
      if (!sent.ok) log_once(`${kind} was not sent: ${sent.problem}`);
    }

    // The tab a window key goes to the macro from: a macro records only what starts in a page, in a window of its privacy. Read before the move, which can select another tab.
    function recording_tab_id(win, browser) {
      const tree = core.walk_tree(win);
      const records = PrivateBrowsingUtils.isWindowPrivate(win) ? tree?.records_private_keys : tree?.records_keys;
      return records === true ? tab_id_of(win.gBrowser.getTabForBrowser(browser)) : undefined;
    }

    // Where a key was typed, as far as a line that opens cares: the browser or frame in the window's own document, a text field of the window, or the rest of the window.
    function line_place(win, target) {
      const page = win.gBrowser && page_of(win, target);
      if (page) return page.browser;
      const own = [...nodes_around(target)].find((node) => node.ownerDocument === win.document);
      return own && (own.localName === "browser" || own.localName === "iframe" || is_field(own)) ? own : win.document;
    }

    // While a command line opens, every key of the window goes to the taker's hold, wherever the focus is: the page under the line, DevTools, the strip or the line's panel. A window chord is spent before this.
    // A chord with Alt goes on with its default prevented, for the menu bar (see on_window_key).
    function on_line_key(win, event) {
      if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 || MODIFIER_KEYS.has(event.key)) return;
      if (key_taker?.line_key?.(win, event) !== true) return;
      event.preventDefault();
      if (!event.altKey) event.stopPropagation();
    }

    // The listener sits on the window root, which hears a key before the window, and it must come before the features' listeners there: a sequence the sidebar holds would take the chord. They attach as a window loads, and the loader runs this file in a window only later, so the core watches for windows itself.
    const window_key_roots = new Map();
    function listen_window_keys(win) {
      if (shut || window_key_roots.has(win) || !win.windowRoot) return;
      const root = win.windowRoot;
      const keydown = (event) => {
        try {
          on_window_key(win, event);
          on_line_key(win, event);
        } catch (error) {
          log_once(`a window key was left alone after an error: ${error}`);
        }
      };
      root.addEventListener("keydown", keydown, true);
      window_key_roots.set(win, () => root.removeEventListener("keydown", keydown, true));
    }
    function unlisten_window_keys(win) {
      window_key_roots.get(win)?.();
      window_key_roots.delete(win);
    }
    function on_window_change(win, topic) {
      try {
        if (topic === "domwindowopened") listen_window_keys(win);
        else unlisten_window_keys(win);
      } catch (error) {
        log_once(`a window was left without window keys after an error: ${error}`);
      }
    }

    // Drops the focus from the text field of a page the key was typed in. Returns whether a field lost it.
    function blur_page_field(page) {
      if (page.document) {
        // Only the tab's own document: a subdialog (Manage Exceptions) keeps its Escape to close itself.
        const focused = deep_active(page.document);
        // A design mode document has no focused element to blur, so Escape stays the page's.
        if (page.document.defaultView?.browsingContext?.parent !== null || !is_field(focused)) return false;
        focused.blur();
        return true;
      }
      // The report covers the top document only, so a field in an iframe leaves Escape to the page.
      const report = reports.get(page.browser);
      if (report?.inner !== page.browser.innerWindowID || !report.text_field) return false;
      page.browser.messageManager.sendAsyncMessage(BLUR_MESSAGE, { inner: page.browser.innerWindowID, escape: true });
      return true;
    }

    // The page the taker's context names: its key's target must still be in that tab.
    function page_of_context(context) {
      const page = page_of(context.window, context.event.target);
      return page?.browser === context.browser ? page : null;
    }

    // An Escape for the page, which has no way to tell it from the user's. A page in this process takes it from here, and another process takes it from its frame script. The event is untrusted in a content process, and trusted in a system-principal page, so `sending_escape` keeps on_key from taking it again.
    function send_escape_to_page(page) {
      if (page.document) {
        const view = page.document.defaultView;
        const target = deep_active(page.document) ?? page.document.documentElement;
        sending_escape = true;
        try {
          for (const type of ["keydown", "keyup"]) target.dispatchEvent(new view.KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true, composed: true }));
        } finally {
          sending_escape = false;
        }
        return true;
      }
      page.browser.messageManager.sendAsyncMessage(SEND_ESCAPE_MESSAGE, { inner: page.browser.innerWindowID });
      return true;
    }

    // Escape leaves a field on a page the module handles, as it does on a web page. The blur is the module's own: the page's Escape does not run, so a search box keeps its text.
    // A feature holding the window's keys or an ignored tab keeps Escape for itself. Returns whether the key was used.
    // Only for a taker with no field_key: the taker that has one decides itself, so a remapped Escape works.
    function escape_blurs_field(win, page, state, event) {
      if (event.key !== "Escape" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
      if (typeof key_taker?.field_key === "function" || key_holders.has(win) || key_taker?.ignores?.(page.browser) === true) return false;
      const tab = win.gBrowser.getTabForBrowser(page.browser);
      if (!left_to_module(win, state, page.browser, tab)) return false;
      if (!blur_page_field(page)) return false;
      key_taker?.reset(win);
      event.preventDefault();
      event.stopPropagation();
      return true;
    }

    // The taker sees a key only where the module may take it: on a tab left to the module. The one predicate for a key typed into a text field is `in_field`.
    // `row_runs` says a single-key row would run the key. A taker with no `field_key` sees no key in a field.
    function offer_key(win, page, state, event, row_runs, tree) {
      const tab = win.gBrowser.getTabForBrowser(page.browser);
      if (!left_to_module(win, state, page.browser, tab)) {
        key_taker.reset(win);
        return false;
      }
      const field = in_field(win, page, event);
      if (field && typeof key_taker.field_key !== "function") {
        key_taker.reset(win);
        return false;
      }
      const context = { window: win, browser: page.browser, tab, event, tree, row_runs, in_field: field, insert_keys: state.insert_keys, insert_seqs: state.insert_seqs, insert_timeout_ms: state.insert_timeout_ms };
      const taken = field ? key_taker.field_key(context) : key_taker.key(context);
      if (taken === true) {
        event.preventDefault();
        event.stopPropagation();
      }
      // The page types in a field, so the rows never run there.
      if (field) return taken === true;
      return taken === true || taken === false ? taken : undefined;
    }

    // `blur_on_load`, as DesertFox does on web pages: a field the page focused as it loaded, before any key or click, loses the focus, so the keys work at once.
    // The frame script marks such a report, and the blur goes back to it only when the module would take a key on that page.
    function blur_load_focus(browser, inner) {
      // The windows the core attached, not `browser.ownerGlobal`: the window as the sandbox sees it through that path hides `gBrowser`. A DevTools window among them has none.
      const win = [...windows.keys()].find((each) => each.gBrowser?.getTabForBrowser(browser));
      if (!win) return;
      const tab = win.gBrowser.getTabForBrowser(browser);
      const state = state_for(win);
      if (state?.blur_on_load && left_to_module(win, state, browser, tab)) browser.messageManager.sendAsyncMessage(BLUR_MESSAGE, { inner });
    }

    // ---- Keys the module types into the browser window's own parts.

    const TYPED_KEY_CODES = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, Enter: 13 };

    // The element with the focus, followed into frames of this process (the sidebar panel, a docked DevTools toolbox).
    function focused_element(win) {
      let element = win.document.commandDispatcher?.focusedElement ?? deep_active(win.document);
      while ((element?.localName === "browser" || element?.localName === "iframe") && !element.isRemoteBrowser && element.contentDocument) {
        const inner = deep_active(element.contentDocument);
        if (!inner) break;
        element = inner;
      }
      return element;
    }

    // DevTools documents are chrome:// or about:devtools pages. A frame inside one (a panel of the toolbox) counts through its embedders.
    function in_devtools(element) {
      for (let doc = element?.ownerDocument; doc; doc = doc.defaultView?.browsingContext?.embedderElement?.ownerDocument) {
        const url = String(doc.documentURI ?? "");
        if (url.startsWith("chrome://devtools/") || url.startsWith("about:devtools")) return true;
      }
      return false;
    }

    // An open XUL menupopup takes every key of its window, a focused field's too, unless it leaves them to its field.
    // Firefox reads only "true" and "shortcuts" as leaving keys, and its select popup sets "false" once its search box blurs. "shortcuts" (the select popup on Windows) still takes the arrow keys.
    const leaves_keys_to_field = (popup) => popup.getAttribute("ignorekeys") === "true";

    // A dialog's menu sits in the dialog's own document, so the focused element's document is read too.
    function key_taking_menu_open(win, focused) {
      for (const doc of new Set([win.document, focused?.ownerDocument])) {
        if (!doc) continue;
        for (const popup of doc.querySelectorAll("menupopup")) if (popup.state === "open" && !leaves_keys_to_field(popup)) return true;
      }
      return false;
    }

    // True while a key the module types itself goes through the window's listeners.
    let typing_key = false;
    // A text input processor refuses to start inside a key's dispatch, so the key goes out after the current event. The focus can move before then, so the guards run again.
    function type_key(win, key, still_holds, options) {
      if (!Object.hasOwn(TYPED_KEY_CODES, key)) return false;
      const menu_owns_keys = options?.menu_owns_keys === true;
      const refused = () => {
        const focused = focused_element(win);
        if (in_devtools(focused)) return true;
        if (!is_field(focused) && !ime_in_field(win)) return false;
        return !(menu_owns_keys && key_taking_menu_open(win, focused));
      };
      if (refused()) return false;
      win.setTimeout(() => {
        try {
          if (shut || win.closed || refused() || !still_holds()) return;
          const processor = Components.classes["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
          if (!processor.beginInputTransaction(win, () => true)) {
            log_once(`Firefox refused to type ${key}`);
            return;
          }
          const event = new win.KeyboardEvent("", { key, code: key, keyCode: TYPED_KEY_CODES[key] });
          typing_key = true;
          try {
            processor.keydown(event);
            processor.keyup(event);
          } finally {
            typing_key = false;
          }
        } catch (error) {
          log_once(`a typed ${key} was dropped after an error: ${error}`);
        }
      }, 0);
      return true;
    }

    // ---- The focus turn: a command typed in the sidebar that switches the tab leaves the focus in the sidebar. The sidebar feature and the locked pages feature (an add-on's panel) both open turns here.
    // Firefox blurs the sidebar in a tab switch and focuses the new tab's page, before TabSelect when that page can show at once and later when it cannot. Then it fires TabSwitchDone.
    // So a switch while a command of the turn runs counts as that command's, and the element that had the focus takes it back as soon as the page of that tab gets it, or else at TabSwitchDone. It takes it once per switch.
    // A click, a chord, a named key, a key typed elsewhere, the window going to the back and a command that focuses a page (`end_focus_turn`) are the user's own move and end the turn. Typed text does not: the next `J` of a fast pair can come before the switch ends.
    const SWITCH_DONE_MS = 5000;
    // Per window, its one turn. `armed_tab` is the tab a command's switch went to, until the focus is back or the switch ended.
    const focus_turns = new Map();
    // A page of the parent process, such as about:addons, holds the focus and the keys in an element of its own and not in its <browser>.
    const is_in_browser = (element, browser) => element === browser || element?.ownerDocument?.defaultView?.browsingContext?.top?.embedderElement === browser;
    const end_focus_turn = (win) => focus_turns.get(win)?.end();

    function open_focus_turn(win, { place, owns, opened_tabs_keep_focus = false, event }) {
      const focused = focused_element(win);
      if (shut || !win.gBrowser || !owns(focused)) return () => {};
      if (focus_turns.get(win)?.place !== place) end_focus_turn(win);
      const turn = focus_turns.get(win) ?? start_focus_turn(win, place, owns, opened_tabs_keep_focus);
      turn.element = focused;
      turn.running_commands += 1;
      turn.own_event = event;
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        turn.running_commands -= 1;
        if (turn.running_commands === 0 && !turn.armed_tab) turn.end();
      };
    }

    function start_focus_turn(win, place, owns, opened_tabs_keep_focus) {
      const opened = new WeakSet();
      const turn = { place, element: undefined, running_commands: 0, armed_tab: undefined, timer: 0, own_event: undefined, end: undefined };
      const on_key = (event) => {
        // A modifier's own keydown says nothing yet: the Shift of a `J` comes before the `J`.
        if (event === turn.own_event || MODIFIER_KEYS.has(event.key) || !event.isTrusted) return;
        // The module types an arrow for a list move. Its Enter opens a row, which can move the focus on purpose.
        if (typing_key && event.key !== "Enter") return;
        const is_text = event.key?.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
        if (!is_text || !(owns(event.target) || is_in_browser(event.target, win.gBrowser.selectedBrowser))) turn.end();
      };
      const on_open = ({ target }) => opened.add(target);
      const disarm = () => {
        turn.armed_tab = undefined;
        clearTimeout(turn.timer);
        if (turn.running_commands === 0) turn.end();
      };
      const take_back = () => {
        const browser = win.gBrowser.selectedBrowser;
        if (!turn.armed_tab || turn.armed_tab !== win.gBrowser.selectedTab || !is_in_browser(focused_element(win), browser)) return;
        if (Services.focus?.activeWindow !== win || !core.may_act(win) || turn.element.isConnected === false || !owns(turn.element)) return;
        turn.element.focus();
        disarm();
      };
      const on_select = () => {
        const tab = win.gBrowser.selectedTab;
        clearTimeout(turn.timer);
        turn.armed_tab = opened_tabs_keep_focus && opened.has(tab) ? undefined : tab;
        if (!turn.armed_tab) return turn.end();
        turn.timer = setTimeout(() => turn.end(), SWITCH_DONE_MS);
        // A page that can show at once has the focus before Firefox fires TabSelect.
        void Promise.resolve().then(guarded_take_back);
      };
      const on_focus = () => {
        const focused = focused_element(win);
        // A list move while the switch is under way: the focus goes back to the row it reached.
        if (owns(focused)) turn.element = focused;
        // After Firefox's own focus call has returned.
        else if (turn.armed_tab) void Promise.resolve().then(guarded_take_back);
      };
      const on_done = () => {
        take_back();
        if (turn.armed_tab) disarm();
      };
      const guarded = (fn) => (event) => {
        try {
          fn(event);
        } catch (error) {
          turn.end();
          log_once(`the focus stayed where a tab switch put it after an error: ${error}`);
        }
      };
      const guarded_take_back = guarded(take_back);
      const on_user_move = (event) => event.isTrusted && turn.end();
      const hooks = [
        [win.windowRoot, "keydown", guarded(on_key), true],
        [win.windowRoot, "mousedown", on_user_move, true],
        [win.windowRoot, "pointerdown", on_user_move, true],
        [win, "TabOpen", on_open, false],
        [win, "TabSelect", guarded(on_select), false],
        [win, "focus", guarded(on_focus), true],
        [win, "TabSwitchDone", guarded(on_done), false],
        // Not "blur", which the window also gets while the focus moves between it and the sidebar's document.
        [win, "deactivate", on_user_move, false],
        [win, "unload", () => turn.end(), false],
      ];
      for (const [target, type, listener, capture] of hooks) target.addEventListener(type, listener, capture);
      turn.end = () => {
        clearTimeout(turn.timer);
        turn.armed_tab = undefined;
        if (focus_turns.get(win) === turn) focus_turns.delete(win);
        for (const [target, type, listener, capture] of hooks.splice(0)) target.removeEventListener(type, listener, capture);
      };
      focus_turns.set(win, turn);
      return turn;
    }
    const end_focus_turns = () => [...focus_turns.keys()].forEach(end_focus_turn);
    // A new DesertFox knows nothing of a command typed for the one before.
    hello_listeners.push(end_focus_turns);

    // ---- The frame script: per document, whether DesertFox's content script listens and whether the focus is in a field.

    function report_frame_script() {
      const ADDON_ID = "desertfox@uhs-robert";
      const MESSAGE = "desertfox-browser-module:report";
      const ENABLED_PREF = "desertfox.browser_module.enabled";
      // LOAD_BLUR_MS: the window of `blur_on_load` in src/content/main.ts.
      const LOAD_BLUR_MS = 1000;
      const listener_service = Components.classes["@mozilla.org/eventlistenerservice;1"].getService(Components.interfaces.nsIEventListenerService);
      const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
      // A content script's listener lives in its sandbox, whose metadata names the add-on. DesertFox needs no change for this.
      function desertfox_listeners(win) {
        let count = 0;
        for (const target of [win, win.document, win.document?.documentElement]) {
          if (!target) continue;
          let infos = [];
          try {
            infos = listener_service.getListenerInfoFor(target);
          } catch (_) {
            continue;
          }
          for (const info of infos) {
            if (info.type !== "keydown") continue;
            try {
              const metadata = Components.utils.getSandboxMetadata(Components.utils.getGlobalForObject(info.listenerObject));
              if (metadata?.addonId === ADDON_ID) count++;
            } catch (_) {
              // A listener of the page itself has no sandbox metadata.
            }
          }
        }
        return count;
      }
      const TEXT_INPUT = /^(?!button$|checkbox$|radio$|submit$|reset$|image$|file$|range$|color$|hidden$)/;
      const is_field = (node) =>
        !!node?.localName &&
        (node.isContentEditable || node.localName === "textarea" || node.localName === "select" || (node.localName === "input" && TEXT_INPUT.test(node.type || "text")));
      function deep_active(doc) {
        let active_element = doc?.activeElement;
        while (active_element?.shadowRoot?.activeElement) active_element = active_element.shadowRoot.activeElement;
        return active_element;
      }
      const field_has_focus = (doc) => is_field(deep_active(doc)) || doc.designMode === "on";
      // Loaded once for the session, so it does nothing while the pref is off.
      const module_on = () => {
        try {
          return Services.prefs.getBoolPref(ENABLED_PREF, false);
        } catch (_) {
          return false;
        }
      };
      let load_blur_ends = 0;
      // BLURS_PER_WINDOW: as in src/content/main.ts. A page that takes the focus back after them keeps the field, so no blur and refocus loop runs.
      const BLURS_PER_WINDOW = 5;
      let blurs_left = 0;
      // A key or click of the user's own in this document, which no held key's repeat sets. Once set, no load window opens: DOMContentLoaded and load each open one, and input between them must keep its field.
      let user_input_inner = 0;
      const open_load_blur = (by_switch = false) => {
        if (!by_switch && user_input_inner === content?.windowGlobalChild?.innerWindowId) return;
        load_blur_ends = Date.now() + LOAD_BLUR_MS;
        blurs_left = BLURS_PER_WINDOW;
      };
      const end_load_blur = () => {
        load_blur_ends = 0;
      };
      // Whether the focus is still the page's own: the window is open. Input ends it, not user activation: the repeats of a held Shift+J give each tab they pass activation, and a page used once keeps it for good.
      const page_focus = () => Date.now() < load_blur_ends;
      function report() {
        try {
          const win = content;
          if (!module_on() || !win?.document || !win.windowGlobalChild) return;
          const field = field_has_focus(win.document);
          // text_field is a real field, which field is not: design mode counts for the key gate but has nothing to blur.
          const text_field = is_field(deep_active(win.document));
          sendAsyncMessage(MESSAGE, { inner: win.windowGlobalChild.innerWindowId, listeners: desertfox_listeners(win), field, text_field, load_focus: field && page_focus() });
        } catch (_) {
          // A document going away mid-report sends nothing. The next report covers it.
        }
      }
      const for_top = (handler) => (event) => {
        if (event.target === content?.document) handler();
      };
      addEventListener("DOMContentLoaded", for_top(() => (open_load_blur(), report())), true);
      addEventListener("pageshow", for_top(report), true);
      // A content script that came after DOMContentLoaded shows on this later look.
      addEventListener("load", for_top(() => (open_load_blur(), setTimeout(report, 500))), true);
      // The tab shown again: a page that focuses its field on each show gets the same blur as on load. The report covers a field that already holds the focus.
      addEventListener(
        "visibilitychange",
        for_top(() => (content.document.hidden ? end_load_blur() : (open_load_blur(true), report()))),
        true,
      );
      // A held key repeats into each tab it switches to, and a modifier alone is no input to the page, so neither ends the window.
      const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "OS"]);
      const end_load_blur_by_input = () => {
        user_input_inner = content?.windowGlobalChild?.innerWindowId ?? 0;
        end_load_blur();
      };
      addEventListener("keydown", (event) => event.isTrusted && !event.repeat && !MODIFIER_KEYS.has(event.key) && end_load_blur_by_input(), true);
      addEventListener("mousedown", (event) => event.isTrusted && end_load_blur_by_input(), true);
      addEventListener("focusin", report, true);
      addEventListener("focusout", () => setTimeout(report, 0), true);
      addMessageListener("desertfox-browser-module:report-now", report);
      addMessageListener("desertfox-browser-module:blur", ({ data }) => {
        try {
          const win = content;
          if (!module_on() || win?.windowGlobalChild?.innerWindowId !== data?.inner || (data.escape !== true && !page_focus())) return;
          const focused = deep_active(win.document);
          if (!is_field(focused)) return;
          // Only a blur spends the allowance: a second report sent before the first blur came back finds no field.
          if (data.escape !== true && --blurs_left < 1) end_load_blur();
          focused.blur();
        } catch (_) {
          // A document going away keeps its focus.
        }
      });
      addMessageListener("desertfox-browser-module:send-escape", ({ data }) => {
        try {
          const win = content;
          if (!module_on() || win?.windowGlobalChild?.innerWindowId !== data?.inner) return;
          const target = deep_active(win.document) ?? win.document.documentElement;
          for (const type of ["keydown", "keyup"]) target.dispatchEvent(new win.KeyboardEvent(type, { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true, composed: true }));
        } catch (_) {
          // A document going away has nothing to receive the key.
        }
      });
      report();
    }

    // A script is a function, or the text of a feature built from sources (add_frame_script_text).
    const frame_script_url = (script) => "data:application/javascript;charset=utf-8," + encodeURIComponent(typeof script === "string" ? script : `(${script})();`);

    function activate() {
      if (active || shut) return;
      active = true;
      for (const fn of frame_scripts) Services.mm.loadFrameScript(frame_script_url(fn), true);
      for (const fn of process_scripts) Services.ppmm.loadProcessScript(frame_script_url(fn), true);
      say_hello(desertfox());
    }

    function on_pref_change() {
      try {
        key_taker?.reset();
        // The frame scripts load once and stay, but a pref turned off took the hello back, so turning it on says it again and asks each tab for a fresh report.
        if (enabled_by_pref()) {
          const was_active = active;
          activate();
          say_hello(desertfox());
          if (was_active) Services.mm.broadcastAsyncMessage(REPORT_NOW_MESSAGE);
        } else if (active) {
          // The reader stops here, so it would miss the withdrawal that drops an answer with typed keys.
          drop_read_answers(desertfox(), []);
          take_back_hello();
          reports = new WeakMap();
          fail_awaited("the module turned off");
        }
      } catch (error) {
        log_once(`the switch change failed: ${error}`);
      }
    }

    // ---- The messages. The extension's requests come on its from-extension list, and the module's own requests and replies go on the from-module list.
    // src/background/browser_module.ts is the other end. The checks copy validate_message_list in src/shared/browser_module_protocol.ts.

    const MESSAGE_ID = /^[A-Za-z0-9_-]{1,32}$/;
    const HANDLER_FAILED = "the request failed";
    const kind_handlers = new Map();
    let key_taker;
    let devtools_claim = null;
    // The mode key claims in the order they were made, each { fn, remote }, and per window the one feature whose mode holds it, { owner, leave, holds_keys_of }.
    const mode_claims = [];
    const mode_owners = new WeakMap();
    // The one storage listener: DesertFox's bucket and its listeners belong to one extension object, so a reloaded DesertFox needs it again.
    let listening = { extension: undefined, stop: () => undefined };
    // Per extension object: the ids already handled, and the module's own list as last written. An extension reload empties both lists.
    const handled_ids = new WeakMap();
    const own_lists = new WeakMap();
    let sent = 0;
    // The on_reply of each call the module started, by request id, oldest first.
    const MAX_AWAITED_REPLIES = 256;
    const awaited_replies = new Map();
    const session_watchers = new Map();
    // Every half-typed key change goes through the taker's `key` or `reset`, so the watchers hear it after those.
    const pending_watchers = new Set();
    // Per window, the walk handle of the one-shot normal prefix (`key_walk` with `once`) that waits for its command. Only that handle clears it, so a walk that ended late leaves a newer walk's mark alone, and a closed window is not held.
    let once_walks = new WeakMap();
    // The panel sets of the state's `which_key.modes` (WHICH_KEY_MODE_SOURCES in the protocol): the sidebar table, the strip's tab range and the DevTools `g` group. Then `keymap:` and each keymap mode's name, whose panels sit apart in `which_key.keymap_modes`, so a mode may share a name with a set.
    const PENDING_SOURCES = ["sidebar", "range", "devtools", "surface", "addon_popup", "keymap:popup", "keymap:devtools", "keymap:media"];
    // Per window, the keys a feature set with set_pending_keys and the tab selected then.
    let outside_pending = new WeakMap();
    // A taker reset ends every walk of the window (all windows without one), and the walk's own end is not called then.
    const drop_once_marks = (win) => (win ? once_walks.delete(win) : (once_walks = new WeakMap()));
    const drop_outside_pending = (win) => (win ? outside_pending.delete(win) : (outside_pending = new WeakMap()));
    const command_watchers = [];
    // Runs a command a key named. The watchers see it first, so a watcher that asks the page for something has its question in before the command's own message.
    function run_watched(id, command, context) {
      for (const watcher of command_watchers) {
        try {
          watcher(id, context.args, context);
        } catch (error) {
          log_once(`a command watcher failed: ${error}`);
        }
      }
      return command.run(context);
    }
    const root_list_watchers = new Set();
    // Whether a watcher drew the list, so a key that asks for it can stay Firefox's when nothing draws.
    const tell_root_list = (win, shown, which) => {
      let drawn = false;
      for (const watcher of [...root_list_watchers]) {
        try {
          if (watcher(win, shown, which) === true) drawn = true;
        } catch (error) {
          log_once(`a watcher of the root list failed: ${error}`);
        }
      }
      return drawn;
    };
    commands.set("help.whichkey", { args: {}, run: ({ window }) => void tell_root_list(window, true) });
    const after_pending = (win, result) => {
      for (const watcher of [...pending_watchers]) {
        try {
          watcher(win);
        } catch (error) {
          log_once(`a watcher of the half-typed keys failed: ${error}`);
        }
      }
      return result;
    };

    // As the extension's reader does, an error loses control and bidi characters before anyone shows it.
    const printable = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, "");
    // A DevTools table: `field` names the row's action or op. A value this module does not know drops its row only (devtools_known_rows), so a newer extension's row costs no other key.
    const devtools_table_fits = (value, max_rows, field) => {
      if (!Array.isArray(value) || value.length === 0 || value.length > max_rows) return false;
      const seen = new Set();
      for (const row of value) {
        if (!is_record(row) || typeof row.key !== "string" || [...row.key].length !== 1 || /[\s\p{Cc}\p{Cf}]/u.test(row.key) || typeof row[field] !== "string" || seen.has(row.key)) return false;
        seen.add(row.key);
      }
      return true;
    };
    const devtools_known_rows = (rows, field, allowed) => rows.filter((row) => allowed.includes(row[field])).map((row) => ({ key: row.key, [field]: row[field] }));
    // An arg kind with no branch here falls through to the number check, so a new kind needs its own line.
    const arg_fits = (kind, value) => {
      if (kind === "devtools_keys") return devtools_table_fits(value, MAX_DEVTOOLS_KEY_ROWS, "action");
      if (kind === "devtools_visual_keys") return devtools_table_fits(value, MAX_DEVTOOLS_VISUAL_ROWS, "op");
      if (kind === "axis") return value === "x" || value === "y";
      if (kind === "text") return typeof value === "string";
      if (kind === "region") return PANE_REGIONS.includes(value);
      if (kind === "sidebar_panel") return SIDEBAR_PANELS.includes(value);
      if (kind === "addon_id") return typeof value === "string" && value.length <= MAX_ADDON_ID_CHARS && new RegExp(ADDON_ID_PATTERN).test(value);
      if (kind === "chat_prompt") return CHAT_PROMPTS.includes(value);
      if (kind === "document_uuid") return typeof value === "string" && new RegExp(DOCUMENT_UUID_PATTERN).test(value);
      if (kind === "bundle") return BUNDLE_NAMES.includes(value);
      if (kind === "chat_text") return typeof value === "string" && value.length > 0 && [...value].length <= MAX_CHAT_TEXT_CHARS && !/[\p{Cc}\p{Cf}]/u.test(value.replaceAll("\n", ""));
      if (kind === "direction") return value === "left" || value === "right" || value === "down";
      if (kind === "focus_direction") return PANE_FOCUS_DIRECTIONS.includes(value);
      if (kind === "resize_axis") return PANE_RESIZE_AXES.includes(value);
      if (kind === "move_direction") return value === "left" || value === "right" || value === "down";
      if (kind === "page_hint_action") return PAGE_HINT_ACTIONS.includes(value);
      if (kind === "page_hint_filter") return value === undefined || PAGE_HINT_FILTERS.includes(value);
      if (kind === "firefox_page") return MODULE_FIREFOX_PAGES.includes(value);
      if (kind === "position_op") return POSITION_OPS.includes(value);
      if (kind === "visual_mode") return VISUAL_REPORT_MODES.includes(value);
      if (kind === "start_mode") return START_MODES.includes(value);
      if (kind === "macro_mode") return MACRO_MODES.includes(value);
      if (kind === "media_action") return MODULE_MEDIA_ACTIONS.includes(value);
      if (kind === "media_value") return value === undefined || MODULE_MEDIA_VALUES.includes(value);
      if (kind === "zoom_step") return ZOOM_STEPS.includes(value);
      if (kind === "zoom_times") return Number.isInteger(value) && value >= 1 && value <= MAX_ZOOM_TIMES;
      if (kind === "vim_field_place") return VIM_FIELD_PLACES.includes(value);
      if (kind === "vim_field_op") return VIM_FIELD_OPS.includes(value);
      if (kind === "vim_field_keys") return typeof value === "string" && (value === "" || (value.split(" ").length <= MAX_VIM_FIELD_KEYS && value.split(" ").every((key) => KEY_TOKEN.test(key))));
      if (kind === "vim_field_text") return typeof value === "string" && value.length <= MAX_VIM_FIELD_TEXT && !/[\r\n]/.test(value);
      if (kind === "history_steps") return Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_HISTORY_STEPS;
      if (kind === "module_notice") return MODULE_NOTICE_IDS.includes(value);
      if (kind === "notice_count") return value === undefined || (Number.isInteger(value) && value >= 0 && value <= MAX_NOTICE_COUNT);
      if (kind === "notice_counts") return value === undefined || (Array.isArray(value) && value.length <= MAX_NOTICE_COUNTS && Array.from(value).every((each) => Number.isInteger(each) && each >= 0 && each <= MAX_NOTICE_COUNT));
      if (kind === "optional_open_where") return value === undefined || FIREFOX_PAGE_WHERE.includes(value);
      if (kind === "optional_text") return value === undefined || typeof value === "string";
      if (kind === "optional_int" && value === undefined) return true;
      if (kind === "step") return Number.isInteger(value) && value !== 0 && Math.abs(value) <= MAX_RESIZE_STEPS;
      return typeof value === "number" && Number.isFinite(value) && (kind === "number" || Number.isInteger(value));
    };
    // json_bytes: undefined for a value that is not plain data.
    const byte_size = (value) => {
      try {
        const text = JSON.stringify(value);
        return text === undefined ? undefined : new TextEncoder().encode(text).length;
      } catch (_) {
        return undefined;
      }
    };
    const fits_bytes = (value, limit) => (byte_size(value) ?? Number.POSITIVE_INFINITY) <= limit;
    // kind_bytes and message_list_bytes: a list has room for two of its largest messages and the envelopes beside them.
    const kind_bytes = (row) => Math.min(row.max_bytes ?? MAX_MESSAGE_LIST_BYTES, MAX_KIND_BYTES);
    const list_bytes = (kinds) => Math.max(MAX_MESSAGE_LIST_BYTES, ...Object.values(kinds).map((row) => 2 * kind_bytes(row))) + MESSAGE_ENVELOPE_BYTES;

    // validate_message: { message } or { problem }.
    function checked_message(value, kinds) {
      if (!is_record(value)) return { problem: "a message must be a table" };
      if (value.v !== PROTOCOL_VERSION) return { problem: "a message has another protocol version" };
      if (value.reply_to !== undefined) {
        if (typeof value.reply_to !== "string" || !MESSAGE_ID.test(value.reply_to)) return { problem: "reply_to must be a message id" };
        if (typeof value.ok !== "boolean") return { problem: "ok must be true or false" };
        if (value.error !== undefined && (typeof value.error !== "string" || value.error.length > MAX_ERROR_CHARS)) return { problem: "error must be short text" };
        if (value.value !== undefined && (typeof value.value !== "string" || !fits_bytes(value, MAX_KIND_BYTES))) return { problem: "value must be text within the size limit" };
        return { message: { reply_to: value.reply_to, ok: value.ok, ...(value.error === undefined ? {} : { error: printable(value.error) }), ...(value.value === undefined ? {} : { value: value.value }) } };
      }
      if (typeof value.id !== "string" || !MESSAGE_ID.test(value.id)) return { problem: "a request needs an id of 1 to 32 letters, digits, - or _" };
      if (typeof value.kind !== "string" || !Object.hasOwn(kinds, value.kind)) return { problem: "the kind is not on the allow list" };
      if (!fits_bytes(value, kind_bytes(kinds[value.kind]))) return { problem: `a ${value.kind} message is over its size limit` };
      if (value.sent_at !== undefined && (typeof value.sent_at !== "number" || !Number.isSafeInteger(value.sent_at) || value.sent_at < 0)) return { problem: "sent_at must be whole ms since the epoch" };
      const given = value.args ?? {};
      if (!is_record(given)) return { problem: "args must be a table" };
      const args = {};
      for (const [name, kind] of Object.entries(kinds[value.kind].args)) {
        if (!arg_fits(kind, given[name])) return { problem: `${value.kind} ${name} has the wrong shape` };
        // A table's rows keep only the fields the module reads, as fresh objects of this sandbox.
        if (given[name] !== undefined) args[name] = kind === "devtools_keys" ? devtools_known_rows(given[name], "action", DEVTOOLS_ACTIONS) : kind === "devtools_visual_keys" ? devtools_known_rows(given[name], "op", DEVTOOLS_VISUAL_OPS) : given[name];
      }
      return { message: { v: PROTOCOL_VERSION, id: value.id, kind: value.kind, args, ...(value.sent_at === undefined ? {} : { sent_at: value.sent_at }) } };
    }

    // validate_message_list with `now`: undefined for a list that is not a list or is too big, else the messages and the refused requests with a usable id.
    function checked_list(value, kinds, now) {
      if (!Array.isArray(value) || value.length > MAX_MESSAGES || !fits_bytes(value, list_bytes(kinds))) return undefined;
      const list = { messages: [], refused: [] };
      for (const item of value) {
        const { message, problem } = checked_message(item, kinds);
        if (message?.id !== undefined && message.sent_at !== undefined && now - message.sent_at > (kinds[message.kind].max_age_ms ?? DEFAULT_MAX_AGE_MS)) {
          if (kinds[message.kind].reply) list.refused.push({ id: message.id, error: "the request is too old" });
        } else if (message) list.messages.push(message);
        else if (is_record(item) && item.v === PROTOCOL_VERSION && item.reply_to === undefined && typeof item.id === "string" && MESSAGE_ID.test(item.id) && (typeof item.kind !== "string" || !Object.hasOwn(kinds, item.kind) || kinds[item.kind].reply)) {
          list.refused.push({ id: item.id, error: problem.slice(0, MAX_ERROR_CHARS) });
        }
      }
      return list;
    }

    // A bounded memory: the oldest ids go first.
    function first_time(extension, id) {
      let ids = handled_ids.get(extension);
      if (!ids) handled_ids.set(extension, (ids = new Set()));
      if (ids.has(id)) return false;
      ids.add(id);
      for (const old of ids) if (ids.size > 4 * MAX_MESSAGES) ids.delete(old);
      return true;
    }

    // The newest messages that fit both caps, as the extension's writer keeps them. Nothing is written once the pref is off or DesertFox was reloaded, so a late reply goes nowhere. The one exception is a push that ends a field's session, which the pref going off causes and which takes the field's text out of both lists.
    // A request of a `scrub` kind carries a field's text. It leaves the list in the next write once its answer came, and every one leaves with a push of such a kind, which ends the field's session.
    const ends_field = (message) => MODULE_TO_EXTENSION_KINDS[message.kind]?.scrub === true && !MODULE_TO_EXTENSION_KINDS[message.kind].reply;
    const scrubbed = (list, messages, extension) => {
      const ends = messages.some(ends_field);
      return list.filter((message) => MODULE_TO_EXTENSION_KINDS[message.kind]?.scrub !== true || !MODULE_TO_EXTENSION_KINDS[message.kind].reply || !(ends || handled_ids.get(extension)?.has(`reply:${message.id}`)));
    };

    function append_own(extension, messages) {
      if ((!enabled_by_pref() && !messages.every(ends_field)) || shut || desertfox() !== extension) return false;
      let kept = [...scrubbed(own_lists.get(extension) ?? [], messages, extension), ...messages].slice(-MAX_MESSAGES);
      while (kept.length > 0 && !fits_bytes(kept, list_bytes(MODULE_TO_EXTENSION_KINDS))) kept = kept.slice(1);
      own_lists.set(extension, kept);
      write_session(extension, FROM_MODULE_STORAGE_KEY, kept);
      return true;
    }

    const reply_to = (id, ok, error, value) => ({ v: PROTOCOL_VERSION, reply_to: id, ok, ...(error === undefined ? {} : { error }), ...(value === undefined ? {} : { value }) });

    // A handler's result as a reply: `ok` only when it says so, its own error text cut to the cap, and a text `value` within the kind's limit (reply_fits).
    function reply_of(request, result) {
      if (!is_record(result)) return reply_to(request.id, false, HANDLER_FAILED);
      const reply = reply_to(request.id, result.ok === true, typeof result.error === "string" ? printable(result.error).slice(0, MAX_ERROR_CHARS) : undefined, typeof result.value === "string" ? result.value : undefined);
      return fits_bytes(reply, kind_bytes(EXTENSION_TO_MODULE_KINDS[request.kind])) ? reply : reply_to(request.id, false, "the answer is too large");
    }

    // The answers to a `scrub` kind hold keys the user typed. Each leaves the list once its request left the extension's list, which says that the extension read it.
    const scrub_answers = new Set();
    function drop_read_answers(extension, requests) {
      const asked = new Set(requests.map(({ id }) => id));
      const own = own_lists.get(extension) ?? [];
      const kept = own.filter(({ reply_to }) => reply_to === undefined || !scrub_answers.has(reply_to) || asked.has(reply_to));
      if (kept.length === own.length) return;
      for (const { reply_to } of own) if (!asked.has(reply_to)) scrub_answers.delete(reply_to);
      own_lists.set(extension, kept);
      write_session(extension, FROM_MODULE_STORAGE_KEY, kept);
    }

    function run_request(extension, request) {
      const wants_reply = EXTENSION_TO_MODULE_KINDS[request.kind].reply;
      if (EXTENSION_TO_MODULE_KINDS[request.kind].scrub) scrub_answers.add(request.id);
      const handler = kind_handlers.get(request.kind);
      if (!handler) {
        if (wants_reply) append_own(extension, [reply_to(request.id, false, "no handler for this kind")]);
        return;
      }
      // In a microtask, so the storage listener returns before any handler runs, and a handler that throws at once becomes a reply like one that rejects.
      Promise.resolve()
        .then(() => handler(request.args))
        .then(
          (result) => reply_of(request, result),
          (error) => {
            log_once(`the handler of ${request.kind} failed: ${error}`);
            return reply_to(request.id, false, HANDLER_FAILED);
          },
        )
        .then((reply) => {
          if (wants_reply) append_own(extension, [reply]);
        })
        .catch((error) => log_once(`a reply was not written: ${error}`));
    }

    // Each change carries the whole list, so the reader takes `newValue` and never reads the list again.
    function on_storage_change(extension, changes) {
      try {
        // The toolbar switch turned off: a sequence typed before it must not finish after it comes back on.
        // A new tree ends the walk now, not at the next key, so the status bar never shows keys of a tree that is gone. A rewrite of the same tree keeps it.
        if (Object.hasOwn(changes, STATE_STORAGE_KEY) && key_taker) {
          const before = read_state_value(deserialized(changes[STATE_STORAGE_KEY].oldValue));
          const after = read_state_value(deserialized(changes[STATE_STORAGE_KEY].newValue));
          if (after?.enabled !== true || JSON.stringify([before?.tree, before?.address_trees ?? []]) !== JSON.stringify([after.tree, after.address_trees])) key_taker.reset();
        }
        if (!enabled_by_pref() || shut || desertfox() !== extension) return;
        for (const [key, watchers] of session_watchers) if (Object.hasOwn(changes, key)) for (const watcher of watchers) tell_watcher(watcher, key, changes[key].newValue);
        if (!Object.hasOwn(changes, FROM_EXTENSION_STORAGE_KEY)) return;
        const holder = changes[FROM_EXTENSION_STORAGE_KEY].newValue;
        // The extension deletes its list as the setting browser_module turns off, which takes back every request.
        const list = checked_list(holder === undefined ? [] : deserialized(holder), EXTENSION_TO_MODULE_KINDS, Date.now());
        if (!list) return;
        drop_read_answers(extension, list.messages);
        const refusals = list.refused.filter(({ id }) => first_time(extension, id)).map(({ id, error }) => reply_to(id, false, error));
        if (refusals.length > 0) append_own(extension, refusals);
        for (const message of list.messages) {
          if (message.reply_to !== undefined) {
            if (first_time(extension, `reply:${message.reply_to}`)) hand_reply(message);
          } else if (first_time(extension, message.id)) run_request(extension, message);
        }
      } catch (error) {
        log_once(`a message list from DesertFox was dropped after an error: ${error}`);
      }
    }

    function tell_watcher(watcher, key, holder) {
      try {
        watcher(key, holder === undefined ? undefined : deserialized(holder));
      } catch (error) {
        log_once(`the watcher of ${key} failed: ${error}`);
      }
    }

    // Every call still waiting for its reply gets a failure, as no reply can come once the module stops reading.
    function fail_awaited(why) {
      for (const id of [...awaited_replies.keys()]) hand_reply(reply_to(id, false, why));
    }

    function hand_reply(reply) {
      const on_reply = awaited_replies.get(reply.reply_to);
      if (!on_reply) return;
      awaited_replies.delete(reply.reply_to);
      try {
        on_reply(reply);
      } catch (error) {
        log_once(`the reply handler of a call failed: ${error}`);
      }
    }

    function listen(extension) {
      if (!extension || listening.extension === extension) return;
      listening.stop();
      const stop = extensionStorageSession.registerListener(extension, (changes) => on_storage_change(extension, changes));
      listening = { extension, stop };
    }

    // ---- Once per process.

    function on_report(message) {
      try {
        const data = message.data;
        if (!is_record(data) || typeof data.inner !== "number" || typeof data.listeners !== "number" || typeof data.field !== "boolean") return;
        reports.set(message.target, { inner: data.inner, listeners: data.listeners, field: data.field, text_field: data.text_field === true });
        if (data.load_focus === true && data.field) blur_load_focus(message.target, data.inner);
      } catch (error) {
        log_once(`a report was dropped after an error: ${error}`);
      }
    }

    function on_ready(_name, extension) {
      try {
        if (extension?.id !== EXTENSION_ID) return;
        listen(extension);
        say_hello(extension);
      } catch (error) {
        log_once(`the hello failed: ${error}`);
      }
    }

    // ---- Once per process. Each registration is undone at shut down, and a start that fails halfway undoes what it did.

    const undo = [];
    try {
      frame_scripts.push(report_frame_script);
      Services.mm.addMessageListener(REPORT_MESSAGE, on_report);
      undo.push(() => Services.mm.removeMessageListener(REPORT_MESSAGE, on_report));
      Services.prefs.addObserver(ENABLED_PREF, on_pref_change);
      undo.push(() => Services.prefs.removeObserver(ENABLED_PREF, on_pref_change));
      Management.on("ready", on_ready);
      undo.push(() => Management.off("ready", on_ready));
      undo.push(() => listening.stop());
      for (const topic of ["domwindowopened", "domwindowclosed"]) {
        Services.obs.addObserver(on_window_change, topic);
        undo.push(() => Services.obs.removeObserver(on_window_change, topic));
      }
      listen(desertfox());
      if (enabled_by_pref()) activate();
    } catch (error) {
      shut = true;
      for (const step of undo) step();
      throw error;
    }

    // Turning off for the session also takes every window's listener away, and every feature's.
    const shut_down_steps = [];
    const key_holders = new WeakMap();
    let hint_drawing;
    let locked_page_rule;
    let page_hints;
    let print_panes;
    // Panels with no multi-view that the popup walk still takes the keys of.
    const WALKING_PANEL_IDS = new Set(["downloadsPanel", "sidebar-tools-overflow"]);
    // A permission prompt (`#notification-popup`) never walks: with the focus in the page, an arrow key goes to the page.
    const walking_panel = (panel) => panel.localName === "panel" && panel.id !== "notification-popup" && (WALKING_PANEL_IDS.has(panel.id) || !!panel.querySelector("panelmultiview"));
    let content_pages;
    let grab;
    let item_lists;
    let sidebar_lists;
    let vim_field;
    let workspace_ask;
    let chat_ask;
    let keymap_modes;
    let macro_reporter;
    const mode_replays = new Map();
    // The addresses a page hint session's copy picks kept, read once (`take_picked_links`). The cap is the page links feature's.
    let picked_links;
    const MAX_PICKED_LINKS = 500;
    const core = {
      attach(win) {
        if (shut || windows.has(win)) return;
        const keydown = (event) => {
          try {
            on_key(win, event);
          } catch (error) {
            // A Firefox internal that changed lands here: the key goes on to the page as if the module were not there.
            log_once(`a key was left to the page after an error: ${error}`);
          }
        };
        const unload = () => detach(win);
        listen_window_keys(win);
        win.addEventListener("keydown", keydown, true);
        win.addEventListener("unload", unload, { once: true });
        windows.set(win, () => {
          win.removeEventListener("keydown", keydown, true);
          win.removeEventListener("unload", unload);
        });
      },
      adopt(file_url) {
        if (adopted.has(file_url)) return;
        if (!file_url.startsWith(own_dir_url) || !/^[^/]+\.js$/.test(file_url.slice(own_dir_url.length))) {
          log_once(`refused a feature file outside its own folder: ${file_url}`);
          return;
        }
        adopted.add(file_url);
        try {
          Services.scriptloader.loadSubScriptWithOptions(file_url, { target: sandbox, ignoreCache: true, allowUnsafeURL: true });
        } catch (error) {
          turn_off(`the feature file ${file_url.slice(own_dir_url.length)} failed to start: ${error}`);
        }
      },
      define_command(id, spec) {
        if (commands.has(id)) log_once(`two feature files define ${id}, the first one runs it`);
        else commands.set(id, spec);
      },
      add_frame_script(fn) {
        frame_scripts.push(fn);
        if (active) Services.mm.loadFrameScript(frame_script_url(fn), true);
      },
      add_process_script(fn) {
        if (typeof fn !== "function") return log_once("a process script that is not a function was refused");
        process_scripts.push(fn);
        if (active) Services.ppmm.loadProcessScript(frame_script_url(fn), true);
      },
      add_frame_script_text(text) {
        if (typeof text !== "string") return log_once("a frame script text that is not text was refused");
        frame_scripts.push(text);
        if (active) Services.mm.loadFrameScript(frame_script_url(text), true);
      },
      register_kind(kind, handler) {
        if (!Object.hasOwn(EXTENSION_TO_MODULE_KINDS, kind)) log_once(`${kind} is not a kind the extension sends, so nothing answers it`);
        else if (kind_handlers.has(kind)) log_once(`two feature files answer ${kind}, the first one does`);
        else kind_handlers.set(kind, handler);
      },
      on_hello(fn) {
        hello_listeners.push(fn);
      },
      claim_devtools_keys(fn) {
        if (devtools_claim) return log_once("two feature files claim DevTools keys, the first one has them");
        devtools_claim = fn;
        watch_devtools_windows();
      },
      claim_mode_keys(fn, options) {
        if (typeof fn !== "function") return log_once("a mode key claim that is no function was refused");
        mode_claims.push({ fn, remote: options?.remote === true });
      },
      enter_mode(win, owner, leave, options) {
        if (typeof owner !== "string" || typeof leave !== "function") return false;
        const held = mode_owners.get(win);
        // Set first, so the old owner's leave, which may call leave_mode, finds the window taken.
        mode_owners.set(win, { owner, leave, holds_keys_of: options?.holds_keys_of });
        if (options?.holds_keys_of !== undefined) records_name_browsers = true;
        if (held && held.owner !== owner) {
          try {
            held.leave();
          } catch (error) {
            log_once(`the ${held.owner} mode did not leave cleanly: ${error}`);
          }
        }
        return true;
      },
      leave_mode(win, owner) {
        if (mode_owners.get(win)?.owner === owner) mode_owners.delete(win);
      },
      mode_owner: (win) => mode_owners.get(win)?.owner,
      send(kind, args = {}, on_reply = undefined) {
        const now = Date.now();
        const { message, problem } = checked_message({ v: PROTOCOL_VERSION, id: `m${now.toString(36)}-${sent++}`, kind, args, sent_at: now }, MODULE_TO_EXTENSION_KINDS);
        if (!message) return { ok: false, problem };
        const extension = desertfox();
        // Set before the write, so a reply the extension writes at once finds it.
        if (typeof on_reply === "function") awaited_replies.set(message.id, on_reply);
        let written = false;
        try {
          written = !!extension && append_own(extension, [message]);
        } catch (error) {
          log_once(`a call was not written: ${error}`);
        }
        if (!written) {
          awaited_replies.delete(message.id);
          return { ok: false, problem: "the module or DesertFox is off" };
        }
        // The oldest waits past the cap end with a failure, so no caller waits forever.
        for (const id of awaited_replies.keys()) if (awaited_replies.size > MAX_AWAITED_REPLIES) hand_reply(reply_to(id, false, "too many calls wait for a reply"));
        return { ok: true, id: message.id };
      },
      send_key(win, kind, args, { opens_line, event, on_reply, on_line_end } = {}) {
        if (opens_line !== true) return core.send(kind, args, on_reply);
        const place_of_key = ({ originalTarget, target }) => line_place(win, originalTarget ?? target);
        const place = place_of_key(event);
        // Before the send, so no key and no reply comes ahead of the hold.
        const hold = key_taker?.hold_line_keys?.(win, { page: win.gBrowser?.getTabForBrowser(place) ? place : undefined, keeps: (next) => place_of_key(next) === place, on_end: on_line_end });
        // The reply is ok also when no line opened. An open panel owns the hold by then, and this end does nothing to it.
        const sent = core.send(kind, args, (reply) => {
          hold?.end();
          on_reply?.(reply);
        });
        if (!sent.ok) hold?.end();
        return sent;
      },
      watch_session(keys, watcher) {
        for (const key of keys) session_watchers.set(key, [...(session_watchers.get(key) ?? []), watcher]);
      },
      define_window_op(op, run) {
        if (!WINDOW_KEY_OPS.includes(op) || window_ops.has(op) || typeof run !== "function") return log_once(`a window key op ${op} was refused`);
        window_ops.set(op, run);
      },
      on_window_key(fn) {
        if (typeof fn === "function") window_key_listeners.push(fn);
      },
      log_once,
      set_hello_flag(part, on) {
        if (!MODULE_PARTS.includes(part) || typeof on !== "boolean") {
          log_once(`refused the hello part ${String(part)}`);
          return false;
        }
        if (parts_on.has(part) === on) return true;
        if (on) parts_on.add(part);
        else parts_on.delete(part);
        const extension = desertfox();
        if (extension && hello_for.has(extension)) say_hello(extension, true);
        return true;
      },
      take_keys(taker) {
        if (key_taker) log_once("two feature files take keys, the first one does");
        // A key the taker sees went to a page, and a reset follows a refused key or the module turning off, so keys another feature set there are stale.
        else if (typeof taker?.key === "function" && typeof taker.reset === "function") key_taker = { ...taker, key: (context) => (outside_pending.delete(context.window), after_pending(context.window, taker.key(context))), reset: (win) => (drop_outside_pending(win), drop_once_marks(win), after_pending(win, taker.reset(win))), ...(typeof taker.field_key === "function" && { field_key: (context) => (outside_pending.delete(context.window), after_pending(context.window, taker.field_key(context))) }) };
      },
      run_command(id, args, context) {
        const command = commands.get(id);
        const checked = command && checked_args(command, args);
        if (!checked) return false;
        const ran = run_watched(id, command, { ...context, args: checked });
        return typeof ran?.then === "function" ? ran : true;
      },
      watch_commands(fn) {
        if (typeof fn === "function") command_watchers.push(fn);
      },
      watch_pending(fn) {
        pending_watchers.add(fn);
        return () => void pending_watchers.delete(fn);
      },
      show_root_list: (win, which) => tell_root_list(win, true, which),
      hide_root_list: (win) => tell_root_list(win, false),
      watch_root_list(fn) {
        root_list_watchers.add(fn);
        return () => void root_list_watchers.delete(fn);
      },
      set_pending_keys(win, source, keys, options) {
        if (!PENDING_SOURCES.includes(source) || !win) return false;
        if (keys === undefined) {
          if (outside_pending.get(win)?.source !== source) return true;
          outside_pending.delete(win);
        } else {
          if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SEQUENCE_KEYS || !keys.every((key) => typeof key === "string" && KEY_TOKEN.test(key))) return false;
          // The newer keys win: a walk left half typed on the page before the focus moved (by a click, which no key resets) would hide these.
          key_taker?.reset(win);
          outside_pending.set(win, { source, keys: [...keys], held: options?.held === true, tab: win.gBrowser?.selectedTab });
        }
        after_pending(win);
        return true;
      },
      // The taker's keys come first, so a feature's stale keys never hide a walk under way.
      module_pending(win) {
        const walk = typeof key_taker?.pending === "function" ? key_taker.pending(win) : undefined;
        const outside = outside_pending.get(win);
        if (walk?.keys?.length > 0 || !outside) return walk;
        if (outside.tab !== win.gBrowser?.selectedTab) {
          outside_pending.delete(win);
          return walk;
        }
        return { keys: [...outside.keys], source: outside.source, ...(outside.held && { held: true }) };
      },
      key_walk(win, options) {
        const state = state_for(win);
        const browser = win?.gBrowser?.selectedBrowser;
        if (!state || !browser) return undefined;
        if (typeof key_taker?.walk !== "function") {
          log_once("no feature walks keys, so the one-shot prefix stays off outside pages");
          return undefined;
        }
        const address = address_entry(state, win, browser);
        if (address?.off) return undefined;
        const { run_native, forward, hint_start, hint_paths, modes } = options ?? {};
        const tree = options?.covers_page === true ? (address?.tree ?? state.tree) : outside_tree(state, address, win, browser);
        const walk = key_taker.walk({ window: win, browser, tree }, { group: options?.group, on_reply: options?.on_reply, on_line_end: options?.on_line_end, hint_leaves: options?.hint_leaves === true, return_focus_to: options?.return_focus_to, run_native, forward, hint_start, hint_paths, modes: modes === true });
        if (!walk) return undefined;
        // The holder stops the keydown before the which-key feature's own listener hears it, so the list closes here.
        let root_shown = options?.group === undefined && options?.root_list !== false;
        if (root_shown) tell_root_list(win, true);
        // A new walk resets the old one, so its mark goes too.
        once_walks.delete(win);
        const close_root = () => {
          if (!root_shown) return;
          root_shown = false;
          tell_root_list(win, false);
        };
        const clear_mark = () => once_walks.get(win) === handle && once_walks.delete(win);
        const handle = {
          feed: (event) => {
            close_root();
            const step = walk.feed(event);
            if (step?.kind !== "pending") clear_mark();
            return after_pending(win, step);
          },
          end: () => {
            close_root();
            clear_mark();
            return after_pending(win, walk.end());
          },
        };
        // The bar shows the return mode in parentheses while the one-shot prefix waits for its command.
        if (options?.once === true) once_walks.set(win, handle);
        after_pending(win);
        return handle;
      },
      module_once: (win) => once_walks.has(win),
      claim_line_keys(win, options) {
        return typeof key_taker?.claim_line_keys === "function" ? key_taker.claim_line_keys(win, options) : { take: () => [], end: () => undefined };
      },
      take_cancelled_line: (win) => key_taker?.take_cancelled_line?.(win) === true,
      tab_of_toolbox_address(address, win) {
        const match = /^about:devtools-toolbox\?([^#]*)(?:#.*)?$/.exec(String(address));
        if (!match) return undefined;
        const params = new Map();
        for (const pair of match[1].split("&")) {
          const [name, value = ""] = pair.split("=");
          if ((name !== "type" && name !== "id") || params.has(name)) return undefined;
          params.set(name, value);
        }
        if (params.get("type") !== "tab" || !/^\d{1,15}$/.test(params.get("id") ?? "")) return undefined;
        const id = Number(params.get("id"));
        return [...(win?.gBrowser?.tabs ?? [])].find((tab) => (tab.linkedBrowser?.browsingContext?.browserId ?? tab.linkedBrowser?.browserId) === id);
      },
      may_act: (win) => state_for(win) !== undefined,
      sidebar_row: (win, keys) => state_for(win)?.sidebar_keys.get(keys.join(" ")),
      insert_row: (win, token) => state_for(win)?.insert_keys?.get(token),
      vim_field_keys: (win) => state_for(win)?.vim_field,
      tab_range_row: (win, keys) => state_for(win)?.tab_range_keys.get(keys.join(" ")),
      keymap_mode_rows: (win, mode) => state_for(win)?.keymap_modes.get(mode),
      sidebar_keys_for(win, id) {
        for (const [keys, row] of state_for(win)?.sidebar_keys ?? []) if (row.id === id) return keys.split(" ");
        return undefined;
      },
      tab_range_end(win) {
        for (const [keys, row] of state_for(win)?.tab_range_keys ?? []) if (row.kind === "end") return keys.split(" ");
        return undefined;
      },
      scope_tree: (win) => state_for(win)?.tree,
      walk_tree(win) {
        const state = state_for(win);
        const browser = win?.gBrowser?.selectedBrowser;
        if (!state || !browser) return undefined;
        const address = address_entry(state, win, browser);
        return address?.off ? undefined : outside_tree(state, address, win, browser);
      },
      normal_once_keys: (win) => state_for(win)?.normal_once_keys ?? [],
      focus_keys: (win) => state_for(win)?.focus_keys ?? [],
      pane_groups(win) {
        const groups = state_for(win)?.pane_groups;
        return groups?.length > 0 ? groups : DEFAULT_PANE_GROUPS;
      },
      sidebar_groups: (win) => state_for(win)?.sidebar_groups ?? [],
      chrome_hint_keys: (win) => state_for(win)?.chrome_hint_keys ?? [],
      hint_mode_keys: (win) => state_for(win)?.hint_mode_keys,
      token_of,
      is_field,
      deep_active,
      focused_element,
      toolbox_place,
      ime_in_field,
      blur_field: (context) => {
        const page = page_of_context(context);
        return page !== null && blur_page_field(page);
      },
      send_escape: (context) => {
        const page = page_of_context(context);
        return page !== null && send_escape_to_page(page);
      },
      type_key,
      open_focus_turn,
      end_focus_turn,
      on_shut_down(fn) {
        shut_down_steps.push(fn);
      },
      hold_keys(win, owner) {
        const holder = key_holders.get(win);
        if (holder !== undefined && holder !== owner) return false;
        key_holders.set(win, owner);
        return true;
      },
      release_keys(win, owner) {
        if (key_holders.get(win) === owner) key_holders.delete(win);
      },
      keys_held_by: (win) => key_holders.get(win),
      walking_panel,
      share_hint_drawing(drawing) {
        if (hint_drawing) log_once("two feature files share a hint drawing, the first one stays");
        else hint_drawing = Object.freeze({ ...drawing });
      },
      hint_drawing: () => hint_drawing,
      share_locked_page_rule(rule) {
        if (locked_page_rule) log_once("two feature files share a locked page rule, the first one stays");
        else locked_page_rule = Object.freeze({ ...rule });
      },
      locked_page_rule: () => locked_page_rule,
      share_page_hints(entry) {
        if (page_hints) log_once("two feature files share a page hint start, the first one stays");
        else page_hints = Object.freeze({ ...entry });
      },
      page_hints: () => page_hints,
      share_print_panes(panes) {
        if (print_panes) log_once("two feature files share the print dialog's panes, the first one stays");
        else if (typeof panes === "function") print_panes = panes;
      },
      print_panes: print_panes_of,
      hint_reload_wanted: (win) => !!win && state_for(win)?.hint_reload === true,
      page_hints_wanted: (win) => !!win && state_for(win)?.page_hints === true,
      share_content_pages(route) {
        if (content_pages) log_once("two feature files share a content page route, the first one stays");
        else content_pages = Object.freeze({ ...route });
      },
      content_pages: () => content_pages,
      private_load_context(win) {
        return PrivateBrowsingUtils.isWindowPrivate(win) ? win.docShell.QueryInterface(Components.interfaces.nsILoadContext) : null;
      },
      // The helper's second argument is a WindowContext, so a page's document made the copy fail. Its `Sensitive` flag marks the data private as a load context does, and the helper still fills the PRIMARY selection. This is how Firefox's own address bar copies.
      copy_text(text, win) {
        const helper = Components.interfaces.nsIClipboardHelper;
        Components.classes["@mozilla.org/widget/clipboardhelper;1"].getService(helper).copyString(text, null, PrivateBrowsingUtils.isWindowPrivate(win) ? helper.Sensitive : helper.NotSensitive);
      },
      share_grab(lent) {
        if (grab) log_once("two feature files share a grab, the first one stays");
        else grab = Object.freeze({ ...lent });
      },
      grab: () => grab,
      share_item_lists(lent) {
        if (item_lists) log_once("two feature files share item lists, the first one stays");
        else item_lists = Object.freeze({ ...lent });
      },
      item_lists: () => item_lists,
      share_sidebar_lists(lent) {
        if (sidebar_lists) log_once("two feature files share sidebar lists, the first one stays");
        else sidebar_lists = Object.freeze({ ...lent });
      },
      sidebar_lists: () => sidebar_lists,
      share_vim_field(lent) {
        if (vim_field || typeof lent?.key !== "function") log_once("a second vim field was refused, the first one stays");
        else vim_field = Object.freeze({ ...lent });
      },
      vim_field: () => vim_field,
      share_chat_ask(ask) {
        if (chat_ask || typeof ask !== "function") log_once("a second chat ask was refused, the first one stays");
        else chat_ask = ask;
      },
      chat_ask: () => chat_ask,
      share_workspace_ask(ask) {
        if (workspace_ask || typeof ask !== "function") log_once("a second workspace ask was refused, the first one stays");
        else workspace_ask = ask;
      },
      workspace_ask: () => workspace_ask,
      share_keymap_modes(lent) {
        if (keymap_modes) log_once("two feature files share a keymap mode matcher, the first one stays");
        else keymap_modes = Object.freeze({ ...lent });
      },
      keymap_modes: () => keymap_modes,
      share_macro_report(report) {
        if (macro_reporter || typeof report !== "function") log_once("a second macro reporter was refused, the first one stays");
        else macro_reporter = report;
      },
      macro_report: (win, browser, mode, keys, count, event) => macro_reporter?.(win, browser, mode, keys, count, event),
      define_mode_replay(owner, spec) {
        if (typeof owner !== "string" || mode_replays.has(owner) || !Array.isArray(spec?.modes) || typeof spec.run !== "function") return log_once(`a mode replay of ${owner} was refused`);
        mode_replays.set(owner, Object.freeze({ modes: spec.modes.filter((mode) => MACRO_MODES.includes(mode)), run: spec.run }));
      },
      mode_replays: () => new Map(mode_replays),
      keep_picked_links(tag, pairs, tab) {
        picked_links = Number.isSafeInteger(tag) && Array.isArray(pairs) ? { tag, tab, pairs: pairs.slice(0, MAX_PICKED_LINKS) } : undefined;
      },
      take_picked_links(tag, tab) {
        if (picked_links?.tag !== tag || picked_links.tab !== tab) return undefined;
        const taken = picked_links.pairs;
        picked_links = undefined;
        return taken;
      },
      shut_down() {
        end_focus_turns();
        fail_awaited("the module shut down");
        key_taker?.reset();
        drop_outside_pending();
        pending_watchers.clear();
        root_list_watchers.clear();
        try {
          drop_read_answers(desertfox(), []);
          take_back_hello();
        } catch (error) {
          log_once(`the hello was not taken back: ${error}`);
        }
        for (const step of shut_down_steps.splice(0)) {
          try {
            step();
          } catch (error) {
            log_once(`a feature failed to shut down: ${error}`);
          }
        }
        for (const win of [...windows.keys()]) detach(win);
        for (const win of [...window_key_roots.keys()]) unlisten_window_keys(win);
        for (const step of undo) step();
        active = false;
        shut = true;
      },
      // For the key test and the browser console: what the module did, never page data.
      status: () => ({ active, windows: windows.size, commands: [...commands.keys()], features: [...adopted].map((url) => url.slice(own_dir_url.length)), errors: [...logged] }),
    };

    // A DevTools window gets the key listener once its document has loaded: a window's type is known only then, and a window just opened shows a finished about:blank first. The loader runs the module in browser windows only.
    function watch_devtools_windows() {
      const attach_if_devtools = (win) => {
        if (is_devtools_window(win)) core.attach(win);
      };
      const attach_when_loaded = (win) => {
        if (win.document?.readyState === "complete" && win.location?.href !== "about:blank") return attach_if_devtools(win);
        win.addEventListener("load", () => attach_if_devtools(win), { once: true });
      };
      const attach_guarded = (win) => {
        try {
          attach_when_loaded(win);
        } catch (error) {
          log_once(`a DevTools window was left without keys after an error: ${error}`);
        }
      };
      const on_window = (subject, topic) => {
        if (topic === "domwindowopened") attach_guarded(subject);
      };
      Services.obs.addObserver(on_window, "domwindowopened");
      undo.push(() => Services.obs.removeObserver(on_window, "domwindowopened"));
      for (const win of Services.wm.getEnumerator(null)) attach_guarded(win);
    }

    function detach(win) {
      unlisten_window_keys(win);
      windows.get(win)?.();
      windows.delete(win);
    }

    return core;
  }
})(this);
