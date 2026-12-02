// DesertFox browser module, the live workspace rows: asks the extension for the text of the which-key panel's workspace rows in a window (`workspaces.read`). See docs/design/browser_module.md, "Which-key on locked pages".
// desertfox-whichkey.js loads it into the core's sandbox and reads the ask it lends (`workspace_ask`), so the which-key file itself sends nothing and an error while it asks leaves the panel with the table's own rows.
// The reply is foreign input: a size cap, only the fields read here, each checked. One ask per window waits at a time, and a newer ask while it waits takes over its reply.

(function desertfox_browser_module_workspace_rows(scope) {
  "use strict";
  const core = Services.desertfox_browser_module;
  // The loader runs this file in each window too, where it does nothing.
  if (typeof core !== "object" || core === null || (typeof scope.gBrowser === "object" && scope.gBrowser !== null)) return;
  // A failed start must not reach the core's `adopt`, which would turn the whole module off. The rows stay static instead.
  try {
    lend(core);
  } catch (error) {
    core.log_once(`the live workspace rows are off for this session: ${error}`);
  }

  function lend(core) {
    // Copies of MAX_WORKSPACE_SLOT, MAX_WHICH_KEY_LABEL_CHARS and the `workspaces.read` size cap in src/shared/browser_module_protocol.ts. test/browser_module/whichkey.test.ts keeps them equal.
    const MAX_WORKSPACE_SLOT = 32;
    const MAX_WHICH_KEY_LABEL_CHARS = 60;
    const WORKSPACE_ROWS_BYTES = 12288;
    // A reply that never comes frees the window's ask after this.
    const REPLY_MS = 2000;
    const { ExtensionParent } = ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs");
    const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
    const is_record = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
    const is_shown_text = (text) => typeof text === "string" && text !== "" && text.length <= MAX_WHICH_KEY_LABEL_CHARS && !/[\p{Cc}\p{Cf}]/u.test(text);

    // The rows by slot, or undefined when any part of the reply is bad.
    function rows_of(value) {
      if (typeof value !== "string" || value.length > WORKSPACE_ROWS_BYTES) return undefined;
      let parsed;
      try {
        parsed = JSON.parse(value);
      } catch (_) {
        return undefined;
      }
      if (!Array.isArray(parsed) || parsed.length > MAX_WORKSPACE_SLOT) return undefined;
      const rows = new Map();
      for (const row of parsed) {
        if (!is_record(row) || !Number.isInteger(row.slot) || row.slot < 1 || row.slot > MAX_WORKSPACE_SLOT || rows.has(row.slot) || !is_shown_text(row.text)) return undefined;
        rows.set(row.slot, Object.freeze({ text: row.text, current: row.current === true, muted: row.muted === true }));
      }
      return rows;
    }

    // The ask that waits in each window: when it was sent and who hears its reply.
    const waiting = new WeakMap();
    // Returns whether the window has an ask that will call `on_rows`. A private window asks nothing, as the page's panel shows no workspaces there.
    core.share_workspace_ask((win, on_rows) => {
      if (typeof on_rows !== "function" || !core.may_act(win) || PrivateBrowsingUtils.isWindowPrivate(win)) return false;
      const now = Date.now();
      const pending = waiting.get(win);
      // A sequence that started while an older one's ask waits takes that ask over, so the rows still reach the panel up.
      if (pending && now - pending.sent_at < REPLY_MS) {
        pending.on_rows = on_rows;
        return true;
      }
      let tab_id;
      try {
        tab_id = ExtensionParent.apiManager.global.tabTracker.getId(win.gBrowser.selectedTab);
      } catch (_) {
        return false;
      }
      if (!Number.isInteger(tab_id)) return false;
      const ask = { sent_at: now, on_rows };
      waiting.set(win, ask);
      const sent = core.send("workspaces.read", { tab_id }, (reply) => {
        if (waiting.get(win) === ask) waiting.delete(win);
        const rows = reply.ok ? rows_of(reply.value) : undefined;
        if (rows) ask.on_rows(rows);
      });
      if (!sent.ok) waiting.delete(win);
      return sent.ok;
    });
  }
})(this);
