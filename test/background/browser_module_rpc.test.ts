import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mock, test } from "node:test";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { addons_setting_on, create_browser_module_rpc, pages_setting_on } from "../../src/background/browser_module_rpc.ts";
import { dispatch } from "../../src/background/message_table.ts";
import type { Handlers } from "../../src/background/message_table.ts";
import type { ToBackground } from "../../src/shared/messages/map.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_PROTOCOL_VERSION as V, decode_keymap_value, json_bytes, MAX_KEYMAP_DECODED_BYTES, MAX_KIND_BYTES, MAX_MESSAGES, MAX_STATE_TABS, MESSAGE_MIN_GAP_MS, SNAPSHOT_PART_NAMES, SNAPSHOT_PARTS, validate_snapshot } from "../../src/shared/browser_module_protocol.ts";
import type { SnapshotPart } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY, BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, CONFIG_STATUS_STORAGE_KEY, WARNINGS_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { THEME_STORAGE_KEY } from "../../src/shared/theme/apply.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";

type Sender = browser.runtime.MessageSender;
type Seen = { message: Record<string, unknown>; sender: Sender };

// Spelled out, so this file also runs on a build with no such key.
const SURFACES_KEY = "desertfox_browser_module_surfaces";
const OWN_BASE = "moz-extension://11111111-2222-3333-4444-555555555555/";
const PDF = "https://example.org/paper.pdf";
const TAB = { id: 7, url: PDF, index: 0, highlighted: false, active: true, pinned: false, incognito: false } as browser.tabs.Tab;

// The real base channel and the real message table, with a fake session and a handler table that records what reaches it.
function setup(options: { on?: boolean; tabs?: browser.tabs.Tab[]; parts?: Partial<Record<SnapshotPart, unknown>>; surface_kinds_on?: ("sidebar" | "popup")[] | undefined } = {}) {
  const data = new Map<string, unknown>();
  const config = { before_top_document: undefined as (() => Promise<void>) | undefined, top_document: "doc-1" as string | undefined, fail_outbox: false, addons_on: true, before_send: undefined as ((id: string) => void) | undefined, after_send: undefined as ((sent: { ok: true; id: string } | { ok: false; problem: string }) => { ok: true; id: string } | { ok: false; problem: string }) | undefined, before_get_tab: undefined as (() => Promise<void>) | undefined, on: options.on ?? true, tabs: options.tabs ?? [TAB], parts: { keymap: { format_version: 1, modes: {} }, config: { settings: {} }, theme: { dark: {}, light: {} }, which_key: { title: [], rows: [] }, ...options.parts } as Record<SnapshotPart, unknown> };
  const session = {
    get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, structuredClone(data.get(name))])),
    set: async (items: Record<string, unknown>) => {
      if (config.fail_outbox && BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY in items) throw new Error("over the storage quota");
      Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value)));
    },
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
  };
  const seen: Seen[] = [];
  const forgotten: number[] = [];
  const answers: Record<string, (message: Record<string, unknown>) => unknown> = {};
  const record = (type: string) => (request: unknown, sender: Sender) => {
    seen.push({ message: request as Record<string, unknown>, sender });
    return answers[type]?.(request as Record<string, unknown>);
  };
  const handlers = {
    run: { from: "any", run: record("run") },
    mode_changed: { from: "frame", run: (request: unknown, at: { sender: Sender }) => record("mode_changed")(request, at.sender) },
    register_read: { from: "any", run: record("register_read") },
    read_keymap_state: { from: "any", run: record("read_keymap_state") },
    snippet_run: { from: "any", run: record("snippet_run") },
    ...Object.fromEntries(["register_write", "record_step", "hint_frames_start", "open_cmdline", "replay_end", "mark_set", "jump_step", "editor_open", "image_action", "complete_items"].map((type) => [type, { from: "any", run: record(type) }])),
    change_setting: { from: "page", refused: { ok: false }, run: record("change_setting") },
  } as unknown as Handlers<keyof ToBackground>;
  let module: ReturnType<typeof create_browser_module>;
  let clock = 0;

  // The surfaces whose end the module state hears, so their entries go with their rows.
  const ended: (number[] | undefined)[] = [];
  const rpc = create_browser_module_rpc({
    session: session as never,
    is_on: async () => config.on,
    addons_on: async () => config.on && config.addons_on,
    own_base: OWN_BASE,
    ...(options.surface_kinds_on && { surface_kinds_on: options.surface_kinds_on }),
    forget_mode: async (tab_id) => void forgotten.push(tab_id),
    // `before_send` runs where the module could first see the push: a fast reply, or a load during the send.
    send: async (kind, args, on_id) => (config.after_send ?? ((sent) => sent))(await module.send(kind, args, (id) => (config.before_send?.(id), on_id?.(id)))),
    top_document_of: async () => (await config.before_top_document?.(), config.top_document),
    get_tab: async (tab_id) => (await config.before_get_tab?.(), config.tabs.find((tab) => tab.id === tab_id)),
    dispatch: dispatch(handlers, () => false),
    read_part: Object.fromEntries(SNAPSHOT_PART_NAMES.map((part) => [part, async () => config.parts[part]])) as never,
    surfaces_ended: (surfaces) => void ended.push(surfaces),
  });
  module = create_browser_module({
    session: session as never,
    is_on: async () => true,
    read_disabled: async () => false,
    read_keymap: async () => undefined,
    read_tab_records: async () => ({}),
    check_args: () => undefined,
    handlers: rpc.handlers,
    on_reply: rpc.push_answered,
    // Each read is a gap after the last, so the limiter never waits.
    now: () => (clock += MESSAGE_MIN_GAP_MS),
    later: () => assert.fail("the limiter waited"),
  });
  let written = 0;
  // Chrome writes its list, and the extension reads it as it would on the change event.
  const from_module = async (messages: unknown) => {
    data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, messages);
    written += 1;
    module.read_messages();
    await settle();
  };
  const settle = async () => {
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
  };
  const outbox = () => (data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) ?? []) as Record<string, unknown>[];
  const base_replies = () => outbox().filter((message) => "reply_to" in message);
  // The answers the page calls got, by request id, read from the replies' values.
  const page_replies = () => base_replies().filter((reply) => reply.ok === true).map((reply) => ({ reply_to: reply.reply_to, answer: JSON.parse(reply.value as string) as unknown }));
  const pushes = () => outbox().filter((message) => message.kind === "page_push") as { id: string; args: { tab_id: number; message: string } }[];
  // The module's reply to a push, written into chrome's list.
  const answer_push = (id: string, reply: Record<string, unknown>) => from_module([{ v: V, reply_to: id, ok: true, ...reply }]);
  return { data, config, rpc, forgotten, module, seen, answers, from_module, settle, outbox, page_replies, base_replies, pushes, answer_push, written: () => written, ended };
}

let ids = 0;
// Chrome's word that the page code of a document ended.
const gone = (tab_id: number, document_id: number) => ({ v: V, id: `g${++ids}`, kind: "page_gone", args: { tab_id, document_id }, sent_at: Date.now() });
const call = (message: unknown, patch: Record<string, unknown> = {}) => ({ v: V, id: `c${++ids}`, kind: "page_call", args: { tab_id: 7, document_id: 1, message: typeof message === "string" ? message : JSON.stringify(message), ...patch } });

test("a page call reaches the message table with a sender built from the browser's facts, and its answer comes back in the reply", async () => {
  const { seen, answers, from_module, page_replies, base_replies, data } = setup();
  answers["register_read"] = () => Promise.resolve("yanked text");
  const request = call({ type: "register_read", name: "a" });
  await from_module([request]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.message, { type: "register_read", name: "a" });
  assert.deepEqual(seen[0]!.sender, { tab: TAB, frameId: 0, url: PDF, documentId: "doc-1" }, "no extension id, frame 0, the tab's own address and top document");
  assert.deepEqual(page_replies(), [{ reply_to: request.id, answer: { value: "yanked text" } }]);
  assert.equal(base_replies().length, 1, "one reply carries the answer");
  assert.deepEqual(data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "7": { url: PDF, document_id: 1 } }, "the tab is marked locked, with its document");
});

test("a top document that cannot be read leaves the sender without a documentId", async () => {
  const { seen, from_module, config, page_replies } = setup();
  config.top_document = undefined;
  await from_module([call({ type: "register_read", name: "a" })]);
  assert.deepEqual(seen[0]!.sender, { tab: TAB, frameId: 0, url: PDF });
  assert.equal(page_replies().length, 1);
});

test("a spoofed tab id, frame, sender or address inside the message is ignored", async () => {
  const { seen, from_module, config } = setup();
  config.tabs = [TAB, { ...TAB, id: 999, url: "https://bank.example/" }];
  await from_module([call({ type: "run", invocations: [], mode: "normal", tab: { id: 999 }, tab_id: 999, frameId: 3, sender: { id: "desertfox@uhs-robert", url: "moz-extension://x/" }, url: "https://bank.example/" })]);
  assert.equal(seen.length, 1);
  const { sender, message } = seen[0]!;
  assert.equal(sender.tab?.id, 7);
  assert.equal(sender.frameId, 0);
  assert.equal(sender.id, undefined);
  assert.equal(sender.url, PDF);
  assert.equal(message.url, PDF, "the address is the tab's");
});

test("read_keymap_state is a page call, answered from the tab's own address, and a setting that is off refuses it", async () => {
  const { seen, answers, from_module, page_replies, config, base_replies } = setup();
  answers["read_keymap_state"] = (message) => ({ address: message.url });
  const request = call({ type: "read_keymap_state", join: true, url: "https://off.test/", address: "https://off.test/" });
  await from_module([request]);
  assert.equal(seen[0]?.sender.tab?.url, PDF);
  assert.deepEqual(page_replies()[0]?.answer, { value: { address: PDF } }, "an address the page names is replaced by the tab's");
  config.on = false;
  await from_module([call({ type: "read_keymap_state", join: true })]);
  assert.equal(seen.length, 1);
  assert.equal(base_replies().at(-1)?.ok, false);
});

test("a mode report passes the frame guard with frame 0, and Reader View counts as a locked page", async () => {
  const { seen, from_module, config } = setup();
  config.tabs = [{ ...TAB, url: "about:reader?url=https%3A%2F%2Fexample.org%2F" }];
  await from_module([call({ type: "mode_changed", mode: "normal" })]);
  assert.equal(seen[0]?.sender.frameId, 0);
});

test("view-source: of a web or file page and a blob: that one made count as locked pages", async () => {
  for (const url of ["view-source:https://example.org/", "view-source:http://example.org/a", "view-source:file:///tmp/a.html", "blob:https://example.org/0b3c", "blob:http://127.0.0.1:8080/0b3c", "blob:file:///0b3c"]) {
    const { seen, from_module, config } = setup();
    config.tabs = [{ ...TAB, url }];
    await from_module([call({ type: "mode_changed", mode: "normal" })]);
    assert.equal(seen.length, 1, url);
  }
});

test("a call from a tab on about:addons, about:preferences, another about: page, an extension page or the source of one is refused", async () => {
  for (const url of ["about:addons", "about:preferences#privacy", "about:config", "about:reader", `${OWN_BASE}home.html`, "chrome://browser/content/browser.xhtml", "view-source:moz-extension://abc/home.html", "view-source:about:preferences", "view-source:data:text/html,x", "blob:null/0b3c", "blob:moz-extension://abc/0b3c"]) {
    const { seen, from_module, base_replies, data } = setup({ tabs: [{ ...TAB, url }] });
    await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
    assert.deepEqual(seen, [], url);
    assert.equal(base_replies()[0]?.ok, false, url);
    assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false, url);
  }
});

// A call as chrome sends it for a document of an add-on.
const addon_call = (message: unknown, patch: Record<string, unknown> = {}) => call(message, { addon: 1, ...patch });
const ADDON = { ...TAB, url: "moz-extension://abc/vault.html" };

test("a page of another add-on is served and locked only while browser_module_addons is on too", async () => {
  const on = setup({ tabs: [ADDON] });
  await on.from_module([addon_call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(on.seen.length, 1);
  assert.equal(on.seen[0]!.sender.id, undefined, "no extension id, so it counts as no extension page");
  assert.equal(await on.rpc.is_locked_tab(7), true);
  on.config.addons_on = false;
  assert.equal(await on.rpc.is_locked_tab(7), false, "no push goes to it once the setting is off");
  await on.from_module([addon_call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(on.seen.length, 1, "a late call is refused");
  const off = setup({ tabs: [ADDON] });
  off.config.addons_on = false;
  await off.from_module([addon_call({ type: "run", invocations: [], mode: "normal" })]);
  assert.deepEqual(off.seen, []);
  assert.equal(off.base_replies()[0]?.ok, false);
  assert.equal(off.data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
  const pdf = setup();
  pdf.config.addons_on = false;
  await pdf.from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(pdf.seen.length, 1, "the other kinds do not need it");
});

test("page code that leaves an add-on's page takes the tab's mode record with it, on no other page", async () => {
  const { config, forgotten, from_module } = setup({ tabs: [ADDON] });
  await from_module([addon_call({ type: "run", invocations: [], mode: "normal" })]);
  await from_module([gone(7, 1)]);
  assert.deepEqual(forgotten, [7], "the add-on stopped, with the setting on");
  config.on = false;
  await from_module([gone(7, 2)]);
  assert.deepEqual(forgotten, [7, 7], "the settings off");
  const pdf = setup();
  await pdf.from_module([gone(7, 1)]);
  assert.deepEqual(pdf.forgotten, []);
});

test("a page_gone heard again, or late, leaves the mode record of the add-on page that took the old one's place", async () => {
  const { forgotten, from_module } = setup({ tabs: [ADDON] });
  await from_module([addon_call({ type: "mode_changed", mode: "normal" }, { document_id: 1 })]);
  await from_module([gone(7, 1)]);
  assert.deepEqual(forgotten, [7]);
  await from_module([gone(7, 1)]);
  assert.deepEqual(forgotten, [7], "heard again before the next page's first call");
  await from_module([addon_call({ type: "mode_changed", mode: "normal" }, { document_id: 2 })]);
  await from_module([gone(7, 1)]);
  assert.deepEqual(forgotten, [7], "heard again after it");
  await from_module([addon_call({ type: "mode_changed", mode: "normal" }, { document_id: 4 })]);
  await from_module([gone(7, 3)]);
  assert.deepEqual(forgotten, [7], "a late first word about a document before");
  await from_module([gone(7, 4)]);
  assert.deepEqual(forgotten, [7, 7], "the page that holds the lock");
});

test("an answer for a page of another add-on that settles after browser_module_addons went off carries no page text", async () => {
  const { answers, from_module, base_replies, config } = setup({ tabs: [ADDON] });
  answers["register_read"] = async () => {
    config.addons_on = false;
    return "page text";
  };
  const request = addon_call({ type: "register_read", name: "a" });
  await from_module([request]);
  const reply = base_replies().find((message) => message.reply_to === request.id);
  assert.equal(reply?.ok, false);
  assert.equal(reply?.value, undefined);
});

test("a call of an add-on's page whose tab shows a web page by now is refused, the reverse too, and never passes for a call of the page that is shown", async () => {
  const yank = { type: "register_read", name: "a" };
  const left = setup({ tabs: [ADDON] });
  left.config.tabs = [TAB];
  await left.from_module([addon_call(yank)]);
  assert.equal(left.seen.length, 0, "its first call, so no lock names its document yet");
  assert.equal(left.base_replies()[0]?.ok, false);
  await left.from_module([call(yank, { document_id: 2 })]);
  assert.equal(left.seen[0]?.sender.url, PDF, "the page that is shown still calls");
  const came = setup({ tabs: [ADDON] });
  await came.from_module([call(yank)]);
  assert.equal(came.seen.length, 0);
  await came.from_module([addon_call(yank, { document_id: 2 })]);
  assert.equal(came.seen[0]?.sender.url, ADDON.url);
});

test("a page cannot say in its message which kind of page it is", async () => {
  const { seen, from_module } = setup({ tabs: [ADDON] });
  await from_module([addon_call({ type: "register_read", name: "a", addon: 0, url: PDF, sender: { url: PDF }, from_addon: false })]);
  assert.equal(seen[0]?.sender.url, ADDON.url);
});

test("a type off the allow list, a page-only type, junk text and a non-table never reach a handler", async () => {
  const { seen, from_module, base_replies } = setup();
  const refused = [call({ type: "snippet_run", name: "x" }), call({ type: "change_setting", name: "browser_module", value: true }), call({ type: "eval", code: "1" }), call({ type: "load_bundle", name: "hints" }), call({ type: "read_keymap" }), call("not json {"), call("[1,2]"), call("null"), call('"run"'), call({ type: ["run"] }), call({ type: "__proto__" })];
  await from_module(refused);
  assert.deepEqual(seen, []);
  const replies = base_replies();
  assert.equal(replies.length, refused.length);
  assert.ok(replies.every((reply) => reply.ok === false && reply.error === "the request failed" && reply.value === undefined));
});

test("an oversize call, a bad envelope and a junk list are refused without a handler and without a throw", async () => {
  const { seen, from_module, base_replies } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal", pad: "p".repeat(3 * MAX_KIND_BYTES) })]);
  assert.deepEqual(seen, []);
  assert.deepEqual(base_replies(), [], "a list over the cap is refused whole");
  // One byte over the kind's limit, well under the list's cap.
  const sized = (pad: number) => call({ type: "run", invocations: [], mode: "normal", pad: "p".repeat(pad) });
  const big = sized(MAX_KIND_BYTES + 1 - JSON.stringify(sized(0)).length);
  assert.equal(JSON.stringify(big).length, MAX_KIND_BYTES + 1);
  await from_module([big]);
  assert.deepEqual(seen, []);
  assert.equal(base_replies().at(-1)?.reply_to, big.id, "a call over its kind's limit gets an error reply");
  assert.match(String(base_replies().at(-1)?.error), /over its size limit/);
  for (const junk of [undefined, null, "x", 5, {}, [null, 1, "x", []], Array.from({ length: MAX_MESSAGES + 1 }, () => call({ type: "run" })), [{ ...call({ type: "run" }), v: V + 1 }], [call({ type: "run" }, { tab_id: "7" })], [call({ type: "run" }, { message: 5 })], [{ ...call({ type: "run" }), kind: "page_push" }], [{ v: V, reply_to: "x1", ok: true, value: 5 }], [{ v: V, reply_to: "x1", ok: true, value: "v".repeat(MAX_KIND_BYTES) }]]) {
    await from_module(junk);
  }
  assert.deepEqual(seen, []);
});

test("a call for a tab the browser does not know gives an error reply and marks nothing", async () => {
  const { seen, from_module, base_replies, data } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { tab_id: 12 })]);
  assert.deepEqual(seen, []);
  assert.equal(base_replies()[0]?.ok, false);
  assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
});

test("a handler that throws or rejects gives an error answer, and an answer too large or not plain data gives an error", async () => {
  const { answers, from_module, page_replies, base_replies } = setup();
  answers["register_read"] = (message) => {
    if (message.name === "sync") throw new Error("sync boom");
    if (message.name === "big") return Promise.resolve("b".repeat(MAX_KIND_BYTES));
    if (message.name === "cycle") {
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      return Promise.resolve(cycle);
    }
    return Promise.reject(new Error("async boom"));
  };
  const big = call({ type: "register_read", name: "big" });
  await from_module([call({ type: "register_read", name: "sync" }), call({ type: "register_read", name: "async" }), big, call({ type: "register_read", name: "cycle" })]);
  assert.deepEqual(page_replies().map((reply) => (reply.answer as { error: string }).error).sort(), ["async boom", "sync boom", "the answer is not plain data"]);
  assert.deepEqual(base_replies().find((reply) => reply.reply_to === big.id), { v: V, reply_to: big.id, ok: false, error: "the answer is too large" });
});

test("a call whose handler pushes to the same tab settles, because handlers run outside the base queue", async () => {
  const { answers, from_module, rpc, pushes, answer_push, page_replies } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  answers["run"] = () => rpc.send_to_locked_tab(7, { type: "run_in_content", invocations: [] }, 0);
  const request = call({ type: "run", invocations: [], mode: "normal" });
  await from_module([request]);
  const push = pushes().at(-1)!;
  assert.deepEqual(JSON.parse(push.args.message), { type: "run_in_content", invocations: [] });
  await answer_push(push.id, { value: JSON.stringify({ value: { ok: true } }) });
  assert.deepEqual(page_replies().find((reply) => reply.reply_to === request.id)?.answer, { value: { ok: true } });
});

test("a call is handled once, even when chrome rewrites its list", async () => {
  const { seen, from_module } = setup();
  const once = call({ type: "run", invocations: [], mode: "normal" });
  await from_module([once]);
  await from_module([once]);
  assert.equal(seen.length, 1);
});

test("with the setting off nothing is served, written or marked", async () => {
  const { seen, from_module, rpc, data, page_replies, base_replies } = setup({ on: false });
  await rpc.sync();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  assert.deepEqual(seen, []);
  assert.deepEqual(page_replies(), []);
  assert.equal(base_replies()[0]?.ok, false);
  assert.equal(SNAPSHOT_PART_NAMES.some((part) => data.has(SNAPSHOT_PARTS[part].key)), false);
  assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
  assert.equal(await rpc.is_locked_tab(7), false);
});

test("turning the setting off removes the snapshots and the locked tabs and drops waiting pushes", async () => {
  const { rpc, data, config, from_module } = setup();
  await rpc.sync();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  const waiting = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /setting is off/);
  await new Promise((resolve) => setImmediate(resolve));
  config.on = false;
  rpc.storage_changed({ [CONFIG_STATUS_STORAGE_KEY]: {} }, "local");
  await waiting;
  await rpc.sync();
  assert.equal([...SNAPSHOT_PART_NAMES.map((part) => SNAPSHOT_PARTS[part].key), BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY].some((key) => data.has(key)), false);
});

test("a mark that lands after the setting went off is not written, because both share one queue", async () => {
  const { rpc, data, config, from_module, settle } = setup();
  const marking = from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  config.on = false;
  rpc.storage_changed({ [CONFIG_STATUS_STORAGE_KEY]: {} }, "local");
  await marking;
  await settle();
  assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
});

test("the setting reads both switches from the stored config status", async () => {
  const of = (settings: unknown) => pages_setting_on({ get: async (key: string) => ({ [key]: { settings } }) } as never);
  assert.equal(await of({ browser_module: true, browser_module_pages: true }), true);
  assert.equal(await of({ browser_module: false, browser_module_pages: true }), false, "needs the browser module setting");
  assert.equal(await of({ browser_module: true }), false, "a missing key is a malformed status, so it counts as off");
  assert.equal(await of({ browser_module: true, browser_module_pages: "yes" }), false);
  assert.equal(await pages_setting_on({ get: async () => ({}) } as never), false);
});

test("the add-on pages setting needs both others, and a missing key counts as off", async () => {
  const of = (settings: unknown) => addons_setting_on({ get: async (key: string) => ({ [key]: { settings } }) } as never);
  const all = { browser_module: true, browser_module_pages: true, browser_module_addons: true };
  assert.equal(await of(all), true);
  for (const name of Object.keys(all)) {
    assert.equal(await of({ ...all, [name]: false }), false, name);
    assert.equal(await of({ ...all, [name]: undefined }), false, name);
  }
});

test("a push to a locked tab waits for the module's reply, and a reply to no waiting push does nothing", async () => {
  const { rpc, pushes, answer_push, from_module } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(await rpc.is_locked_tab(7), true);
  const answer = rpc.send_to_locked_tab(7, { type: "get_selection" }, 0);
  await new Promise((resolve) => setImmediate(resolve));
  const push = pushes()[0]!;
  assert.equal(push.args.tab_id, 7);
  assert.deepEqual(JSON.parse(push.args.message), { type: "get_selection" });
  await answer_push("nope", { value: JSON.stringify({ value: "other" }) });
  await answer_push(push.id, { value: JSON.stringify({ value: "picked" }) });
  assert.equal(await answer, "picked");
  await answer_push(push.id, { value: JSON.stringify({ value: "again" }) });
  const ask = async (reply: Record<string, unknown>) => {
    const asked = rpc.send_to_locked_tab(7, { type: "get_selection" });
    await new Promise((resolve) => setImmediate(resolve));
    const settled = asked.then((value) => ({ value }), (error: Error) => ({ error: error.message }));
    await answer_push(pushes().at(-1)!.id, reply);
    return settled;
  };
  assert.deepEqual(await ask({}), { value: undefined }, "a reply with no value is no answer");
  assert.deepEqual(await ask({ value: JSON.stringify({ error: "no listener" }) }), { error: "no listener" });
  assert.deepEqual(await ask({ value: "junk" }), { error: "the page's answer is not JSON" });
  assert.deepEqual(await ask({ value: "[1]" }), { error: "the page's answer is not a table" });
  assert.deepEqual(await ask({ ok: false, error: "the push failed" }), { error: "the push failed" });
});

test("a push to a subframe, a push too large and a push to a page that left are refused", async () => {
  const { rpc, from_module } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }, 2), /only its top frame/);
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "refusal", pad: "p".repeat(MAX_KIND_BYTES) }), /over its size limit/);
  const left = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /went away/);
  await new Promise((resolve) => setImmediate(resolve));
  rpc.tab_url_changed(7, "https://example.com/elsewhere");
  await left;
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { document_id: 2 })]);
  const closed = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /closed/);
  await new Promise((resolve) => setImmediate(resolve));
  await rpc.tab_removed(7);
  await closed;
  assert.equal(await rpc.is_locked_tab(7), false);
});

test("a load event for the same address keeps the tab locked and its push waiting, as a PDF reports two", async () => {
  const { rpc, from_module, pushes, answer_push } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  const waiting = rpc.send_to_locked_tab(7, { type: "ping" });
  await new Promise((resolve) => setImmediate(resolve));
  rpc.tab_url_changed(7, PDF);
  rpc.tab_url_changed(7, `${PDF}#page=2`);
  assert.equal(await rpc.is_locked_tab(7), true);
  await answer_push(pushes().at(-1)!.id, { value: JSON.stringify({ value: "still here" }) });
  assert.equal(await waiting, "still here");
});

test("page_gone moves the document onto the left list and ends the lock, so a call from it is refused, and the next document locks the tab again", async () => {
  const { rpc, from_module, data, seen, base_replies } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(await rpc.is_locked_tab(7), true);
  await from_module([gone(7, 1)]);
  assert.equal(await rpc.is_locked_tab(7), false, "not locked before the new document calls");
  assert.deepEqual(data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "7": { left: [1] } });
  // A push may come twice.
  await from_module([gone(7, 1)]);
  assert.deepEqual(data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "7": { left: [1] } });
  const stale = call({ type: "mode_changed", mode: "normal" }, { document_id: 1 });
  await from_module([stale]);
  assert.equal(base_replies().find((reply) => reply.reply_to === stale.id)?.ok, false, "a call from the gone document is refused");
  assert.equal(seen.length, 1);
  await from_module([call({ type: "mode_changed", mode: "normal" }, { document_id: 2 })]);
  assert.equal(await rpc.is_locked_tab(7), true);
  // A late page_gone of the old document leaves the new one locked.
  await from_module([gone(7, 0)]);
  assert.equal(await rpc.is_locked_tab(7), true);
});

test("a locked tab stops counting as locked once its address changes", async () => {
  const { rpc, from_module, config } = setup();
  assert.equal(await rpc.is_locked_tab(7), false, "no call yet");
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  assert.equal(await rpc.is_locked_tab(7), true);
  config.tabs = [{ ...TAB, url: "https://example.com/" }];
  assert.equal(await rpc.is_locked_tab(7), false);
});

test("a removal and a mark that run at once keep each other's tab", async () => {
  const { rpc, from_module, config, data } = setup();
  config.tabs = [TAB, { ...TAB, id: 8, url: "about:reader?url=x" }];
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  // Tab 7 closes while tab 8's first call registers.
  const removing = rpc.tab_removed(7);
  const marking = from_module([call({ type: "run", invocations: [], mode: "normal" }, { tab_id: 8 })]);
  await Promise.all([removing, marking]);
  assert.deepEqual(data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "8": { url: "about:reader?url=x", document_id: 1 } });
});

// Random text, which gzip barely shrinks, so a keymap that holds it stays over its cap once encoded.
const incompressible = (bytes: number): string => randomBytes(bytes).toString("base64");
// The keymap as a reader gets it back from its snapshot.
const keymap_in = async (data: Map<string, unknown>): Promise<unknown> => decode_keymap_value((data.get(SNAPSHOT_PARTS.keymap.key) as { value: string }).value);

test("each snapshot part is written whole, rewritten on its own change, and removed when it fails its cap", async () => {
  const { rpc, data, config, settle } = setup();
  await rpc.sync();
  for (const part of SNAPSHOT_PART_NAMES.filter((name) => name !== "keymap")) assert.deepEqual(data.get(SNAPSHOT_PARTS[part].key), { v: V, value: config.parts[part], ...(part === "config" && { surfaces: ["sidebar", "popup"] }) }, part);
  assert.deepEqual(await keymap_in(data), config.parts.keymap, "the keymap comes back from its encoded text");
  config.parts.theme = { dark: { a: 1 }, light: {} };
  config.parts.keymap = { format_version: 1, modes: { a: 1 } };
  rpc.storage_changed({ [THEME_STORAGE_KEY]: {} }, "local");
  await settle();
  assert.deepEqual((data.get(SNAPSHOT_PARTS.theme.key) as { value: unknown }).value, { dark: { a: 1 }, light: {} });
  assert.deepEqual(await keymap_in(data), { format_version: 1, modes: {} }, "a theme change leaves the keymap");
  config.parts.keymap = { format_version: 1, modes: {}, pad: incompressible(SNAPSHOT_PARTS.keymap.max_bytes) };
  config.parts.config = undefined;
  await rpc.sync();
  assert.equal(data.has(SNAPSHOT_PARTS.keymap.key), false, "over its cap, the part is gone rather than stale");
  assert.deepEqual(data.get(SNAPSHOT_PARTS.config.key), { v: V, surfaces: ["sidebar", "popup"] }, "nothing to serve is a snapshot with no value");
  config.parts.theme = "not a theme";
  await rpc.sync();
  assert.equal(data.has(SNAPSHOT_PARTS.theme.key), false);
});

test("the cap measures the encoded keymap, so a keymap over the cap as plain JSON is written when its text fits", async () => {
  const { rpc, data, config } = setup();
  config.parts.keymap = { format_version: 1, modes: {}, pad: "k".repeat(SNAPSHOT_PARTS.keymap.max_bytes) };
  await rpc.sync();
  const written = data.get(SNAPSHOT_PARTS.keymap.key) as { v: number; value: string };
  assert.equal(typeof written.value, "string");
  assert.ok(json_bytes(written)! < SNAPSHOT_PARTS.keymap.max_bytes);
  assert.ok(json_bytes({ v: V, value: config.parts.keymap })! > SNAPSHOT_PARTS.keymap.max_bytes, "the plain JSON would not fit");
  assert.deepEqual(await keymap_in(data), config.parts.keymap);
});

test("a part dropped over its cap warns once per part with its size and cap, and a part of the wrong shape does not warn", async (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const { rpc, config } = setup();
  config.parts.keymap = { format_version: 1, modes: {}, pad: incompressible(SNAPSHOT_PARTS.keymap.max_bytes) };
  await rpc.sync();
  await rpc.sync();
  assert.equal(warn.mock.callCount(), 1, "the same part warns once");
  const text = String(warn.mock.calls[0]!.arguments[0]);
  assert.match(text, /the keymap snapshot is \d+ bytes, over its cap of 524288/);
  config.parts.theme = { dark: {}, light: {}, pad: "t".repeat(SNAPSHOT_PARTS.theme.max_bytes) };
  await rpc.sync();
  assert.equal(warn.mock.callCount(), 2, "another part warns on its own");
  assert.match(String(warn.mock.calls[1]!.arguments[0]), /the theme snapshot .* go without it$/);
  assert.match(text, /DesertFox keys stop on add-on popups, add-on tabs and sidebars, the PDF viewer, Reader View, view-source, the JSON viewer and blob pages$/, "a keymap drop names every page that loses its keys");
  config.parts.which_key = "not a panel";
  await rpc.sync();
  assert.equal(warn.mock.callCount(), 2);
});

test("a part dropped over its cap gets one line under its own session key, which a config publish leaves alone and a good write or the setting off clears", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const { rpc, config, data, settle } = setup();
  const lines = () => data.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY) as string[] | undefined;
  await rpc.sync();
  assert.deepEqual(lines(), [], "the first write clears what an earlier background left");
  config.parts.keymap = { format_version: 1, modes: {}, pad: incompressible(SNAPSHOT_PARTS.keymap.max_bytes) };
  await rpc.sync();
  assert.equal(lines()!.length, 1);
  assert.match(lines()![0]!, /^locked pages: the keymap snapshot is \d+ bytes, over its cap of 524288, so DesertFox keys stop on add-on popups, .*Reader View/);
  // A publish replaces the config's own warnings list and writes the keymap again, still over its cap.
  rpc.storage_changed({ [WARNINGS_STORAGE_KEY]: {}, [COMPILED_KEYMAP_STORAGE_KEY]: {}, [CONFIG_STATUS_STORAGE_KEY]: {} }, "local");
  await settle();
  await rpc.sync();
  assert.equal(lines()!.length, 1, "the line stays through a publish");
  config.parts.keymap = { format_version: 1, modes: {} };
  await rpc.sync();
  assert.deepEqual(lines(), [], "the line goes once the part writes again");
  config.parts.keymap = { format_version: 1, modes: {}, pad: incompressible(SNAPSHOT_PARTS.keymap.max_bytes) };
  await rpc.sync();
  assert.equal(lines()!.length, 1);
  config.on = false;
  await rpc.sync();
  assert.deepEqual(lines(), [], "with page code off, no part is missed");
});

test("a keymap past the decoded limit is dropped with the warning while the other parts stay, and a normal keymap clears the warning", async (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const { rpc, config, data } = setup();
  const lines = () => data.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY) as string[];
  // Compresses to a few KB, so only the decoded limit refuses it.
  config.parts.keymap = { format_version: 1, modes: {}, pad: "k".repeat(MAX_KEYMAP_DECODED_BYTES) };
  await rpc.sync();
  assert.equal(data.has(SNAPSHOT_PARTS.keymap.key), false, "the keymap part is gone rather than stale");
  for (const part of SNAPSHOT_PART_NAMES.filter((name) => name !== "keymap")) assert.ok(data.has(SNAPSHOT_PARTS[part].key), `${part} is still written`);
  assert.equal(lines().length, 1);
  assert.match(lines()[0]!, new RegExp(`^locked pages: the keymap is \\d+ bytes decoded, over its limit of ${MAX_KEYMAP_DECODED_BYTES}, so DesertFox keys stop on .*Reader View`));
  await rpc.sync();
  assert.equal(warn.mock.callCount(), 1, "the console warns once");
  config.parts.keymap = { format_version: 1, modes: {} };
  await rpc.sync();
  assert.deepEqual(lines(), [], "the line goes once the keymap fits");
  assert.deepEqual(await keymap_in(data), config.parts.keymap);
});

test("a push names the document whose call locked the tab, and once chrome says it is gone no push goes out", async () => {
  const { rpc, from_module, pushes, answer_push } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { document_id: 3 })]);
  const first = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /went away/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((pushes().at(-1)!.args as { document_id?: number }).document_id, 3, "the module refuses it when another document holds the tab");
  await from_module([gone(7, 3)]);
  // The module answers the push of a document that left.
  await answer_push(pushes().at(-1)!.id, { ok: false, error: "the page went away" });
  await first;
  const sent = pushes().length;
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /went away/);
  assert.equal(pushes().length, sent);
});

test("a reply that comes before the send returns settles the push", async () => {
  const { rpc, from_module, config } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  // The reply lands while the push is still being written.
  config.before_send = (id) => queueMicrotask(() => rpc.push_answered({ v: V, reply_to: id, ok: true, value: JSON.stringify({ value: "fast" }) }));
  assert.equal(await rpc.send_to_locked_tab(7, { type: "get_selection" }), "fast");
});

test("a load or a setting off while a push is being sent rejects it, leaves no wait behind and never writes the push", async () => {
  const { rpc, from_module, config, pushes, answer_push } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  let cut_id = "";
  config.before_send = (id) => {
    cut_id = id;
    rpc.tab_url_changed(7, "https://example.com/elsewhere");
  };
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /went away/);
  config.before_send = undefined;
  assert.deepEqual(pushes(), [], "the push for the document that went away is not written, so the next document never gets it");
  // A reply to the push that was cut off settles nothing and throws nothing.
  await answer_push(cut_id, { value: JSON.stringify({ value: "late" }) });
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { document_id: 2 })]);
  config.before_send = () => {
    config.on = false;
    rpc.storage_changed({ [CONFIG_STATUS_STORAGE_KEY]: {} }, "local");
  };
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /setting is off/);
});

test("a call the old document sent before a reload of the same address cannot mark the tab again", async () => {
  const { rpc, from_module, seen, base_replies } = setup();
  await from_module([call({ type: "mode_changed", mode: "normal" }, { document_id: 41 })]);
  await from_module([gone(7, 41)]);
  const stale = call({ type: "mode_changed", mode: "normal" }, { document_id: 41 });
  await from_module([stale]);
  assert.equal(await rpc.is_locked_tab(7), false, "the old document's call leaves the tab unmarked");
  assert.equal(seen.length, 1, "and never reaches a handler");
  assert.equal(base_replies().find((reply) => reply.reply_to === stale.id)?.ok, false);
  await from_module([call({ type: "mode_changed", mode: "normal" }, { document_id: 42 })]);
  assert.equal(await rpc.is_locked_tab(7), true, "the new document's first call marks it");
  assert.equal(seen.length, 2);
});

test("an answer that settles after the setting went off carries no page text", async () => {
  const { answers, from_module, base_replies, config } = setup();
  answers["register_read"] = async () => {
    config.on = false;
    return "page text";
  };
  const request = call({ type: "register_read", name: "a" });
  await from_module([request]);
  const reply = base_replies().find((message) => message.reply_to === request.id);
  assert.equal(reply?.ok, false);
  assert.equal(reply?.value, undefined);
});

test("a call whose tab loaded while its top document was read is refused and dispatches nothing", async () => {
  const { rpc, from_module, config, seen, base_replies } = setup();
  config.before_top_document = async () => {
    config.before_top_document = undefined;
    await rpc.handlers.page_gone({ tab_id: 7, document_id: 1 });
  };
  const request = call({ type: "register_read", name: "a" });
  await from_module([request]);
  assert.deepEqual(seen, []);
  assert.equal(base_replies().find((reply) => reply.reply_to === request.id)?.ok, false);
});

test("a first call whose document chrome called gone while its tab was read is refused and marks nothing", async () => {
  const { rpc, from_module, config, seen, base_replies } = setup();
  config.before_get_tab = async () => {
    config.before_get_tab = undefined;
    await rpc.handlers.page_gone({ tab_id: 7, document_id: 1 });
  };
  const first = call({ type: "mode_changed", mode: "normal" }, { document_id: 1 });
  await from_module([first]);
  assert.deepEqual(seen, []);
  assert.equal(base_replies().find((reply) => reply.reply_to === first.id)?.ok, false);
  assert.equal(await rpc.is_locked_tab(7), false);
  await from_module([call({ type: "mode_changed", mode: "normal" }, { document_id: 2 })]);
  assert.equal(seen.length, 1, "a call that no load crossed still runs");
});

test("with the table full, a new tab's call is refused and a recorded tab's call still runs", async () => {
  const { rpc, data, from_module, seen, base_replies } = setup();
  await from_module([call({ type: "mode_changed", mode: "normal" })]);
  assert.equal(seen.length, 1);
  const full = Object.fromEntries(Array.from({ length: MAX_STATE_TABS }, (_, index) => [String(1000 + index), { url: PDF, document_id: 1 }]));
  data.set(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY, { ...full, 7: { url: PDF, document_id: 1 } });
  await from_module([call({ type: "mode_changed", mode: "normal" })]);
  assert.equal(seen.length, 2, "the recorded tab's matching call runs");
  data.set(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY, full);
  const extra = call({ type: "mode_changed", mode: "normal" });
  await from_module([extra]);
  assert.equal(seen.length, 2, "the new tab's call reaches no handler");
  assert.equal(base_replies().find((reply) => reply.reply_to === extra.id)?.ok, false);
  assert.equal(await rpc.is_locked_tab(7), false);
});

test("the module going off ends every lock and every waiting push", async () => {
  for (const status of [undefined, { result: "waiting" as const }, { result: "mismatch" as const, module_version: "x", module_v: V + 1 }]) {
    const { rpc, from_module, data } = setup();
    await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
    const waiting = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /module is off/);
    await new Promise((resolve) => setImmediate(resolve));
    await rpc.module_status_changed(status);
    await waiting;
    assert.equal(await rpc.is_locked_tab(7), false, JSON.stringify(status));
    assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
  }
  const matched = setup();
  await matched.from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  await matched.rpc.module_status_changed({ result: "matched", module_version: "x", module_v: V });
  assert.equal(await matched.rpc.is_locked_tab(7), true, "a matched module keeps its locks");
});

test("a push that waits on the user has no deadline: it still waits past 60 s and takes its answer", async () => {
  const { rpc, from_module, pushes, answer_push } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let settled = false;
    const waiting = rpc.send_to_locked_tab(7, { type: "run_in_content", invocations: [] }).finally(() => (settled = true));
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(61 * 60 * 1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "a hint pick or a prompt on the page is not cut off");
    await answer_push(pushes().at(-1)!.id, { value: JSON.stringify({ value: "picked" }) });
    assert.equal(await waiting, "picked");
  } finally {
    mock.timers.reset();
  }
});

test("a push whose write fails or throws after its wait was set is refused and writes nothing", async () => {
  const { rpc, from_module, config, pushes } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  config.fail_outbox = true;
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /storage quota|not sent|refused/);
  assert.deepEqual(pushes(), []);
  config.fail_outbox = false;
  config.after_send = () => ({ ok: false, problem: "the list is full" });
  await assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /the list is full/);
});

test("a page_gone that comes after its tab closed writes no row", async () => {
  const { rpc, from_module, data, config } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  await rpc.tab_removed(7);
  config.tabs = [];
  await from_module([gone(7, 1)]);
  assert.equal((data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY) as Record<string, unknown> | undefined)?.["7"], undefined);
});

test("a first call read with its document's page_gone is refused, even when the tab already shows another page", async () => {
  const { from_module, seen, config } = setup();
  config.tabs = [{ ...TAB, url: "https://bank.example/" }];
  await from_module([call({ type: "run", invocations: [], mode: "normal" }), gone(7, 1)]);
  assert.deepEqual(seen, []);
});

test("a first call that was in flight when the module went off does not lock the tab again", async () => {
  const { rpc, from_module, config, seen, data } = setup();
  let release: () => void = () => undefined;
  config.before_get_tab = () => new Promise<void>((done) => (release = done));
  const calling = from_module([call({ type: "run", invocations: [], mode: "normal" })]);
  await new Promise((resolve) => setImmediate(resolve));
  await rpc.module_status_changed({ result: "waiting" });
  config.before_get_tab = undefined;
  release();
  await calling;
  assert.deepEqual(seen, []);
  assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
});

test("page_gone rejects the pushes for its own document and leaves a newer document's alone", async () => {
  const { rpc, from_module, pushes, answer_push } = setup();
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { document_id: 1 })]);
  const old_push = assert.rejects(rpc.send_to_locked_tab(7, { type: "ping" }), /went away/);
  await new Promise((resolve) => setImmediate(resolve));
  await from_module([call({ type: "run", invocations: [], mode: "normal" }, { document_id: 2 })]);
  const new_push = rpc.send_to_locked_tab(7, { type: "ping" });
  await new Promise((resolve) => setImmediate(resolve));
  await from_module([gone(7, 1)]);
  await old_push;
  await answer_push(pushes().at(-1)!.id, { value: JSON.stringify({ value: "still here" }) });
  assert.equal(await new_push, "still here");
});

// A page call of a sidebar panel (kind 1) or popup (kind 2) of another add-on, as chrome sends it. Tab 7 is the tab its window shows. No field of it is the page's.
const PANEL_ORIGIN = "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/";
const WEB_TAB = { ...TAB, url: "https://example.org/", windowId: 3 };
const surface_call = (message: unknown, patch: Record<string, unknown> = {}) => call(message, { document_id: 5, addon: 1, surface: 42, surface_kind: 1, surface_private: 0, address: PANEL_ORIGIN, ...patch });
const surface_gone = (surface: number, document_id: number) => ({ v: V, id: `g${++ids}`, kind: "page_gone", args: { tab_id: -1, document_id, surface }, sent_at: Date.now() });
const READ = { type: "register_read", name: "a" };
const SURFACE_FRAME = -44;
const surface_setup = (options: Parameters<typeof setup>[0] = {}) => {
  const env = setup({ tabs: [WEB_TAB], surface_kinds_on: ["sidebar", "popup"], ...options });
  env.answers["register_read"] = () => "yanked text";
  const last_answer = () => env.page_replies().at(-1)?.answer;
  return { ...env, last_answer };
};
const refused = (answer: unknown) => typeof (answer as { error?: unknown } | undefined)?.error === "string" && (answer as { value?: unknown }).value === undefined;

test("a surface call is refused with no kind on, and with its kind on it runs with a sender of the browser's facts alone", async () => {
  const off = surface_setup({ surface_kinds_on: [] });
  await off.from_module([surface_call(READ)]);
  assert.deepEqual([off.seen, refused(off.last_answer())], [[], true]);
  assert.equal(off.data.has(SURFACES_KEY), false, "no row");
  await off.from_module([surface_gone(42, 5)]);
  assert.equal(off.data.has(SURFACES_KEY), false, "no row for a page that went either");
  const popup = surface_setup({ surface_kinds_on: ["sidebar"] });
  await popup.from_module([surface_call(READ, { surface_kind: 2 })]);
  assert.deepEqual([popup.seen, refused(popup.last_answer())], [[], true], "each kind on its own");
  const on = surface_setup();
  await on.from_module([surface_call(READ)]);
  assert.deepEqual(on.seen, [{ message: READ, sender: { tab: WEB_TAB, frameId: SURFACE_FRAME, url: PANEL_ORIGIN, surface_kind: "sidebar" } }], "no id and no documentId");
  assert.deepEqual(on.last_answer(), { value: "yanked text" });
  assert.deepEqual(on.data.get(SURFACES_KEY), { "42": { kind: "sidebar", document_id: 5, window_id: 3, left: [] } }, "the row holds no address and no text");
});

test("DesertFox's own address runs as a popup surface and as nothing else", async () => {
  const popup = surface_setup();
  await popup.from_module([surface_call(READ, { surface_kind: 2, address: OWN_BASE })]);
  assert.deepEqual(popup.seen, [{ message: READ, sender: { tab: WEB_TAB, frameId: SURFACE_FRAME, url: OWN_BASE, surface_kind: "popup" } }]);
  assert.deepEqual(popup.last_answer(), { value: "yanked text" });
  const off = surface_setup({ surface_kinds_on: ["sidebar"] });
  await off.from_module([surface_call(READ, { surface_kind: 2, address: OWN_BASE })]);
  assert.deepEqual([off.seen, refused(off.last_answer())], [[], true], "the popup kind off");
  for (const patch of [{ surface_kind: 1 }, { surface_kind: 0 }, { surface_kind: 3 }, { surface_kind: undefined }, { surface_kind: 2, address: `${OWN_BASE}popup.html` }, { surface_kind: 2, addon: 0 }]) {
    const each = surface_setup();
    await each.from_module([surface_call(READ, { address: OWN_BASE, ...patch })]);
    assert.deepEqual(each.seen, [], JSON.stringify(patch));
    assert.ok(each.page_replies().every(({ answer }) => refused(answer)), JSON.stringify(patch));
  }
  // A tab page of ours is no surface, and the tab path still refuses it.
  const tab = surface_setup({ tabs: [{ ...WEB_TAB, url: `${OWN_BASE}home.html` }] });
  await tab.from_module([call(READ)]);
  assert.deepEqual(tab.seen, []);
});

test("a panel gets the matches of a search as lists with a length, which a typed array loses as text", async () => {
  const { from_module, answers, last_answer } = surface_setup();
  answers["register_read"] = () => ({ ok: true, from: Int32Array.of(0, 7), to: Int32Array.of(3, 9) });
  await from_module([surface_call(READ)]);
  assert.deepEqual(last_answer(), { value: { ok: true, from: [0, 7], to: [3, 9] } });
});

test("a surface call locks no tab and leaves the tab's own lock alone", async () => {
  const { from_module, data, rpc, seen } = surface_setup();
  await from_module([surface_call(READ)]);
  assert.equal(seen.length, 1);
  assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false);
  assert.equal(await rpc.is_locked_tab(7), false);
  const pdf = surface_setup({ tabs: [TAB] });
  await pdf.from_module([call(READ), surface_call(READ)]);
  assert.deepEqual(pdf.data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "7": { url: PDF, document_id: 1 } });
});

test("nothing a message says changes who sent it: a surface's message, and a tab page that names a surface", async () => {
  const hostile = { tab: { id: 999 }, tab_id: 999, frameId: 0, surface: 9, surface_kind: 2, surface_private: 1, address: "https://bank.example/", sender: { id: "desertfox@uhs-robert" }, url: "https://bank.example/", from_line: true };
  const { from_module, seen, data } = surface_setup();
  await from_module([surface_call({ type: "run", invocations: [], mode: "normal", ...hostile })]);
  assert.deepEqual(seen[0]!.sender, { tab: WEB_TAB, frameId: SURFACE_FRAME, url: PANEL_ORIGIN, surface_kind: "sidebar" });
  assert.equal(seen[0]!.message.url, PANEL_ORIGIN);
  assert.equal("from_line" in seen[0]!.message, false);
  assert.deepEqual(Object.keys(data.get(SURFACES_KEY) as object), ["42"]);
  const page = surface_setup({ tabs: [TAB] });
  await page.from_module([call({ type: "run", invocations: [], mode: "normal", ...hostile })]);
  assert.deepEqual(page.seen[0]!.sender, { tab: TAB, frameId: 0, url: PDF, documentId: "doc-1" });
  assert.equal(page.data.has(SURFACES_KEY), false);
});

test("a call is refused when a fact of chrome is missing or out of range", async () => {
  const own = OWN_BASE;
  const patches: Record<string, unknown>[] = [
    ...[own, "https://example.org/", `${PANEL_ORIGIN}vault.html`, `${PANEL_ORIGIN}#x`, PANEL_ORIGIN.toUpperCase(), PANEL_ORIGIN.slice(0, -1), `${PANEL_ORIGIN}\n`, `blob:${PANEL_ORIGIN}`, "moz-extension://vault/", `${PANEL_ORIGIN}${"a".repeat(4000)}`, "", undefined].map((address) => ({ address })),
    ...[0, -1, Number.MAX_SAFE_INTEGER, 2 ** 60, undefined].map((surface) => ({ surface })),
    ...[0, 3, -1, undefined].map((surface_kind) => ({ surface_kind })),
    ...[1, 2, undefined].map((surface_private) => ({ surface_private })),
    ...[0, 2, undefined].map((addon) => ({ addon })),
    { tab_id: 99 },
    { tab_id: -1 },
    { surface: undefined, surface_kind: undefined, surface_private: undefined },
    { surface_kind: undefined, surface_private: undefined, address: undefined },
    { surface: undefined, address: undefined, surface_kind: undefined },
    { surface: undefined, address: undefined, surface_private: undefined },
  ];
  for (const patch of patches) {
    const { from_module, seen, data, page_replies } = surface_setup({ tabs: [{ ...WEB_TAB, url: `${PANEL_ORIGIN}tab.html` }] });
    await from_module([surface_call(READ, patch)]);
    assert.deepEqual(seen, [], JSON.stringify(patch));
    assert.ok(page_replies().every(({ answer }) => refused(answer)), JSON.stringify(patch));
    assert.equal(data.has(SURFACES_KEY), false);
    assert.equal(data.has(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), false, "it never falls back to the tab path");
  }
});

test("a private panel needs a private tab, and the reverse", async () => {
  const is_private = surface_setup({ tabs: [{ ...WEB_TAB, incognito: true }] });
  await is_private.from_module([surface_call(READ, { surface_private: 0 })]);
  assert.equal(is_private.seen.length, 0);
  await is_private.from_module([surface_call(READ, { surface_private: 1 })]);
  assert.equal(is_private.seen[0]?.sender.tab?.incognito, true);
});

test("with browser_module_addons off a surface call is refused, and an answer that was on its way is withheld", async () => {
  const off = surface_setup();
  off.config.addons_on = false;
  await off.from_module([surface_call(READ)]);
  assert.deepEqual([off.seen, refused(off.last_answer())], [[], true]);
  const during = surface_setup();
  during.answers["register_read"] = () => ((during.config.addons_on = false), "yanked text");
  await during.from_module([surface_call(READ)]);
  assert.equal(during.seen.length, 1);
  assert.ok(refused(during.last_answer()));
  const gone = surface_setup();
  gone.answers["register_read"] = async () => (await gone.rpc.handlers.page_gone({ tab_id: -1, document_id: 5, surface: 42 }), "yanked text");
  await gone.from_module([surface_call(READ)]);
  assert.ok(refused(gone.last_answer()), "the page went away during the dispatch");
});

test("a document that left a surface is refused, and the next document of the same surface is not", async () => {
  const { from_module, seen, last_answer, data, rpc } = surface_setup();
  await from_module([surface_call(READ)]);
  await from_module([surface_gone(42, 5)]);
  assert.deepEqual(data.get(SURFACES_KEY), { "42": { kind: "sidebar", window_id: 3, left: [5] } });
  assert.equal(await rpc.is_live_surface(SURFACE_FRAME), false);
  await from_module([surface_call(READ)]);
  assert.deepEqual([seen.length, refused(last_answer())], [1, true]);
  await from_module([surface_call(READ, { document_id: 6 })]);
  assert.deepEqual([seen.length, await rpc.is_live_surface(SURFACE_FRAME)], [2, true]);
  await from_module([surface_call(READ, { document_id: 7 })]);
  await from_module([surface_call(READ, { document_id: 6 })]);
  assert.equal(seen.length, 3, "a document another one replaced is gone too, with no word of chrome");
  const early = surface_setup();
  await early.from_module([surface_gone(42, 5)]);
  await early.from_module([surface_call(READ)]);
  assert.deepEqual(early.seen, [], "its word came before its first call");
});

test("page_gone of a surface leaves the mode record, the lock and the waits of the tab alone", async () => {
  const { from_module, data, forgotten, rpc, settle, pushes, answer_push } = surface_setup({ tabs: [ADDON] });
  await from_module([addon_call(READ, { document_id: 5 })]);
  const before = data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY);
  const tab_push = rpc.send_to_locked_tab(7, { type: "ping" });
  await settle();
  await from_module([surface_gone(42, 5), { ...surface_gone(42, 5), args: { tab_id: 7, document_id: 5, surface: 0 } }]);
  assert.deepEqual(forgotten, []);
  assert.deepEqual(data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), before);
  await answer_push(pushes()[0]!.id, { value: JSON.stringify({ value: true }) });
  assert.equal(await tab_push, true);
});

const settled = (promise: Promise<unknown>) => {
  const state: { value?: unknown; error?: string } = {};
  void promise.then((value) => (state.value = value), (error: Error) => (state.error = error.message));
  return state;
};

test("a push to a surface names no tab, waits for the surface's reply, and what the tab does leaves it waiting", async () => {
  const { from_module, rpc, settle, pushes, answer_push, config } = surface_setup();
  await from_module([surface_call(READ)]);
  const push = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "get_selection" }));
  await settle();
  assert.deepEqual(pushes().map(({ args }) => args), [{ tab_id: -1, document_id: 5, surface: 42, message: JSON.stringify({ type: "get_selection" }) }]);
  rpc.tab_url_changed(7, "https://other.example/");
  await from_module([gone(7, 5), gone(-1, 5)]);
  await rpc.tab_removed(7);
  config.tabs = [];
  await settle();
  assert.deepEqual(push, {});
  await answer_push(pushes()[0]!.id, { value: JSON.stringify({ value: "picked" }) });
  assert.deepEqual(push, { value: "picked" });
});

test("a push to a surface that is gone, was replaced or never called is refused and not written", async () => {
  const { from_module, rpc, pushes, settle, answer_push } = surface_setup();
  for (const frame_id of [SURFACE_FRAME, -2, -1, 0, 5]) await assert.rejects(rpc.send_to_surface(frame_id, { type: "ping" }));
  await from_module([surface_call(READ)]);
  const replaced = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  await from_module([surface_call(READ, { document_id: 6 })]);
  assert.match(replaced.error!, /went away/);
  const left = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  const late = pushes().at(-1)!.id;
  await from_module([surface_gone(42, 6)]);
  assert.match(left.error!, /went away/);
  await answer_push(late, { value: JSON.stringify({ value: "late" }) });
  assert.equal(left.value, undefined);
  const before = pushes().length;
  await assert.rejects(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }), /went away/);
  assert.equal(pushes().length, before);
});

test("a surface that leaves while a push to it is being sent gets none", async () => {
  const { from_module, rpc, pushes, settle } = surface_setup();
  await from_module([surface_call(READ)]);
  // The word of chrome is in the queue before the send, and is heard while the send reads its row.
  void rpc.handlers.page_gone({ tab_id: -1, document_id: 5, surface: 42 });
  const push = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  assert.match(push.error!, /went away/);
  assert.deepEqual(pushes(), []);
});

test("a push that starts at any moment while chrome's word that the panel went is heard reaches no document that left", async () => {
  for (let offset = 0; offset < 60; offset++) {
    const { from_module, rpc, pushes, settle } = surface_setup();
    await from_module([surface_call(READ)]);
    const gone = rpc.handlers.page_gone({ tab_id: -1, document_id: 5, surface: 42 });
    for (let turn = 0; turn < offset; turn++) await Promise.resolve();
    const push = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
    await gone;
    await settle();
    assert.match(push.error ?? "pending", /went away/, `offset ${offset}`);
    assert.deepEqual(pushes(), [], `offset ${offset}`);
  }
});

test("a call of an older document of the panel is refused and leaves the live one in place", async () => {
  const { from_module, rpc, seen, last_answer } = surface_setup();
  await from_module([surface_call(READ, { document_id: 6 })]);
  await from_module([surface_call(READ, { document_id: 5 })]);
  assert.deepEqual([seen.length, refused(last_answer())], [1, true]);
  assert.equal(await rpc.is_live_surface(SURFACE_FRAME), true);
});

test("40 shows of a panel are all served while chrome says that each one went, and a lost word leaves room once the sweep says it", async () => {
  const { from_module, seen } = surface_setup();
  for (let show = 1; show <= 40; show++) {
    await from_module([surface_call(READ, { surface: show, document_id: show })]);
    await from_module([surface_gone(show, show)]);
  }
  assert.equal(seen.length, 40);
  const lost = surface_setup();
  for (let show = 1; show <= 32; show++) await lost.from_module([surface_call(READ, { surface: show, document_id: show })]);
  // The sweep at the next attach tells the ends that went unheard, before the new document can call.
  await lost.from_module([1, 2, 3].map((show) => surface_gone(show, show)));
  await lost.from_module([surface_call(READ, { surface: 33, document_id: 33 })]);
  assert.equal(lost.seen.length, 33);
});

test("a late word about a document that another one replaced leaves a push being sent to the newer one alone, and ends the waits for its own document", async () => {
  const { from_module, rpc, pushes, settle, answer_push } = surface_setup();
  await from_module([surface_call(READ)]);
  const to_old = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  await from_module([surface_call(READ, { document_id: 6 })]);
  assert.match(to_old.error!, /went away/);
  void rpc.handlers.page_gone({ tab_id: -1, document_id: 5, surface: 42 });
  const push = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  assert.equal(push.error, undefined);
  const { id, args } = pushes().at(-1)!;
  assert.deepEqual(args, { tab_id: -1, document_id: 6, surface: 42, message: JSON.stringify({ type: "ping" }) });
  await answer_push(id, { value: JSON.stringify({ value: "here" }) });
  assert.deepEqual(push, { value: "here" });
});

test("the setting, the add-ons setting and the module going off end every wait of a surface and remove the rows", async () => {
  const off: ((env: ReturnType<typeof surface_setup>) => Promise<unknown> | void)[] = [
    (env) => ((env.config.on = false), env.rpc.sync()),
    (env) => ((env.config.addons_on = false), env.rpc.sync()),
    (env) => env.rpc.module_status_changed({ result: "off" } as never),
  ];
  for (const turn_off of off) {
    const env = surface_setup();
    await env.from_module([surface_call(READ)]);
    const push = settled(env.rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
    await env.settle();
    await turn_off(env);
    await env.settle();
    assert.ok(push.error !== undefined, turn_off.toString());
    assert.equal(env.data.has(SURFACES_KEY), false);
  }
});

test("a call in flight when the setting or the module went off and on again marks no surface", async () => {
  const env = surface_setup();
  env.config.before_get_tab = async () => {
    env.config.before_get_tab = undefined;
    await env.rpc.module_status_changed({ result: "off" } as never);
  };
  await env.from_module([surface_call(READ)]);
  assert.deepEqual([env.seen, env.data.has(SURFACES_KEY)], [[], false]);
});

test("a call whose surface is being marked when the module goes off reaches no handler", async () => {
  const env = surface_setup();
  let reads = 0;
  env.config.before_get_tab = async () => {
    reads += 1;
    // The mark's own tab read. The cleanup waits behind the mark in the queue, so it is not awaited here.
    if (reads === 2) void env.rpc.module_status_changed({ result: "off" } as never);
  };
  await env.from_module([surface_call({ type: "register_write", name: "a", text: "from the panel" })]);
  await env.settle();
  assert.equal(reads, 2);
  assert.deepEqual([env.seen, refused(env.last_answer()), env.data.has(SURFACES_KEY)], [[], true, false]);
});

test("a call in flight when its window closed brings no row back", async () => {
  const env = surface_setup();
  // The call reads the tab, and the window closes before it marks the surface.
  let reads = 0;
  env.config.before_get_tab = async () => {
    reads += 1;
    if (reads < 2) return;
    env.config.tabs = [];
  };
  await env.from_module([surface_call(READ)]);
  assert.equal(env.data.has(SURFACES_KEY), false);
});

test("a word about no surface writes no row", async () => {
  const { rpc, data } = surface_setup();
  for (const surface of [0, -1, 2 ** 60]) await rpc.handlers.page_gone({ tab_id: -1, document_id: 5, surface });
  assert.equal(data.has(SURFACES_KEY), false);
});

test("a window that closes takes its surfaces along and no other window's", async () => {
  const { from_module, rpc, data, config, settle } = surface_setup({ tabs: [WEB_TAB, { ...WEB_TAB, id: 8, windowId: 4 }] });
  await from_module([surface_call(READ), surface_call(READ, { tab_id: 8, surface: 43, document_id: 6 })]);
  const push = settled(rpc.send_to_surface(SURFACE_FRAME, { type: "ping" }));
  await settle();
  config.tabs = config.tabs.slice(1);
  await rpc.window_removed(3);
  await settle();
  assert.ok(push.error !== undefined);
  assert.deepEqual(Object.keys(data.get(SURFACES_KEY) as object), ["43"]);
});

test("the 33rd surface takes the place of one with no live document, and never of a live one", async () => {
  const { from_module, rpc, data, seen, last_answer } = surface_setup();
  for (let surface = 1; surface <= 32; surface++) await from_module([surface_call(READ, { surface, document_id: surface })]);
  assert.equal(seen.length, 32);
  await from_module([surface_call(READ, { surface: 33, document_id: 33 })]);
  assert.deepEqual([seen.length, refused(last_answer())], [32, true]);
  for (let surface = 1; surface <= 32; surface++) assert.equal(await rpc.is_live_surface(-(surface + 2)), true);
  await from_module([surface_gone(20, 20)]);
  await from_module([surface_call(READ, { surface: 33, document_id: 33 })]);
  assert.equal(seen.length, 33);
  const rows = Object.keys(data.get(SURFACES_KEY) as object);
  assert.deepEqual([rows.length, rows.includes("20"), rows.includes("33")], [32, false, true]);
});

test("a type a surface may not use reaches no handler: it answers nothing, or a refusal in the shape its sender reads", async () => {
  const { from_module, seen, last_answer } = surface_setup();
  for (const type of ["record_step", "list_keys", "hint_frames_start", "open_cmdline"]) {
    await from_module([surface_call({ type })]);
    assert.deepEqual(last_answer(), {}, type);
  }
  for (const type of ["replay_end", "mark_set", "jump_step", "editor_open", "image_action"]) {
    await from_module([surface_call({ type })]);
    assert.deepEqual(last_answer(), { value: { ok: false, message: "This key does not work in another add-on's panel or popup" } }, type);
  }
  for (const type of ["snippet_run", "complete_items", "change_setting", "no_such_type", "toString"]) {
    await from_module([surface_call({ type })]);
    assert.ok(refused(last_answer()), type);
  }
  assert.deepEqual(seen, []);
});

test("the config snapshot names the kinds that are on and no other part does, and with none on it says nothing", async () => {
  const none = surface_setup({ surface_kinds_on: [] });
  await none.rpc.sync();
  for (const part of SNAPSHOT_PART_NAMES) assert.equal("surfaces" in (none.data.get(SNAPSHOT_PARTS[part].key) as object), false, part);
  const on = surface_setup();
  await on.rpc.sync();
  for (const part of SNAPSHOT_PART_NAMES) assert.deepEqual((on.data.get(SNAPSHOT_PARTS[part].key) as { surfaces?: unknown }).surfaces, part === "config" ? ["sidebar", "popup"] : undefined, part);
  // A reader that knows no `surfaces` keeps the value.
  assert.deepEqual(validate_snapshot("config", on.data.get(SNAPSHOT_PARTS.config.key)), { ok: true, value: { v: V, value: { settings: {} } } });
});

test("the end of a panel's page code, of its window and of the settings tells the state to drop the panel's entry, and a late word about a replaced document does not", async () => {
  const { from_module, rpc, ended, config, settle } = surface_setup();
  await from_module([surface_call(READ)]);
  await from_module([surface_gone(42, 4)]);
  assert.deepEqual(ended, [], "the document that left before is no live one");
  await from_module([surface_gone(42, 5)]);
  assert.deepEqual(ended, [[42]]);
  await from_module([surface_call(READ, { surface: 43, document_id: 6 })]);
  await rpc.window_removed(99);
  await rpc.window_removed(3);
  assert.deepEqual(ended.slice(1), [[42, 43]], "only a window that held panels, each row of it");
  config.addons_on = false;
  await rpc.sync();
  await settle();
  assert.deepEqual(ended.at(-1), undefined);
  assert.equal(ended.length, 3);
});

test("settled queues behind the write a publish started, so the line it reads is the new one, and writes nothing more when the lines are unchanged", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const { rpc, config, data } = setup();
  const lines = () => data.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY) as string[] | undefined;
  await rpc.sync();
  config.parts.keymap = { format_version: 1, modes: {}, pad: incompressible(SNAPSHOT_PARTS.keymap.max_bytes) };
  // The publish's storage event starts the write off the reload's own chain.
  rpc.storage_changed({ [COMPILED_KEYMAP_STORAGE_KEY]: {} }, "local");
  assert.deepEqual(lines(), [], "a read straight after the publish still sees the old lines");
  await rpc.settled();
  assert.equal(lines()!.length, 1, "after settled the new line is there");
  const line_writes = t.mock.method(data, "set");
  await rpc.settled();
  assert.equal(line_writes.mock.calls.filter((call) => call.arguments[0] === BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY).length, 0, "unchanged lines are not written again");
});

test("settled with page code off clears the lines at once and reads no part", async () => {
  const { rpc, config, data } = setup({ on: false });
  let reads = 0;
  config.parts = new Proxy(config.parts, { get: (target, name) => (reads++, Reflect.get(target, name)) });
  data.set(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY, ["left over"]);
  await rpc.settled();
  assert.deepEqual(data.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY), []);
  assert.equal(reads, 0);
});

test("settled also writes the config and theme parts, so a reload that pushes one over its cap counts its line", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const { rpc, config, data } = setup();
  await rpc.sync();
  config.parts.config = { pad: incompressible(SNAPSHOT_PARTS.config.max_bytes) };
  config.parts.theme = { pad: incompressible(SNAPSHOT_PARTS.theme.max_bytes) };
  await rpc.settled();
  const lines = data.get(BROWSER_MODULE_SNAPSHOT_WARNINGS_STORAGE_KEY) as string[];
  assert.equal(lines.length, 2);
  assert.match(lines.join("\n"), /the config snapshot is/);
  assert.match(lines.join("\n"), /the theme snapshot is/);
});

test("a document that calls again after its tab moved to another add-on's page is refused, so its yank never reaches that add-on's register", async () => {
  const tab = { ...TAB, url: "moz-extension://vault/list.html" } as browser.tabs.Tab;
  const t = setup({ tabs: [tab] });
  const first = addon_call({ type: "run", invocations: [], mode: "normal" }, { document_id: 100 });
  await t.from_module([first]);
  assert.equal(t.seen.length, 1);
  tab.url = "moz-extension://notes/list.html";
  await t.from_module([addon_call({ type: "register_write", name: '"', text: "vault text" }, { document_id: 100 })]);
  assert.equal(t.seen.length, 1, "the call of the old document reached no handler under the new address");
  assert.deepEqual(t.data.get(BROWSER_MODULE_LOCKED_TABS_STORAGE_KEY), { "7": { url: "moz-extension://vault/list.html", document_id: 100 } });
  await t.from_module([addon_call({ type: "register_write", name: '"', text: "notes text" }, { document_id: 101 })]);
  assert.equal(t.seen.length, 2, "the new document is served");
  tab.url = "moz-extension://notes/list.html#later";
  await t.from_module([addon_call({ type: "run", invocations: [], mode: "normal" }, { document_id: 101 })]);
  assert.equal(t.seen.length, 3, "a fragment change of the same document is no new origin");
});
