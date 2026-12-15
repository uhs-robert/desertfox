// The caret host of `vim_virtual/draw.ts`: a manual popover that shows with a view, hides without one and shows again on request.

import assert from "node:assert/strict";
import { test } from "node:test";
import { create_caret_drawing } from "../../src/content/vim_virtual/draw.ts";
import type { CaretView } from "../../src/content/vim_virtual/draw.ts";

function install_fake_page() {
  const calls: string[] = [];
  let open = false;
  const box = { left: 0, top: 0, width: 100, height: 20 };
  const element = () => ({
    style: {} as Record<string, string>,
    textContent: "",
    attachShadow: () => ({ append: () => undefined }),
    setAttribute: (name: string) => calls.push(`attribute ${name}`),
    getBoundingClientRect: () => ({ ...box }),
    matches: () => open,
    showPopover: () => ((open = true), calls.push("show")),
    hidePopover: () => ((open = false), calls.push("hide")),
    popover: "",
  });
  const root = {
    append: () => calls.push("append"),
    querySelector: () => ((root as { found?: boolean }).found ? {} : null),
    found: false,
  };
  const frames: (() => void)[] = [];
  Object.assign(globalThis, {
    document: {
      documentElement: root,
      createElement: (tag: string) => {
        if (tag === "style") return { ...element(), setAttribute: () => calls.push("reset style") };
        return element();
      },
    },
    getComputedStyle: () => ({ getPropertyValue: () => "", color: "red", textAlign: "left", paddingLeft: "0px", borderLeftWidth: "0px" }),
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    cancelAnimationFrame: () => undefined,
  });
  return { calls, frames };
}

const field = { type: "email", value: "ab", getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }), scrollLeft: 0, clientWidth: 100, closest: () => null };

test("the caret host is a manual popover that shows with a view, shows again on request and hides without a view", () => {
  const { calls } = install_fake_page();
  let view: CaretView | undefined = { field: field as unknown as HTMLInputElement, start: 0, end: 0, insert: false };
  const drawing = create_caret_drawing(() => view);
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide|reset/.test(call)), ["reset style", "show"], "the first draw resets the backdrop and shows the popover");
  calls.length = 0;
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), [], "a redraw does not show it again");
  drawing.show_again();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), ["hide", "show"], "show_again moves the host to the top of the top layer");
  calls.length = 0;
  view = undefined;
  drawing.wake();
  assert.deepEqual(calls.filter((call) => /show|hide/.test(call)), ["hide"], "no view hides the popover");
});
