// The keymap's `window` table: the chords the browser module takes in the whole window. It is a keymap section and no mode, and it stays out of KEYMAP_MODES, whose list content.js and the locked page shim can reach.
import { KEYMAP_MODES, type KeymapMode } from "./keymap.ts";
import type { CompiledKeymap } from "./prefix_tree.ts";

// The command a window key runs. The module runs the pane move itself and takes no other.
export const WINDOW_COMMAND_ID = "pane.focus_side";

// Every section of a keymap file that binds keys.
export const KEYMAP_TABLES: readonly KeymapMode[] = [...KEYMAP_MODES, "window"];

// The keymap as the lists of keys show it. While the module takes the window keys, a chord of theirs runs nothing else, so the other tables leave it out. Ignore mode keeps its own, since the module leaves an ignored page its keys. With no such module the window table does nothing, so it goes instead.
export function shown_keymap(keymap: CompiledKeymap, takes_window_keys: boolean): CompiledKeymap {
  const { window, ...modes } = keymap.modes;
  if (!window || !takes_window_keys) return { ...keymap, modes };
  const covered = new Set(Object.keys(window.children));
  const shown = Object.entries(modes).map(([mode, root]) => {
    if (mode === "ignore" || !Object.keys(root.children).some((token) => covered.has(token))) return [mode, root];
    return [mode, { ...root, children: Object.fromEntries(Object.entries(root.children).filter(([token]) => !covered.has(token))) }];
  });
  return { ...keymap, modes: { ...Object.fromEntries(shown), window } };
}
