import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { bundles } from "../../src/content/bundles.ts";
import { mode_escape } from "../../src/content/handlers/mode.ts";
import { page_mode } from "../../src/content/page_mode.ts";
import { site_mode } from "../../src/content/site_mode.ts";

class FakeElement {
  blur() {
    page_state.activeElement = body;
  }
}
const body = new FakeElement();
const page_state: { activeElement: unknown; body: unknown } = { activeElement: body, body };
const runtime = { in_panel: undefined as boolean | undefined, in_sidebar: undefined as boolean | undefined, sendMessage: async (message: unknown) => void sent.push(message) };
const sent: unknown[] = [];
// `window.frameElement` is null in a top frame, which never hands its focus off.
Object.assign(globalThis, { document: page_state, HTMLElement: FakeElement, window: { frameElement: null }, browser: { runtime } });

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const LEAVE = { type: "run", invocations: [{ id: "pane.focus", args: { region: "page" } }], mode: "normal" };

beforeEach(() => {
  sent.length = 0;
  Object.assign(page_state, { activeElement: body });
  runtime.in_panel = undefined;
  runtime.in_sidebar = undefined;
  page_mode.key_ended_ = false;
});

test("Escape with no hints bundle loaded asks nothing and does not throw", () => {
  assert.equal(bundles.has_handler_("hint.unhover"), false);
  assert.doesNotThrow(() => mode_escape.run({}, false));
});

test("Escape in a panel of another add-on with nothing to end leaves the panel, and on any other page it sends nothing", async () => {
  mode_escape.run({}, false);
  await settle();
  assert.deepEqual(sent, []);
  runtime.in_sidebar = true;
  mode_escape.run({}, false);
  await settle();
  assert.deepEqual(sent, [LEAVE]);
});

test("Escape in a popup of another add-on with nothing to end sends nothing, as the module closes the popup", async () => {
  runtime.in_panel = true;
  runtime.in_sidebar = false;
  mode_escape.run({}, false);
  await settle();
  assert.deepEqual(sent, []);
});

test("Escape in a panel that ends something stays there: a held key, a half-typed sequence, a mode, a site mode, a focused element, and the next one leaves", async () => {
  runtime.in_sidebar = true;
  site_mode.modes_ = { play: { label: "PLAY", tree: {} } } as never;
  const ends: [string, () => void, boolean][] = [
    ["a held Escape", () => undefined, true],
    ["a half-typed sequence", () => (page_mode.key_ended_ = true), false],
    ["insert mode", () => page_mode.set_mode_("insert"), false],
    ["ignore mode", () => page_mode.set_mode_("ignore"), false],
    ["a site mode", () => site_mode.set_("play"), false],
    ["a focused button", () => (page_state.activeElement = new FakeElement()), false],
  ];
  for (const [what, start, repeat] of ends) {
    sent.length = 0;
    start();
    mode_escape.run({}, repeat);
    await settle();
    assert.deepEqual(sent.filter((message) => (message as { type: string }).type === "run"), [], what);
    page_mode.key_ended_ = false;
    page_mode.set_mode_("normal");
    mode_escape.run({}, false);
    await settle();
    assert.deepEqual(sent.filter((message) => (message as { type: string }).type === "run"), [LEAVE], `${what}: the next one`);
  }
});

test("Escape asks the loaded bundles to clear the hover and the highlights, and one that cleared something keeps the panel's focus", async () => {
  const cleared: string[] = [];
  let found = true;
  bundles.api.register_handler_("hint.unhover", () => void cleared.push("unhover"));
  bundles.api.register_handler_("find.clear", () => (cleared.push("clear"), found ? { ok: true, cancelled: true } : { ok: true }));
  runtime.in_sidebar = true;
  mode_escape.run({}, false);
  await settle();
  assert.deepEqual(cleared.sort(), ["clear", "unhover"]);
  assert.deepEqual(sent, []);
  found = false;
  mode_escape.run({}, false);
  await settle();
  assert.deepEqual(sent, [LEAVE]);
});
