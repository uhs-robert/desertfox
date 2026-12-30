// A field seen as secret stays secret, because a "show password" toggle turns the same field into `type=text`.
// Kept on the global that the bundles of a frame share, since each bundle has its own copy of this module and may load after the toggle.
const seen_secret = ((globalThis as { desertfox_secret?: WeakSet<Element> }).desertfox_secret ??= new WeakSet());

const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+)(?:\s|$)/i;

// The one test for a field whose text is never recorded. Recorders and register writes call it, so the rule has one home.
// `type` defaults to the field's own now. A caller that read `type` and `autocomplete` earlier passes them, for a field that changed since.
// An empty `autocomplete` falls back to the attribute: Firefox answers "" from the property for `one-time-code` and `cc-csc`.
export function is_secret_field(field: Element | null, type = (field as HTMLInputElement | null)?.type, autocomplete?: string): boolean {
  // By name, not by constructor: a field of a same-origin frame, or one that moved between documents, is an instance of another window's.
  if (!field || !/^(?:input|textarea)$/.test(field.localName)) return false;
  // A field with no attribute is tested as the text "null", which matches nothing.
  if (type === "password" || SECRET_AUTOCOMPLETE.test(autocomplete || field.getAttribute("autocomplete")!)) seen_secret.add(field);
  return seen_secret.has(field);
}
