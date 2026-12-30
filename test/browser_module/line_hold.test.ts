// The hold of a key that opens the command line, from the core's `send_key` to the claim of the line's opener, with the real commands feature (browser_module/sources/commands.js).
// Each test drives one end of the hold, and checks that a key typed meanwhile reached the line or nothing, and ran no command.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION } from "../../src/shared/browser_module_protocol.ts";
import type { ScopeNode } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of, without_list_guard } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { TreeNode } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";
import type { FakeEvent } from "./fake_firefox.ts";

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const TREE = { children: { ":": "forward", o: "forward", u: "forward", x: { children: { x: "forward" } } }, line_keys: [":", "o"] };
const state = (patch: Record<string, unknown> = {}) => ({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: TREE, ...patch });

type Reply = { ok: boolean; error?: string };
type Sent = { ok: boolean; id?: string; problem?: string };
type Claim = { take(): string[]; end(): void };
type Core = {
  send_key(win: unknown, kind: string, args: unknown, options?: { opens_line?: boolean; event?: FakeEvent; on_reply?: (reply: Reply) => void; on_line_end?: (why: string) => void }): Sent;
  claim_line_keys(win: unknown, options?: { from?: unknown; on_escape?: () => void }): Claim;
  take_cancelled_line(win: unknown): boolean;
};

function world() {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE) } });
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const { browser } = window.add_tab();
  firefox.write_state(state());
  const win = vm.runInContext("globalThis", window.win.context!) as { document: object };
  const core = firefox.Services.desertfox_browser_module as Core;
  const at = (target: unknown) => (key: string, patch: Partial<FakeEvent> = {}) => window.press(key_event(key, { target, originalTarget: target, ...patch }));
  const on_page = at(browser);
  const runs = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { id: string; kind?: string; args: { keys: string } }[]).filter(({ kind }) => kind === "run");
  const answer = (index: number, reply: Reply = { ok: true }) => firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: runs()[index]!.id, ...reply }]);
  const ran = () => runs().map(({ args }) => args.keys);
  // An element of the window itself, such as a tab of the strip.
  const in_window = (local_name: string) => ({ localName: local_name, ownerDocument: win.document, closest: () => null });
  const replies: Reply[] = [];
  const line_ends: string[] = [];
  // What a feature outside the page sends for its own line key.
  const ask = (target: unknown = in_window("tab"), opens_line = true) => core.send_key(win, "run", { keys: "g a", count: 0 }, { opens_line, event: key_event("a", { target, originalTarget: target }), on_reply: ({ ok, error }) => void replies.push({ ok, ...(error !== undefined && { error }) }), on_line_end: (why) => void line_ends.push(why) });
  const given = () => plain(core.claim_line_keys(win).take()) as string[];
  return { firefox, window, win, core, browser, at, on_page, in_window, runs, ran, answer, ask, given, replies, line_ends };
}

test("a key without the line mark is a plain send: it holds nothing and its caller hears the reply", () => {
  const { ask, on_page, answer, replies, ran, window, in_window } = world();
  assert.equal(ask(in_window("tab"), false).ok, true);
  assert.equal(window.timer_count(), 0);
  on_page("u");
  assert.deepEqual(ran(), ["g a", "u"]);
  answer(0);
  assert.deepEqual(replies, [{ ok: true }]);
});

test("a send that fails holds nothing and says why", () => {
  const { core, win, window, in_window, at } = world();
  const strip_tab = in_window("tab");
  const sent = core.send_key(win, "no.such_kind", {}, { opens_line: true, event: key_event("a", { target: strip_tab, originalTarget: strip_tab }) });
  assert.equal(sent.ok, false);
  assert.ok(sent.problem);
  assert.equal(window.timer_count(), 0);
  assert.equal(at(strip_tab)("j").prevented, false);
});

test("an ok and a refused reply with no line open end the hold before the caller hears them, and drop its keys", () => {
  for (const reply of [{ ok: true }, { ok: false, error: "no" }]) {
    const { ask, at, in_window, answer, replies, given, window } = world();
    const strip_tab = in_window("tab");
    const press = at(strip_tab);
    ask(strip_tab);
    assert.equal(press("x").prevented, true);
    answer(0, reply);
    assert.deepEqual(replies, [reply]);
    assert.equal(window.timer_count(), 0);
    assert.equal(press("x").prevented, false, "the next key is the strip's again");
    assert.deepEqual(given(), []);
  }
});

test("the time limit, a lost focus, a tab switch, a window that closes and the module going off end the hold, and its keys run nothing", () => {
  const ends: [string, (each: ReturnType<typeof world>) => void][] = [
    ["the time limit", ({ window }) => window.run_timers()],
    ["a lost focus", ({ window }) => window.fire("deactivate")],
    ["a tab switch", ({ window }) => window.fire_tab_select()],
    ["a window that closes", ({ window }) => window.close()],
    ["the setting", ({ firefox }) => firefox.write_state(state({ enabled: false }))],
    ["the pref", ({ firefox }) => firefox.set_pref(false)],
    ["a new key tree", ({ firefox }) => firefox.write_state(state({ tree: { children: { ":": "forward" }, line_keys: [":"] } }))],
  ];
  for (const [what, end] of ends) {
    const each = world();
    const listeners = each.window.hook_count();
    each.on_page(":");
    each.on_page("x");
    end(each);
    if (what !== "a window that closes") assert.ok(each.window.hook_count() <= listeners, `${what}: a listener stayed`);
    assert.equal(each.window.timer_count(), 0, what);
    assert.deepEqual(each.given(), [], what);
    assert.deepEqual(each.ran(), [":"], what);
  }
});

test("Escape before the line exists cancels it and tells the caller once, and the reply after it ends nothing more", () => {
  const { ask, at, in_window, core, win, line_ends, answer } = world();
  const strip_tab = in_window("tab");
  ask(strip_tab);
  assert.equal(at(strip_tab)("Escape").prevented, true);
  assert.deepEqual(line_ends, ["escape"]);
  assert.deepEqual([core.take_cancelled_line(win), core.take_cancelled_line(win)], [true, false]);
  answer(0);
  assert.deepEqual(line_ends, ["escape"]);
});

type World = ReturnType<typeof world>;
// A sidebar panel as the window draws it: its <browser>, and a text box in the panel's own document.
function sidebar_of({ in_window }: World) {
  const panel = in_window("browser");
  return { panel, box: { localName: "input", ownerDocument: { defaultView: { browsingContext: { embedderElement: panel } } } } };
}

test("a key typed in another place ends the hold and goes there, and one in the same place never does", () => {
  const moves: [string, boolean, (each: World) => [from: unknown, to: unknown]][] = [
    ["page to address bar", false, ({ browser, in_window }) => [browser, in_window("input")]],
    ["page to strip", false, ({ browser, in_window }) => [browser, in_window("tab")]],
    ["address bar to page", false, ({ browser, in_window }) => [in_window("input"), browser]],
    ["strip to address bar", false, ({ in_window }) => [in_window("tab"), in_window("input")]],
    ["strip to sidebar", false, (each) => [each.in_window("tab"), sidebar_of(each).box]],
    ["strip tab to strip tab", true, ({ in_window }) => [in_window("tab"), in_window("tab")]],
    ["sidebar panel to its own box", true, (each) => Object.values(sidebar_of(each)) as [unknown, unknown]],
  ];
  for (const [what, stays, move] of moves) {
    const each = world();
    const [from, to] = move(each);
    each.ask(from);
    assert.equal(each.at(to)("c").prevented, stays, what);
    assert.equal(each.window.timer_count(), stays ? 1 : 0, what);
    assert.deepEqual(each.given(), stays ? ["c"] : [], what);
  }
});

test("a new document in the page the key was typed in gets its own keys, and one under a key typed in the strip changes nothing", () => {
  for (const typed_in_page of [true, false]) {
    const { ask, at, browser, in_window, given } = world();
    const place = typed_in_page ? browser : in_window("tab");
    ask(place);
    at(place)("a");
    browser.innerWindowID = 11;
    assert.equal(at(place)("b").prevented, !typed_in_page);
    assert.deepEqual(given(), typed_in_page ? [] : ["a", "b"]);
  }
});

test("the opening key's repeats are dropped until the line has its keys, also past the panel's claim and with Shift released", () => {
  const { core, win, on_page, ran } = world();
  on_page(":");
  for (const key of [":", ":", ";"]) assert.equal(on_page(key, { repeat: true }).prevented, true);
  const panel = core.claim_line_keys(win);
  on_page(";", { repeat: true });
  // The hold moves on once more as the DevTools window gives way to the browser window.
  const second_claim = core.claim_line_keys(win);
  on_page(":", { repeat: true });
  assert.deepEqual(plain(panel.take()), []);
  assert.deepEqual(plain(second_claim.take()), []);
  assert.deepEqual(ran(), [":"]);
});

test("the repeats of a key typed after the opening key are text, also when it is the same key again", () => {
  const { on_page, given } = world();
  on_page("o");
  on_page("o", { repeat: true });
  on_page("o");
  on_page("o", { repeat: true });
  on_page("b");
  on_page("b", { repeat: true });
  assert.deepEqual(given(), ["o", "o", "b", "b"]);
});

test("a second line key typed fast is text of the first one's line", () => {
  const { on_page, given, ran } = world();
  for (const key of [":", "o", ":", "x"]) on_page(key);
  assert.deepEqual(given(), ["o", ":", "x"]);
  assert.deepEqual(ran(), [":"]);
});

test("the late reply to an earlier key never ends a newer hold, after Escape, the time limit or the panel's claim", () => {
  const betweens: [string, (each: World) => void][] = [
    ["Escape", ({ on_page }) => void on_page("Escape")],
    ["the time limit", ({ window }) => window.run_timers()],
  ];
  for (const [what, between] of betweens) {
    const each = world();
    each.on_page(":");
    between(each);
    each.on_page("o");
    each.on_page("a");
    each.answer(0);
    assert.equal(each.on_page("b").prevented, true, what);
    assert.deepEqual(each.given(), ["a", "b"], what);
    assert.deepEqual(each.ran(), [":", "o"], what);
  }
  const { core, win, on_page, answer } = world();
  on_page(":");
  on_page("a");
  const panel = core.claim_line_keys(win);
  answer(0);
  assert.equal(on_page("b").prevented, true, "the key's own reply ended the panel's hold");
  assert.deepEqual(plain(panel.take()), ["a", "b"]);
});

test("the panel's claim carries the keys on and takes Escape over from the asker", () => {
  const { ask, at, in_window, core, win, line_ends } = world();
  const strip_tab = in_window("tab");
  ask(strip_tab);
  at(strip_tab)("a");
  let closed = 0;
  const panel = core.claim_line_keys(win, { on_escape: () => void closed++ });
  // The panel's own browser has the focus by now.
  at(in_window("browser"))("b");
  assert.equal(at(in_window("browser"))("Escape").prevented, true);
  assert.deepEqual([closed, line_ends, plain(panel.take()), core.take_cancelled_line(win)], [1, [], [], false]);
});

test("an open menu gets no key while the line opens, as the focus stays where the key was typed", () => {
  const { on_page, given, win } = world();
  (win.document as { querySelectorAll?: unknown }).querySelectorAll = () => [{ localName: "menupopup", state: "open", getAttribute: () => null }];
  on_page(":");
  assert.equal(on_page("a").prevented, true);
  assert.deepEqual(given(), ["a"]);
});

test("a macro replay that starts behind a line key leaves the typed keys to the line, and Escape cancels the line first", () => {
  const { firefox, window, browser, on_page, ran, core, win } = world();
  const stops = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string }[]).filter(({ kind }) => kind === "macro.replay_stop").length;
  const tab = (window.win.gBrowser as unknown as { getTabForBrowser(each: unknown): unknown }).getTabForBrowser(browser);
  on_page(":");
  firefox.write_state(state({ replay: { tabs: [firefox.tab_id_of(tab)] } }));
  assert.equal(on_page("u").prevented, true);
  assert.equal(on_page("Escape").prevented, true);
  assert.deepEqual([core.take_cancelled_line(win), stops()], [true, 0]);
  on_page("Escape");
  assert.equal(stops(), 1, "the second Escape stops the replay");
  assert.deepEqual(ran(), [":"]);
});

// ---- The line mark of the key tree. The other tables have the same check beside their own stand-ins: the strip's tables in sidebar.test.ts, the DevTools table in devtools_cmdline.test.ts.

test("of the default tree's forwarded keys, those whose command opens a line go out with the line mark, and no other does", () => {
  const { compiled } = compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} });
  const tree = scope_tree_of(compiled, locked_page_command_ids(registry.list()), (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  });
  const paths = (node: ScopeNode, path: string[] = []): string[][] => (node === "forward" ? [path] : "children" in node ? Object.entries(node.children).flatMap(([token, child]) => paths(child, [...path, token])) : []);
  // Read from the commands and not from `line_keys`, which is what the test checks.
  const opens_line = (path: string[]) => {
    const node = path.reduce<TreeNode | undefined>((at, token) => (at?.kind === "branch" ? at.children[token] : undefined), compiled.modes.normal);
    assert.equal(node?.kind, "leaf", path.join(" "));
    return without_list_guard(node as TreeNode & { kind: "leaf" }).steps.some(({ invocation: { id, args, prompt } }) => id === "cmdline.open" || prompt !== undefined || (id === "find.open" && args?.["source"] !== "word"));
  };
  const named: Record<string, string> = { "<Space>": " " };
  const { firefox, window, core, on_page } = world();
  firefox.write_state(state({ tree }));
  const marks = new Map<string, boolean>();
  const send_key = core.send_key;
  core.send_key = (win, kind, args, options) => (marks.set((args as { keys: string }).keys, options?.opens_line === true), send_key(win, kind, args, options));
  const ctrl_letter = (token: string) => /^<C-([a-z])>$/.exec(token)?.[1];
  // A capture leaf has the empty token, and another chord or a named key needs more than its token to press.
  const pressable = paths(tree).filter((path) => path.every((token) => Object.hasOwn(named, token) || [...token].length === 1 || ctrl_letter(token) !== undefined));
  for (const path of pressable) {
    for (const token of path) {
      const letter = ctrl_letter(token);
      if (letter === undefined) on_page(named[token] ?? token);
      else on_page(letter, { ctrlKey: true });
    }
    window.run_timers();
  }
  assert.deepEqual(Object.fromEntries([...marks].sort()), Object.fromEntries(pressable.map((path) => [path.join(" "), opens_line(path)] as const).sort()));
  const marked = [...marks].filter(([, mark]) => mark).map(([keys]) => keys);
  assert.ok([":", "/", "o", "t M", "<C-f>"].every((keys) => marked.includes(keys)), marked.join(", "));
});
