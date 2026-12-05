// Opens a URL where the command asks. Shared by open, page.home and the other commands that open pages.

import { RuntimeRefusal } from "../shared/command.ts";
import { DEFAULT_CONTAINER_NAME, DEFAULT_COOKIE_STORE_ID } from "../shared/container_store.ts";
import { get_config } from "../background/config_main.ts";
import type { CommandContext, ParamDef } from "../shared/index.ts";
import type { PageInfo } from "../shared/engines/slots.ts";
import { config_url_target, openable_url, own_pages, require_openable } from "../shared/url_build.ts";
import type { OwnPages } from "../shared/url_build.ts";
import { pick_by, pick_entry } from "../shared/folder_pick.ts";
import type { Pickable } from "../shared/folder_pick.ts";
import { ignore_refusal } from "../shared/swallow.ts";

export const WHERE = ["here", "tab", "background", "window"] as const;
export type Where = (typeof WHERE)[number];

// `-t -b -w` mean the same on every command that has a where param, and `-c` always means container.
export const WHERE_SHORT = { tab: "t", background: "b", window: "w" } as const;

export const WHERE_PARAM = {
  name: "where",
  type: "enum",
  values: WHERE,
  default: "here",
  short: WHERE_SHORT,
  value_labels: { tab: "in new tab", background: "in background tab", window: "in new window" },
  description: { tab: "Open in a new tab.", background: "Open in a background tab.", window: "Open in a new window." },
} as const satisfies ParamDef;

// Firefox cannot change the container of an open tab, so the param needs a new tab or window.
export const CONTAINER_PARAM = {
  name: "container",
  type: "string",
  values: { from: "containers" },
  when: { where: ["tab", "background", "window"] },
  short: "c",
  description: "Open in a container.",
} as const satisfies ParamDef;

export type FindContainerStoreId = (container_name: string) => Promise<string | undefined>;

// Tolerates a browser with containers turned off: the lookup then finds nothing.
export const find_container_store_id: FindContainerStoreId = async (container_name) => {
  const identities = await ignore_refusal(browser.contextualIdentities.query({ name: container_name }));
  return Array.isArray(identities) ? identities.find((identity) => identity.name === container_name)?.cookieStoreId : undefined;
};

// The one container-to-cookie-store lookup. `default` is the container-less store. Undefined in, undefined out.
export async function resolve_container_store_id(container_name: string, find?: FindContainerStoreId): Promise<string>;
export async function resolve_container_store_id(container_name: string | undefined, find?: FindContainerStoreId): Promise<string | undefined>;
export async function resolve_container_store_id(
  container_name: string | undefined,
  find: FindContainerStoreId = find_container_store_id,
): Promise<string | undefined> {
  if (container_name === undefined) return undefined;
  if (container_name === DEFAULT_CONTAINER_NAME) return DEFAULT_COOKIE_STORE_ID;
  const store_id = await find(container_name);
  if (store_id === undefined) throw new RuntimeRefusal(`No container named "${container_name}"`);
  return store_id;
}

export function require_tab_id(ctx: CommandContext): number {
  if (ctx.tab_id === undefined) throw new RuntimeRefusal("No tab");
  return ctx.tab_id;
}

export async function current_tab_url(ctx: CommandContext): Promise<string> {
  const tab = await browser.tabs.get(require_tab_id(ctx));
  if (!tab.url) throw new RuntimeRefusal("This tab has no address");
  return tab.url;
}

// What the page slots read. Undefined when the tab cannot be read, so page slots then refuse with their own message.
export async function current_page(ctx: CommandContext): Promise<PageInfo | undefined> {
  if (ctx.tab_id === undefined) return undefined;
  const tab = await ignore_refusal(browser.tabs.get(ctx.tab_id));
  return tab?.url ? { url: tab.url, ...(tab.title ? { title: tab.title } : {}) } : undefined;
}

export const own_pages_for = (ctx: CommandContext): OwnPages => (ctx.from_page ? undefined : own_pages);

// The addresses `open_in` and `open_many` take come from typed text that `url_target` already checked against the request's sender, or from code, config and stored data. So the extension's own pages pass here.
export const is_openable = (url: string): boolean => openable_url(url, own_pages);

// For text a person typed or configured. URLs that code built need no such pass.
export async function typed_url_target(text: string, may_open_own_pages: OwnPages): Promise<string> {
  return config_url_target(text, await get_config(), may_open_own_pages);
}

// `unloaded` makes a background tab that Firefox has not loaded yet: it keeps its container, group and opener, shows its address as the title and loads when the user selects it. It has no effect on `here`, `tab` or `window`, whose page is shown at once.
export type OpenOptions = { unloaded?: boolean };

export async function open_in(ctx: CommandContext, url: string, where: Where, container?: string, options: OpenOptions = {}): Promise<void> {
  await open_in_with_id(ctx, url, where, container, options);
}

// The id of the tab it made, for a caller that must place or activate it later. A window and `here` give none.
async function open_in_with_id(ctx: CommandContext, url: string, where: Where, container?: string, options: OpenOptions = {}): Promise<number | undefined> {
  require_openable(url, own_pages);
  return open_in_unchecked(ctx, url, where, container, options);
}

// Firefox refuses to create an `about:` page unloaded, so one loads.
const can_open_unloaded = (url: string): boolean => !/^about:/i.test(url);

// Firefox opens a window with no container and not private unless told otherwise, so a window opened from a container or private tab must carry that tab's state. An unreadable sender tab gives the old plain window.
// A private window has no containers, so naming one from a private tab is refused. `default` is a named container and still counts.
async function new_window_context(ctx: CommandContext, container_store_id: string | undefined): Promise<{ cookieStoreId?: string; incognito?: true }> {
  const tab = ctx.tab_id === undefined ? undefined : await ignore_refusal(browser.tabs.get(ctx.tab_id));
  if (tab?.incognito) {
    if (container_store_id !== undefined) throw new RuntimeRefusal("A private window has no containers");
    return { incognito: true };
  }
  if (container_store_id !== undefined) return { cookieStoreId: container_store_id };
  if (tab?.cookieStoreId !== undefined && tab.cookieStoreId !== DEFAULT_COOKIE_STORE_ID) return { cookieStoreId: tab.cookieStoreId };
  return {};
}

// `main.ts` wires the background half: item mode ends before a load in the tab (`tab_item.end_for_own_load`).
let before_own_load: (tab_id: number) => Promise<void> = async () => {};
export const wire_before_own_load = (run: (tab_id: number) => Promise<void>) => void (before_own_load = run);

async function open_in_unchecked(ctx: CommandContext, url: string, where: Where, container?: string, options: OpenOptions = {}): Promise<number | undefined> {
  if (where === "here") {
    const tab_id = require_tab_id(ctx);
    await before_own_load(tab_id);
    await browser.tabs.update(tab_id, { url });
    return undefined;
  }
  const cookie_store_id = await resolve_container_store_id(container);
  if (where === "window") {
    await browser.windows.create({ url, ...(await new_window_context(ctx, cookie_store_id)) });
    return undefined;
  }
  const store = cookie_store_id === undefined ? {} : { cookieStoreId: cookie_store_id };
  // Firefox rejects an openerTabId from another window, and the sender tab can sit in a window that is not focused.
  const opener = ctx.tab_id === undefined ? {} : { openerTabId: ctx.tab_id, ...(ctx.window_id === undefined || ctx.window_id < 0 ? {} : { windowId: ctx.window_id }) };
  return (await create_tab(url, { active: where === "tab", ...opener, ...store }, options.unloaded === true && where === "background")).id;
}

// An address that Firefox refuses to create unloaded opens loaded, as before `unloaded` existed. A real refusal fails again on the second call and reaches the caller.
async function create_tab(url: string, props: { active: boolean; openerTabId?: number; windowId?: number; cookieStoreId?: string }, unloaded: boolean) {
  if (!unloaded || !can_open_unloaded(url)) return browser.tabs.create({ url, ...props });
  try {
    return await browser.tabs.create({ url, ...props, discarded: true });
  } catch {
    return browser.tabs.create({ url, ...props });
  }
}

// Opens several addresses at once. A tab opens them all in the background in order, then makes the first one active: a tab that opens active changes the selected tab, and Firefox then stops placing the next tabs after it.
// With `unloaded`, the tabs wait unloaded. The one that gets the focus (the first of a window, or the first that `tab` activates) loads, because Firefox loads a tab when it is selected.
// An address the browser refuses is skipped and counted. `report` gets that count once, after the tabs exist and before the focus moves, so a toast still lands on the tab the user is looking at.
// A window gets its toast after it opens, because the window takes the focus when it is created.
export async function open_many(ctx: CommandContext, urls: readonly string[], where: Exclude<Where, "here">, report: (failed: number) => Promise<void>, options: OpenOptions = {}): Promise<void> {
  let failed = 0;
  if (where === "window") {
    let window_id: number | undefined;
    const context = await new_window_context(ctx, undefined);
    for (const url of urls) {
      try {
        require_openable(url, own_pages);
        if (window_id === undefined) window_id = (await browser.windows.create({ url, ...context })).id;
        else await create_tab(url, { active: false, windowId: window_id }, options.unloaded === true);
      } catch {
        failed++;
      }
    }
    await report(failed);
    return;
  }
  const opened: number[] = [];
  for (const url of urls) {
    try {
      opened.push((await open_in_with_id(ctx, url, "background", undefined, options)) as number);
    } catch {
      failed++;
    }
  }
  await report(failed);
  if (where === "tab" && opened[0] !== undefined) await browser.tabs.update(opened[0], { active: true });
}

export { pick_by, pick_entry };
export type { Pickable };
