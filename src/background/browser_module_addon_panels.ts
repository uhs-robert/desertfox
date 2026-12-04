// The extension's end of `sidebar_panel.list`: the add-on sidebar panels the command line offers for `sidebar_panel.toggle`. The module lists the panels of the focused window. The extension cannot, since it has no `management` permission and no API names another add-on's panel.

import type { ModuleArgs, ModuleHello } from "../shared/browser_module_protocol.ts";
import { has_hello_feature } from "../shared/browser_module_protocol.ts";
import { parse_addon_panels } from "../shared/browser_module_addon_panels.ts";
import type { SessionItem } from "../shared/messages/content.ts";
import { NEEDS_MODULE } from "./browser_module_call.ts";
import type { CallResult } from "./browser_module_call.ts";

export const NEEDS_NEWER_MODULE = "Needs a newer browser module. Run :browser_module.update, then restart Firefox";
const UNREADABLE_LIST = "The browser module sent a list that cannot be read";
const NO_PANELS = "No add-on has a sidebar panel in this window";

export type AddonPanelDeps = {
  call: (kind: string, args: ModuleArgs) => Promise<CallResult>;
  is_matched: () => Promise<boolean>;
  read_hello: () => Promise<ModuleHello | undefined>;
};

// A muted row cannot be picked, so the reason for an empty list shows in the list and Enter takes nothing from it.
const note = (name: string): SessionItem[] => [{ name, description: "", muted: true }];

// The rows to offer, or one muted row that says why there are none: no module, an older module, a refusal, a reply that is not a list, or no add-on with a panel.
export async function read_addon_panels(deps: AddonPanelDeps): Promise<SessionItem[]> {
  if (!(await deps.is_matched())) return note(NEEDS_MODULE);
  if (!has_hello_feature(await deps.read_hello(), "addon_panels")) return note(NEEDS_NEWER_MODULE);
  const read = await deps.call("sidebar_panel.list", {});
  if (!read.ok) return note(read.error);
  const rows = parse_addon_panels(read.value);
  if (rows === undefined) return note(UNREADABLE_LIST);
  return rows.length === 0 ? note(NO_PANELS) : rows;
}
