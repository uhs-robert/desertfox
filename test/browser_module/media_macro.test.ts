// The media mode in a macro on a locked page: each row it runs goes to the extension as `macro.mode_step` while a macro records, and `macro.mode_replay_step` runs a row of the mode only while the mode holds the tab.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, has_hello_feature, MEDIA_REFUSAL_NOTICES, MODE_REPLAY_NOT_HERE, notice_refusal, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import type { MediaKeys } from "../../src/shared/browser_module_protocol.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, key_event, source_of } from "./fake_firefox.ts";

const MEDIA_FILE = "desertfox-media.js";
const PREFIX = "desertfox-browser-module:media-";
const DEFAULT_TREE = scope_tree_of(
  compile_config({ config: empty_config(), default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled,
  locked_page_command_ids(registry.list()),
  (id, args) => {
    const command = registry.get(id);
    const checked = command && check_args(command, args);
    return checked?.ok ? checked.args : undefined;
  },
);
const TABLE: MediaKeys = {
  rows: [
    { keys: ["l"], action: "seek", value: "up" },
    { keys: ["m"], action: "mute" },
    { keys: ["a", "p"], action: "play_pause" },
    { keys: ["?"], action: "which_key" },
    { keys: ["<C-[>"], action: "leave" },
  ],
  pass: [],
};
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const flush = async () => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
};
type Sent = { browser: unknown; name: string; data: Record<string, unknown> };

function world({ records_keys = true, private_window = false, table = TABLE } = {}) {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [MEDIA_FILE]: source_of(MEDIA_FILE) } });
  firefox.start_extension({ private_access: private_window });
  const write = () => firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: { ...DEFAULT_TREE, ...(records_keys && { records_keys: true }) }, media_keys: table });
  write();
  const window = firefox.make_window({ private_window });
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  write();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  // The window as the core sees it: the global of the context the loader ran it in. The replay finds the tab's window through the window list, so the list gives the same one.
  const win = vm.runInContext("this", window.win.context!) as unknown;
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const core = services["desertfox_browser_module"] as { run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): unknown; mode_owner(win: unknown): string | undefined };
  const from_module = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to?: string; kind?: string; args?: unknown }[];
  const reported = () => from_module().filter((each) => each.kind === "macro.mode_step").map((each) => plain(each.args));
  const acts = () => (firefox.sent_to_frames as Sent[]).filter((each) => each.name === PREFIX + "act");
  const type = (key: string, patch: Record<string, unknown> = {}) => window.press(key_event(key, { target: a.browser, originalTarget: a.browser, ...patch } as never));
  async function enter() {
    core.run_command("media.act", { action: "enter" }, { window: win, browser: a.browser, tab: a.tab });
    const sent = acts().at(-1)!;
    firefox.emit_message(PREFIX + "done", sent.browser, { req: sent.data["req"], inner: sent.data["inner"], result: { acted: 1 } });
    await flush();
  }
  // Each act the frame script gets is answered, with a playing video unless `result` says otherwise, so a row's promise settles.
  const answer_acts = (result?: Record<string, unknown>) => {
    for (const sent of acts()) firefox.emit_message(PREFIX + "done", sent.browser, { req: sent.data["req"], inner: sent.data["inner"], result: result ?? { acted: 1, state: { rate: 1, volume: 1, muted: true, position: 5, duration: 10, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" } } });
  };
  let next_id = 0;
  const reply_to = (id: string) => from_module().find((each) => each.reply_to === id);
  async function replay(args: Record<string, unknown>, kind = "macro.mode_replay_step", result?: Record<string, unknown>) {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind, args, sent_at: Date.now() }]);
    await flush();
    if (kind === "macro.replay_step") assert.equal(reply_to(id), undefined, "the step answers once the frame script did");
    answer_acts(result);
    await flush();
    const reply = reply_to(id);
    return reply && (({ ok, error }) => ({ ok, ...(error !== undefined && { error }) }))(plain(reply));
  }
  const tab_id = firefox.tab_id_of(a.tab);
  const in_mode = () => core.mode_owner(win) === "media";
  const notices = () => from_module().filter((each) => each.kind === "notice.show").map((each) => plain(each.args));
  return { firefox, window, a, b, win, core, reported, acts, answer_acts, type, enter, replay, tab_id, in_mode, notices };
}

test("while a macro records, each row the media mode runs, its count and Escape go to the extension as macro.mode_step", async () => {
  const w = world();
  await w.enter();
  for (const key of ["3", "l", "a", "p", "m"]) w.type(key);
  w.type("m", { repeat: true });
  w.type("?");
  w.type("Escape");
  assert.equal(w.in_mode(), false);
  assert.deepEqual(w.reported(), [
    { mode: "media", keys: "l", count: 3, tab_id: w.tab_id },
    { mode: "media", keys: "a p", count: 0, tab_id: w.tab_id },
    { mode: "media", keys: "m", count: 0, tab_id: w.tab_id },
    { mode: "media", keys: "<C-[>", count: 0, tab_id: w.tab_id },
  ], "a held key's repeat and the which-key row report nothing, and Escape reports the table's leave row");
});

test("with no recording in the window's privacy the media mode reports nothing", async () => {
  for (const options of [{ records_keys: false }, { private_window: true }]) {
    const w = world(options);
    await w.enter();
    w.type("m");
    assert.equal(w.acts().length, 2, "the key still runs");
    assert.deepEqual(w.reported(), []);
  }
});

test("a replayed row runs only while the media mode holds the tab, and sends no macro.mode_step", async () => {
  const w = world();
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "media:m", count: 0 }), { ok: false, error: "Not in media mode" });
  await w.enter();
  const before = w.acts().length;
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "media:l", count: 4 }), { ok: true });
  assert.deepEqual(w.acts().slice(before).map((sent) => [sent.data["action"], sent.data["value"], sent.data["times"], sent.data["gesture"]]), [["seek", "up", 4, false]]);
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "caret:l\nmedia:<C-[>", count: 0 }), { ok: true });
  assert.equal(w.in_mode(), false, "the leave row ends the mode");
  assert.deepEqual(w.reported(), []);
});

test("a replayed play marks no user input, and the typed key does", async () => {
  const w = world();
  await w.enter();
  const gestures_since = (before: number) => w.acts().slice(before).map((sent) => sent.data["gesture"]);
  let before = w.acts().length;
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, keys: "a p", count: 0 }, "macro.replay_step"), { ok: true });
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "media:a p", count: 0 }), { ok: true });
  assert.deepEqual(gestures_since(before), [false, false]);
  before = w.acts().length;
  w.type("a");
  w.type("p");
  assert.deepEqual(gestures_since(before), [true]);
});

test("with no leave row in the table, Escape still leaves and records nothing", async () => {
  const w = world({ table: { ...TABLE, rows: TABLE.rows.filter((row) => row.action !== "leave") } });
  await w.enter();
  w.type("Escape");
  assert.equal(w.in_mode(), false);
  assert.deepEqual(w.reported(), []);
});

test("a replayed media key that found no video stops the replay with its notice, and shows no notice of its own", async () => {
  const w = world();
  await w.enter();
  const shown = w.notices().length;
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "media:m", count: 0 }, "macro.mode_replay_step", { acted: 0 }), { ok: false, error: notice_refusal("media_none") });
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, keys: "a p", count: 0 }, "macro.replay_step", { acted: 0 }), { ok: false, error: notice_refusal("media_none") });
  assert.equal(w.notices().length, shown);
  w.type("m");
  w.answer_acts({ acted: 0 });
  await flush();
  assert.deepEqual(w.notices().slice(shown), [{ tab_id: w.tab_id, notice: "media_none" }], "a typed key still says it");
});

test("the copies of the protocol's media refusals match it", () => {
  const source = source_of("sources/media.js");
  assert.deepEqual(plain(vm.runInNewContext(/const MEDIA_REFUSAL_NOTICES = (\[[^\]]*\]);/.exec(source)![1]!)), MEDIA_REFUSAL_NOTICES);
  assert.equal(/const NOTICE_REFUSAL_PREFIX = "([^"]*)";/.exec(source)![1] + "x", notice_refusal("x" as never));
});

test("a replay refuses keys that are no row of the table, the which-key row, bad rows and a tab not shown, and runs nothing", async () => {
  const w = world();
  await w.enter();
  const before = w.acts().length;
  for (const rows of ["media:z", "media:?", "media:l l l l l l l l l", "media:l\nmedia:m", "media", "sound:l", "media:l\u0000"]) assert.equal((await w.replay({ tab_id: w.tab_id, rows, count: 0 }))?.ok, false, JSON.stringify(rows));
  assert.equal((await w.replay({ tab_id: w.tab_id, rows: "media:l", count: -1 }))?.ok, false);
  assert.equal((await w.replay({ tab_id: w.firefox.tab_id_of(w.b.tab), rows: "media:l", count: 0 }))?.ok, false, "a tab that is not selected");
  assert.equal(w.acts().length, before);
  assert.ok(w.in_mode(), "the mode stays");
});

test("a step whose modes no feature replays is answered so the extension stops at the router, and the hello says the feature", async () => {
  const w = world();
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "caret:l\nitem:j", count: 0 }), { ok: false, error: MODE_REPLAY_NOT_HERE });
  const hello = validate_module_hello(w.firefox.hello());
  assert.ok(hello.ok && has_hello_feature(hello.value, "macro_mode_keys"));
});

test("a replayed aa answers once the mode started, so the mode key after it finds the mode", async () => {
  const w = world();
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, keys: "a a", count: 0 }, "macro.replay_step"), { ok: true });
  assert.ok(w.in_mode());
  assert.deepEqual(await w.replay({ tab_id: w.tab_id, rows: "media:m", count: 0 }), { ok: true });
});

test("in media mode a key typed right after : goes to the line and runs no row of the mode", async () => {
  const w = world({ table: { ...TABLE, pass: [":"] } });
  await w.enter();
  const acts_before = w.acts().length;
  assert.equal(w.type(":").prevented, true);
  for (const key of ["m", "l"]) assert.equal(w.type(key).prevented, true, key);
  assert.equal(w.acts().length, acts_before, "m muted the video");
  const core = w.core as unknown as { claim_line_keys(win: unknown): { take(): string[] } };
  assert.deepEqual(plain(core.claim_line_keys(w.win).take()), ["m", "l"]);
});
