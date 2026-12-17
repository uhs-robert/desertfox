import { has_content_script, is_locked_page } from "../background/browser_deps.ts";
import { browser_module_call } from "../background/browser_module_call.ts";
import type { CallResult } from "../background/browser_module_call.ts";
import { MAX_ZOOM_TIMES, ZOOM_NOT_PDF, ZOOM_NOT_SELECTED, ZOOM_STEPS } from "../shared/browser_module_protocol.ts";
import type { CommandContext } from "../shared/command.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { define } from "../shared/registry/builtin.ts";
import { require_tab_id } from "./open_target.ts";

export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 5;

// The PDF viewer zooms in its own steps. A change of PDF_LARGE_DELTA, which zm and zr make, is PDF_LARGE_STEPS of them, and any other change is in proportion.
export const PDF_LARGE_STEPS = 3;
const PDF_LARGE_DELTA = 0.5;
export const PDF_NEEDS_MODULE = "This page did not zoom. The PDF viewer needs the browser module. If you have it, run :browser_module.update, then restart Firefox";
export const PDF_NO_LEVEL = "This page takes no zoom level. The PDF viewer only zooms in, out and back to its automatic fit";

export type PdfZoom = { step: (typeof ZOOM_STEPS)[number]; times: number };

// The PDF viewer multiplies its scale by 1.1 a step between 0.1 and 25 (DEFAULT_SCALE_DELTA, MIN_SCALE and MAX_SCALE in the pdf.js of Firefox), which is 58 steps, so a count past this many steps changes nothing more.
const PDF_MAX_COUNTED_TIMES = 60;

export type ZoomDeps = {
  get_zoom: (tab_id: number) => Promise<number>;
  set_zoom: (tab_id: number, level: number) => Promise<void>;
  // False for a tab with a content script, which the PDF viewer never has.
  may_be_pdf: (tab_id: number) => Promise<boolean>;
  zoom_pdf: (tab_id: number, zoom: PdfZoom) => Promise<CallResult>;
};

// Rounded to 2 places so repeated 0.1 steps do not drift to 1.2000000000000002.
export function clamp_zoom(level: number): number {
  return Math.round(Math.min(Math.max(level, ZOOM_MIN), ZOOM_MAX) * 100) / 100;
}

// Undefined for no change.
export function pdf_zoom_by(delta: number): PdfZoom | undefined {
  if (delta === 0) return undefined;
  const steps = Math.round((Math.abs(delta) / PDF_LARGE_DELTA) * PDF_LARGE_STEPS);
  return { step: delta > 0 ? "in" : "out", times: Math.min(Math.max(steps, 1), MAX_ZOOM_TIMES) };
}

// Undefined for a level the PDF viewer has no step for.
export const pdf_zoom_to = (level: number): PdfZoom | undefined => (level === 1 ? { step: "reset", times: 1 } : undefined);

// What `count` single steps of `delta` leave, each clamped as a single step is. It stops at the first step that changes nothing, so a huge count at a limit costs one step.
export function zoom_after_steps(level: number, delta: number, count: number): number {
  let current = clamp_zoom(level + delta);
  for (let step = 1; step < count; step++) {
    const next = clamp_zoom(current + delta);
    if (next === current) break;
    current = next;
  }
  return current;
}

// A count of PDF steps, which the module takes at most MAX_ZOOM_TIMES at a time.
export function counted_pdf_zoom(delta: number, count: number): PdfZoom | undefined {
  const single = pdf_zoom_by(delta);
  return single && { step: single.step, times: Math.min(single.times * count, PDF_MAX_COUNTED_TIMES) };
}

export function make_zoom_handlers(deps: ZoomDeps) {
  async function ask_module(tab_id: number, pdf_zoom: PdfZoom): Promise<CallResult> {
    let asked = await deps.zoom_pdf(tab_id, { step: pdf_zoom.step, times: Math.min(pdf_zoom.times, MAX_ZOOM_TIMES) });
    for (let left = pdf_zoom.times - MAX_ZOOM_TIMES; left > 0 && asked.ok; left -= MAX_ZOOM_TIMES) {
      asked = await deps.zoom_pdf(tab_id, { step: pdf_zoom.step, times: Math.min(left, MAX_ZOOM_TIMES) });
    }
    return asked;
  }

  // Firefox takes `setZoom` on the PDF viewer and does nothing, with no error. So a level that stayed is the only sign of one, and a page that moved needs no question to the module.
  async function apply(tab_id: number, before: number, wanted: number, pdf_zoom: PdfZoom | undefined): Promise<void> {
    await deps.set_zoom(tab_id, wanted);
    if ((await deps.get_zoom(tab_id)) !== before) return;
    const already_there = Math.abs(wanted - before) < 0.005;
    // A PDF reads 1, so only its reset is already there. A counted zoom past the cap must not ask the module once per step.
    if (already_there && pdf_zoom?.step !== "reset") return;
    // A web page stays too when another zoom ran between the set and the read.
    if (!(await deps.may_be_pdf(tab_id))) return;
    if (!pdf_zoom) throw new RuntimeRefusal(PDF_NO_LEVEL);
    const asked = await ask_module(tab_id, pdf_zoom);
    if (asked.ok || asked.error === ZOOM_NOT_PDF) return;
    if (asked.error === ZOOM_NOT_SELECTED) throw new RuntimeRefusal(asked.error);
    // With no word from the module, a reset of another page at 100% looks the same as one of a PDF.
    if (!already_there) throw new RuntimeRefusal(PDF_NEEDS_MODULE);
  }
  return {
    by: async (ctx: CommandContext, args: { delta: number }) => {
      const tab_id = require_tab_id(ctx);
      const count = ctx.count ?? 1;
      const before = await deps.get_zoom(tab_id);
      await apply(tab_id, before, zoom_after_steps(before, args.delta, count), counted_pdf_zoom(args.delta, count));
    },
    set: async (ctx: CommandContext, args: { level: number }) => {
      const tab_id = require_tab_id(ctx);
      const wanted = clamp_zoom(args.level);
      await apply(tab_id, await deps.get_zoom(tab_id), wanted, pdf_zoom_to(wanted));
    },
  };
}

export const browser_zoom_deps: ZoomDeps = {
  get_zoom: (tab_id) => browser.tabs.getZoom(tab_id),
  set_zoom: (tab_id, level) => browser.tabs.setZoom(tab_id, level),
  // With browser_module_pages on, DesertFox's page code makes the PDF viewer answer as a tab with a content script.
  may_be_pdf: async (tab_id) => (await is_locked_page(tab_id)) || !(await has_content_script(tab_id)),
  zoom_pdf: (tab_id, { step, times }) => browser_module_call.call("zoom.apply", { tab_id, step, times }),
};

const handlers = make_zoom_handlers(browser_zoom_deps);

define("zoom.by", {
  label: "Zoom by",
  intent: "Zoom in or out by an amount. A value of 0.1 is ten percent. A count prefix repeats it. The PDF viewer needs the browser module and zooms in steps of its own, one for 0.1 and three for 0.5.",
  params: [{ name: "delta", type: "float" }],
  bridge: false,
  runs_in: "background",
  count: "repeat",
  counts_itself: true,
  run: (ctx, args) => handlers.by(ctx, args),
});

define("zoom.set", {
  name: "zoom",
  label: "Set zoom",
  intent: "Set the page zoom level. A level of 1 is 100%. The level is limited to 0.3 through 5. In the PDF viewer a level of 1 goes back to its automatic fit, with the browser module, and any other level is refused.",
  params: [{ name: "level", type: "float" }],
  bridge: false,
  runs_in: "background",
  run: (ctx, args) => handlers.set(ctx, args),
});
