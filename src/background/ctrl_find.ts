// The `ctrl_find` setting off: the shipped normal keys lose `<C-f>` and `<C-g>`, so Firefox keeps its own find. Item and media modes take those keys from normal, so one table is enough.

import type { KeymapConfig } from "../shared/keymap.ts";
import { DEFAULT_SETTINGS } from "../shared/default_settings.ts";

const CTRL_FIND_KEYS = ["<C-f>", "<C-g>"];

// Returns a copy: the shipped keymap is shared between compiles.
export const without_ctrl_find = (shipped: KeymapConfig): KeymapConfig => {
  const normal = Object.fromEntries(Object.entries(shipped.normal ?? {}).filter(([keys]) => !CTRL_FIND_KEYS.includes(keys)));
  return { ...shipped, normal };
};

// The one place the setting meets the shipped keymap: compile, the key editor and the help page all read it here.
export const shipped_keymap_for = (shipped: KeymapConfig, settings: { ctrl_find?: boolean }): KeymapConfig => ((settings.ctrl_find ?? DEFAULT_SETTINGS.ctrl_find) ? shipped : without_ctrl_find(shipped));
