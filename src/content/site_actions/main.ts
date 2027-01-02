// The `site_actions` bundle: handlers for commands that site rows bind to keys. Loaded on the first press, so content.js does not carry them.

import { RuntimeRefusal } from "../../shared/command.ts";
import type { PageHostApi } from "../bundle_host.ts";
import { queued_in_page, send_key_queued } from "../lib/send_key.ts";
import { CHAPTER_ROW, read_chapters, seek_to_chapter } from "../lib/chapters.ts";
import { clipboard_action, paste_through_clipboard_api } from "../lib/clipboard.ts";

type SiteActionsWindow = { desertfox_host?: PageHostApi; desertfox_site_actions_ready?: true };
const site_actions = window as unknown as SiteActionsWindow;

// A second run would register the handler again for nothing. With no host, content.js has not started here, and the load it asks for later registers the handler.
const host = site_actions.desertfox_host;
if (!site_actions.desertfox_site_actions_ready && host) {
  site_actions.desertfox_site_actions_ready = true;
  // A row that sends Enter from item mode means the current item, so what a page search found to click goes first there too, by the same action as on a page with no row.
  host.register_handler_("page.send_key", async (args) => {
    if (args.key === "Enter" && host.get_mode() === "item") {
      const { repeat_ } = host;
      // With a `target` or a modifier the key is the site's own, which may repeat.
      if (repeat_ && !(args.target || args.ctrl || args.shift || args.alt || args.meta)) throw new RuntimeRefusal("");
      if (await host.match_target_?.()) {
        // A repeat that came during the wait has set the flag, and the item action would refuse this press.
        host.repeat_ = repeat_;
        return host.run_command_("page.item_action", "item_act", { action: "open" });
      }
    }
    return send_key_queued(document, args, (type, init) => new KeyboardEvent(type, init));
  });
  const chapters = () => read_chapters(location.href, document.querySelectorAll(CHAPTER_ROW));
  host.register_handler_("chapter.go", (args) => seek_to_chapter(String(args.chapter), chapters(), document.querySelector<HTMLVideoElement>("#movie_player video") ?? document.querySelector<HTMLVideoElement>("video"), !!document.querySelector("#movie_player.ad-showing")));
  // The line's list asks the background, which loads this bundle and sends this. No other bundle answers this type.
  browser.runtime.onMessage.addListener((request: unknown) => ((request as { type?: string }).type === "chapter_list" ? Promise.resolve(chapters()) : undefined));
  host.register_handler_("page.clipboard", (args) => queued_in_page(() => clipboard_action(document, args, paste_through_clipboard_api)));
}
