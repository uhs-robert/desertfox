// Hints where no content script hears a key (browser_module/desertfox-chrome-hints.js): ;c typed in the print dialog opened with Ctrl+P labels its controls and a label picks.
// Also the focus Firefox gives the printer select when it opens the dialog, which ;c leaves where it is.
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["hints", "toolbar", "module"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const SESSION_KEY = "desertfox_chrome_hints";

// Chrome code: every label in the window's layer, with the control (in the window or in a dialog frame of this process) whose box its top left corner sits on.
const labels_in = (win) => `(async () => {
  const w = ${win};
  const SELECTOR = "button, toolbarbutton, radio, menu, menulist, checkbox";
  const deep = (root) => { const out = [...root.querySelectorAll(SELECTOR)]; for (const el of root.querySelectorAll("*")) if (el.openOrClosedShadowRoot) out.push(...deep(el.openOrClosedShadowRoot)); return out; };
  const offset = (doc) => { let x = 0, y = 0; while (doc && doc !== w.document) { const f = doc.defaultView?.browsingContext?.embedderElement; if (!f) break; const r = f.getBoundingClientRect(); x += r.left + f.clientLeft; y += r.top + f.clientTop; doc = f.ownerDocument; } return [x, y]; };
  const docs = [];
  const add = (doc) => { docs.push(doc); for (const f of doc.querySelectorAll("browser, iframe")) if (!f.isRemoteBrowser && f.contentDocument && f.checkVisibility()) add(f.contentDocument); };
  add(w.document);
  const candidates = docs.flatMap((doc) => { const [x, y] = offset(doc); return deep(doc).map((el) => { const r = el.getBoundingClientRect(); return { el, left: r.left + x, top: r.top + y, width: r.width }; }); }).filter((c) => c.width > 0);
  const describe = (el) => el.id || el.getAttribute("dlgtype") || el.localName + ":" + (el.getAttribute("label") ?? el.textContent.trim().slice(0, 20));
  const out = [];
  for (const host of w.document.querySelectorAll(".desertfox-chrome-hints")) {
    for (const node of host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")) {
      const box = node.getBoundingClientRect();
      let best, best_distance = Infinity;
      for (const c of candidates) {
        const distance = Math.abs(c.left - box.left) + Math.abs(c.top - box.top);
        if (distance < best_distance) [best, best_distance] = [c.el, distance];
      }
      out.push({ text: node.textContent, target: best ? describe(best) : "" });
    }
  }
  return out;
})()`;
const layer_count = (win) => `(async () => ${win}?.document.querySelectorAll(".desertfox-chrome-hints").length ?? 0)()`;
const held_by = (win) => `(async () => Services.desertfox_browser_module.keys_held_by(${win}) ?? null)()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep } = context;
  const steps = module_steps(context);
  const { chrome, session_value, close_selected_tab, home } = steps;
  const label_of = (labels, test) => labels.find((label) => test(label.target))?.text;
  // A case closes the tab it opened whether it passes or not, so the next case types into the browser window's own page.
  const tab_case = (name, body) =>
    run_case(name, async () => {
      try {
        await body();
      } finally {
        await close_selected_tab();
      }
    });

  async function start_hints(win, what) {
    await press_keys(";", "c");
    await poll_until(`${what}: the labels to show`, async () => (await chrome(labels_in(win))).length > 0, { timeout_ms: 5000 });
    // A pick in a prompt counts only keys typed once the labels have shown a while, as a user's first key does.
    await sleep(450);
    return chrome(labels_in(win));
  }
  async function expect_ended(win, what) {
    await poll_until(`${what}: the layer to go`, async () => (await chrome(layer_count(win))) === 0, { timeout_ms: 3000 });
    await poll_until(`${what}: the hold to go`, async () => (await chrome(held_by(win))) === null, { timeout_ms: 3000 });
    await poll_until(`${what}: the extension to drop its session`, async () => (await session_value(SESSION_KEY)) === null, { timeout_ms: 3000 });
  }
  await setup("turn the module on", async () => {
    await steps.turn_on_module();
    await poll_until("the state to list the ;c binding", async () => JSON.stringify((await session_value("desertfox_browser_module_state"))?.chrome_hint_keys) === JSON.stringify([[";", "c"]]), { timeout_ms: 5000 });
  });

  // Chrome code in the print dialog's document: `code` gets { doc, deep }. Null while the dialog has not loaded.
  const PRINT = "chrome://global/content/print.html";
  const in_print = (code) =>
    chrome(`(async () => {
      const frame = [...${W}.document.querySelectorAll(".dialogFrame")].find((f) => f.contentDocument?.documentURI.startsWith(${JSON.stringify(PRINT)}) && f.contentDocument.readyState === "complete");
      if (!frame) return null;
      const doc = frame.contentDocument;
      const find = (root, selector) => root.querySelector(selector) ?? [...root.querySelectorAll("*")].map((e) => e.openOrClosedShadowRoot && find(e.openOrClosedShadowRoot, selector)).find(Boolean) ?? null;
      return (${code})({ doc, deep: (selector) => find(doc, selector) });
    })()`);

  await tab_case("the print dialog opened with Ctrl+P has the printer select focused, and ;c typed there labels its controls and a Cancel pick closes it", async () => {
    await home("dh_print");
    await press_keys("-M", "ctrl", "p", "-m", "ctrl");
    await poll_until("the print preview to settle", async () => (await in_print(`({ deep }) => !!deep("#printer-picker")`)) === true, { timeout_ms: 10000 });
    await sleep(800);
    // Firefox opens the dialog with the select focused. The test keeps it there, since moving the focus first hid this.
    const focus = await in_print(`({ doc }) => doc.activeElement?.id ?? doc.activeElement?.localName ?? null`);
    expect(focus === "printer-picker", `the print dialog opened with the focus on ${focus}, not the printer select`);
    await in_print(`({ deep }) => { deep("#more-settings > summary").scrollIntoView({ block: "center" }); return true; }`);
    const labels = await start_hints(W, "the print dialog");
    const cancel = label_of(labels, (target) => target === "cancel-button");
    expect(cancel !== undefined, `no label on Cancel: ${labels.map((label) => label.target).join(", ")}`);
    expect((await in_print(`({ doc }) => doc.activeElement?.id`)) === "printer-picker", ";c moved the printer select's focus or typed into it");
    await press_keys(...cancel.split(""));
    await poll_until("the Cancel pick to close the dialog", async () => (await in_print(`() => true`)) === null, { timeout_ms: 5000 });
    await expect_ended(W, "a pick in the print dialog");
  });

}
