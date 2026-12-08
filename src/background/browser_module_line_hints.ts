// The typed `hint` line on a locked page (`;;`): the extension's end of `page_hints.start_line` (browser_module/desertfox-chrome-hints.js).
// No key press stands behind a typed line, so the module mints the start token itself, for the selected tab the line opened over. The extension sends that request only from here, and only for a run the command line panel's own page sent. A page has no way to send it.

import type { ModuleArgs, ModuleHello } from "../shared/browser_module_protocol.ts";
import { has_hello_feature, module_runs_visual_hints, module_toggles_rapid } from "../shared/browser_module_protocol.ts";
import { page_hint_choice_of } from "../shared/browser_module_scope.ts";
import type { PageHintChoice } from "../shared/browser_module_scope.ts";
import type { CheckedArgs } from "../shared/command.ts";
import type { Outcome } from "../shared/messages/content.ts";
import { NEEDS_MODULE } from "./browser_module_call.ts";
import type { CallResult } from "./browser_module_call.ts";

const HINT_COMMAND_ID = "hint.run";
// A start token is a positive whole number below 2^31, as the module makes it.
const START_TOKEN = /^[1-9][0-9]{0,9}$/;
const MAX_START_TOKEN = 0x7ffffffe;

export type LineHintDeps = {
  read_hello: () => Promise<ModuleHello | undefined>;
  call: (kind: string, args: ModuleArgs) => Promise<CallResult>;
  // Starts the page session for the token and the choice (`chrome_hints.start_line`).
  start: (start: number, chosen: Extract<PageHintChoice, { ok: true }> & { rapid_toggle?: true }) => Promise<{ ok: true } | { ok: false; error: string }>;
};

// The router asks after the send to the page failed, as for `heading.go`. Undefined hands the command back to the router's own refusal: another command, a run the panel's page did not send, or a module without `cmdline_hints`.
export function create_line_hints(deps: LineHintDeps) {
  return async (command_id: string, args: CheckedArgs, tab_id: number, from_panel: boolean): Promise<Outcome | undefined> => {
    if (command_id !== HINT_COMMAND_ID || !from_panel) return undefined;
    const hello = await deps.read_hello();
    if (!has_hello_feature(hello, "cmdline_hints")) return undefined;
    const chosen = page_hint_choice_of(args, has_hello_feature(hello, "hint_links"), has_hello_feature(hello, "hint_filters"), has_hello_feature(hello, "hint_states"), has_hello_feature(hello, "hint_texts"), has_hello_feature(hello, "hint_frames"), module_runs_visual_hints(hello), has_hello_feature(hello, "hint_media"), has_hello_feature(hello, "hint_inspect"), has_hello_feature(hello, "hint_grab"), has_hello_feature(hello, "hint_media_mode"), has_hello_feature(hello, "hint_grab_move"), has_hello_feature(hello, "hint_context_menu"));
    if (!chosen.ok) return { ok: false, message: chosen.problem };
    const minted = await deps.call("page_hints.start_line", { tab_id });
    if (!minted.ok && minted.error === NEEDS_MODULE) return undefined;
    const token = minted.ok && minted.value !== undefined && START_TOKEN.test(minted.value) ? Number(minted.value) : undefined;
    if (token === undefined || token > MAX_START_TOKEN) return { ok: false, message: minted.ok ? "The browser module gave no hint start" : minted.error };
    const started = await deps.start(token, module_toggles_rapid(hello) ? { ...chosen, rapid_toggle: true } : chosen);
    return started.ok ? { ok: true } : { ok: false, message: started.error };
  };
}
