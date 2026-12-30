// A handler must never refuse an argument value that the param schema accepts: every static rule lives in the schema.
// For each background command, the test builds args the one validator accepts, runs the real handler against a stub
// `browser`, and fails on any throw that is not a RuntimeRefusal.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import type { CommandContext, ParamDef } from "../../src/shared/command.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import type { EnumSources } from "../../src/shared/registry/check_args.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { is_dynamic_values, static_values } from "../../src/shared/registry/params.ts";

// Handlers that throw a TypeError on the stub whatever the args, each with the reason. Empty now: every background handler runs through. Nothing else may throw a TypeError.
const CANNOT_RUN_ON_STUB: Record<string, string> = {};

// One text each setting accepts. A name missing here gets "x", which the validator may drop.
const VALID_SETTING_TEXT: Record<string, string> = { which_key_delay_ms: "500", hint_letters: "asdf", next_patterns: "a.com b.com", light_intensity: "4", home_page: "https://example.org", default_engine: "stub", theme: "stub", cmdline_prompt: ">", history_completion_max: "5", history_list_max: "5", newtab_bookmarks_max: "5", newtab_recent_tabs_max: "5", newtab_clock: "digital", newtab_clock_format: "24", open_completion: "bookmarks", which_key_border: "round", mode_indicator: "off", new_tab_page: "desertfox" };

// Refusals a handler may give on the stub, from its state or the config and not from an argument value: no sound playing, no
// container, bookmark or home page, a tab that cannot unload, nothing to repeat. A refusal that matches no entry fails, so a
// handler that starts refusing accepted args shows up. An entry that never matches fails too.
const EXPECTED_REFUSALS: Record<string, RegExp[]> = {
  // The stub's toggleReaderMode rejects, as Firefox does for a tab that is no article.
  // The stub window has one tab, so a close range holds every tab.
  // The stub keeps no tab value, so a send to a new workspace finds none of its tags.
  // The stub tab is in no group, holds no bookmark, cannot be unloaded and is already loaded.
  "tab.act": [/holds every shown tab in the window/, /holds every tab in the window/, /closed or left the window before they were sent/, /is in a group/, /^Nothing to remove/, /^unloaded 0 tabs/, /^loaded 0 tabs/],
  "page.reader": [/cannot show this page in Reader View/],
  "help.key": [/has no normal-mode binding/],
  // The stub has no browser module, and only the module opens the shortcuts view or replaces a tab.
  "browser.open_firefox_page": [/^Needs the browser module/],
  // The stub config knows no theme or engine of that name, in the files or in the browser.
  "settings.set": [/no theme named "stub"/, /no search engine named "stub"/],
  "tab.alternate": [/no previous tab/],
  // The stub storage holds no tab that `u` reopened.
  "tab.redo_close": [/nothing to redo/],
  "tab.alternate_any_window": [/no previous tab/],
  "tab.goto_audible": [/no tab is playing sound/],
  "tab.switch": [/matches .* equally, use a number/],
  "tab.move": [/matches .* equally/],
  "tab.unload": [/matches .* equally/, /unloaded 0 tabs/],
  "tab.load": [/matches .* equally/, /loaded 0 tabs/],
  "tab.reopen_in_container": [/No container named/],
  "tab.attach": [/already in that window/],
  "tab.split_other": [/not in a split view/],
  "tab.split_swap": [/not in a split view/],
  "pane.split": [/Needs the browser module/],
  "pane.unsplit": [/Needs the browser module/],
  "pane.close_both": [/Needs the browser module/],
  "pane.close_other": [/not in a split view/],
  // The stub's windows never close.
  "window.close_others": [/1 window stayed open/],
  "pane.resize": [/Needs the browser module/],
  "pane.focus": [/Needs the browser module/],
  "pane.equalize": [/Needs the browser module/],
  "pane.focus_side": [/Needs the browser module/],
  "pane.move": [/Needs the browser module/],
  "ai_chat.ask": [/Needs the browser module/],
  "sidebar_panel.toggle": [/Needs the browser module/],
  "sidebar_panel.close": [/Needs the browser module/],
  "hint.browser": [/Needs the browser module/],
  "copy.page_links": [/Needs the browser module/],
  // Find goes through the browser module's Finder, which the stub lacks.
  "find.page": [/needs the browser module's command line panel/, /The browser module could not read the selection here/],
  "find.page_text": [/needs the browser module/i],
  "find.strip": [/needs the browser module/i],
  "find.page_next": [/needs the browser module/i],
  "find.page_prev": [/needs the browser module/i],
  // The browser module runs these in the sidebar. The extension has no focus there.
  "sidebar.down": [/Works only with focus in the sidebar/],
  "sidebar.up": [/Works only with focus in the sidebar/],
  "sidebar.first": [/Works only with focus in the sidebar/],
  "sidebar.last": [/Works only with focus in the sidebar/],
  "sidebar.open": [/Works only with focus in the sidebar/],
  "sidebar.expand": [/Works only with focus in the sidebar/],
  "sidebar.collapse": [/Works only with focus in the sidebar/],
  "sidebar.close_item": [/Works only with focus in the sidebar/],
  "sidebar.filter": [/Works only with focus in the sidebar/],
  "sidebar.visual": [/Works only with focus in the sidebar/],
  "sidebar.leave": [/Works only with focus in the sidebar/],
  "sidebar.find_next": [/Works only with focus in the sidebar/],
  "sidebar.find_prev": [/Works only with focus in the sidebar/],
  "sidebar.select": [/Works only with focus in the sidebar/],
  "sidebar.move_down": [/Works only with focus in the sidebar/],
  "sidebar.move_up": [/Works only with focus in the sidebar/],
  "sidebar.drop": [/Works only with focus in the sidebar/],
  "sidebar.duplicate": [/Works only with focus in the sidebar/],
  "sidebar.inert": [/Works only with focus in the sidebar/],
  // The browser module walks Firefox's menus and panels by these. The extension has no focus there.
  "popup.move": [/Works only in a menu or panel/],
  "popup.activate": [/Works only in a menu or panel/],
  "popup.close": [/Works only in a menu or panel/],
  // The keys of DevTools. The extension has no focus there either.
  "devtools.move": [/Works only in DevTools/],
  "devtools.hints": [/Works only in DevTools/],
  "devtools.visual": [/Works only in DevTools/],
  "devtools.search": [/Works only in DevTools/],
  "devtools.tool": [/Works only in DevTools/],
  "tabgroup.remove": [/no group/],
  "tabgroup.close": [/no group/],
  "tabgroup.close_others": [/no group/],
  "tabgroup.name": [/no group/],
  "tabgroup.collapse": [/no group/],
  "tabgroup.expand": [/no group/],
  "tabgroup.toggle": [/no group/],
  "tabgroup.color": [/no group/],
  "tabgroup.next": [/no tab groups/],
  "tabgroup.prev": [/no tab groups/],
  "bookmark.open": [/no bookmark matches/, /no folder matches/],
  "history.open": [/no history entry matches/],
  "history.delete": [/no history entry for/],
  "bookmark.remove": [/no bookmark matches/, /No bookmark for this page/, /no folder matches/, /No bookmark with that id/],
  "bookmark.add": [/Already bookmarked/, /no folder matches/],
  "bookmark.move": [/no folder matches/],
  "bookmark.open_folder": [/no folder matches/],
  "bookmark.rename": [/no bookmark matches/, /No bookmark for this page/],
  "bookmark.edit_url": [/no bookmark matches/, /No bookmark for this page/],
  // The stub captures no image.
  "page.screenshot": [/Could not capture the page/],
  "page.home": [/set home_page in settings.toml/],
  "open.url": [/No container named/],
  "open.search": [/No search engine named/],
  "open.clipboard": [/No container named/],
  "open.tabs_list": [/No web addresses to open/],
  "session.open": [/No session named/],
  "session.delete": [/No session named/],
  "session.rename": [/No session named/],
  // The stub keeps no sessions window value, so even a new finds no workspace in the window after its write.
  "workspace.new": [/has no workspaces/],
  // A switch or move looks the name up first, and the stub registry holds none.
  "workspace.switch": [/No workspace named/],
  "workspace.move": [/No workspace named/],
  "workspace.rename": [/has no workspaces/, /No workspace named/],
  "workspace.close": [/has no workspaces/],
  "workspace.close_others": [/has no workspaces/],
  "workspace.open": [/has no workspaces/],
  "workspace.slot": [/No workspace with number/],
  "workspace.last": [/has no workspaces/],
  "workspace.shift": [/has no workspaces/],
  "workspace.number": [/has no workspaces/, /No workspace named/],
  "tabgroup.workspace": [/the tab is in no group/],
  // The stub window has no range to keep.
  "tab.visual": [/The tab range has ended/],
  "command.repeat": [/Nothing to repeat/],
  "url.increment": [/has no number/],
  "register.list": [/is empty/],
  "macro.stop": [/Not recording a macro/],
  // The background wires the replay after it builds the router, which this test does not.
  "macro.play": [/Macro replay is not ready yet/],
  "quickmark.open": [/No quickmark/],
  "quickmark.list": [/No quickmark/],
  "quickmark.delete": [/is not saved/],
  "mark.list": [/No marks?/],
  "mark.delete": [/No mark/],
  "mark.clear": [/No marks to clear/],
  // The stub browser has no add-on to read the install type from.
  "native.update": [/Host update failed/],
  "media.act": [/No video or audio on this page/, /No quality control on this page/, /No next video/, /needs Firefox 153 or newer/, /No video on this page/],
};

const SOURCES: EnumSources = { search_engines: ["stub_engine"], containers: ["stub_container"] };
const CTX: CommandContext = { tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" };

const STUB_TAB = { id: 1, windowId: 1, index: 0, active: true, pinned: false, audible: false, discarded: false, incognito: false, status: "complete", url: "https://example.org/a", title: "A", cookieStoreId: "firefox-default", lastAccessed: 3, mutedInfo: { muted: false } };
const STUB_TABS = [STUB_TAB, { ...STUB_TAB, id: 2, index: 1, active: false, url: "https://example.org/b", title: "B", lastAccessed: 2 }, { ...STUB_TAB, id: 3, index: 2, active: false, title: "C", lastAccessed: 1 }];
const STUB_WINDOWS = [
  { id: 1, type: "normal", incognito: false, focused: true, tabs: STUB_TABS },
  { id: 2, type: "normal", incognito: false, focused: false, tabs: [{ ...STUB_TAB, id: 4, windowId: 2 }] },
];
const STUB_CLOSED = [{ tab: { ...STUB_TAB, sessionId: "s1" } }, { window: { sessionId: "s2" } }];
const STUB_MARK = { id: "b1", title: "Mark", url: "https://example.org/m", type: "bookmark" };

// What each browser call answers. A call that is not listed answers undefined.
const STUB_ANSWERS: Record<string, unknown> = {
  "management.getSelf": { installType: "normal" },
  "runtime.getBrowserInfo": { version: "130.0" },
  "runtime.getPlatformInfo": { os: "linux", arch: "x86-64" },
  "tabs.query": STUB_TABS,
  "tabs.get": STUB_TAB,
  "tabs.update": STUB_TAB,
  "tabs.create": STUB_TAB,
  "tabs.duplicate": STUB_TAB,
  "tabs.move": [STUB_TAB],
  "tabs.getZoom": 1,
  "tabGroups.query": [],
  "tabs.executeScript": [],
  "cookies.getAll": [],
  "windows.getAll": STUB_WINDOWS,
  "windows.get": STUB_WINDOWS[0],
  "windows.create": STUB_WINDOWS[0],
  "windows.update": STUB_WINDOWS[0],
  "sessions.getRecentlyClosed": STUB_CLOSED,
  "sessions.restore": { tab: STUB_TAB },
  "bookmarks.search": [STUB_MARK],
  "bookmarks.getTree": [{ id: "root", title: "", children: [STUB_MARK] }],
  "bookmarks.create": STUB_MARK,
  "history.search": [],
  "history.getVisits": [],
  "contextualIdentities.query": [{ name: "stub_container", cookieStoreId: "firefox-container-1", color: "blue", icon: "circle" }],
  "permissions.contains": true,
  "storage.session.get": {},
  "storage.local.get": {},
  "runtime.getURL": "moz-extension://stub/home.html",
  "runtime.sendNativeMessage": { ok: true, config_dir: "/stub/desertfox", config_dir_exists: true, files: { "settings.toml": "" } },
};

// A `browser` whose calls answer from STUB_ANSWERS, so a handler runs past its first browser call into its own checks.
function stub_browser(): unknown {
  const namespace = (path: string): unknown =>
    new Proxy(function () {}, {
      get: (_target, key) => (typeof key === "symbol" || key === "then" ? undefined : key === "id" ? "stub@desertfox" : namespace(`${path}${path === "" ? "" : "."}${key}`)),
      apply: () => (path === "tabs.toggleReaderMode" ? Promise.reject(new Error("The specified tab cannot be placed into reader mode.")) : path.startsWith("runtime.getURL") ? STUB_ANSWERS["runtime.getURL"] : Promise.resolve(STUB_ANSWERS[path])),
    });
  return namespace("");
}

function candidates(param: ParamDef): readonly unknown[] {
  switch (param.type) {
    case "int":
      return [-1, 0, 1, 2];
    case "float":
      return [-1, 0, 1, 1.5];
    case "bool":
      return [false, true];
    case "enum":
      return static_values(param) ?? (is_dynamic_values(param.values) ? (SOURCES[param.values.from] ?? ["x"]) : ["x"]);
    case "key":
      return ["", "a", "Z", "1", "x"];
    case "string":
      // A named register is empty on the stub, which is a runtime refusal of its own and would hide what the other params do.
      if (param.name === "register") return [""];
      // The panel param takes a panel word or an add-on id, and the schema rejects the other texts.
      if (param.name === "panel") return ["bookmarks", "x@y"];
      // The id param takes a bookmark id of 12 characters. The blank last candidate keeps the all-params set on the typed-text path.
      if (param.name === "id") return ["abcdefghijkl", "", " "];
      // An address param refuses the other texts in the schema, so it needs one address to reach the handler.
      return ["", " ", "1", "x", "1 x", ...(param.format === "url" ? ["https://example.org/m"] : []), ...(static_values(param) ?? [])];
  }
}

// The base args leave every param out, then each param takes each candidate alone. A set the validator rejects is dropped.
function accepted_args(command: NonNullable<ReturnType<typeof registry.get>>): Record<string, unknown>[] {
  const params = command.params ?? [];
  const sets: Record<string, unknown>[] = [{}];
  for (const param of params) for (const value of candidates(param)) sets.push({ [param.name]: value });
  const required = Object.fromEntries(params.map((param) => [param.name, candidates(param).at(-1)]));
  sets.push(required);
  // A value that the named setting accepts, so a handler's parse branch runs. One-param-at-a-time sets leave `value` empty.
  const value_param = params.find((param) => param.value_of !== undefined);
  if (value_param) for (const name of static_values(params.find((param) => param.name === value_param.value_of)!) ?? []) sets.push({ [value_param.value_of as string]: name, [value_param.name]: VALID_SETTING_TEXT[name] ?? "x" });
  return sets.filter((args) => check_args(command, args, SOURCES).ok).map((args) => (check_args(command, args, SOURCES) as { args: Record<string, unknown> }).args);
}

test("no background handler refuses args the schema accepts", async () => {
  (globalThis as unknown as { browser: unknown }).browser = stub_browser();
  Object.defineProperty(globalThis.navigator, "clipboard", { value: { readText: async () => "stub text", writeText: async () => undefined }, configurable: true });
  const failures: string[] = [];
  const stuck = new Set<string>();
  const used = new Set<string>();
  try {
    for (const command of registry.list()) {
      if (command.runs_in !== "background") continue;
      for (const args of accepted_args(command)) {
        try {
          await Promise.race([Promise.resolve(command.run!(CTX, args)), new Promise((resolve) => setTimeout(resolve, 200))]);
        } catch (error) {
          if ((error as Error).name === "RuntimeRefusal") {
            const index = (EXPECTED_REFUSALS[command.id] ?? []).findIndex((pattern) => pattern.test((error as Error).message));
            if (index >= 0) used.add(`${command.id}#${index}`);
            else failures.push(`${command.id} ${JSON.stringify(args)}: unexpected refusal: ${(error as Error).message}`);
            continue;
          }
          if (error instanceof TypeError && Object.hasOwn(CANNOT_RUN_ON_STUB, command.id)) {
            stuck.add(command.id);
            continue;
          }
          failures.push(`${command.id} ${JSON.stringify(args)}: ${(error as Error).name}: ${(error as Error).message}`);
        }
      }
    }
  } finally {
    delete (globalThis as unknown as { browser?: unknown }).browser;
    delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
  }
  assert.deepEqual(failures, []);
  // An entry that no longer gets stuck is stale, so the list stays honest.
  const stale_refusals = Object.entries(EXPECTED_REFUSALS).flatMap(([id, patterns]) => patterns.map((_, index) => `${id}#${index}`)).filter((key) => !used.has(key));
  assert.deepEqual(stale_refusals, []);
  assert.deepEqual(Object.keys(CANNOT_RUN_ON_STUB).filter((id) => !stuck.has(id)), []);
});

// Content handlers need a page to run on, so the stub run above cannot reach them. This scan covers them and the rest of
// src/ instead: a plain `new Error` is allowed only where it is not a refusal a handler gives. Each entry says why. A
// plain throw that a handler gives belongs to RuntimeRefusal.
const PLAIN_ERRORS: Record<string, { count: number; why: string }> = {
  "src/background/browser_module_rpc.ts": { count: 20, why: "a refused page call or a failed push on a locked page or to a panel or popup of another add-on, turned into an error answer or a rejected tabs.sendMessage stand-in, not a command handler" },
  "src/background/browser_module_page_keys.ts": { count: 3, why: "a refused register.read request from the browser module, turned into the module's error reply, not a command handler" },
  "src/background/browser_module_positions.ts": { count: 4, why: "a refused page_position request from the browser module (a bad field, a gone tab), turned into the module's error reply, not a command handler. The rate cap and a store refusal are RuntimeRefusal, whose text the reply carries" },
  "src/background/browser_module_workspaces.ts": { count: 2, why: "a refused workspaces.read request from the browser module (over the rate cap, a gone tab), turned into the module's error reply, not a command handler" },
  "src/background/browser_module_run.ts": { count: 5, why: "a refused run or tab range request from the browser module, turned into the module's error reply, not a command handler" },
  "src/background/chrome_hints.ts": { count: 3, why: "a refused or superseded hint start from the browser module, turned into the module's error reply so it gives the keys back, not a command handler" },
  "src/content/locked_shim.ts": { count: 11, why: "the extension API stand-in on a locked page, rejecting as runtime.sendMessage and storage.local.get reject, not a command handler" },
  "src/background/browser_deps.ts": { count: 3, why: "the page's refusal to add a bundle tag, turned into the could-not-load refusal by the bundle loader, a rejected tabs.sendMessage stand-in for a panel or popup while no module is wired, and a chatbot page load with no chatbot support wired, not a command handler" },
  "src/background/bundle_loader.ts": { count: 1, why: "a chatbot page load with no module route, turned into the could-not-load refusal by the loader, not a command handler" },
  "src/background/chat_page.ts": { count: 4, why: "a send to a chatbot page that is gone, a load of an unknown bundle or one the module refused, turned into the loader's could-not-load refusal or a failed send of a reply, not a command handler" },
  "src/background/favicon_saver.ts": { count: 1, why: "a redrawn icon that is too large, turned into a skipped save by the saver, not a command handler" },
  "src/background/rank_index.ts": { count: 1, why: "a question to the background that failed, which the history cache turns into a fill to try again, not a command handler" },
  "src/background/native_client.ts": { count: 1, why: "a write of a path the host's kind table has no row for: a caller bug, never a state of the folder" },
  "src/background/keymap_message.ts": { count: 1, why: "a message reply for the keys page, turned into { ok: false } by `failure`, not a command handler" },
  "src/background/ui_style_source.ts": { count: 1, why: "a failed read of a packaged file, caught and logged in the same file, never a handler refusal" },
  "src/background/snippets.ts": { count: 1, why: "inside the snippet code that runs in the page, where RuntimeRefusal does not exist" },
  "src/shared/key_docs.ts": { count: 1, why: "a settings doc that names an action missing from the binding table: a typo in our own prose, caught by the doc scan test, not a command handler" },
  "src/shared/page_bundle_tag.ts": { count: 1, why: "a bundle tag that failed to load, turned into the could-not-load refusal by the bundle loader, not a command handler" },
  "src/content/run_content.ts": { count: 1, why: "a bundle command without a bundle: a registry bug, not a state of the page" },
  "src/shared/settings_plan.ts": { count: 1, why: "a saved edit of a setting other than a consent one: the schema keeps `:set` and `:toggle` from it, so only a `change_setting` message reaches it, turned into { ok: false } by `failure`" },
};

function source_files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? source_files(`${folder}/${entry.name}`) : entry.name.endsWith(".ts") ? [`${folder}/${entry.name}`] : []));
}

test("a plain Error in src/ is only a programming error or a message reply, never a handler refusal", () => {
  const found: Record<string, number> = {};
  for (const file of source_files("src")) {
    const count = readFileSync(file, "utf8").split("\n").filter((line) => /\bnew Error\(/.test(line)).length;
    if (count > 0) found[file] = count;
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(PLAIN_ERRORS).map(([file, { count }]) => [file, count])));
});
