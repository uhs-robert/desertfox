import { define } from "../shared/registry/builtin.ts";
import { browser_tab_split_deps, focus_other_pane, swap_panes } from "../background/tab_split.ts";
import { browser_module_call, read_module_hello } from "../background/browser_module_call.ts";
import type { ModuleArgs } from "../shared/browser_module_protocol.ts";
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

define("pane.close_both", {
  label: "Close both panes",
  intent: "Close both tabs of the split view the tab is in. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: () => pane_call("pane.close_both"),
});

define("pane.resize", {
  label: "Resize pane",
  intent: "Resize the left pane of the split view. Each step is 5 percent. A count multiplies the steps. Needs the browser module.",
  params: [
    { name: "direction", type: "enum", values: ["widen", "narrow"], default: "widen", value_labels: { narrow: "narrower" }, description: { narrow: "Make the left pane narrower." } },
    { name: "steps", type: "int", default: 1, min: 1, max: MAX_RESIZE_STEPS, description: "Move the splitter this many steps." },
  ],
  bridge: false,
  runs_in: "background",
  count: { param: "steps" },
  run: (_ctx, args) => pane_call("pane.resize", { steps: args.direction === "narrow" ? -args.steps : args.steps }),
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

// The fixed words of a core that does not list the kind, or lists it with no pane file that answers it.
const KIND_UNKNOWN: readonly string[] = ["the kind is not on the allow list", "no handler for this kind"];

// What a module from before `pane.focus_toward` can do instead. It has no up, and the page is what is above its one lower pane, DevTools at the bottom.
async function focus_toward_in_old_module(direction: (typeof PANE_FOCUS_DIRECTIONS)[number]): Promise<void> {
  if (direction === "up") return pane_call("pane.focus_region", { region: "page" });
  if (direction === "down" && !(await module_focuses_down())) throw new RuntimeRefusal("The browser module is too old to focus down. Rerun its install script.");
  await pane_call("pane.focus_direction", { direction });
}

define("pane.focus_side", {
  label: "Focus left, right, up or down",
  intent: "Focus the nearest pane on that side. Needs the browser module.",
  params: [{ name: "direction", type: "enum", values: PANE_FOCUS_DIRECTIONS, description: { left: "Focus what is on the left.", right: "Focus what is on the right.", up: "Focus what is above.", down: "Focus what is below." } }],
  bridge: false,
  runs_in: "background",
  run: async (_ctx, args) => {
    const result = await browser_module_call.call("pane.focus_toward", { direction: args.direction });
    if (result.ok) return;
    if (!KIND_UNKNOWN.includes(result.error)) throw new RuntimeRefusal(result.error);
    await focus_toward_in_old_module(args.direction);
  },
});

// A module from before `pane.move` does not know the kind, so the extension refuses for it with a clear reason. With no hello at all, the call gives the usual "Needs the browser module".
async function module_moves_panes(): Promise<boolean> {
  const hello = await read_module_hello();
  return hello === undefined || hello.pane_moves === true;
}

define("pane.move", {
  label: "Move pane",
  intent: "Move what has the focus to one side. A split pane swaps sides, docked DevTools docks there and the sidebar moves there. Down docks DevTools at the bottom. Needs the browser module.",
  params: [{ name: "direction", type: "enum", values: PANE_MOVE_DIRECTIONS, description: { left: "Move it to the left.", right: "Move it to the right.", down: "Dock DevTools at the bottom." } }],
  bridge: false,
  runs_in: "background",
  run: async (_ctx, args) => {
    if (!(await module_moves_panes())) throw new RuntimeRefusal("The browser module is too old to move panes. Rerun its install script.");
    await pane_call("pane.move", { direction: args.direction });
  },
});
