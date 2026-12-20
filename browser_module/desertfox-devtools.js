// DesertFox browser module, the DevTools feature: tree keys, hints, visual mode, the Inspector search keys and the console's double Escape in docked DevTools, in DevTools windows and in a toolbox opened as a tab. See docs/design/browser_module.md.
// The keys come from the state's rows of the keymap mode `devtools` (`keymap_mode_rows`), matched by the matcher the commands feature lends (`keymap_modes`). A row names only an op, and this file maps each op to a fixed action. With no rows, as from an older extension, it runs the table the extension pushes (`devtools.keys`), a one-character key and a fixed action per row, plus `gg` and `G`. `gg` and `G` type Home and End, or go to the end of a list that takes neither step by step (`define_end_walk`). Each tree action becomes an arrow key on the focused DevTools element, so a DevTools tree (the Inspector markup, the Debugger sources, Storage, Network rows) moves, expands and collapses as its own arrows make it.
// The `hints.start` action asks the extension for hints (`devtools_hints.ask`). The hints work as chrome hints do: this file collects targets from a fixed table and sends only ids and boxes, the extension makes the labels and names the pick, and this file draws them and runs one fixed action per target.
// The `visual.start` action starts visual mode in the focused text area. Its keys come in a second table (`devtools.visual_keys`), each a fixed op that moves the end of the selection or copies it. The copy stays in this process.
// The `tool.` actions send the toolbox's Ctrl+] and Ctrl+[ chords, so DevTools selects its next and previous tool. Without rows the pushed table's `tool.prefix` holds a `g` for a second key of this file's own: `t`, `T` or `g`. While that `g` waits, the which-key panel lists `t` and `T` (the `devtools` panel set of the state's `which_key.modes`). With rows the matcher reports the half-typed keys itself, and the which-key file draws the lists of the rows (`which_key.keymap_modes.devtools_rows`) for the source `keymap:devtools`. A DevTools window of its own runs no which-key file, so it shows no panel there. The `tab.` actions run the module's own tab switch, so J and K switch browser tabs from DevTools.
// The `cmdline.open` action (`:`) asks the extension for the command line panel (`devtools_cmdline.ask`) over the tab that the toolbox inspects. The panel file draws it.
// `<A-o>` and the pane group key, docked or in a toolbox tab, run one sequence of the page's tree on the commands feature's walk (`core.key_walk`), in a field too for `<A-o>`.
// The `search.` actions focus the Inspector's search box and press its match buttons. Escape in that box and a double Escape in the console input are fixed keys of this file, as Escape in the hints and the mode is.
// No DesertFox page code runs in DevTools: every DevTools document has the system principal, so code there runs as the browser. This file reads no DevTools internals either, only the focused element, the elements of its fixed table and DevToolsShim's public toolbox lookups.
// The core decides that the focus is in DevTools and that the module may act. This file passes a key it has no row for, a key with a modifier (Shift aside), a key typed in an editable field (the console input, the markup view's inline editors) and a key for a frame of another process, so DevTools keeps those.

(function desertfox_browser_module_devtools(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the DevTools feature failed to load: ${error}`);
    }
    return;
  }
  if (typeof core.register_kind !== "function" || typeof core.claim_devtools_keys !== "function" || typeof core.on_hello !== "function") {
    core.log_once("the core cannot hand DevTools keys to a feature, so the DevTools feature stays off");
    return;
  }
  const ENABLED_PREF = "desertfox.browser_module.enabled";
  const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead", "Unidentified", "Process"]);
  // The DOM steps that the features share. They read and press DevTools' own elements and nothing of its internals.
  const TOOLBOX_URL = "about:devtools-toolbox";
  // Where `focus` lands inside an area or a field's wrapper that takes no focus itself.
  const FOCUSABLE = "[tabindex], [contenteditable=true], input, textarea, select, button";
  const frame_of = (doc) => doc?.defaultView?.frameElement ?? doc?.defaultView?.browsingContext?.embedderElement ?? null;
  const box_of = (element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  };
  // A suggestion popup that shows, in the toolbox document, for the Inspector's search box and the console input. While it shows, Escape is DevTools': it hides the popup and keeps the text.
  const OPEN_POPUP = ".tooltip-visible .devtools-autocomplete-popup";
  // A held first key lasts this long. DesertFox's own sequences have no timer, but a first key held across a pause in a toolbox the user left would run a late `t` as a tool switch.
  const PREFIX_MS = 1000;
  const point_of = (box, area) => (area ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: box.left + Math.min(box.width / 2, 8), y: box.top + box.height / 2 });
  // In the sandbox an error goes on to the core's `adopt`, which turns the module off for the session.
  define(core);

  function enabled_by_pref() {
    try {
      return Services.prefs.getBoolPref(ENABLED_PREF, false);
    } catch (_) {
      return false;
    }
  }
  function undo_all(owner) {
    for (const stop of owner.undo.splice(0)) {
      try {
        stop();
      } catch (error) {
        core.log_once(`a DevTools cleanup step failed: ${error}`);
      }
    }
  }
  function listen(owner, target, type, handler) {
    target.addEventListener(type, handler, true);
    owner.undo.push(() => target.removeEventListener(type, handler, true));
  }
  // Ends a held first key when the user pauses or leaves the element it was typed in.
  function end_when_left(owner, win, target, end) {
    const timer = win.setTimeout(end, PREFIX_MS);
    owner.undo.push(() => win.clearTimeout(timer));
    listen(owner, target, "blur", end);
    listen(owner, target.ownerDocument.defaultView, "pagehide", end);
    listen(owner, win, "mousedown", end);
    // A closed window may fire no pagehide before it goes, so its half-typed key would stay until the next key of DevTools.
    listen(owner, win, "unload", end);
  }
  // The popup walk and the sidebar leave a held window's keys alone, so a DevTools context menu cannot take the hints' or the mode's letters. False while another feature holds the window.
  function hold(owner, win, key_owner) {
    if (!core.hold_keys(win, key_owner)) return false;
    owner.undo.push(() => core.release_keys(win, key_owner));
    return true;
  }

  // The toolbox document above the element, for the focus in the toolbox or in one of its panels.
  function toolbox_of(element) {
    let doc = element?.ownerDocument;
    for (let depth = 0; doc && depth < 8; depth++) {
      if (String(doc.documentURI).startsWith(TOOLBOX_URL)) return doc;
      doc = frame_of(doc)?.ownerDocument;
    }
    return null;
  }

  function press(element) {
    const view = element.ownerDocument.defaultView;
    const { x, y } = point_of(box_of(element), false);
    for (const type of ["mousedown", "mouseup", "click"]) {
      element.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view, button: 0, buttons: type === "mousedown" ? 1 : 0, detail: 1, clientX: x, clientY: y }));
    }
  }

  function focus(element) {
    const doc = element.ownerDocument;
    doc.defaultView.focus();
    const focusable = element.matches(FOCUSABLE) ? element : element.querySelector(FOCUSABLE);
    // An area that takes no focus, such as the console output: the field that had it lets it go, so the next keys reach the area's document and not that field.
    if (focusable) focusable.focus();
    else doc.activeElement?.blur();
  }

  function define(core) {
    const ARROWS = {
      "tree.down": { key: "ArrowDown", keyCode: 40 },
      "tree.up": { key: "ArrowUp", keyCode: 38 },
      "tree.collapse": { key: "ArrowLeft", keyCode: 37 },
      "tree.expand": { key: "ArrowRight", keyCode: 39 },
    };
    const HINTS_START = "hints.start";
    const VISUAL_START = "visual.start";
    const LIST_ENDS = {
      "list.first": { key: "Home", keyCode: 36 },
      "list.last": { key: "End", keyCode: 35 },
    };
    // The lists that get `gg` and `G`, one row each, by the address of their document and a selector of the list that holds the key's target (the whole document with none). A list with no row gets neither key.
    // They type Home and End, which the list takes itself. A `scroll` row scrolls the element that the selector names instead, as it has no rows to select.
    // A `walk` row repeats Down until the element that the selector names, the selected row, stays the same. A `tree` row presses the first or last of the rows that the selector names. A `table` row presses the first or last row in the table body that the selector names.
    // `ends` are the ends a row reaches, both without it.
    const END_LISTS = [
      { url: "chrome://devtools/content/debugger/index.html", list: ".sources-list" },
      { url: "chrome://devtools/content/debugger/index.html", list: ".top-frames-list" },
      { url: "chrome://devtools/content/netmonitor/index.html", list: ".requests-list-row-group" },
      { url: "chrome://devtools/content/netmonitor/index.html", list: ".message-list-body" },
      { url: "chrome://devtools/content/accessibility/index.html", list: ".treeTable" },
      { url: "chrome://devtools/content/memory/index.xhtml", list: ".tree" },
      { url: "chrome://devtools/content/dom/index.html", list: ".treeTable" },
      { url: "chrome://devtools/content/inspector/markup/markup.html", ends: ["list.first"] },
      { url: "chrome://devtools/content/inspector/markup/markup.html", ends: ["list.last"], walk: ".tag-line[selected]" },
      { url: "chrome://devtools/content/storage/index.xhtml", list: "#storage-tree", tree: ".tree-widget-item" },
      { url: "chrome://devtools/content/storage/index.xhtml", list: "#storage-table", table: ".table-widget-body" },
      { url: "chrome://devtools/content/webconsole/index.html", scroll: ".webconsole-output" },
    ];
    // What each op of the devtools rows (KEYMAP_MODE_OPS) runs, in the names of the pushed table's actions where it has one.
    const ACTION_OF_OP = {
      down: "tree.down", up: "tree.up", collapse: "tree.collapse", expand: "tree.expand", first: "list.first", last: "list.last",
      hints: HINTS_START, visual: VISUAL_START, search_focus: "search.focus", search_next: "search.next", search_prev: "search.prev",
      tool_next: "tool.next", tool_prev: "tool.prev", tab_next: "tab.next", tab_prev: "tab.prev", cmdline: "cmdline.open", which_key: "which_key",
    };
    // Keys no row takes, because DevTools' own lists, trees and fields act on them.
    const TOKENS_LEFT_TO_DEVTOOLS = new Set(["Enter", "Escape", ...[...Object.values(ARROWS), ...Object.values(LIST_ENDS)].map(({ key }) => key)].map((key) => `<${key}>`));
    const MODULE_STATE_KEY = "desertfox_browser_module_state";
    // Empty until the extension pushes a table, so a module with an older extension takes no key in DevTools.
    let actions = new Map();
    // True while this file dispatches a key into DevTools. Chrome makes it, so it comes back to the core's listener as a trusted key, and it ends no held key.
    let typing = false;
    const in_editable = (node) =>
      !!node?.localName && (node.isContentEditable || node.localName === "input" || node.localName === "textarea" || node.localName === "select" || !!node.closest?.(".CodeMirror, .cm-editor"));
    // A key in a frame of another process, such as an extension's DevTools panel, targets the frame element, so the field it types into is out of sight.
    const is_frame = (node) => node?.localName === "iframe" || node?.localName === "browser";
    const hints = define_hints(core);
    const visual = define_visual(core, in_editable);
    const search = define_search(core);
    const prefix_hold = define_prefix_hold(core);
    const row_walk = define_row_walk(core);
    const end_walk = define_end_walk(core, in_editable, type_in);
    const tools = define_tool_keys(core, type_in);
    const cmdline = define_cmdline(core);
    const pane_keys = define_pane_keys(core, prefix_hold);
    const once_walk = define_once_walk(core, in_editable);
    const console_escape = define_console_escape(core);
    // A reloaded or older DesertFox gets a new hello. The tables, the hints and the mode of the one before go, so only a DesertFox that pushes its own table gets these keys.
    core.on_hello(() => {
      actions = new Map();
      hints.end();
      visual.forget();
      search.forget();
      console_escape.forget();
      prefix_hold.forget();
      row_walk.forget();
      end_walk.end();
      once_walk.end();
    });
    // The pref has its own observer in each feature. The consent setting and the toolbar switch reach the module only through the state, and then no key comes to end the hints or the mode.
    core.watch_session([MODULE_STATE_KEY], (_key, state) => {
      if (state?.enabled === true) return;
      hints.end();
      visual.end();
      prefix_hold.forget();
      row_walk.forget();
      end_walk.end();
      once_walk.end();
    });

    function type_in(target, init) {
      const view = target.ownerDocument.defaultView;
      typing = true;
      try {
        target.dispatchEvent(new view.KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, ...init }));
      } finally {
        typing = false;
      }
      return true;
    }

    // True when the target's list has a way to that end. Elsewhere the key goes on.
    function go_to_end(action, win, target) {
      const doc = target.ownerDocument;
      const entry = END_LISTS.find(({ url, list, ends }) => String(doc.documentURI).startsWith(url) && (list === undefined || !!target.closest?.(list)) && (ends === undefined || ends.includes(action)));
      if (!entry) return false;
      const { key, keyCode } = LIST_ENDS[action];
      const to_last = action === "list.last";
      const list = entry.list === undefined ? doc.documentElement : target.closest(entry.list);
      if (entry.walk !== undefined) return end_walk.walk_down(win, list, entry.walk, ARROWS["tree.down"]);
      if (entry.tree !== undefined) return end_walk.tree_end(win, list, entry.tree, to_last);
      if (entry.table !== undefined) return end_walk.table_end(win, list, entry.table, to_last);
      if (entry.scroll === undefined) return type_in(target, { key, code: key, keyCode });
      const box = doc.querySelector(entry.scroll);
      if (!box) return false;
      box.scrollTop = to_last ? box.scrollHeight : 0;
      return true;
    }

    // The core checked the rows against the protocol. A push may come twice, and the newest table wins.
    core.register_kind("devtools.keys", ({ keys }) => {
      actions = new Map(keys.filter(({ action }) => Object.hasOwn(ARROWS, action) || action === HINTS_START || action === VISUAL_START || search.ACTIONS.has(action) || tools.ACTIONS.has(action) || cmdline.ACTIONS.has(action)).map(({ key, action }) => [key, action]));
      return { ok: true };
    });

    // The key of the page's tree that runs `help.whichkey` lists the table's keys. A DevTools window has no tab browser, so the tree has none there and nothing draws.
    // The caller lets the keydown go on with its default prevented, as `<A-o>` does, so the menu bar does not read Alt as pressed alone.
    function shows_key_list(win, token) {
      const keys = actions.size > 0 ? core.walk_tree?.(win)?.children : undefined;
      return typeof keys === "object" && keys !== null && typeof token === "string" && Object.hasOwn(keys, token) && keys[token]?.native === "help.whichkey" && core.show_root_list?.(win, "keymap:devtools") === true;
    }

    // Without rows: a pushed table gets `G`, and a `g` for `gg`, beside its own rows. A pane group on one of those keys keeps it.
    function pushed_action(win, token) {
      const pushed = actions.get(token);
      if (pushed || actions.size === 0 || pane_keys.groups(win).includes(token)) return pushed;
      return token === "G" ? "list.last" : token === "g" ? "list.prefix" : undefined;
    }
    // Escape closes the which-key panel of the held g and goes no further, as it does for the e group, so DevTools opens no split console.
    // `tool.prefix` is the pushed row, which an extension before the tool keys does not send. Then `g` holds for `gg` only.
    function hold_g(action, win, target) {
      const second_keys = { g: "list.first", ...(action === "tool.prefix" && { t: "tool.next", T: "tool.prev" }) };
      const on_second = (token) => {
        if (token === "<Escape>") return true;
        return Object.hasOwn(second_keys, token) && run(second_keys[token], win, target) ? true : undefined;
      };
      return prefix_hold.start(win, target, on_second, action === "tool.prefix" ? ["g"] : undefined);
    }

    // The target is no field or frame here: the claim checked that before it called this. True when the key is taken.
    function run(action, win, target, event) {
      const repeat = event?.repeat === true;
      if (action === HINTS_START) return hints.ask(win);
      if (action === "which_key") return core.show_root_list?.(win, "keymap:devtools") === true;
      if (action === "tool.prefix" || action === "list.prefix") return hold_g(action, win, target);
      if (Object.hasOwn(LIST_ENDS, action)) return go_to_end(action, win, target);
      if (search.ACTIONS.has(action)) return search.run(action, target);
      if (tools.runs(action)) return tools.run(action, win, target);
      if (cmdline.ACTIONS.has(action)) return cmdline.start(win, target, event);
      // Chrome code makes this arrow, so Gecko marks it trusted, and it reaches the core's listener again. No row takes an arrow there, so it moves the tree once.
      const { key, keyCode } = ARROWS[action];
      return type_in(target, { key, code: key, keyCode, repeat });
    }

    core.claim_devtools_keys(({ window: win, event, token }) => {
      if (typing) return false;
      const target = event.originalTarget ?? event.target;
      row_walk.end_elsewhere(win, target);
      // Every key ends a walk to an end of a list. Escape goes no further, so DevTools opens no split console.
      if (end_walk.end() && token === "<Escape>") return true;
      // Every key ends a held prefix of the pushed table. The one that completes it runs the second key's action.
      const taken = once_walk.answer_key(win, event, token) ?? hints.answer_key(win, event, token) ?? visual.answer_key(win, event, token) ?? prefix_hold.take(win, event, token);
      if (taken !== undefined) return taken;
      const rows = row_walk.rows(win);
      const in_field = in_editable(target) || is_frame(target);
      const chord = event.ctrlKey || event.altKey || event.metaKey;
      const feeds = rows !== undefined && !chord && !in_field && token !== null && !TOKENS_LEFT_TO_DEVTOOLS.has(token);
      // A key the matcher never sees ends a held first key. Escape ends it and goes no further, so DevTools opens no split console.
      if (!feeds && row_walk.forget() && token === "<Escape>") return true;
      // Escape is no row. Any pushed table turns on the console's double Escape, and the search rows turn on the search box's Escape. Both run before the field check, as both start in a field.
      if (console_escape.answer_key(event, target, actions.size > 0)) return true;
      const bound_actions = rows ? rows.map(({ op }) => ACTION_OF_OP[op]) : [...actions.values()];
      if (search.answer_escape(event, target, bound_actions.some((action) => search.ACTIONS.has(action)))) return true;
      // The one-shot chord arms in a field too, as on a page. Not on a frame of another process, where the field it would read is out of sight.
      const armed = is_frame(target) ? undefined : once_walk.arm(win, event, token, target);
      if (armed !== undefined) return armed;
      if (!in_field && shows_key_list(win, token)) {
        event.preventDefault();
        return false;
      }
      if (chord) return false;
      // Before the field check: a code area of the mode's own table is an editor that DevTools keeps read-only. The mode refuses every other field. A row of two or more keys starts no mode in a field, where its first key is text.
      const row_starts_visual = in_field && !TOKENS_LEFT_TO_DEVTOOLS.has(token) && rows?.some(({ keys, op }) => op === "visual" && keys.length === 1 && keys[0] === token) === true;
      const visual_key = rows ? row_starts_visual : actions.get(token) === VISUAL_START;
      if (visual_key) return visual.start(win, target);
      if (in_field) return false;
      const step = feeds ? row_walk.feed(win, target, event, token) : undefined;
      if (step?.pending) return true;
      const action = rows ? step && ACTION_OF_OP[step.op] : pushed_action(win, token);
      // Hints and visual mode hold the window's keys themselves, which an open Space hold would refuse them.
      if (action === HINTS_START || action === VISUAL_START) row_walk.forget();
      if (action === VISUAL_START) return visual.start(win, target);
      if (action) return run(action, win, target, event);
      // A group key has no row unless the keymap binds one on it, and then the row wins. A pushed table is the sign of a DesertFox that answers the forwarded keys.
      // With a tab browser the group starts a one-shot walk inside it. Without one, or with no walk to be had, it keeps the prefix hold.
      return pane_keys.groups(win).includes(token) && actions.size > 0 && (once_walk.start(win, target, token) || pane_keys.start(win, target, token));
    });
    // Said last, so the extension sends the DevTools rows only to a module whose every DevTools step started.
    core.set_hello_flag("devtools", true);
  }

  // ---- The keys of the state's `devtools` rows.
  // The lent matcher holds the typed keys of a longer row and has no timer, so this ends them: on a pause, a blur of the element, a click, a page hide, a key in another element or window, a new hello and the module going off.
  function define_row_walk(core) {
    const MODE = "devtools";
    const SOURCE = `keymap:${MODE}`;
    const KEY_OWNER = "devtools_rows";
    let held = null;

    const lent_matcher = () => {
      const matcher = core.keymap_modes?.();
      return typeof matcher?.feed === "function" && typeof matcher.reset === "function" ? matcher : undefined;
    };
    // Undefined with no rows or no matcher: the pushed table runs then. A keymap that unbinds the whole mode gives an empty list, which runs no key.
    const rows = (win) => (lent_matcher() ? core.keymap_mode_rows?.(win, MODE) : undefined);

    function release() {
      const ended = held;
      held = null;
      if (ended) undo_all(ended);
      return ended;
    }
    // True when a key was held.
    function forget() {
      const ended = release();
      if (ended) lent_matcher()?.reset(ended.win, MODE);
      return ended !== null;
    }
    function end_elsewhere(win, target) {
      if (held && (held.win !== win || held.target !== target)) forget();
    }

    // As the lent matcher answers: { op } for a row the key ends, { pending: true } for a key that waits for more, else undefined.
    function feed(win, target, event, token) {
      const was_held = release() !== null;
      const step = lent_matcher().feed(win, MODE, event);
      // A row that ran inside a Space hold leaves its group open.
      if (step?.pending || core.module_pending?.(win)?.source === SOURCE) {
        held = { win, target, undo: [] };
        end_when_left(held, win, target, forget);
        // The core drops the pending keys before a key outside a page, unless a feature holds the window.
        if (!hold(held, win, KEY_OWNER)) {
          forget();
          return step?.op ? step : undefined;
        }
      }
      // The matcher answers the Space that ends a Space hold as a key of no row.
      return step ?? (was_held && token === "<Space>" ? { pending: true } : undefined);
    }

    const on_pref = () => enabled_by_pref() || forget();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      forget();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });

    return { rows, feed, forget, end_elsewhere };
  }

  // ---- `gg` and `G` in a list that takes no Home or End.
  // Each way to the end is a generator that takes one step at a time and yields the milliseconds to its next step. A step runs only while the list holds the focus of its window.
  // Every key of DevTools ends the walk, and so do a click, the wheel, the window leaving the front, a page hide, a new hello and the module going off.
  function define_end_walk(core, in_editable, type_in) {
    const MAX_ROW_STEPS = 500;
    // More than the levels of a Storage tree.
    const MAX_TREE_PRESSES = 10;
    // DevTools clips the children of a closed row to no height, so a row in there still has a size of its own.
    const CLOSED_CHILDREN = ".tree-widget-item:not([expanded]) + ul";
    // A Storage table loads its next 50 rows 100 ms after a scroll to its end.
    const MAX_LOADS = 20;
    // Nothing tells that a table has no more rows, so a load that brings none in this time was the last.
    const LOAD_MS = 2000;
    const POLL_MS = 50;
    let walking = null;
    // True while a step runs, as its own press comes back through the window's listeners.
    let stepping = false;

    // True when a walk was under way.
    function end() {
      const ended = walking;
      walking = null;
      if (ended) undo_all(ended);
      return ended !== null;
    }

    // The focused element of the list, or null where a step must not run.
    function focus_in({ win, list }) {
      if (win.closed || !list.isConnected || !core.may_act(win)) return null;
      const focused = core.focused_element(win);
      return focused && list.contains(focused) && !in_editable(focused) ? focused : null;
    }

    function start(win, list, steps_of) {
      end();
      const walk = { win, list, undo: [] };
      const steps = steps_of(walk);
      let timer;
      const step = () => {
        if (walking !== walk) return;
        stepping = true;
        try {
          const { done, value } = focus_in(walk) ? steps.next() : { done: true };
          if (walking !== walk) return;
          if (done) end();
          else timer = win.setTimeout(step, value);
        } catch (error) {
          end();
          core.log_once(`a walk to the end of a DevTools list failed: ${error}`);
        } finally {
          stepping = false;
        }
      };
      walking = walk;
      walk.undo.push(() => win.clearTimeout(timer));
      for (const type of ["mousedown", "wheel", "deactivate", "unload"]) listen(walk, win, type, () => stepping || end());
      listen(walk, list.ownerDocument.defaultView, "pagehide", end);
      step();
      return true;
    }

    const walk_down = (win, list, selected_row, { key, keyCode }) => start(win, list, function* (walk) {
      for (let steps = 0; steps < MAX_ROW_STEPS; steps++) {
        const before = list.querySelector(selected_row);
        // With no node selected, as during a reload, DevTools throws on an arrow.
        if (!before) return;
        type_in(focus_in(walk), { key, code: key, keyCode });
        if (list.querySelector(selected_row) === before) return;
        yield 0;
      }
    });

    // A press on a closed row opens it, so the next one goes to its last child. An arrow walk selects every row on the way, and each starts a fetch whose late answer clears the table of the last row.
    const tree_end = (win, list, row_selector, to_last) => start(win, list, function* () {
      for (let presses = 0; presses < MAX_TREE_PRESSES; presses++) {
        const row = [...list.querySelectorAll(row_selector)].filter((one) => !one.closest(CLOSED_CHILDREN)).at(to_last ? -1 : 0);
        // A press on the selected row would close it.
        if (!row || row.classList.contains("theme-selected")) return;
        press(row);
        yield 0;
      }
    });

    // The cells of the first column that shows.
    function cells_of(list) {
      const column = [...list.querySelectorAll(".table-widget-column")].find((one) => one.clientWidth > 0);
      return [...(column?.querySelectorAll(".table-widget-cell") ?? [])];
    }
    // The search box of Storage hides the other cells.
    const shown_cells = (list) => cells_of(list).filter((cell) => cell.clientWidth > 0);

    const table_end = (win, list, body_selector, to_last) => start(win, list, function* () {
      const body = list.querySelector(body_selector);
      for (let loads = 0; ; loads++) {
        const shown = shown_cells(list);
        const cell = shown.at(to_last ? -1 : 0);
        if (!cell) return;
        press(cell);
        // DevTools applies the search box to no row it loads later, so a load, or the scroll to the end that asks for one, brings in rows the filter excludes.
        if (to_last && shown.length < cells_of(list).length) return;
        body.scrollTop = to_last ? body.scrollHeight : 0;
        if (!to_last || loads === MAX_LOADS) return;
        // A table that sits at its end gets no scroll event of its own.
        body.dispatchEvent(new list.ownerDocument.defaultView.Event("scroll"));
        const before = cells_of(list).length;
        let count = before;
        for (let waited = 0; count === before && waited < LOAD_MS; waited += POLL_MS) {
          yield POLL_MS;
          count = cells_of(list).length;
        }
        if (count <= before) return;
      }
    });

    const on_pref = () => enabled_by_pref() || end();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      end();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });

    return { walk_down, tree_end, table_end, end };
  }

  // ---- A prefix key held for its second key.
  // A table row is one character, so a two-key chord such as `gt` is a row for the prefix and a fixed set of second keys in the feature's own code. This holds the prefix: the next key goes to the handler the feature gave, which takes it or lets it go on. Every key ends the hold.
  // The hold ends on any key, a blur of the target, a click, a page hide, a new hello, the pref going off and a timer.
  function define_prefix_hold(core) {
    let held = null;

    function forget() {
      const ended = held;
      if (!ended) return;
      held = null;
      undo_all(ended);
      if (ended.pending_keys) core.set_pending_keys(ended.win, "devtools", undefined);
    }

    // `on_second(token, event)` gets the next key's token and its keydown and returns true when it took the key, or undefined to let the key go on.
    // `pending_keys` are the typed keys the which-key panel of the "devtools" set lists the second keys of, for as long as the hold lasts. A DevTools window of its own runs no which-key file, so it draws nothing there.
    function start(win, target, on_second, pending_keys) {
      forget();
      held = { win, target, on_second, pending_keys, undo: [] };
      end_when_left(held, win, target, forget);
      if (pending_keys) core.set_pending_keys(win, "devtools", pending_keys, { held: true });
      return true;
    }

    // Each key of DevTools passes here before anything else reads it, and the hold ends on it. Gives the handler's answer when the key comes in the same window and element, with no modifier.
    function take(win, event, token) {
      const ended = held;
      if (!ended) return undefined;
      forget();
      const target = event.originalTarget ?? event.target;
      if (ended.win !== win || ended.target !== target || event.ctrlKey || event.altKey || event.metaKey) return undefined;
      return ended.on_second(token, event);
    }

    const on_pref = () => enabled_by_pref() || forget();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      forget();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });

    return { start, take, forget };
  }

  // ---- One key sequence of the page's tree, from DevTools.
  // `<A-o>` (the state's `normal_once_keys`) and the pane group key start one sequence of the walk that the commands feature hands out (`core.key_walk`): the selected tab's tree, with counts, Space holds, the module's own pane commands and the which-key panels, as in the sidebar.
  // Only where the window has a tab browser: docked and in a toolbox tab. A DevTools window has neither a tab nor a which-key panel, so its group key keeps the prefix hold.
  // The sequence holds the window's keys, so no other feature takes them meanwhile, and it ends on its own.
  function define_once_walk(core, in_editable) {
    const KEY_OWNER = "devtools_once";
    const IDLE_MS = 3000;
    // While the which-key panel is up the walk waits for it: it looks again this often, and the idle time starts over once the panel is gone.
    const PANEL_POLL_MS = 250;
    // The panel's host element, which desertfox-whichkey.js puts on the window's root while it shows.
    const which_key_up = (win) => [...(win.document?.documentElement?.children ?? [])].some((child) => child.className === "desertfox-whichkey-host");
    const ESCAPE = "<Escape>";
    let once = null;

    function end() {
      const ended = once;
      if (!ended) return;
      once = null;
      undo_all(ended);
      ended.walk?.end();
    }

    function idle_timer(current, panel_was_up = false) {
      current.win.clearTimeout(current.timer);
      current.timer = current.win.setTimeout(() => {
        if (once !== current) return;
        if (which_key_up(current.win)) return idle_timer(current, true);
        if (panel_was_up) return idle_timer(current);
        end();
      }, panel_was_up ? PANEL_POLL_MS : IDLE_MS);
    }

    // A line that opens in the page focuses itself there only, and the window's focus would stay in DevTools, so later keys would miss it. The module's own line panel takes the focus itself.
    function line_taken(current) {
      if (once !== current || !current.waiting) return;
      end();
      const win = current.win;
      if (core.toolbox_place(win, core.focused_element(win)) !== undefined) win.gBrowser.selectedBrowser.focus();
    }

    // `group` is the token of a prefix the walk starts inside, with its key already typed. The claim checked that the target is no frame of another process.
    function start(win, target, group) {
      if (!win.gBrowser || typeof core.key_walk !== "function") return false;
      end();
      const started = { win, in_field: in_editable(target), waiting: false, timer: undefined, walk: undefined, undo: [] };
      if (!hold(started, win, KEY_OWNER)) return false;
      started.walk = core.key_walk(win, {
        group,
        once: group === undefined,
        return_focus_to: core.focused_element(win) ?? target,
        on_reply: () => once === started && started.waiting && end(),
        on_line_end: (why) => (why === "taken" ? line_taken(started) : once === started && end()),
      });
      if (!started.walk) {
        undo_all(started);
        return false;
      }
      once = started;
      started.undo.push(() => win.clearTimeout(started.timer));
      for (const type of ["mousedown", "deactivate"]) listen(started, win, type, end);
      listen(started, win.gBrowser.tabContainer, "TabSelect", end);
      listen(started, target.ownerDocument.defaultView, "pagehide", end);
      idle_timer(started);
      return true;
    }

    // The chord, from the user's own keydown: it arms the sequence. Undefined for a key that is no chord or arms nothing.
    // The keydown goes on with its default prevented, so neither DevTools nor the Firefox shortcut acts on it. Firefox's menu bar must see a key after Alt, or it reads Alt as pressed alone and opens.
    function arm(win, event, token, target) {
      if (!event.isTrusted || event.repeat || typeof core.normal_once_keys !== "function" || !core.normal_once_keys(win).includes(token)) return undefined;
      if (!start(win, target)) return undefined;
      event.preventDefault();
      return false;
    }

    // A key in the window of the sequence: true to take it, false to let it go on with its default prevented, undefined when no sequence holds the window.
    function answer_key(win, event, token) {
      const current = once;
      if (!current || current.win !== win) return undefined;
      // A guard the arm passed can fail later: the module or the toolbar switch went off, another feature took the keys. The key then goes on.
      if (!core.may_act(win) || core.keys_held_by(win) !== KEY_OWNER) {
        end();
        return undefined;
      }
      if (core.normal_once_keys?.(win).includes(token)) {
        // The auto-repeat of the chord that armed it ends nothing.
        if (!event.repeat) end();
        event.preventDefault();
        return false;
      }
      // Escape stays out of DevTools, which would open its split console.
      if (token === ESCAPE) {
        end();
        return true;
      }
      const step = current.walk.feed(event);
      if (step.kind === "pending" || (step.kind === "ran" && step.held)) idle_timer(current);
      else if (step.kind === "line") current.waiting = true;
      else if (step.kind !== "held") {
        end();
        // A key the tree lacks goes out as a `run`, so the extension says why it does not run here. Not from a field: the key is a character the user typed there, and it must reach neither the extension nor a refusal message.
        if (step.kind === "none" && !current.in_field && !in_editable(event.originalTarget ?? event.target)) {
          const refused = core.send("run", { keys: step.keys, count: 0 });
          if (!refused.ok) core.log_once(`a key was not sent to DesertFox: ${refused.problem}`);
        }
      }
      return true;
    }

    core.on_shut_down(end);
    return { start, arm, answer_key, end };
  }

  // ---- The tool keys and the tab keys.
  // `gt` and `gT` send the toolbox's own next and previous tool chords (Ctrl+] and Ctrl+[) to the focused element, so DevTools runs its own tool switch, overflowed tabs and wrap-around included. This file reads no toolbox object. Linux chords: on macOS the toolbox uses Cmd+[ and Cmd+], which are also Firefox's Back and Forward.
  // `J` and `K` run the module's tab commands. A DevTools window has no tab browser, so they act on the newest browser window.
  function define_tool_keys(core, type_in) {
    // The actions the pushed table may name. Its `g` row (`tool.prefix`) runs the chords through a second key.
    const ACTIONS = new Set(["tool.prefix", "tab.next", "tab.prev"]);
    const CHORDS = {
      "tool.next": { key: "]", code: "BracketRight", keyCode: 221 },
      "tool.prev": { key: "[", code: "BracketLeft", keyCode: 219 },
    };
    const runs = (action) => Object.hasOwn(CHORDS, action) || action === "tab.next" || action === "tab.prev";

    function run(action, win, target) {
      if (Object.hasOwn(CHORDS, action)) return type_in(target, { ...CHORDS[action], ctrlKey: true });
      const browser_window = win.gBrowser ? win : Services.wm.getMostRecentWindow("navigator:browser");
      return !!browser_window?.gBrowser && core.may_act(browser_window) && core.run_command(action, {}, { window: browser_window });
    }

    return { ACTIONS, runs, run };
  }

  // ---- The command line key.
  // `:` in DevTools outside a field. The extension gets the tab the toolbox inspects, which this file finds without reading DevTools internals:
  // a docked toolbox sits in the browser container of the tab it inspects, and a toolbox opened as a tab names the tab in its address (`about:devtools-toolbox?type=tab&id=<browser id>`).
  // A DevTools window of its own has neither (measured: its address has no query and its frame is in a window with no tab list), so DevToolsShim's public calls map it: the window's toolbox, then the tab whose toolbox that is.
  // A toolbox that maps to no tab asks without one, and the extension refuses with a notice.
  function define_cmdline(core) {
    const ACTIONS = new Set(["cmdline.open"]);
    // The tab and its window for a toolbox document, or undefined. A toolbox tab maps only to a tab of its own window.
    function inspected_tab(toolbox, win) {
      if (win.document?.documentElement?.getAttribute("windowtype") === "devtools:toolbox") return tab_of_devtools_window(win);
      const named = core.tab_of_toolbox_address(toolbox?.documentURI, win);
      if (named) return { win, tab: named };
      if (String(toolbox?.documentURI).includes("?")) return undefined;
      const frame = frame_of(toolbox);
      if (!frame?.classList?.contains("devtools-toolbox-iframe")) return undefined;
      const frame_win = frame.ownerDocument?.defaultView;
      const gBrowser = frame_win?.gBrowser;
      for (const tab of gBrowser?.tabs ?? []) if (gBrowser.getBrowserContainer?.(tab.linkedBrowser)?.contains(frame)) return { win: frame_win, tab };
      return undefined;
    }

    // The shim's list gives the window's toolbox by the window that holds it, as the pane move reads it. Only a tab of a browser window can match, and the shim loads nothing that DevTools has not.
    function tab_of_devtools_window(win) {
      let shim;
      try {
        shim = ChromeUtils.importESModule("chrome://devtools-startup/content/DevToolsShim.sys.mjs").DevToolsShim;
      } catch (_) {
        return undefined;
      }
      if (typeof shim?.isInitialized !== "function" || typeof shim.getToolboxes !== "function" || typeof shim.getToolboxForTab !== "function" || !shim.isInitialized()) return undefined;
      const toolbox = shim.getToolboxes().find((each) => each.topWindow === win);
      if (!toolbox) return undefined;
      for (const browser_window of Services.wm.getEnumerator("navigator:browser")) {
        for (const tab of browser_window.gBrowser?.tabs ?? []) if (shim.getToolboxForTab(tab) === toolbox) return { win: browser_window, tab, from_devtools_window: true };
      }
      return undefined;
    }

    // The target is no field or frame here: the claim checked that before it called this.
    function start(win, target, event) {
      const found = inspected_tab(toolbox_of(target), win);
      const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
      const tab_id = found && core.may_act(found.win) ? ExtensionParent.apiManager.global.tabTracker.getId(found.tab) : -1;
      // The line opens over the page, so the tab comes to the front of its window now, before the ask: the extension drops its line record on a tab switch in the line's window,
      // and a switch made while it waits for the panel would drop this line's record as it is written.
      if (tab_id >= 0 && found.from_devtools_window) found.win.gBrowser.selectedTab = found.tab;
      const sent = core.send_key(win, "devtools_cmdline.ask", tab_id >= 0 ? { tab_id } : {}, { opens_line: tab_id >= 0, event });
      if (!sent.ok) core.log_once(`devtools_cmdline.ask was not sent: ${sent.problem}`);
      return sent.ok;
    }

    return { ACTIONS, start };
  }

  // ---- The pane group.
  // A group key holds for a second key, then sends "<group key> <key>" for the extension to read against its stored keymap, so the keymap's own pane moves (eH, eL, eJ) and the rest of the group run from here. This file names no pane command. Only a leaf the tree marks "forward" goes out, so a key the extension runs itself, a deeper prefix or a key the tree lacks goes on to DevTools.
  // Docked DevTools, a toolbox tab and a DevTools window: the module's own pane.move moves a DevTools window's toolbox, so no tab is needed there. The group keys are the extension's `pane_groups` (`e` by default). A row of the table on one of them still wins, and a modifier chord never opens the group.
  function define_pane_keys(core, prefix_hold) {
    const groups = (win) => {
      const list = core.pane_groups?.(win);
      return Array.isArray(list) && list.length > 0 ? list : ["e"];
    };
    const group_of = (win, group_key) => {
      const tree = typeof core.scope_tree === "function" ? core.scope_tree(win) : undefined;
      const group = tree?.children !== null && typeof tree?.children === "object" && Object.hasOwn(tree.children, group_key) ? tree.children[group_key]?.children : undefined;
      return typeof group === "object" && group !== null ? group : undefined;
    };
    const forwards = (win, key, token) => {
      const group = group_of(win, key);
      return typeof token === "string" && group !== undefined && Object.hasOwn(group, token) && group[token] === "forward";
    };

    // The target is no field or frame here: the claim checked that before it called this.
    function start(win, target, key) {
      if (!core.may_act?.(win) || typeof core.send_key !== "function" || group_of(win, key) === undefined) return false;
      return prefix_hold.start(win, target, (token, event) => {
        // Escape cancels the group and stays out of DevTools, which would open its split console.
        if (token === "<Escape>") return true;
        if (!forwards(win, key, token)) return undefined;
        const keys = `${key} ${token}`;
        const line_keys = core.scope_tree(win)?.line_keys;
        const sent = core.send_key(win, "run", { keys, count: 0 }, { opens_line: Array.isArray(line_keys) && line_keys.includes(keys), event });
        if (!sent.ok) core.log_once(`a key was not sent to DesertFox: ${sent.problem}`);
        return true;
      });
    }

    return { start, groups };
  }

  // ---- The Inspector search keys.
  // `/` focuses the Search HTML box and keeps the markup line that was selected. `n` and `N` press the box's own next and previous match buttons, so DevTools runs its own search, as for Enter and Shift+Enter in the box.
  // Escape in the box keeps its text, so `n` and `N` go on, and presses the kept line, which selects that node again and focuses the markup view. Without a kept line, as when a click focused the box, it presses the line selected now, which only focuses the markup view.
  // The kept line goes when the box loses the focus, so an Escape after a later click restores nothing.
  function define_search(core) {
    const ACTIONS = new Set(["search.focus", "search.next", "search.prev"]);
    const INSPECTOR_URL = "chrome://devtools/content/inspector/index.xhtml";
    const MARKUP_URL = "chrome://devtools/content/inspector/markup/markup.html";
    const SEARCH_BOX = "inspector-searchbox";
    const MATCH_BUTTONS = { "search.next": "inspector-searchnavigation-button-next", "search.prev": "inspector-searchnavigation-button-prev" };
    const SELECTED_LINE = ".tag-line > .tag-state.theme-selected";

    let kept = null;

    // The Inspector document that holds `node`, from the Inspector itself or from the markup view in its frame.
    function inspector_of(node) {
      let doc = node?.ownerDocument;
      if (String(doc?.documentURI).startsWith(MARKUP_URL)) doc = frame_of(doc)?.ownerDocument;
      return String(doc?.documentURI).startsWith(INSPECTOR_URL) ? doc : null;
    }
    function markup_of(inspector) {
      for (const frame of inspector.querySelectorAll("iframe")) {
        const inner = frame.contentDocument;
        if (inner && String(inner.documentURI).startsWith(MARKUP_URL)) return inner;
      }
      return null;
    }
    const selected_line = (markup) => markup?.querySelector(SELECTED_LINE)?.parentNode ?? null;

    function forget() {
      const ended = kept;
      if (!ended) return;
      kept = null;
      undo_all(ended);
    }

    function focus_box(inspector, box) {
      forget();
      const line = selected_line(markup_of(inspector));
      focus(box);
      kept = { box, line, undo: [] };
      // A window sent to the back blurs the box too, but the box stays the document's active element, and the line stays kept.
      listen(kept, box, "blur", () => box.ownerDocument.activeElement === box || forget());
      listen(kept, inspector.defaultView, "pagehide", forget);
      return true;
    }

    // A key of the table, outside any field, in the Inspector: true when it ran. Elsewhere, or with an empty box, the key goes on.
    function run(action, target) {
      const inspector = inspector_of(target);
      const box = inspector?.getElementById(SEARCH_BOX);
      if (!box) return false;
      if (action === "search.focus") return focus_box(inspector, box);
      // DevTools wires the match buttons on the box's first focus. Text in the box means that focus came.
      const button = inspector.getElementById(MATCH_BUTTONS[action]);
      if (!button || box.value === "") return false;
      button.click();
      return true;
    }

    // Escape in the Inspector's search box, with the search keys on: true when it took the key.
    function answer_escape(event, target, on) {
      if (!on || event.key !== "Escape" || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return false;
      const inspector = inspector_of(target);
      if (!inspector || target !== inspector.getElementById(SEARCH_BOX)) return false;
      if (toolbox_of(target)?.querySelector(OPEN_POPUP)) return false;
      const markup = markup_of(inspector);
      if (!markup) return false;
      const restore = kept?.box === target && kept.line?.isConnected && kept.line.ownerDocument === markup ? kept.line : null;
      forget();
      const line = restore ?? selected_line(markup);
      if (line) {
        // The press moves the focus only within the markup document, so that document takes it first.
        markup.defaultView.focus();
        press(line);
      } else focus(markup.getElementById("root") ?? markup.documentElement);
      return true;
    }

    const on_pref = () => enabled_by_pref() || forget();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      forget();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });

    return { ACTIONS, run, answer_escape, forget };
  }

  // ---- A double Escape in the console input.
  // Two Escapes in the console input, close together, move the focus to the console output, so the DevTools keys work again. A single Escape goes on to the console as before.
  // The console's editor maps Escape to nothing, so CodeMirror's Vim keymap never gets it there (measured on Firefox 161), and the first Escape costs Vim nothing.
  // Only in the Console tool: under another tool the split console closes on Escape. Not while the console's suggestion popup shows, which Escape hides, nor in a Vim prompt, which ends on Escape.
  function define_console_escape(core) {
    const CONSOLE_URL = "chrome://devtools/content/webconsole/index.html";
    const DOUBLE_MS = 400;
    const CONSOLE_TAB = "#toolbox-tab-webconsole";

    // The first Escape: where and when. It ends on any other key, the input's blur and the console's unload, so the toolbox closing or switching tools between the two Escapes starts over.
    let first = null;

    function forget() {
      const ended = first;
      if (!ended) return;
      first = null;
      undo_all(ended);
    }

    // True when `target` is the console input of the Console tool, where an Escape may count.
    function counts_in_console(target) {
      const doc = target?.ownerDocument;
      if (!String(doc?.documentURI).startsWith(CONSOLE_URL) || typeof target.closest !== "function") return false;
      if (!target.closest(".CodeMirror")?.closest(".jsterm-input-container") || target.closest(".CodeMirror-dialog")) return false;
      const toolbox = toolbox_of(target);
      return !!toolbox?.querySelector(CONSOLE_TAB)?.classList.contains("selected") && !toolbox.querySelector(OPEN_POPUP);
    }

    // Each key in DevTools passes here: true to take it. Only the second Escape is taken.
    function answer_key(event, target, on) {
      if (MODIFIER_KEYS.has(event.key)) return false;
      const before = first;
      forget();
      const plain_escape = event.key === "Escape" && !(event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.repeat);
      if (!on || !plain_escape || !counts_in_console(target)) return false;
      const gap = event.timeStamp - (before?.at ?? -Infinity);
      if (before?.target === target && gap >= 0 && gap <= DOUBLE_MS) {
        // The console output takes no focus itself, so the input lets the focus go and the console document keeps it. The hints' `focus` step is skipped on purpose: it focuses the output's first focusable child, which can scroll a long console to its top.
        target.ownerDocument.defaultView.focus();
        target.blur();
        return true;
      }
      first = { target, at: event.timeStamp, undo: [] };
      listen(first, target, "blur", forget);
      listen(first, target.ownerDocument.defaultView, "pagehide", forget);
      return false;
    }

    core.on_shut_down(forget);
    return { answer_key, forget };
  }

  // ---- Hints over DevTools.
  // The key flow: the hint key sends an ask with a fresh token, the extension answers with a collect that hands the token back, and this file starts a session.
  // From the hint key until the first labels show, every letter in that window is dropped, so a fast `fh` never hides a node in the markup view.
  // The label checks, the assembly of a draw, the layer, the target numbers and the reload on `r` are chrome hints' own (`core.hint_drawing`). This file holds its own session, targets and picks.
  function define_hints(core) {
    const HOST_CLASS = "desertfox-devtools-hints";
    const KEY_OWNER = "devtools_hints";
    const STALE_ASK = "The hint key is stale";
    // An ask and a session's first labels each have this long, or the window's letters go back to DevTools.
    const ASK_MS = 2000;
    const FIRST_DRAW_MS = 2000;
    const MIN_SIDE_PX = 4;
    // A target narrower than this is an icon button: its label sits at its middle, so the labels of a row of them keep apart.
    const ICON_PX = 40;
    const MAX_FRAME_DEPTH = 3;
    const NAMED_KEYS = new Set(["Backspace", "Enter", "Tab"]);
    // DevTools rows are dense, so the labels drop most of their padding. A fixed rule of this file, never from a message.
    const COMPACT_LABELS = ".desertfox-hint { padding: 0 2px; }";
    // The active match of text mode swaps the label's two colors, as on a page.
    const ACTIVE_LABEL = ".desertfox-hint.desertfox-hint-active { background: var(--desertfox-bg-core, #0c0e13); color: var(--desertfox-primary, #7fa3c9); }";
    const DEVTOOLS_URL = "chrome://devtools/";
    // What gets a label in each DevTools document, by its address, and the fixed action of each row: `click`, `focus` (a field or an area), or `press` (a mouse press, for the markup view, which selects on mousedown).
    // An `area` row labels a whole pane at its middle, to move the focus there. A `before` row's label sits left of the target, in the markup view's indent, so it hides no tag name.
    // A `text` row sends its targets' text to the extension for text mode, so only rows of DevTools' own words opt in. A row that shows the inspected page's data (markup lines, request rows, storage cells, source paths, the accessibility tree) sends none, and neither does a panel with no row table.
    // A `focus` row sends only its name (a field's or an editor's own text is what the user typed).
    // Class names change between Firefox releases, and a row that finds nothing is skipped.
    const FIELDS = { take: "input:not([type=checkbox]):not([type=radio]), select, textarea", pick: "focus", text: true };
    const DOCUMENT_TARGETS = [
      // A tool tab selects on mousedown.
      { url: TOOLBOX_URL, rows: [{ take: ".devtools-tab", pick: "press", text: true }, { take: "#toolbox-buttons-start button, #toolbox-buttons-end button, #tools-chevron-menu-button", pick: "click", text: true }] },
      {
        url: "chrome://devtools/content/inspector/index.xhtml",
        rows: [{ take: "[role=tab]", pick: "click", text: true }, { take: ".devtools-button", pick: "click", text: true }, { take: "#inspector-searchbox", pick: "focus", text: true }, { take: "#ruleview-container", pick: "focus", area: true }],
      },
      { url: "chrome://devtools/content/inspector/markup/markup.html", rows: [{ take: ".tag-line", pick: "press", before: true }, { take: "#root", pick: "focus", area: true }] },
      {
        url: "chrome://devtools/content/webconsole/index.html",
        rows: [{ take: ".devtools-togglebutton, .devtools-button", pick: "click", text: true }, { take: ".jsterm-input-container", pick: "focus", text: true }, { take: ".webconsole-output", pick: "focus", area: true }],
      },
      {
        url: "chrome://devtools/content/debugger/index.html",
        rows: [{ take: ".tree-node, .source-tab", pick: "click" }, { take: ".command-bar button, .accordion ._header", pick: "click", text: true }, { take: ".editor-mount", pick: "focus", area: true }],
      },
      { url: "chrome://devtools/content/netmonitor/index.html", rows: [{ take: ".request-list-item", pick: "click" }, { take: ".devtools-button, [role=tab]", pick: "click", text: true }, FIELDS] },
      { url: "chrome://devtools/content/storage/index.xhtml", rows: [{ take: ".tree-widget-item, .table-widget-column:first-child .table-widget-cell", pick: "click" }, { take: ".devtools-button", pick: "click", text: true }, FIELDS] },
    ];
    const OTHER_PANEL_ROWS = [{ take: "button, [role=button], [role=tab], [role=treeitem]", pick: "click" }, FIELDS];

    const send = (kind, args) => {
      const sent = core.send(kind, args);
      if (!sent.ok) core.log_once(`${kind} was not sent: ${sent.problem}`);
      return sent.ok;
    };
    const fresh_token = () => 1 + Math.floor(Math.random() * 0x7ffffffe);

    let asking = null;
    let session = null;

    // ---- The ask.

    function end_ask() {
      const ended = asking;
      if (!ended) return;
      asking = null;
      undo_all(ended);
    }

    // A resize is aimed at a window and an unload at its document.
    const document_of = (event) => event.target.document ?? event.target;

    function ask(win) {
      end_ask();
      end_session(true);
      asking = { win, ask: fresh_token(), made_at: Date.now(), undo: [] };
      if (!hold(asking, win, KEY_OWNER)) {
        asking = null;
        return false;
      }
      for (const type of ["mousedown", "deactivate"]) listen(asking, win, type, end_ask);
      listen(asking, win, "unload", (event) => document_of(event) === win.document && end_ask());
      const timer = win.setTimeout(end_ask, ASK_MS);
      asking.undo.push(() => win.clearTimeout(timer));
      if (!send("devtools_hints.ask", { ask: asking.ask })) end_ask();
      return true;
    }

    // A key in the window of an ask or a session: true to take it, false to leave it to DevTools, undefined when no hints hold the window.
    // A letter or a hint key is the session's once labels show, and dropped before. Escape, and a key the hint keymap binds to `mode.escape`, end the hints there.
    // A key bound to `help.whichkey` ends them and goes on, since a DevTools window draws no list. Any other key (a modifier chord, an arrow, F6, the context menu key) ends them and goes on too,
    // because it can move the focus out of DevTools, where no key would reach this file to end them.
    // A stray letter right after a text pick is dropped for a moment, so the rest of the typed word does not run DevTools keys.
    function answer_key(win, event, token) {
      if (core.hint_drawing()?.grace_takes(win, event)) return true;
      const holder = session?.win === win ? session : asking?.win === win ? asking : undefined;
      if (!holder || MODIFIER_KEYS.has(event.key)) return undefined;
      const end = () => (holder === session ? end_session(true) : end_ask());
      const op = token === null ? undefined : core.hint_mode_keys(win)?.get(token);
      if (op === "escape" || (event.key === "Escape" && !(event.ctrlKey || event.altKey || event.metaKey))) {
        end();
        return true;
      }
      if (op === "whichkey" || event.ctrlKey || event.altKey || event.metaKey || ([...event.key].length !== 1 && !NAMED_KEYS.has(event.key))) {
        end();
        return false;
      }
      if (holder === session && session.drawn_gen > 0) {
        session.seq++;
        if (token === "<Enter>") session.enter_since_draw = true;
        session.drawing.note_reload_key(session, token);
        session.drawing.drop_reading(session);
        // Read 0 is named too, unlike in chrome hints: it tells the extension that this session reloads, which the hello's `hint_reload` does not say of DevTools.
        send("chrome_hints.key", { session: session.tag, seq: session.seq, key: event.key, token, ...(session.reread && { read: session.read }) });
        if ((token === "<Tab>" || token === "<S-Tab>") && session.query === undefined) session.drawing.rotate_labels([...session.layers.values()], token === "<S-Tab>");
      }
      return true;
    }

    // ---- Collect.

    const big_enough = (box) => box.width >= MIN_SIDE_PX && box.height >= MIN_SIDE_PX;
    const usable = (element) => !element.hidden && !element.disabled && element.getAttribute?.("aria-disabled") !== "true" && element.checkVisibility();

    // A label marks what shows at its point: an element under a popup, scrolled out or covered by another pane gets none.
    function shows_at(doc, element, point) {
      const view = doc.defaultView;
      if (point.x < 0 || point.y < 0 || point.x > view.innerWidth || point.y > view.innerHeight) return false;
      for (let node = doc.elementFromPoint(point.x, point.y); node; node = node.parentNode ?? node.host) if (node === element) return true;
      return false;
    }

    // The DevTools documents that show: the toolbox, then each panel frame of this process that is visible (the selected tool, the split console, the markup view inside the Inspector).
    // A frame of another process, such as an extension's panel, has no document here and is skipped.
    function shown_documents(toolbox) {
      const docs = [toolbox];
      const walk = (doc, depth) => {
        if (depth >= MAX_FRAME_DEPTH) return;
        for (const frame of doc.querySelectorAll("iframe")) {
          const inner = frame.contentDocument;
          if (!inner || !String(inner.documentURI).startsWith(DEVTOOLS_URL) || !frame.checkVisibility() || !big_enough(box_of(frame))) continue;
          docs.push(inner);
          walk(inner, depth + 1);
        }
      };
      walk(toolbox, 0);
      return docs;
    }

    // `box` is in the top window's pixels, which the extension gets only to sort the labels in reading order.
    function document_targets(doc) {
      const url = String(doc.documentURI);
      const rows = DOCUMENT_TARGETS.find((entry) => url.startsWith(entry.url))?.rows ?? OTHER_PANEL_ROWS;
      const found = [];
      const taken = [];
      for (const row of rows) {
        for (const element of doc.querySelectorAll(row.take)) {
          // One label per row: a button inside a tree row or a markup line has its row's label.
          if (taken.some((other) => other === element || other.contains(element)) || !usable(element)) continue;
          const box = box_of(element);
          if (!big_enough(box) || !shows_at(doc, element, point_of(box, row.area))) continue;
          found.push({ element, box: top_box(element, box), pick: row.pick, area: row.area === true, before: row.before === true, text: row.text === true });
          if (!row.area) taken.push(element);
        }
      }
      return found;
    }

    // A box in the CSS pixels of the top window, by the place of each frame above it. DevTools zoom is left out, which keeps the reading order.
    function top_box(element, box) {
      const out = { ...box };
      for (let frame = frame_of(element.ownerDocument); frame; frame = frame_of(frame.ownerDocument)) {
        const outer = frame.getBoundingClientRect();
        out.left += outer.left + (frame.clientLeft ?? 0);
        out.top += outer.top + (frame.clientTop ?? 0);
      }
      return out;
    }

    // A collect for an ask this file made. The token is spent here whatever the answer, so a second collect with it finds nothing.
    function collect({ session: tag, ask: token, colors }) {
      const asked = asking;
      if (!asked || asked.ask !== token) return { ok: false, error: STALE_ASK };
      end_ask();
      if (!enabled_by_pref()) return { ok: false, error: "The browser module is off" };
      if (Date.now() - asked.made_at > ASK_MS) return { ok: false, error: STALE_ASK };
      const win = asked.win;
      const problem = window_problem(win);
      if (problem) return { ok: false, error: problem };
      const drawing = core.hint_drawing();
      if (!drawing) return { ok: false, error: "Chrome hints are not loaded" };
      const toolbox = toolbox_of(core.focused_element(win));
      if (!toolbox) return { ok: false, error: "The focus left DevTools" };
      const found = found_in(toolbox, drawing);
      if (found.length === 0) return { ok: false, error: "Nothing to hint here" };
      if (!start_session(tag, win, toolbox, found, colors, drawing)) return { ok: false, error: "Another feature holds the window's keys" };
      drawing.send_targets(session, session.targets);
      return { ok: true };
    }

    function window_problem(win) {
      if (win.closed) return "The window is gone";
      if (Services.focus.activeWindow !== win) return "The window is not in front";
      if (!core.may_act(win)) return "DesertFox cannot run in this window";
      return undefined;
    }

    const found_in = (toolbox, drawing) => shown_documents(toolbox).flatMap(document_targets).slice(0, drawing.MAX_TARGETS);

    // The toolbox again as the start collected it. It is gone once the focus is in another one or outside DevTools, as after a move of the toolbox to another window.
    function found_again({ win, toolbox, drawing }) {
      const problem = window_problem(win);
      if (problem) return { problem };
      if (toolbox_of(core.focused_element(win)) !== toolbox) return { problem: "The focus left DevTools", gone: true };
      return { found: found_in(toolbox, drawing) };
    }

    const reload = (args) => (session ? session.drawing.reload_session(session, args, { found_again, targets_of_read, runs: (owner) => session === owner, end: () => end_session(true) }) : { ok: true, value: "none" });

    // ---- The session.

    function end_session(tell) {
      const ended = session;
      if (!ended) return;
      session = null;
      undo_all(ended);
      if (tell) send("chrome_hints.end", { session: ended.tag });
    }

    // `toolbox` is the toolbox document, whose layer holds the key line and the typed text. Text mode runs only with an extension that runs hint mode keys, so only then do targets have texts.
    function start_session(tag, win, toolbox, found, colors, drawing) {
      end_session(true);
      session = { tag, win, toolbox, drawing, targets: new Map(), layers: new Map(), theme: drawing.theme_text(colors) + drawing.label_rules + COMPACT_LABELS + ACTIVE_LABEL, undo: [], seq: 0, drawn_gen: 0, pending: undefined, query: undefined, enter_since_draw: false, picker_keys: core.hint_mode_keys(win) !== undefined, reread: core.hint_reload_wanted?.(win) === true, watched: new Set(), ...drawing.first_read() };
      if (!hold(session, win, KEY_OWNER)) {
        session = null;
        return false;
      }
      const owner = session;
      session.undo.push(() => drawing.drop_reading(owner));
      session.targets = targets_of_read(session, found);
      const end_told = () => end_session(true);
      // Capture hears the events of every DevTools document docked under the window, also the late resize of a toolbox in a tab that is not selected. Only the window itself or a document of this session ends it.
      const end_if_ours = (event) => {
        const doc = document_of(event);
        if (doc === win.document || session?.watched.has(doc) || session?.layers.has(doc)) end_session(true);
      };
      for (const type of ["mousedown", "deactivate"]) listen(session, win, type, end_told);
      for (const type of ["resize", "unload"]) listen(session, win, type, end_if_ours);
      const timer = win.setTimeout(() => session?.drawn_gen === 0 && end_session(true), FIRST_DRAW_MS);
      session.undo.push(() => win.clearTimeout(timer));
      const { layers } = session;
      session.undo.push(() => layers.forEach((layer) => layer.host.remove()));
      return true;
    }

    // The targets of a read by id. A panel that reloads or closes takes its targets with it, so each of their documents ends the session when it hides.
    function targets_of_read(owner, found) {
      for (const doc of new Set(found.map(({ element }) => element.ownerDocument))) {
        if (owner.watched.has(doc)) continue;
        owner.watched.add(doc);
        listen(owner, doc.defaultView, "pagehide", () => end_session(true));
      }
      return owner.drawing.targets_by_id(owner, found.map((target) => ({ ...target, text: owner.picker_keys && target.text ? owner.drawing.text_of(target.element, target.pick === "focus") : undefined })));
    }

    // ---- Draw.

    function draw(args) {
      if (!session || session.tag !== args.session) return { ok: true };
      const { drawing, reading } = session;
      const swaps = drawing.draw_swaps(session, args);
      if (swaps === undefined) return { ok: true };
      const rows_drawn = drawing.whole_draw(session, args, swaps ? reading.targets : session.targets);
      if (!rows_drawn) return { ok: true };
      if (rows_drawn.length === 0) {
        end_session(true);
        return { ok: true };
      }
      if (swaps) drawing.show_read(session, reading);
      if (swaps || session.drawn_gen === 0) session.all_labels = rows_drawn.map(([, label]) => label);
      session.drawn_gen = args.gen;
      session.query = args.query;
      session.enter_since_draw = false;
      show_labels(rows_drawn, [...args.typed].length, args);
      return { ok: true };
    }

    // Each label goes in the layer of its target's own document, since DevTools has its own zoom. Each box is read now, and a pick checks against it.
    function show_labels(rows, typed_length, { query, active, key_line, reload }) {
      const toolbox_layer = layer_for(session.toolbox);
      const by_layer = new Map([[toolbox_layer, session.drawing.status_nodes(session.toolbox, false, { query, key_line, reload: reload === 1 && session.reread })]]);
      for (const [id, text] of rows) {
        const target = session.targets.get(id);
        const doc = target.element.ownerDocument;
        const layer = layer_for(doc);
        target.drawn = box_of(target.element);
        const node = session.drawing.label_node(doc, text, typed_length);
        place_label(node, target);
        if (id === active) node.className += " desertfox-hint-active";
        if (!by_layer.has(layer)) by_layer.set(layer, []);
        by_layer.get(layer).push(node);
      }
      for (const layer of session.layers.values()) layer.box.replaceChildren(...(by_layer.get(layer) ?? []));
    }

    // An area's label at its middle, a markup line's left of it, an icon button's over its middle, and any other at its top left corner.
    function place_label(node, { drawn, area, before }) {
      const middle = point_of(drawn, true);
      if (area) {
        node.style.left = `${Math.round(middle.x)}px`;
        node.style.top = `${Math.round(middle.y)}px`;
      } else if (before) {
        node.style.left = `${Math.round(drawn.left)}px`;
        node.style.top = `${Math.round(drawn.top)}px`;
        node.style.transform = "translateX(-100%)";
      } else if (drawn.width < ICON_PX) {
        node.style.left = `${Math.round(middle.x)}px`;
        node.style.top = `${Math.round(middle.y)}px`;
        node.style.transform = "translate(-50%, -50%)";
      } else {
        node.style.left = `${Math.max(0, Math.round(drawn.left))}px`;
        node.style.top = `${Math.max(0, Math.round(drawn.top))}px`;
      }
    }

    function layer_for(doc) {
      const known = session.layers.get(doc);
      if (known) return known;
      const layer = session.drawing.make_layer(doc, session.theme, true, HOST_CLASS);
      doc.documentElement.append(layer.host);
      session.layers.set(doc, layer);
      return layer;
    }

    // ---- Pick.

    function pick({ session: tag, id }) {
      if (!session) return { ok: false, error: "The hints have ended" };
      const { target, error } = session.drawing.drawn_target(session, tag, id);
      if (error) return { ok: false, error };
      const { element, pick: action, drawn } = target;
      const { drawing, win } = session;
      const picked_by_text = session.query !== undefined && !session.enter_since_draw;
      end_session(false);
      if (picked_by_text) drawing.start_grace(win);
      if (!element.isConnected || !usable(element)) return { ok: false, error: "The hint's target is gone" };
      if (drawing.box_moved(drawn, box_of(element))) return { ok: false, error: "The hint's target moved" };
      if (action === "press") press(element);
      else if (action === "focus") focus(element);
      else element.click();
      return { ok: true };
    }

    function clear({ session: tag }) {
      if (session?.tag === tag) end_session(false);
      return { ok: true };
    }

    const end = () => {
      end_ask();
      end_session(false);
    };
    // The pref off ends the hints at once, so no layer or listener outlives the module.
    const on_pref = () => enabled_by_pref() || end();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      end();
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });
    core.register_kind("devtools_hints.collect", collect);
    core.register_kind("devtools_hints.draw", draw);
    core.register_kind("devtools_hints.pick", pick);
    core.register_kind("devtools_hints.clear", clear);
    core.register_kind("devtools_hints.reload", reload);

    return { ask, answer_key, end };
  }

  // ---- Visual mode in DevTools text areas.
  // `v` selects the character at the area's start point, and each key of the mode's table moves the end of the selection. The copy key copies the selection and ends the mode, Escape ends it, and any other one-character key does nothing.
  // A plain DOM area moves the selection with Selection.modify and keeps its end inside the area. A CodeMirror area gets Shift+arrow keys on its editor, since CodeMirror draws only the lines near the view and keeps the selection of the rest in its own state.
  function define_visual(core, in_editable) {
    const KEY_OWNER = "devtools_visual";
    // A larger copy is refused, so a held key cannot fill the clipboard with megabytes.
    const MAX_COPY_CHARS = 1_000_000;
    const OVER_COPY_CAP = `visual mode in DevTools copied nothing: the selection is over ${MAX_COPY_CHARS} characters`;
    const SHOW_ELEMENT = 1;
    const SHOW_TEXT = 4;
    const FILTER_ACCEPT = 1;
    const FILTER_REJECT = 2;
    const FILTER_SKIP = 3;
    const TEXT_NODE = 3;
    const MAX_START_NODES = 5000;
    // The areas the mode starts in, by the address of their document. The root holds the selection. Class names change between Firefox releases, and a root that finds nothing starts no mode.
    // `lines: false` where a line move goes wrong: the console draws only the messages near the view, so a line move skips the rest (measured).
    // The computed view is out: its text is user-select none, so nothing selects. The markup view is out: Selection.modify stops at the edge of each span of a tag line, so the selection never grows past the `<`.
    const TEXT_AREAS = [
      { url: "chrome://devtools/content/webconsole/index.html", root: ".webconsole-output", lines: false },
      { url: "chrome://devtools/content/inspector/index.xhtml", root: "#ruleview-container", lines: true },
      { url: "chrome://devtools/content/netmonitor/index.html", root: "#headers-panel", lines: true },
    ];
    // CodeMirror editors that DevTools shows read-only: the Debugger source and the Network response. The console input is a CodeMirror editor too, and stays out by having no row.
    const CODE_AREAS = [
      { url: "chrome://devtools/content/debugger/index.html", root: ".editor-mount" },
      { url: "chrome://devtools/content/netmonitor/index.html", root: "#response-panel" },
    ];
    const DOM_MOVES = {
      "char.back": ["backward", "character"],
      "char.forward": ["forward", "character"],
      "line.down": ["forward", "line"],
      "line.up": ["backward", "line"],
      "word.forward": ["forward", "word"],
      "word.back": ["backward", "word"],
      "line.start": ["backward", "lineboundary"],
      "line.end": ["forward", "lineboundary"],
    };
    const CODE_KEYS = {
      "char.back": { key: "ArrowLeft", keyCode: 37 },
      "char.forward": { key: "ArrowRight", keyCode: 39 },
      "line.down": { key: "ArrowDown", keyCode: 40 },
      "line.up": { key: "ArrowUp", keyCode: 38 },
      "word.forward": { key: "ArrowRight", keyCode: 39, ctrlKey: true },
      "word.back": { key: "ArrowLeft", keyCode: 37, ctrlKey: true },
      "line.start": { key: "Home", keyCode: 36 },
      "line.end": { key: "End", keyCode: 35 },
    };
    const COPY = "copy";
    const LINE_OPS = new Set(["line.down", "line.up"]);

    // Empty until the extension pushes the mode's table, so `v` starts nothing that no key could end but Escape.
    let ops = new Map();
    let mode = null;
    // True while this file dispatches a key into a CodeMirror editor. Chrome makes it, so it comes back to the core's listener as a trusted key, and the mode lets it through.
    let dispatching = false;

    // A field types, so it never belongs to the mode, even inside a code area's editor: the Debugger's breakpoint condition is an editor inside the source with a checkbox beside it. `content` is the code area's editor, which DevTools keeps read-only.
    const is_field = (target, content) => in_editable(target) && (target.closest(".cm-content") !== content || target.matches("input, textarea, select"));

    const root_of_focused_document = (doc, target, selector) => (target === doc.body || target === doc.documentElement ? doc.querySelector(selector) : null);

    // The area that holds `target`: the row of its document whose root holds it, or, when the document itself has the focus, the row's root in it.
    function area_of(target) {
      const doc = target?.ownerDocument;
      if (!doc || typeof target.closest !== "function") return null;
      const url = String(doc.documentURI);
      for (const row of CODE_AREAS) {
        if (!url.startsWith(row.url)) continue;
        const root = target.closest(row.root) ?? root_of_focused_document(doc, target, row.root);
        const content = root?.querySelector(".cm-content");
        // The root also holds fields, such as the response's filter box.
        if (is_field(target, content)) continue;
        if (content) return { doc, root, content, code: true };
      }
      if (in_editable(target)) return null;
      for (const row of TEXT_AREAS) {
        if (!url.startsWith(row.url)) continue;
        const root = target.closest(row.root) ?? root_of_focused_document(doc, target, row.root);
        if (root?.checkVisibility()) return { doc, root, lines: row.lines, code: false };
      }
      return null;
    }

    // The first text that shows in the area: under the focused element when it sits inside the area, else anywhere in it. Blank text is skipped.
    function start_point({ root }, focused) {
      const target = root.contains(focused) ? focused : root;
      const shown = root.getBoundingClientRect();
      let seen = 0;
      for (const scope of target !== root && root.contains(target) ? [target, root] : [root]) {
        // The area pass leaves out the focused subtree it already searched, so those nodes count once against the limit.
        const searched = scope === root ? target : null;
        const walker = root.ownerDocument.createTreeWalker(scope, SHOW_ELEMENT | SHOW_TEXT, {
          acceptNode: (node) => (node === searched ? FILTER_REJECT : node.nodeType === TEXT_NODE ? FILTER_ACCEPT : FILTER_SKIP),
        });
        for (let node = walker.nextNode(); node && seen < MAX_START_NODES; node = walker.nextNode(), seen++) {
          const offset = node.data.search(/\S/);
          const parent = node.parentElement;
          if (offset < 0 || !parent?.checkVisibility()) continue;
          const box = parent.getBoundingClientRect();
          if (box.bottom > shown.top && box.top < shown.bottom) return { node, offset };
        }
      }
      return null;
    }

    function press_in_editor(content, { key, keyCode, ctrlKey = false }, shiftKey = true) {
      const view = content.ownerDocument.defaultView;
      dispatching = true;
      try {
        content.dispatchEvent(new view.KeyboardEvent("keydown", { key, code: key, keyCode, shiftKey, ctrlKey, bubbles: true, cancelable: true, composed: true }));
      } finally {
        dispatching = false;
      }
    }

    function start(win, target) {
      end(false);
      if (ops.size === 0) return false;
      const area = area_of(target);
      if (!area) return false;
      const point = area.code ? null : start_point(area, target);
      if (!area.code && !point) return false;
      const started = { win, ...area, undo: [] };
      if (!hold(started, win, KEY_OWNER)) return false;
      mode = started;
      const end_kept = () => end(false);
      // A click sets a selection of its own, and a window in the back gets no keys to end the mode.
      for (const type of ["mousedown", "deactivate", "unload"]) listen(mode, win, type, end_kept);
      listen(mode, area.doc.defaultView, "pagehide", end_kept);
      if (area.code) {
        // Plain arrows first collapse the selection the last copy left, which a Shift+arrow would extend. A plain arrow ends a selection at its edge, and the pair moves an empty one there and back.
        press_in_editor(area.content, CODE_KEYS["char.forward"], false);
        press_in_editor(area.content, CODE_KEYS["char.back"], false);
        press_in_editor(area.content, CODE_KEYS["char.forward"]);
      } else {
        const selection = area.doc.defaultView.getSelection();
        selection.collapse(point.node, point.offset);
        selection.modify("extend", "forward", "character");
      }
      return true;
    }

    // The end of the selection moves, and a move that leaves the area goes back, so the selection never takes in the panel's toolbar or the next pane.
    function move(op) {
      if (mode.code) return press_in_editor(mode.content, CODE_KEYS[op]);
      if (!mode.lines && LINE_OPS.has(op)) return;
      const selection = mode.doc.defaultView.getSelection();
      if (selection.rangeCount === 0) return end(false);
      const { focusNode, focusOffset } = selection;
      selection.modify("extend", ...DOM_MOVES[op]);
      if (!mode.root.contains(selection.focusNode)) selection.extend(focusNode, focusOffset);
    }

    function copy() {
      if (mode.code) return copy_code(mode.doc);
      const text = mode.doc.defaultView.getSelection().toString();
      if (text.length === 0) return;
      if (text.length > MAX_COPY_CHARS) return core.log_once(OVER_COPY_CAP);
      core.copy_text(text, mode.win);
    }

    // CodeMirror fills the clipboard from its own selection on the copy command. The listener runs after CodeMirror's own, on the way up, and empties a copy over the cap.
    // With its selection empty, CodeMirror copies the whole line, which the user never selected.
    function copy_code(doc) {
      const view = doc.defaultView;
      if (view.getSelection().isCollapsed) return;
      const cap = (event) => {
        const data = event.clipboardData;
        if (!data || data.getData("text/plain").length <= MAX_COPY_CHARS) return;
        data.clearData();
        core.log_once(OVER_COPY_CAP);
      };
      view.addEventListener("copy", cap);
      try {
        view.docShell.doCommand("cmd_copy");
      } finally {
        view.removeEventListener("copy", cap);
      }
    }

    // Escape drops the selection as well. The copy key and every other end keep it, so the user sees what was copied.
    function end(drop_selection) {
      const ended = mode;
      if (!ended) return;
      mode = null;
      undo_all(ended);
      if (!drop_selection) return;
      try {
        if (ended.code) press_in_editor(ended.content, CODE_KEYS["char.forward"], false);
        else {
          const selection = ended.doc.defaultView.getSelection();
          if (selection.rangeCount > 0) selection.collapse(selection.focusNode, selection.focusOffset);
        }
      } catch (error) {
        core.log_once(`visual mode in DevTools could not drop its selection: ${error}`);
      }
    }

    // A key in the window of the mode: true to take it, false to leave it to DevTools, undefined when no mode holds the window.
    // A modifier chord or a named key (an arrow, Tab, F6) ends the mode and goes on, since it can move the focus out of the area. Escape ends it and stays here, so it opens no split console.
    function answer_key(win, event, token) {
      if (!mode || mode.win !== win || MODIFIER_KEYS.has(event.key)) return undefined;
      if (dispatching) return false;
      // DevTools can move the focus into a field by itself. A key there ends the mode and types, Escape too.
      const target = event.originalTarget ?? event.target;
      if (is_field(target, mode.content)) {
        end(false);
        return false;
      }
      const chord = event.ctrlKey || event.altKey || event.metaKey;
      if (event.key === "Escape" && !chord) {
        end(true);
        return true;
      }
      if (chord || [...event.key].length !== 1) {
        end(false);
        return false;
      }
      const op = ops.get(token);
      if (op === COPY) {
        try {
          copy();
        } finally {
          end(false);
        }
      } else if (op) move(op);
      return true;
    }

    const forget = () => {
      ops = new Map();
      end(false);
    };
    // The core checked the rows against the protocol. A push may come twice, and the newest table wins.
    core.register_kind("devtools.visual_keys", ({ keys }) => {
      ops = new Map(keys.filter(({ op }) => op === COPY || Object.hasOwn(DOM_MOVES, op)).map(({ key, op }) => [key, op]));
      return { ok: true };
    });
    const on_pref = () => enabled_by_pref() || end(false);
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      end(false);
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
    });

    return { start, answer_key, end: () => end(false), forget };
  }
})(this);
