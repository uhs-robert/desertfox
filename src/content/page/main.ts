// The `page` bundle: registers `scroll.align`, `copy.url`, `page.focus_input`, `mark.add`, `mark.jump`, `page.jump` and the counted history jump `page.history_go`, which are rare enough to stay out of content.js. It also answers the background's `get_selection`, `get_jump_offset` and `get_page_rect`.

import type { PageHostApi } from "../bundle_host.ts";
import type { AlignPosition } from "../align_target.ts";
import { align_focus } from "./align.ts";
import { focus_first_input } from "./focus_input.ts";
import { mark_text_entry } from "../lib/entry.ts";
import { copy_page_url } from "./copy.ts";
import { go_in_history } from "./history_go.ts";
import type { HistoryDirection } from "../../shared/page_history.ts";
import type { CopyFormat } from "../../shared/command.ts";
import { selected_text } from "./selection.ts";
import { create_once_return } from "./once_return.ts";
import { arm_leave_watch, scroll_offset, type LeaveWatch } from "../lib/leave_watch.ts";
import { RuntimeRefusal } from "../../shared/command.ts";
import type { JumpStep, MarkRequest, MarkStep, BackgroundToContent } from "../../shared/messages/index.ts";

declare const browser: MessagingBrowser;

type PageWindow = { desertfox_host?: PageHostApi; desertfox_page_ready?: true };
const page = window as unknown as PageWindow;

// A set stores the scroll offset now. A jump asks the background for the stored one, which keeps the offset now as the previous position, then scrolls instantly so a smooth scroll in flight ends.
// A step of the jump list asks the same way and gets the entry the cursor moved to, or nothing to scroll to when the background went to another tab.
async function ask_at_scroll(host: PageHostApi, watch: LeaveWatch, message: { type: MarkRequest["type"]; key: string; arrival?: number } | Pick<JumpStep, "type" | "step" | "arrival"> | Pick<MarkStep, "type" | "direction" | "steps">) {
  const box = host.scroll_box_();
  const answer = await browser.runtime.sendMessage({ ...message, url: location.href, x: box.scrollLeft, y: box.scrollTop });
  if (!answer.ok) throw new RuntimeRefusal(answer.message);
  if (message.type === "mark_set" || answer.x === undefined) return;
  box.scrollTo({ left: answer.x, top: answer.y, behavior: "instant" });
  watch.quiet_(true);
}

// A second run would register the handlers again for nothing.
// With no host, content.js has not started in this frame. The run leaves the flag unset, so the load that content.js asks for later registers the handlers.
const host = page.desertfox_host;
if (!page.desertfox_page_ready && host) {
  page.desertfox_page_ready = true;
  const watch = arm_leave_watch(host);
  host.register_handler_("scroll.align", (args) => align_focus(args.position as AlignPosition, host.last_blurred_()));
  host.register_handler_("page.focus_input", () => {
    focus_first_input();
    mark_text_entry({ id: "page.focus_input" });
  });
  host.register_handler_("mark.add", (args) => ask_at_scroll(host, watch, { type: "mark_set", key: args.key as string }));
  const arrival_of = (args: Record<string, unknown>) => typeof args.arrival === "number" && { arrival: args.arrival };
  host.register_handler_("mark.step", (args) => ask_at_scroll(host, watch, { type: "mark_step", direction: args.direction as MarkStep["direction"], steps: args.steps as number }));
  host.register_handler_("mark.jump", (args) => ask_at_scroll(host, watch, { type: "mark_jump", key: args.key as string, ...arrival_of(args) }));
  host.register_handler_("page.jump", (args) => ask_at_scroll(host, watch, { type: "jump_step", step: (args.direction === "older" ? -1 : 1) * (args.steps as number), ...arrival_of(args) }));
  host.register_handler_("page.history_go", (args) => go_in_history(history, args.direction as HistoryDirection, args.steps as number));
  host.register_handler_("copy.url", (args) => copy_page_url(args.format as CopyFormat, args.register as string | undefined, host.show_toast_));
  const once_return = create_once_return(host);
  host.register_handler_("once.start", (args) => once_return.start_(args.mode_, args.focused_));
  host.register_handler_("once.mode", (args) => once_return.mode_changed_(args.mode_));
  // Returns nothing for every other message, so the listener in content.js answers those.
  browser.runtime.onMessage.addListener((message: BackgroundToContent) => {
    // The router asks before a command that jumps, so an address change the jump's scroll sets off is not a move of its own.
    if (message.type === "get_jump_offset") {
      watch.quiet_(true);
      return Promise.resolve({ ...scroll_offset(host), url: location.href });
    }
    if (message.type === "get_page_rect") {
      const root = document.scrollingElement ?? document.documentElement;
      const { scrollWidth: width, scrollHeight: height } = root;
      // The page scrolls into negative x or y when its lines or their letters run from the right or the bottom. Firefox takes both from the body.
      const { direction, writingMode } = getComputedStyle(document.body ?? root);
      const is_rtl = direction === "rtl";
      const is_vertical = !writingMode.startsWith("h");
      const from_right = is_vertical ? writingMode.endsWith("rl") : is_rtl;
      const from_bottom = is_vertical && is_rtl !== (writingMode === "sideways-lr");
      return Promise.resolve({ x: from_right ? root.clientWidth - width : 0, y: from_bottom ? root.clientHeight - height : 0, width, height });
    }
    return message.type === "get_selection" ? Promise.resolve(selected_text()) : undefined;
  });
}
