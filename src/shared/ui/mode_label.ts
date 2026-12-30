// What the mode indicator says. Pure, so it is testable without a DOM.

import type { ModeIndicator } from "../index.ts";
import type { BadgeMode } from "../command.ts";

export const VIM_LABELS = { vim: "VIM [N]", vim_insert: "VIM [I]", vim_visual: "VIM [V]", vim_visual_line: "VIM [VL]", vim_visual_block: "VIM [VB]", vim_replace: "VIM [R]" };
const MODE_LABELS: Partial<Record<BadgeMode, string>> = { ...VIM_LABELS, normal: "NORMAL", insert: "INSERT", ignore: "IGNORE", caret: "CARET", visual: "VISUAL", visual_line: "V-LINE", media: "MEDIA", grab: "GRAB", item: "ITEM", item_visual: "VISUAL" };

export type BadgeState = { mode: BadgeMode; pass_next: boolean; setting: ModeIndicator; recording: string | undefined; site_label?: string | undefined; count?: number | undefined };

// Hint and command line modes draw their own surface, so they get no label here. Content hides the badge for them before it asks for this, so a hint press does not load the bundle.
export function mode_label(mode: BadgeMode, pass_next_armed: boolean, setting: ModeIndicator, recording?: string, site_label?: string, count?: number): string | undefined {
  const label = setting === "off" ? undefined : pass_next_armed ? "PASS" : site_label ?? (mode === "normal" && setting === "not_normal" ? undefined : mode === "item_visual" && count ? `VISUAL ${count}` : MODE_LABELS[mode]);
  // A recording shows whatever the setting says, because keys are being kept.
  return recording === undefined ? label : `${label ?? ""} recording @${recording}`.trim();
}
