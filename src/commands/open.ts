import { RuntimeRefusal } from "../shared/command.ts";
import type { CommandContext } from "../shared/command.ts";
import { get_config } from "../background/config_main.ts";
import { define } from "../shared/registry/builtin.ts";
import { OPEN_REGISTER_PARAM } from "./register_param.ts";
import { register_text } from "../shared/register_names.ts";
import { CONTAINER_PARAM, current_page, open_in, own_pages_for, typed_url_target, WHERE_PARAM } from "./open_target.ts";
import type { Where } from "./open_target.ts";
import { BUILT_IN_PAGE, DEFAULT_SETTINGS, NEW_TAB_PAGE_FILE } from "../shared/config.ts";
import { browser_register_store, is_private_context } from "../background/register_store.ts";
import { engine_url, home_page_url, search_engine_name } from "../shared/url_build.ts";
import { decode_ref } from "../shared/anything_ref.ts";
import { ignore_refusal } from "../shared/swallow.ts";
import { firefox_page_at } from "../shared/firefox_pages.ts";
import { check_args } from "../shared/registry/check_args.ts";
import { registry } from "../shared/registry/builtin.ts";
import { open_firefox_page } from "./native.ts";
import type { FirefoxPageArgs } from "./firefox_page.ts";

const container_of = (args: Record<string, unknown>) => (typeof args.container === "string" ? args.container : undefined);

// A blank url opens the built-in new tab page, the same page `page.home` opens for `desertfox`.
// The param schema decides where a blank url is allowed, so this takes whatever the check let through.
async function open_url_target(ctx: CommandContext, text: string): Promise<string> {
  if (text.trim() !== "") return with_firefox_page_hint(typed_url_target(text, own_pages_for(ctx)), text);
  return home_page_url(BUILT_IN_PAGE, () => browser.runtime.getURL(NEW_TAB_PAGE_FILE));
}

const FIREFOX_PAGE_COMMAND = "browser.open_firefox_page";
const FIREFOX_PAGE_HINT = "Use :firefox to open Firefox's own pages";

// Typed text that equals the address of a page `:firefox` opens runs that command, here or in a tab. A request from a page maps only when the command line submitted it, so a link a page wrote never does. Text read from a source such as @clipboard never maps, because the user did not type it. A page never reaches about:logins. The bridge refuses every about: address before the handler runs.
async function open_typed_firefox_page(ctx: CommandContext, page: NonNullable<ReturnType<typeof firefox_page_at>>, where: Where, container: string | undefined): Promise<void> {
  // about:logins lists saved sites, so it opens only from a request no page sent.
  if (page === "logins" && ctx.from_page) throw new RuntimeRefusal("A page cannot open the passwords page");
  if (where !== "here" && where !== "tab") throw new RuntimeRefusal("Firefox pages open here or in a tab");
  if (container !== undefined) throw new RuntimeRefusal("Firefox pages open with no container");
  // The one validator, so a pair that :firefox refuses (the passwords page here) is refused the same way.
  const checked = check_args(registry.get(FIREFOX_PAGE_COMMAND)!, { page, where });
  if (!checked.ok) throw new RuntimeRefusal(checked.error);
  await open_firefox_page(ctx, checked.args as FirefoxPageArgs);
}

// Any other about: address keeps the refusal of the one allow-list, with the command that opens Firefox's own pages named.
async function with_firefox_page_hint(target: Promise<string>, text: string): Promise<string> {
  try {
    return await target;
  } catch (error) {
    const typed = text.trim();
    const about_page = URL.canParse(typed) && new URL(typed).protocol === "about:" && !/^(blank|reader)$/i.test(new URL(typed).pathname);
    if (error instanceof RuntimeRefusal && about_page) throw new RuntimeRefusal(`${error.message}. ${FIREFOX_PAGE_HINT}`);
    throw error;
  }
}

define("open.url", {
  name: "open",
  label: "Open URL",
  intent: "Open a URL. It opens here, in a new tab, in a background tab or in a new window. With no URL, a new tab, background tab or window opens the new tab page, and opening here needs a URL.",
  params: [{ name: "url", type: "string", rest: true, main: true, default: [{ value: "", when: { where: ["tab", "window", "background"] } }], values: { from: "open" } }, WHERE_PARAM, CONTAINER_PARAM],
  bridge: true,
  runs_in: "background",
  run: async (ctx, args) => {
    const typed = !ctx.from_source && (!ctx.from_page || ctx.from_line);
    const page = typed ? firefox_page_at(args.url) : undefined;
    if (page !== undefined) return open_typed_firefox_page(ctx, page, args.where, container_of(args));
    await open_in(ctx, await open_url_target(ctx, args.url), args.where, container_of(args));
  },
  jumps: (args) => args.where === "here",
});

// The address a search opens: the engine named, else the default_engine setting, filled from the page of the command's tab.
async function search_target(ctx: CommandContext, engine: unknown, query: string): Promise<string> {
  const { search_engines, settings } = await get_config();
  const name = search_engine_name(engine, settings.default_engine ?? DEFAULT_SETTINGS.default_engine);
  if (!search_engines[name]) throw new RuntimeRefusal(`No search engine named "${name}"`);
  const page = await current_page(ctx);
  return engine_url(search_engines, name, { query, ...(page ? { page } : {}) });
}

define("open.search", {
  name: "search",
  label: "Search",
  intent: "Search with a keyword engine. The engine comes from the search engine list. It defaults to the default_engine setting and the query to the selection, else the query of the search results page you are on.",
  params: [
    // Empty stands for "none named", so the default_engine setting decides.
    { name: "engine", type: "enum", values: { from: "search_engines" }, optional: true },
    { name: "query", type: "string", rest: true, main: true, default: { from: "selection", then: "search_query" } },
    WHERE_PARAM,
    CONTAINER_PARAM,
  ],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => open_in(ctx, await search_target(ctx, args.engine, args.query), args.where, container_of(args)),
  jumps: (args) => args.where === "here",
});

export type AnythingDeps = {
  is_private: (ctx: CommandContext) => Promise<boolean>;
  // The tab's window and privacy, undefined when it is gone.
  read_tab: (tab_id: number) => Promise<{ window_id: number; incognito: boolean } | undefined>;
  activate: (tab_id: number) => Promise<void>;
  focus_window: (window_id: number) => Promise<void>;
  restore_closed: (session_id: string) => Promise<void>;
  target: (ctx: CommandContext, text: string) => Promise<string>;
  search: (ctx: CommandContext, engine: string | undefined, query: string) => Promise<string>;
  open: (ctx: CommandContext, url: string, where: Where) => Promise<void>;
};

// The query holds the reference of the row the finder highlighted, or plain text when no row was. Plain text opens like the last row does.
// A tab row switches to its tab and a closed-tab row restores it, whatever `where` says.
export function make_anything_handlers(deps: AnythingDeps) {
  return {
    run: async (ctx: CommandContext, args: { query: string; where: Where }) => {
      const ref = decode_ref(args.query) ?? { kind: "web" as const, query: args.query };
      const private_line = await deps.is_private(ctx);
      if (ref.kind === "tab") {
        const tab = await deps.read_tab(ref.id);
        if (!tab || tab.incognito !== private_line) throw new RuntimeRefusal("That tab is gone");
        await deps.activate(ref.id);
        if (tab.window_id !== ctx.window_id) await deps.focus_window(tab.window_id);
      } else if (ref.kind === "closed") {
        if (private_line) throw new RuntimeRefusal("A private window has no closed tabs");
        await deps.restore_closed(ref.session_id);
      } else if (ref.kind === "page") await deps.open(ctx, await deps.target(ctx, ref.url), args.where);
      else if (ref.kind === "engine") await deps.open(ctx, await deps.search(ctx, ref.engine, ref.query), args.where);
      else await deps.open(ctx, await deps.target(ctx, ref.query), args.where);
    },
  };
}

const anything_handlers = make_anything_handlers({
  is_private: is_private_context,
  read_tab: async (tab_id) => {
    const tab = await ignore_refusal(browser.tabs.get(tab_id));
    return tab?.windowId === undefined ? undefined : { window_id: tab.windowId, incognito: tab.incognito };
  },
  activate: async (tab_id) => void (await browser.tabs.update(tab_id, { active: true })),
  focus_window: async (window_id) => void (await browser.windows.update(window_id, { focused: true })),
  restore_closed: async (session_id) => void (await browser.sessions.restore(session_id)),
  target: (ctx, text) => typed_url_target(text, own_pages_for(ctx)),
  search: search_target,
  open: (ctx, url, where) => open_in(ctx, url, where),
});

define("open.anything", {
  name: "anything",
  label: "Find anything",
  intent: "Find a page in one list. The list holds open tabs, quickmarks, bookmarks, history, recently closed tabs and search engines. Enter switches to an open tab and restores a closed one. Any other row opens here, or where the flag says. Shift+Enter opens in a new tab. A first word that is an engine's keyword searches that engine.",
  params: [{ name: "query", type: "string", rest: true, main: true, values: { from: "anything" } }, WHERE_PARAM],
  bridge: false,
  runs_in: "background",
  repeatable: false,
  run: (ctx, args) => anything_handlers.run(ctx, args),
  jumps: (args) => args.where === "here",
});

// A register that holds a macro has no text to open.
export async function text_to_open(ctx: CommandContext, register: string): Promise<string> {
  if (register.trim() === "") return navigator.clipboard.readText();
  const name = register.trim();
  const value = await browser_register_store.read(name, await is_private_context(ctx));
  if (Array.isArray(value)) throw new RuntimeRefusal(`Register ${name} holds a macro, not text`);
  const text = value === undefined ? "" : register_text(value);
  if (text === "") throw new RuntimeRefusal(`Register ${name} is empty`);
  return text;
}

define("open.clipboard", {
  name: "paste",
  label: "Open clipboard",
  intent: "Open the URL on the clipboard or in a register. Text that is not a URL is searched with the default_engine setting.",
  params: [WHERE_PARAM, CONTAINER_PARAM, OPEN_REGISTER_PARAM],
  bridge: false,
  runs_in: "background",
  run: async (ctx, args) => {
    // A page can write the clipboard and a register holds yanked page text, so this text never opens DesertFox's own pages, whoever sent the request.
    const target = await typed_url_target(await text_to_open(ctx, args.register), undefined);
    await open_in(ctx, target, args.where, container_of(args));
  },
  jumps: (args) => args.where === "here",
});
