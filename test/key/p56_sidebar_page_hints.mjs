// The browser module's page hint keys in the sidebar with real keys: F opens a history row in a background tab, and ;yl copies a history row's address.
// The keys are the default keymap's. The synced tabs panel needs a signed-in account, so no case covers it here.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "keys", "tabs"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
// LABELS_SEEN_MS of the module, with a margin.
const LABELS_SEEN_MS = 450;
const HELPERS = `
  const w = ${W};
  const name = (n) => n ? n.localName + (n.id ? "#" + n.id : "") : null;
  const deep = (doc) => { let a = doc?.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a; };
  const page_labels = () => [...w.document.querySelectorAll(".desertfox-chrome-hints")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")]);
`;
// Chrome code: the clipboard's text.
const clipboard_text = `(async () => {
  const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
  transferable.init(null);
  transferable.addDataFlavor("text/plain");
  Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
  const data = {};
  try { transferable.getTransferData("text/plain", data); } catch { return ""; }
  return data.value.QueryInterface(Ci.nsISupportsString).data;
})()`;
const set_clipboard = (text) => `(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(${JSON.stringify(text)}); })()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, open_page, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status } = steps;

  const sidebar_table_ready = () => poll_until("the state to carry the sidebar table and the page hint keys", async () => {
    const state = await session_value(STATE_KEY);
    return (state?.sidebar_keys?.length ?? 0) > 0 && state?.page_hints === true && (state?.tree?.hint_keys ?? []).includes("F");
  }, { timeout_ms: 5000 });
  const focus = () =>
    chrome(`(async () => { ${HELPERS}
      const doc = w.SidebarController.browser.contentDocument;
      const panel_focus = deep(doc);
      return { url: doc?.documentURI ?? null, panel: name(panel_focus), value: panel_focus?.localName === "input" ? panel_focus.value : null, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  // The tabs a case opened are told apart by identity from those marked before its pick: a background tab opens next to its opener, not at the end.
  const mark_tabs = () => chrome(`(async () => { Services.desertfox_key_test_marked_tabs = new WeakSet(${W}.gBrowser.tabs); Services.desertfox_key_test_marked_selected = ${W}.gBrowser.selectedTab; })()`);
  const tabs = () => chrome(`(async () => { const w = ${W}; const marked = Services.desertfox_key_test_marked_tabs; const opened = marked ? w.gBrowser.tabs.filter((tab) => !marked.has(tab)) : []; return { count: w.gBrowser.tabs.length, selected: w.gBrowser.selectedBrowser.currentURI.spec, same_selected: w.gBrowser.selectedTab === Services.desertfox_key_test_marked_selected, opened: opened.map((tab) => tab.linkedBrowser.currentURI.spec) }; })()`);
  const debug = async () => JSON.stringify({ focus: await focus(), tabs: await tabs(), status: await module_status() });
  const explain = async (wait) => {
    try {
      await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${await debug()}`);
    }
  };
  const show_panel = async (id) => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show(${JSON.stringify(id)}); })()`);
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  // Escape takes the focus from the search box to the list.
  async function into_list() {
    await explain(poll_until("the search box to take the focus", async () => (await focus()).value !== null, { timeout_ms: 5000 }));
    await press_keys("-k", "Escape");
    await explain(poll_until("Escape to move the focus to the list", async () => {
      const now = await focus();
      return now.value === null && now.panel !== null;
    }));
  }
  // The page hint labels over the history rows, with the row's address.
  const history_labels = () =>
    chrome(`(async () => { ${HELPERS}
      const frame = w.SidebarController.browser.getBoundingClientRect();
      const rows = [];
      const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (el.localName === "sidebar-tab-row") rows.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(w.SidebarController.browser.contentDocument);
      return page_labels().map((node) => {
        const box = node.getBoundingClientRect();
        const row = rows.find((one) => { const r = one.getBoundingClientRect(); return Math.abs(r.left + frame.left - box.left) + Math.abs(r.top + frame.top - box.top) <= 4; });
        return { text: node.textContent, url: row?.url ?? null };
      });
    })()`);
  const end_labels = async (labels) => {
    if ((await labels()).length > 0) await press_keys("-k", "Escape");
  };
  const close_opened_tabs = () => chrome(`(async () => { const w = ${W}; const marked = Services.desertfox_key_test_marked_tabs; if (marked) for (const tab of w.gBrowser.tabs.filter((one) => !marked.has(one))) w.gBrowser.removeTab(tab); delete Services.desertfox_key_test_marked_tabs; delete Services.desertfox_key_test_marked_selected; })()`);

  await setup("turn the module on and visit two pages for the history panel", async () => {
    await steps.turn_on_module();
    expect((await module_status()).features.includes("desertfox-sidebar.js"), `the sidebar feature is not loaded: ${JSON.stringify(await module_status())}`);
    await open_page("page", "p56h_a", { new_tab: false });
    await open_page("page", "p56h_b", { new_tab: true });
    on_teardown(hide_panel);
  });

  await run_case("in the history list F labels only rows and a label opens the row's page in a background tab", async () => {
    await sidebar_table_ready();
    on_teardown(close_opened_tabs);
    await show_panel("viewHistorySidebar");
    await into_list();
    on_teardown(() => end_labels(history_labels));
    await mark_tabs();
    const before = await tabs();
    await press_keys("F");
    await explain(poll_until("F to label the history rows", async () => (await history_labels()).length > 0, { timeout_ms: 4000 }));
    const labels = await history_labels();
    expect(labels.every((label) => /^https?:/.test(label.url ?? "")), `a label sits off a row with a web address: ${JSON.stringify(labels)}`);
    await sleep(LABELS_SEEN_MS);
    const pick = labels[0];
    await press_keys(...pick.text.split(""));
    await explain(poll_until("the pick to open one background tab with the row's page", async () => JSON.stringify((await tabs()).opened) === JSON.stringify([pick.url]), { timeout_ms: 5000 }));
    expect((await tabs()).selected === before.selected, `the background pick changed the selected tab: ${await debug()}`);
    await hide_panel();
  });

  await run_case("in the history list ;yl copies a row's address", async () => {
    await sidebar_table_ready();
    await chrome(set_clipboard("p56h sentinel"));
    await show_panel("viewHistorySidebar");
    await into_list();
    on_teardown(() => end_labels(history_labels));
    const before = await tabs();
    await press_keys(";", "y", "l");
    await explain(poll_until(";yl to label the history rows", async () => (await history_labels()).length > 0, { timeout_ms: 4000 }));
    await sleep(LABELS_SEEN_MS);
    const pick = (await history_labels())[0];
    await press_keys(...pick.text.split(""));
    await explain(poll_until("the row's address on the clipboard", async () => (await chrome(clipboard_text)) === pick.url, { timeout_ms: 5000 }));
    expect((await tabs()).count === before.count, `the copy opened a tab: ${await debug()}`);
    await hide_panel();
  });

}
