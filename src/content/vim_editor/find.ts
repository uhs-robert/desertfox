// From a focused element to the code editor that holds it, and the adapter of its kind.

import { editor_root_of, SLATE_HOST } from "../editor_roots.ts";
import type { Adapter } from "./box.ts";
import { ace } from "./ace.ts";
import { cm5 } from "./cm5.ts";
import { cm6 } from "./cm6.ts";
import { monaco } from "./monaco.ts";
import { slate } from "./slate.ts";

// The root and adapter of the editor around a focused element. Undefined for an element in no editor. The adapter's editor type is open here, because the kinds differ. A field that a CodeMirror 6 widget draws inside `.cm-content` holds text of its own, so it is in no editor here.
export function editor_of(field: Element | null): { adapter: Adapter<never>; root: Element } | undefined {
  if (field?.matches(SLATE_HOST)) return { adapter: slate as unknown as Adapter<never>, root: field };
  const root = field && editor_root_of(field);
  const in_cm6 = root?.matches(".cm-content");
  if (!root || (in_cm6 && root !== field)) return undefined;
  return { adapter: (in_cm6 ? cm6 : root.matches(".ace_editor") ? ace : root.matches(".monaco-editor") ? monaco : cm5) as unknown as Adapter<never>, root };
}
