// The typed `:mode` and `mode.insert` lines on a locked page: the extension's end of `mode.start` (browser_module/sources/commands.js).
// A key press matches `mode.set` in the module itself. A typed line has no key, so the router runs `mode.set` in the page, finds none and asks here. The extension sends the request only from here, and only for a run the command line panel's own page sent. A page has no way to send it.

import type { ModuleArgs, ModuleHello, StartMode } from "../shared/browser_module_protocol.ts";
import { MODULE_FEATURES } from "../shared/browser_module_levels.ts";
import { has_hello_feature, START_MODES } from "../shared/browser_module_protocol.ts";
import type { CheckedArgs } from "../shared/command.ts";
import type { Outcome } from "../shared/messages/content.ts";
import { NEEDS_MODULE, NEEDS_NEWER_MODULE } from "./browser_module_call.ts";
import type { CallResult } from "./browser_module_call.ts";

const MODE_COMMAND_ID = "mode.set";
const INSERT_COMMAND_ID = "mode.insert";
const VISUAL_MODES: readonly StartMode[] = ["caret", "visual", "visual_line"];

export type ModeLineDeps = {
  read_hello: () => Promise<ModuleHello | undefined>;
  call: (kind: string, args: ModuleArgs) => Promise<CallResult>;
};

// The router asks after the send to the page failed. Undefined hands the command back to the router's own refusal: another command, a run the panel's page did not send, `item` and `normal` (no module command starts them), or no module at all.
export function create_mode_without_page(deps: ModeLineDeps) {
  return async (command_id: string, args: CheckedArgs, tab_id: number, from_panel: boolean): Promise<Outcome | undefined> => {
    const mode = command_id === INSERT_COMMAND_ID ? "insert" : args["mode"];
    if ((command_id !== MODE_COMMAND_ID && command_id !== INSERT_COMMAND_ID) || !from_panel || !START_MODES.some((each) => each === mode)) return undefined;
    const hello = await deps.read_hello();
    if (hello === undefined) return undefined;
    // A level below the feature's is an older module. A current module with the commands part off keeps the router's refusal.
    if ((hello.level ?? 0) < MODULE_FEATURES.commands.mode_start) return { ok: false, message: NEEDS_NEWER_MODULE };
    if (!has_hello_feature(hello, "mode_start")) return undefined;
    // The visual part holds the command of caret and visual mode, as for a key.
    if (VISUAL_MODES.includes(mode as StartMode) && !has_hello_feature(hello, "visual_mode")) return undefined;
    const started = await deps.call("mode.start", { tab_id, mode: mode as StartMode });
    if (!started.ok && started.error === NEEDS_MODULE) return undefined;
    return started.ok ? { ok: true } : { ok: false, message: started.error };
  };
}
