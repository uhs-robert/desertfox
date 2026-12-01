// What the messages of another add-on's page leave in the stores, through the real message handlers and the real stores.
// `local` stands for the disk. Nothing the page or its frames send may be in it, nor reach the native host without its rule for private text.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const OWN = "moz-extension://own/";
const make_area = () => {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async (keys: string | string[] | null) => Object.fromEntries([...values].filter(([key]) => keys === null || [keys].flat().includes(key)).map(([key, value]) => [key, structuredClone(value)])),
    set: async (items: Record<string, unknown>) => Object.entries(items).forEach(([key, value]) => values.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => [keys].flat().forEach((key) => values.delete(key)),
  };
};
const local = make_area();
const session = make_area();
Object.assign(globalThis, { browser: { storage: { local, session, onChanged: { addListener: () => undefined } }, runtime: { getURL: (path: string) => OWN + path, id: "desertfox@test" }, windows: { getAll: async () => [] }, tabs: { query: async () => [] }, contextualIdentities: { query: async () => [] } } });

const { content_handlers } = await import("../../src/background/content_messages.ts");
const { create_cmdline_service } = await import("../../src/background/cmdline_service.ts");
const { create_cmdline_panel, frame_asker_of } = await import("../../src/background/cmdline_panel.ts");
const { is_other_addon_page } = await import("../../src/background/text_origin.ts");
const { browser_macro_recorder } = await import("../../src/background/macro_recorder.ts");
const { browser_register_store } = await import("../../src/background/register_store.ts");
const { create_repeat_memory } = await import("../../src/background/repeat_memory.ts");
const { create_step_recorder } = await import("../../src/background/record_step.ts");
const { create_router } = await import("../../src/background/router.ts");
const { create_external_editor } = await import("../../src/background/external_editor.ts");
const { make_macro_handlers } = await import("../../src/commands/macro.ts");
const { make_repeat_handler } = await import("../../src/commands/command.ts");
const { registry: built_in } = await import("../../src/shared/registry/builtin.ts");
await import("../../src/commands/text.ts");
await import("../../src/commands/open.ts");
const { make_fake } = await import("./fakes.ts");
type Sender = browser.runtime.MessageSender;

const VAULT = "moz-extension://vault/list.html";
const WEB = "https://example.org/";
const SECRET = "made-up entry text";
const from = (url: string, frameId: number, tab_url: string, incognito = false) => ({ url, frameId, tab: { id: 7, windowId: 1, url: tab_url, incognito } }) as unknown as Sender;
const on_vault = from(VAULT, 0, VAULT);

let handlers: ReturnType<typeof content_handlers>;
let cmdline: ReturnType<typeof create_cmdline_service>;
// The page each tab shows now, which a step with no sender of its own goes by.
let tab_url = WEB;
let host_calls: Record<string, unknown>[] = [];
beforeEach(() => {
  local.values.clear();
  session.values.clear();
  cmdline = create_cmdline_service({
    storage: local as never,
    tickets: session as never,
    new_ticket: () => "ticket",
    is_other_addon_page: (address) => is_other_addon_page(address, OWN),
    sources: async () => ({ search_engines: [], containers: [] }),
    container_stores: async () => [],
    page_config: async () => ({}) as never,
    key_text: async () => ({}),
    tab_count: async () => 1,
    frame_exists: async () => true,
  });
  tab_url = WEB;
  host_calls = [];
  clipboard.length = 0;
  handlers = make_handlers({ asker_of: async (sender: Sender) => frame_asker_of(sender), closed: async () => undefined });
});

const clipboard: string[] = [];
const shown_refusals: unknown[] = [];
const make_handlers = (cmdline_panel: unknown, surface_line?: unknown, complete_items?: unknown) => {
  const repeat_memory = create_repeat_memory(session as never);
  const fake = make_fake({ "open.search": { label: "Search", intent: "x", name: "search", params: [{ name: "query", type: "string" }], runs_in: "background", run: () => undefined }, "scroll.lines": { label: "Scroll", intent: "x", runs_in: "background", run: () => undefined } });
  const recorder = { ...fake.deps, repeat_memory, get_command: (id: string) => fake.deps.get_command(id) ?? built_in.get(id) };
  const tab_now = async () => ({ tab_id: 7, window_id: 1, url: tab_url });
  const router = create_router({
    ...recorder,
    active_tab: tab_now,
    get_tab: tab_now,
    record_step: async (steps, outcome, origin) => {
      await create_step_recorder(recorder)(steps, outcome, origin);
      await browser_macro_recorder.record(steps, outcome, origin);
    },
  });
  repeat = make_repeat_handler(() => ({ load: () => repeat_memory.load_request(false), run_batch: (invocations, _ctx, from_addon) => router.run({ invocations, mode: "normal", ...(from_addon && { from_addon }) }) }));
  play_step = (id, text, from_addon) => router.run({ invocations: [{ id, args: { query: text } }], mode: "normal", ...(from_addon && { from_addon: true as const }) });
  const external_editor = create_external_editor({
    session: session as never,
    client: { editor_start: async (body) => (host_calls.push({ ...body }), "job"), editor_collect: () => new Promise(() => undefined) },
    send_done: async () => true,
    save_text: browser_register_store.write,
    toast: async () => undefined,
    tab_exists: async () => true,
    private_window_open: async () => true,
    now: () => 0,
    pause: async () => undefined,
  });
  return content_handlers({
    cmdline, cmdline_panel, surface_line: surface_line ?? { asker_of: async () => undefined }, router, repeat_memory, external_editor, router_deps: { show_refusal: async (_tab_id: unknown, refusal: { message: string }, frame_id: unknown) => void shown_refusals.push([refusal.message, frame_id]) }, complete_items,
    is_own_page: () => false,
    editor_ext_for: async () => undefined,
    get_search_engine_names: async () => [],
    get_config: async () => ({ search_engines: {}, settings: {} }),
    media_discovery: { key_ran: async () => undefined },
    macro_replay: { wait_unless_from: async () => undefined },
    tab_visual: { note_run: () => 1, answered: () => undefined },
  } as never);
};
let repeat: ReturnType<typeof make_repeat_handler>;
let play_step: (id: string, text: string, from_addon?: boolean) => Promise<unknown>;
const CTX = { tab_id: 7, window_id: 1, frame_id: 0, mode: "normal" as const };
const macros = make_macro_handlers({ recorder: browser_macro_recorder, store: browser_register_store, is_private: async () => false, toast: async () => undefined, replay: () => undefined });
// What the pages send while a macro records: typed text (a content step) and a background command.
const type_text = (text: string, sender: Sender, extra = {}) => handlers.record_step.run({ type: "record_step", invocations: [{ id: "text.insert", args: { text } }], outcome: { ok: true }, ...extra } as never, sender as never);
const search = (query: string, sender: Sender, extra = {}) => handlers.run.run({ type: "run", mode: "normal", invocations: [{ id: "open.search", args: { query } }], ...extra } as never, sender as never);
const on_web = from(WEB, 0, WEB);
const record_macro = async (reg: string, work: () => Promise<unknown>) => {
  await macros.record(CTX, { reg });
  await work();
  await macros.stop(CTX);
};
const yank = (name: string, sender = on_vault, text = SECRET) => handlers.register_yank.run({ type: "register_yank", name, text }, sender as never);
const write = (name: string, sender = on_vault, text = SECRET) => handlers.register_write.run({ type: "register_write", name, text }, sender as never);
const read = (name: string, sender = on_vault) => handlers.register_read.run({ type: "register_read", name }, sender as never);
const disk = () => JSON.stringify([...local.values]);
const line_on = async (frame_id: number, url: string) => cmdline.open(await cmdline.issue_ticket(7), 7, frame_id, 1, { url });
const record = (text: string, sender: Sender) => handlers.record_cmdline.run({ type: "record_cmdline", text }, sender as never);

test("a plain yank on the page answers ok and fills no register, and the register keeps what a web page put there", async () => {
  await yank("", from(WEB, 0, WEB), "web text");
  for (const name of ["", '"', "+", "_"]) assert.deepEqual(await yank(name), { ok: true }, name);
  assert.equal(await read('"'), "web text");
  assert.equal(disk().includes(SECRET), false);
  assert.equal(JSON.stringify([...session.values]).includes(SECRET), false);
});

test("a yank, a write and a search of the page are read back on a web page, and reach no disk", async () => {
  await yank("a", on_web, "web text");
  await yank("A");
  assert.equal(await read("a", on_web), `web text${SECRET}`);
  for (const name of ["a", "b", "/", "/:direction"]) {
    assert.deepEqual(await write(name), { ok: true }, name);
    assert.equal(await read(name, on_web), SECRET, name);
  }
  assert.equal((await write('"'))?.ok, false);
  assert.equal(disk().includes(SECRET), false);
  await yank("a", on_web, "newer web text");
  await write("/", on_web, "web search");
  assert.deepEqual([await read("a"), await read("/")], ["newer web text", "web search"]);
});

test("the sender decides: a page that names another address in its message, and a tab that shows a web page by now", async () => {
  await handlers.register_yank.run({ type: "register_yank", name: "", text: SECRET, url: WEB, sender: { url: WEB } } as never, on_vault as never);
  await yank("", from(VAULT, 0, WEB));
  assert.equal(disk().includes(SECRET), false);
  assert.equal(await yank("", from(WEB, 0, VAULT), "web text").then(() => read('"')), "web text", "a web page's yank is kept, whatever its tab shows by now");
});

test("a frame in the page, web or blank, fills no register", async () => {
  for (const url of [WEB, "about:blank"]) {
    await yank("", from(url, 5, VAULT));
    await yank("a", from(url, 5, VAULT));
  }
  assert.equal(disk().includes(SECRET), false);
});

test("a line of the page is no history, in the page's frame and after the tab moved to a web page, and the next line there is", async () => {
  await line_on(9, VAULT);
  await record(`open ${SECRET}`, from(`${OWN}cmdline.html`, 9, VAULT));
  await record(`open ${SECRET} 2`, from(`${OWN}cmdline.html`, 9, WEB));
  await record(`open ${SECRET} 3`, from(`${OWN}cmdline.html`, 8, VAULT));
  assert.equal(disk().includes(SECRET), false);
  await line_on(10, WEB);
  await record("tab.next", from(`${OWN}cmdline.html`, 10, WEB));
  assert.match(disk(), /tab\.next/);
});

test("the module's line over the page has no tab of its own, and is no history, also once its tab shows a web page", async () => {
  const tab = { tab_id: 7, window_id: 1, incognito: false, url: VAULT, index: 0 };
  const panel = create_cmdline_panel({
    session: session as never,
    extension_id: "desertfox@test",
    page_url: `${OWN}cmdline.html`,
    is_other_addon_page: (address) => is_other_addon_page(address, OWN),
    get_tab: async () => tab,
    call: async () => ({ ok: true, value: JSON.stringify({ key: "0f8fad5b-d9cb-469f-a165-70867728950e", typed: "" }) }),
    open_line: (to, frame_id) => line_on(frame_id, to.url!),
  });
  handlers = make_handlers(panel);
  const page = { id: "desertfox@test", url: `${OWN}cmdline.html?panel=0f8fad5b-d9cb-469f-a165-70867728950e` } as unknown as Sender;
  await panel.open(7, `open ${SECRET}`);
  tab.url = WEB;
  await panel.opened(page as never);
  await record(`open ${SECRET}`, page);
  assert.equal(disk().includes(SECRET), false, "the text came from the page the panel was asked for on");
  tab.url = WEB;
  await panel.open(7, `open ${SECRET}`, "normal", true);
  await panel.opened(page as never);
  await record(`open ${SECRET}`, page);
  assert.equal(disk().includes(SECRET), false, "the caller knows the text's page when the tab left it before the panel read the tab");
  await record_macro("m", () => search(SECRET, page, { from_line: true }));
  assert.equal(disk().includes(SECRET), false, "the command of such a line is a step from that page");
  tab.url = WEB;
  await panel.open(7, "");
  tab.url = VAULT;
  await panel.opened(page as never);
  await record(`open ${SECRET}`, page);
  assert.equal(disk().includes(SECRET), false, "the line showed over the page it was claimed on");
  tab.url = WEB;
  await panel.open(7, "");
  await panel.opened(page as never);
  await record("tab.next", page);
  assert.match(disk(), /tab\.next/);
});

test("a private tab of the page keeps nothing on disk, and a private web page keeps its own register", async () => {
  await yank("", from(VAULT, 0, VAULT, true));
  await yank("", from(WEB, 0, WEB, true), "private web text");
  assert.equal(local.values.size, 0);
  assert.equal(await read('"', from(WEB, 0, WEB, true)), "private web text");
});

test("a macro that took any step from the page is whole in memory, plays there on a web page, and a macro of web pages alone is on disk", async () => {
  await browser_register_store.write("a", [{ id: "tab.prev" }], { is_private: false, from_addon: false });
  const before = disk();
  for (const steps of [
    () => type_text(SECRET, on_vault),
    () => search(SECRET, on_vault),
    () => type_text(SECRET, from(WEB, 5, VAULT)),
    () => search(SECRET, from(`${OWN}cmdline.html`, 9, VAULT), { from_line: true }),
  ]) {
    await record_macro("a", async () => {
      await type_text("web", on_web);
      await steps();
      await search("web", on_web);
    });
    assert.equal(disk(), before);
    const macro = await browser_register_store.read_macro("a", false);
    assert.equal(macro?.from_addon, true);
    assert.equal(macro.steps.length, 3);
  }
  await record_macro("a", () => type_text("web", on_web));
  assert.match(disk(), /"text":"web"/);
  assert.deepEqual(await browser_register_store.read_macro("a", false), { steps: [{ id: "text.insert", args: { text: "web" } }], from_addon: false });
});

test("a step appended from the page takes the macro on disk along to memory, and a full recording keeps its mark", async () => {
  await record_macro("a", () => type_text("web", on_web));
  const before = disk();
  await record_macro("A", () => type_text(SECRET, on_vault));
  assert.equal(disk(), before);
  assert.deepEqual((await browser_register_store.read_macro("a", false))?.steps.map((each) => each.args?.["text"]), ["web", SECRET]);
  await record_macro("b", async () => {
    await type_text(SECRET, on_vault);
    const recording = session.values.get("desertfox_macro_recording") as { steps: unknown[] };
    session.values.set("desertfox_macro_recording", { ...recording, steps: Array.from({ length: 1000 }, () => recording.steps[0]) });
    await type_text("web", on_web);
  });
  assert.equal(disk().includes(SECRET), false);
});

test("a step's page is the sender's at the key press: a message that names a web page, and a tab that shows one by now", async () => {
  await record_macro("a", () => type_text(SECRET, on_vault, { url: WEB, from_addon: false, origin: { from_addon: false } }));
  await record_macro("b", () => type_text(SECRET, from(VAULT, 0, WEB)));
  await record_macro("c", () => search(SECRET, from(VAULT, 0, WEB), { from_addon: false }));
  await line_on(9, VAULT);
  await record_macro("d", () => search(SECRET, from(`${OWN}cmdline.html`, 9, WEB), { from_line: true }));
  assert.equal(disk().includes(SECRET), false);
  await record_macro("e", () => type_text("web", on_web, { from_addon: true }));
  assert.match(disk(), /register_e/, "a web page that says it is an add-on's is not one");
});

test("a step with no page to send it counts by the tab it runs in", async () => {
  tab_url = VAULT;
  await record_macro("a", () => play_step("open.search", SECRET));
  assert.equal(disk().includes(SECRET), false);
});

test("a repeat and a play on a web page of steps from the page leave them in memory, also when another macro records them", async () => {
  await type_text(SECRET, on_vault);
  await record_macro("a", () => repeat(CTX, {}));
  assert.equal(disk().includes(SECRET), false);
  assert.equal((await browser_register_store.read_macro("a", false))?.from_addon, true);
  // `.` after a play repeats its last step, which the play ran.
  await play_step("open.search", SECRET, true);
  await record_macro("b", () => repeat(CTX, {}));
  assert.equal(disk().includes(SECRET), false);
  await type_text("web", on_web);
  await record_macro("c", () => repeat(CTX, {}));
  assert.match(disk(), /register_c/);
});

// The stores of the `TextOrigin` rule, and what the native host is asked.
test("sweep: whatever the page sends, its text is in no store on disk and the host keeps it off the disk", async () => {
  const senders = [on_vault, from(WEB, 5, VAULT), from(VAULT, 0, WEB), from(VAULT, 0, VAULT, true), from(`blob:${VAULT}`, 0, `blob:${VAULT}`), from(`view-source:${VAULT}`, 0, `view-source:${VAULT}`)];
  for (const sender of senders) {
    for (const name of ["", '"', "+", "_", "a", "A", "/", "/:direction"]) {
      await yank(name, sender);
      await refused(write(name === "+" ? "_" : name, sender));
    }
    await line_on(9, VAULT);
    await record(`open ${SECRET}`, sender);
    await record(`open ${SECRET}`, from(`${OWN}cmdline.html`, 9, sender.tab!.url!));
    await record_macro("m", async () => {
      await type_text(SECRET, sender);
      await search(SECRET, sender);
      await repeat(CTX, {});
    });
    await handlers.editor_open.run({ type: "editor_open", token: "t", text: SECRET, insert: false, url: WEB } as never, { tab_id: 7, frame_id: 0, sender, tab: sender.tab } as never);
    session.values.delete("desertfox_editor_jobs");
  }
  assert.equal(disk().includes(SECRET), false, disk());
  assert.equal(host_calls.length, senders.length);
  for (const call of host_calls) assert.equal(call["private"], true);
});

const refused = (work: Promise<unknown>) => work.catch(() => undefined);

// A sidebar panel or popup of another add-on has no tab: its sender names the tab its window shows, a negative frame, and chrome's address of the add-on. The frame alone decides, so a bad address changes nothing.
const PANEL = "moz-extension://aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/";
const SURFACE_FRAME = -44;
const surface_senders = [PANEL, WEB].flatMap((url) => [false, true].map((incognito) => from(url, SURFACE_FRAME, WEB, incognito)));

test("sweep: whatever a panel sends over a web tab or a private one, its text is in no store on disk and asks nothing of the host", async () => {
  for (const sender of surface_senders) {
    for (const name of ["", '"', "+", "_", "a", "A", "/", "/:direction"]) {
      await yank(name, sender);
      await refused(write(name === "+" ? "_" : name, sender));
    }
    await record_macro("m", async () => {
      await search(SECRET, sender);
      await search(SECRET, sender, { from_line: true });
      await refused(repeat(CTX, {}));
    });
  }
  assert.equal(disk().includes(SECRET), false, disk());
  assert.deepEqual(host_calls, []);
});

test("a key pressed in a panel goes to no `.` and to no macro that records", async () => {
  for (const sender of surface_senders) {
    const private_reg = sender.tab!.incognito;
    await browser_macro_recorder.start("m", private_reg);
    await search(SECRET, sender);
    await search(SECRET, sender, { from_line: true });
    const { steps } = await browser_macro_recorder.stop(private_reg);
    assert.deepEqual(steps, []);
    assert.equal(JSON.stringify([...session.values]).includes(SECRET), false, "the `.` slot");
  }
});

test("a panel's run reads no line of the tab, reports no key to its media frames and waits for a replay as a page the replay is not in", async () => {
  const calls: unknown[] = [];
  const requests: Record<string, unknown>[] = [];
  const deps = {
    get_config: async () => ({ search_engines: {}, settings: {} }),
    is_own_page: () => false,
    cmdline: { target_of: async () => (calls.push("line target"), 5), opened_on_addon_page: async () => false },
    cmdline_panel: { asker_of: async () => (calls.push("asker"), undefined), closed: async () => undefined },
    media_discovery: { key_ran: async () => void calls.push("media") },
    macro_replay: { wait_unless_from: async (tab_id: unknown) => void calls.push(["replay", tab_id]) },
    tab_visual: { note_run: () => 1, answered: () => undefined },
    router: { run: async (request: Record<string, unknown>) => (requests.push(request), { ok: true }) },
  };
  await content_handlers(deps as never).run.run({ type: "run", mode: "normal", invocations: [{ id: "scroll.lines" }], from_line: true } as never, from(PANEL, SURFACE_FRAME, WEB) as never);
  assert.deepEqual(calls, [["replay", undefined]]);
  assert.deepEqual(requests, [{ invocations: [{ id: "scroll.lines" }], mode: "normal", may_prompt: true, skip_repeat: true, sender_tab_id: 7, is_private: false, window_id: 1, frame_id: SURFACE_FRAME, from_page: true, from_addon: true, from_line: true }]);
});

test("a scan of a panel is keyed by the panel, so a tab switch under it ends no other scan", async () => {
  const keys: string[] = [];
  const scan = content_handlers({ find_scan: { answer: async (_request: unknown, key: string) => void keys.push(key) } } as never).find_scan.run;
  for (const tab_id of [7, 8]) await scan({ type: "find_scan", text: "a", source: "a", flags: "" } as never, { url: PANEL, frameId: SURFACE_FRAME, tab: { id: tab_id } } as never);
  assert.equal(new Set(keys).size, 1);
});

// The real rpc and the real handlers: each message a page can send, as one a panel sends.
test("sweep: every message type with the panel's text in each field leaves nothing on disk, over a web tab and over a private one", async () => {
  const { create_browser_module_rpc } = await import("../../src/background/browser_module_rpc.ts");
  const { dispatch } = await import("../../src/background/message_table.ts");
  const { LOCKED_PAGE_ROUTES } = await import("../../src/shared/browser_module_protocol.ts");
  for (const incognito of [false, true]) {
    const tab = { id: 7, windowId: 1, url: WEB, incognito };
    const rpc = create_browser_module_rpc({
      session: session as never,
      is_on: async () => true,
      addons_on: async () => true,
      own_base: OWN,
      surface_kinds_on: ["sidebar"],
      forget_mode: async () => assert.fail("the tab's mode record"),
      send: async () => ({ ok: false, problem: "no module" }),
      top_document_of: async () => undefined,
      get_tab: async () => tab as never,
      dispatch: dispatch(handlers as never, () => false),
      read_part: {} as never,
    });
    const before = disk();
    for (const type of Object.keys(LOCKED_PAGE_ROUTES)) {
      const message = { type, name: "a", text: SECRET, url: SECRET, key: "a", x: 1, y: 1, token: "t", command_text: SECRET, kind: SECRET, invocations: [{ id: "open.search", args: { query: SECRET } }], mode: "normal", outcome: { ok: true }, source: "a", flags: "", prefix: [], address: SECRET };
      await rpc.handlers.page_call({ tab_id: 7, document_id: 5, message: JSON.stringify(message), addon: 1, surface: 42, surface_kind: 1, surface_private: incognito ? 1 : 0, address: PANEL });
    }
    assert.equal(disk(), before);
    assert.deepEqual(host_calls, []);
    const written = [...session.values].filter(([, value]) => JSON.stringify(value).includes(SECRET)).map(([key]) => key);
    assert.ok(written.every((key) => /register/.test(key)), `only the registers in memory: ${written.join()}`);
    assert.ok(written.length > 0, "the calls reached the handlers");
  }
});

// The line drawn in a panel: a frame with no tab, which the background knows by the document that redeemed the panel's ticket.
const LINE_FRAME = { id: "desertfox@test", url: `${OWN}cmdline.html`, documentId: "line-1" } as unknown as Sender;

test("sweep: a line in a panel leaves its text, its lists, its prompt and the panel's selection in no store on disk, over a web tab and over a private one", async () => {
  const { create_surface_line } = await import("../../src/background/surface_line.ts");
  const { create_complete_items } = await import("../../src/background/complete_items.ts");
  for (const incognito of [false, true]) {
    const surface_line = create_surface_line({
      session: session as never,
      extension_id: "desertfox@test",
      page_url: `${OWN}cmdline.html`,
      new_ticket: () => `ticket-${incognito}`,
      live_surface: async () => ({ document_id: 5, window_id: 1 }),
      active_tab: async () => ({ tab_id: 7, window_id: 1, incognito, url: WEB }),
      line_data: async () => ({}) as never,
    });
    const line_frames_asked: unknown[] = [];
    const marks_asked: unknown[] = [];
    const complete_items = create_complete_items({
      is_opener: async (_tab_id: number, frame_id: number) => surface_line.is_opener(frame_id),
      line_frame_url: async (tab_id: number) => void line_frames_asked.push(tab_id),
      page_of: async () => ({ url: WEB }),
      marks: async (url: unknown, is_private: unknown) => (marks_asked.push([url, is_private]), []),
    } as never);
    handlers = make_handlers({ asker_of: async (sender: Sender) => frame_asker_of(sender), closed: async () => undefined }, surface_line, complete_items);
    const panel = from(PANEL, SURFACE_FRAME, WEB, incognito);
    const ticket = await handlers.issue_cmdline_ticket.run({ type: "issue_cmdline_ticket" } as never, panel as never);
    assert.ok(await handlers.open_cmdline.run({ type: "open_cmdline", ticket, mode: "normal" } as never, LINE_FRAME as never), "the line opens");
    await record(`open ${SECRET}`, LINE_FRAME);
    assert.ok(await handlers.complete_items.run({ type: "complete_items", kind: "marks" } as never, LINE_FRAME as never));
    assert.equal(await handlers.complete_items.run({ type: "complete_items", kind: "marks" } as never, { ...(LINE_FRAME as object), documentId: "copy" } as never), undefined, "a copy of the line page");
    assert.deepEqual([line_frames_asked, marks_asked], [[], [[WEB, incognito]]], "the marks of the tab's page, and no frame of the tab");
    await record_macro("m", async () => {
      await search(SECRET, panel, { from_line: true });
      await refused(search(SECRET, LINE_FRAME, { from_line: true }));
      await search(SECRET, LINE_FRAME);
      // A key that asks for a value with the panel's selection, and one that runs with it.
      await handlers.run.run({ type: "run", mode: "normal", invocations: [{ id: "open.search", prompt: { param: "query", prefill: { from: "selection" } } }] } as never, panel as never);
      await handlers.run.run({ type: "run", mode: "normal", invocations: [{ id: "open.search", args: { query: { from: "selection" } } }] } as never, panel as never);
    });
    // `chosen text` is what the panel's selection reads.
    assert.doesNotMatch(disk() + JSON.stringify([...session.values]), new RegExp(`${SECRET}|chosen text`));
    assert.deepEqual(host_calls, []);
    local.values.clear();
    session.values.clear();
  }
});

test("a line page of no panel keeps its text out of the history, and a web page's line fills it", async () => {
  await record(`open ${SECRET}`, LINE_FRAME);
  assert.equal(disk().includes(SECRET), false);
  await line_on(10, WEB);
  await record("tab.next", from(`${OWN}cmdline.html`, 10, WEB));
  assert.match(disk(), /tab\.next/);
});

test("a site search that the tab's site does not fit says in a panel only that it did not run, and on a tab page which search it is", async () => {
  const steps = [{ id: "open.search", args: { engine: "x", query: "a" }, site_search: { letter: "i", engines: ["x"] } }];
  for (const [sender, message] of [[from(PANEL, SURFACE_FRAME, WEB), "Search did not run"], [on_vault, "No i search for this site"]] as const) {
    shown_refusals.length = 0;
    const answer = await handlers.run.run({ type: "run", mode: "normal", invocations: steps } as never, sender as never);
    assert.deepEqual(answer, { ok: false, refusal: { id: "open.search", message } });
    assert.deepEqual(shown_refusals, [[message, sender.frameId]]);
  }
});
