// The `text` bundle: records the text typed in an insert session and writes it back for `.`. It loads on the first input event in a text field.

import type { BundleHostApi } from "../bundle_host.ts";
import { RuntimeRefusal } from "../../shared/command.ts";
import type { RegisterRead } from "../../shared/messages/content.ts";
import { register_text } from "../../shared/register_names.ts";
import { deepest_focused_element } from "../editable.ts";
import { write_into_field } from "../lib/field_writer.ts";
import { take_text_entry } from "../lib/entry.ts";
import { read_field_text } from "../lib/field_text.ts";
import { create_text_recorder } from "./recorder.ts";
import { is_secret_field } from "../lib/secret_field.ts";

declare const browser: MessagingBrowser;

type TextWindow = { desertfox_host: BundleHostApi; desertfox_text_ready?: true };
const page = window as unknown as TextWindow;

// A second run would listen twice for nothing.
if (!page.desertfox_text_ready) {
  page.desertfox_text_ready = true;
  const host = page.desertfox_host;
  const recorder = create_text_recorder({
    is_secret_: is_secret_field,
    take_entry_: take_text_entry,
    read_text_: read_field_text,
    record_: (invocations) => void browser.runtime.sendMessage({ type: "record_step", invocations, outcome: { ok: true } }),
  });
  host.register_handler_("text.input", (args) => {
    // A cancelled answer tells the content script that no session is open, so the next edit comes through.
    return recorder.on_input_(args.field_, args.before_, args.type_, args.autocomplete_) ? undefined : { ok: true, cancelled: true };
  });
  host.register_handler_("text.flush", (args) => recorder.flush_(args.after_));
  host.register_handler_("register.paste", async (args) => {
    const name = args.name as string;
    const target = deepest_focused_element();
    const value = await browser.runtime.sendMessage({ type: "register_read", name } satisfies RegisterRead);
    if (Array.isArray(value)) throw new RuntimeRefusal(`Register ${name} holds a macro, not text`);
    const text = value === undefined ? "" : register_text(value);
    if (text === "") throw new RuntimeRefusal(`Register ${name} is empty`);
    // The read is async and keys are not held, so focus may have moved on to a field the user did not paste into.
    if (deepest_focused_element() !== target) throw new RuntimeRefusal("Focus moved while the register was read");
    // Escape in a contenteditable body leaves it focused, so the same-field check passes after insert mode ended.
    if (host.get_mode() !== "insert") throw new RuntimeRefusal("Insert mode ended while the register was read");
    // Outside `while_replaying`: the text joins the insert session that `.` repeats, as a paste from the keyboard would.
    write_into_field(text, host.last_blurred_());
  });
  host.register_handler_("text.insert", (args) => recorder.while_replaying_(() => write_into_field(args.text as string, host.last_blurred_())));
  // Escape and a click both blur the field. A tab that goes away flushes on the way out, as far as the message gets through.
  // Not `recorder.flush_` itself, which would take the event as the field's text.
  const flush_now = () => recorder.flush_();
  window.addEventListener("focusout", flush_now, true);
  window.addEventListener("pagehide", flush_now);
}
