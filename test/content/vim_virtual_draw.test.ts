// The caret host of `vim_virtual/draw.ts`: a manual popover that shows with a view, hides without one and shows again on request.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_caret_drawing } from "../../src/content/vim_virtual/draw.ts";
import { LAYERS } from "../../src/shared/layers.ts";
import type { CaretView } from "../../src/content/vim_virtual/draw.ts";

function install_fake_page() {
  const calls: string[] = [];
  let open = false;
  const refusals = { show: false };
  const box = { left: 0, top: 0, width: 100, height: 20 };
  const element = () => ({
    style: {} as Record<string, string>,
    textContent: "",
    attachShadow: () => ({ append: () => undefined }),
    setAttribute: (name: string) => calls.push(`attribute ${name}`),
    getBoundingClientRect: () => ({ ...box }),
    matches: () => open,
    showPopover: () => (refusals.show ? undefined : ((open = true), calls.push("show"))),
    hidePopover: () => ((open = false), calls.push("hide")),
    popover: "",
  });
  // An open mode badge host above the caret layer, found by layer attribute like the real page does.
  const badge = {
    parentElement: null as unknown,
    getAttribute: () => String(LAYERS.mode_badge),
    matches: () => badge_open,
    hidePopover: () => ((badge_open = false), calls.push("hide badge")),
    showPopover: () => ((badge_open = true), calls.push("show badge")),
    dispatchEvent: () => calls.push("restacked badge"),
  };
  let badge_open = true;
  const root = {
    append: (node: { parentElement?: unknown }) => {
      node.parentElement = root;
      calls.push("append");
    },
    querySelector: () => null,
    querySelectorAll: () => [caret_host, badge],
  };
  let caret_host: unknown;
  const created_elements: { style: Record<string, string> }[] = [];
  const frames: (() => void)[] = [];
  Object.assign(globalThis, {
    document: {
      documentElement: root,
      createElement: (tag: string) => {
        if (tag === "style") return { ...element(), setAttribute: () => calls.push("reset style") };
        const created = { ...element(), parentElement: null, getAttribute: () => String(LAYERS.hints), dispatchEvent: () => undefined };
        caret_host ??= created;
        created_elements.push(created);
        return created;
      },
    },
    getComputedStyle: () => ({ getPropertyValue: () => "", color: "red", textAlign: "left", paddingLeft: "0px", borderLeftWidth: "0px" }),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: () => undefined,
  });
  return { calls, frames, refusals, cell: () => created_elements[1]! };
}

const field = { type: "email", value: "ab", getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }), scrollLeft: 0, clientWidth: 100, closest: () => null };

test("the caret host is a manual popover that shows with a view, shows again on request and hides without a view", () => {
  const { calls } = install_fake_page();
  let view: CaretView | undefined = { field: field as unknown as HTMLInputElement, start: 0, end: 0, insert: false };
  const drawing = create_caret_drawing(() => view);
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide|reset/.test(call)), ["reset style", "show", "hide badge", "show badge"], "the first draw resets the backdrop and shows the popover below the open badge");
  calls.length = 0;
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), [], "a redraw does not show it again");
  drawing.show_again();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), ["hide", "show", "hide badge", "show badge"], "show_again lands on the top layer below the open badge");
  calls.length = 0;
  view = undefined;
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), ["hide"], "no view hides the popover");
});

test("a show that the page cancels hides the cell, so no caret stays at old coordinates", () => {
  const { refusals, cell } = install_fake_page();
  const drawing = create_caret_drawing(() => ({ field: field as unknown as HTMLInputElement, start: 0, end: 0, insert: false }));
  drawing.wake();
  assert.notEqual(cell().style.cssText, "display: none", "the first draw shows the cell");
  drawing.show_again();
  refusals.show = true;
  drawing.show_again();
  assert.equal(cell().style.cssText, "display: none", "the refused show hides the cell");
});
