import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BROWSER_MODULE_PROTOCOL_VERSION, MEDIA_APPLY_NOT_MINE, MODULE_MEDIA_ACTIONS, MODULE_MEDIA_VALUES, NOTICE_MIN_GAP_MS } from "../../src/shared/browser_module_protocol.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY } from "../../src/shared/config/storage_keys.ts";
import { create_firefox, key_event, source_of } from "./fake_firefox.ts";

const FILE = "desertfox-media.js";
const PREFIX = "desertfox-browser-module:media-";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const turns = async (count = 5) => {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => setImmediate(resolve));
};

type Core = { run_command(id: string, args: Record<string, unknown>, context: Record<string, unknown>): boolean | Promise<unknown> };
type Sent = { browser: unknown; name: string; data: Record<string, unknown> };

function world({ enabled = true } = {}) {
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE) } });
  firefox.start_extension();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled, keys: [], tabs: {} });
  const window = firefox.make_window();
  const a = window.add_tab();
  const b = window.add_tab();
  window.load();
  for (const tab of [a.tab, b.tab]) Object.assign(tab, { closing: false });
  const services = firefox.Services as Record<string, unknown>;
  const wm = services.wm as { getEnumerator(type: string | null): unknown[] };
  services.wm = { getEnumerator: (type: string | null) => (type === "navigator:browser" ? [window.win] : wm.getEnumerator(type)) };
  window.select(a.tab);
  const core = firefox.Services.desertfox_browser_module as Core;
  const key = (args: Record<string, unknown>, tab = a) => core.run_command("media.act", args, { window: window.win, browser: tab.browser, tab: tab.tab });
  const asked = () => (firefox.sent_to_frames as Sent[]).filter((each) => each.name === PREFIX + "act");
  const answer = (sent: Sent, fields: Record<string, unknown>, browser = sent.browser) => firefox.emit_message(PREFIX + "done", browser, { req: sent.data.req, inner: sent.data.inner, ...fields });
  const notices = () => ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { kind?: string; args?: Record<string, unknown> }[]).filter((each) => each.kind === "notice.show").map((each) => plain(each.args));
  let next_id = 0;
  async function apply(args: Record<string, unknown>, reply?: (sent: Sent) => void) {
    const id = `r${next_id++}`;
    firefox.extension_writes(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, [{ v: 1, id, kind: "media.apply", args, sent_at: Date.now() }]);
    await turns();
    const sent = asked().at(-1);
    if (reply && sent) reply(sent);
    await turns();
    const found = ((firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY) ?? []) as { reply_to?: string }[]).find((each) => each.reply_to === id);
    assert.ok(found, "no reply");
    const { ok, error, value } = plain(found) as { ok: boolean; error?: string; value?: string };
    return { ok, ...(error === undefined ? {} : { error }), ...(value === undefined ? {} : { value }) };
  }
  const ids = { a: (window.win as unknown as { ChromeUtils: { importESModule(url: string): { ExtensionParent: { apiManager: { global: { tabTracker: { getId(tab: unknown): number } } } } } } }).ChromeUtils.importESModule("x").ExtensionParent.apiManager.global.tabTracker.getId(a.tab) };
  return { firefox, window, a, b, ids, key, asked, answer, notices, apply };
}

type World = ReturnType<typeof world>;

test("a media start that throws turns media off alone: the hello lists media as off and the tab keys still run", () => {
  const off_of = (firefox: ReturnType<typeof create_firefox>) => (plain(firefox.hello()) as { off?: string[] }).off ?? [];
  assert.equal(off_of(world().firefox).includes("media"), false, "a media start that works");
  const firefox = create_firefox({ extra_files: { [FILE]: source_of(FILE).replace(/function define\((core\d*)\) \{/, 'function define($1) {\n    throw new Error("broken");') } });
  firefox.start_extension();
  const window = firefox.make_window();
  window.load();
  const { browser } = window.add_tab();
  firefox.write_state({ v: BROWSER_MODULE_PROTOCOL_VERSION, enabled: true, keys: [{ key: "J", id: "tab.next", args: {} }], tabs: {} });
  assert.ok(firefox.errors.some((line) => line.includes("the media feature is off for this session: Error: broken")));
  assert.equal(off_of(firefox).includes("media"), true);
  assert.equal((firefox.Services.desertfox_browser_module as { status(): { active: boolean } }).status().active, true, "the module stays on");
  window.press(key_event("J", { target: browser, originalTarget: browser }));
  assert.deepEqual(window.tab_moves, [1]);
});
const shown_state = { rate: 1, volume: 1, muted: false, position: 3, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" };

test("the copies of the protocol's media lists and notice gap match it", () => {
  const source = source_of("sources/media.js");
  const list = (name: string) => plain(vm.runInNewContext(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(source)![1]!));
  assert.deepEqual(list("MODULE_MEDIA_ACTIONS"), MODULE_MEDIA_ACTIONS);
  assert.deepEqual(list("MODULE_MEDIA_VALUES"), MODULE_MEDIA_VALUES);
  assert.equal(Number(/const NOTICE_MIN_GAP_MS = (\d+);/.exec(source)![1]), NOTICE_MIN_GAP_MS);
});

test("a media key asks the selected tab's frame script, as user input, and shows what the frame script did", async () => {
  const { key, asked, answer, notices } = world();
  assert.equal(typeof (key({ action: "play_pause" }) as Promise<unknown>).then, "function", "the run gives the promise of the act, so a replay waits for it");
  const [sent] = asked();
  assert.ok(sent);
  assert.deepEqual(plain(sent.data), { req: sent.data.req, inner: 10, action: "play_pause", gesture: true, reader_only: false });
  answer(sent, { result: { acted: 2, state: shown_state } });
  await turns();
  assert.deepEqual(notices(), [{ tab_id: 1, notice: "media_playing", n: 2 }]);
});

test("each action says its own notice from the numbers alone", async () => {
  const cases: [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>][] = [
    [{ action: "speed", value: "up", times: 1 }, { ...shown_state, rate: 1.05 }, { notice: "media_speed", n: 105 }],
    [{ action: "volume", value: "down", times: 1 }, { ...shown_state, volume: 0.35, muted: true }, { notice: "media_volume_muted", n: 35 }],
    [{ action: "seek", value: "up", times: 1 }, { ...shown_state, position: 65.7 }, { notice: "media_seek", n: 65 }],
    [{ action: "pip" }, { ...shown_state, pip: true }, { notice: "media_pip_on" }],
    [{ action: "fullscreen" }, shown_state, { notice: "media_fullscreen_off" }],
  ];
  for (const [args, state, notice] of cases) {
    const { key, asked, answer, notices } = world();
    key(args);
    answer(asked()[0]!, { result: { acted: 1, state } });
    await turns();
    assert.deepEqual(notices(), [{ tab_id: 1, ...notice }], String(args.action));
  }
});

test("a skip asks no frame script and says no page here has a next video", async () => {
  const { key, asked, notices } = world();
  key({ action: "skip", value: "previous" });
  await turns();
  assert.deepEqual(asked(), []);
  assert.deepEqual(notices(), [{ tab_id: 1, notice: "media_no_previous" }]);
});

test("a key for a tab that is not selected, or while the module may not act, asks nothing", async () => {
  const off = world({ enabled: false });
  off.key({ action: "play_pause" });
  const other = world();
  other.key({ action: "play_pause" }, other.b);
  await turns();
  assert.deepEqual([...off.asked(), ...other.asked()], []);
});

test("a number past its cap is clamped, so a real change is not told as a refusal", async () => {
  const { key, asked, answer, notices } = world();
  key({ action: "speed", value: "up", times: 1 });
  answer(asked()[0]!, { result: { acted: 1, state: { ...shown_state, rate: 1e9 } } });
  await turns();
  assert.deepEqual(notices(), [{ tab_id: 1, notice: "media_speed", n: 1600 }]);
});

test("a count on a media key with no step word is refused as the web page refuses it, and asks nothing", async () => {
  const { key, asked, notices } = world();
  key({ action: "pip", times: 2 });
  await turns();
  assert.equal(asked().length, 0);
  assert.deepEqual(notices(), [{ tab_id: 1, notice: "media_count_refused" }]);
});

test("a one-shot percent seek with no count is refused and asks nothing, and with a count it asks", async () => {
  const { key, asked, notices } = world();
  key({ action: "seek", value: "percent" });
  await turns();
  assert.equal(asked().length, 0);
  assert.deepEqual(notices(), [{ tab_id: 1, notice: "media_count_refused" }]);
  key({ action: "seek", value: "percent", times: 50 });
  await turns();
  assert.equal(asked().length, 1);
});

test("a reply from another browser or document, or of a shape the frame script never sends, is no answer", async () => {
  const forged: ((each: World, sent: Sent) => void)[] = [
    (each, sent) => each.answer(sent, { result: { acted: 1, state: shown_state } }, each.b.browser),
    (each, sent) => each.answer(sent, { inner: 11, result: { acted: 1, state: shown_state } }),
    (each, sent) => each.answer(sent, { result: { acted: 1, state: { ...shown_state, rate: Number.POSITIVE_INFINITY } } }),
    (each, sent) => each.answer(sent, { result: { acted: 1, state: { ...shown_state, volume: -1 } } }),
    (each, sent) => each.answer(sent, { result: { acted: 1, state: { ...shown_state, position: Number.NaN } } }),
    (each, sent) => each.answer(sent, { result: { acted: 1, state: { ...shown_state, paused: "no" } } }),
    (each, sent) => each.answer(sent, { result: { acted: 1e6, state: shown_state } }),
    (each, sent) => each.answer(sent, { result: { acted: 1.5, state: shown_state } }),
    (each, sent) => each.answer(sent, { result: "Playing" }),
  ];
  for (const [index, forge] of forged.entries()) {
    const each = world();
    each.key({ action: "speed", value: "up", times: 1 });
    forge(each, each.asked()[0]!);
    // The wait runs out on the forged reply, so the key says the player refused.
    each.firefox.run_timers();
    await turns();
    assert.deepEqual(each.notices(), [{ tab_id: 1, notice: "media_failed" }], `forged reply ${index}`);
  }
});

test("only the fixed fields of a reply cross, and an error name off the list is a plain failure", async () => {
  const each = world();
  each.key({ action: "play_pause" });
  each.answer(each.asked()[0]!, { result: { acted: 0, error_name: "NotAllowedError", error_message: "page words" } });
  await turns();
  const later = world();
  later.key({ action: "play_pause" });
  later.answer(later.asked()[0]!, { result: { acted: 0, error_name: "<b>page words</b>" } });
  await turns();
  assert.deepEqual([...each.notices(), ...later.notices()], [{ tab_id: 1, notice: "media_play_blocked" }, { tab_id: 1, notice: "media_failed" }]);
  assert.ok(!JSON.stringify(each.firefox.read_holder(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY)).includes("page words"));
});

test("Reader View's request acts only on Reader View or a restricted host, and counts as user input only when the extension says the user typed it", async () => {
  const each = world();
  Object.assign(each.a.browser, { currentURI: { spec: "https://example.com/" } });
  assert.deepEqual(await each.apply({ tab_id: each.ids.a, action: "play_pause", gesture: 1 }), { ok: false, error: MEDIA_APPLY_NOT_MINE }, "a page the module has no media on is left to the extension's own path");
  assert.deepEqual(each.asked(), []);
  Object.assign(each.a.browser, { currentURI: { spec: "about:reader?url=https%3A%2F%2Fexample.com%2F" } });
  const typed = await each.apply({ tab_id: each.ids.a, action: "play_pause", gesture: 1 }, (sent) => each.answer(sent, { result: { acted: 1, state: { ...shown_state, paused: true } } }));
  assert.deepEqual(typed, { ok: true, value: JSON.stringify({ notice: "media_paused", n: 1 }) });
  assert.equal(each.asked().at(-1)!.data.gesture, true);
  assert.equal(each.asked().at(-1)!.data.reader_only, true);
  await each.apply({ tab_id: each.ids.a, action: "play_pause" }, (sent) => each.answer(sent, { result: { acted: 0 } }));
  assert.equal(each.asked().at(-1)!.data.gesture, false);
  each.window.select(each.b.tab);
  assert.deepEqual(await each.apply({ tab_id: each.ids.a, action: "play_pause", gesture: 1 }), { ok: false, error: "The tab that asked is no longer selected" });
});

test("enter in Reader View only asks whether the article holds a video and starts no module mode", async () => {
  const each = world();
  Object.assign(each.a.browser, { currentURI: { spec: "about:reader?url=https%3A%2F%2Fexample.com%2F" } });
  const found = await each.apply({ tab_id: each.ids.a, action: "enter" }, (sent) => each.answer(sent, { result: { acted: 1 } }));
  assert.deepEqual(found, { ok: true, value: JSON.stringify({ notice: "media_mode_on" }) });
  assert.equal(each.asked().at(-1)!.data.action, "enter");
  assert.equal(each.asked().at(-1)!.data.reader_only, true);
  assert.equal(each.a.browser.getAttribute("desertfox-module-media"), null);
  const none = await each.apply({ tab_id: each.ids.a, action: "enter" }, (sent) => each.answer(sent, { result: { acted: 0 } }));
  assert.deepEqual(none, { ok: true, value: JSON.stringify({ notice: "media_no_video" }) });
});

test("the info line in Reader View answers the numbers of the first player and the count of players", async () => {
  const each = world();
  Object.assign(each.a.browser, { currentURI: { spec: "about:reader?url=https%3A%2F%2Fexample.com%2F" } });
  const info = await each.apply({ tab_id: each.ids.a, action: "info" }, (sent) => each.answer(sent, { result: { acted: 2, state: { ...shown_state, rate: 1.5, volume: 0.35, muted: true, paused: true, duration: 61.7 } } }));
  assert.deepEqual(info, { ok: true, value: JSON.stringify({ notice: "media_info", n: 3, ns: [61, 150, 35, 5, 2] }) });
  assert.ok(info.value!.length <= 128);
});

// ---- The frame script, run from the data: URL the core loads.

type Player = Record<string, unknown> & { paused: boolean };
function video(patch: Record<string, unknown> = {}): Player {
  const player: Player = {
    localName: "video",
    paused: true,
    ended: false,
    loop: false,
    muted: false,
    volume: 1,
    playbackRate: 1,
    currentTime: 0,
    duration: 30,
    checkVisibility: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 300 }),
    pause() {
      player.paused = true;
    },
    ...patch,
  };
  return player;
}

function frame_child(firefox: World["firefox"], players: Player[], { system = false, address = "https://support.mozilla.org/kb/video" } = {}) {
  const url = firefox.frame_scripts.find((each) => decodeURIComponent(each).includes(PREFIX));
  assert.ok(url, "the media feature loads its frame script as text");
  const listeners = new Map<string, (message: { data: unknown }) => Promise<void>>();
  const sent: { name: string; data: Record<string, unknown> }[] = [];
  // Each mark of user input: when it began and whether it ended, against the calls made under it.
  const marks: { ended: boolean }[] = [];
  const log: string[] = [];
  const document = { nodePrincipal: { isSystemPrincipal: system }, documentURI: address, querySelectorAll: () => players, pictureInPictureElement: null, fullscreenElement: null };
  const content = {
    document,
    innerWidth: 800,
    innerHeight: 600,
    windowGlobalChild: { innerWindowId: 10 },
    windowUtils: {
      setHandlingUserInput(on: boolean) {
        const mark = { ended: false };
        marks.push(mark);
        log.push(`input ${on}`);
        return { destruct: () => ((mark.ended = true), log.push("input end")) };
      },
    },
  };
  const context = vm.createContext({
    content,
    Services: { prefs: { getBoolPref: () => true } },
    ChromeUtils: { importESModule: () => ({ setTimeout: (run: () => void) => setTimeout(run, 0), clearTimeout }) },
    addMessageListener: (name: string, listener: (message: { data: unknown }) => Promise<void>) => listeners.set(name, listener),
    sendAsyncMessage: (name: string, data: Record<string, unknown>) => sent.push({ name, data: plain(data) }),
  });
  vm.runInContext(decodeURIComponent(url.slice(url.indexOf(",") + 1)), context);
  const ask = async (data: Record<string, unknown>) => {
    await listeners.get(PREFIX + "act")!({ data: { req: 1, inner: 10, ...data } });
    return sent.at(-1)?.data;
  };
  return { ask, marks, log, sent };
}

test("the frame script plays under a mark of user input that ends before the play's promise is awaited", async () => {
  const { firefox } = world();
  const player = video();
  const with_player = frame_child(firefox, [player]);
  const log = with_player.log;
  player.play = () => {
    log.push(`play while ${with_player.marks.every((mark) => !mark.ended) ? "marked" : "unmarked"}`);
    player.paused = false;
    return Promise.resolve().then(() => void log.push("play settled"));
  };
  const reply = await with_player.ask({ action: "play_pause", gesture: true, reader_only: false });
  assert.deepEqual(log, ["input true", "play while marked", "input end", "play settled"]);
  assert.deepEqual(reply, { req: 1, inner: 10, result: { acted: 1, state: { rate: 1, volume: 1, muted: false, position: 0, duration: 30, paused: false, pip: false, fullscreen: false, loop: false, captions: "none" } } });
});

test("the mark of user input ends when the play throws, and never starts without the gesture or for another action", async () => {
  const { firefox } = world();
  const player = video({ play: () => {
    throw new Error("broken");
  } });
  const child = frame_child(firefox, [player]);
  const reply = await child.ask({ action: "play_pause", gesture: true });
  assert.deepEqual(child.log, ["input true", "input end"]);
  assert.deepEqual(reply, { req: 1, inner: 10, error: "changed" });
  const refused = frame_child(firefox, [video({ play: () => Promise.reject(Object.assign(new Error("page words"), { name: "NotAllowedError" })) })]);
  const blocked = await refused.ask({ action: "play_pause", gesture: true });
  assert.deepEqual(blocked, { req: 1, inner: 10, result: { acted: 0, error_name: "NotAllowedError" } }, "an error message is never sent");
  const quiet = frame_child(firefox, [video({ play: () => Promise.resolve() })]);
  await quiet.ask({ action: "play_pause", gesture: false });
  await quiet.ask({ action: "speed", value: "up", times: 1, gesture: true });
  assert.deepEqual(quiet.log, []);
});

test("the frame script acts on no page of Firefox's own, and on Reader View's request only in Reader View", async () => {
  const { firefox } = world();
  const system = frame_child(firefox, [video()], { system: true });
  assert.deepEqual(await system.ask({ action: "speed", value: "up", times: 1 }), { req: 1, inner: 10, error: "not_here" });
  const web = frame_child(firefox, [video()]);
  assert.deepEqual(await web.ask({ action: "speed", value: "up", times: 1, reader_only: true }), { req: 1, inner: 10, error: "not_here" });
  const reader = frame_child(firefox, [video()], { address: "about:reader?url=https%3A%2F%2Fexample.com%2F" });
  const reply = await reader.ask({ action: "speed", value: "up", times: 1, reader_only: true });
  assert.equal((reply!.result as { state: { rate: number } }).state.rate, 1.05);
});

test("the frame script refuses an action or value off its list, a stale document, and says so when no media is there", async () => {
  const { firefox } = world();
  const child = frame_child(firefox, [video()]);
  assert.deepEqual(await child.ask({ action: "skip" }), { req: 1, inner: 10, error: "changed" });
  assert.deepEqual(await child.ask({ action: "seek", value: "+30" }), { req: 1, inner: 10, error: "changed" });
  assert.deepEqual(await child.ask({ action: "seek", value: "up", inner: 9 }), { req: 1, inner: 9, error: "changed" });
  const empty = frame_child(firefox, []);
  assert.deepEqual(await empty.ask({ action: "play_pause", gesture: true }), { req: 1, inner: 10, result: { acted: 0 } });
  assert.deepEqual(empty.log, []);
});
