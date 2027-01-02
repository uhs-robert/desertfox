// The `item_act` bundle: `page.item_action`, which acts on the current item of item mode (Space toggles its checkbox, else folds its section, else plays or pauses its video or audio, Enter opens its link or clicks the element focused inside it) and `page.item_focus` (Tab and Shift-Tab step the focus through the item). Loaded on the first press.

import { RuntimeRefusal } from "../../shared/command.ts";
import type { PageHostApi } from "../bundle_host.ts";
import { refused_as } from "../../shared/swallow.ts";
import { click_like_a_hint } from "../lib/actions.ts";
import { checkbox_in, shown_label_of } from "./checkbox.ts";
import { toggle_control_in } from "./fold.ts";
import { focusables_in, next_focus } from "./focus.ts";
import { toggle_media_in } from "./media.ts";

declare const browser: MessagingBrowser;

const refuse: (message: string) => never = (message) => {
  throw new RuntimeRefusal(message);
};

type ItemActWindow = { desertfox_host?: PageHostApi; desertfox_item_act_ready?: true };
const item_act = window as unknown as ItemActWindow;

// A second run would register the handler again for nothing. With no host, content.js has not started here, and the load it asks for later registers the handler.
const host = item_act.desertfox_host;
if (!item_act.desertfox_item_act_ready && host) {
  item_act.desertfox_item_act_ready = true;
  // The element `page.item_focus` focused last. Enter clicks it only while it still has the focus, so a focus from a click or Space leaves Enter on the link.
  let tabbed: Element | null = null;
  // `for_target`: the key means what the search found, so it does nothing when that is gone by the time it is known. The other keys act on the item they were pressed for.
  const current_item = async (for_target: boolean) => {
    let current: { item?: Element | undefined; link?: Element | null | undefined } = {};
    await host.run_command_("item.current", "item", { take: (item?: Element, link?: Element | null) => (current = { item, link }) });
    // What a page search found to click wins until a move draws the box, also outside every item.
    const asked = host.match_target_?.();
    const match_target = await (for_target ? asked : refused_as(Promise.resolve(asked), undefined));
    if (match_target) (current.link = match_target), (current.item ??= match_target);
    if (!current.item) refuse("No current item");
    return current as { item: Element; link?: Element | null | undefined };
  };
  const checked = (box: Element) => (box.matches("input") ? (box as HTMLInputElement).checked : box.getAttribute("aria-checked") === "true");
  // The list as item mode reads it now, with the keys of its items and the places of the range and its anchor, or nothing outside visual item mode. It is read again before each click, so a list the page redraws, or a click that removes a row, never gives a stale node or a shifted place.
  type Listed = [items?: Element[], keys?: string[], from?: number, to?: number, anchor?: number, link_of?: (item: Element) => Element | null | undefined];
  const read_list = async () => {
    let list: Listed = [];
    await host.run_command_("item.range", "item", { take: (...taken: Listed) => (list = taken) });
    return list;
  };
  // A link or a form the action starts to load ends item mode while the old page still shows, and so does a range that opens its first item here. Firefox then gets the repeats and clicks the focused element itself, once per repeat. content.js stops the keys it takes, so this hears only the ones it passes.
  // The press count tells the held key from a later one, which a keyup could not: content.js stops that too.
  let acted_at: number | undefined;
  window.addEventListener(
    "keydown",
    (event) => {
      // The page's own click handler can send keydowns while the real key is still down.
      if (!event.isTrusted) return;
      // A press in an IME is heard here but not counted.
      if (!event.repeat) acted_at = undefined;
      // Firefox clicks on these two only, and another key's repeats can come from a frame that held the focus before.
      else if (/^(Enter| )$/.test(event.key) && host.pressed_keys_() === acted_at) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  host.register_handler_("page.item_action", async (args, repeat) => {
    // A refusal and not a plain return, so the later steps of the same binding do not run either.
    if (repeat) refuse("");
    acted_at = host.pressed_keys_();
    if (args.action === "toggle_range") {
      const [items, keys = [], from = 0, to = 0, anchor = 0] = await read_list();
      const anchor_box = items?.[anchor] && checkbox_in(items[anchor]);
      if (!anchor_box) refuse("No checkbox in the anchor item");
      const target = !checked(anchor_box);
      let changed = 0;
      // A click moves the focus onto its box. The cursor's item held it, and the next move starts from there.
      const held = document.activeElement as HTMLElement | null;
      // From the last row to the first: a click that removes a row then never moves a row not yet visited, whatever the keys are made of.
      for (const key of keys.slice(from, to + 1).reverse()) {
        const [now = [], now_keys = []] = await read_list();
        const item = now[now_keys.indexOf(key)];
        const box = item && checkbox_in(item);
        if (box && checked(box) !== target) (click_like_a_hint(shown_label_of(box) as HTMLElement), changed++);
      }
      held?.focus();
      return host.show_toast_(`${changed} changed`);
    }
    // `open_range` or `open_background`.
    if (/^open_/.test(args.action as string)) {
      const [items, , from = 0, to = 0, , link_of] = await read_list();
      const [first, ...rest] = (items ? items.slice(from, to + 1).map(link_of!) : [(await current_item(true)).link]).flatMap((link) => ((link as HTMLAnchorElement | null)?.href && URL.parse(link!.getAttribute("href")!, link!.baseURI)?.href) || []);
      if (!first) refuse("No link to open");
      // An SVG link's `href` is an object, so the attribute is read for both kinds.
      // One message per address, as a hint pick sends it, so `.` repeats none of them. The first goes last when it opens here, so the page is still there while the rest are sent.
      for (const [index, url] of [...rest, first].entries()) await browser.runtime.sendMessage({ type: "run", invocations: [{ id: "open.url", args: { url, where: rest[index] || args.action !== "open_range" ? "background" : "here" } }], mode: "normal", from_hints: true });
      if (items) host.set_mode_("item");
      return;
    }
    const toggle = args.action === "toggle";
    const current = await current_item(!toggle);
    const clicked = toggle ? toggle_control_in(current.item, args.target as string) : (document.activeElement === tabbed && current.item.contains(tabbed) ? tabbed : current.link);
    // Media is the last step, and a site row's `target` never reaches it.
    if (!clicked && toggle && toggle_media_in(current.item, args.target as string)) return;
    if (!clicked) refuse(toggle ? "Nothing to toggle in this item" : "This item has no link");
    click_like_a_hint(clicked as HTMLElement);
  });
  host.register_handler_("page.item_focus", async (args) => {
    const target = next_focus((await current_item(false)).item, document.activeElement, args.direction as "next" | "prev", () => focusables_in(document.documentElement, host.is_editable_), host.is_editable_);
    if (!target) refuse("Nothing to focus");
    (tabbed = target as HTMLElement).focus();
  });
}
