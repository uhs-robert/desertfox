// Captures a part of a tab as a PNG and copies or saves it. The page area is a rect in CSS px of the top document, so a page command and a hint pick share this core.

import { RuntimeRefusal } from "../shared/command.ts";
import { is_page_px } from "../shared/browser_module_page_box.ts";
import type { ToastKind } from "../shared/messages/tab.ts";
import { keep_chain } from "../shared/swallow.ts";

export type CaptureTarget = "clipboard" | "file";
export type PixelSize = { width: number; height: number };
type Image = PixelSize & { bytes: ArrayBuffer };
export type PageRect = { x: number; y: number; width: number; height: number };
// `page` is the whole page. A rect comes from a page script.
export type CaptureArea = "visible" | "page" | { rect: unknown };
// `view` is the tab's page area in CSS px at zoom 1. Undefined where Firefox does not say.
export type CaptureTab = { id: number; url: string | undefined; incognito: boolean; zoom: number; view: PixelSize | undefined };
export type CaptureNotice = { kind: ToastKind; message: string };

// The rect is undefined where nothing reads the page. `page_stands` says whether the tab still shows the page the rect was read from.
export type PageRectRead = { rect: unknown; page_stands?: () => Promise<boolean> };

export type CaptureDeps = {
  page_rect: (tab: CaptureTab) => Promise<PageRectRead>;
  // Answers a PNG as a data address. With no rect it draws what the tab shows now.
  capture: (tab_id: number, rect: PageRect | undefined) => Promise<string>;
  // Hides what DesertFox draws on the page, and resolves once no capture shows it. It never rejects.
  hide_layers: (tab_id: number) => Promise<void>;
  show_layers: (tab_id: number) => Promise<void>;
  // Cuts a PNG down to its top left part.
  crop: (bytes: ArrayBuffer, size: PixelSize) => Promise<ArrayBuffer>;
  set_image_data: (bytes: ArrayBuffer) => Promise<void>;
  // Resolves once the file is on disk.
  save: (bytes: ArrayBuffer, file_name: string, incognito: boolean) => Promise<void>;
  now: () => Date;
};

// The limits of Firefox's own screenshots tool, in device px. A larger image comes out black past the limit.
export const MAX_CAPTURE_SIDE_PX = 32_766;
export const MAX_CAPTURE_AREA_PX = 472_907_776;

// A rect comes from a page script, so each field is checked. The result covers the whole px that the rect touches.
export function checked_rect(value: unknown): PageRect | undefined {
  const { x, y, width, height } = (value ?? {}) as Record<string, unknown>;
  if (!is_page_px(x) || !is_page_px(y) || !is_page_px(width) || !is_page_px(height) || width <= 0 || height <= 0) return undefined;
  const left = Math.floor(x);
  const top = Math.floor(y);
  return { x: left, y: top, width: Math.ceil(x + width) - left, height: Math.ceil(y + height) - top };
}

// `scale` is device px per CSS px of the page. The crop keeps the top left corner. A rect below one device px grows to it, because Firefox rejects an empty image.
export function clamp_rect(rect: PageRect, scale: number): { rect: PageRect; cropped: boolean } {
  const max_side = Math.max(1, Math.floor(MAX_CAPTURE_SIDE_PX / scale));
  const max_area = MAX_CAPTURE_AREA_PX / scale ** 2;
  const min_side = Math.ceil(1 / scale);
  let width = Math.min(Math.max(rect.width, min_side), max_side);
  let height = Math.min(Math.max(rect.height, min_side), max_side);
  if (width * height > max_area) {
    if (width > height) width = Math.floor(max_area / height);
    else height = Math.floor(max_area / width);
  }
  return { rect: { ...rect, width, height }, cropped: width < rect.width || height < rect.height };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];
// The width and height sit at fixed offsets in the first chunk of every PNG.
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;
const PNG_HEAD_BYTES = 24;

export function png_size(bytes: ArrayBuffer): PixelSize | undefined {
  if (bytes.byteLength < PNG_HEAD_BYTES) return undefined;
  const view = new DataView(bytes);
  if (!PNG_SIGNATURE.every((byte, index) => view.getUint8(index) === byte)) return undefined;
  return { width: view.getUint32(PNG_WIDTH_AT), height: view.getUint32(PNG_HEIGHT_AT) };
}

const CAPTURE_FAILED = "Could not capture the page";

async function capture_png(deps: CaptureDeps, tab_id: number, rect: PageRect | undefined): Promise<Image> {
  try {
    const bytes = await (await fetch(await deps.capture(tab_id, rect))).arrayBuffer();
    const size = png_size(bytes);
    if (size) return { bytes, ...size };
  } catch (error) {
    // A refusal carries its own reason, such as a page that changed. Any other failure falls through to the one refusal.
    if (error instanceof RuntimeRefusal) throw error;
  }
  throw new RuntimeRefusal(CAPTURE_FAILED);
}

// For a page it protects (one with Firefox's own privileges, another add-on's page) Firefox answers a rect with one blank px, and a visible capture with a blurred thumbnail. Only the rect capture tells the two cases apart.
// Firefox rounds each side of an image down, and rejects one that ends at 0, so the strip is tall enough for the smallest zoom.
// The width of the strip also gives the scale of the tab, zoom included, with no word from the page. It is long so that the rounding to whole px stays small.
const PROBE_WIDTH = 1000;
const PROBE_HEIGHT = 16;
// The clamp counts this on top, so a scale that was rounded down lets no image past the limits.
const SCALE_ROUNDING = 1 / PROBE_WIDTH;
async function measure_scale(deps: CaptureDeps, tab_id: number): Promise<number> {
  const { width } = await capture_png(deps, tab_id, { x: 0, y: 0, width: PROBE_WIDTH, height: PROBE_HEIGHT });
  if (width <= 1) throw new RuntimeRefusal("Firefox lets no add-on capture this page");
  return width / PROBE_WIDTH;
}

// A page that Firefox runs in its parent process (about:robots) draws the size of the whole browser window, and the part past the tab is black. A web page is never cut: with Firefox's "Zoom text only" its image is rightly larger than the tab.
const VIEW_SLACK_PX = 4;
async function within_view(deps: CaptureDeps, tab: CaptureTab, image: Image, scale: number): Promise<ArrayBuffer> {
  if (!tab.view || !tab.url?.startsWith("about:")) return image.bytes;
  const window_scale = scale / tab.zoom;
  const [width, height] = [Math.round(tab.view.width * window_scale), Math.round(tab.view.height * window_scale)];
  if (image.width <= width + VIEW_SLACK_PX && image.height <= height + VIEW_SLACK_PX) return image.bytes;
  try {
    return await deps.crop(image.bytes, { width: Math.min(width, image.width), height: Math.min(height, image.height) });
  } catch {
    throw new RuntimeRefusal(CAPTURE_FAILED);
  }
}

const two_digits = (value: number): string => String(value).padStart(2, "0");

// The longest file name most file systems take is 255 bytes, and a host may hold 253 characters.
const MAX_HOST_CHARS = 100;

export function screenshot_file_name(url: string | undefined, at: Date): string {
  const host = url !== undefined && URL.canParse(url) ? new URL(url).hostname.slice(0, MAX_HOST_CHARS) : "";
  const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(two_digits).join("-");
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()].map(two_digits).join("-");
  // An IPv6 host holds colons and brackets, which a file name cannot hold on every system.
  return `screenshot-${host === "" ? "" : `${host.replace(/[^\p{L}\p{N}.-]/gu, "_")}-`}${day}_${time}.png`;
}

export const NO_PAGE_SIZE = "DesertFox cannot read the full size of this page";
const CAPTURE_VISIBLE_INSTEAD = "Capture the visible part instead";

// Another page in the tab must not be captured in the place of the one the rect belongs to. The check after the capture drops an image that shows it.
export function while_page_stands(deps: CaptureDeps, page_stands: (tab_id: number) => Promise<boolean>): CaptureDeps {
  const check = async (tab_id: number): Promise<void> => {
    if (!(await page_stands(tab_id))) throw new RuntimeRefusal("The page changed before the capture");
  };
  return {
    ...deps,
    capture: async (tab_id, rect) => {
      await check(tab_id);
      const image = await deps.capture(tab_id, rect);
      await check(tab_id);
      return image;
    },
  };
}

async function rect_of(deps: CaptureDeps, tab: CaptureTab, area: Exclude<CaptureArea, "visible">): Promise<{ rect: PageRect; deps: CaptureDeps }> {
  if (area !== "page") {
    const rect = checked_rect(area.rect);
    if (rect === undefined) throw new RuntimeRefusal(CAPTURE_FAILED);
    return { rect, deps };
  }
  const read = await deps.page_rect(tab);
  const rect = checked_rect(read.rect);
  if (rect === undefined) throw new RuntimeRefusal(`${NO_PAGE_SIZE}. ${CAPTURE_VISIBLE_INSTEAD}`);
  return { rect, deps: read.page_stands ? while_page_stands(deps, read.page_stands) : deps };
}

// Layers are per tab, so only the steps that hide, capture and show them take turns, tab by tab. The clipboard and the file come after the turn.
// A turn that never settles (a tab whose process hangs) holds up only its own tab. Each turn waits at most this long from the moment it was asked for, not from the start of the turn before it, so turns queued behind a hung one all start together once it passes. The hide sheet ends by itself after 10 s (`HIDE_LAYERS_CSS`).
export const TURN_WAIT_MS = 10_000;
const last_turn = new Map<number, Promise<void>>();

export async function in_turn<T>(tab_id: number, run: () => Promise<T>, wait_ms = TURN_WAIT_MS): Promise<T> {
  const before = last_turn.get(tab_id) ?? Promise.resolve();
  const turn = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([before, new Promise((resolve) => (timer = setTimeout(resolve, wait_ms)))]);
    clearTimeout(timer);
    return run();
  })();
  const tail = keep_chain(turn);
  last_turn.set(tab_id, tail);
  void tail.then(() => last_turn.get(tab_id) === tail && last_turn.delete(tab_id));
  return turn;
}

function capture_bare(deps: CaptureDeps, tab_id: number, rect: PageRect | undefined): Promise<Image> {
  return in_turn(tab_id, async () => {
    await deps.hide_layers(tab_id);
    try {
      return await capture_png(deps, tab_id, rect);
    } finally {
      await deps.show_layers(tab_id);
    }
  });
}

export async function run_capture(deps: CaptureDeps, tab: CaptureTab, area: CaptureArea, target: CaptureTarget): Promise<CaptureNotice> {
  const scale = await measure_scale(deps, tab.id);
  const picked = area === "visible" ? undefined : await rect_of(deps, tab, area);
  const clamped = picked && clamp_rect(picked.rect, scale + SCALE_ROUNDING);
  const image = await capture_bare(picked?.deps ?? deps, tab.id, clamped?.rect);
  const bytes = clamped ? image.bytes : await within_view(deps, tab, image, scale);
  if (target === "clipboard") {
    try {
      await deps.set_image_data(bytes);
    } catch {
      throw new RuntimeRefusal("Could not copy the screenshot to the clipboard");
    }
  } else {
    try {
      await deps.save(bytes, screenshot_file_name(tab.url, deps.now()), tab.incognito);
    } catch {
      throw new RuntimeRefusal("Could not save the screenshot");
    }
  }
  const done = target === "clipboard" ? "Screenshot copied" : "Screenshot saved";
  return clamped?.cropped ? { kind: "warning", message: `${done}, cropped to ${image.width} x ${image.height} px, the largest image Firefox draws` } : { kind: "success", message: done };
}
