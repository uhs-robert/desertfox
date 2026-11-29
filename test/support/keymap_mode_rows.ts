// Popup tables each validator of the state's `keymap_modes` must drop whole: the protocol's `keymap_modes_of` and the module core's copy.
import { MAX_KEY_ROWS, MAX_SEQUENCE_KEYS } from "../../src/shared/browser_module_protocol.ts";

const row = (keys: string[], op: string) => ({ keys, op });

export const BAD_POPUP_TABLES: readonly unknown[] = [
  [row(["g"], "first"), row(["g", "g"], "first")],
  [row(["j"], "down"), row(["j"], "up")],
  [row(["j k"], "down")],
  [row(["‮"], "down")],
  [row([""], "down")],
  [row([], "down")],
  [row(Array.from({ length: MAX_SEQUENCE_KEYS + 1 }, () => "a"), "down")],
  Array.from({ length: MAX_KEY_ROWS + 1 }, (_, index) => row([`F${index}`], "down")),
  [{ keys: "j", op: "down" }],
  [{ keys: ["j"], op: 3 }],
  ["j"],
  "junk",
];
