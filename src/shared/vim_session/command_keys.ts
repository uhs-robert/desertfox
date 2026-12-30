// The keys of each command. `vim.move` reads its unit, direction and `big` flag, and the rest read one enum value.
// A unit has the key forward and the key back, and `big` makes the last letter a capital (`w` to `W`, `ge` to `gE`).
const MOVES: Record<string, readonly [forward: string, back?: string]> = {
  char: ["l", "h"],
  line: ["j", "k"],
  row: ["gj", "gk"],
  row_start: ["g0"],
  row_first: ["g^"],
  row_end: ["g$"],
  word: ["w", "b"],
  word_end: ["e", "ge"],
  line_start: ["0"],
  line_first: ["^"],
  line_end: ["$"],
  start: ["gg"],
  end: ["G"],
  find_repeat: [";", ","],
  pair: ["%"],
  paragraph: ["}", "{"],
};
export const INSERT_KEYS: Record<string, string> = { here: "i", after: "a", line_start: "I", line_end: "A", below: "o", above: "O" };
export const VISUAL_KEYS: Record<string, string> = { char: "v", line: "V", block: "<C-v>" };
export const OPERATOR_KEYS: Record<string, string> = { delete: "d", change: "c", yank: "y" };
export const EDIT_KEYS: Record<string, string> = { delete_char: "x", delete_char_back: "X", delete_to_end: "D", change_to_end: "C", change_char: "s", change_line: "S", yank_line: "Y", join: "J", toggle_case: "~" };

export type Args = Record<string, unknown>;

export function move_keys(args: Args): string[] {
  const [forward, back] = MOVES[args.unit as string]!;
  const key = (args.direction === "back" ? back : undefined) ?? forward;
  return [...(args.big === true && /^word/.test(args.unit as string) ? key.replace(/.$/, (last) => last.toUpperCase()) : key)];
}

// `*` and `#` search for the word under the caret, `n` and `N` repeat the search. Backward turns `*` into `#` and `n` into `N`.
export const search_keys = (args: Args): string[] => [(args.last === true ? "nN" : "*#")[args.direction === "back" ? 1 : 0]!];

export const find_keys = (args: Args): string[] => [(args.direction === "back" ? "FT" : "ft")[args.till === true ? 1 : 0]!, args.char as string];
