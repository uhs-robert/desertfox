import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, MAX_MEDIA_KEY_ROWS, MAX_MEDIA_PASS_KEYS, MAX_SEQUENCE_KEYS, MEDIA_APPLY_NOT_MINE, MEDIA_KEY_ACTIONS, media_keys_of } from "../../src/shared/browser_module_protocol.ts";
import { create_matcher } from "../../src/shared/keys/index.ts";
import { COMPILED_KEYMAP_VERSION } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap, TreeBranch } from "../../src/shared/prefix_tree.ts";
import type { MediaKeys } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-media.js";
const PREFIX = "desertfox-browser-module:media-";
const ATTRIBUTE = "desertfox-module-media";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const turns = async (count = 5) => {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve));
};

const TABLE: MediaKeys = {
  rows: [
    { keys: ["l"], action: "seek", value: "up" },
    { keys: ["0"], action: "seek", value: "reset" },
    { keys: ["%"], action: "seek", value: "percent" },
    { keys: ["m"], action: "mute" },
    { keys: ["<Space>"], action: "play_pause" },
    { keys: ["a", "p"], action: "play_pause" },
    { keys: ["q"], action: "quality" },
    { keys: ["?"], action: "which_key" },
    { keys: ["i"], action: "info" },
    { keys: ["<C-[>"], action: "leave" },
  ],
  pass: [";", ":", "s h", "x y m", "x y n o p q r t"],
};

// A stand-in for the commands feature: it records the keys its walk gets, and a test sets what it holds half typed.
const TAKER = `(function (scope) {
  const core = Services.desertfox_browser_module;
  if (typeof scope.gBrowser === "object" && scope.gBrowser !== null) return void core.adopt(Components.stack.filename.split(" -> ").pop());
  Services.desertfox_test_taker = { pending: undefined, walked: [], fed: [], ended: 0, hold_on_feed: false };
  // It takes only the keys of its own walk, so a key the mode leaves to the page reaches the page.
  core.take_keys({ key: ({ event }) => ([";", "m", "l", "o"].includes(event.key) ? (Services.desertfox_test_taker.walked.push(event.key), true) : undefined), reset() {}, pending: () => Services.desertfox_test_taker.pending, walk: (context) => ({ feed: (event) => (Services.desertfox_test_taker.fed.push(event.key), Services.desertfox_test_taker.hold_on_feed && core.hold_keys(context.window, "hints"), { kind: "pending" }), end: () => Services.desertfox_test_taker.ended++, matcher: {} }) });
})(this);`;

type Sent = { browser: unknown; name: string; data: Record<string, unknown> };
type Core = { run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): boolean; mode_owner(win: unknown): string | undefined; enter_mode(win: unknown, owner: string, leave: () => void): boolean; hold_keys(win: unknown, owner: string): boolean; release_keys(win: unknown, owner: string): void; define_window_op(op: string, run: () => unknown): void; module_pending(win: unknown): unknown };

// `table: null` writes a state with no media table.
function world({ table = TABLE as unknown }: { table?: unknown } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE), "desertfox-taker.js": TAKER } });
  firefox.start_extension();
  const write = (patch: Record<string, unknown> = {}) => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, ...(table !== null && { media_keys: table }), ...patch });
  write();
  const window = firefox.make_window();
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  // The extension writes the state again once the hello says the mode, so the table reaches a feature that started before it.
  write();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  window.select(a.tab);
  // The window as the core sees it: the global of the context the loader ran it in.
  const win = vm.runInContext("this", window.win.context!) as unknown;
  const services = firefox.Services as unknown as Record<string, unknown> & { desertfox_test_taker: { pending: unknown; walked: string[]; fed: string[]; ended: number; hold_on_feed: boolean } };
  const core = services.desertfox_browser_module as Core;
  const asked = () => (firefox.sent_to_frames as Sent[]).filter((each) => each.name === PREFIX + "act");
  const left = () => (firefox.sent_to_frames as Sent[]).filter((each) => each.name === PREFIX + "leave");
  const answer = (sent: Sent, fields: Record<string, unknown>) => firefox.emit_message(PREFIX + "done", sent.browser, { req: sent.data.req, inner: sent.data.inner, ...fields });
  const notices = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: Record<string, unknown> }[]).filter((each) => each.kind === "notice.show").map((each) => plain(each.args));
  // A key typed on the remote page: Firefox gives the parent window the keydown with the tab's <browser> as its target.
  const type = (key: string, patch: Record<string, unknown> = {}) => window.press(key_event(key, { target: a.browser, originalTarget: a.browser, ...patch } as never));
  // `aa`, answered by the frame script: `acted` 1 says the page holds a video.
  async function enter(acted = 1, context: Record<string, unknown> = {}) {
    core.run_command("media.act", { action: "enter" }, { window: win, browser: a.browser, tab: a.tab, ...context });
    const sent = asked().at(-1)!;
    answer(sent, { result: { acted } });
    await turns();
    return sent;
  }
  const in_mode = () => a.browser.getAttribute(ATTRIBUTE) === "10";
  return { firefox, window, win, a, b, core, services, write, asked, left, answer, notices, type, enter, in_mode };
}

type World = ReturnType<typeof world>;

test("the copies of the protocol's media mode lists match it", () => {
  const source = source_of("sources/media.js");
  const list = (name: string) => plain(vm.runInNewContext(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(source)![1]!));
  assert.deepEqual(list("MEDIA_KEY_ACTIONS"), MEDIA_KEY_ACTIONS);
  assert.equal(Number(/const MAX_MEDIA_KEY_ROWS = (\d+);/.exec(source)![1]), MAX_MEDIA_KEY_ROWS);
  assert.equal(Number(/const MAX_MEDIA_PASS_KEYS = (\d+);/.exec(source)![1]), MAX_MEDIA_PASS_KEYS);
  assert.equal(Number(/const MAX_SEQUENCE_KEYS = (\d+);/.exec(source)![1]), MAX_SEQUENCE_KEYS);
  assert.equal(/const MEDIA_APPLY_NOT_MINE = "([^"]*)";/.exec(source)![1], MEDIA_APPLY_NOT_MINE);
});

test("aa on a page with a video starts the mode: the badge names the document and the window's mode is the media feature's", async () => {
  const w = world();
  const sent = await w.enter();
  assert.deepEqual(plain(sent.data), { req: sent.data.req, inner: 10, action: "enter", gesture: false, reader_only: false });
  assert.ok(w.in_mode());
  assert.equal(w.core.mode_owner(w.win), "media");
  assert.deepEqual(w.notices(), []);
});

test("aa on a page with no video starts nothing and says so", async () => {
  const w = world();
  await w.enter(0);
  assert.equal(w.in_mode(), false);
  assert.equal(w.core.mode_owner(w.win), undefined);
  assert.deepEqual(w.notices(), [{ tab_id: 1, notice: "media_no_video" }]);
  assert.equal(w.type("p").prevented, false, "no mode takes the key");
});

test("with no table from the extension, aa starts no mode and asks no frame script", async () => {
  const w = world({ table: null });
  w.core.run_command("media.act", { action: "enter" }, { window: w.win, browser: w.a.browser, tab: w.a.tab });
  await turns();
  assert.equal(w.asked().length, 0);
  assert.equal(w.in_mode(), false);
});

test("a row runs its media key as user input, a count goes to a step word, and a prefix waits for its second key", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  for (const key of ["3", "l", "a", "p", " "]) assert.ok(w.type(key).prevented, key);
  const acts = w.asked().slice(before).map((sent) => plain(sent.data));
  assert.deepEqual(acts.map(({ action, value, times, gesture }) => ({ action, value, times, gesture })), [
    { action: "seek", value: "up", times: 3, gesture: true },
    { action: "play_pause", value: undefined, times: undefined, gesture: true },
    { action: "play_pause", value: undefined, times: undefined, gesture: true },
  ]);
});

test("0 is the start unless a count is under way, and a percent needs its count", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  w.type("0");
  w.type("%");
  w.type("5");
  w.type("0");
  w.type("%");
  const acts = w.asked().slice(before).map((sent) => plain(sent.data));
  assert.deepEqual(acts.map(({ value, times }) => [value, times]), [["reset", undefined], ["percent", 50]]);
});

test("a count before a key with no step word is refused as the web page refuses it", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  w.type("2");
  w.type("m");
  await turns();
  assert.equal(w.asked().length, before);
  assert.deepEqual(w.notices(), [{ tab_id: 1, notice: "media_count_refused" }]);
});

test("a pass key goes on to the normal walk, and every other key goes to the page untouched", async () => {
  const w = world();
  await w.enter();
  const passed = w.type(";");
  assert.equal(passed.prevented, true, "the walk took it");
  assert.deepEqual(plain(w.services.desertfox_test_taker.walked), [";"]);
  // While the walk holds `;`, the mode is not asked, so `;m` stays a hint and not a mute.
  w.services.desertfox_test_taker.pending = { keys: [";"] };
  w.type("m");
  assert.deepEqual(plain(w.services.desertfox_test_taker.walked), [";", "m"]);
  w.services.desertfox_test_taker.pending = undefined;
  const page = w.type("d");
  assert.equal(page.prevented, false);
  assert.deepEqual(plain(w.services.desertfox_test_taker.walked), [";", "m"], "the walk never saw d");
  assert.ok(w.in_mode());
});

test("the one-shot normal chord goes on to the normal walk and does not end the mode", async () => {
  const w = world();
  w.write({ normal_once_keys: ["<A-o>"] });
  await w.enter();
  assert.equal(w.type("o").prevented, false, "a plain o is the page's");
  const chord = w.type("o", { altKey: true });
  assert.equal(chord.prevented, true, "the walk took it");
  assert.deepEqual(plain(w.services.desertfox_test_taker.walked), ["o"]);
  assert.ok(w.in_mode());
});

test("an exact pass path holds its first key and feeds both keys to a walk, and the rest of its group stays the page's", async () => {
  const w = world();
  await w.enter();
  assert.equal(w.type("s").prevented, true, "the claim holds s");
  assert.equal(w.type("h").prevented, true);
  assert.deepEqual(plain(w.services.desertfox_test_taker.fed), ["s", "h"]);
  assert.equal(w.services.desertfox_test_taker.ended, 1);
  const other = w.type("s");
  assert.equal(other.prevented, true);
  const page = w.type("e");
  assert.equal(page.prevented, false, "se is not a pass path, so e goes to the page");
  assert.deepEqual(plain(w.services.desertfox_test_taker.fed), ["s", "h"]);
  assert.ok(w.in_mode());
});

const fed_of = (w: World) => plain(w.services.desertfox_test_taker.fed);
const prevented_of = (w: World, keys: string) => [...keys].map((key) => w.type(key).prevented);

test("a pass path of any length up to eight keys holds every key but the last, and one walk gets them all", async () => {
  for (const path of ["sh", "xym", "xynopqrt"]) {
    const w = world();
    await w.enter();
    for (const key of path.slice(0, -1)) assert.equal(w.type(key).prevented, true, `${path}: ${key} is held`);
    assert.deepEqual(fed_of(w), [], `${path}: no walk before its last key`);
    assert.equal(w.type(path.at(-1)!).prevented, true);
    assert.deepEqual(fed_of(w), [...path]);
    assert.equal(w.services.desertfox_test_taker.ended, 1, "one walk, ended");
    assert.ok(w.in_mode());
    w.type(path.at(-1)!);
    assert.deepEqual(fed_of(w), [...path], "nothing stays held, so the last key alone runs no path");
  }
});

test("a key that breaks a path drops the held keys and counts on its own, so it runs its row, starts a path or reaches the page", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  assert.deepEqual(prevented_of(w, "xyd"), [true, true, false], "d reaches the page, as on a web page");
  assert.deepEqual(prevented_of(w, "m"), [true], "a mute, not the end of xym");
  assert.equal(w.asked().length, before + 1);
  // l is a row in the middle of a path.
  prevented_of(w, "xynl");
  assert.equal(w.asked().length, before + 2);
  // x starts the path anew, and a first key of another path starts that one.
  prevented_of(w, "xyxym");
  assert.deepEqual(fed_of(w), ["x", "y", "m"]);
  prevented_of(w, "xysh");
  assert.deepEqual(fed_of(w), ["x", "y", "m", "s", "h"]);
  prevented_of(w, "xyap");
  assert.equal(w.asked().length, before + 3, "a row of two keys after a broken path");
});

test("Escape in the middle of a path ends the mode and the held keys with it", async () => {
  const w = world();
  await w.enter();
  prevented_of(w, "xy");
  assert.equal(w.type("Escape").prevented, true);
  assert.equal(w.in_mode(), false);
  assert.equal(pending_of(w), undefined);
  await w.enter();
  prevented_of(w, "x ");
  assert.equal(w.type("Escape").prevented, true);
  assert.equal(w.in_mode(), false, "Escape in a hold leaves the mode");
  assert.equal(pending_of(w), undefined);
  await w.enter();
  const before = w.asked().length;
  w.type("m");
  assert.deepEqual(fed_of(w), []);
  assert.equal(w.asked().length, before + 1, "m mutes in the new mode");
});

test("a count before a path is dropped with it, and a digit inside a path breaks it and counts for the next key", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  const sent = () => w.asked().slice(before).map((each) => plain(each.data)).map(({ action, times }) => [action, times]);
  prevented_of(w, "3xyml");
  assert.deepEqual(fed_of(w), ["x", "y", "m"]);
  assert.deepEqual(sent(), [["seek", undefined]], "the 3 is not left for l");
  prevented_of(w, "xy4l");
  assert.deepEqual(sent().at(-1), ["seek", 4]);
  prevented_of(w, "2xd");
  assert.equal(w.type("l").prevented, true);
  assert.deepEqual(sent().at(-1), ["seek", undefined], "the page's d drops the count");
});

// Each row and path the typed keys end, with its count, as the web page's matcher finds them in a tree of the same keys.
function web_runs(typed: string): [string, number][] {
  const root: TreeBranch = { kind: "branch", children: {} };
  for (const path of [...TABLE.rows.map(({ keys }) => keys), ...TABLE.pass.map((each) => each.split(" "))]) {
    const branch = path.slice(0, -1).reduce((at, key) => (at.children[key] ??= { kind: "branch", children: {} }) as TreeBranch, root);
    branch.children[path.at(-1)!] = { kind: "leaf", label: path.join(" "), steps: [] };
  }
  const matcher = create_matcher({ format_version: COMPILED_KEYMAP_VERSION, modes: { media: root } } as unknown as CompiledKeymap);
  return [...typed].flatMap((key): [string, number][] => {
    const result = matcher.feed("media", key);
    return result.kind_ === "match" ? [[result.leaf.label!, result.count ?? 0]] : [];
  });
}

test("a count in front of a broken path goes with it, and every row runs with the count the web page gives it", async () => {
  const w = world();
  await w.enter();
  const ran: [string, number][] = [];
  (w.core as unknown as { macro_report: (...args: unknown[]) => void }).macro_report = (_win, _browser, _mode, keys, count) => void ran.push([(keys as string[]).join(" "), count as number]);
  const module_runs = (typed: string) => {
    ran.length = 0;
    prevented_of(w, typed);
    const runs = [...ran];
    // The page's own key ends what is half typed.
    w.type("d");
    return runs;
  };
  const in_both: [string, [string, number][]][] = [["3xyl", [["l", 0]]], ["3xy4l", [["l", 4]]], ["5x3l", [["l", 3]]], ["3x0", [["0", 0]]], ["3x5%", [["%", 5]]], ["3al", [["l", 0]]], ["2ap", [["a p", 2]]], ["30l", [["l", 30]]], ["3xxd", []]];
  for (const [typed, runs] of in_both) {
    assert.deepEqual(web_runs(typed), runs, `${typed} on a web page`);
    assert.deepEqual(module_runs(typed), runs, typed);
  }
  // Every sequence of four keys. The paths run no row, so the rows alone compare.
  const alphabet = ["3", "0", "l", "a", "p", "x", "y", "s", "d"];
  const rows = new Set(TABLE.rows.map(({ keys }) => keys.join(" ")));
  let sequences = [""];
  for (let length = 1; length <= 4; length++) sequences = sequences.flatMap((typed) => alphabet.map((key) => typed + key));
  for (const typed of sequences) assert.deepEqual(module_runs(typed), web_runs(typed).filter(([keys]) => rows.has(keys)), typed);
});

const pending_of = (w: World) => {
  const pending = w.core.module_pending(w.win);
  return pending === undefined ? undefined : plain(pending);
};
const GROUP = { keys: ["x"], source: "keymap:media" };

test("a half-typed path of the pass list is reported to the core for the which-key panel, and a key that ends it clears the report", async () => {
  const w = world();
  await w.enter();
  assert.equal(pending_of(w), undefined);
  w.type("x");
  assert.deepEqual(pending_of(w), GROUP, "no hold yet, so the panel waits for its delay");
  w.type("y");
  assert.deepEqual(pending_of(w), { keys: ["x", "y"], source: "keymap:media" });
  w.type("m");
  assert.equal(pending_of(w), undefined, "the leaf ended the path");
  w.type("x");
  w.type("d");
  assert.equal(pending_of(w), undefined, "a key that breaks the path");
});

test("a Space after the held keys of a group opens a hold: it plays nothing, the panel shows at once, and its repeats stay spent", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  w.type("x");
  assert.equal(w.type(" ").prevented, true, "the page sees no Space");
  assert.deepEqual(pending_of(w), { ...GROUP, held: true });
  for (let press = 0; press < 3; press++) assert.equal(w.type(" ", { repeat: true }).prevented, true);
  assert.deepEqual(pending_of(w), { ...GROUP, held: true }, "the repeats change nothing");
  assert.equal(w.asked().length, before);
  assert.deepEqual(fed_of(w), []);
});

test("in a hold every leaf of the group runs its whole path and the hold stays, and a prefix inside it returns to the hold after its leaf", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  prevented_of(w, "x ");
  w.type("y");
  assert.deepEqual(pending_of(w), { keys: ["x", "y"], source: "keymap:media", held: true }, "the sub-prefix shows at once too");
  w.type("m");
  assert.deepEqual(fed_of(w), ["x", "y", "m"], "the walk gets the group keys and no Space");
  assert.equal(w.services.desertfox_test_taker.ended, 1);
  assert.deepEqual(pending_of(w), { ...GROUP, held: true });
  prevented_of(w, "yno");
  prevented_of(w, "pqrt");
  assert.deepEqual(fed_of(w).slice(3), ["x", "y", "n", "o", "p", "q", "r", "t"]);
  assert.deepEqual(pending_of(w), { ...GROUP, held: true });
  assert.equal(w.asked().length, before, "no row ran");
});

test("a second Space ends the hold and is spent with its repeats, and the next press plays", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  prevented_of(w, "x ");
  assert.equal(w.type(" ").prevented, true);
  assert.equal(pending_of(w), undefined);
  assert.equal(w.type(" ", { repeat: true }).prevented, true);
  assert.equal(w.asked().length, before, "nothing played");
  prevented_of(w, " ");
  assert.deepEqual(w.asked().slice(before).map((sent) => plain(sent.data).action), ["play_pause"]);
  prevented_of(w, "x ");
  prevented_of(w, "y ");
  assert.equal(pending_of(w), undefined, "a Space inside a sub-prefix ends the hold as well");
});

test("a key the group does not bind ends the hold and runs as a first key, with a digit starting a count", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  prevented_of(w, "x l");
  assert.equal(pending_of(w), undefined);
  assert.deepEqual(w.asked().slice(before).map((sent) => plain(sent.data).value), ["up"]);
  prevented_of(w, "x ");
  assert.equal(w.type("d").prevented, false, "a key with no row reaches the page");
  assert.equal(pending_of(w), undefined);
  prevented_of(w, "x 4");
  assert.equal(pending_of(w), undefined);
  prevented_of(w, "l");
  assert.equal(plain(w.asked().at(-1)!.data).times, 4, "the 4 counts for the key after the hold");
  prevented_of(w, "x yd");
  assert.equal(pending_of(w), undefined, "a break inside a sub-prefix ends the hold too");
  prevented_of(w, "x ym");
  prevented_of(w, "x ");
  prevented_of(w, "yl");
  assert.equal(plain(w.asked().at(-1)!.data).value, "up");
});

test("a Space after keys that no group stands behind ends them and plays nothing, as before", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  prevented_of(w, "a ");
  assert.equal(pending_of(w), undefined);
  assert.equal(w.asked().length, before);
  prevented_of(w, " ");
  assert.deepEqual(w.asked().slice(before).map((sent) => plain(sent.data).action), ["play_pause"]);
  // A Space that the table binds after the held key still runs its row or path.
  const bound = world({ table: { rows: [{ keys: ["a", "<Space>"], action: "mute" }], pass: ["x <Space>"] } });
  await bound.enter();
  const at = bound.asked().length;
  prevented_of(bound, "a x ");
  assert.equal(bound.asked().length, at + 1);
  assert.deepEqual(fed_of(bound), ["x", " "]);
});

test("a leaf that starts a session holding the window's keys ends the hold", async () => {
  const w = world();
  await w.enter();
  prevented_of(w, "x y");
  w.services.desertfox_test_taker.hold_on_feed = true;
  w.type("m");
  assert.equal(pending_of(w), undefined);
});

test("held keys and their auto-repeat reach neither the page nor a row", async () => {
  const w = world();
  await w.enter();
  const before = w.asked().length;
  assert.equal(w.type("x").prevented, true);
  for (let press = 0; press < 3; press++) assert.equal(w.type("x", { repeat: true }).prevented, true);
  assert.deepEqual(prevented_of(w, "ym"), [true, true], "the last x began the path");
  assert.deepEqual(fed_of(w), ["x", "y", "m"]);
  assert.equal(w.asked().length, before);
});

// The claim sees none of these, so the held keys must go by themselves.
const HOLD_ENDS: [string, (w: World) => void | Promise<unknown>][] = [
  ["the window losing the focus", (w) => w.window.fire("deactivate")],
  ["the focus moving in the window", (w) => w.window.fire("focusin")],
  ["a window key that moves no focus", (w) => (w.core.define_window_op("pane.focus_toward", () => ({ ok: true })), w.write({ window_keys: [{ key: "<A-h>", op: "pane.focus_toward", direction: "left" }] }), void w.type("h", { altKey: true }))],
  ["the one-shot normal chord", (w) => (w.write({ normal_once_keys: ["<A-o>"] }), void w.type("o", { altKey: true }))],
  ["a tab switch and a new start", (w) => (w.window.select(w.b.tab), w.window.fire_tab_select(), w.window.select(w.a.tab), w.enter())],
  ["caret or visual mode and a new start", (w) => (w.core.enter_mode(w.win, "visual", () => {}), w.enter())],
];
for (const [name, end] of HOLD_ENDS) {
  for (const [state, typed] of [["a half-typed path", "3xy"], ["a hold", "3x "], ["a sub-prefix in a hold", "3x y"]] as const) {
    test(`after ${name} ${state} is gone, and its last key is a key of its own`, async () => {
      const w = world();
      await w.enter();
      prevented_of(w, typed);
      assert.notEqual(pending_of(w), undefined);
      await end(w);
      assert.equal(pending_of(w), undefined, "the panel keys are gone");
      const before = w.asked().length;
      w.type("m");
      assert.deepEqual(fed_of(w), []);
      assert.equal(w.asked().length, before + 1, "m mutes, with no count");
    });
  }
}

test("the letters of the normal keys the mode does not take reach the page", async () => {
  const w = world({ table: { rows: TABLE.rows.filter(({ keys }) => keys.length === 1), pass: [":", "; M", "; m", "; y m", "A", "f"] } });
  await w.enter();
  assert.deepEqual(prevented_of(w, "tMshWhap"), Array(8).fill(false));
  assert.equal(w.type(";").prevented, true, "held");
  assert.deepEqual(prevented_of(w, "f"), [false], ";f is no path, so f goes on as the f key alone");
  assert.deepEqual(prevented_of(w, ";ym"), [true, true, true]);
  assert.deepEqual(fed_of(w), [";", "y", "m"]);
});

test("? shows the media key list and is taken, and with no list drawn the key goes to the page and the mode stays", async () => {
  const w = world();
  await w.enter();
  const calls: unknown[][] = [];
  const core = w.core as unknown as { show_root_list: (...args: unknown[]) => unknown };
  core.show_root_list = (...args) => (calls.push(args), true);
  assert.equal(w.type("?").prevented, true);
  assert.deepEqual(calls, [[w.win, "keymap:media"]]);
  assert.equal(w.asked().length, 1, "only the enter went to the frame script");
  core.show_root_list = (...args) => (calls.push(args), false);
  assert.equal(w.type("?").prevented, false, "nothing drawn: the page gets the key");
  assert.equal(calls.length, 2);
  assert.ok(w.in_mode());
});

test("i asks for the info line and sends the first player's numbers in whole units, with 0 for a live stream, and no text", async () => {
  const shown = { rate: 1.25, volume: 0.8, muted: false, position: 83.9, duration: 3725.5, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" };
  const cases: [Record<string, unknown>, number, Record<string, unknown>][] = [
    [shown, 1, { n: 83, ns: [3725, 125, 80, 0, 1] }],
    [{ ...shown, muted: true, loop: true, paused: true }, 3, { n: 83, ns: [3725, 125, 80, 7, 3] }],
    [{ ...shown, duration: null }, 1, { n: 83, ns: [0, 125, 80, 0, 1] }],
    [{ ...shown, position: 9_000_000, duration: 9_999_999 }, 1, { n: 1_000_000, ns: [1_000_000, 125, 80, 0, 1] }],
  ];
  for (const [state, acted, sent] of cases) {
    const w = world();
    await w.enter();
    const before = w.asked().length;
    assert.ok(w.type("i").prevented);
    const act = plain(w.asked().at(-1)!.data);
    assert.deepEqual([w.asked().length - before, act.action, act.gesture], [1, "info", true]);
    w.answer(w.asked().at(-1)!, { result: { acted, state } });
    await turns();
    assert.deepEqual(w.notices(), [{ tab_id: 1, notice: "media_info", ...sent }]);
  }
});

test("a bad number in the info answer drops the answer, and the notice says the player failed", async () => {
  const shown = { rate: 1, volume: 1, muted: false, position: 3, duration: 30, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" };
  for (const patch of [{ duration: -1 }, { duration: "30" }, { duration: Number.POSITIVE_INFINITY }, { position: Number.NaN }, { volume: 2e9 }]) {
    const w = world();
    await w.enter();
    w.type("i");
    w.answer(w.asked().at(-1)!, { result: { acted: 1, state: { ...shown, ...patch } } });
    await turns();
    assert.deepEqual(w.notices().map((each) => each["notice"]), patch.volume === undefined ? ["media_failed"] : ["media_info"], JSON.stringify(patch));
  }
});

test("the module says media_info in its hello, next to the mode: the media part runs", () => {
  const w = world();
  assert.equal(((w.firefox.hello() as { off?: string[] }).off ?? []).includes("media"), false);
});

test("Escape and a leave row end the mode, and nothing is claimed after", async () => {
  for (const leave_key of [{ key: "Escape" }, { key: "[", ctrlKey: true }]) {
    const w = world();
    await w.enter();
    assert.ok(w.type(leave_key.key, leave_key).prevented);
    assert.equal(w.in_mode(), false);
    assert.equal(w.core.mode_owner(w.win), undefined);
    assert.equal(w.left().length, 1, "the frame script stops its watch");
    const before = w.asked().length;
    assert.equal(w.type("l").prevented, true, "the walk takes l again");
    assert.equal(w.asked().length, before, "no media key ran");
  }
});

// Every way out leaves no claim, no badge, no listener and no watch behind.
const EXITS: [string, (w: World) => void | Promise<void>][] = [
  ["a tab switch", (w) => (w.window.select(w.b.tab), w.window.fire_tab_select())],
  ["a load in the tab", (w) => w.window.change_location(w.a.browser)],
  // The next key finds the new document and ends the mode, and the bar already reads the document id.
  ["a new document before the mode heard of it", (w) => (Object.assign(w.a.browser, { innerWindowID: 11 }), void w.type("l"), Object.assign(w.a.browser, { innerWindowID: 10 }))],
  ["the window closing", (w) => w.window.close()],
  ["the player leaving the page", (w) => w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 10, reason: "gone" })],
  ["a text field taking the focus", (w) => w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 10, reason: "field" })],
  ["the state turning the module off", (w) => w.write({ enabled: false })],
  ["a state with no table", (w) => w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {} })],
  ["a new hello", (w) => w.firefox.start_extension()],
  ["the module shutting down", (w) => (w.core as unknown as { shut_down(): void }).shut_down()],
  ["caret or visual mode taking the window", (w) => void w.core.enter_mode(w.win, "visual", () => {})],
];
for (const [name, exit] of EXITS) {
  test(`after ${name} the mode takes no key and leaves nothing claimed`, async () => {
    const w = world();
    await w.enter();
    prevented_of(w, "2x ");
    assert.deepEqual(pending_of(w), { ...GROUP, held: true }, "a hold is under way");
    await exit(w);
    w.window.select(w.a.tab);
    assert.equal(pending_of(w), undefined, "the which-key keys are gone");
    assert.equal(w.a.browser.getAttribute(ATTRIBUTE), null, "the badge is gone");
    assert.notEqual(w.core.mode_owner(w.win), "media");
    assert.equal(w.window.progress_listener_count(), 0, "the load listener is gone");
    const before = w.asked().length;
    for (const key of ["p", "l", "m"]) w.type(key);
    assert.equal(w.asked().length, before, "no media key ran");
  });
}

test("a location change the page makes itself keeps the mode, as on a web page", async () => {
  const w = world();
  await w.enter();
  w.window.change_location(w.a.browser, 1);
  w.window.change_location(w.b.browser);
  assert.ok(w.in_mode());
});

test("an end the frame script says for another document or browser is dropped", async () => {
  const w = world();
  await w.enter();
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, { inner: 9 });
  w.firefox.emit_message(PREFIX + "ended", w.b.browser, { inner: 10 });
  w.firefox.emit_message(PREFIX + "ended", w.a.browser, "gone");
  assert.ok(w.in_mode());
});

test("a second aa keeps the mode and its watch, and a start answered after a tab switch starts nothing", async () => {
  const w = world();
  await w.enter();
  await w.enter();
  assert.ok(w.in_mode());
  assert.equal(w.left().length, 0);
  const late = world();
  late.core.run_command("media.act", { action: "enter" }, { window: late.win, browser: late.a.browser, tab: late.a.tab });
  late.window.select(late.b.tab);
  late.answer(late.asked().at(-1)!, { result: { acted: 1 } });
  await turns();
  assert.equal(late.in_mode(), false);
  assert.equal(late.core.mode_owner(late.win), undefined);
});

test("a start while a hint session holds the window's keys waits for the session: the mode takes keys once it ends", async () => {
  const w = world();
  assert.ok(w.core.hold_keys(w.win, "chrome_hints"));
  // `;M`: the pick runs the command with the element reference its frame script made.
  const sent = await w.enter(1, { pin: { browsingContextId: 7, id: 3 } });
  assert.deepEqual(plain(sent.data).pin, { browsingContextId: 7, id: 3 });
  assert.ok(w.in_mode());
  const before = w.asked().length;
  w.type("l");
  assert.equal(w.asked().length, before, "the session's keys are its own");
  w.core.release_keys(w.win, "chrome_hints");
  assert.ok(w.type("l").prevented);
  assert.equal(w.asked().length, before + 1);
});

test("a pin comes only from a pick: a key's context carries none", async () => {
  const w = world();
  w.firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "Q", id: "media.act", args: { action: "enter" } }], tabs: {}, media_keys: TABLE });
  w.type("Q");
  assert.equal(plain(w.asked().at(-1)!.data).pin, undefined);
});

test("the module and the extension accept and refuse the same pass paths", async () => {
  const row = (...keys: string[]) => ({ keys, action: "mute" });
  const path = (length: number, last = "z") => [..."abcdefghij".slice(0, length - 1), last].join(" ");
  const tables: unknown[] = [
    ...Array.from({ length: 10 }, (_, index) => ({ rows: [], pass: [path(index + 1)] })),
    ...[[";", "; M"], ["; y", "; y m"], ["; y m", "; y"], ["; y m", "; y n"], ["; M", "; M"], [path(7, "h"), path(8)], ["a", "b"]].map((pass) => ({ rows: [], pass })),
    ...["a", "a b", "b", "b a", "m", "m n o", "x"].map((pass) => ({ rows: [row("a"), row("m", "n")], pass: [pass] })),
    ...["", " ", "a ", " a", "a  b", "a\tb", "a\u00a0b", "\u200b", "a".repeat(24), "a".repeat(25), "\u{1f600}".repeat(13), "\u{1f600}".repeat(12)].map((pass) => ({ rows: [], pass: [pass] })),
    ...[undefined, null, "a", [1], [null], [["a"]], { 0: "a" }].map((pass) => ({ rows: [], pass })),
    ...[MAX_MEDIA_PASS_KEYS, MAX_MEDIA_PASS_KEYS + 1].map((length) => ({ rows: [], pass: Array.from({ length }, (_, index) => `; <A-${index}>`) })),
    { rows: [{ keys: ["a"], action: "future" }], pass: ["a b"] },
  ];
  let accepted = 0;
  for (const table of tables) {
    const w = world({ table });
    w.core.run_command("media.act", { action: "enter" }, { window: w.win, browser: w.a.browser, tab: w.a.tab });
    const takes = w.asked().length === 1;
    assert.equal(takes, media_keys_of(table) !== undefined, JSON.stringify(table));
    if (takes) accepted++;
  }
  assert.equal(accepted, 19);
});

test("a table that breaks its rules starts no mode", async () => {
  for (const table of [{ rows: [{ keys: ["a"], action: "mute" }, { keys: ["a", "p"], action: "play_pause" }], pass: [] }, { rows: [{ keys: [";"], action: "mute" }], pass: [";"] }, { rows: [], pass: Array(MAX_MEDIA_PASS_KEYS + 1).fill("x") }, { rows: "l" }]) {
    const w = world({ table });
    w.core.run_command("media.act", { action: "enter" }, { window: w.win, browser: w.a.browser, tab: w.a.tab });
    await turns();
    assert.equal(w.in_mode(), false, JSON.stringify(table));
  }
});

// ---- The frame script.

type Element = Record<string, unknown> & { localName: string; isConnected: boolean };
function frame_child(firefox: World["firefox"], players: Element[]) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url);
  const listeners = new Map<string, (message: { data: unknown }) => Promise<void> | void>();
  const events = new Map<string, Set<(event: unknown) => void>>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  const timers: (() => void)[] = [];
  const observers: { callback: () => void; connected: boolean }[] = [];
  const document = { nodePrincipal: { isSystemPrincipal: false }, documentURI: "https://support.mozilla.org/kb/video", querySelectorAll: () => players.filter((player) => player.isConnected), pictureInPictureElement: null, fullscreenElement: null };
  const references = new Map<number, unknown>();
  const content = {
    document,
    innerWidth: 800,
    innerHeight: 600,
    windowGlobalChild: { innerWindowId: 10 },
    windowUtils: { setHandlingUserInput: () => ({ destruct() {} }) },
    MutationObserver: class {
      entry: { callback: () => void; connected: boolean };
      constructor(callback: () => void) {
        this.entry = { callback, connected: false };
        observers.push(this.entry);
      }
      observe() {
        this.entry.connected = true;
      }
      disconnect() {
        this.entry.connected = false;
      }
    },
  };
  const docShell = { messageManager: {} };
  const context = vm.createContext({
    content,
    WeakRef,
    docShell,
    Services: { prefs: { getBoolPref: () => true } },
    ChromeUtils: { importESModule: () => ({ setTimeout: (run: () => void) => (timers.push(run), timers.length), clearTimeout() {}, ContentDOMReference: { resolve: ({ id }: { id: number }) => references.get(id) } }) },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => Promise<void>) => listeners.set(name, listener),
    addEventListener: (type: string, listener: (event: unknown) => void) => events.set(type, (events.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type: string, listener: (event: unknown) => void) => events.get(type)?.delete(listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => sent.push({ name, data: plain(data) }),
  });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  const ask = async (data: Record<string, unknown>) => {
    await listeners.get(PREFIX + "act")!({ data: { req: 1, inner: 10, ...data } });
    return sent.at(-1)?.data;
  };
  // A page change: the observer hears it, and the delay runs out.
  const mutate = () => {
    for (const observer of observers) if (observer.connected) observer.callback();
    for (const run of timers.splice(0)) run();
  };
  const fire = (type: string, event: unknown) => [...(events.get(type) ?? [])].forEach((listener) => listener(event));
  const ended = () => sent.filter((each) => each.name === PREFIX + "ended").map((each) => each.data);
  const leave = () => listeners.get(PREFIX + "leave")!({ data: { inner: 10 } });
  // What the content hints frame script finds on the shared global for this tab.
  type Routes = { main_video(win: unknown): Element | undefined; find_player: unknown };
  const routes = () => (context as { desertfox_media_routes?: WeakMap<object, Routes> }).desertfox_media_routes?.get(docShell.messageManager);
  return { ask, mutate, fire, ended, leave, references, document, observers, events, routes, content };
}

const element = (localName: string, patch: Record<string, unknown> = {}): Element => ({
  localName,
  isConnected: true,
  paused: true,
  ended: false,
  loop: false,
  muted: false,
  volume: 1,
  playbackRate: 1,
  currentTime: 0,
  duration: 30,
  ownerDocument: undefined,
  checkVisibility: () => true,
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 300 }),
  pause() {},
  ...patch,
});

test("the frame script starts the mode only on a page with a video, or on the video or audio a pick names in the top document", async () => {
  const { firefox } = world();
  assert.deepEqual(await frame_child(firefox, []).ask({ action: "enter" }), { req: 1, inner: 10, result: { acted: 0 } });
  assert.deepEqual(await frame_child(firefox, [element("audio")]).ask({ action: "enter" }), { req: 1, inner: 10, result: { acted: 0 } }, "audio alone has no picture to watch");
  assert.deepEqual(await frame_child(firefox, [element("video")]).ask({ action: "enter" }), { req: 1, inner: 10, result: { acted: 1 } });
  const child = frame_child(firefox, []);
  const audio = element("audio", { ownerDocument: child.document });
  child.references.set(3, audio);
  child.references.set(4, element("div", { ownerDocument: child.document }));
  child.references.set(5, element("video", { ownerDocument: {} }));
  assert.equal(((await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 4 } }))!.result as { acted: number }).acted, 0, "no media element");
  assert.equal(((await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 5 } }))!.result as { acted: number }).acted, 0, "another document's");
  assert.equal(((await child.ask({ action: "enter", pin: { browsingContextId: "1", id: 3 } }))!.result as { acted: number }).acted, 0, "a forged reference");
  assert.equal(((await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 3 } }))!.result as { acted: number }).acted, 1);
});

test("the pinned element acts for the mode's keys, and a pin that left the page acts no more", async () => {
  const { firefox } = world();
  const big = element("video", { getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600 }) });
  const child = frame_child(firefox, []);
  const small = element("video", { ownerDocument: child.document, getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10 }) });
  const players = [big, small];
  child.document.querySelectorAll = () => players.filter((player) => player.isConnected);
  child.references.set(3, small);
  await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 3 } });
  await child.ask({ action: "mute" });
  assert.deepEqual([big.muted, small.muted], [false, true]);
  small.isConnected = false;
  await child.ask({ action: "mute" });
  assert.deepEqual([big.muted, small.muted], [true, true]);
});

test("the watch ends the mode when the last video and the pin are gone, or a text field takes the focus, and says so once", async () => {
  const { firefox } = world();
  const video = element("video");
  const child = frame_child(firefox, [video]);
  await child.ask({ action: "enter" });
  child.mutate();
  assert.deepEqual(child.ended(), [], "the video is still there");
  video.isConnected = false;
  child.mutate();
  assert.deepEqual(child.ended(), [{ inner: 10, reason: "gone" }]);
  assert.ok(child.observers.every((observer) => !observer.connected), "the observer is gone");
  assert.ok([...child.events.values()].every((listeners) => listeners.size === 0), "the listeners are gone");
  child.mutate();
  assert.equal(child.ended().length, 1);
  const typing = frame_child(firefox, [element("video")]);
  await typing.ask({ action: "enter" });
  typing.fire("focusin", { target: { localName: "button" } });
  typing.fire("focusin", { target: { localName: "input", type: "search" } });
  assert.deepEqual(typing.ended(), [{ inner: 10, reason: "field" }]);
});

test("leave stops the watch with no end said, and the mode's new actions answer with their flags", async () => {
  const { firefox } = world();
  const video = element("video", { textTracks: [] });
  const child = frame_child(firefox, [video]);
  await child.ask({ action: "enter" });
  await child.leave();
  video.isConnected = false;
  child.mutate();
  assert.deepEqual(child.ended(), []);
  const looped = frame_child(firefox, [element("video")]);
  const reply = await looped.ask({ action: "loop" });
  assert.deepEqual((reply!.result as { state: Record<string, unknown> }).state, { rate: 1, volume: 1, muted: false, position: 0, duration: 30, paused: true, pip: false, fullscreen: false, loop: true, captions: "none" });
});

test("each mode action says its own notice from the numbers alone", async () => {
  const shown = { rate: 1, volume: 1, muted: false, position: 3, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" };
  const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["m", { ...shown, muted: true }, { notice: "media_muted" }],
    ["q", shown, { notice: "media_no_quality" }],
  ];
  for (const [key, state, notice] of cases) {
    const w = world();
    await w.enter();
    const before = w.asked().length;
    w.type(key);
    if (w.asked().length > before) w.answer(w.asked().at(-1)!, { result: { acted: 1, state } });
    await turns();
    assert.deepEqual(w.notices(), [{ tab_id: 1, ...notice }], key);
  }
});

test("the frame script lends the main video and the player search only while the mode runs", async () => {
  const { firefox } = world();
  const video = element("video");
  const child = frame_child(firefox, [video]);
  assert.equal(child.routes(), undefined, "lent before the mode started");
  await child.ask({ action: "enter" });
  assert.equal(typeof child.routes()?.find_player, "function");
  assert.equal(child.routes()!.main_video(child.content), video);
  assert.ok(Object.isFrozen(child.routes()), "a page-reachable object could swap the routes");
  await child.leave();
  assert.equal(child.routes(), undefined, "leave left the routes lent");

  const gone = frame_child(firefox, [element("video")]);
  await gone.ask({ action: "enter" });
  assert.ok(gone.routes());
  (gone.document.querySelectorAll() as Element[]).forEach((each) => (each.isConnected = false));
  gone.mutate();
  assert.deepEqual(gone.ended(), [{ inner: 10, reason: "gone" }]);
  assert.equal(gone.routes(), undefined, "the last video leaving left the routes lent");

  const typing = frame_child(firefox, [element("video")]);
  await typing.ask({ action: "enter" });
  typing.fire("focusin", { target: { localName: "input", type: "search" } });
  assert.equal(typing.routes(), undefined, "a text field's focus left the routes lent");

  // A page with no video starts no mode, so lends nothing.
  const none = frame_child(firefox, []);
  await none.ask({ action: "enter" });
  assert.equal(none.routes(), undefined);
});

test("the lent main video is the pinned video while it shows, else the largest video in view, and never audio or a hidden video", async () => {
  const { firefox } = world();
  const sized = (right: number, patch: Record<string, unknown> = {}) => element("video", { getBoundingClientRect: () => ({ left: 0, top: 0, right, bottom: right }), ...patch });
  const [small, large, hidden, off_screen] = [sized(100), sized(500), sized(700, { checkVisibility: () => false }), sized(300, { getBoundingClientRect: () => ({ left: 900, top: 0, right: 1200, bottom: 300 }) })];
  const audio = element("audio", { getBoundingClientRect: () => ({ left: 0, top: 0, right: 790, bottom: 590 }) });
  const child = frame_child(firefox, []);
  const players = [small, large, hidden, off_screen, audio];
  child.document.querySelectorAll = () => players.filter((player) => player.isConnected);
  await child.ask({ action: "enter" });
  const main = () => child.routes()!.main_video(child.content);
  assert.equal(main(), large);
  // A pin takes the wake even when it is the smaller video.
  Object.assign(small, { ownerDocument: child.document });
  child.references.set(3, small);
  await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 3 } });
  assert.equal(main(), small);
  // A pin the page scrolled away, or that left it, counts no more.
  child.references.set(4, off_screen);
  Object.assign(off_screen, { ownerDocument: child.document });
  await child.ask({ action: "enter", pin: { browsingContextId: 1, id: 4 } });
  assert.equal(main(), large, "a pin out of view held the wake");
  large.isConnected = false;
  assert.equal(main(), small);
  small.isConnected = false;
  assert.equal(main(), undefined, "audio or a hidden video was chosen");
});
