// The sidebar panel of another add-on in the status bar: while its <browser> holds the focus the bar shows the panel's own mode and keys from its entry in the state, and the tab's again once the focus leaves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_STATE_SURFACES } from "../../src/shared/browser_module_protocol.ts";
import { source_of } from "./fake_firefox.ts";
import { BAR_CONFIG, create_bar_fixture, STATUSBAR_FILE } from "./statusbar_window.ts";

const PANEL_ID = 900;
const TAB = { mode: "normal", live: true, pending: ["d"], site: "SHEETS", recording: "q" };
const state_with = (surfaces: unknown) => ({ v: 1, enabled: true, keys: [], tabs: { "1": TAB }, bar: BAR_CONFIG, surfaces });

function started() {
  const fixture = create_bar_fixture();
  fixture.firefox.start_extension({ private_access: true });
  fixture.load();
  // The panel's own <browser>, as `commandDispatcher.focusedElement` gives it. Its page is never read.
  const panel = { localName: "browser", id: "webext-panels-browser", browserId: PANEL_ID };
  const focus = (element: unknown) => {
    (fixture.win.document as { commandDispatcher: { focusedElement: unknown } }).commandDispatcher.focusedElement = element;
    fixture.window.fire("focusin");
    fixture.run_frames();
  };
  const show = (surfaces: unknown) => {
    fixture.firefox.write_state(state_with(surfaces));
    fixture.run_frames();
  };
  return { fixture, panel, focus, show, page: fixture.tabs[0]!.browser };
}

test("the focused panel shows its mode and keys, the tab's recording stays and its site label does not, and the page's focus brings the tab back", () => {
  const { fixture, panel, focus, show, page } = started();
  show({ [PANEL_ID]: { mode: "insert", pending: ["g"], count: 3 } });
  focus(page);
  assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"]);
  focus(panel);
  assert.deepEqual(fixture.widgets("left"), ["INSERT", "3g", "recording @q"]);
  show({ [PANEL_ID]: { mode: "normal" } });
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "recording @q"]);
  focus(page);
  assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"]);
});

test("only the entry of the focused browser counts: another panel's, a state past the cap, a bad entry or an id that is no number show the tab", () => {
  const { fixture, panel, focus, show } = started();
  focus(panel);
  for (const surfaces of [{ 901: { mode: "insert" } }, Object.fromEntries(Array.from({ length: MAX_STATE_SURFACES + 1 }, (_, index) => [String(PANEL_ID + index), { mode: "insert" }])), { [PANEL_ID]: "insert" }, ["insert"]]) {
    show(surfaces);
    assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"], JSON.stringify(surfaces).slice(0, 60));
  }
  // A field of the wrong shape draws as the bar's own default, never as text of the entry.
  show({ [PANEL_ID]: { mode: "<b>", pending: ["x".repeat(40)], site: "PANEL SITE", toast: { id: 1, text: "from the panel", kind: "info", until: Date.now() + 5000 } } });
  assert.deepEqual(fixture.widgets("left"), ["NORMAL", "x".repeat(16), "recording @q"]);
  focus({ localName: "browser", browserId: "900" });
  assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"]);
});

test("the bar's copy of the cap on panel entries equals the protocol's", () => {
  assert.match(source_of(STATUSBAR_FILE), new RegExp(`const MAX_STATE_SURFACES = ${MAX_STATE_SURFACES};`));
});

test("a vim session in a sidebar search box shows its mode, keys and note while the focus is in that sidebar's page", () => {
  const { fixture, focus, show, page } = started();
  const panel_doc = {};
  const attributes = new Map<string, string>();
  (fixture.win as unknown as { SidebarController: unknown }).SidebarController = { browser: { contentDocument: panel_doc, getAttribute: (name: string) => attributes.get(name) ?? null } };
  show(undefined);
  const box = { localName: "input", ownerDocument: panel_doc };
  attributes.set("desertfox-vim-field", JSON.stringify({ mode: "vim_visual", pending: ["d", "i"] }));
  focus(box);
  assert.deepEqual(fixture.widgets("left").slice(0, 2), ["VIM [V]", "di"]);
  attributes.set("desertfox-vim-field", JSON.stringify({ mode: "vim", pending: [], toast: { id: 2, text: "Nothing to undo", kind: "error", until: Date.now() + 5000 } }));
  fixture.window.fire("focusin");
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left").slice(0, 2), ["VIM [N]", "Nothing to undo"]);
  focus(page);
  assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"]);
  focus(box);
  attributes.set("desertfox-vim-field", "{not json");
  fixture.window.fire("focusin");
  fixture.run_frames();
  assert.deepEqual(fixture.widgets("left"), ["SHEETS", "d", "recording @q"], "a bad mark shows the tab");
});
