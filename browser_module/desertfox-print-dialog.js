// DesertFox browser module, the print dialog feature: DesertFox's normal keys in Firefox's tab-modal print dialog, in its settings (`print.html`) and its preview. See docs/design/browser_module.md, "The print dialog".
// No content script runs in either: the settings are a chrome page, and the preview is a static clone of the page in a browser of its own. So this file runs each key sequence on the commands feature's walk (`core.key_walk`), the selected tab's tree with counts, holds and the which-key panels.
// The scroll commands scroll the dialog, never the tab under it: the settings pane here in the parent, and the preview through the scroll frame script of desertfox-tabs-scroll.js. `]]` and `[[` (`page.follow`) move Firefox's own paginator of the preview. Every other leaf runs as on a page.
// It never types a key. An arrow key would change a focused drop-down or radio, and Enter would print. Enter always goes on to Firefox, so Print stays behind the user's own Enter.
// The `hint.browser` bindings and the page hint keys are leaves of the same walk, so the `g` of `gg` and of `gB` never splits between two listeners. A whole one calls the start chrome hints lend (`start_print`, `start_print_page`).
// Its settings and its preview are two panes of the pane graph (desertfox-panes.js), which this file lends to the core while the dialog is open.
// A text field keeps its keys. Escape, or a key the insert table binds to `mode.escape`, leaves the field first, and the next Escape closes the dialog as Firefox does.

(function desertfox_browser_module_print_dialog(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the print dialog feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead, with nothing left registered.
  try {
    start(core);
  } catch (error) {
    core.log_once(`the print dialog keys are off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["may_act", "on_shut_down", "token_of", "is_field", "focused_element", "ime_in_field", "keys_held_by", "hold_keys", "release_keys", "key_walk", "walk_tree", "run_command", "insert_row", "chrome_hint_keys"].find((name) => typeof core[name] !== "function");
    if (missing) throw new Error(`the core has no ${missing}`);
    const PRINT_URL = "chrome://global/content/print.html";
    const BROWSER = "navigator:browser";
    const KEY_OWNER = "print_dialog";
    // A sequence left half typed ends after this, as the DevTools one-shot does, so the dialog's keys come back.
    const IDLE_MS = 3000;
    const ESCAPE = "<Escape>";
    const ENTER = /^<(?:[ACMS]+-)?Enter>$/;
    const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "CapsLock", "Dead", "Unidentified", "Process"]);
    // The commands feature marks a tab browser with its insert, ignore or pass-next mode, for the status bar, and the document the mode began in.
    const MODE_ATTRIBUTE = "desertfox-module-mode";
    const MODE_DOCUMENT_ATTRIBUTE = "desertfox-module-document";
    const SCROLL_COMMANDS = new Set(["scroll.lines", "scroll.pixels", "scroll.pages", "scroll.to"]);
    // The natives that may run in the dialog. Any other native acts on the tab page under it (the page keys move its focus, the visual modes start in it), so it is spent: a new native fails closed.
    const DIALOG_NATIVES = new Set([...SCROLL_COMMANDS, "tab.next", "tab.prev", "page.stop", "mode.insert", "mode.pass_next", "mode.set", "help.whichkey", "scroll.align", "mark.add", "mark.jump", "mark.step", "page.jump", "page.follow"]);
    // MAX_STEPS of desertfox-page-keys.js, the cap of the same count in the PDF viewer.
    const MAX_SHEET_STEPS = 1000;
    // LINE_PIXELS in src/content/scroll_target.ts, as the scroll frame script uses it.
    const LINE_PIXELS = 5;

    // ---- Where the focus is. Each test reads the structure Firefox builds (printUtils.js), and any part missing or of another address counts as no print dialog.

    function is_print_settings(doc) {
      try {
        return doc?.documentURI === PRINT_URL && doc.nodePrincipal?.isSystemPrincipal === true;
      } catch {
        return false;
      }
    }

    // The settings browser of the dialog box, a chrome `dialogFrame` in the browser window itself.
    function settings_frame(win, doc) {
      if (!doc || doc === win.document || !is_print_settings(doc)) return undefined;
      const frame = doc.defaultView?.browsingContext?.embedderElement;
      return frame?.localName === "browser" && frame.classList.contains("dialogFrame") && frame.ownerDocument === win.document ? frame : undefined;
    }

    // A preview browser of a `<print-preview>` that sits beside such a settings frame. Its address is the source page's, so only the structure tells it.
    function preview_settings(win, element) {
      if (element?.localName !== "browser" || !element.classList.contains("printPreviewBrowser") || element.ownerDocument !== win.document || element.isRemoteBrowser !== true) return undefined;
      const stack = element.parentElement;
      const preview = stack?.parentElement;
      if (!stack?.classList.contains("previewStack") || preview?.localName !== "print-preview") return undefined;
      const frame = [...(preview.parentElement?.children ?? [])].find((child) => child.localName === "browser" && child.classList.contains("dialogFrame"));
      const doc = frame?.contentDocument;
      return settings_frame(win, doc) === frame ? doc : undefined;
    }

    // { kind: "settings" | "preview", doc (the settings document), focused, preview? }, or undefined outside the print dialog.
    function place_of(win) {
      const focused = core.focused_element(win);
      if (!focused) return undefined;
      if (settings_frame(win, focused.ownerDocument)) return { kind: "settings", doc: focused.ownerDocument, focused };
      const doc = preview_settings(win, focused);
      return doc ? { kind: "preview", doc, focused, preview: focused } : undefined;
    }

    // ---- The dialog's panes.

    // The preview holds one browser per version of the page, and its stack names the one it shows.
    function shown_preview(win, frame) {
      const root = [...(frame.parentElement?.children ?? [])].find((child) => child.localName === "print-preview");
      const stack = [...(root?.children ?? [])].find((child) => child.classList.contains("previewStack"));
      const shown = stack?.getAttribute("previewtype");
      const browser = [...(stack?.children ?? [])].find((child) => child.localName === "browser" && child.getAttribute("previewtype") === shown);
      return browser && preview_settings(win, browser) === frame.contentDocument ? { root, browser } : undefined;
    }

    // The panes of the print dialog that shows over `browser`, the settings first, or undefined. Firefox shows only the first dialog of a tab, so one that waits behind a login prompt is none.
    function print_panes(win, browser) {
      if (browser?.hasAttribute?.("tabDialogShowing") !== true) return undefined;
      const dialog = browser.tabDialogBox?.getTabDialogManager?.()?.dialogs?.[0];
      const frame = dialog?._frame;
      if (!frame || dialog._isClosing === true || settings_frame(win, frame.contentDocument) !== frame) return undefined;
      const preview = shown_preview(win, frame);
      return [{ root: frame, focus: () => focus_settings(win, frame) }, ...(preview ? [{ root: preview.root, focus: () => focus_preview(win, preview.browser) }] : [])];
    }

    // The control of a settings document that had the focus last. Firefox forgets it once the focus goes to the preview or the window around the dialog.
    const last_controls = new WeakMap();
    function note_control(win) {
      const focused = core.focused_element(win);
      const doc = focused?.ownerDocument;
      if (settings_frame(win, doc) && focused !== doc.body && focused !== doc.documentElement) last_controls.set(doc, focused);
    }

    // A control that went hidden or disabled does not take the focus. Before the settings have loaded the drop-down does not either, and the frame alone does.
    function focus_settings(win, frame) {
      const doc = frame.contentDocument;
      for (const control of [last_controls.get(doc), doc?.getElementById("printer-picker")]) {
        control?.focus({ focusVisible: true });
        if (control && core.focused_element(win) === control) return true;
      }
      frame.focus();
      return settings_frame(win, core.focused_element(win)?.ownerDocument) === frame;
    }

    function focus_preview(win, browser) {
      browser.focus();
      return core.focused_element(win) === browser;
    }

    // A drop-down's list opens as a menupopup of the browser window, and the popup walk walks it with j and k.
    const takes_keys = (popup) => (popup.state === "open" || popup.state === "showing") && popup.getAttribute("ignorekeys") !== "true";
    const menu_open = (win, place) => [win.document, place.doc].some((doc) => [...doc.querySelectorAll("menupopup")].some(takes_keys));

    // A drop-down is no field here, as for gB: the dialog opens with the printer drop-down focused. The preview's clone can hold no field this process sees, so the input state covers it.
    const in_text_field = (win, place) => (place.kind === "settings" ? core.is_field(place.focused) && place.focused.localName !== "select" : core.ime_in_field(win));

    function in_tab_mode(win) {
      const browser = win.gBrowser.selectedBrowser;
      return typeof browser?.getAttribute(MODE_ATTRIBUTE) === "string" && browser.getAttribute(MODE_DOCUMENT_ATTRIBUTE) === String(browser.innerWindowID);
    }

    // ---- Scrolling the settings pane, as the scroll frame script scrolls a page: the focused element's scrolling ancestor, else the largest box that scrolls.

    function can_scroll(node, axis) {
      if (!node) return false;
      const room = axis === "y" ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth;
      if (room <= 1) return false;
      if (node === node.ownerDocument.scrollingElement) return true;
      const overflow = node.ownerDocument.defaultView.getComputedStyle(node)[axis === "y" ? "overflowY" : "overflowX"];
      return overflow === "auto" || overflow === "scroll";
    }

    function scroll_box(place, axis) {
      const doc = place.doc;
      for (let node = place.focused; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement ?? node.getRootNode().host ?? null) {
        if (can_scroll(node, axis)) return node;
      }
      if (can_scroll(doc.scrollingElement, axis)) return doc.scrollingElement;
      let best = null;
      let best_area = 0;
      for (const node of doc.querySelectorAll("*")) {
        if (!can_scroll(node, axis)) continue;
        const area = node.clientWidth * node.clientHeight;
        if (area > best_area) [best, best_area] = [node, area];
      }
      return best;
    }

    const percent_offset = (percent, scroll_size, client_size) => (Math.max(0, scroll_size - client_size) * Math.min(100, Math.max(0, percent))) / 100;
    const finite = (...values) => values.every((value) => Number.isFinite(value));

    // Instant on a repeat or while the window that holds the box asks for reduced motion, else smooth. The same function sits in desertfox-tabs-scroll.js and desertfox-print-dialog.js, because module files cannot import each other (test/browser_module/scroll_behavior.test.ts keeps the copies equal). The query is read from the box's own window: about: pages, the print settings and the preview clone are three different windows.
    function scroll_behavior(box, repeat) {
      if (repeat) return "instant";
      try {
        return box.ownerDocument.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
      } catch (_) {
        return "smooth";
      }
    }

    // The args come from the checked tree, and each is checked again for its type, as the core checks a row.
    function scroll_settings(place, id, args, repeat) {
      if (id === "scroll.lines" && finite(args.count)) scroll_box(place, "y")?.scrollBy({ top: args.count * LINE_PIXELS, behavior: "instant" });
      else if (id === "scroll.pixels" && finite(args.dx, args.dy)) scroll_box(place, args.dy !== 0 ? "y" : "x")?.scrollBy({ left: args.dx, top: args.dy, behavior: "instant" });
      else if (id === "scroll.pages" && finite(args.fraction, args.count)) {
        const box = scroll_box(place, "y");
        box?.scrollBy({ top: args.fraction * args.count * box.clientHeight, behavior: scroll_behavior(box, repeat) });
      } else if (id === "scroll.to" && finite(args.percent) && (args.axis === "x" || args.axis === "y")) {
        const box = scroll_box(place, args.axis);
        const behavior = box ? scroll_behavior(box, repeat) : "instant";
        if (args.axis === "x") box?.scrollTo({ left: percent_offset(args.percent, box.scrollWidth, box.clientWidth), behavior });
        else box?.scrollTo({ top: percent_offset(args.percent, box.scrollHeight, box.clientHeight), behavior });
      } else return false;
      return true;
    }

    // ---- `]]` and `[[`: Firefox's own sheet buttons, from the settings and the preview.

    // The paginator of a preview that shows its sheets. While Firefox renders, `navigate` throws before the first sheets, and later moves a count that the new sheets reset to 1.
    function ready_paginator(win, place) {
      const beside_settings = [...(settings_frame(win, place.doc)?.parentElement?.children ?? [])];
      const preview = beside_settings.find((child) => child.localName === "print-preview");
      const stack = [...(preview?.children ?? [])].find((child) => child.classList.contains("previewStack"));
      if (!stack || stack.hasAttribute("rendering")) return undefined;
      const paginator = [...stack.children].find((child) => child.localName === "printpreview-pagination");
      return paginator?.previewBrowser?.isConnected === true ? paginator : undefined;
    }

    // `currentSheet` follows each call at once. At an end nothing is called, because Firefox would scroll back to the top of the same sheet.
    function move_sheets(win, place, { direction, steps }) {
      if ((direction !== "next" && direction !== "prev") || !Number.isInteger(steps)) return;
      const sign = direction === "next" ? 1 : -1;
      try {
        const paginator = ready_paginator(win, place);
        if (!paginator) return;
        const more_sheets = () => (sign > 0 ? paginator.currentSheet < paginator.sheetCount : paginator.currentSheet > 1);
        for (let step = 0; step < Math.min(steps, MAX_SHEET_STEPS) && more_sheets(); step++) paginator.navigate(sign, 0, 0);
      } catch (error) {
        core.log_once(`the print preview did not move: ${error}`);
      }
    }

    // ---- One key sequence on the walk. It holds the window's keys from its first key on, so no other feature takes half of it.

    const sequences = new WeakMap();

    function undo_all(owner) {
      for (const stop of owner.undo.splice(0)) {
        try {
          stop();
        } catch (error) {
          core.log_once(`a print dialog cleanup step failed: ${error}`);
        }
      }
    }
    function listen(owner, target, type, handler) {
      target.addEventListener(type, handler, true);
      owner.undo.push(() => target.removeEventListener(type, handler, true));
    }

    function end(win) {
      const ended = sequences.get(win);
      if (!ended) return;
      sequences.delete(win);
      undo_all(ended);
      ended.walk?.end();
    }

    function idle_timer(sequence) {
      sequence.win.clearTimeout(sequence.timer);
      sequence.timer = sequence.win.setTimeout(() => sequences.get(sequence.win) === sequence && end(sequence.win), IDLE_MS);
    }

    // The `line_keys` of the tree the walk starts from (a site rule's or an about: page's tree first), read as data. `walk_tree` leaves out commands that `covers_page` keeps, and both have the same `line_keys`: the keys after which the command line opens (`:`, `o`, `T` and the rest).
    const opens_line = (win, keys) => {
      const line_keys = core.walk_tree(win)?.line_keys;
      return Array.isArray(line_keys) && line_keys.includes(keys);
    };
    const is_hint_binding = (win, keys) => core.chrome_hint_keys(win).some((binding) => binding.join(" ") === keys);
    const lent_starts = () => (typeof core.page_hints === "function" ? core.page_hints() : undefined);

    // The start holds the window's keys itself, so the sequence lets go of them first.
    function start_hints(sequence, keys, count, event) {
      core.release_keys(sequence.win, KEY_OWNER);
      const lent = lent_starts();
      const args = { window: sequence.win, event, keys, count };
      if (is_hint_binding(sequence.win, keys)) return typeof lent?.start_print === "function" && lent.start_print(args) === true;
      return typeof lent?.start_print_page === "function" && lent.start_print_page(args) === true;
    }

    function begin(win, place, event) {
      const sequence = { win, place, event, timer: undefined, walk: undefined, undo: [] };
      if (!core.hold_keys(win, KEY_OWNER)) return undefined;
      sequence.undo.push(() => core.release_keys(win, KEY_OWNER));
      sequence.walk = core.key_walk(win, {
        run_native: (id, args, context) => {
          if (!DIALOG_NATIVES.has(id)) return true;
          // Not the command itself, which moves the PDF viewer under the dialog or says that the page has no next page.
          if (id === "page.follow") {
            move_sheets(win, sequence.place, args);
            return true;
          }
          if (!SCROLL_COMMANDS.has(id)) return core.run_command(id, args, context);
          if (sequence.place.kind === "preview") return core.run_command(id, args, { ...context, browser: sequence.place.preview });
          return scroll_settings(sequence.place, id, args, context.repeat);
        },
        // A key that opens the command line is spent and runs nothing: the line would open in the page under the dialog, where it never gets the focus.
        // A `hint.browser` binding listed in `chrome_hint_keys` starts here: the extension's own start labels the window behind the dialog. One with a register typed before it runs nothing.
        // A binding the list leaves out (`chrome_hint_keys_of_keymap`) still goes on to the extension.
        forward: (keys, count, has_register) => opens_line(win, keys) || (is_hint_binding(win, keys) && (has_register || start_hints(sequence, keys, count, sequence.event), true)),
        hint_start: (keys, count, event) => start_hints(sequence, keys, count, event),
        hint_paths: core.chrome_hint_keys(win).map((binding) => binding.join(" ")),
        modes: true,
        covers_page: true,
      });
      if (!sequence.walk) {
        undo_all(sequence);
        return undefined;
      }
      sequences.set(win, sequence);
      sequence.undo.push(() => win.clearTimeout(sequence.timer));
      for (const type of ["mousedown", "deactivate"]) listen(sequence, win, type, () => end(win));
      listen(sequence, win.gBrowser.tabContainer, "TabSelect", () => end(win));
      listen(sequence, place.doc.defaultView, "pagehide", () => end(win));
      return sequence;
    }

    const take = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    // Where the core hands out no walk (a site rule turned DesertFox off on the tab, or no tree yet), the `hint.browser` bindings still start, as chrome hints' own listener did before this file took the settings' keys.
    // Per window, the binding's tokens typed so far.
    const binding_keys = new WeakMap();
    function binding_key(win, event) {
      const lent = lent_starts();
      if (typeof lent?.match_binding !== "function" || typeof lent.start_print !== "function") return;
      const step = lent.match_binding(core.chrome_hint_keys(win), binding_keys.get(win) ?? [], event);
      binding_keys.set(win, step.held);
      if (!step.take) return;
      take(event);
      if (step.done) lent.start_print({ window: win, event, keys: step.keys.join(" ") });
    }

    // A key in a text field of the settings: only a leave key is this file's. The blur keeps the field's text, and the dialog stays.
    function field_key(win, place, event, token) {
      const leaves = (token === ESCAPE && !event.repeat) || core.insert_row(win, token) === "mode.escape";
      if (!leaves || place.kind !== "settings") return;
      place.focused.blur();
      take(event);
    }

    function on_key(win, event) {
      if (!event.isTrusted || event.defaultPrevented || event.isComposing || event.keyCode === 229 || MODIFIER_KEYS.has(event.key)) return;
      const holder = core.keys_held_by(win);
      const current = sequences.get(win);
      if ((holder !== undefined && holder !== KEY_OWNER) || !core.may_act(win)) return end(win);
      const place = place_of(win);
      if (!place || menu_open(win, place) || (current && current.place.doc !== place.doc)) return end(win);
      const token = core.token_of(event);
      if (!token) return;
      if (ENTER.test(token)) return end(win);
      if (in_text_field(win, place)) {
        end(win);
        return field_key(win, place, event, token);
      }
      // With no sequence under way, Escape stays Firefox's, which closes the dialog, unless the tab's mode leaves on it. A sequence under way ends on it.
      if (token === ESCAPE && (current || !in_tab_mode(win))) {
        if (!current) return;
        end(win);
        return take(event);
      }
      const sequence = current ?? begin(win, place, event);
      if (!sequence) return binding_key(win, event);
      binding_keys.delete(win);
      sequence.place = place;
      sequence.event = event;
      const step = sequence.walk.feed(event);
      // In the tab's insert, ignore or pass-next mode the key is the mode's, and one it passes goes on to the dialog.
      if (step.kind === "none" || (step.kind === "mode" && !step.taken)) return end(win);
      take(event);
      if (step.kind === "pending" || (step.kind === "ran" && step.held)) idle_timer(sequence);
      else end(win);
    }

    // ---- Windows.

    const attached = new Map();
    const loading = new Map();
    let stopped = false;

    const window_type = (win) => win.document?.documentElement?.getAttribute("windowtype") ?? "";

    // The window root hears a key before the window's own listeners, so the core's listener never sees a key this file took.
    function attach(win) {
      if (stopped || attached.has(win) || window_type(win) !== BROWSER || !win.gBrowser) return;
      const keydown = (event) => {
        try {
          on_key(win, event);
        } catch (error) {
          // A Firefox internal that changed lands here: the key goes on as if the feature were not there.
          core.log_once(`a key was left alone after an error in the print dialog keys: ${error}`);
        }
      };
      const focus_moved = () => {
        try {
          note_control(win);
        } catch (error) {
          core.log_once(`the print dialog's focused control was not noted: ${error}`);
        }
      };
      const unload = () => detach(win);
      const root = win.windowRoot;
      root.addEventListener("keydown", keydown, true);
      root.addEventListener("focusin", focus_moved, true);
      win.addEventListener("unload", unload, { once: true });
      attached.set(win, () => {
        end(win);
        root.removeEventListener("keydown", keydown, true);
        root.removeEventListener("focusin", focus_moved, true);
        win.removeEventListener("unload", unload);
      });
    }

    function detach(win) {
      attached.get(win)?.();
      attached.delete(win);
    }

    // A window's type is known only once its document has loaded. A window just opened shows a finished about:blank first.
    function attach_when_loaded(win) {
      if (stopped || attached.has(win) || loading.has(win)) return;
      if (win.document?.readyState === "complete" && win.location?.href !== "about:blank") return attach(win);
      const on_load = () => {
        loading.delete(win);
        try {
          attach(win);
        } catch (error) {
          core.log_once(`the print dialog keys skipped a window after an error: ${error}`);
        }
      };
      win.addEventListener("load", on_load, { once: true });
      loading.set(win, () => win.removeEventListener("load", on_load));
    }

    const window_watcher = {
      observe(subject, topic) {
        if (topic === "domwindowclosed") {
          loading.get(subject)?.();
          loading.delete(subject);
          return;
        }
        if (topic !== "domwindowopened") return;
        try {
          attach_when_loaded(subject);
        } catch (error) {
          core.log_once(`the print dialog keys skipped a window after an error: ${error}`);
        }
      },
    };

    function stop_all() {
      if (stopped) return;
      stopped = true;
      try {
        Services.ww.unregisterNotification(window_watcher);
      } catch (_) {
        // It was never registered: the start failed before it.
      }
      for (const win of [...attached.keys()]) detach(win);
      for (const undo_load of loading.values()) undo_load();
      loading.clear();
    }

    try {
      core.on_shut_down(stop_all);
      core.on_window_key?.(end);
      core.share_print_panes?.(print_panes);
      Services.ww.registerNotification(window_watcher);
      for (const win of Services.wm.getEnumerator(null)) attach_when_loaded(win);
    } catch (error) {
      stop_all();
      throw error;
    }
  }
})(this);
