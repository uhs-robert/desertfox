// The extension's end of the live workspace rows in the browser module's which-key panel (browser_module/desertfox-workspace-rows.js).
// The table marks the `workspace.slot` rows with their number, and the module asks once per key sequence for the text of those rows in its window.
// The module is foreign input: the tab is read here, so its window and privacy never come from the request, and the rate is capped.

import type { ModuleArgs, WorkspaceSlotRow } from "../shared/browser_module_protocol.ts";
import { MAX_WHICH_KEY_LABEL_CHARS, MAX_WORKSPACE_SLOT } from "../shared/browser_module_protocol.ts";
import { shown_steps } from "../shared/keys/mode_parents.ts";
import { token_label } from "../shared/prefix_tree.ts";
import type { TreeBranch } from "../shared/prefix_tree.ts";
import { workspace_text } from "./list_keys.ts";
import type { WorkspaceRow } from "./workspaces.ts";

// The keys of each row right under `branch` that runs `workspace.slot`, with its number, as `panel_after_prefix` labels the rows.
export function workspace_slots_of(branch: TreeBranch): Map<string, number> {
  const slots = new Map<string, number>();
  for (const [token, child] of Object.entries(branch.children)) {
    const first = child.kind === "leaf" ? shown_steps(child)[0] : undefined;
    const slot = first?.invocation.id === "workspace.slot" ? first.invocation.args?.["slot"] : undefined;
    if (Number.isInteger(slot) && (slot as number) >= 1 && (slot as number) <= MAX_WORKSPACE_SLOT) slots.set(token_label(token), slot as number);
  }
  return slots;
}

// One ask per sequence start is the module's own rule. A person starts far fewer sequences than this.
const MAX_ASKS = 10;
const WINDOW_MS = 1000;

export type WorkspacesReadDeps = {
  // The tab's window and privacy, or nothing for a tab that is gone.
  tab_of: (tab_id: number) => Promise<{ windowId?: number | undefined; incognito: boolean } | undefined>;
  // The rows the page's `w` panel reads, as the window `window_id` sees them.
  rows: (window_id: number) => Promise<WorkspaceRow[]>;
  now: () => number;
};

const label_of = (row: WorkspaceRow): string => workspace_text(row).replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, MAX_WHICH_KEY_LABEL_CHARS);

// The handler of the `workspaces.read` kind. A private tab gets no rows, as the page's panel gets none there.
export function create_workspaces_read(deps: WorkspacesReadDeps) {
  let asked: number[] = [];
  return async (args: ModuleArgs): Promise<string> => {
    const now = deps.now();
    asked = asked.filter((at) => now - at < WINDOW_MS);
    if (asked.length >= MAX_ASKS) throw new Error("too many asks");
    asked.push(now);
    const tab = await deps.tab_of(args["tab_id"] as number);
    if (tab?.windowId === undefined) throw new Error("the tab is gone");
    if (tab.incognito) return "[]";
    const rows = (await deps.rows(tab.windowId)).filter((row) => row.num <= MAX_WORKSPACE_SLOT);
    return JSON.stringify(rows.map((row): WorkspaceSlotRow => ({ slot: row.num, text: label_of(row), ...(row.current && { current: true as const }), ...(row.muted && { muted: true as const }) })));
  };
}
