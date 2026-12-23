import type { Invocation } from "../../shared/invocation.ts";

export type TextRecorderDeps = {
  is_secret_: (field: Element | null, type?: string, autocomplete?: string) => boolean;
  take_entry_: (field: Element | null) => Invocation | undefined;
  read_text_: (field: Element) => string;
  // Gets the steps of one finished insert session: the entry, if a command focused the field, then `text.insert`.
  record_: (steps: Invocation[]) => void;
};

type Session = { field_: Element; before_: string; entry_: Invocation | undefined };

// What the edit put in, from the common prefix and suffix of the field's text before and after. A deletion puts in nothing.
// Comparing the text, not modelling each input event, covers word and forward delete, a selection replaced, a paste, IME and autocorrect with one rule.
// One contiguous edit is the model: text between two edits far apart in the field comes along with the second.
// A cut never lands inside a surrogate pair, so an emoji typed before an equal-looking one does not leave lone halves.
export function inserted_text(before: string, after: string): string {
  const is_high_surrogate = (unit: string | undefined) => unit !== undefined && unit >= "\ud800" && unit <= "\udbff";
  const is_low_surrogate = (unit: string | undefined) => unit !== undefined && unit >= "\udc00" && unit <= "\udfff";
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  if (is_high_surrogate(after[prefix - 1])) prefix--;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  if (is_low_surrogate(after[after.length - suffix])) suffix--;
  return after.slice(prefix, after.length - suffix);
}

// One insert session is the edits made in one field, from the text before its first edit to a flush. The caller flushes on every event that ends it.
export function create_text_recorder(deps: TextRecorderDeps) {
  let session: Session | undefined;
  let replaying = false;

  // `after` is the field's text when the session ended, for a caller that read it before the flush ran. Without it the field is read now.
  function flush(after?: string): void {
    const ended = session;
    session = undefined;
    if (!ended || deps.is_secret_(ended.field_)) return;
    const text = inserted_text(ended.before_, after ?? deps.read_text_(ended.field_));
    if (text !== "") deps.record_([...(ended.entry_ ? [ended.entry_] : []), { id: "text.insert", args: { text } }]);
  }

  // `before` is the field's text before the edit that fired this call. It answers whether a session took the edit, so the caller does not wait on a session that never opened.
  // `type` and `autocomplete` are the field's at the edit, which count even when the field has changed since.
  function on_input(field: Element, before: string, type?: string, autocomplete?: string): boolean {
    if (replaying) return false;
    if (session && session.field_ !== field) flush();
    if (deps.is_secret_(field, type, autocomplete)) return false;
    session ??= { field_: field, before_: before, entry_: deps.take_entry_(field) };
    return true;
  }

  // The replay's own input events must not start a session, or a count would grow the text it repeats.
  function while_replaying(write: () => void): void {
    replaying = true;
    try {
      write();
    } finally {
      replaying = false;
    }
  }

  return { on_input_: on_input, flush_: flush, while_replaying_: while_replaying };
}
