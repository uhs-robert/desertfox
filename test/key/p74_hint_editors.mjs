// Hints and `gi` on a code editor that types through a hidden input: Monaco, Ace and CodeMirror 5. The label sits on the editor, and a pick focuses the hidden input, so a typed letter lands in the editor. Stand-ins with the real hidden-input CSS: editor_hint_pages.mjs.

export const areas = ["hints", "keys"];

// LAYERS.hints in src/shared/layers.ts, which the test cannot import.
const HINTS_LAYER = 2147483647 - 4;
const KINDS = ["monaco", "ace", "cm5"];

export async function run_cases({ run_case, open_page, press_keys, in_active_tab, in_background, poll_until, hint_label_count, expect }) {
  const labels = () =>
    in_background(`(async () => { const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true }); return browser.tabs.executeScript(tab.id, { code: ${JSON.stringify(`(() => { const host = [...document.documentElement.children].find((child) => child.getAttribute("data-desertfox-layer") === "${HINTS_LAYER}"); return [...(host?.openOrClosedShadowRoot?.querySelectorAll(".desertfox-hint") ?? [])].map((node) => ({ text: node.textContent, left: node.getBoundingClientRect().left, top: node.getBoundingClientRect().top })); })()`)} }); })()`).then((result) => result?.[0] ?? []);
  const wait_labels = (count, what) => poll_until(what, async () => (await hint_label_count()) === count);
  const wait_labels_at_least = (count, what) => poll_until(what, async () => (await hint_label_count()) >= count);
  const focused = () => in_active_tab(`document.body.dataset.focused ?? ""`);
  const typed = () => in_active_tab(`document.body.dataset.typed ?? ""`);
  const open = (id) => open_page("editor", id, { new_tab: true });
  const rect_of = (selector) => in_active_tab(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: r.left, top: r.top }; })()`);

  await run_case("ace: the autocomplete popup is an editor of its own and takes no label as one", async () => {
    await open("hint_ace_popup");
    await press_keys("f");
    await wait_labels(1, "the label of the editor alone");
    await press_keys("-k", "Escape");
  });

  for (const kind of KINDS) {
    await run_case(`${kind}: f labels the editor once, on its box, and the pick focuses the hidden input so a typed letter lands in it`, async () => {
      await open(`hint_${kind}`);
      await press_keys("f");
      await wait_labels(1, "the label of the editor");
      const [label] = await labels();
      const root = await rect_of("#root1");
      expect(Math.abs(label.left - root.left) < 40 && Math.abs(label.top - root.top) < 40, `the label sits at ${label.left},${label.top}, away from the editor at ${root.left},${root.top}`);
      await press_keys(label.text);
      await poll_until("the focus on the hidden input", async () => (await focused()) === "input1");
      await press_keys("x");
      await poll_until("the typed letter in the editor", async () => (await typed()) === "x");
    });

    await run_case(`${kind}: a read-only editor gets its label too`, async () => {
      await open(`hint_${kind}_readonly`);
      await press_keys("f");
      await wait_labels(1, "the label of the read-only editor");
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: the find box keeps a label of its own, so the editor shows two`, async () => {
      await open(`hint_${kind}_find`);
      await press_keys("f");
      await wait_labels(2, "the labels of the editor and its find box");
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: two editors get one label each`, async () => {
      await open(`hint_${kind}_two`);
      await press_keys("f");
      await wait_labels(2, "one label for each of two editors");
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: an editor scrolled half out of view still gets its label`, async () => {
      await open(`hint_${kind}_half`);
      await press_keys("f");
      await wait_labels(1, "the label of the half shown editor");
      // The top half of the editor is above the view, so the label sits at the top of the view, inside the shown part and not off screen.
      const [label] = await labels();
      const root = await rect_of("#root1");
      expect(label.top >= 0 && label.top < root.top + 100 && Math.abs(label.left - root.left) < 40, `the label sits at ${label.left},${label.top} for an editor at ${root.left},${root.top}`);
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: an editor that a dialog covers gets no label, and the dialog's button does`, async () => {
      await open(`hint_${kind}_dialog`);
      await press_keys("f");
      await wait_labels(1, "only the button of the dialog");
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: the every filter puts one label on the editor, not one for the box and one for the input`, async () => {
      await open(`hint_${kind}`);
      await press_keys(";a");
      await wait_labels_at_least(2, "the every labels");
      // The editor root and its input would both put a label at the top-left corner of the editor, the corner of the page, so it holds one.
      const shown = await labels();
      const corner = shown.filter((label) => label.left === Math.min(...shown.map((other) => other.left)) && label.top === Math.min(...shown.map((other) => other.top)));
      expect(corner.length === 1, `${corner.length} labels sit on the corner of the editor`);
      await press_keys("-k", "Escape");
    });

    await run_case(`${kind}: a delete pick removes the editor, not only its hidden input`, async () => {
      await open(`hint_${kind}`);
      await press_keys(";x", "i");
      await wait_labels(1, "the label of the editor");
      const [label] = await labels();
      await press_keys(label.text);
      await poll_until("the editor gone", async () => (await in_active_tab(`document.getElementById("root1") === null`)) === true);
    });

    await run_case(`${kind}: a hover pick reaches the editor, not its hidden input`, async () => {
      await open(`hint_${kind}`);
      await press_keys(";h", "i");
      await wait_labels(1, "the label of the editor");
      const [label] = await labels();
      await press_keys(label.text);
      await poll_until("the hover on the editor", async () => (await in_active_tab(`document.body.dataset.hover ?? ""`)) === "root1");
    });

    await run_case(`${kind}: gi focuses an editor alone, an editor before a field, and the field before an editor`, async () => {
      await open(`hint_${kind}`);
      await press_keys("g", "i");
      await poll_until("gi on the lone editor", async () => (await focused()) === "input1");
      await open(`hint_${kind}_after`);
      await press_keys("g", "i");
      await poll_until("gi on the editor before a field", async () => (await focused()) === "input1");
      await open(`hint_${kind}_before`);
      await press_keys("g", "i");
      await poll_until("gi on the field before an editor", async () => (await in_active_tab(`document.activeElement?.id ?? ""`)) === "side");
    });
  }
}
