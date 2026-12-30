// DesertFox browser module, vim mode in the search box of Firefox's history and bookmarks sidebars. See docs/design/browser_module.md, "Vim mode in the sidebar search boxes".
// The extension runs the session on a mirror of the box (src/background/vim_field.ts). This file holds the session's number, a queue of keys, the mode name and the box: it sends the keys with the box's text as `vim_field.keys`, one request at a time, and lands the one edit each answer names. It holds no vim rule, register or repeat.
// The sidebar feature hands it every key typed in a panel's text field first (`share_vim_field`), because the core takes Escape before any listener of the panel.
// In an insert of the session Firefox types the keys, and only the keys that leave it come here. A session ends on Escape to the list, a focus that leaves the box, an answer that fails its check or does not come within a second, and a module or DesertFox that turns off or changes. The box then types normally.

(function desertfox_browser_module_vim_field(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  if (typeof core !== "object" || core === null) return;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) {
    try {
      core.adopt(Components.stack.filename.split(" -> ").pop());
    } catch (error) {
      Components.utils.reportError(`DesertFox browser module: the vim field feature failed to load: ${error}`);
    }
    return;
  }
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The feature stays off instead and the hello never says `vim_field`.
  try {
    start(core);
  } catch (error) {
    core.log_once(`vim mode in the sidebar search boxes is off for this session: ${error}`);
  }

  function start(core) {
    const missing = ["share_vim_field", "vim_field_keys", "insert_row", "send", "deep_active", "may_act", "watch_session", "on_shut_down", "set_hello_flag"].find((name) => typeof core[name] !== "function");
    if (missing) {
      core.log_once(`the core has no ${missing}, so vim mode stays off in the sidebar search boxes`);
      return;
    }
    const STATE_KEY = "desertfox_browser_module_state";
    const EXTENSION_ID = "desertfox@uhs-robert";
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const desertfox = () => ExtensionParent.GlobalManager.getExtension(EXTENSION_ID);

    // Copies of src/shared/browser_module_protocol.ts, which test/browser_module/vim_field.test.ts keeps equal.
    const VIM_FIELD_MODES = ["vim", "vim_insert", "vim_visual", "vim_visual_line", "vim_replace", "end"];
    const MAX_VIM_FIELD_TEXT = 1000;
    const MAX_VIM_FIELD_KEYS = 16;
    const MAX_VIM_FIELD_NOTE_CHARS = 120;
    const VIM_FIELD_ANSWER_MS = 1000;
    const MAX_PENDING_KEYS = 8;
    const MAX_PENDING_TOKEN_CHARS = 16;
    const KEY_TOKEN = /^[^\s\p{Cc}\p{Cf}]{1,24}$/u;

    // The panel pages whose search box takes vim mode. The rename field of the bookmarks panel is no search box, so it never does.
    const PLACES = new Map([
      ["chrome://browser/content/sidebar/sidebar-history.html", "history"],
      ["chrome://browser/content/places/historySidebar.xhtml", "history"],
      ["chrome://browser/content/sidebar/sidebar-bookmarks.html", "bookmarks"],
      ["chrome://browser/content/places/bookmarksSidebar.xhtml", "bookmarks"],
    ]);
    // On the sidebar's <browser>: the session's mode, its half-typed keys and its last note, as JSON text the status bar draws while the sidebar has the focus.
    const MODE_ATTRIBUTE = "desertfox-vim-field";
    const BAR_ID = "desertfox-statusbar";
    const NOTE_MS = 3000;
    // With the status bar off the box shows its mode as an outline, so the mode is never invisible.
    const OUTLINES = { vim: "#7aa2f7", vim_insert: "#9ece6a", vim_visual: "#bb9af7", vim_visual_line: "#bb9af7", vim_replace: "#f7768e" };
    // As the key loop leaves them to the field: focus moves, function keys and the keys that move the caret or the list.
    const FIELD_KEYS = /^<(?:S-)?(?:Tab|F\d+|PageUp|PageDown|Home|End)>$/;
    const is_chord = (token) => /^<[ACM][ACMS]*-/.test(token);
    // Escape in an insert of the session, which goes out alone as `op` `back`.
    const BACK = Symbol("back");
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

    // The session numbers only rise, across sidebar reloads and module restarts too: the extension refuses a number at or below one that ended. The clock gives the start of each process.
    let last_session = 0;
    const next_session = () => (last_session = Math.max(last_session + 1, Date.now()));
    // Per window, the one session. Only one field has the focus.
    const sessions = new Map();

    const page_address = (doc) => String(doc?.documentURI ?? "").replace(/[?#].*$/, "");
    const sidebar_browser = (win) => win.SidebarController?.browser ?? null;

    // The search box with the focus in the window's sidebar: the input of a `moz-input-search`, the same in both panels.
    function focused_box(win) {
      const doc = sidebar_browser(win)?.contentDocument;
      const place = PLACES.get(page_address(doc));
      if (!place) return undefined;
      const input = core.deep_active(doc);
      if (input?.localName !== "input" || input.getRootNode?.()?.host?.localName !== "moz-input-search") return undefined;
      return { doc, input, place };
    }

    // ---- The answer, checked as foreign input (vim_field_answer_of in the protocol).

    function answer_of(text, sent) {
      let value;
      try {
        value = typeof text === "string" ? JSON.parse(text) : undefined;
      } catch (_) {
        return undefined;
      }
      if (!is_record(value)) return undefined;
      const { seq, used, edit, start, end, backward, mode, pending, note } = value;
      const whole = (each) => Number.isSafeInteger(each) && each >= 0;
      if (seq !== sent.seq || !whole(used) || used > sent.tokens.length || !whole(start) || !whole(end) || (backward !== 0 && backward !== 1)) return undefined;
      if (!VIM_FIELD_MODES.includes(mode)) return undefined;
      if (!Array.isArray(pending) || pending.length > MAX_PENDING_KEYS || !pending.every((key) => typeof key === "string" && KEY_TOKEN.test(key) && key.length <= MAX_PENDING_TOKEN_CHARS)) return undefined;
      if (note !== undefined && (typeof note !== "string" || note === "" || note.length > MAX_VIM_FIELD_NOTE_CHARS || /[\p{Cc}\p{Cf}]/u.test(note))) return undefined;
      let length = sent.text.length;
      if (edit !== undefined) {
        if (!Array.isArray(edit) || edit.length !== 3 || !whole(edit[0]) || !whole(edit[1]) || edit[0] > edit[1] || edit[1] > sent.text.length) return undefined;
        if (typeof edit[2] !== "string" || edit[2].length > MAX_VIM_FIELD_TEXT || /[^\P{Cc}\t]/u.test(edit[2])) return undefined;
        length += edit[2].length - (edit[1] - edit[0]);
        if (length > MAX_VIM_FIELD_TEXT) return undefined;
      }
      if (start > end || end > length) return undefined;
      return { used, edit, start, end, backward, mode, pending: [...pending], note };
    }

    // ---- What the user sees.

    function show(session) {
      const browser = sidebar_browser(session.win);
      const shown = { mode: session.mode, pending: session.pending, ...(session.note && { toast: session.note }) };
      browser?.setAttribute(MODE_ATTRIBUTE, JSON.stringify(shown));
      show_outline(session);
    }

    const status_bar = (win) => win.document?.getElementById?.(BAR_ID);
    function show_outline(session) {
      if (status_bar(session.win)?.hasAttribute?.("data-on")) session.input.style.removeProperty("outline");
      else session.input.style.setProperty("outline", `2px solid ${OUTLINES[session.mode] ?? OUTLINES.vim}`);
    }

    function unshow(session) {
      const browser = sidebar_browser(session.win);
      if (session.shown_on === browser) browser?.removeAttribute(MODE_ATTRIBUTE);
      session.input.style.removeProperty("outline");
    }

    // ---- The session.

    // The session goes on only while its box has the focus, the module may act and the same DesertFox runs. A DesertFox that reloaded starts from nothing, and a hello alone ends nothing.
    function still_on(session) {
      return core.may_act(session.win) && desertfox() === session.extension && sidebar_browser(session.win)?.contentDocument === session.doc && core.deep_active(session.doc) === session.input;
    }

    function begin(win, box, keys) {
      const session = { win, ...box, keys, extension: desertfox(), id: next_session(), seq: 0, mode: "vim", pending: [], note: undefined, queue: [], in_flight: undefined, timer: undefined, own_edit: false, shown_on: sidebar_browser(win), unlisten: [] };
      sessions.set(win, session);
      const listen = (target, type, listener) => {
        target.addEventListener(type, listener, true);
        session.unlisten.push(() => target.removeEventListener(type, listener, true));
      };
      listen(box.input, "blur", () => end(session, "the focus left the box"));
      listen(box.doc.defaultView ?? box.doc, "pagehide", () => end(session, "the panel closed"));
      // A dead key or an AltGr character types through `beforeinput` with no key this file sees. Outside an insert only the module's own edit may change the box.
      listen(box.doc, "beforeinput", (event) => {
        if (sessions.get(win) !== session || session.own_edit) return;
        // With DesertFox off or reloaded the sidebar hands over no key, so this is where such a session ends, and the edit goes through.
        if (!still_on(session)) end(session, "the box or DesertFox changed");
        else if (session.mode !== "vim_insert") event.preventDefault();
      });
      const bar = status_bar(win);
      if (bar && typeof win.MutationObserver === "function") {
        const bar_switch = new win.MutationObserver(() => show_outline(session));
        bar_switch.observe(bar, { attributeFilter: ["data-on"] });
        session.unlisten.push(() => bar_switch.disconnect());
      }
      show(session);
      return session;
    }

    function end(session, why) {
      if (sessions.get(session.win) !== session) return;
      sessions.delete(session.win);
      if (session.timer !== undefined) session.win.clearTimeout(session.timer);
      for (const stop of session.unlisten.splice(0)) stop();
      unshow(session);
      // A session that sent nothing left nothing in the extension to drop.
      if (session.seq > 0) core.send("vim_field.end", { session: session.id });
      if (why) core.log_once(`a vim session in a sidebar search box ended: ${why}`);
    }

    // Sends what is queued as one request, while none is out.
    function pump(session) {
      if (sessions.get(session.win) !== session || session.in_flight || session.queue.length === 0) return;
      if (!still_on(session)) return end(session, "the box or DesertFox changed");
      const back = session.queue[0] === BACK;
      const tokens = back ? [] : session.queue.slice(0, MAX_VIM_FIELD_KEYS);
      const stop = tokens.indexOf(BACK);
      if (stop >= 0) tokens.length = stop;
      session.queue.splice(0, back ? 1 : tokens.length);
      const { input, win } = session;
      const text = input.value;
      if (text.length > MAX_VIM_FIELD_TEXT || /[\r\n]/.test(text)) return end(session, "the text is too long for vim mode");
      const tab_id = ExtensionParent.apiManager.global.tabTracker.getId(win.gBrowser.selectedTab);
      const sent = { seq: ++session.seq, tokens, text, start: input.selectionStart, end: input.selectionEnd };
      session.in_flight = sent;
      const args = { tab_id, place: session.place, session: session.id, seq: sent.seq, op: back ? "back" : "keys", keys: tokens.join(" "), text, start: sent.start, end: sent.end, backward: input.selectionDirection === "backward" ? 1 : 0, max_length: input.maxLength >= 0 ? input.maxLength : -1 };
      const result = core.send("vim_field.keys", args, (reply) => answered(session, sent, reply));
      if (!result.ok) return end(session, result.problem);
      session.timer = win.setTimeout(() => session.in_flight === sent && end(session, "DesertFox did not answer within a second"), VIM_FIELD_ANSWER_MS);
    }

    function answered(session, sent, reply) {
      if (sessions.get(session.win) !== session || session.in_flight !== sent) return;
      session.win.clearTimeout(session.timer);
      session.in_flight = undefined;
      if (!reply.ok) return end(session, reply.error ?? "DesertFox refused the keys");
      const answer = answer_of(reply.value, sent);
      if (!answer) return end(session, "DesertFox's answer failed its check");
      if (!still_on(session)) return end(session, "the box or DesertFox changed");
      // A box that changed while the request was out keeps its text, and the next request carries it.
      if (session.input.value === sent.text) land(session, sent, answer);
      session.pending = answer.pending;
      if (answer.note) session.note = { id: sent.seq, text: answer.note, kind: "error", until: Date.now() + NOTE_MS };
      // A leave key that ended the session behind queued keys goes on to the list, as it does when it ends the session here.
      if (answer.mode === "end") {
        end(session);
        if (session.keys.leave.includes(sent.tokens[answer.used - 1])) core.sidebar_lists?.()?.focus(session.win);
        return;
      }
      session.mode = answer.mode;
      show(session);
      // The keys after the one that entered the insert were typed for it. Outside an insert the first unused key is one vim mode left to Firefox, which can no longer get it, so it goes and the keys after it are sent again.
      session.queue.unshift(...sent.tokens.slice(answer.mode === "vim_insert" ? answer.used : answer.used + 1));
      type_queued(session);
      pump(session);
    }

    function land(session, sent, answer) {
      const { input, doc } = session;
      const { selectionStart, selectionEnd, selectionDirection } = input;
      // A selection the user moved while the request was out stays on its text, and the next request carries it.
      const moved = selectionStart !== sent.start || selectionEnd !== sent.end;
      if (answer.edit) {
        const [from, to, text] = answer.edit;
        input.setSelectionRange(from, to);
        session.own_edit = true;
        try {
          doc.execCommand(text === "" ? "delete" : "insertText", false, text);
        } finally {
          session.own_edit = false;
        }
      }
      if (moved) {
        const [from, to, text] = answer.edit ?? [0, 0, ""];
        const after_edit = (at) => (at <= from ? at : at >= to ? at + text.length - (to - from) : from + text.length);
        input.setSelectionRange(after_edit(selectionStart), after_edit(selectionEnd), selectionDirection);
      } else if (answer.end <= input.value.length) input.setSelectionRange(answer.start, answer.end, answer.backward === 1 ? "backward" : "forward");
    }

    // In an insert the queued keys that edit text do so, up to a key that leaves it. Any other queued key (an arrow, Enter, a chord) is dropped, as no command here replays it.
    function type_queued(session) {
      const { doc, queue } = session;
      while (session.mode === "vim_insert" && queue.length > 0 && queue[0] !== BACK) {
        const token = queue.shift();
        if (session.keys.leave.includes(token)) {
          queue.unshift(BACK);
          break;
        }
        const text = /^<(?:S-)?Space>$/.test(token) ? " " : token;
        if ([...text].length === 1) doc.execCommand("insertText", false, text);
        else if (/^<(?:S-)?Backspace>$/.test(token)) doc.execCommand("delete");
        else if (token === "<Delete>") doc.execCommand("forwardDelete");
      }
    }

    // A key in a session. True when the session took it.
    function session_key(session, event, token) {
      if (!still_on(session)) {
        end(session, "the box or DesertFox changed");
        return false;
      }
      const leaves = session.keys.leave.includes(token);
      const busy = session.in_flight !== undefined || session.queue.length > 0;
      if (session.mode === "vim_insert" && !busy) {
        if (!leaves) return false;
        session.queue.push(BACK);
        pump(session);
        // A text past the limit ends the session with nothing sent, so the key stays the sidebar's and goes on to the list.
        return sessions.get(session.win) === session;
      }
      if (event.isComposing || event.keyCode === 229) return false;
      // With nothing half typed and nothing on its way, Escape ends the session here, and the sidebar's own Escape goes on to the list.
      if (leaves && !busy && session.mode === "vim" && session.pending.length === 0) {
        end(session);
        return false;
      }
      // An AltGr character is the key it types, as on Linux, where AltGr sets no Ctrl or Alt. While keys wait it queues behind them, which keeps the order when they are typed into an insert.
      const altgr_character = event.getModifierState?.("AltGraph") === true && KEY_TOKEN.test(event.key) && [...event.key].length === 1 ? event.key : undefined;
      if (!altgr_character && !leaves && (is_chord(token) ? !session.keys.chords.includes(token) : FIELD_KEYS.test(token))) return false;
      // A held key of the session while a full batch already waits is dropped, so the queue stays bounded until the answer or the timeout.
      if (event.repeat && session.queue.length >= MAX_VIM_FIELD_KEYS) return true;
      session.queue.push(altgr_character ?? token);
      pump(session);
      return true;
    }

    function key(win, event, token) {
      const session = sessions.get(win);
      if (session) return session_key(session, event, token);
      const keys = core.vim_field_keys(win);
      if (!keys || event.repeat || !(keys.enter.includes(token) || (keys.escape && core.insert_row(win, token) === "mode.escape"))) return false;
      const box = focused_box(win);
      if (!box || box.input.value.length > MAX_VIM_FIELD_TEXT || desertfox() === undefined) return false;
      begin(win, box, keys);
      return true;
    }

    core.share_vim_field({ key });
    const end_all = () => {
      for (const session of [...sessions.values()]) end(session);
    };
    // The toolbar switch going off ends the sessions at once, so no box keeps its mode mark.
    core.watch_session([STATE_KEY], () => {
      for (const session of [...sessions.values()]) if (!core.may_act(session.win)) end(session, "DesertFox was switched off");
    });
    // The module's switch going off ends the sessions at once, so no box keeps an outline or its keys.
    const ENABLED_PREF = "desertfox.browser_module.enabled";
    const on_pref = () => Services.prefs.getBoolPref(ENABLED_PREF, false) || end_all();
    Services.prefs.addObserver(ENABLED_PREF, on_pref);
    core.on_shut_down(() => {
      Services.prefs.removeObserver(ENABLED_PREF, on_pref);
      end_all();
    });
    core.set_hello_flag("vim-field", true);
  }
})(this);
