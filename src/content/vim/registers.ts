// The register store lives in the background, and every tab reaches it by message. The engine keeps the registers it needs for one key, and this file fills them from the store and writes the engine's yanks back.

import type { Register, RegisterWrite } from "../../shared/vim_edit/index.ts";
import type { RegisterRead } from "../../shared/messages/content.ts";
import { best_effort, refused_as } from "../../shared/swallow.ts";
import { yank_message } from "../../shared/vim_session/yank_message.ts";
import { deepest_focused_element } from "../editable.ts";

declare const browser: MessagingBrowser;

// The last write still on its way to the store. A read waits for it, so it never sees a value older than the last write.
let writing: Promise<unknown> = Promise.resolve();

// What the store holds for a register, or nothing for an empty register, a macro or a name it refuses. The store keeps the kind with the text, so any frame reads it back as written.
export async function read_stored(name: string): Promise<Register | undefined> {
  await writing;
  const value = await refused_as(browser.runtime.sendMessage({ type: "register_read", name } satisfies RegisterRead), undefined);
  return value && !Array.isArray(value) && (value.text !== "" || value.linewise) ? value : undefined;
}

// The store knows the unnamed register, `a` to `z` and the clipboard. The engine's numbered and small-delete registers stay in the engine: no key reaches them, because a register name after `"` is a letter or a symbol.
// One write per command: the text goes to the register that was typed, if any, and to the unnamed one.
export function write_stored(wrote: readonly RegisterWrite[]): void {
  // The placeholder of an atomic inline in a contenteditable box (`vim_rich`) is no text to put back. A real U+FFFC in a text field stays.
  // A block keeps the column of a chip as a space, so its rows stay aligned.
  // A text field inside a contenteditable host reports isContentEditable too, and its U+FFFC is real text.
  const focused = deepest_focused_element() as HTMLElement | null;
  const in_rich_box = focused?.isContentEditable && focused.localName !== "input" && focused.localName !== "textarea";
  const message = yank_message(wrote);
  if (message) writing = best_effort(writing.then(() => browser.runtime.sendMessage({ ...message, text: message.text.replace(/\ufffc/g, (char) => (in_rich_box ? (message.block === undefined ? "" : " ") : char)) })));
}
