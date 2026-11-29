// The extension's end of the mark and jump keys of the browser module (browser_module/desertfox-page-keys.js) on a page with no DesertFox page code.
// The module reads and sets the scroll offset. The marks and the jump list stay in the extension's own stores, so they persist, show in `:marks` and share the global marks with every web page.
// The module is foreign input: this file checks each field again, reads the tab's address itself and caps the rate.

import type { ModuleArgs, PositionOp } from "../shared/browser_module_protocol.ts";
import { MAX_POSITION_PIXELS, MAX_POSITION_STEPS } from "../shared/browser_module_protocol.ts";
import type { JumpAnswerer } from "./jump_step.ts";
import type { MarkSender } from "./mark_store.ts";
import { is_global_mark, MARK_ADD_KEY, MARK_JUMP_KEY } from "../shared/mark_names.ts";
import type { JumpRequest, MarkAnswer, MarkRequest, MarkStep } from "../shared/messages/content.ts";
import { RuntimeRefusal } from "../shared/command.ts";

// A key repeats about 30 times a second, and a person presses far fewer mark keys.
const MAX_REQUESTS = 20;
// The jump a scroll key leaves (`gg`, `G`, a heading) counts apart, so a replay of them neither uses up the mark keys' budget nor loses a jump below this.
const MAX_JUMP_PUSHES = 100;
const WINDOW_MS = 1000;

export type PositionDeps = {
  // The tab as a message sender would describe it, or nothing for a tab that is gone. The address comes from here and never from the request.
  tab_of: (tab_id: number) => Promise<MarkSender | undefined>;
  answer_mark: (request: MarkRequest, tab: MarkSender) => Promise<MarkAnswer>;
  answer_step: (request: MarkStep, tab: MarkSender) => Promise<MarkAnswer>;
  answer_jump: JumpAnswerer;
  now: () => number;
};

const is_offset = (value: unknown): value is number => Number.isInteger(value) && Math.abs(value as number) <= MAX_POSITION_PIXELS;

// The stores' answer as the reply value: where to scroll, or nothing when the key moves nothing on this page (a jump that switched tabs, a mark that was set).
const scroll_target = (answer: MarkAnswer, scrolls: boolean): string | undefined => {
  // The store's own refusal ("No mark a") goes back as the reply's error, so a replay stops with the text a web page shows.
  if (!answer.ok) throw new RuntimeRefusal(answer.message);
  return scrolls && answer.x !== undefined ? JSON.stringify({ left: answer.x, top: answer.y }) : undefined;
};

// The handler of the `page_position` kind. A mark jump and a mark step also record the place they leave in the jump list, once the store has answered, as the router does on a web page for a command that says `jumps`.
export function create_page_position(deps: PositionDeps) {
  const windows = { keys: [] as number[], pushes: [] as number[] };
  return async (args: ModuleArgs): Promise<string | undefined> => {
    const { tab_id, op, key, steps, left, top } = args as { tab_id: number; op: PositionOp; key?: string; steps?: number; left: number; top: number };
    const now = deps.now();
    const window = op === "jump.push" ? "pushes" : "keys";
    const seen = (windows[window] = windows[window].filter((at) => now - at < WINDOW_MS));
    // A replay that runs more marks and jumps than this stops with the refusal, never drops one in silence.
    if (seen.length >= (window === "pushes" ? MAX_JUMP_PUSHES : MAX_REQUESTS)) throw new RuntimeRefusal(window === "pushes" ? "Too many jumps in one second" : "Too many mark and jump keys in one second");
    seen.push(now);
    if (!is_offset(left) || !is_offset(top)) throw new Error("not a scroll offset");
    const counted = steps ?? 1;
    if (!Number.isInteger(counted) || counted < 1 || counted > MAX_POSITION_STEPS) throw new Error("not a step count");
    const tab = await deps.tab_of(tab_id);
    if (tab?.url === undefined) throw new Error("the tab is gone");
    const place = { url: tab.url, x: left, y: top };
    if (op === "mark.set" || op === "mark.jump") {
      const allowed = op === "mark.set" ? MARK_ADD_KEY : MARK_JUMP_KEY;
      if (typeof key !== "string" || !allowed.test(key)) throw new Error("not a mark key");
      const target = scroll_target(await deps.answer_mark({ type: op === "mark.set" ? "mark_set" : "mark_jump", key, ...place }, tab), op === "mark.jump");
      // A global mark jump records its own place in `global_mark_jump.ts`, as `jumps` does for it in `mark.ts`. Pushing here too would record a same-tab jump twice.
      if (target !== undefined && !is_global_mark(key)) await deps.answer_jump({ type: "jump_push", ...place }, tab);
      return target;
    }
    if (op === "mark.next" || op === "mark.prev") {
      const target = scroll_target(await deps.answer_step({ type: "mark_step", direction: op === "mark.next" ? "next" : "prev", steps: counted, ...place }, tab), true);
      if (target !== undefined) await deps.answer_jump({ type: "jump_push", ...place }, tab);
      return target;
    }
    const request: JumpRequest = op === "jump.push" ? { type: "jump_push", ...place } : { type: "jump_step", step: (op === "jump.older" ? -1 : 1) * counted, x: left, y: top };
    return scroll_target(await deps.answer_jump(request, tab), op !== "jump.push");
  };
}
