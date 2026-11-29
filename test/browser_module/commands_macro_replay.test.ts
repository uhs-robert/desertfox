// The module's end of a macro replay on a locked page: `macro.replay_step` runs a native leaf of its own tree at the keys the extension found, and nothing else.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import { BROWSER_MODULE_PROTOCOL_VERSION, BROWSER_MODULE_HELLO_STORAGE_KEY, has_hello_feature, validate_module_hello } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { locked_page_command_ids, scope_tree_of } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";
import { COMMANDS_FILE, create_firefox, PAGE_KEYS_FILE, source_of } from "./fake_firefox.ts";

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
const SCROLL_MESSAGE = "desertfox-browser-module:scroll";

function world() {
  const firefox = create_firefox({ extra_files: { [COMMANDS_FILE]: source_of(COMMANDS_FILE), [PAGE_KEYS_FILE]: source_of(PAGE_KEYS_FILE) } });
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const a = window.add_tab();
  const b = window.add_tab();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  // The tree asks for reports, as while a macro records: a replayed step still sends none.
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [], tabs: {}, tree: { ...DEFAULT_TREE, records_keys: true } });
  window.select(a.tab);
  const ids = { a: firefox.tab_id_of(a.tab), b: firefox.tab_id_of(b.tab) };
  let next_id = 0;
  const flush = async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  const from_module = () => (firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to?: string; kind?: string; ok?: boolean; error?: string }[];
  const send = (args: Record<string, unknown>) => {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "macro.replay_step", args, sent_at: Date.now() }]);
    return id;
  };
  const reply_of = (id: string) => {
    const reply = from_module().find((each) => each.reply_to === id);
    return reply && plain(reply);
  };
  async function call(args: Record<string, unknown>) {
    const id = send(args);
    await flush();
    return reply_of(id);
  }
  // The frame script answers its oldest unanswered question of `name`.
  const answered = new Set<number>();
  const frame_answers = async (name: string, data: Record<string, unknown>) => {
    const ask = firefox.sent_to_frames.filter((sent) => sent.name.endsWith(":page-ask")).map((sent) => sent.data as { name: string; req: number; inner: number }).find((each) => each.name === name && !answered.has(each.req));
    assert.ok(ask, `the module asked the frame for ${name}`);
    answered.add(ask.req);
    firefox.emit_message("desertfox-browser-module:page-reply", a.browser, { req: ask.req, inner: ask.inner, ...data });
    await flush();
  };
  const positions = () => from_module().filter((each) => each.kind === "page_position").map((each) => plain(each) as { id: string; args: Record<string, unknown> });
  const extension_answers = async (id: string, reply: Record<string, unknown>) => {
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: BROWSER_MODULE_PROTOCOL_VERSION, reply_to: id, ...reply }]);
    await flush();
  };
  const scrolls = () => firefox.sent_to_frames.filter((each) => each.name === SCROLL_MESSAGE).map((each) => ({ browser: each.browser, ...plain(each.data) }));
  return { firefox, window, a, b, ids, call, send, reply_of, flush, frame_answers, positions, extension_answers, scrolls, from_module };
}

test("the module says macro_replay in its hello", () => {
  const { firefox } = world();
  const hello = validate_module_hello(firefox.read_holder(BROWSER_MODULE_HELLO_STORAGE_KEY));
  assert.ok(hello.ok && has_hello_feature(hello.value, "macro_replay"));
});

test("a native step scrolls at once on the selected tab, with its count, and reports no macro.step", async () => {
  const { call, scrolls, ids, a, window, from_module } = world();
  assert.equal((await call({ tab_id: ids.a, keys: "j", count: 0 }))?.ok, true);
  assert.equal((await call({ tab_id: ids.a, keys: "J", count: 2 }))?.ok, true);
  const ran = scrolls();
  assert.equal(ran.length, 1);
  assert.equal(ran[0]!.browser, a.browser);
  assert.equal(ran[0]!.repeat, true, "a replayed scroll is instant");
  assert.deepEqual(window.tab_moves, [1, 1], "the count repeats the leaf");
  assert.deepEqual(from_module().filter((each) => each.kind === "macro.step"), []);
});

test("a mark step takes its letter from the last key, and a letter that names no mark runs nothing", async () => {
  const { call, send, reply_of, ids, flush, frame_answers, positions, extension_answers } = world();
  const id = send({ tab_id: ids.a, keys: "m b", count: 0 });
  await flush();
  await frame_answers("position", { x: 0, y: 40 });
  assert.deepEqual([positions()[0]?.args["op"], positions()[0]?.args["key"]], ["mark.set", "b"]);
  await extension_answers(positions()[0]!.id, { ok: true });
  assert.equal(reply_of(id)?.ok, true);
  assert.equal((await call({ tab_id: ids.a, keys: "m -", count: 0 }))?.ok, false);
});

test("a mark jump answers only once the page moved, so the next step cannot overtake it", async () => {
  const { send, reply_of, ids, flush, frame_answers, positions, extension_answers, firefox } = world();
  const id = send({ tab_id: ids.a, keys: "' a", count: 0 });
  await flush();
  assert.equal(reply_of(id), undefined, "no answer while the page offset is read");
  await frame_answers("position", { x: 0, y: 0 });
  await extension_answers(positions()[0]!.id, { ok: true, value: JSON.stringify({ left: 0, top: 50 }) });
  assert.equal(reply_of(id), undefined, "no answer before the page scrolled");
  assert.equal(firefox.sent_to_frames.filter((sent) => (sent.data as { name?: string }).name === "scroll_to").length, 1);
  await frame_answers("scroll_to", { ok: true });
  assert.equal(reply_of(id)?.ok, true);
});

test("an unset mark answers with the extension's refusal, so the replay stops with it", async () => {
  const { send, reply_of, ids, flush, frame_answers, positions, extension_answers } = world();
  const id = send({ tab_id: ids.a, keys: "' z", count: 0 });
  await flush();
  await frame_answers("position", { x: 0, y: 0 });
  await extension_answers(positions()[0]!.id, { ok: false, error: "No mark z" });
  assert.deepEqual([reply_of(id)?.ok, reply_of(id)?.error], [false, "No mark z"]);
});

test("a replayed gg pushes its jump, as a first press does", async () => {
  const { send, reply_of, ids, frame_answers, positions, flush } = world();
  const id = send({ tab_id: ids.a, keys: "g g", count: 0 });
  await flush();
  await frame_answers("position", { x: 0, y: 300 });
  assert.deepEqual(positions().map(({ args }) => args["op"]), ["jump.push"]);
  assert.equal(reply_of(id)?.ok, true);
});

test("keys that reach a forward leaf, no leaf or a half sequence run nothing, and neither does a tab that is gone or not selected", async () => {
  const { call, scrolls, ids, window } = world();
  for (const keys of ["g t", "x x", "g", "Q Q Q", "3 j", Array(9).fill("g").join(" ")]) {
    const reply = await call({ tab_id: ids.a, keys, count: 0 });
    assert.deepEqual([reply?.ok, reply?.error], [false, "The keys do not run here"], keys);
  }
  assert.equal((await call({ tab_id: ids.a, keys: "j", count: -1 }))?.ok, false);
  assert.equal((await call({ tab_id: ids.b, keys: "j", count: 0 }))?.error, "The tab is no longer selected");
  assert.equal((await call({ tab_id: 9999, keys: "j", count: 0 }))?.error, "The tab is gone");
  assert.deepEqual(scrolls(), []);
  assert.deepEqual(window.tab_moves, []);
});
