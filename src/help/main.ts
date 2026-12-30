import { load_commands_file } from "../shared/load_commands.ts";
import { COMPILED_KEYMAP_STORAGE_KEY, current_keymap } from "../shared/prefix_tree.ts";
import type { CompiledKeymap } from "../shared/prefix_tree.ts";
import { build_config_status, load_effective_config } from "../shared/config/config_load.ts";
import { default_engine_names } from "../shared/config.ts";
import { BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, BROWSER_MODULE_STATUS_STORAGE_KEY, read_warnings } from "../shared/config/storage_keys.ts";
import { takes_window_keys } from "../shared/browser_module_protocol.ts";
import type { ModuleStatus } from "../shared/browser_module_protocol.ts";
import { shown_keymap } from "../shared/window_table.ts";
import { follow_theme, follow_ui_style_pages, follow_user_css } from "../shared/theme/apply.ts";
import { follow_settings } from "../shared/storage_watch.ts";
import type { Block } from "./blocks.ts";
import { build_help_model } from "./model.ts";
import type { HelpModel } from "./model.ts";
import { command_anchor } from "./commands_view.ts";
import { engine_anchor } from "./search_engines_view.ts";
import { render_help } from "./render.ts";
import { update_config_source } from "./settings_view.ts";
import { section_anchor } from "./sections.ts";
import { close_drawer_on_escape, close_drawer_on_window_blur } from "./sidebar.ts";
import { mount_grant_panel } from "./grant_panel.ts";
import { mount_module_panel } from "./module_panel.ts";
import { create_settings_boxes } from "./settings_boxes.ts";
import { SITE_KEYS_CAPTURE_CLASS } from "./site_keys_page.ts";
import { create_key_capture } from "./keys_page.ts";
import { create_user_css_gate } from "./user_css_gate.ts";
import { create_files_session } from "./files_model.ts";
import { FILES_SOURCE_STORAGE_KEY, HOST_START_PENDING_STORAGE_KEY } from "../shared/config/storage_keys.ts";
import { create_host_start_session } from "./host_start_model.ts";
import { parse_route } from "../shared/page/help_route.ts";
import type { PageId, Route } from "../shared/page/help_route.ts";
import { refused_as, warn_and_go } from "../shared/swallow.ts";
import { listen_for_bundle_requests } from "../shared/page_bundle_tag.ts";
import { mark_lock_on_once } from "../shared/page/lock_on.ts";

declare const browser: MessagingBrowser;

// The boxes that the Reticle sheet draws brackets on in the help page.
const LOCK_ON_BOXES = ".desertfox-help-command, .desertfox-help-tip, .desertfox-help-code";

let stop_section_hold: (() => void) | undefined;
// Its one window listener is registered below, ahead of `content.js` and the drawer's Escape handler.
const key_capture = create_key_capture();
// Registered here, ahead of `content.js`, whose own capture listener stops a bound key such as j before any listener added later. Any key ends the section hold.
window.addEventListener("keydown", () => stop_section_hold?.(), { capture: true, passive: true });
// One session for the page's life: leaving the settings route and coming back keeps an unsaved draft and a running save.
const files_session = create_files_session({ send: (message) => browser.runtime.sendMessage(message), on_change: () => undefined });
const host_start_session = create_host_start_session({
  read_pending: async () => (await browser.storage.local.get(HOST_START_PENDING_STORAGE_KEY))[HOST_START_PENDING_STORAGE_KEY],
  send: (message) => browser.runtime.sendMessage(message),
  on_change: () => boxes.redraw(),
});
void host_start_session.load();
// An import, a reload or another tab changed the stored files: the editor reads them again. A start, a choice or a swap changed the host start question: the banner follows.
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && FILES_SOURCE_STORAGE_KEY in changes) void files_session.load();
  if (area === "local" && HOST_START_PENDING_STORAGE_KEY in changes) void host_start_session.load();
});

const SECTION_HOLD_MS = 5000;

// The Keys, files and settings boxes fill in after the render and push the headings below them down, so a heading scrolled to at render time ends up far off screen. Scroll to it again as the page grows, until the reader scrolls or types or the load is over. The keydown stop is registered at the top of the file.
// A scroll to a place the hold did not set also ends it, which covers a scrollbar drag too.
// The scroll event of the hold's own scrollIntoView can arrive after the page grew again. A scroll event with a changed page height is therefore not judged: it only moves the expected position.
function hold_section_in_view(heading: HTMLElement): void {
  const page = document.querySelector(".desertfox-help-page");
  if (!page) return;
  const root = document.documentElement;
  let held_y = window.scrollY;
  let held_height = root.scrollHeight;
  const observer = new ResizeObserver(() => {
    heading.scrollIntoView();
    held_y = window.scrollY;
    held_height = root.scrollHeight;
  });
  observer.observe(page);
  const reader_events = ["wheel", "touchstart", "pointerdown"];
  const on_scroll = () => {
    if (root.scrollHeight !== held_height) {
      held_y = window.scrollY;
      held_height = root.scrollHeight;
    } else if (window.scrollY !== held_y) stop();
  };
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
    for (const name of reader_events) window.removeEventListener(name, stop, true);
    window.removeEventListener("scroll", on_scroll);
    stop_section_hold = undefined;
  };
  const timer = setTimeout(stop, SECTION_HOLD_MS);
  for (const name of reader_events) window.addEventListener(name, stop, { capture: true, passive: true });
  window.addEventListener("scroll", on_scroll, { passive: true });
  stop_section_hold = stop;
}

// `refresh` draws the same route again after a settings change. The caller keeps scroll and focus, so the route's own scroll and focus rules stay out.
function show_route(model: HelpModel, guide: Block[], engines: string[], cause: "first" | "moved" | "refresh"): void {
  const route = parse_route(location.hash);
  stop_section_hold?.();
  boxes.stop_all();
  render_help(document.body, model, route, guide);
  boxes.mount_all(route, model, engines);
  shown_page = route.page;
  if (cause === "refresh") return;
  land_on(route, cause);
}

// Scrolls and focuses where the route points. Runs after a render, and alone on a move within a page that keeps its own state.
function land_on(route: Route, cause: "first" | "moved"): void {
  stop_section_hold?.();
  // The render removed the link that had focus. Not on first load, where focus belongs to the browser.
  const section_heading = route.section === undefined ? null : document.getElementById(section_anchor(route.page, route.section));
  if (section_heading) {
    // The Advanced block is collapsed, so a link to a section inside it opens it first.
    const collapsed = section_heading.closest("details");
    if (collapsed) collapsed.open = true;
    section_heading.scrollIntoView();
    section_heading.focus({ preventScroll: true });
    hold_section_in_view(section_heading);
    // The popup link names a site, so the keys the site keeps are what the reader types next.
    if (route.site_keys !== undefined) document.querySelector<HTMLElement>(`.${SITE_KEYS_CAPTURE_CLASS}`)?.focus({ preventScroll: true });
    return;
  }
  if (cause === "moved") document.querySelector<HTMLElement>(".desertfox-help-page h1")?.focus({ preventScroll: true });
  // A new page starts at the top. An engine or command link scrolls to its row or card.
  const anchor = route.engine !== undefined ? engine_anchor(route.engine) : route.command !== undefined ? command_anchor(route.command) : undefined;
  const row = anchor === undefined ? null : document.getElementById(anchor);
  if (row) {
    row.classList.add("desertfox-help-current");
    row.scrollIntoView();
  } else {
    window.scrollTo(0, 0);
  }
}

// What the key editor's command field offers: the command line names and aliases, the aliases of the config, and the snippets. The check validates the whole text, so these only complete the first word.
async function command_names(): Promise<string[]> {
  const snippets = await refused_as(browser.runtime.sendMessage({ type: "list_snippets" }), undefined);
  const { config } = await load_effective_config();
  const names = [
    ...(await load_commands_file()).commands.flatMap((command) => [command.name ?? command.id, ...(command.aliases ?? [])]),
    ...Object.keys(config.command_aliases),
    ...(snippets?.ok ? snippets.snippets.flatMap((snippet) => (snippet.id ? [snippet.id] : [])) : []),
  ];
  return [...new Set(names)].sort();
}

// `engines` are the names the Settings page's default engine control offers.
type Inputs = { model_: HelpModel; guide: Block[]; engines: string[] };
let current: Inputs | undefined;
let loaded_guide: Block[] | undefined;

const read_module_status = async (): Promise<ModuleStatus | undefined> => (await browser.storage.session.get(BROWSER_MODULE_STATUS_STORAGE_KEY))[BROWSER_MODULE_STATUS_STORAGE_KEY] as ModuleStatus | undefined;
// Whether the keys the pages show are those of a module that takes the window table.
let window_keys_taken = false;

// Reads everything the pages show. The settings change the Home rows and the engines, so every draw reads them again.
async function load_inputs(): Promise<Inputs> {
  const commands_file = await load_commands_file();
  const stored = await browser.storage.local.get(COMPILED_KEYMAP_STORAGE_KEY);
  const warnings = await read_warnings(browser.storage);
  const { config, source, edits, config_settings } = await load_effective_config();
  window_keys_taken = takes_window_keys(await read_module_status());
  const keymap = current_keymap(stored[COMPILED_KEYMAP_STORAGE_KEY] as CompiledKeymap | undefined);
  const model = build_help_model(
    commands_file.commands,
    keymap && shown_keymap(keymap, window_keys_taken),
    warnings,
    { search_engines: Object.keys(config.search_engines) },
    config.search_engines,
    // The same shape the background stores, built from the fresh load so a config.reload shows at once.
    build_config_status(source, config_settings, edits),
  );
  // A missing guide must not blank the other pages. The guide ships with the build, so one fetch serves every draw.
  loaded_guide ??= await refused_as<Block[], Block[]>(fetch(browser.runtime.getURL("search_engines_guide.json")).then((response) => response.json()), []);
  return { model_: model, guide: loaded_guide, engines: default_engine_names(config.search_engines) };
}

// The Settings page follows storage by itself and keeps what the user is typing, so a full redraw there would only clobber it. It still takes the new inputs, for the next page.
// The Practice page is left alone for the same reason: a theme change must keep the typed text, the selection and the caret. Its prompts follow a rebind when the page opens again.
// Pages that hold state a rebuild would wipe (typed text, a caret, counts). They are not drawn again on a settings change or a move within the page.
const KEEPS_STATE_PAGES: PageId[] = ["settings", "practice"];
let shown_page: PageId | undefined;

// Counts draws. The storage listeners below start draws outside `follow_settings`, so two can overlap, and only the newest renders. The first draw is never passed: those listeners wait for `current`.
let draw_generation = 0;
// A warnings change that came before the first draw set `current`. The first draw may have read the warnings before it, and the writer sends no repeat, so one redraw follows the first.
let redraw_after_first = false;

async function draw(first: boolean): Promise<void> {
  const generation = ++draw_generation;
  const inputs = await load_inputs();
  if (generation !== draw_generation) return;
  current = inputs;
  if (first) {
    show_route(current.model_, current.guide, current.engines, "first");
    mark_lock_on_once(document.body, LOCK_ON_BOXES);
    if (redraw_after_first) {
      redraw_after_first = false;
      void draw(false).catch(warn_and_go("help.snapshot_warnings"));
    }
  }
  else if (!KEEPS_STATE_PAGES.includes(parse_route(location.hash).page)) show_route(current.model_, current.guide, current.engines, "refresh");
  else update_config_source(current.model_);
}

window.addEventListener("keydown", key_capture.on_keydown, true);
window.addEventListener("keydown", close_drawer_on_escape, true);
window.addEventListener("blur", close_drawer_on_window_blur);
window.addEventListener("hashchange", () => {
  if (!current) return;
  const route = parse_route(location.hash);
  if (route.page === shown_page && KEEPS_STATE_PAGES.includes(route.page)) {
    // A link that names a site points the form at it and keeps the rest of the page as it is.
    if (route.site_keys !== undefined) boxes.set_site(route.site_keys);
    land_on(route, "moved");
  } else show_route(current.model_, current.guide, current.engines, "moved");
});
listen_for_bundle_requests();
follow_ui_style_pages(follow_theme(":root, .desertfox-help"));
const open_user_css_hold = create_user_css_gate(follow_user_css());
const boxes = create_settings_boxes({ send: (message) => browser.runtime.sendMessage(message), on_changed: browser.storage.onChanged as never, key_capture, command_names, files_session, host_start_session, open_hold: open_user_css_hold });
follow_settings(draw);
// A module that comes or goes changes which keys run. The status is written again on each hello, so only a change of that draws.
// A snapshot part dropped over its cap, or fitting again, changes the warnings with no settings change.
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY in changes) {
    if (!current) return void (redraw_after_first = true);
    return void draw(false).catch(warn_and_go("help.snapshot_warnings"));
  }
  const change = area === "session" ? changes[BROWSER_MODULE_STATUS_STORAGE_KEY] : undefined;
  if (change && current && takes_window_keys(change.newValue as ModuleStatus | undefined) !== window_keys_taken) void draw(false).catch(warn_and_go("help.window_keys"));
});
mount_grant_panel(open_user_css_hold());
mount_module_panel(open_user_css_hold());
