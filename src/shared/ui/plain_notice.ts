// What a notice says on the tab page of another add-on, whose script reads every notice DesertFox draws there.

import type { ToastKind } from "../messages/tab.ts";

const PLAIN_NOTICE: Record<ToastKind, string> = { error: "Failed", warning: "Refused", info: "Done", success: "Done" };
// The place of a find match holds numbers only (`describe_match`), and the add-on can count the matches itself.
const MATCH_PLACE = /^\d+ of \d+(?:, wrapped)?(?: \((?:not a regex|too slow as a regex), searched as text\))?$/;

// The copy notice of the module and of a page say the same words, from the count alone.
export const copied_chars_text = (n: number | undefined): string | undefined => (n === undefined || n < 1 ? undefined : `Copied ${n} character${n === 1 ? "" : "s"}`);

// A caller's message can hold a copied text, a name or an address, and the message alone does not say which part. So the caller of a copy passes the count it knows, and a find match keeps its numbers. Every other notice shows its kind in a word.
export function plain_notice_text(message: string, kind: ToastKind, copied_chars?: number): string {
  return copied_chars_text(copied_chars) ?? (MATCH_PLACE.test(message) ? message : PLAIN_NOTICE[kind]);
}
