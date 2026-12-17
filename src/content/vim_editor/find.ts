// From the focused element to the code editor that holds it.

import { editor_root_of } from "../editable.ts";

export type EditorKind = "cm5";

// The root and kind of the editor around a focused element, through the shadow roots on the way. Undefined for an element in no editor that has an adapter.
export function editor_of(field: Element | null): { kind: EditorKind; root: Element } | undefined {
  const root = field && editor_root_of(field);
  return root ? { kind: "cm5", root } : undefined;
}
