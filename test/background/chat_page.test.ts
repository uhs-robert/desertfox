// The extension's end of the AI chatbot's page (src/background/chat_page.ts): which senders count as the chatbot, what the module is asked, the sender the handlers see, and the lifecycle of a page, its window and the module.
import assert from "node:assert/strict";
import { test } from "node:test";
import { create_chat_page } from "../../src/background/chat_page.ts";
import type { ChatPageDeps } from "../../src/background/chat_page.ts";
import { NOTICE_OLD_MODULE, NOTICE_WITHOUT_MODULE } from "../../src/background/chat_page.ts";
import { CHAT_PAGE_NOT_THE_CHAT } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { hello_of, hello_saying } from "../support/module_hello.ts";
import { surface_frame_of } from "../../src/background/surfaces.ts";

const OWN = "desertfox@uhs-robert";
const CHAT_DOC = "00000050-0000-4000-8000-00000000abcd";
const SURFACE = 900;
const WINDOW = 7;
type Passed = { message: unknown; sender: Record<string, unknown> };
type Call = { kind: string; args: Record<string, unknown>; answer_ms?: number | undefined };

function world({ matched = true, hello = hello_of() as ReturnType<typeof hello_of> | null, on = true, tab_private = false } = {}) {
  const store: Record<string, unknown> = {};
  const calls: Call[] = [];
  const passed: Passed[] = [];
  const notices: string[] = [];
  const ended: number[][] = [];
  const sent: { tab_id: number; document_id: string; message: unknown }[] = [];
  const state = { matched, hello, on, find: { ok: true, value: JSON.stringify({ surface: SURFACE, window_id: WINDOW, private: false }) } as { ok: boolean; value?: string; error?: string }, send_fails: false, hold: undefined as Promise<void> | undefined, now: 1000, tab: { id: 42, incognito: tab_private } as { id?: number; incognito: boolean } | undefined, queries: 0 };
  const deps: ChatPageDeps = {
    session: {
      get: async (key) => (typeof key === "string" && key in store ? { [key]: store[key] } : {}),
      set: async (items) => void Object.assign(store, items),
      remove: async (key) => void delete store[key as string],
    } as ChatPageDeps["session"],
    own_id: OWN,
    is_on: async () => state.on,
    is_matched: async () => state.matched,
    read_hello: async () => (state.hello ?? undefined) as never,
    call: async (kind, args, answer_ms?: number) => {
      calls.push({ kind, args: args as Record<string, unknown>, answer_ms });
      if (kind === "chat_page.find") return state.find.ok ? { ok: true, value: state.find.value ?? "" } : { ok: false, error: state.find.error ?? "x" };
      return { ok: true };
    },
    active_tab: async () => state.tab as never,
    send_to_document: async (tab_id, document_id, message) => {
      sent.push({ tab_id, document_id, message });
      await state.hold;
      if (state.send_fails) throw new Error("Could not establish connection. Receiving end does not exist.");
      return { ok: true };
    },
    notify: async (text) => void notices.push(text),
    surfaces_ended: (surfaces) => void ended.push(surfaces),
    now: () => state.now,
  };
  const chat = create_chat_page(deps);
  const listener = chat.listener((message, sender) => {
    passed.push({ message, sender: sender as Record<string, unknown> });
    return Promise.resolve("base");
  });
  const page_sender = (overrides: Record<string, unknown> = {}) => ({ id: OWN, frameId: 0, documentId: CHAT_DOC, url: "https://chat.test/c/1", ...overrides }) as never;
  const ask = (message: unknown, sender: unknown = page_sender()) => Promise.resolve(listener(message, sender as never));
  return { chat, ask, calls, passed, notices, ended, sent, state, store, page_sender, rows: () => store[BROWSER_MODULE_CHAT_PAGES_STORAGE_KEY] as Record<string, unknown> | undefined };
}

test("only a top document with no tab, our own id, a document id and a web address is asked about", async () => {
  const env = world();
  for (const sender of [{ tab: { id: 1 } }, { frameId: 3 }, { id: "other@addon" }, { documentId: undefined }, { documentId: "" }, { url: "moz-extension://abc/page.html" }, { url: undefined }]) {
    assert.equal(await env.ask({ type: "ping" }, env.page_sender(sender)), "base");
    assert.equal(await env.ask({ type: "read_keymap", join: false, url: "x" }, env.page_sender(sender)), "base");
  }
  assert.equal(env.calls.length, 0, "the module is asked nothing for them");
  // Firefox gives the chatbot's own messages no frame id at all.
  assert.equal(await env.ask({ type: "read_keymap" }, env.page_sender({ frameId: undefined })), "base");
  assert.equal(env.passed.at(-1)!.sender["surface_kind"], "chat");
  assert.equal(env.calls.length, 1);
  await env.chat.reset();
  env.calls.length = 0;
  assert.equal(await env.ask({ type: "no_such_type" }), "base");
  assert.equal(env.calls.length, 0);
});

test("the chatbot's page gets a surface's sender: the window's tab, a frame id of its own, the kind and the real address", async () => {
  const env = world();
  assert.equal(await env.ask({ type: "read_keymap", url: "https://chat.test/c/1" }), "base");
  const [{ sender }] = env.passed as [Passed];
  assert.equal(sender["frameId"], surface_frame_of(SURFACE));
  assert.equal(sender["surface_kind"], "chat");
  assert.deepEqual(sender["tab"], { id: 42, incognito: false });
  assert.equal(sender["documentId"], CHAT_DOC);
  assert.equal(sender["url"], "https://chat.test/c/1");
  assert.equal(sender["id"], OWN);
  assert.deepEqual(env.calls, [{ kind: "chat_page.find", args: { document: CHAT_DOC }, answer_ms: undefined }]);
  assert.deepEqual(env.rows(), { [SURFACE]: { document_id: CHAT_DOC, window_id: WINDOW, is_private: false } }, "numbers only: no address and no text");
});

test("the page is asked about once: later messages and messages that arrive together use the stored row", async () => {
  const env = world();
  await Promise.all([env.ask({ type: "read_keymap" }), env.ask({ type: "mode_changed" }), env.ask({ type: "bar_state" })]);
  await env.ask({ type: "read_keymap" });
  assert.equal(env.calls.filter((call) => call.kind === "chat_page.find").length, 1);
  assert.equal(env.passed.length, 4);
});

test("a type a panel refuses answers the chat refusal, a silent type answers nothing, and neither reaches a handler", async () => {
  const env = world();
  assert.deepEqual(await env.ask({ type: "mark_set" }), { ok: false, message: "This key does not work in the AI chat sidebar" });
  assert.equal(await env.ask({ type: "record_timing" }), undefined);
  assert.equal(await env.ask({ type: "issue_cmdline_ticket" }), undefined);
  assert.equal(await env.ask({ type: "read_keymap_state" }), undefined);
  assert.equal(env.passed.length, 0);
});

test("the caret goes to the module with the page's own document id, and a refusal answers the chat refusal", async () => {
  const env = world();
  assert.equal(await env.ask({ type: "field_caret", hidden: true }), undefined);
  assert.equal(await env.ask({ type: "field_caret", hidden: false }), undefined);
  assert.deepEqual(env.calls.filter((call) => call.kind === "chat_page.caret").map((call) => call.args), [{ document: CHAT_DOC, hidden: 1 }, { document: CHAT_DOC, hidden: 0 }]);
  assert.equal(env.passed.length, 0, "the tab's caret handler never runs");
});

test("a document the module does not take for the chatbot's gets the base dispatch, and is asked again after a moment", async () => {
  const env = world();
  env.state.find = { ok: false, error: CHAT_PAGE_NOT_THE_CHAT };
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  assert.equal(env.calls.length, 1, "the refusal is kept for a moment");
  assert.equal(env.passed.at(-1)!.sender["surface_kind"], undefined);
  env.state.now += 2500;
  env.state.find = { ok: true, value: JSON.stringify({ surface: SURFACE, window_id: WINDOW, private: false }) };
  await env.ask({ type: "read_keymap" });
  assert.equal(env.calls.length, 2);
  assert.equal(env.passed.at(-1)!.sender["surface_kind"], "chat", "a document the module could not see yet is found once it can");
});

test("a refusal that is no 'not the chat', a broken answer and a missing tab all fall back without keeping a verdict", async () => {
  const env = world();
  env.state.find = { ok: false, error: "Too many requests for the chatbot page at once" };
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  assert.equal(env.calls.length, 2, "asked again at once");
  env.state.find = { ok: true, value: "not json" };
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  env.state.find = { ok: true, value: JSON.stringify({ surface: 0, window_id: 1, private: false }) };
  assert.equal(await env.ask({ type: "read_keymap" }), "base");
  env.state.find = { ok: true, value: JSON.stringify({ surface: SURFACE, window_id: WINDOW, private: false }) };
  env.state.tab = undefined;
  assert.equal(await env.ask({ type: "read_keymap" }), undefined, "no tab to be the context: no answer, no handler");
  assert.equal(env.passed.length, 4);
});

test("a window that differs in privacy from its page speaks for no store", async () => {
  const env = world({ tab_private: true });
  assert.equal(await env.ask({ type: "register_read" }), undefined);
  assert.equal(env.passed.length, 0);
});

test("with the module off or gone: the base dispatch as before, and one desktop notice per session for a key's bundle", async () => {
  const env = world({ matched: false });
  assert.equal(await env.ask({ type: "load_bundle", name: "ui" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "whichkey" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "text" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "vim_virtual" }), "base");
  assert.deepEqual(env.notices, [], "bundles that load with no key raise nothing");
  assert.equal(await env.ask({ type: "load_bundle", name: "vim" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "hints" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "caret" }), "base");
  assert.deepEqual(env.notices, [NOTICE_WITHOUT_MODULE]);
  assert.equal(env.calls.length, 0);
  const restarted = world({ matched: false });
  Object.assign(restarted.store, env.store);
  await restarted.ask({ type: "load_bundle", name: "vim" });
  assert.deepEqual(restarted.notices, [], "the flag outlives the background page");
});

test("a module without the part says so once, and names the update", async () => {
  const env = world({ hello: hello_of({ level: 23 }) });
  assert.equal(await env.ask({ type: "load_bundle", name: "vim" }), "base");
  assert.equal(await env.ask({ type: "load_bundle", name: "vim" }), "base");
  assert.deepEqual(env.notices, [NOTICE_OLD_MODULE]);
  assert.match(NOTICE_OLD_MODULE, /:browser_module\.update/);
  const part_off = world({ hello: hello_saying("addon_panels") });
  await part_off.ask({ type: "load_bundle", name: "vim" });
  assert.deepEqual(part_off.notices, [NOTICE_OLD_MODULE]);
  const no_hello = world({ hello: null });
  await no_hello.ask({ type: "load_bundle", name: "vim" });
  assert.deepEqual(no_hello.notices, [NOTICE_OLD_MODULE]);
  assert.equal(env.calls.length + part_off.calls.length + no_hello.calls.length, 0);
});

test("with the page setting off the page is no surface and the notice stays quiet", async () => {
  const env = world({ on: false });
  assert.equal(await env.ask({ type: "load_bundle", name: "vim" }), "base");
  assert.deepEqual(env.notices, []);
  assert.equal(env.calls.length, 0);
});

test("a notice that cannot be shown does not stop the message", async () => {
  const env = world({ matched: false });
  const failing = create_chat_page({ ...({} as ChatPageDeps), session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined } as never, own_id: OWN, is_matched: async () => false, notify: async () => Promise.reject(new Error("no notifications")) } as ChatPageDeps);
  const answer = await failing.listener(() => Promise.resolve("base"))({ type: "load_bundle", name: "vim" }, env.page_sender());
  assert.equal(answer, "base");
});

test("Back brings an old document to the surface again, and a late message of a document that left finds no surface", async () => {
  const env = world();
  const other = "00000060-0000-4000-8000-00000000abcd";
  await env.ask({ type: "read_keymap" });
  // The provider's page navigated: the module now names the new document for the same <browser>.
  await env.ask({ type: "read_keymap" }, env.page_sender({ documentId: other }));
  assert.equal((env.rows() as Record<string, { document_id: string }>)[SURFACE]!.document_id, other, "one row per <browser>, for the document it shows");
  // A late message of the old document: the module says it is not shown.
  env.state.find = { ok: false, error: CHAT_PAGE_NOT_THE_CHAT };
  const before = env.passed.length;
  assert.equal(await env.ask({ type: "mode_changed" }), "base");
  assert.equal(env.passed[before]!.sender["surface_kind"], undefined, "no surface sender for a document that left");
  assert.equal((env.rows() as Record<string, { document_id: string }>)[SURFACE]!.document_id, other, "its row did not come back");
  // Back from the cache: the old document is shown again.
  env.state.find = { ok: true, value: JSON.stringify({ surface: SURFACE, window_id: WINDOW, private: false }) };
  env.state.now += 3000;
  await env.ask({ type: "mode_changed" });
  assert.equal((env.rows() as Record<string, { document_id: string }>)[SURFACE]!.document_id, CHAT_DOC);
});

test("a message to the page goes to its document by id through the window's tab, and a page that is gone loses its row", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  const frame = surface_frame_of(SURFACE);
  assert.equal(await env.chat.owns(frame), true);
  assert.equal(await env.chat.owns(surface_frame_of(SURFACE + 1)), false);
  assert.equal(await env.chat.owns(0), false);
  assert.deepEqual(await env.chat.send(frame, { type: "tree_updated" }), { ok: true });
  assert.deepEqual(env.sent, [{ tab_id: 42, document_id: CHAT_DOC, message: { type: "tree_updated" } }]);
  assert.deepEqual(await env.chat.each_frame(), [frame]);
  env.state.send_fails = true;
  await assert.rejects(env.chat.send(frame, { type: "tree_updated" }), /Receiving end/);
  assert.equal(await env.chat.owns(frame), false, "the row went with the failed send");
  assert.deepEqual(env.ended, [[SURFACE]]);
  await assert.rejects(env.chat.send(frame, { type: "tree_updated" }), /no such chatbot page/);
});

test("a failed send does not drop the row of the document that replaced the one it was sent to", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  const frame = surface_frame_of(SURFACE);
  env.state.send_fails = true;
  const failing = env.chat.send(frame, { type: "x" });
  // The navigation lands while the send is in flight.
  const other = "00000060-0000-4000-8000-00000000abcd";
  await env.ask({ type: "read_keymap" }, env.page_sender({ documentId: other }));
  await assert.rejects(failing);
  assert.equal(await env.chat.owns(frame), true);
});

test("a stale failed send of a replaced document does not end the surface of the new one", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  const frame = surface_frame_of(SURFACE);
  env.state.send_fails = true;
  let release: () => void = () => undefined;
  env.state.hold = new Promise<void>((resolve) => (release = resolve));
  const failing = env.chat.send(frame, { type: "x" });
  await env.ask({ type: "read_keymap" }, env.page_sender({ documentId: "00000060-0000-4000-8000-00000000abcd" }));
  release();
  await assert.rejects(failing);
  assert.deepEqual(env.ended, [], "the module's state still holds the live surface");
  assert.equal(await env.chat.owns(frame), true);
});

test("two messages that arrive together raise the notice once", async () => {
  const env = world({ matched: false });
  await Promise.all([env.ask({ type: "load_bundle", name: "vim" }), env.ask({ type: "load_bundle", name: "hints" }), env.ask({ type: "load_bundle", name: "caret" })]);
  assert.deepEqual(env.notices, [NOTICE_WITHOUT_MODULE]);
});

test("a bundle load in a window with no tab is refused, so the page does not hold its keys, and other messages get no answer", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  env.state.tab = undefined;
  const answer = (await env.ask({ type: "load_bundle", name: "vim" })) as { ok: boolean; refusal: { message: string } };
  assert.equal(answer.ok, false);
  assert.match(answer.refusal.message, /shows no tab/);
  assert.equal(await env.ask({ type: "mode_changed" }), undefined);
});

test("a window with no tab to be the context sends nothing", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  env.state.tab = undefined;
  await assert.rejects(env.chat.send(surface_frame_of(SURFACE), { type: "x" }), /shows no tab/);
  assert.equal(env.sent.length, 0);
});

test("a closed window takes its page's row, and the module's state hears of it", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  await env.chat.window_removed(WINDOW + 1);
  assert.equal(await env.chat.owns(surface_frame_of(SURFACE)), true);
  assert.deepEqual(env.ended, []);
  await env.chat.window_removed(WINDOW);
  assert.equal(await env.chat.owns(surface_frame_of(SURFACE)), false);
  assert.deepEqual(env.ended, [[SURFACE]]);
});

test("a started background drops the rows of the one before, and the page is asked again", async () => {
  const env = world();
  await env.ask({ type: "read_keymap" });
  await env.chat.reset();
  assert.equal(env.rows(), undefined);
  await env.ask({ type: "read_keymap" });
  assert.equal(env.calls.filter((call) => call.kind === "chat_page.find").length, 2);
});

test("a load asks the module with the checked bundle name, the retry word, and an answer time past the loader's deadline", async () => {
  const env = world();
  await env.chat.load(CHAT_DOC, "vim", false);
  await env.chat.load(CHAT_DOC, "vim", true);
  assert.deepEqual(env.calls.map((call) => [call.kind, call.args, call.answer_ms]), [
    ["chat_page.load", { document: CHAT_DOC, bundle: "vim" }, 12000],
    ["chat_page.load", { document: CHAT_DOC, bundle: "vim", retry: 1 }, 12000],
  ]);
  await assert.rejects(env.chat.load(CHAT_DOC, "../x", false), /unknown bundle/);
  assert.equal(env.calls.length, 2);
});

test("a load the module refuses, as for a sidebar that closed meanwhile, rejects with the module's words", async () => {
  const env = world();
  const refusing = create_chat_page({ ...({} as ChatPageDeps), session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined } as never, call: async () => ({ ok: false, error: CHAT_PAGE_NOT_THE_CHAT }) } as ChatPageDeps);
  await assert.rejects(refusing.load(CHAT_DOC, "vim", false), /not the AI chatbot/);
  const silent = create_chat_page({ ...({} as ChatPageDeps), session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined } as never, call: async () => ({ ok: false, error: "Needs the browser module", unanswered: true }) } as ChatPageDeps);
  await assert.rejects(silent.load(CHAT_DOC, "vim", false), /did not answer/);
  assert.equal(env.calls.length, 0);
});
