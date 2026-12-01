import assert from "node:assert/strict";
import { test } from "node:test";
import { checked_rect, clamp_rect, in_turn, MAX_CAPTURE_AREA_PX, MAX_CAPTURE_SIDE_PX, png_size, run_capture, screenshot_file_name } from "../../src/background/capture_actions.ts";
import type { CaptureArea, CaptureDeps, CaptureTarget, PageRect } from "../../src/background/capture_actions.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";

const png_head = (width: number, height: number): ArrayBuffer => {
  const bytes = new ArrayBuffer(24);
  const view = new DataView(bytes);
  [0x89, 0x50, 0x4e, 0x47].forEach((byte, index) => view.setUint8(index, byte));
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};
const data_url = (bytes: ArrayBuffer): string => `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;

const AT = new Date(2026, 10, 29, 7, 5, 9);

// Firefox rounds each side down and rejects an empty image.
const drawn = (width: number, height: number): ArrayBuffer => {
  if (width < 1 || height < 1) throw new Error("An unexpected error occurred");
  return png_head(Math.floor(width), Math.floor(height));
};

// A browser that draws at `scale`. A protected page answers a rect with one px, and the visible part with a small blurred image, as Firefox does.
function fake({ scale = 1, is_protected = false, page_rect = undefined as unknown, capture_answer = undefined as string | undefined, capture_throws = false, throw_on_capture = undefined as number | undefined, url = "https://example.com/a", set_fails = false, save_fails = false, zoom = 1, view = undefined as { width: number; height: number } | undefined } = {}) {
  const log = { rects: [] as (PageRect | undefined)[], copied: [] as ArrayBuffer[], saved: [] as [string, boolean][], page_asks: 0, steps: [] as string[] };
  const deps: CaptureDeps = {
    page_rect: async () => ((log.page_asks += 1), { rect: page_rect }),
    capture: async (_tab_id, rect) => {
      log.steps.push("capture");
      if (log.steps.filter((step) => step === "capture").length === throw_on_capture) throw new Error("tab closed");
      if (capture_throws && log.rects.length > 0) throw new Error("tab closed");
      log.rects.push(rect);
      if (capture_answer !== undefined && log.rects.length > 1) return capture_answer;
      if (is_protected) return data_url(rect ? png_head(1, 1) : png_head(300, 169));
      return data_url(rect ? drawn(rect.width * scale, rect.height * scale) : png_head(1366, 682));
    },
    hide_layers: async () => void log.steps.push("hide"),
    show_layers: async () => void log.steps.push("show"),
    crop: async (_bytes, { width, height }) => png_head(width, height),
    set_image_data: async (bytes) => {
      if (set_fails) throw new Error("clipboard");
      log.copied.push(bytes);
    },
    save: async (_bytes, file_name, incognito) => {
      if (save_fails) throw new Error("denied");
      log.saved.push([file_name, incognito]);
    },
    now: () => AT,
  };
  const run = (area: CaptureArea, target: CaptureTarget = "clipboard", incognito = false) => run_capture(deps, { id: 7, url, incognito, zoom, view }, area, target);
  return { run, log, deps };
}

const refused = (run: Promise<unknown>, message: RegExp) => assert.rejects(run, (error) => error instanceof RuntimeRefusal && message.test(error.message));

test("the visible part goes to the clipboard as Firefox draws it", async () => {
  const { run, log } = fake();
  assert.deepEqual(await run("visible"), { kind: "success", message: "Screenshot copied" });
  assert.equal(log.rects.at(-1), undefined);
  assert.deepEqual(png_size(log.copied[0]!), { width: 1366, height: 682 });
  assert.equal(log.page_asks, 0);
});

test("a page that draws past its tab is cut to the tab, zoomed or not, and no web page is cut", async () => {
  for (const [scale, zoom, view, wanted] of [
    [1, 1, { width: 1366, height: 500 }, { width: 1366, height: 500 }],
    [1.5, 1.5, { width: 1366, height: 500 }, { width: 1366, height: 500 }],
    [2, 1, { width: 683, height: 300 }, { width: 1366, height: 600 }],
    [1, 1, { width: 1366, height: 681 }, { width: 1366, height: 682 }],
    [1, 1, { width: 1400, height: 900 }, { width: 1366, height: 682 }],
  ] as const) {
    const { run, log } = fake({ scale, zoom, view, url: "about:robots" });
    await run("visible");
    assert.deepEqual(png_size(log.copied[0]!), wanted);
    const web = fake({ scale, zoom, view });
    await web.run("visible");
    assert.deepEqual(png_size(web.log.copied[0]!), { width: 1366, height: 682 });
  }
});

test("the whole page is the rect the page gives", async () => {
  const { run, log } = fake({ page_rect: { x: 0, y: 0, width: 1366, height: 9000 } });
  assert.deepEqual(await run("page"), { kind: "success", message: "Screenshot copied" });
  assert.deepEqual(log.rects.at(-1), { x: 0, y: 0, width: 1366, height: 9000 });
});

test("a saved image keeps the private window of its tab", async () => {
  const { run, log } = fake();
  assert.equal((await run("visible", "file")).message, "Screenshot saved");
  await run("visible", "file", true);
  assert.deepEqual(log.saved, [["screenshot-example.com-2026-11-29_07-05-09.png", false], ["screenshot-example.com-2026-11-29_07-05-09.png", true]]);
  assert.equal(log.copied.length, 0);
});

test("a page Firefox protects is refused, and its blurred thumbnail goes nowhere", async () => {
  const { run, log } = fake({ is_protected: true });
  for (const area of ["visible", "page", { rect: { x: 0, y: 0, width: 5, height: 5 } }] as const) {
    for (const target of ["clipboard", "file"] as const) await refused(run(area, target), /no add-on capture/);
  }
  assert.deepEqual([log.copied, log.saved], [[], []]);
});

test("a page with no readable size is refused for the whole page only", async () => {
  const { run, log } = fake();
  await refused(run("page"), /full size/);
  assert.deepEqual(log.copied, []);
  await run("visible");
});

test("a rect from a page script that is no page area is refused", async () => {
  const { run, log } = fake();
  const good = { x: 0, y: 0, width: 10, height: 10 };
  for (const rect of [undefined, null, "all", [], { ...good, width: 0 }, { ...good, height: -1 }, { ...good, x: Number.NaN }, { ...good, y: Number.POSITIVE_INFINITY }, { ...good, width: "10" }, { ...good, height: 1e9 }]) {
    assert.equal(checked_rect(rect), undefined, JSON.stringify(rect));
    await refused(run({ rect }), /Could not capture/);
  }
  assert.deepEqual(log.copied, []);
});

test("a rect grows to whole px and keeps no other field", () => {
  assert.deepEqual(checked_rect({ x: 1.4, y: -2.2, width: 10.2, height: 3.1, extra: 1 }), { x: 1, y: -3, width: 11, height: 4 });
});

test("the clamp counts device px and keeps the top left corner", () => {
  const rect = { x: 3, y: 4, width: 100, height: 40_000 };
  assert.deepEqual(clamp_rect(rect, 1), { rect: { ...rect, height: MAX_CAPTURE_SIDE_PX }, cropped: true });
  assert.deepEqual(clamp_rect(rect, 2), { rect: { ...rect, height: MAX_CAPTURE_SIDE_PX / 2 }, cropped: true });
  assert.deepEqual(clamp_rect(rect, 0.5), { rect, cropped: false });
  for (const scale of [0.3, 1, 1.5, 3]) {
    const { rect: area, cropped } = clamp_rect({ x: 0, y: 0, width: 200_000, height: 200_000 }, scale);
    assert.ok(cropped);
    assert.ok(area.width * area.height * scale ** 2 <= MAX_CAPTURE_AREA_PX && Math.max(area.width, area.height) * scale <= MAX_CAPTURE_SIDE_PX, String(scale));
  }
});

test("a cropped capture says so, with the size it has, on a zoomed tab too", async () => {
  const { run, log } = fake({ scale: 1.5, page_rect: { x: 0, y: 0, width: 1000, height: 30_000 } });
  const notice = await run("page");
  assert.equal(notice.kind, "warning");
  assert.match(notice.message, /^Screenshot copied, cropped to 1500 x \d+ px/);
  const height = png_size(log.copied[0]!)!.height;
  assert.ok(height <= MAX_CAPTURE_SIDE_PX && height > MAX_CAPTURE_SIDE_PX - 50, String(height));
});

test("an answer that is no PNG, a busy clipboard and a refused download are each reported", async () => {
  for (const capture_answer of ["data:,", "not an address", "data:image/png;base64,AAAA"]) await refused(fake({ capture_answer }).run("visible"), /Could not capture/);
  await refused(fake({ set_fails: true }).run("visible"), /to the clipboard/);
  await refused(fake({ save_fails: true }).run("visible", "file"), /Could not save/);
});

test("the file name holds the host and the local time, and nothing else of the address", () => {
  assert.equal(screenshot_file_name("https://user:pw@example.com:81/secret?q=1", AT), "screenshot-example.com-2026-11-29_07-05-09.png");
  assert.equal(screenshot_file_name("http://[::1]/", AT), "screenshot-___1_-2026-11-29_07-05-09.png");
  assert.equal(screenshot_file_name("file:///home/a/b.html", AT), "screenshot-2026-11-29_07-05-09.png");
  assert.equal(screenshot_file_name("about:robots", AT), "screenshot-2026-11-29_07-05-09.png");
  assert.equal(screenshot_file_name(undefined, AT), "screenshot-2026-11-29_07-05-09.png");
});

test("a long host is cut, so the name fits a file system", () => {
  const name = screenshot_file_name(`https://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example.com/`, AT);
  assert.equal(name, `screenshot-${"a".repeat(60)}.${"b".repeat(39)}-2026-11-29_07-05-09.png`);
});

test("a tab below 100 percent is measured and captured, and a rect below one device px still draws", async () => {
  for (const scale of [0.15, 0.3, 0.5, 0.67, 0.9]) {
    const { run, log } = fake({ scale, page_rect: { x: 0, y: 0, width: 1000, height: 1000 } });
    await run("visible");
    await run("page");
    await run({ rect: { x: 0, y: 0, width: 500, height: 1 } });
    assert.equal(log.copied.length, 3, String(scale));
  }
});

test("DesertFox's own layers are hidden for the capture alone, and shown again when it fails", async () => {
  const { run, log } = fake();
  await run("visible");
  assert.deepEqual(log.steps, ["capture", "hide", "capture", "show"]);
  const failing = fake({ capture_throws: true });
  await refused(failing.run("visible"), /Could not capture/);
  assert.deepEqual(failing.log.steps, ["capture", "hide", "capture", "show"]);
});

const only_layers = (steps: string[]) => steps.filter((step) => step === "hide" || step === "show");

test("two captures of one tab at once take turns for the layers, so the second never meets them shown again", async () => {
  const { run, log } = fake();
  const results = await Promise.all([run("visible"), run({ rect: { x: 0, y: 0, width: 10, height: 10 } }, "file")]);
  assert.deepEqual(results.map((notice) => notice.message), ["Screenshot copied", "Screenshot saved"]);
  assert.deepEqual(only_layers(log.steps), ["hide", "show", "hide", "show"]);
});

test("a capture that fails does not stop the one queued behind it", async () => {
  // Both scale probes come first, then the first run's real capture (the third call) fails.
  const { run, log } = fake({ throw_on_capture: 3 });
  const [first, second] = await Promise.allSettled([run("visible"), run("visible")]);
  assert.equal(first.status, "rejected");
  assert.equal(second.status, "fulfilled");
  assert.equal(log.copied.length, 1);
  assert.deepEqual(only_layers(log.steps), ["hide", "show", "hide", "show"]);
});

test("a save that never ends holds up no other capture, in its tab or another", async () => {
  const stuck = new Promise<void>(() => {});
  const log: string[] = [];
  const deps = (name: string, save: () => Promise<void>) => ({ ...fake().deps, save: async () => (log.push(`${name} save`), save()) });
  void run_capture(deps("a", () => stuck), { id: 7, url: "https://example.com/a", incognito: false, zoom: 1, view: undefined }, "visible", "file");
  const notice = await run_capture(deps("b", async () => {}), { id: 7, url: "https://example.com/b", incognito: false, zoom: 1, view: undefined }, "visible", "file");
  const other_tab = await run_capture(deps("c", async () => {}), { id: 8, url: "https://example.com/c", incognito: false, zoom: 1, view: undefined }, "visible", "file");
  assert.equal(notice.message, "Screenshot saved");
  assert.equal(other_tab.message, "Screenshot saved");
  assert.deepEqual(log, ["a save", "b save", "c save"]);
});

test("a turn that never settles holds up its own tab only until the wait ends, and not another tab", async () => {
  const order: string[] = [];
  void in_turn(1, () => new Promise<void>(() => {}), 20);
  const same_tab = in_turn(1, async () => void order.push("same tab"), 20);
  await in_turn(2, async () => void order.push("other tab"), 20);
  assert.deepEqual(order, ["other tab"]);
  await same_tab;
  assert.deepEqual(order, ["other tab", "same tab"]);
});

test("a turn waits for the one before it in its tab", async () => {
  const order: string[] = [];
  const first = in_turn(3, () => new Promise<void>((resolve) => setTimeout(() => (order.push("first"), resolve()), 10)), 1000);
  await Promise.all([first, in_turn(3, async () => void order.push("second"), 1000)]);
  assert.deepEqual(order, ["first", "second"]);
});

test("the reason of a refusal that a page guard gives reaches the caller", async () => {
  const { deps } = fake();
  const refusing: CaptureDeps = { ...deps, capture: async () => { throw new RuntimeRefusal("The page changed before the capture"); } };
  await refused(run_capture(refusing, { id: 7, url: "https://example.com/a", incognito: false, zoom: 1, view: undefined }, "visible", "clipboard"), /The page changed before the capture/);
});
