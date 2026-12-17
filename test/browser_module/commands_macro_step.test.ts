import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, key_event, PAGE_KEYS_FILE, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const DEFAULT_TREE = scope_tree_of(
  compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled,
  locked_page_command_ids(registry.list()),
  (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  },
);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

function started(records_keys: boolean, { private_window = false, records_private_keys = false, commands_source = source_of(COMMANDS_FILE), page_keys_source = source_of(PAGE_KEYS_FILE) } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: commands_source, [PAGE_KEYS_FILE]: page_keys_source } });
  firefox.start_extension({ private_access: private_window });
  const window = firefox.make_window({ private_window });
  window.load();
  const tab = window.add_tab();
  const second = window.add_tab();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: { ...DEFAULT_TREE, ...(records_keys && { records_keys: true }), ...(records_private_keys && { records_private_keys: true }) } });
  const press = (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { target: tab.browser, originalTarget: tab.browser, ...patch }));
  const type = (...keys: string[]) => keys.map((key) => press(key));
  const sent = (kind: string) => ((firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { kind?: string; args?: unknown }[]).filter((message) => message.kind === kind).map((message) => plain(message.args));
  return { firefox, window, tab, second, press, type, sent };
}

test("while the tree says records_keys, a native leaf that ran is reported with its keys, count and tab, and a forward leaf is not", () => {
  const { type, press, sent, window, firefox } = started(true);
  type("3", "J");
  assert.deepEqual(sent("macro.step"), [], "j waits behind the counted J, so the recorded order is kept");
  press("j");
  type("x", "x");
  const asked = (firefox.read_holder("desertfox_browser_module_from_module") ?? []) as { id: string; kind: string }[];
  firefox.extension_writes("desertfox_browser_module_from_extension", [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: asked.find(({ kind }) => kind === "run")!.id, ok: true }]);
  assert.deepEqual(window.tab_moves, [], "the counted J goes to the extension, which records it as the router does");
  const steps = sent("macro.step");
  assert.deepEqual(steps.map(({ keys, count }: { keys: string; count: number }) => [keys, count]), [["j", 0]], "no step for the forwarded J, so a replay runs it once");
  assert.ok(steps.every(({ tab_id }: { tab_id: number }) => Number.isInteger(tab_id)));
  assert.deepEqual(sent("run"), [{ keys: "J", count: 3 }, { keys: "x x", count: 0 }], "the forward leaf goes as a run, which the router records");
});

test("]] in a walk from outside the page, as the sidebar and DevTools start it, acts over a web page as if the tree did not bind it: no notice and no step", () => {
  const { ["]"]: next_group, ["["]: previous_group, ...other_keys } = DEFAULT_TREE.children;
  const without = (group: unknown, token: string) => ({ children: Object.fromEntries(Object.entries((group as { children: object }).children).filter(([key]) => key !== token)) });
  const unbound = { ...DEFAULT_TREE, children: { ...other_keys, "]": without(next_group, "]"), "[": without(previous_group, "["), Q: { children: { x: { native: "page.follow", args: { direction: "next", steps: 1 } } } } } };
  const no_group = { ...unbound, children: Object.fromEntries(Object.entries(unbound.children).filter(([key]) => key !== "Q")) };
  const walked = (tree: object, principal: string, live: boolean, keys: string[], group?: string) => {
    const { firefox, window, tab, sent } = started(true);
    firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: { ...tree, records_keys: true } });
    Object.assign(tab.browser, { browsingContext: { currentWindowGlobal: { documentPrincipal: { spec: principal } } } });
    if (live) firefox.report(tab.browser, { inner: 10, listeners: 1, field: false });
    const core = firefox.Services.desertfox_browser_module as { key_walk(win: unknown, options: object): { feed(event: FakeEvent): unknown } | undefined };
    const walk = core.key_walk(vm.runInContext("globalThis", window.win.context!), { ...(group !== undefined && { group }) });
    const steps = keys.map((key) => plain(walk?.feed(key_event(key)) ?? null));
    return { steps, notices: sent("notice.show").map(({ notice }: { notice: string }) => notice), recorded: sent("macro.step").map(({ keys: path }: { keys: string }) => path), moves: firefox.sent_to_frames.filter(({ name }) => name.endsWith(":page-key")).length };
  };
  const web = "https://example.org/";
  for (const keys of [["]", "]"], ["3", "[", "["], ["]", "x"]]) {
    const over_web = walked(DEFAULT_TREE, web, true, keys);
    assert.deepEqual(over_web, walked(no_group, web, true, keys), keys.join(""));
    assert.deepEqual([over_web.notices, over_web.recorded, over_web.moves], [[], [], 0], keys.join(""));
  }
  assert.deepEqual(walked(unbound, web, true, ["Q", "x"]), walked(no_group, web, true, ["Q", "x"]), "a prefix that leads only to it goes with it");
  assert.deepEqual(walked(DEFAULT_TREE, web, true, ["]", "l"]).recorded, ["] l"], "its other keys stay");
  const locked = walked(DEFAULT_TREE, "about:support", false, ["]", "]"]);
  assert.deepEqual([locked.notices, locked.recorded], [["page_no_next"], ["] ]"]], "a locked page says it");
  const pdf = walked(DEFAULT_TREE, "resource://pdf.js/web/viewer.html", true, ["]", "]"]);
  assert.deepEqual([pdf.notices, pdf.moves], [[], 1], "the PDF viewer moves, with its page code on too");
});

test("a module from before page.follow drops its leaf and keeps the rest of the tree, so ]] shows no notice, moves nothing and is not recorded", () => {
  const without = (source: string, cut: string) => {
    assert.ok(source.includes(cut), cut);
    return source.replace(cut, "");
  };
  const commands_source = without(source_of(COMMANDS_FILE), '"page.follow": { direction: "field_direction", steps: "int" },');
  const page_keys_source = source_of(PAGE_KEYS_FILE).replace(/\n {4}core\.define_command\("page\.follow", \{.*?\n {4}\}\);/s, "");
  assert.ok(!page_keys_source.includes('define_command("page.follow"'));
  for (const spec of ["https://example.org/", "about:support", "resource://pdf.js/web/viewer.html"]) {
    const { firefox, tab, type, press, sent, window } = started(true, { commands_source, page_keys_source });
    Object.assign(tab.browser, { browsingContext: { currentWindowGlobal: { documentPrincipal: { spec } } } });
    const moves = () => firefox.sent_to_frames.filter(({ name, data }) => name.endsWith(":page-key") && (data as { id: string }).id === "page.follow");
    type("]", "]");
    press("Escape");
    const core = firefox.Services.desertfox_browser_module as { key_walk(win: unknown, options: object): { feed(event: FakeEvent): unknown } };
    const walk = core.key_walk(vm.runInContext("globalThis", window.win.context!), {});
    for (const key of ["]", "]"]) walk.feed(key_event(key));
    assert.deepEqual([sent("notice.show"), sent("macro.step"), moves()], [[], [], []], spec);
    press("Escape");
    type("J");
    assert.equal(window.tab_moves.length, 1, `${spec}: the rest of the tree runs`);
  }
});

test("a forward key's repeat goes as a run with the repeat flag, and its first press does not", () => {
  const { press, sent } = started(true);
  press("H");
  press("H", { repeat: true });
  press("H", { repeat: true });
  assert.deepEqual(sent("run"), [{ keys: "H", count: 0 }, { keys: "H", count: 0, repeat: 1 }, { keys: "H", count: 0, repeat: 1 }]);
});

test("a captured mark key is reported with the letter typed, and a key that names no mark reports nothing", () => {
  const { type, sent } = started(true);
  type("m", "a");
  type("m", "-");
  assert.deepEqual(sent("macro.step").map(({ keys }: { keys: string }) => keys), ["m a"]);
});

test("a held key reports its first press only", () => {
  const { press, sent, window } = started(true);
  press("J");
  press("J", { repeat: true });
  press("J", { repeat: true });
  assert.equal(window.tab_moves.length, 3, "the held key still runs");
  assert.equal(sent("macro.step").length, 1);
});

test("without records_keys, as with no recording or an older extension, nothing is reported", () => {
  const { type, sent, window } = started(false);
  type("J");
  type("j");
  assert.equal(window.tab_moves.length, 1);
  assert.deepEqual(sent("macro.step"), []);
});

test("the reports stop at the rate cap within one second", () => {
  const { press, firefox } = started(true);
  // The module's list keeps its newest 16 messages only, so the sends are counted at the core.
  const core = firefox.Services.desertfox_browser_module as { send: (kind: string, ...rest: unknown[]) => unknown };
  const send = core.send.bind(core);
  let steps = 0;
  core.send = (kind, ...rest) => ((steps += kind === "macro.step" ? 1 : 0), send(kind, ...rest));
  for (let index = 0; index < 30; index++) press("j");
  assert.equal(steps, 20);
});

test("a tab switch reports the tab the key was typed on, not the one it selected", () => {
  const { press, sent, window, firefox, tab, second } = started(true);
  const browser_of = window.win as { gBrowser: { selectedTab: unknown; tabContainer: { advanceSelectedTab: (step: number) => void } } };
  const typed_on = firefox.tab_id_of(browser_of.gBrowser.selectedTab);
  const container = browser_of.gBrowser.tabContainer;
  const advance = container.advanceSelectedTab;
  container.advanceSelectedTab = (step) => (advance(step), window.select(second));
  press("J", { target: tab.browser, originalTarget: tab.browser });
  assert.notEqual(firefox.tab_id_of(browser_of.gBrowser.selectedTab), typed_on, "J selected the next tab");
  assert.deepEqual(sent("macro.step").map(({ tab_id }: { tab_id: number }) => tab_id), [typed_on]);
});

test("a private window reports only while a private macro records, and a normal window only for a normal one", () => {
  const private_only = started(true, { private_window: true });
  private_only.press("J");
  assert.deepEqual(private_only.sent("macro.step"), [], "a normal recording takes no private key");
  const private_on = started(false, { private_window: true, records_private_keys: true });
  private_on.press("J");
  assert.equal(private_on.sent("macro.step").length, 1);
  const normal = started(false, { records_private_keys: true });
  normal.press("J");
  assert.deepEqual(normal.sent("macro.step"), [], "a private recording takes no normal key");
});
