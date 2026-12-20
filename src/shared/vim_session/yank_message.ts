// The register message for what one key wrote, the same for every host: the register the user typed (`a` to `z`, or `+` for the clipboard, which the store writes), and the text of the unnamed register.

import type { RegisterWrite } from "../vim_edit/index.ts";
import type { RegisterYank } from "../messages/content.ts";

export function yank_message(wrote: readonly RegisterWrite[]): RegisterYank | undefined {
  const unnamed = wrote.find(({ name }) => name === '"');
  if (!unnamed) return undefined;
  const name = wrote.find((write) => /^[a-z+]$/.test(write.name))?.name ?? "";
  const { text, linewise, block } = unnamed.register;
  return { type: "register_yank", name, text, linewise, ...(block !== undefined && { block }) };
}
