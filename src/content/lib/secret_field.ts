// A field seen as secret stays secret, because a "show password" toggle turns the same field into `type=text`.
const seen_secret = new WeakSet<Element>();

const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+)(?:\s|$)/i;

// The one test for a field whose text is never recorded. Recorders and register writes call it, so the rule has one home.
// `type` defaults to the field's own now. A caller that read `type` and `autocomplete` earlier passes them, for a field that changed since.
// An empty `autocomplete` falls back to the attribute: Firefox answers "" from the property for `one-time-code` and `cc-csc`.
export function is_secret_field(field: Element | null, type = (field as HTMLInputElement | null)?.type, autocomplete?: string): boolean {
  // By name, not by constructor: a field of a same-origin frame, or one that moved between documents, is an instance of another window's.
  if (!field || !/^(?:input|textarea)$/.test(field.localName)) return false;
  if (type === "password" || SECRET_AUTOCOMPLETE.test(autocomplete || (field.getAttribute("autocomplete") ?? ""))) seen_secret.add(field);
  return seen_secret.has(field);
}
