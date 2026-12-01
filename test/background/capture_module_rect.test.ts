// The full-page rect from the browser module: when it is asked, what old modules and bad replies give, and a page that leaves before or during the capture.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { NEEDS_MODULE } from "../../src/background/browser_module_call.ts";
import type { CallResult } from "../../src/background/browser_module_call.ts";
import { run_capture } from "../../src/background/capture_actions.ts";
import type { CaptureDeps, CaptureTab } from "../../src/background/capture_actions.ts";
import { read_page_rect } from "../../src/background/capture_browser.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";

const png_url = (width: number, height: number): string => {
  const view = new DataView(new ArrayBuffer(24));
  [0x89, 0x50, 0x4e, 0x47].forEach((byte, index) => view.setUint8(index, byte));
  view.setUint32(16, width);
  view.setUint32(20, height);
  return `data:image/png;base64,${Buffer.from(view.buffer).toString("base64")}`;
};

const TAB: CaptureTab = { id: 7, url: "about:robots", incognito: false, zoom: 1, view: undefined };

// The captures are the strip that measures the scale, then the page. `at` runs something else in the tab at a point of the run.
function fake({ page_answer = undefined as unknown, module = { ok: true, value: "[0,0,800,4000]" } as CallResult, at = {} as Partial<Record<"strip" | "module" | "capture" | "hide", () => void>>, is_protected = false } = {}) {
  const state = { url: TAB.url, document: "doc-1" as string | undefined };
  const log = { module_asks: 0, rects: [] as unknown[], copied: 0, shown: 0 };
  const deps: CaptureDeps = {
    page_rect: (tab) =>
      read_page_rect(
        {
          ask_page_script: async () => page_answer,
          ask_module: async () => {
            log.module_asks += 1;
            at.module?.();
            return module;
          },
          document_of: async () => state.document,
          url_of: async () => state.url,
        },
        tab,
      ),
    capture: async (_tab_id, rect) => {
      log.rects.push(rect);
      (log.rects.length === 1 ? at.strip : at.capture)?.();
      return is_protected ? png_url(1, 1) : png_url(rect!.width, rect!.height);
    },
    hide_layers: async () => at.hide?.(),
    show_layers: async () => void (log.shown += 1),
    crop: async (bytes) => bytes,
    set_image_data: async () => void (log.copied += 1),
    save: async () => void (log.copied += 1),
    now: () => new Date(2026, 11, 1),
  };
  return { state, log, run: () => run_capture(deps, TAB, "page", "clipboard") };
}
const refused = (run: Promise<unknown>, message: RegExp) => assert.rejects(run, (error) => error instanceof RuntimeRefusal && message.test(error.message));

test("the module gives the rect only where no page code answers", async () => {
  const { run, log } = fake();
  assert.deepEqual(await run(), { kind: "success", message: "Screenshot copied" });
  assert.deepEqual([log.module_asks, log.rects.at(-1), log.copied], [1, { x: 0, y: 0, width: 800, height: 4000 }, 1]);
  const web = fake({ page_answer: { x: 0, y: 0, width: 5, height: 6 } });
  await web.run();
  assert.deepEqual([web.log.module_asks, web.log.rects.at(-1)], [0, { x: 0, y: 0, width: 5, height: 6 }]);
  // A page script that answers nonsense is refused, and the module is no way around it.
  const bad = fake({ page_answer: { x: 0, y: 0, width: -5, height: 6 } });
  await refused(bad.run(), /full size/);
  assert.equal(bad.log.module_asks, 0);
});

test("a page Firefox protects is refused before any size is asked", async () => {
  const { run, log } = fake({ is_protected: true });
  await refused(run(), /no add-on capture/);
  assert.equal(log.module_asks, 0);
});

test("no module keeps the old notice, an old one asks for an update, and the module's own refusal shows", async () => {
  for (const [module, message] of [
    [{ ok: false, error: NEEDS_MODULE }, /full size of this page\. Capture the visible part instead$/],
    [{ ok: false, error: NEEDS_MODULE, unanswered: true }, /Capture the visible part instead$/],
    [{ ok: false, error: "the kind is not on the allow list" }, /full size of this page\. Update the browser module$/],
    [{ ok: false, error: "no handler for this kind" }, /Update the browser module$/],
    [{ ok: false, error: "DesertFox takes no full-page screenshot of this page" }, /^DesertFox takes no full-page/],
  ] as [CallResult, RegExp][]) {
    const { run, log } = fake({ module });
    await refused(run(), message);
    assert.deepEqual([log.rects.length, log.copied], [1, 0]);
  }
});

test("a reply that is no rect is refused and nothing is captured", async () => {
  for (const value of [undefined, "", "[0,0,NaN,5]", "[0,0,-1,5]", "[0,0,1e9,5]", "[0,0,5]", '{"x":0}']) {
    const { run, log } = fake({ module: { ok: true, ...(value !== undefined && { value }) } });
    await refused(run(), /full size/);
    assert.deepEqual([log.rects.length, log.copied], [1, 0], String(value));
  }
});

test("a rect past Firefox's limits is cropped, not trusted", async () => {
  const { run, log } = fake({ module: { ok: true, value: "[0,0,17895700,17895700]" } });
  assert.equal((await run()).kind, "warning");
  const { width, height } = log.rects.at(-1) as { width: number; height: number };
  assert.ok(width <= 32_766 && height <= 32_766 && width * height <= 472_907_776);
});

test("another page in the tab, at any step after the rect is asked, gets no image and the layers come back", async () => {
  const moves: [string, (state: { url: string | undefined; document: string | undefined }) => void][] = [
    ["a navigation", (state) => Object.assign(state, { url: "about:logins", document: "doc-2" })],
    ["a reload or a login at the same address", (state) => (state.document = "doc-2")],
    ["an address change", (state) => (state.url = "about:robots#b")],
    ["a tab that closed", (state) => Object.assign(state, { url: undefined, document: undefined })],
  ];
  for (const step of ["module", "hide", "capture"] as const) {
    for (const [what, move] of moves) {
      const world: ReturnType<typeof fake> = fake({ at: { [step]: () => move(world.state) } });
      await refused(world.run(), /The page changed before the capture/);
      assert.equal(world.log.copied, 0, `${what} at ${step}`);
      assert.equal(world.log.shown, 1, `${what} at ${step}`);
    }
  }
});

test("a navigation before the rect is asked counts too, since the key was for the page that left", async () => {
  const world: ReturnType<typeof fake> = fake({ at: { strip: () => Object.assign(world.state, { url: "https://addons.mozilla.org/", document: "doc-2" }) } });
  await refused(world.run(), /The page changed/);
  assert.equal(world.log.copied, 0);
});

test("a tab whose document has no id gets no image, because a reload there goes unseen", async () => {
  const world = fake();
  world.state.document = undefined;
  await refused(world.run(), /The page changed/);
  assert.equal(world.log.copied, 0);
});
