// The chords the keymap's `window` table may bind. The browser module takes them in the whole window, text fields and Firefox's own UI included, so a plain character, a Shift key and a Meta chord stay out.

import { parse_sequence } from "./notation.ts";

// One key token with Ctrl or Alt, in the order the tokens spell the modifiers. The core of the browser module holds a copy (test/browser_module/window_keys.test.ts).
export const is_window_chord = (token: string): boolean => /^<(?:AC?|C)S?-[^\s\p{Cc}\p{Cf}]{1,20}>$/u.test(token);

// Why a key of the `window` table cannot be bound, or undefined when it can.
export function window_chord_problem(sequence: string): string | undefined {
  const { tokens, error } = parse_sequence(sequence);
  if (error !== undefined) return error;
  if (tokens.length !== 1) return "a window key is one chord, not a sequence";
  return is_window_chord(tokens[0]!) ? undefined : "a window key is one chord with Ctrl or Alt";
}
