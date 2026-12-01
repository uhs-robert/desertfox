// The Firefox side of `capture_actions.ts`, and the page size a full-page capture needs.

import { PAGE_BOX_READ_KIND, parse_page_box } from "../shared/browser_module_page_box.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { LAYER_ATTRIBUTE, LAYERS } from "../shared/layers.ts";
import { best_effort, ignore_refusal, refused_as } from "../shared/swallow.ts";
import type { ImageAction, Outcome } from "../shared/messages/content.ts";
import { send_to_tab, show_toast_on_tab, step_routes } from "./browser_deps.ts";
import { browser_module_call, KIND_UNKNOWN, NEEDS_MODULE } from "./browser_module_call.ts";
import type { CallResult } from "./browser_module_call.ts";
import { NO_PAGE_SIZE, run_capture, while_page_stands } from "./capture_actions.ts";
import type { CaptureDeps, CaptureNotice, CaptureTab, PageRectRead, PixelSize } from "./capture_actions.ts";
import { ask_page_bundle } from "./selection_ask.ts";

declare const browser: MessagingBrowser;

// Firefox reads a blob address while it writes the file, so the address lives until the download ends. The end is also the first word on a file that could not be written: `download` resolves before that.
async function save_png(bytes: ArrayBuffer, file_name: string, incognito: boolean): Promise<void> {
  const address = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
  let settle: (complete: boolean) => void = () => undefined;
  const ended = new Promise<boolean>((resolve) => (settle = resolve));
  let id: number | undefined;
  // A small file can end before `download` answers with its id.
  const ended_early = new Map<number, boolean>();
  const on_changed = ({ id: changed, state }: browser.downloads._OnChangedDownloadDelta): void => {
    if (state?.current !== "complete" && state?.current !== "interrupted") return;
    const complete = state.current === "complete";
    if (changed === id) settle(complete);
    else ended_early.set(changed, complete);
  };
  browser.downloads.onChanged.addListener(on_changed);
  try {
    id = await browser.downloads.download({ url: address, filename: file_name, saveAs: false, incognito });
    if (!(ended_early.get(id) ?? (await ended))) throw new RuntimeRefusal("The download was interrupted");
  } finally {
    browser.downloads.onChanged.removeListener(on_changed);
    URL.revokeObjectURL(address);
  }
}

// The box of item mode carries no layer attribute, so its host (src/content/item/overlay.ts) is found by its z-index. Opacity and not visibility, because a hidden element loses the focus.
// The animation ends on each layer by itself, so a sheet that stays behind hides no layer for good. It starts again on every layer shown later.
const HIDE_LAYERS_CSS = `@keyframes desertfox-capture { from, to { opacity: 0 } } :root > [${LAYER_ATTRIBUTE}], :root > div[style*="z-index: ${LAYERS.hints}"] { animation: desertfox-capture 10s !important; transition: none !important }`;
// The toast and the hints of a subframe sit in that frame. `document_start` because the default waits for a page that still loads.
const HIDE_LAYERS = { code: HIDE_LAYERS_CSS, cssOrigin: "user", allFrames: true, matchAboutBlank: true, runAt: "document_start" } as const;

// A page that leaves during the capture takes the sheet into the back-forward cache, where no `removeCSS` reaches it. Firefox commits each frame again when the page shows again, with `forward_back`.
// Per frame, because a frame in another process can still count as cached when the top frame commits.
function remove_sheet_on_return({ tabId, frameId, transitionQualifiers }: browser.webNavigation._OnCommittedDetails): void {
  if (!transitionQualifiers.includes("forward_back")) return;
  void ignore_refusal(browser.tabs.removeCSS(tabId, { ...HIDE_LAYERS, allFrames: false, frameId }));
}

async function hide_layers(tab_id: number): Promise<void> {
  // Firefox keeps one copy of a listener that is added again. A start-up listener would cost every Back a call per frame with no capture ever taken.
  browser.webNavigation.onCommitted.addListener(remove_sheet_on_return);
  await ignore_refusal(browser.tabs.insertCSS(tab_id, HIDE_LAYERS));
}

// The page's own content script loads the bundle, because `executeScript` reaches no extension page and no page whose DesertFox code runs in the browser module. No handler has this id, so the run loads the bundle and then refuses.
const load_page_bundle = (tab_id: number, frame_id: number): Promise<unknown> => send_to_tab(tab_id, { type: "run_in_content", invocations: [{ id: "page.size", bundle: "page" }] }, frame_id);

const ask_page_script_rect = (tab_id: number): Promise<unknown> =>
  refused_as(ask_page_bundle({ ask: (id, frame_id) => send_to_tab(id, { type: "get_page_rect" }, frame_id), load_page_bundle }, tab_id, 0), undefined);

export type PageRectPorts = {
  ask_page_script: (tab_id: number) => Promise<unknown>;
  ask_module: (tab_id: number) => Promise<CallResult>;
  document_of: (tab_id: number) => Promise<string | undefined>;
  url_of: (tab_id: number) => Promise<string | undefined>;
};

// The browser module reads the page only where no DesertFox page code answers.
export async function read_page_rect(ports: PageRectPorts, tab: CaptureTab): Promise<PageRectRead> {
  const answer = await ports.ask_page_script(tab.id);
  if (answer !== undefined) return { rect: answer };
  // Read before the module is asked, so a page that takes the tab during the read counts as another one.
  const document_id = await ports.document_of(tab.id);
  const read = await ports.ask_module(tab.id);
  if (!read.ok) {
    if (read.error === NEEDS_MODULE) return { rect: undefined };
    throw new RuntimeRefusal(KIND_UNKNOWN.includes(read.error) ? `${NO_PAGE_SIZE}. Update the browser module` : read.error);
  }
  // A reload keeps the address and an address change keeps the document, so both count. Two unknown ids say nothing.
  const page_stands = async (): Promise<boolean> => document_id !== undefined && (await ports.url_of(tab.id)) === tab.url && (await ports.document_of(tab.id)) === document_id;
  return { rect: parse_page_box(read.value), page_stands };
}

const page_rect_ports: PageRectPorts = {
  ask_page_script: ask_page_script_rect,
  ask_module: (tab_id) => browser_module_call.call(PAGE_BOX_READ_KIND, { tab_id }),
  document_of: (tab_id) => step_routes.document_of(tab_id, 0),
  url_of: async (tab_id) => (await ignore_refusal(browser.tabs.get(tab_id)))?.url,
};

async function crop_png(bytes: ArrayBuffer, { width, height }: PixelSize): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), 0, 0, width, height);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

export const capture_deps: CaptureDeps = {
  page_rect: (tab) => read_page_rect(page_rect_ports, tab),
  capture: (tab_id, rect) => browser.tabs.captureTab(tab_id, { format: "png", ...(rect && { rect }) }),
  // Firefox refuses it on a page DesertFox's own script reaches only through the browser module, and on an extension page. The layers then stay in the image.
  hide_layers,
  show_layers: (tab_id) => ignore_refusal(browser.tabs.removeCSS(tab_id, HIDE_LAYERS)),
  crop: crop_png,
  set_image_data: (bytes) => browser.clipboard.setImageData(bytes, "png"),
  save: save_png,
  now: () => new Date(),
};

export async function capture_tab_of(tab_id: number): Promise<CaptureTab | undefined> {
  const [tab, zoom] = await Promise.all([ignore_refusal(browser.tabs.get(tab_id)), ignore_refusal(browser.tabs.getZoom(tab_id))]);
  return tab && { id: tab_id, url: tab.url, incognito: tab.incognito, zoom: zoom ?? 1, view: tab.width && tab.height ? { width: tab.width, height: tab.height } : undefined };
}

// The picked box belongs to the document that showed it. A reload, a link, a login at the same address or a Back puts another document in its place, and the image would show that one. A hash or `pushState` change keeps the document, so its pick stands.
export const on_same_document = (deps: CaptureDeps, document_id: string | undefined, document_now: (tab_id: number) => Promise<string | undefined>): CaptureDeps =>
  while_page_stands(deps, async (tab_id) => (await document_now(tab_id)) === document_id);

export type PickedCapture = Extract<ImageAction, { rect: unknown }>;
export const is_picked_capture = (request: ImageAction): request is PickedCapture => request.action === "screenshot" || request.action === "screenshot_file";

// What the message says of the pick. The sender's own document is the baseline, taken from the message with no wait after the pick. The guard asks which document its frame holds now, and a navigation of the top page ends every frame under it.
export type PickSender = { tab_id: number | undefined; frame_id: number | undefined; document_id: string | undefined };

export type PickedPorts = {
  find_tab: (tab_id: number) => Promise<CaptureTab | undefined>;
  document_of: (tab_id: number, frame_id: number) => Promise<string | undefined>;
  show_notice: (tab_id: number, notice: CaptureNotice) => Promise<void>;
};

// The request comes from a page script, so `run_capture` checks the rect.
export async function capture_picked(deps: CaptureDeps, request: PickedCapture, sender: PickSender, ports: PickedPorts): Promise<Outcome> {
  try {
    const tab = sender.tab_id === undefined ? undefined : await ports.find_tab(sender.tab_id);
    const { frame_id } = sender;
    if (!tab || frame_id === undefined) throw new RuntimeRefusal("The tab is gone");
    const notice = await run_capture(on_same_document(deps, sender.document_id, (tab_id) => ports.document_of(tab_id, frame_id)), tab, { rect: request.rect }, request.action === "screenshot" ? "clipboard" : "file");
    // The image is on the clipboard or on disk by now, so a notice that fails changes nothing about the pick.
    await best_effort(ports.show_notice(tab.id, notice));
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof RuntimeRefusal ? error.message : "The screenshot failed" };
  }
}

export const capture_picked_in_browser = (request: PickedCapture, sender: PickSender): Promise<Outcome> =>
  capture_picked(capture_deps, request, sender, {
    find_tab: capture_tab_of,
    document_of: step_routes.document_of,
    show_notice: (id, notice) => show_toast_on_tab({ tab_id: id }, "page.screenshot", notice.message, notice.kind),
  });
