// The `ui` bundle: registers the badge and the toast with the host.

import type { BundleHostApi, PageHostApi } from "../bundle_host.ts";
import { show_mode_label } from "../mode_indicator.ts";
import { mode_label } from "../../shared/ui/mode_label.ts";
import type { BadgeState } from "../../shared/ui/mode_label.ts";
import { relay } from "../relay.ts";
import { show_toast } from "../toast.ts";
import { create_frame_hide_watch } from "./frame_hide_watch.ts";

type UiWindow = { desertfox_host: BundleHostApi; desertfox_ui_ready?: true };
const page = window as unknown as UiWindow;

// A second run would hold fresh badge and toast state and leave the first copy's surfaces on the page.
if (!page.desertfox_ui_ready) {
  page.desertfox_ui_ready = true;
  // The top frame draws every toast, so one from a frame the user cannot see still reaches them. A top frame that does not answer leaves it here.
  page.desertfox_host.register_handler_("ui.toast", (args) => {
    const draw = () => show_toast(args.message, args.duration_ms, args.kind, args.copied_chars);
    if (window === window.top) return draw();
    void relay("top", "ui.toast", { message: args.message, duration_ms: args.duration_ms, kind: args.kind, copied_chars: args.copied_chars }).then((shown) => shown || draw());
  });
  // Not a command: content.js in the top frame turns it on while a child frame holds the focus. Taking the focus back is what `<A-,>` does.
  const watch_focused_frame = create_frame_hide_watch(() => {
    window.focus();
    (document.activeElement as HTMLElement | null)?.blur();
  });
  page.desertfox_host.register_handler_("ui.frame_watch", (args) => watch_focused_frame(args.on === true));
  // The size of the range of visual item mode, from the child frame that holds it. The top frame keeps it for the badge, apart from the other frames' counts.
  page.desertfox_host.register_handler_("ui.badge_count", (args) => (page.desertfox_host as PageHostApi).visual_count_(args.count, args.from_frame));
  page.desertfox_host.register_handler_("ui.badge", (args) => {
    // ui_proxy sends `{}` to hide the badge, so the fields can be missing.
    const { mode, pass_next, setting, recording, site_label, count } = args as BadgeState;
    // Full screen shows the video alone. A video in a child frame leaves the top document in full screen too.
    if (mode === "media" && document.fullscreenElement) return show_mode_label(undefined);
    show_mode_label(mode_label(mode, pass_next, setting, recording, site_label, count), pass_next ? undefined : site_label === undefined ? mode : "site");
  });
}
