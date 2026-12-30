// Where the command line opens: the closed set of places, each ui style's default place, and the rule that picks one.
// Its own file, so a new style adds its default here without touching the list of style names.

import type { UiStyleName } from "./ui_style_names.ts";

export const PLACEMENTS = ["bottom", "top", "center"] as const;
export type Placement = (typeof PLACEMENTS)[number];

// The values of the `cmdline_position` setting: `style` takes the style's default.
export const CMDLINE_POSITIONS = ["style", ...PLACEMENTS] as const;
export type CmdlinePosition = (typeof CMDLINE_POSITIONS)[number];

// A style that is not listed opens its line at the bottom.
export const STYLE_PLACEMENTS: Partial<Record<UiStyleName, Placement>> = { modern: "center" };

export const is_placement = (value: unknown): value is Placement => PLACEMENTS.includes(value as Placement);

// The setting wins unless it is `style`. Both come from storage, so an unknown value reads as absent. The style's entry is checked too: a name such as `constructor` reaches the object's prototype.
export function resolve_placement(position: unknown, style_name: unknown): Placement {
  if (is_placement(position)) return position;
  const style_default = STYLE_PLACEMENTS[style_name as UiStyleName];
  return is_placement(style_default) ? style_default : "bottom";
}

// The center card, in the units CSS takes. The in-page host (`src/cmdline/host.ts`) and the module's panel (`browser_module/desertfox-cmdline-panel.js`, plain JS that cannot import this) each write them out, and a test keeps all three equal.
export const CENTER_CARD = { top_vh: 20, width_px: 720, width_vw: 92 } as const;
