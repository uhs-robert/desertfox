// From a focused element to the code editor that holds it, and the adapter of its kind.

import { editor_root_of } from "../editor_roots.ts";
import type { Adapter } from "./box.ts";
import { ace } from "./ace.ts";
import { cm5 } from "./cm5.ts";
import { monaco } from "./monaco.ts";

// The root and adapter of the editor around a focused element. Undefined for an element in no editor. The adapter's editor type is open here, because the three kinds differ.
export function editor_of(field: Element | null): { adapter: Adapter<never>; root: Element } | undefined {
  const root = field && editor_root_of(field);
  return root ? { adapter: (root.matches(".ace_editor") ? ace : root.matches(".monaco-editor") ? monaco : cm5) as unknown as Adapter<never>, root } : undefined;
}
