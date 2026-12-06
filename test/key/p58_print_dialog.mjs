// DesertFox's keys in Firefox's tab-modal print dialog (browser_module/desertfox-print-dialog.js): the settings pane and the preview run the page's walk.
// With the preview focused, ;c and f label the settings and the preview, and picks move the focus between them. There G, gg and Ctrl+D scroll the clone, which Firefox's own page count follows, and the tab under the dialog stays put.
// ]], [[ and a count move the preview by sheets, from the settings and the preview.
// The page is the harness page, served and several sheets long: a data: page prints as one blank sheet.
import { CTRL } from "./harness.mjs";
import { module_steps } from "./browser_module_steps.mjs";

export const areas = ["keys", "hints"];

const W = `Services.wm.getMostRecentWindow("navigator:browser")`;
const PRINT = "chrome://global/content/print.html";
const LAYER_COUNT = `(async () => ${W}.document.querySelectorAll(".desertfox-chrome-hints").length)()`;

export async function run_cases(context) {
  const { run_case, setup, expect, poll_until, press_keys, sleep, on_teardown } = context;
  const steps = module_steps(context);
  const { chrome, home, page_scroll } = steps;
  const layers = () => chrome(LAYER_COUNT);

  // Chrome code run on the print settings document, with `deep(selector)` through shadow roots. Null while no print dialog shows.
  const in_print = (code) =>
    chrome(`(async () => {
      const w = ${W};
      const frame = [...w.document.querySelectorAll(".dialogFrame")].find((f) => f.contentDocument?.documentURI === ${JSON.stringify(PRINT)} && f.contentDocument.readyState === "complete");
      if (!frame) return null;
      const doc = frame.contentDocument;
      const find = (root, selector) => root.querySelector(selector) ?? [...root.querySelectorAll("*")].map((e) => e.openOrClosedShadowRoot && find(e.openOrClosedShadowRoot, selector)).find(Boolean) ?? null;
      const deep = (selector) => find(doc, selector);
      const preview = [...(frame.parentElement?.querySelectorAll("print-preview browser.printPreviewBrowser") ?? [])].find((b) => b.checkVisibility());
      return (${code})({ w, doc, deep, frame, preview });
    })()`);
  const close_dialogs = () =>
    chrome(`(async () => {
      const w = ${W};
      const box = w.gBrowser.getTabDialogBox(w.gBrowser.selectedBrowser);
      for (const dialog of [...(box.getTabDialogManager?.()._dialogs ?? [])]) try { dialog.close(); } catch (_) {}
    })()`);
  const dialog_open = async () => (await in_print(`() => true`)) === true;

  // The print dialog over the harness page, and the focus on `focus` (a selector), or on the preview. The test window is tall, so More settings opens and the pane is cut short until it overflows.
  async function open_print(id, focus = "#printer-picker") {
    await home(id);
    on_teardown(close_dialogs);
    await chrome(`(async () => { const w = ${W}; w.focus(); w.PrintUtils.startPrintWindow(w.gBrowser.selectedBrowser.browsingContext); })()`);
    await poll_until("the print settings to load", () => in_print(`({ deep }) => !!deep("#printer-picker")`), { timeout_ms: 10000 });
    await poll_until("the preview to render its sheets", () => in_print(`({ preview }) => Number(preview?.getAttribute("sheet-count")) > 1`), { timeout_ms: 10000 });
    await in_print(`({ deep, preview }) => {
      deep("#more-settings").open = true;
      deep(".body-container").style.maxHeight = "200px";
      deep("#percent-scale-choice").click();
      if (${JSON.stringify(focus)} === "preview") preview.focus();
      else deep(${JSON.stringify(focus)}).focus();
      return true;
    }`);
    await sleep(300);
  }

  const pane = () => in_print(`({ deep }) => { const box = deep(".body-container"); return { top: box.scrollTop, max: box.scrollHeight - box.clientHeight }; }`);
  const printer = () => in_print(`({ deep }) => deep("#printer-picker").value`);

  await setup("turn the module on", async () => {
    await steps.turn_on_module();
  });

  await run_case("with the preview focused ;c and f label the settings and the preview and not the window behind, Escape leaves the focus on the preview, and picks move the focus to the settings and back", async () => {
    await open_print("pd_preview_hints", "preview");
    on_teardown(async () => {
      if ((await layers()) > 0) await press_keys("-k", "Escape");
    });
    const focus_at = () => in_print(`({ doc, preview }) => { const at = Services.focus.focusedElement; return at === preview ? "preview" : at?.ownerDocument === doc ? at.id : "elsewhere"; }`);
    // Each label's text and where its corner sits: "settings" or "preview" by the box that holds it, else "behind", and the label of the printer drop-down and of the preview by the nearest corner.
    const read_labels = () =>
      in_print(`({ w, deep, frame, preview }) => {
        const nodes = [...w.document.querySelectorAll(".desertfox-chrome-hints")].flatMap((host) => [...host.openOrClosedShadowRoot.querySelectorAll(".desertfox-hint")]);
        const labels = nodes.map((node) => { const { left, top } = node.getBoundingClientRect(); return { text: node.textContent, left, top }; });
        const holds = (box, { left, top }) => left >= box.left - 2 && left <= box.right + 2 && top >= box.top - 2 && top <= box.bottom + 2;
        const settings_box = frame.getBoundingClientRect();
        const preview_box = preview.getBoundingClientRect();
        const place = (label) => (holds(settings_box, label) ? "settings" : holds(preview_box, label) ? "preview" : "behind");
        const nearest = (left, top) => labels.toSorted((a, b) => Math.hypot(a.left - left, a.top - top) - Math.hypot(b.left - left, b.top - top))[0]?.text;
        const picker = deep("#printer-picker").getBoundingClientRect();
        return { places: labels.map(place), picker: nearest(settings_box.left + frame.clientLeft + picker.left, settings_box.top + frame.clientTop + picker.top), preview: nearest(preview_box.left, preview_box.top) };
      }`);
    const start = async (what, keys = [";", "c"]) => {
      await press_keys(...keys);
      await poll_until(`${what}: the labels to show`, async () => (await read_labels()).places.length > 0, { timeout_ms: 4000 });
      // Only keys typed once the labels have shown a while count for a pick in a dialog.
      await sleep(450);
      return read_labels();
    };
    const pick = async (what, label, focused) => {
      await press_keys(...label.split(""));
      await poll_until(`${what} to move the focus to ${focused}`, async () => (await focus_at()) === focused, { timeout_ms: 4000 });
      await poll_until(`${what}: the labels to go`, async () => (await layers()) === 0, { timeout_ms: 3000 });
    };

    for (const keys of [[";", "c"], ["f"]]) {
      const typed = keys.join("");
      const shown = await start(`${typed} in the preview`, keys);
      expect(!shown.places.includes("behind"), `${typed} in the preview labelled the window behind: ${JSON.stringify(shown)}`);
      expect(shown.places.includes("settings") && shown.places.includes("preview"), `${typed} in the preview left the settings or the preview bare: ${JSON.stringify(shown)}`);
      await press_keys("-k", "Escape");
      await poll_until(`${typed}: Escape to end the labels`, async () => (await layers()) === 0, { timeout_ms: 3000 });
      expect((await focus_at()) === "preview", `${typed}: Escape moved the focus off the preview`);
      expect(await dialog_open(), `${typed}: Escape closed the dialog`);

      await pick(`${typed}: the pick of the printer drop-down`, (await start(`${typed} again`, keys)).picker, "printer-picker");
      await start(`${typed} before a reload`, keys);
      await press_keys("r");
      await poll_until(`${typed}: r to read the dialog again`, async () => (await steps.session_value("desertfox_chrome_hints"))?.read === 1, { timeout_ms: 3000 });
      await sleep(450);
      await pick(`${typed}: the pick of the printer drop-down after r`, (await read_labels()).picker, "printer-picker");

      await pick(`${typed}: the pick of the preview`, (await start(`${typed} in the settings`, keys)).preview, "preview");
    }
    expect(await dialog_open(), "a pick closed the dialog");
  });

  await run_case("with the preview focused G, gg and Ctrl+D scroll it, Firefox's page count follows, and the tab under the dialog stays put", async () => {
    await open_print("pd_preview", "preview");
    const tab_scroll = await page_scroll();
    const pages = () => in_print(`({ preview }) => ({ current: Number(preview.getAttribute("current-page")), count: Number(preview.getAttribute("sheet-count")) })`);
    expect(await in_print(`({ w, preview }) => w.document.commandDispatcher.focusedElement === preview`), "the preview did not take the focus");
    await press_keys("G");
    await poll_until("G to show the last sheet", async () => {
      const { current, count } = await pages();
      return current === count;
    }, { timeout_ms: 5000 });
    await press_keys("g", "g");
    await poll_until("gg to show the first sheet", async () => (await pages()).current === 1, { timeout_ms: 5000 });
    await press_keys(...CTRL("d"));
    await press_keys(...CTRL("d"));
    await poll_until("two Ctrl+D (one page) to show the second sheet", async () => (await pages()).current === 2, { timeout_ms: 5000 });
    expect(await dialog_open(), "a preview key closed the dialog");
    expect((await page_scroll()) === tab_scroll, "a preview key scrolled the tab under the dialog");
  });

  await run_case("]], [[ and a count move the sheets from the settings, the preview and after a number field, with the focus, the settings and the tab left as they were", async () => {
    const sheets = () => in_print(`({ preview }) => ({ current: Number(preview.getAttribute("current-page")), count: Number(preview.getAttribute("sheet-count")) })`);
    const move_to = (keys, wanted) => press_keys(...keys).then(() => poll_until(`${keys.join("")} to show sheet ${wanted}`, async () => (await sheets()).current === wanted, { timeout_ms: 5000 }));
    // The scale choice of `open_print` reaches the preview only after Firefox's input delay of 500 ms, and that render goes back to sheet 1.
    async function open_rendered(id, focus) {
      await open_print(id, focus);
      await sleep(1200);
      await poll_until("the preview to finish its render", () => in_print(`({ preview }) => !preview.parentElement.hasAttribute("rendering")`), { timeout_ms: 5000 });
    }
    for (const focus of ["#printer-picker", "preview"]) {
      await open_rendered("pd_sheets", focus);
      const tab_scroll = await page_scroll();
      const [value, top, { count }] = [await printer(), (await pane()).top, await sheets()];
      expect(count >= 4, `the test page has only ${count} sheets`);
      await move_to(["]", "]"], 2);
      await move_to(["2", "]", "]"], 4);
      await move_to(["[", "["], 3);
      await move_to(["9", "9", "]", "]"], count);
      await move_to(["9", "9", "[", "["], 1);
      const kept = focus === "preview" ? `({ w, preview }) => w.document.commandDispatcher.focusedElement === preview` : `({ doc }) => doc.activeElement?.id === "printer-picker"`;
      expect(await in_print(kept), `${focus}: a sheet key moved the focus`);
      expect((await printer()) === value && (await pane()).top === top, `${focus}: a sheet key changed the settings`);
      expect((await page_scroll()) === tab_scroll, `${focus}: a sheet key scrolled the tab under the dialog`);
      expect(await dialog_open(), `${focus}: a sheet key closed the dialog`);
      await close_dialogs();
      await poll_until("the dialog to close", async () => !(await dialog_open()), { timeout_ms: 5000 });
    }
    await open_rendered("pd_sheets_field", "#percent-scale");
    await poll_until("the number field to take the focus", () => in_print(`({ doc }) => doc.activeElement?.id === "percent-scale"`), { timeout_ms: 3000 });
    const field = () => in_print(`({ deep }) => { const { value, validity } = deep("#percent-scale"); return { value, bad: validity.badInput }; }`).then((state) => JSON.stringify(state));
    const before = await field();
    // The field takes any character but a space, and a number field with text that is no number reads as empty.
    const typed = JSON.stringify({ value: "", bad: true });
    await press_keys("]", "]");
    await sleep(800);
    const in_field = await field();
    expect(in_field === typed, `]] did not stay typed in the number field: ${before} before, ${in_field} after`);
    expect((await sheets()).current === 1, "]] in a number field moved the sheets");
    await press_keys("-k", "Escape");
    await poll_until("Escape to leave the field", () => in_print(`({ doc }) => doc.activeElement?.id !== "percent-scale"`), { timeout_ms: 3000 });
    const left = await field();
    expect(left === typed, `Escape changed the number field: ${in_field} before, ${left} after`);
    await move_to(["]", "]"], 2);
    const moved = await field();
    expect(moved === left, `]] after a number field changed its value: ${left} before, ${moved} after`);
  });
}
