import { define } from "../shared/registry/builtin.ts";
import { browser_last_tab } from "../background/last_tab.ts";
import { record_close_batch } from "../background/close_batches.ts";
import { closes_every_shown_tab } from "../shared/tab_visible.ts";
import { browser_tab_split_deps, focus_other_pane, pair_of, swap_panes } from "../background/tab_split.ts";
import { browser_module_call, KIND_UNKNOWN, module_is_matched, NEEDS_MODULE, read_module_hello } from "../background/browser_module_call.ts";
import type { ModuleArgs, PANE_RESIZE_AXES } from "../shared/browser_module_protocol.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { has_hello_feature, MAX_RESIZE_STEPS, PANE_FOCUS_DIRECTIONS, PANE_MOVE_DIRECTIONS, PANE_REGIONS } from "../shared/browser_module_protocol.ts";
import { require_tab_id } from "./open_target.ts";

define("tab.split_other", {
  label: "Other pane",
  intent: "Move focus to the other tab of the split view the tab is in.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => focus_other_pane(browser_tab_split_deps, require_tab_id(ctx)),
});

define("tab.split_swap", {
  label: "Swap panes",
  intent: "Swap the two tabs of the split view the tab is in.",
  bridge: false,
  runs_in: "background",
  run: (ctx) => swap_panes(browser_tab_split_deps, require_tab_id(ctx)),
});

async function pane_call(kind: string, args: ModuleArgs = {}): Promise<void> {
  const result = await browser_module_call.call(kind, args);
  if (!result.ok) throw new RuntimeRefusal(result.error);
}

// `in_old_module` is what a module from before the kind can do instead.
async function pane_call_or(kind: string, args: ModuleArgs, in_old_module: () => Promise<void>): Promise<void> {
  const result = await browser_module_call.call(kind, args);
  if (result.ok) return;
  if (!KIND_UNKNOWN.includes(result.error)) throw new RuntimeRefusal(result.error);
  await in_old_module();
}

// The pane commands below change the window, which only the browser module can do. Each refuses with "Needs the browser module" when the module is absent or off, and with the module's own text when it cannot do the call.
define("pane.split", {
  label: "Split view",
  intent: "Split the window with a new tab or with the next tab. Needs the browser module.",
  params: [{ name: "with", type: "enum", values: ["new", "next"], default: "new", value_labels: { next: "with the next tab" }, description: { next: "Split with the tab after this one, and open no new tab." } }],
  bridge: false,
  runs_in: "background",
  run: (_ctx, args) => pane_call(args.with === "next" ? "pane.split_next_tab" : "pane.split_new_tab"),
});

define("pane.unsplit", {
  label: "Unsplit",
  intent: "End the split view the tab is in and keep both tabs. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: () => pane_call("pane.unsplit"),
});

const shown_flags = async (window_id: number) => (await browser.tabs.query({ windowId: window_id })).map((tab) => ({ id: tab.id!, active: tab.active, hidden: tab.hidden ?? false }));

define("pane.close_both", {
  label: "Close both panes",
  intent: "Close both tabs of the split view the tab is in. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: async (ctx) => {
    if (!(await module_is_matched())) throw new RuntimeRefusal(NEEDS_MODULE);
    const { current, other } = await pair_of(browser_tab_split_deps, require_tab_id(ctx));
    await browser_last_tab.before_close(current.window_id, [current.id, other.id], async (outcome, fresh_ids) => {
      // Only the module's close lets Firefox ask before the window closes (a private download, `browser.tabs.warnOnClose`).
      const takes_window = outcome === "closes_window" && closes_every_shown_tab(await shown_flags(current.window_id), fresh_ids);
      // Not the module's close for the rest: it answers while a page still asks whether to leave, and the rule needs to know when the close has ended.
      return record_close_batch(fresh_ids, () => (takes_window ? pane_call("pane.close_both") : browser.tabs.remove(fresh_ids)));
    });
  },
});

// No module needed: the tab that runs it stays, so the window never closes.
define("pane.close_other", {
  label: "Close other pane",
  intent: "Close the other tab of the split view the tab is in. The tab you are on stays and keeps the focus.",
  bridge: false,
  runs_in: "background",
  run: async (ctx) => {
    const { current, other } = await pair_of(browser_tab_split_deps, require_tab_id(ctx));
    await browser_last_tab.before_close(current.window_id, [other.id], (_outcome, fresh_ids) => record_close_batch(fresh_ids, () => browser.tabs.remove(fresh_ids)));
  },
});

const RESIZES: Record<"widen" | "narrow" | "taller" | "shorter", { axis: (typeof PANE_RESIZE_AXES)[number]; sign: 1 | -1 }> = {
  widen: { axis: "width", sign: 1 },
  narrow: { axis: "width", sign: -1 },
  taller: { axis: "height", sign: 1 },
  shorter: { axis: "height", sign: -1 },
};

define("pane.resize", {
  label: "Resize pane",
  intent: "Resize the pane with the focus. It works on a page of a split view, docked DevTools, the sidebar panel or the vertical tab strip. Each step is 5 percent. A count multiplies the steps. Needs the browser module.",
  params: [
    {
      name: "direction",
      type: "enum",
      values: ["widen", "narrow", "taller", "shorter"],
      default: "widen",
      value_labels: { narrow: "narrower" },
      description: { narrow: "Make the pane narrower, or DevTools at the bottom shorter.", taller: "Make the pane taller.", shorter: "Make the pane shorter." },
    },
    { name: "steps", type: "int", default: 1, min: 1, max: MAX_RESIZE_STEPS, description: "Move the border this many steps." },
  ],
  bridge: false,
  runs_in: "background",
  count: { param: "steps" },
  run: (_ctx, args) => {
    const { axis, sign } = RESIZES[args.direction];
    const steps = sign * args.steps;
    return pane_call_or("pane.resize_focused", { axis, steps }, async () => {
      if (axis === "height") throw new RuntimeRefusal("The browser module is too old to change the height. Run :browser_module.update, then restart Firefox.");
      // The left pane of a split view, and a refusal with no split.
      await pane_call("pane.resize", { steps });
    });
  },
});

define("pane.focus", {
  label: "Focus region",
  intent: "Move the focus to the sidebar, page, other pane or DevTools. Needs the browser module.",
  params: [{ name: "region", type: "enum", values: PANE_REGIONS, value_labels: { devtools: "DevTools" }, description: { sidebar: "Focus the sidebar, or go back to the page from it.", page: "Focus the page.", split: "Focus the other pane of the split view.", devtools: "Focus the docked DevTools." } }],
  bridge: false,
  runs_in: "background",
  run: (_ctx, args) => pane_call("pane.focus_region", { region: args.region }),
});

define("pane.equalize", {
  label: "Equal panes",
  intent: "Give the two panes of the split view equal widths. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: () => pane_call("pane.equalize"),
});

// A module from before the `pane_focus_down` bit would read down as no direction, so the extension refuses for it.
async function module_focuses_down(): Promise<boolean> {
  const hello = await read_module_hello();
  return hello === undefined || has_hello_feature(hello, "pane_focus_down");
}

// What a module from before `pane.focus_toward` can do instead. It has no up, and the page is what is above its one lower pane, DevTools at the bottom.
async function focus_toward_in_old_module(direction: (typeof PANE_FOCUS_DIRECTIONS)[number]): Promise<void> {
  if (direction === "up") return pane_call("pane.focus_region", { region: "page" });
  if (direction === "down" && !(await module_focuses_down())) throw new RuntimeRefusal("The browser module is too old to focus down. Run :browser_module.update, then restart Firefox.");
  await pane_call("pane.focus_direction", { direction });
}

define("pane.focus_side", {
  label: "Focus left, right, up or down",
  intent: "Focus the nearest pane on that side. Needs the browser module.",
  params: [{ name: "direction", type: "enum", values: PANE_FOCUS_DIRECTIONS, description: { left: "Focus what is on the left.", right: "Focus what is on the right.", up: "Focus what is above.", down: "Focus what is below." } }],
  bridge: false,
  runs_in: "background",
  run: (_ctx, args) => pane_call_or("pane.focus_toward", { direction: args.direction }, () => focus_toward_in_old_module(args.direction)),
});

// A module from before `pane.move` does not know the kind, so the extension refuses for it with a clear reason. With no hello at all, the call gives the usual "Needs the browser module".
async function module_moves_panes(): Promise<boolean> {
  const hello = await read_module_hello();
  return hello === undefined || has_hello_feature(hello, "pane_moves");
}

define("pane.move", {
  label: "Move pane",
  intent: "Move what has the focus to one side. A split pane swaps sides, docked DevTools docks there and the sidebar moves there. Down docks DevTools at the bottom. Needs the browser module.",
  params: [{ name: "direction", type: "enum", values: PANE_MOVE_DIRECTIONS, description: { left: "Move it to the left.", right: "Move it to the right.", down: "Dock DevTools at the bottom." } }],
  bridge: false,
  runs_in: "background",
  run: async (_ctx, args) => {
    if (!(await module_moves_panes())) throw new RuntimeRefusal("The browser module is too old to move panes. Run :browser_module.update, then restart Firefox.");
    await pane_call("pane.move", { direction: args.direction });
  },
});
