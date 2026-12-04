// The hand-off between the command line page and its lazy keys panel chunk (`keys_panel.ts`). The chunk is a separate script, so it passes its factory through a global of this name.

import type { CmdlineOpened } from "../shared/messages/index.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";

export const KEYS_PANEL_FILE = "cmdline_keys.js";
export const KEYS_PANEL_GLOBAL = "desertfox_cmdline_keys";

export type KeysPanelDeps = {
  // The element above the list. The panel draws in a shadow root of it.
  host_: HTMLElement;
  // The panel reads the commands and the resolved list trees (the raw `list` tree tells the kind's own keys from the shared ones) from what the background sent.
  opened_: CmdlineOpened;
  // The keymap mode of the row kind the keys act for, such as `list_tab`. Read each time the panel draws, because the kind follows the highlighted row.
  mode_name_: () => string;
  // For the panel's delay, the prefixes that show none, and the border.
  keymap_: CompiledKeymap | undefined;
  // The label of the key that opens the panel, which the footer says closes it.
  close_key_: string | undefined;
  // The panel changed the height of the page, so the frame must follow.
  resized_: () => void;
};

export type KeysPanel = {
  show_all_: () => void;
  // The keys typed so far of a half-typed sequence, or undefined when the sequence ended. The panel shows after the delay.
  follow_prefix_: (typed: string[] | undefined) => void;
  close_: () => void;
  // True while the full panel is up. A prefix panel does not count.
  is_open_: () => boolean;
  // True while any panel is drawn, a prefix panel too.
  is_shown_: () => boolean;
};
