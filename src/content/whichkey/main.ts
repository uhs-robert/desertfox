// The `whichkey` bundle: registers handlers. With a prefix it shows the keys that can follow, without one it hides the panel.

import type { BundleHostApi } from "../bundle_host.ts";
import type { ListKeys, ReadRepeatPreview, WhichKeyPanel } from "../../shared/messages/content.ts";
import type { Mode } from "../../shared/command.ts";
import { MEDIA_PANEL_HANDLER } from "../../shared/bundles.ts";
import { media_panel_admitted } from "./media_panel.ts";
import { create_relayed_panel } from "./relayed_panel.ts";
import { hide_panel, show_panel } from "./panel.ts";
import { rows_for_page } from "./guarded_rows.ts";
import { relay } from "../relay.ts";
import { create_which_key_session } from "./session.ts";
import type { PendingPrefix } from "../key_flow.ts";
import { create_which_key_timer } from "../../shared/whichkey/timer.ts";
import { refused_as, warn_and_go } from "../../shared/swallow.ts";

declare const browser: MessagingBrowser;

type WhichKeyWindow = { desertfox_host: BundleHostApi; desertfox_whichkey_ready?: true };
const page = window as unknown as WhichKeyWindow;

// The top frame draws the panel, so a panel for a subframe's keys sits where the user looks. Each message carries a count, because two relays can overtake each other (see relayed_panel.ts).
const relayed = create_relayed_panel(show_panel, hide_panel);
let relayed_seq = performance.timeOrigin;
let relayed_open = false;
// Set by each call from content.js. A manual panel before the first call reads false.
let bar_on = false;
const draw = (panel: WhichKeyPanel): void => {
  if (window === window.top) return relayed.show_own_(panel, bar_on);
  relayed_open = true;
  const mine = ++relayed_seq;
  // A top frame that does not answer leaves the panel here, unless a newer draw or an erase came since.
  void relay("top", "whichkey.draw", { panel, seq: mine, bar_on }).then((shown) => shown || mine !== relayed_seq || show_panel(panel, bar_on));
};
const erase = (): void => {
  hide_panel();
  if (!relayed_open) return;
  relayed_open = false;
  void relay("top", "whichkey.erase", { seq: ++relayed_seq });
};

const session = create_which_key_session(
  async (mode, typed) => {
    const ask = <Answer>(message: ListKeys | ReadRepeatPreview) => browser.runtime.sendMessage(message) as Promise<Answer>;
    const [panel, repeat] = await Promise.all([ask<WhichKeyPanel>({ type: "list_keys", mode, prefix: typed, url: location.href }), refused_as(ask<string | undefined>({ type: "read_repeat_preview" }), undefined)]);
    const shown = { ...panel, rows: rows_for_page(panel.rows, document.activeElement, document.body, document) };
    return repeat === undefined ? shown : { ...shown, repeat };
  },
  draw,
  erase,
);
let delay_ms: number | undefined;
let skip: readonly string[] | undefined;
const follow_prefix = create_which_key_timer<PendingPrefix>(
  () => delay_ms,
  (prefix, is_current, drawn) => (prefix ? void session.show_prefix_(prefix, is_current, drawn).catch(warn_and_go("whichkey.show_prefix")) : session.hide()),
  () => skip,
);

// The list of the keys with nothing typed. In another add-on's panel the module draws it over the page, so the add-on can read none of it. The background answers that ask nothing. `refused_as` keeps a refused send quiet as `best_effort` would, and the bundle already holds it, so it costs no bytes near the size guard.
const show_root = (mode: Mode) => {
  if (!browser.runtime.in_panel) return void session.show_manual_(mode).catch(warn_and_go("whichkey.root"));
  page.desertfox_host.root_listed_ = true;
  void refused_as(browser.runtime.sendMessage({ type: "relay", to: "top", id: "help.whichkey", args: {} }), undefined);
};

// A second run would register a second copy of the handler.
if (!page.desertfox_whichkey_ready) {
  page.desertfox_whichkey_ready = true;
  page.desertfox_host.register_handler_("whichkey", (args) => {
    ({ delay_ms, skip, bar_on = false } = args);
    // A panel's typed keys reach the module's list through the panel's bar report.
    if (!browser.runtime.in_panel) follow_prefix(args.prefix, args.at_once);
    // A prefix with no keys is the root, which the one-shot normal prefix shows at once. The timer lists only typed keys.
    if (delay_ms && args.prefix?.typed_.length === 0) show_root(args.prefix.mode);
  });
  // Not commands: only the background relays them, from a subframe's bundle.
  page.desertfox_host.register_handler_("whichkey.draw", relayed.draw_);
  page.desertfox_host.register_handler_("whichkey.erase", relayed.erase_);
  // A subframe that navigates or goes away mid-prefix takes its panel in the top frame with it. In the top frame it hides its own panel, which goes with the page anyway.
  window.addEventListener("pagehide", erase);
  page.desertfox_host.register_handler_("help.whichkey", () => show_root(page.desertfox_host.get_mode()));
  // Not a command: only the background asks for it, so there is no argument to check.
  page.desertfox_host.register_handler_(MEDIA_PANEL_HANDLER, () => {
    const mode = page.desertfox_host.get_mode();
    if (media_panel_admitted(mode, !!document.fullscreenElement)) void session.show_manual_(mode).catch(warn_and_go("whichkey.media_panel"));
  });
}
