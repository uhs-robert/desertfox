// The vim cases that the panel, popup and tab page of another add-on share (p59_addon_panel, p59_addon_popup, p59_addon_tab_pages). Each piece says how to run code in its surface, read its mode and keep its focus, and these cases press the keys.
import { evaluate_in_background } from "./rdp.mjs";

const EXTENSION_ID = "desertfox@uhs-robert";
const ADDON_REGISTERS_KEY = "desertfox_addon_unnamed_registers";
const SHARED_REGISTER_KEY = "desertfox_unnamed_register";
export const FIELD_KINDS = [
  { id: "ta", name: "text area", text: "alpha beta gamma" },
  { id: "field", name: "text box", text: "alpha beta gamma" },
  { id: "ce", name: "rich text box", text: "alpha beta gamma" },
];
export const HIDDEN_CARET = "rgba(0, 0, 0, 0)";
const CTRL_R = ["-M", "ctrl", "r", "-m", "ctrl"];
const ALT_N = ["-M", "alt", "n", "-m", "alt"];
const CTRL_V = ["-M", "ctrl", "v", "-m", "ctrl"];

const focus_code = (id, text) => `(win) => {
  const box = win.document.getElementById(${JSON.stringify(id)});
  if (box.isContentEditable && box.localName === "div") box.textContent = ${JSON.stringify(text)}; else box.value = ${JSON.stringify(text)};
  box.focus();
  if (box.setSelectionRange) box.setSelectionRange(0, 0);
  else { const range = win.document.createRange(); range.setStart(box.firstChild, 0); range.collapse(true); const selection = win.getSelection(); selection.removeAllRanges(); selection.addRange(range); }
  delete win.document.documentElement.dataset.keys;
  return win.document.activeElement?.id;
}`;
const text_code = (id) => `(win) => { const box = win.document.getElementById(${JSON.stringify(id)}); return (box.isContentEditable && box.localName === "div" ? box.innerText : box.value).replaceAll("\\u00a0", " "); }`;

// `surface`: `in_page(code)` runs code in the surface's document, `mode_is(name)` waits for the mode the bar shows (the name of a state entry, as `vim_insert`), `is_open()` says whether it is still there, `refocus()` gives the focus back to it, `after_escape_leaves(what)` checks what a last Escape does.
export function vim_steps(context, surface) {
  const { expect, poll_until, press_keys, sleep } = context;
  const text_of = async (id) => (await surface.in_page(text_code(id))).replace(/\n+$/, "");
  const text_is = async (id, expected, after) => {
    await poll_until(`the ${id} to hold ${JSON.stringify(expected)} after ${after}`, async () => (await text_of(id)) === expected, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${JSON.stringify(await text_of(id))}, the mode is ${await surface.mode_text?.()}`);
    });
  };
  const open_still = async (what) => {
    await sleep(300);
    expect(await surface.is_open(), `${what} closed the surface`);
  };
  const focus_field = async (id, text) => {
    await surface.refocus();
    expect((await surface.in_page(focus_code(id, text))) === id, `the ${id} did not take the focus`);
  };
  const addon_registers = async () =>
    JSON.parse(await evaluate_in_background(context.rdp, EXTENSION_ID, `(async () => { const stored = await browser.storage.session.get(["${ADDON_REGISTERS_KEY}", "${SHARED_REGISTER_KEY}"]); return JSON.stringify(stored); })()`));

  // Escape in the mode and in its insert, then the keys of an edit, an undo and a redo.
  async function edit_in(kind) {
    const { id, text } = kind;
    await focus_field(id, text);
    await press_keys(...ALT_N);
    await surface.mode_is("vim");
    await press_keys("d", "w");
    await text_is(id, "beta gamma", `dw in the ${kind.name}`);
    await press_keys("x");
    await text_is(id, "eta gamma", `x in the ${kind.name}`);
    await press_keys("i");
    await surface.mode_is("vim_insert");
    await press_keys("Z");
    await text_is(id, "Zeta gamma", `i and Z in the ${kind.name}`);
    await press_keys("-k", "Escape");
    await surface.mode_is("vim");
    await open_still(`the Escape out of the insert of the ${kind.name}`);
    await press_keys("u");
    await text_is(id, "eta gamma", `u in the ${kind.name}`);
    await press_keys(...CTRL_R);
    await text_is(id, "Zeta gamma", `<C-r> in the ${kind.name}`);
    await press_keys("0", "v", "e");
    await surface.mode_is("vim_visual");
    await press_keys("d");
    await surface.mode_is("vim");
    await text_is(id, " gamma", `v e d in the ${kind.name}`);
    await press_keys("u");
    await text_is(id, "Zeta gamma", `u after the visual delete in the ${kind.name}`);
  }

  // The text of the surface's own register: what `yy` took, `p` puts, and nothing outside the add-on reads.
  async function yank_and_put_in(kind, origin) {
    const { id } = kind;
    await press_keys("y", "y");
    await poll_until("the yank to reach the add-on's register", async () => (await addon_registers())[ADDON_REGISTERS_KEY]?.[origin]?.text === "Zeta gamma", { timeout_ms: 4000 });
    const kept = await addon_registers();
    expect(JSON.stringify(kept[ADDON_REGISTERS_KEY]?.[origin]?.text) === JSON.stringify("Zeta gamma"), `the add-on's register holds ${JSON.stringify(kept)}`);
    expect(kept[SHARED_REGISTER_KEY]?.text !== "Zeta gamma", "the shared register took the text");
    expect(Object.keys(kept[ADDON_REGISTERS_KEY] ?? {}).length === 1, `the map holds ${Object.keys(kept[ADDON_REGISTERS_KEY] ?? {})}`);
    await press_keys("p");
    const expected = id === "field" ? /Zeta gamma.*Zeta gamma|Zeta gamma Zeta gamma/s : /^Zeta gamma\s*\n\s*Zeta gamma$/;
    await poll_until(`p to put the yank in the ${kind.name}`, async () => expected.test(await text_of(id)), { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it holds ${JSON.stringify(await text_of(id))}`);
    });
  }

  // x, the dot, undo and redo; then cw with typing, undo and redo.
  async function repeat_and_change_in(kind) {
    const { id, text } = kind;
    await focus_field(id, text);
    await press_keys(...ALT_N);
    await surface.mode_is("vim");
    await press_keys("x");
    await text_is(id, "lpha beta gamma", `x in the ${kind.name}`);
    await press_keys(".");
    await text_is(id, "pha beta gamma", `. in the ${kind.name}`);
    await press_keys("u");
    await text_is(id, "lpha beta gamma", `u after the dot in the ${kind.name}`);
    await press_keys(...CTRL_R);
    await text_is(id, "pha beta gamma", `<C-r> after the dot in the ${kind.name}`);
    await press_keys("-k", "Escape");
    await surface.after_leaving_mode?.(kind);
    await focus_field(id, text);
    await press_keys(...ALT_N);
    await surface.mode_is("vim");
    await press_keys("c", "w");
    await surface.mode_is("vim_insert");
    await press_keys("X");
    await text_is(id, "X beta gamma", `cw and X in the ${kind.name}`);
    await press_keys("-k", "Escape");
    await surface.mode_is("vim");
    await press_keys("u");
    await text_is(id, text, `u after cw in the ${kind.name}`);
    await press_keys(...CTRL_R);
    await text_is(id, "X beta gamma", `<C-r> after cw in the ${kind.name}`);
  }

  // The label of every part of a session, each ended by Escape back to VIM [N].
  async function labels_in(kind) {
    await focus_field(kind.id, kind.text);
    await press_keys(...ALT_N);
    await surface.mode_is("vim");
    for (const [keys, mode] of [[["i"], "vim_insert"], [["v"], "vim_visual"], [["V"], "vim_visual_line"], [CTRL_V, "vim_visual_block"], [["R"], "vim_replace"]]) {
      await press_keys(...keys);
      await surface.mode_is(mode);
      await press_keys("-k", "Escape");
      await surface.mode_is("vim");
      await open_still(`the Escape out of ${mode}`);
    }
  }

  // The browser's caret in the email field: hidden while vim mode draws its own there, and back once the mode ends. A module of level 24 hides it with its own user sheet.
  const caret_color = () => surface.in_page(`(win) => win.getComputedStyle(win.document.getElementById("em")).caretColor`);
  async function field_caret_in() {
    await surface.refocus();
    expect((await surface.in_page(`(win) => { const box = win.document.getElementById("em"); box.value = "fox@example.org"; box.focus(); return win.document.activeElement?.id; }`)) === "em", "the email field did not take the focus");
    const shown = await caret_color();
    expect(shown !== HIDDEN_CARET, `the email field's caret is hidden before vim mode: ${shown}`);
    await press_keys(...ALT_N);
    await surface.mode_is("vim");
    await poll_until("vim mode to hide the browser's caret in the email field", async () => (await caret_color()) === HIDDEN_CARET, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it is ${await caret_color()}`);
    });
    // A fresh field has the mode's caret at its end.
    await press_keys("0", "x");
    await poll_until("x to edit the email field", async () => (await surface.in_page(`(win) => win.document.getElementById("em").value`)) === "ox@example.org", { timeout_ms: 4000 });
    await press_keys("-k", "Escape");
    await surface.mode_is("normal");
    await poll_until("the browser's caret to come back once vim mode ends", async () => (await caret_color()) === shown, { timeout_ms: 4000 }).catch(async (error) => {
      throw new Error(`${error.message}: it is ${await caret_color()}, it was ${shown}`);
    });
  }

  const set_shared_register = (text) =>
    evaluate_in_background(context.rdp, EXTENSION_ID, `browser.storage.session.set({ ${SHARED_REGISTER_KEY}: ${JSON.stringify({ text, linewise: false })}, ${ADDON_REGISTERS_KEY}: {} }).then(() => true)`);
  const mode_is = (mode) => surface.mode_is(mode);

  return { field_caret_in, mode_is, set_shared_register, text_of, text_is, open_still, focus_field, edit_in, yank_and_put_in, repeat_and_change_in, labels_in, addon_registers, ALT_N, CTRL_R };
}
