import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSER_MODULE_PROTOCOL_VERSION, MAX_ZOOM_TIMES, ZOOM_NOT_PDF, ZOOM_NOT_SELECTED } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-zoom.js";
const VIEWER = "resource://pdf.js/web/viewer.html";
type Reply = { ok: boolean; error?: string };

// Tab a is selected and tab b is not. Both show the PDF viewer until a test changes their principal.
function world({ private_window = false } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension({ private_access: false });
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} });
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  const sent: unknown[][] = [];
  for (const [name, tab] of [["a", a], ["other", b]] as const) {
    Object.assign(tab.browser as object, { sendMessageToActor: (message: string, data: unknown, actor: string) => sent.push([name, message, JSON.stringify(data), actor]) });
  }
  Object.assign(window.win, {
    FullZoom: {
      reset: () => assert.fail("reset drops the saved zoom of the host"),
    },
  });
  window.load();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false, ownerGlobal: { closed: false } });
  const show = (tab: { browser: unknown }, spec: string) => void Object.assign(tab.browser as object, { contentPrincipal: { spec } });
  show(a, VIEWER);
  show(b, VIEWER);
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const tracker = (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("resource://gre/modules/ExtensionParent.sys.mjs").ExtensionParent.apiManager.global.tabTracker;
  const ids = { a: tracker.getId(a.tab), b: tracker.getId(b.tab) };
  let next_id = 0;
  async function ask(args: Record<string, unknown>): Promise<Reply> {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "zoom.apply", args, sent_at: Date.now() }]);
    for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve));
    const reply = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as (Reply & { reply_to: string })[]).find((each) => each.reply_to === id);
    assert.ok(reply, "no reply");
    return { ok: reply.ok, ...(reply.error === undefined ? {} : { error: reply.error }) };
  }
  return { firefox, a, ids, ask, show, sent };
}

test("each step sends its one fixed message to the selected tab's PDF viewer, as often as asked", async () => {
  const { ids, ask, sent } = world();
  assert.deepEqual(await ask({ tab_id: ids.a, step: "in", times: 3 }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, step: "out", times: 1 }), { ok: true });
  assert.deepEqual(await ask({ tab_id: ids.a, step: "reset", times: 1 }), { ok: true });
  assert.deepEqual(sent, [["a", "PDFJS:ZoomIn", "{}", "PdfJs"], ["a", "PDFJS:ZoomIn", "{}", "PdfJs"], ["a", "PDFJS:ZoomIn", "{}", "PdfJs"], ["a", "PDFJS:ZoomOut", "{}", "PdfJs"], ["a", "PDFJS:ZoomReset", "{}", "PdfJs"]]);
});

test("a step off the list or a count past the cap reaches no page", async () => {
  const { ids, ask, sent } = world();
  for (const args of [{ step: "PDFJS:Save", times: 1 }, { step: "constructor", times: 1 }, { step: "in", times: MAX_ZOOM_TIMES + 1 }, { step: "in", times: 0 }, { step: "in", times: 1.5 }, { step: "in" }]) {
    assert.equal((await ask({ tab_id: ids.a, ...args })).ok, false, JSON.stringify(args));
  }
  assert.deepEqual(sent, []);
});

test("a page that is not the PDF viewer is refused with the error the extension knows, selected or not", async () => {
  const { a, ids, ask, show, sent } = world();
  for (const spec of ["https://example.com/a.pdf", "resource://pdf.js/web/viewer.html?x", "resource://pdf.js/"]) {
    show(a, spec);
    assert.deepEqual(await ask({ tab_id: ids.a, step: "in", times: 1 }), { ok: false, error: ZOOM_NOT_PDF }, spec);
  }
  assert.deepEqual(sent, []);
});

test("a PDF in a tab that is not selected, a tab that is gone and a window the module may not act in are refused", async () => {
  const { ids, ask, sent } = world();
  assert.deepEqual(await ask({ tab_id: ids.b, step: "in", times: 1 }), { ok: false, error: ZOOM_NOT_SELECTED });
  assert.deepEqual(await ask({ tab_id: 9999, step: "in", times: 1 }), { ok: false, error: "The tab that asked is gone" });
  assert.deepEqual(sent, []);
  const hidden = world({ private_window: true });
  assert.deepEqual(await hidden.ask({ tab_id: hidden.ids.a, step: "in", times: 1 }), { ok: false, error: "The browser module may not act in this window" });
  assert.deepEqual(hidden.sent, []);
});

test("a Firefox without the zoom functions gives a failed reply and leaves the module on", async () => {
  const { firefox, a, ids, ask } = world();
  Object.assign(a.browser as object, { contentPrincipal: undefined });
  assert.equal((await ask({ tab_id: ids.a, step: "in", times: 1 })).ok, false);
  assert.equal((firefox.hello() as { v?: number }).v, BROWSER_MODULE_PROTOCOL_VERSION);
});
