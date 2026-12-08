// A hint pick that opens Firefox's own context menu: the request to the browser module and what the page does with its answer.
import type { ModuleHello } from "../shared/browser_module_protocol.ts";
import { has_hello_feature } from "../shared/browser_module_protocol.ts";
import type { ContextMenuAnswer } from "../shared/messages/content.ts";
import type { CallResult } from "./browser_module_call.ts";

export type ContextMenuPickDeps = {
  read_hello: () => Promise<ModuleHello | undefined>;
  call: (kind: string, args: { tab_id: number; frame_id: number; x: number; y: number }) => Promise<CallResult>;
};

const is_number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// The module's word after its own timeout: the event may have fired and Firefox's menu may be open.
const MODULE_UNCONFIRMED = "The frame did not confirm";

// The page falls back to its own `contextmenu` event on a refusal, because a refused request opened no menu. An unanswered request and the module's unconfirmed word may have opened it, so the page stays quiet then: a second menu would cover the first.
export async function open_picked_menu(deps: ContextMenuPickDeps, tab_id: number | undefined, frame_id: number | undefined, x: unknown, y: unknown): Promise<ContextMenuAnswer> {
  if (tab_id === undefined || frame_id === undefined || !is_number(x) || !is_number(y)) return { ok: false, message: "No page to open the menu on", fall_back: true };
  if (!has_hello_feature(await deps.read_hello(), "context_menu")) return { ok: false, message: "Needs the browser module", fall_back: true };
  const answer = await deps.call("context_menu.open", { tab_id, frame_id, x, y });
  if (answer.ok) return { ok: true };
  return { ok: false, message: answer.error, fall_back: answer.unanswered !== true && answer.error !== MODULE_UNCONFIRMED };
}
