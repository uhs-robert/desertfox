// Vim mode in the search boxes of the history and bookmarks sidebars, with real keys: <A-n>, fast dw then ihello, u and P, Escape to VIM [N], the list and the page, vim_on_escape, the list filtering after an edit, a private window, and a background that stops answering.
import { ALT } from "./harness.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "vim", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const STATE_KEY = "desertfox_browser_module_state";
const EXTENSION_ID = "desertfox@uhs-robert";

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, open_page, on_teardown, run_line, in_background, wait_cmdline } = context;
  const steps = module_steps(context);
  const { chrome, session_value, module_status, close_private_windows } = steps;

  // The search box of the newest window's sidebar, its mode as the module marks it and where the focus is.
  const box = () =>
    chrome(`(async () => {
      const w = ${W};
      const doc = w.SidebarController.browser.contentDocument;
      let active = doc?.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      const in_box = active?.localName === "input" && active.getRootNode()?.host?.localName === "moz-input-search";
      const mark = w.SidebarController.browser.getAttribute("desertfox-vim-field");
      return { in_box, value: in_box ? active.value : null, mode: mark ? JSON.parse(mark).mode : null, page: w.document.activeElement === w.gBrowser.selectedBrowser, in_panel: w.document.activeElement === w.SidebarController.browser };
    })()`);
  const explain = async (wait) => {
    try {
      await wait;
    } catch (error) {
      throw new Error(`${error.message}: ${JSON.stringify({ box: await box(), status: await module_status() })}`);
    }
  };
  const wait_box = (check, what) => explain(poll_until(what, async () => check(await box()), { timeout_ms: 5000 }));
  const set_text = (text) => chrome(`(async () => { const w = ${W}; let input = w.SidebarController.browser.contentDocument.activeElement; while (input?.shadowRoot?.activeElement) input = input.shadowRoot.activeElement; input.value = ${JSON.stringify(text)}; input.setSelectionRange(0, 0); input.dispatchEvent(new w.Event("input", { bubbles: true, composed: true })); })()`);
  const show_panel = async (id) => {
    await chrome(`(async () => { const w = ${W}; w.focus(); await w.SidebarController.show(${JSON.stringify(id)}); })()`);
    await wait_box((now) => now.in_box, `the ${id} search box to take the focus`);
  };
  const hide_panel = () => chrome(`(async () => { const w = ${W}; if (w.SidebarController.isOpen) w.SidebarController.hide(); w.gBrowser.selectedBrowser.focus(); })()`);
  // The history rows whose address holds `id`, which the panel shows while its search matches them.
  const rows_of = (id) =>
    chrome(`(async () => {
      let count = 0;
      const walk = (root) => { for (const el of root.querySelectorAll("*")) { if (/row$/.test(el.localName) && String(el.url ?? "").includes(${JSON.stringify(id)})) count++; if (el.shadowRoot) walk(el.shadowRoot); } };
      walk(${W}.SidebarController.browser.contentDocument);
      return count;
    })()`);
  const stored_record = async () => (await in_background(`browser.storage.session.get("desertfox_vim_field").then((got) => JSON.stringify(got.desertfox_vim_field ?? null))`)) ?? "null";

  await setup("turn the module on and visit two pages, so history has rows", async () => {
    await steps.turn_on_module();
    await open_page("page", "p56_vf_alpha", { new_tab: false });
    await open_page("page", "p56_vf_beta", { new_tab: true });
    await poll_until("the state to carry the vim field keys", async () => ((await session_value(STATE_KEY))?.vim_field?.enter ?? []).includes("<A-n>"), { timeout_ms: 5000 });
    on_teardown(hide_panel);
  });

  await run_case("history: <A-n>, fast 0dwihello, Escape, u twice and P edit the box, and Escape goes to the list and then the page", async () => {
    await show_panel("viewHistorySidebar");
    await set_text("alpha beta");
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] on the box");
    await press_keys("0", "d", "w", "i", "h", "e", "l", "l", "o");
    await wait_box((now) => now.value === "hellobeta" && now.mode === "vim_insert", "dw then hello typed in the insert");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.mode === "vim", "Escape back to VIM [N]");
    await press_keys("u");
    await wait_box((now) => now.value === "beta", "u to undo the insert");
    await press_keys("u");
    await wait_box((now) => now.value === "alpha beta", "u to undo the dw");
    await press_keys("d", "w");
    await wait_box((now) => now.value === "beta", "dw again");
    await press_keys("P");
    await wait_box((now) => now.value === "alpha beta", "P to put the deleted word back");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.mode === null && !now.in_box && now.in_panel, "Escape in VIM [N] to end the session and go to the list");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.page, "Escape in the list to go to the page");
    await explain(poll_until("the extension to drop the session's text", async () => !(await stored_record()).includes("alpha"), { timeout_ms: 5000 }));
    const lists = JSON.stringify([await session_value("desertfox_browser_module_from_module"), await session_value("desertfox_browser_module_from_extension")]);
    expect(!lists.includes("alpha") && !lists.includes("beta"), `search text stayed in a message list: ${lists}`);
    await hide_panel();
  });

  await run_case('history: "+yw writes the system clipboard from the box, and "*P puts what another program copied', async () => {
    const clipboard_text = () =>
      chrome(`(async () => {
        const transferable = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable);
        transferable.init(null);
        transferable.addDataFlavor("text/plain");
        Services.clipboard.getData(transferable, Services.clipboard.kGlobalClipboard, null);
        const data = {};
        try { transferable.getTransferData("text/plain", data); } catch { return ""; }
        return data.value.QueryInterface(Ci.nsISupportsString).data;
      })()`);
    await show_panel("viewHistorySidebar");
    await set_text("alpha beta");
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] on the box");
    await press_keys("0", '"', "+", "y", "w");
    await explain(poll_until("the clipboard to hold the word", async () => (await clipboard_text()) === "alpha ", { timeout_ms: 5000 }));
    await chrome(`(async () => { Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString("from outside "); })()`);
    await explain(poll_until("the clipboard to hold the other text", async () => (await clipboard_text()) === "from outside ", { timeout_ms: 5000 }));
    await press_keys('"', "*", "P");
    await wait_box((now) => now.value === "from outside alpha beta", "the other program's text before the word");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.mode === null && !now.in_box && now.in_panel, "Escape to end the session");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.page, "Escape in the list to go to the page");
    await hide_panel();
  });

  await run_case("history: an edit filters the list again", async () => {
    await show_panel("viewHistorySidebar");
    await set_text("zzzz p56_vf_beta");
    await explain(poll_until("no row to match the text", async () => (await rows_of("p56_vf_beta")) === 0, { timeout_ms: 5000 }));
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] on the box");
    await press_keys("d", "w");
    await wait_box((now) => now.value === "p56_vf_beta", "dw to delete the first word");
    await explain(poll_until("the list to show the matching row", async () => (await rows_of("p56_vf_beta")) > 0, { timeout_ms: 5000 }));
    await hide_panel();
  });

  await run_case("bookmarks: <A-n>, x and u edit the box", async () => {
    await show_panel("viewBookmarksSidebar");
    await set_text("abc");
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] on the box");
    await press_keys("x");
    await wait_box((now) => now.value === "bc", "x to delete a character");
    await press_keys("u");
    await wait_box((now) => now.value === "abc", "u to undo it");
    await hide_panel();
  });

  await run_case("with vim_on_escape, Escape enters VIM [N], the second goes to the list and the third to the page", async () => {
    await run_line(":set -t vim_on_escape true", {});
    await wait_cmdline((line) => !line.open, "the line to close");
    await poll_until("the state to say Escape enters vim mode", async () => (await session_value(STATE_KEY))?.vim_field?.escape === true, { timeout_ms: 5000 });
    await show_panel("viewHistorySidebar");
    await set_text("one");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.mode === "vim" && now.in_box, "Escape to enter VIM [N]");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.mode === null && now.in_panel && !now.in_box, "the second Escape to go to the list");
    await press_keys("-k", "Escape");
    await wait_box((now) => now.page, "the third Escape to go to the page");
    await hide_panel();
  });

  await run_case("a background that stops answering ends the session within a second, and the box types normally", async () => {
    await show_panel("viewHistorySidebar");
    await set_text("abc");
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] on the box");
    // The extension's writes stall until the case lets them go, so no answer reaches the module in time. They land late, as a background that comes back would write them.
    const release = `(() => { const area = browser.storage.session; if (globalThis.p56_set) area.set = globalThis.p56_set; for (const go of globalThis.p56_held ?? []) go(); globalThis.p56_held = []; delete globalThis.p56_set; return true; })()`;
    await in_background(`(() => { const area = browser.storage.session; const set = area.set; globalThis.p56_set = set; globalThis.p56_held = []; area.set = (items) => new Promise((resolve, reject) => globalThis.p56_held.push(() => set.call(area, items).then(resolve, reject))); return true; })()`);
    on_teardown(() => in_background(release));
    await press_keys("x");
    await wait_box((now) => now.mode === null && now.in_box, "the session to end after the wait");
    await in_background(release);
    await press_keys("z");
    await wait_box((now) => now.value === "zabc", "z to type normally");
    await hide_panel();
  });

  await run_case("a private window: vim mode edits its search box, and closing the window drops the session's text", async () => {
    const private_access = () => chrome(`(async () => WebExtensionPolicy.getByID("${EXTENSION_ID}").privateBrowsingAllowed)()`);
    const set_private_access = (allowed) =>
      chrome(`(async () => {
        const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
        const { extension } = WebExtensionPolicy.getByID("${EXTENSION_ID}");
        const change = { permissions: ["internal:privateBrowsingAllowed"], origins: [] };
        await (${allowed} ? ExtensionPermissions.add("${EXTENSION_ID}", change, extension) : ExtensionPermissions.remove("${EXTENSION_ID}", change, extension));
      })()`);
    const before = await private_access();
    on_teardown(() => set_private_access(before));
    on_teardown(() => close_private_windows({ focus_main: true }));
    await set_private_access(true);
    await poll_until("DesertFox to gain private window access", async () => (await private_access()) === true);
    await chrome(`(async () => {
      const w = ${W}.OpenBrowserWindow({ private: true });
      await new Promise((resolve) => Services.obs.addObserver(function seen(subject) { if (subject === w) { Services.obs.removeObserver(seen, "browser-delayed-startup-finished"); resolve(); } }, "browser-delayed-startup-finished"));
    })()`);
    await show_panel("viewHistorySidebar");
    await set_text("private words");
    await press_keys(...ALT("n"));
    await wait_box((now) => now.mode === "vim", "VIM [N] in the private window");
    await press_keys("d", "w");
    await wait_box((now) => now.value === "words", "dw in the private window");
    await close_private_windows({ focus_main: true });
    await explain(poll_until("the private session's text to go with its window", async () => !(await stored_record()).includes("words"), { timeout_ms: 5000 }));
    await hide_panel();
    await steps.wait_main_window_focus();
  });
}
