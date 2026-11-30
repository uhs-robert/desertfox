// The Firefox side of `capture_actions.ts`, and the page size a full-page capture needs.

import { RuntimeRefusal } from "../shared/command.ts";
import { LAYER_ATTRIBUTE, LAYERS } from "../shared/layers.ts";
import { ignore_refusal, refused_as } from "../shared/swallow.ts";
import { send_to_tab } from "./browser_deps.ts";
import type { CaptureDeps, CaptureTab, PixelSize } from "./capture_actions.ts";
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

const ask_page_rect = (tab_id: number): Promise<unknown> =>
  refused_as(ask_page_bundle({ ask: (id, frame_id) => send_to_tab(id, { type: "get_page_rect" }, frame_id), load_page_bundle }, tab_id, 0), undefined);

async function crop_png(bytes: ArrayBuffer, { width, height }: PixelSize): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }), 0, 0, width, height);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}

export const capture_deps: CaptureDeps = {
  page_rect: ask_page_rect,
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
