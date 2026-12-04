// The `ctrl_find` setting off: the shipped normal keys lose `<C-f>`, `<C-g>` and `<CS-g>`, so Firefox keeps its own find. Item and media modes take those keys from normal, so one table is enough.

import type { KeymapConfig } from "../shared/keymap.ts";
import { DEFAULT_SETTINGS } from "../shared/default_settings.ts";

const CTRL_FIND_KEYS = ["<C-f>", "<C-g>", "<CS-g>"];

// Returns a copy: the shipped keymap is shared between compiles.
export const without_ctrl_find = (shipped: KeymapConfig): KeymapConfig => {
  const normal = Object.fromEntries(Object.entries(shipped.normal ?? {}).filter(([keys]) => !CTRL_FIND_KEYS.includes(keys)));
  return { ...shipped, normal };
};

// The one place the setting meets the shipped keymap. Compile and the key editor rows (which the help page reads) call it.
export const shipped_keymap_for = (shipped: KeymapConfig, settings: { ctrl_find?: boolean }): KeymapConfig => ((settings.ctrl_find ?? DEFAULT_SETTINGS.ctrl_find) ? shipped : without_ctrl_find(shipped));
