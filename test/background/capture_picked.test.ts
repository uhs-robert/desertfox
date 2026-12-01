import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { capture_picked, is_picked_capture, on_same_document } from "../../src/background/capture_browser.ts";
import type { PickedCapture, PickSender } from "../../src/background/capture_browser.ts";
import type { CaptureDeps, CaptureNotice, CaptureTab } from "../../src/background/capture_actions.ts";

const png_head = (width: number, height: number): ArrayBuffer => {
  const bytes = new ArrayBuffer(24);
  const view = new DataView(bytes);
  [0x89, 0x50, 0x4e, 0x47].forEach((byte, index) => view.setUint8(index, byte));
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};
const data_url = (bytes: ArrayBuffer): string => `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;

const TAB: CaptureTab = { id: 7, url: "https://example.com/a", incognito: false, zoom: 1, view: undefined };
const PICK: PickedCapture = { type: "image_action", action: "screenshot", rect: { x: 10, y: 20, width: 200, height: 100 } };
const FROM_TOP: PickSender = { tab_id: 7, frame_id: 0, document_id: "doc-1" };

// `during_capture` runs inside the real capture, where a page can leave, hide or fail. `during_find` runs while the tab is looked up. `state.documents` holds the document each frame holds now.
function fake({ during_capture = async () => {}, during_find = async () => {}, tab = TAB as CaptureTab | null, notice_fails = false } = {}) {
  const state = { documents: { 0: "doc-1", 3: "frame-doc" } as Record<number, string | undefined> };
  const log = { steps: [] as string[], rects: [] as unknown[], copied: 0, saved: 0, notices: [] as CaptureNotice[] };
  const deps: CaptureDeps = {
    page_rect: async () => ({ rect: undefined }),
    capture: async (_tab_id, rect) => {
      log.steps.push("capture");
      log.rects.push(rect);
      // The first capture only measures the scale of the tab.
      if (log.rects.length > 1) await during_capture();
      return data_url(rect ? png_head(rect.width, rect.height) : png_head(1366, 682));
    },
    hide_layers: async () => void log.steps.push("hide"),
    show_layers: async () => void log.steps.push("show"),
    crop: async (bytes) => bytes,
    set_image_data: async () => void (log.copied += 1),
    save: async () => void (log.saved += 1),
    now: () => new Date(2026, 10, 30),
  };
  const ports = {
    find_tab: async (): Promise<CaptureTab | undefined> => (await during_find(), tab ?? undefined),
    document_of: async (_tab_id: number, frame_id: number) => state.documents[frame_id],
    show_notice: async (_id: number, notice: CaptureNotice) => {
      if (notice_fails) throw new Error("the tab is gone");
      log.notices.push(notice);
    },
  };
  const run = (request: PickedCapture, sender: PickSender = FROM_TOP) => capture_picked(deps, request, sender, ports);
  return { run, log, state, deps };
}

test("a picked box is captured at its place and goes to the clipboard, with a notice after the layers are back", async () => {
  const { run, log } = fake();
  assert.deepEqual(await run(PICK), { ok: true });
  assert.deepEqual(log.rects.at(-1), { x: 10, y: 20, width: 200, height: 100 });
  assert.deepEqual([log.copied, log.saved, log.notices], [1, 0, [{ kind: "success", message: "Screenshot copied" }]]);
  assert.equal(log.steps.at(-1), "show");
});

test("a screenshot file goes to the downloads folder and not to the clipboard", async () => {
  const { run, log } = fake();
  assert.deepEqual(await run({ ...PICK, action: "screenshot_file" }), { ok: true });
  assert.deepEqual([log.copied, log.saved, log.notices[0]?.message], [0, 1, "Screenshot saved"]);
});

test("a box from a page script that is no page area, or a missing tab, is refused with no capture and no notice", async () => {
  const { run, log } = fake();
  for (const rect of [undefined, null, { x: 0, y: 0, width: 0, height: 5 }, { x: "0", y: 0, width: 5, height: 5 }, { x: 0, y: 0, width: Number.NaN, height: 5 }]) {
    assert.equal((await run({ ...PICK, rect } as never)).ok, false, JSON.stringify(rect));
  }
  assert.deepEqual(await run(PICK, { ...FROM_TOP, tab_id: undefined }), { ok: false, message: "The tab is gone" });
  assert.deepEqual(await fake({ tab: null }).run(PICK), { ok: false, message: "The tab is gone" });
  assert.deepEqual([log.copied, log.notices], [0, []]);
});

test("a document that replaces the picked one during the capture gets no image, the layers come back and the user is told", async () => {
  // A reload, a post to the same address, a login at the same address and a Back all give a new document at an address that may be the same.
  for (const [what, next] of [["a reload at the same address", "doc-2"], ["a trip A, B, A", "doc-3"]] as const) {
    const { run, log, state } = fake({ during_capture: async () => void (state.documents[0] = next) });
    assert.deepEqual(await run(PICK), { ok: false, message: "The page changed before the capture" }, what);
    assert.deepEqual([log.copied, log.saved, log.notices], [0, 0, []], what);
    assert.deepEqual(log.steps, ["capture", "hide", "capture", "show"], what);
  }
});

test("a document that replaced the picked one before the request is refused with no capture at all", async () => {
  const { run, log, state } = fake();
  state.documents[0] = "doc-2";
  assert.deepEqual(await run(PICK), { ok: false, message: "The page changed before the capture" });
  assert.deepEqual([log.steps, log.copied], [[], 0]);
});

test("a hash change or a pushState in the same document keeps the pick", async () => {
  const { run, log } = fake({ during_capture: async () => {}, tab: { ...TAB, url: "https://example.com/a?page=2#end" } });
  assert.deepEqual(await run(PICK), { ok: true });
  assert.equal(log.copied, 1);
});

test("a pick in a frame is guarded by the frame's own document, so a top page that replaces it while the tab is looked up is not taken as the baseline", async () => {
  const from_frame: PickSender = { tab_id: 7, frame_id: 3, document_id: "frame-doc" };
  const { run, state, log } = fake({ during_find: async () => void (state.documents = { 0: "doc-2" }) });
  assert.deepEqual(await run(PICK, from_frame), { ok: false, message: "The page changed before the capture" });
  assert.deepEqual([log.steps, log.copied], [[], 0]);
  const reloaded = fake({ during_capture: async () => void (reloaded.state.documents[3] = "frame-doc-2") });
  assert.equal((await reloaded.run(PICK, from_frame)).ok, false);
  assert.deepEqual(await fake().run(PICK, from_frame), { ok: true });
});

test("the guard compares the document before and after the real capture", async () => {
  const seen: string[] = [];
  const base = { capture: async () => (seen.push("capture"), "data:image/png;base64,AAAA") } as unknown as CaptureDeps;
  for (const [documents, outcome] of [[["d1", "d1"], "drawn"], [["d2", "d2"], "The page changed before the capture"], [["d1", "d2"], "The page changed before the capture"]] as const) {
    const answers = [...documents];
    const guarded = on_same_document(base, "d1", async () => answers.shift());
    const result = await guarded.capture(7, undefined).then(() => "drawn", (error: Error) => error.message);
    assert.equal(result, outcome, documents.join());
  }
});

test("a capture that throws after the layers are hidden shows them again, for a closed tab or a hidden page alike", async () => {
  const { run, log } = fake({ during_capture: async () => { throw new Error("The tab is not visible"); } });
  assert.deepEqual(await run(PICK), { ok: false, message: "Could not capture the page" });
  assert.deepEqual(log.steps, ["capture", "hide", "capture", "show"]);
  assert.deepEqual([log.copied, log.notices], [0, []]);
});

test("a notice that fails does not turn a good capture into a failure", async () => {
  const { run, log } = fake({ notice_fails: true });
  assert.deepEqual(await run(PICK), { ok: true });
  assert.equal(log.copied, 1);
});

test("two picks at once capture one after the other, layers hidden by one at a time", async () => {
  const { run, log } = fake({ during_capture: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  assert.deepEqual(await Promise.all([run(PICK), run({ ...PICK, action: "screenshot_file" })]), [{ ok: true }, { ok: true }]);
  assert.deepEqual(log.steps.filter((step) => step === "hide" || step === "show"), ["hide", "show", "hide", "show"]);
});

test("only the two screenshot actions take the capture route, whatever else the message carries", () => {
  assert.equal(is_picked_capture(PICK), true);
  assert.equal(is_picked_capture({ ...PICK, action: "screenshot_file" }), true);
  assert.equal(is_picked_capture({ type: "image_action", action: "download", address: "https://example.com/a.png", rect: PICK.rect } as never), false);
  assert.equal(is_picked_capture({ type: "image_action", action: "copy_image", address: "https://example.com/a.png" }), false);
});
