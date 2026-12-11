// The register store lives in the background, and every tab reaches it by message. The engine keeps the registers it needs for one key, and this file fills them from the store and writes the engine's yanks back.

import type { Register, RegisterWrite } from "../../shared/vim_edit/index.ts";
import type { RegisterRead, RegisterYank } from "../../shared/messages/content.ts";
import { best_effort, refused_as } from "../../shared/swallow.ts";

declare const browser: MessagingBrowser;

// The store holds text only. A register of whole lines is stored with a trailing line break, as a linewise yank reaches the clipboard, and read back the same way.
const to_stored = (register: Register): string => (register.linewise ? `${register.text}\n` : register.text);
// The last register this frame wrote, with the stored text it became. The text alone cannot tell a charwise register that ends in a line break from a linewise one, so a read of that same text gives the written kind back.
let last_written: { stored: string; register: Register } | undefined;
// The last write still on its way to the store. A read waits for it, so it never sees a value older than the last write.
let writing: Promise<unknown> = Promise.resolve();

export const from_stored = (text: string): Register => (last_written?.stored === text ? last_written.register : text.endsWith("\n") ? { text: text.slice(0, -1), linewise: true } : { text, linewise: false });

// What the store holds for a register, or nothing for an empty register, a macro or a name it refuses.
export async function read_stored(name: string): Promise<Register | undefined> {
  await writing;
  const value = await refused_as(browser.runtime.sendMessage({ type: "register_read", name } satisfies RegisterRead), undefined);
  return typeof value === "string" && value !== "" ? from_stored(value) : undefined;
}

// The store knows the unnamed register and `a` to `z`. The engine's numbered and small-delete registers stay in the engine: no key reaches them, because a register name after `"` is a letter or a symbol.
// One write per command: the text goes to the named register, if one was typed, and to the unnamed one.
export function write_stored(wrote: readonly RegisterWrite[]): void {
  const unnamed = wrote.find(({ name }) => name === '"');
  if (!unnamed) return;
  const named = wrote.find(({ name }) => /^[a-z]$/.test(name));
  const stored = to_stored(unnamed.register);
  last_written = { stored, register: unnamed.register };
  writing = best_effort(browser.runtime.sendMessage({ type: "register_yank", name: named?.name ?? "", text: stored } satisfies RegisterYank));
}
