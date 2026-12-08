import { define } from "../shared/registry/builtin.ts";
import { RuntimeRefusal } from "../shared/command.ts";
import { clean_letters } from "../shared/hints/labels.ts";
import { THEME_STORAGE_KEY } from "../shared/theme/apply.ts";
import type { StoredTheme } from "../shared/theme/apply.ts";
import { get_config } from "../background/config_main.ts";
import { browser_module_call, browser_module_push, read_module_hello } from "../background/browser_module_call.ts";
import { has_hello_feature, module_runs_visual_hints, module_toggles_rapid, PICKED_LINKS_SCOPE } from "../shared/browser_module_protocol.ts";
import { copy_page_links } from "./copy.ts";
import { refused_as } from "../shared/swallow.ts";
import { show_toast_on_tab } from "../background/browser_deps.ts";
import { create_chrome_hints } from "../background/chrome_hints.ts";
import { stored_keymap } from "../background/keymap_source.ts";
import { page_hint_action_of } from "../shared/browser_module_scope.ts";

// The roles the label sheet reads, for the dark and the light scheme.
const LABEL_ROLES = ["primary", "bg_core", "fg_core"] as const;
const label_colors = (theme: StoredTheme | undefined): string =>
  theme ? JSON.stringify(Object.fromEntries((["dark", "light"] as const).map((scheme) => [scheme, Object.fromEntries(LABEL_ROLES.map((role) => [role, theme[scheme]?.[role]]))]))) : "";

export const chrome_hints = create_chrome_hints({
  // Read at each call: the registry loads this file in Node too, where `browser` is missing.
  storage: { get: (keys) => browser.storage.session.get(keys), set: (items) => browser.storage.session.set(items), remove: (keys) => browser.storage.session.remove(keys) },
  push: browser_module_push,
  call: (kind, args) => browser_module_call.call(kind, args),
  letters: async () => clean_letters((await get_config()).settings.hint_letters),
  colors: async () => label_colors((await browser.storage.local.get(THEME_STORAGE_KEY))[THEME_STORAGE_KEY] as StoredTheme | undefined),
  notify: async (window_id, message, kind = "error") => {
    const [tab] = await browser.tabs.query(window_id === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId: window_id });
    await show_toast_on_tab({ tab_id: tab?.id }, "hint.browser", message, kind);
  },
  new_session: () => 1 + Math.floor(Math.random() * 0x7ffffffe),
  page_action: async (keys) => {
    const hello = await read_module_hello();
    const chosen = page_hint_action_of(await stored_keymap(browser.storage.local), keys, has_hello_feature(hello, "hint_links"), has_hello_feature(hello, "hint_filters"), has_hello_feature(hello, "hint_states"), has_hello_feature(hello, "hint_texts"), has_hello_feature(hello, "hint_frames"), module_runs_visual_hints(hello), has_hello_feature(hello, "hint_media"), has_hello_feature(hello, "hint_inspect"), has_hello_feature(hello, "hint_grab"), has_hello_feature(hello, "hint_media_mode"), has_hello_feature(hello, "hint_grab_move"), has_hello_feature(hello, "item_mode"), has_hello_feature(hello, "hint_context_menu"));
    return module_toggles_rapid(hello) ? { ...chosen, rapid_toggle: true } : chosen;
  },
  // The picks stay in the module until this read, and then the page's own copy path runs on them. The tab is the one the session started on, and the module hands the picks only to that tab.
  start_tab: async () => (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id,
  yank: async (session, tab_id) => {
    const tab = tab_id === undefined ? undefined : await refused_as(browser.tabs.get(tab_id), undefined);
    try {
      await copy_page_links({ tab_id, window_id: tab?.windowId, frame_id: 0, mode: "normal" }, { scope: `${PICKED_LINKS_SCOPE}${session}`, format: "plain" });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Could not copy" };
    }
  },
  module_reloads: async () => has_hello_feature(await read_module_hello(), "hint_reload"),
  key_line: async () => (await get_config()).settings.hint_key_line !== false,
});

define("hint.browser", {
  label: "Hint browser buttons",
  intent: "Pick a button of Firefox itself by its label. It labels the toolbar buttons, the tabs, the bookmarks toolbar, the sidebar buttons and the menu bar. A button is clicked, a tab is selected, and a menu or a bookmarks folder opens. With the app menu open, it labels the rows of the menu instead. With the focus in a tab's prompt, a settings dialog, the Library or Page Info, it labels the buttons there, and its keys work there too. Escape ends it. Needs the browser module.",
  bridge: false,
  runs_in: "background",
  run: async (ctx) => {
    if (ctx.window_id === undefined) throw new RuntimeRefusal("no active window");
    const result = await chrome_hints.start(ctx.window_id);
    if (!result.ok) throw new RuntimeRefusal(result.error);
  },
});
