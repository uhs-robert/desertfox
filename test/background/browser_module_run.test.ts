import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_browser_module } from "../../src/background/browser_module.ts";
import { create_module_run, create_tab_range_run, with_address_bar } from "../../src/background/browser_module_run.ts";
import { create_range_line } from "../../src/background/cmdline_panel.ts";
import { create_router } from "../../src/background/router.ts";
import { make_tab_visual_handler } from "../../src/background/tab_visual.ts";
import type { RangeRecord, VisualAction } from "../../src/background/tab_visual.ts";
import { compile_config } from "../../src/background/compile.ts";
import { DEFAULT_SITE_ROWS } from "../../src/background/default_site_rows.ts";
import type { RouteRequest } from "../../src/background/router.ts";
import { BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY, BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, EXTENSION_TO_MODULE_KINDS, MAX_KEY_ROWS, validate_message } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleState } from "../../src/shared/browser_module_protocol.ts";
import { address_trees_of_keymap, locked_page_command_ids } from "../../src/shared/browser_module_scope.ts";
import { empty_config } from "../../src/shared/config/config_load.ts";
import type { BoundInvocation } from "../../src/shared/invocation.ts";
import type { KeymapConfig } from "../../src/shared/keymap.ts";
import { DEFAULT_KEYMAP } from "../../src/shared/keys/default_keymap.ts";
import type { Refusal, RunResponse } from "../../src/shared/messages/index.ts";
import { COMPILED_KEYMAP_STORAGE_KEY } from "../../src/shared/prefix_tree.ts";
import type { CompiledKeymap } from "../../src/shared/prefix_tree.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { check_args } from "../../src/shared/registry/check_args.ts";

const locked_commands = locked_page_command_ids(registry.list());
const real_check = (id: string, args: Record<string, unknown> | undefined) => {
  const command = registry.get(id);
  const checked = command && check_args(command, args);
  return checked?.ok ? checked.args : undefined;
};
const compiled = (keymap: KeymapConfig = {}): CompiledKeymap => compile_config({ config: { ...empty_config(), keymap }, default_keymap: DEFAULT_KEYMAP, default_site_rows: DEFAULT_SITE_ROWS, get_command: (id) => registry.get(id), enum_sources: {} }).compiled;
const DEFAULT = compiled();

function run_setup(answer: RunResponse = { ok: true }) {
  const runs: RouteRequest[] = [];
  const shown: Refusal[] = [];
  const state = { recording: new Set<boolean>(), keymap: DEFAULT as CompiledKeymap | undefined, url: undefined as string | undefined, pages_on: false, incognito: false, tab_id: 7 };
  const lines: string[] = [];
  // The number of runs before each take of the module's held keys.
  const takes: number[] = [];
  const run = create_module_run({
    read_keymap: async () => state.keymap,
    locked_commands,
    recording_in: async (incognito) => state.recording.has(incognito),
    run: async (request) => (runs.push(request), answer),
    show_refusal: async (_tab, refusal) => void shown.push(refusal),
    open_line: async (text) => void lines.push(text),
    active_url: async () => state.url,
    active_page: async () => ({ tab_id: state.tab_id, url: state.url, incognito: state.incognito }),
    published_address_trees: async () => address_trees_of_keymap(state.keymap, locked_commands, real_check),
    pages_on: async () => state.pages_on,
    take_held: async () => void takes.push(runs.length),
  });
  return { run, runs, shown, state, lines, takes };
}

test("a run request runs its binding in the active tab, in normal mode, with the count", async () => {
  const { run, runs, shown } = run_setup();
  await run({ keys: "x x", count: 3 });
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], { invocations: [{ id: "tab.close", args: { side: "none", count: 1 }, count: 3 }], mode: "normal", may_prompt: true, sender_tab_id: 7 });
  // The tab the background found active carries the binding, never one the module names.
  assert.equal(runs[0]!.sender_tab_id, 7);
  await run({ keys: "H", count: 0 });
  assert.deepEqual(runs[1]!.invocations, [{ id: "page.back", args: {} }]);
  assert.deepEqual(shown, []);
});

test("a run with the repeat flag reaches the router as a held key's repeat, and one without does not", async () => {
  const { run, runs } = run_setup();
  await run({ keys: "H", count: 0 });
  await run({ keys: "H", count: 0, repeat: 1 });
  assert.equal(runs[0]!.repeat, undefined);
  assert.equal(runs[1]!.repeat, true);
});

test("a prompt or find key takes the module's held keys before it runs, so the page's line gets the focus, and a plain key does not", async () => {
  const { run, runs, takes } = run_setup();
  await run({ keys: "o", count: 0 });
  await run({ keys: "/", count: 0 });
  assert.deepEqual(takes, [0, 1]);
  await run({ keys: "x x", count: 0 });
  assert.deepEqual([takes, runs.length], [[0, 1], 3]);
});

test("a hint key says why hints do not run: the setting on the PDF viewer, Reader View, view-source:, the JSON viewer and a blob: page, and the page anywhere else", async () => {
  const { run, runs, shown, state } = run_setup();
  const said = async (url: string | undefined, pages_on: boolean) => {
    Object.assign(state, { url, pages_on });
    await assert.rejects(run({ keys: "f", count: 0 }));
    return shown.at(-1)?.message;
  };
  for (const url of ["https://example.org/paper.pdf", "file:///tmp/paper.pdf", "about:reader?url=https%3A%2F%2Fexample.org%2F", "view-source:https://example.org/", "view-source:file:///tmp/a.html", "https://example.org/data.json", "blob:https://example.org/0b3c"]) assert.equal(await said(url, false), "Hints here need :set browser_module_pages true", url);
  for (const url of ["about:preferences", "about:addons", "view-source:moz-extension://abc/x.json", "view-source:about:preferences", "view-source:data:text/html,x", "blob:null/0b3c", "blob:moz-extension://abc/0b3c", undefined]) assert.equal(await said(url, false), "Hints do not run on this page", String(url));
  for (const url of ["about:privatebrowsing", "about:home", "about:newtab", "about:home?x=1"]) assert.equal(await said(url, false), "The browser module cannot label this page yet", url);
  assert.equal(await said("about:homepage", false), "Hints do not run on this page", "a name that only starts like a start page");
  assert.equal(await said("about:reader?url=x", true), "Hints do not run on this page", "the setting is on already");
  assert.equal(await said("about:preferences", false), "Hints do not run on this page");
  await assert.rejects(run({ keys: "i", count: 0 }));
  assert.equal(shown.at(-1)?.message, "i needs a page DesertFox runs on", "a key that starts no hints keeps its reason");
  assert.deepEqual(runs, []);
});

test("a prompt key reaches the router with its prompt, and the router opens the address bar", async () => {
  const { run, runs } = run_setup();
  await run({ keys: "o", count: 0 });
  assert.equal(runs[0]!.invocations[0]!.id, "open.url");
  assert.ok(runs[0]!.invocations[0]!.prompt);
});

test("a forged key and a page key never reach the router, and the user sees why", async () => {
  const { run, runs, shown } = run_setup();
  await assert.rejects(run({ keys: "Q Q Q", count: 0 }), /not a key/);
  await assert.rejects(run({ keys: "i", count: 0 }), /needs a page/);
  assert.equal(runs.length, 0);
  assert.equal(shown.length, 2);
  assert.ok(shown.every((refusal) => refusal.id === "browser_module.run"));
});

test("a count over the limit reaches the router, which refuses it before the command runs and tells the user", async () => {
  const shown: { tab_id: number | undefined; refusal: Refusal }[] = [];
  const ran: string[] = [];
  const get_command = (id: string) => {
    const command = registry.get(id);
    return command && { ...command, run: () => void ran.push(id) };
  };
  // A locked tab: no content script, so the refusal becomes a notification in `show_refusal`.
  const router = create_router({
    get_command,
    is_disabled: async () => false,
    active_tab: async () => ({ tab_id: 9, window_id: 1, url: "about:preferences" }),
    is_other_addon_page: () => false,
    get_tab: async () => undefined,
    show_refusal: async (tab_id: number | undefined, refusal: Refusal) => void shown.push({ tab_id, refusal }),
    repeat_memory: { save: async () => undefined },
  } as never);
  const run = create_module_run({ read_keymap: async () => DEFAULT, locked_commands, run: router.run, show_refusal: async () => assert.fail("the handler showed its own refusal"), open_line: async () => assert.fail("no line opens"), active_url: async () => undefined, pages_on: async () => false });
  await assert.rejects(run({ keys: "x x", count: 21 }), /over the limit of 20/);
  assert.deepEqual(ran, []);
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.tab_id, 9);
  assert.match(shown[0]!.refusal.message, /A count of 21 is over the limit of 20 for tab.close/);
});

test("junk keys and a bad count are refused without a notification", async () => {
  const { run, runs, shown } = run_setup();
  for (const args of [{ keys: "", count: 0 }, { keys: "x\u0007x", count: 0 }, { keys: "x x", count: -2 }, { keys: "x x", count: 10_000_000 }]) await assert.rejects(run(args), JSON.stringify(args));
  assert.equal(runs.length, 0);
  assert.deepEqual(shown, []);
});

test("a stale tree: keys the module still holds after a remap are matched against the new keymap", async () => {
  const { run, runs, state } = run_setup();
  state.keymap = compiled({ normal: { xx: null, J: { id: "tab.close" } } });
  await assert.rejects(run({ keys: "x x", count: 0 }), /not a key/);
  // J was the module's native tab.next. Now it closes the tab, and the background runs that.
  await run({ keys: "J", count: 0 });
  assert.deepEqual(runs.map((request) => request.invocations[0]!.id), ["tab.close"]);
  state.keymap = undefined;
  await assert.rejects(run({ keys: "J", count: 0 }), /no keymap/);
});

test("the router's refusal fails the request, so the module's reply says the keys did not run", async () => {
  const { run } = run_setup({ ok: false, refusal: { id: "tab.close", message: "no tab" } });
  await assert.rejects(run({ keys: "x x", count: 0 }), /no tab/);
});

function channel_setup(options: { keymap?: CompiledKeymap; disabled?: boolean; with_scope?: boolean } = {}) {
  const data = new Map<string, unknown>();
  const config = { on: true, disabled: options.disabled ?? false, keymap: options.keymap ?? DEFAULT, now: 50_000 };
  const timers: (() => void)[] = [];
  const handled: unknown[] = [];
  const session = {
    get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
    set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
    remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
  };
  const module = create_browser_module({
    session: session as never,
    is_on: async () => config.on,
    read_disabled: async () => config.disabled,
    read_keymap: async () => config.keymap,
    read_tab_records: async () => ({}),
    check_args: real_check,
    ...(options.with_scope === false ? {} : { locked_commands }),
    handlers: { run: async (args) => void handled.push(args) },
    now: () => config.now,
    later: (run) => void timers.push(run),
  });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState | undefined;
  const flush = async () => {
    for (let turn = 0; turn < 3; turn++) await module.tab_changed("0", undefined);
  };
  return { data, config, module, state, flush, handled };
}

test("the state carries the tree beside the single keys, and an older writer's state has none", async () => {
  const { module, state } = channel_setup();
  await module.sync();
  assert.ok(state()!.tree, "the tree is written");
  assert.equal(state()!.tree!.children["J"] !== undefined, true);
  assert.ok(state()!.keys.some((row) => row.key === "J"), "the single keys stay for an older module");
  const without = channel_setup({ with_scope: false });
  await without.module.sync();
  assert.equal(without.state()!.tree, undefined);
});

test("the tree is rewritten on a keymap change and gone with the switch or the setting off", async () => {
  const { config, module, state, flush, data } = channel_setup();
  await module.sync();
  assert.equal(state()!.tree!.children["u"], "forward");
  config.keymap = compiled({ normal: { u: null } });
  module.storage_changed({ [COMPILED_KEYMAP_STORAGE_KEY]: {} }, "local");
  await flush();
  assert.equal(state()!.tree!.children["u"], undefined, "an unbound key leaves the module's tree");
  // A tab change rewrites the state and keeps the tree.
  await module.tab_changed("7", { top_mode: "normal" });
  assert.ok(state()!.tree);
  config.disabled = true;
  await module.sync();
  assert.equal(state()!.tree, undefined);
  assert.deepEqual(state()!.keys, []);
  config.on = false;
  await module.sync();
  assert.equal(data.has(BROWSER_MODULE_STATE_STORAGE_KEY), false);
});

test("a tree over its cap is left out and the single keys stay", async () => {
  const many: KeymapConfig["normal"] = {};
  for (let index = 0; index < 3000; index++) many[`<A-${String.fromCodePoint(0x4e00 + index)}>x`] = { id: "tab.close" };
  const { module, state } = channel_setup({ keymap: compiled({ normal: many }) });
  await module.sync();
  assert.equal(state()!.tree, undefined);
  assert.ok(state()!.keys.length > 0 && state()!.keys.length <= MAX_KEY_ROWS);
});

test("the channel takes a run request of the real kinds and drops junk, oversize and another version", async () => {
  const { data, config, module, flush, handled } = channel_setup();
  await module.sync();
  const request = (id: string, args: unknown, more: Record<string, unknown> = {}) => ({ v: 1, id, kind: "run", args, sent_at: config.now, ...more });
  data.set(BROWSER_MODULE_FROM_MODULE_STORAGE_KEY, [
    request("good", { keys: "x x", count: 2 }),
    request("old", { keys: "x x", count: 0 }, { v: 2 }),
    request("big", { keys: "x ".repeat(400), count: 0 }),
    request("bad", { keys: ["x", "x"], count: 0 }),
    request("nocount", { keys: "x x" }),
    request("late", { keys: "x x", count: 0 }, { sent_at: config.now - 60_000 }),
  ]);
  module.storage_changed({ [BROWSER_MODULE_FROM_MODULE_STORAGE_KEY]: {} }, "session");
  await flush();
  assert.deepEqual(handled, [{ keys: "x x", count: 2 }]);
  const replies = data.get(BROWSER_MODULE_FROM_EXTENSION_STORAGE_KEY) as { reply_to: string; ok: boolean }[];
  assert.deepEqual(replies.map((reply) => [reply.reply_to, reply.ok]).sort(), [["bad", false], ["big", false], ["good", true], ["late", false], ["nocount", false]]);
});

test("the panel, then the address bar, stand in for the command line only on a tab with no content script", async () => {
  const calls: unknown[] = [];
  const fails = async () => {
    throw new Error("no receiver");
  };
  const call = async (kind: string, args: Record<string, unknown>) => (calls.push([kind, args]), { ok: true as const });
  const panels: unknown[] = [];
  const panel = (opens: boolean) => async (tab_id: number, text: string, from_addon?: boolean) => (panels.push([tab_id, text, from_addon]), opens);
  assert.deepEqual(await with_address_bar(fails, async () => false, panel(true), call)(4, 0, "open ", true), { ok: true, cancelled: true });
  assert.deepEqual(panels, [[4, "open ", true]]);
  assert.deepEqual(calls, [], "the address bar opened beside the panel");
  // The module refused the panel or has no handler for it.
  await with_address_bar(fails, async () => false, panel(false), call)(4, 0, "open ");
  assert.deepEqual(calls, [["address_bar.open", { text: "open ", tab_id: 4 }]]);
  await assert.rejects(with_address_bar(fails, async () => true, panel(true), call)(4, 0, "open "), /no receiver/);
  await assert.rejects(with_address_bar(fails, async () => false, panel(false), async () => ({ ok: false as const, error: "Needs the browser module" }))(4, 0, "open "), /no receiver/);
  assert.equal(await with_address_bar(async () => "opened", async () => false, panel(true), call)(4, 0, "open "), "opened");
  assert.equal(calls.length, 1);
  assert.equal(panels.length, 3);
  // A panel attempt that throws falls back too.
  const broken = async () => {
    throw new Error("storage is gone");
  };
  assert.deepEqual(await with_address_bar(fails, async () => false, broken, call)(4, 0, "open "), { ok: true, cancelled: true });
  assert.deepEqual(calls.at(-1), ["address_bar.open", { text: "open ", tab_id: 4 }]);
  // The kind takes text, within its cap.
  assert.ok(validate_message({ v: 1, id: "a", kind: "address_bar.open", args: { text: "open " } }, EXTENSION_TO_MODULE_KINDS).ok);
  assert.deepEqual(validate_message({ v: 1, id: "a", kind: "address_bar.open", args: { text: "open ", tab_id: 4 } }, EXTENSION_TO_MODULE_KINDS), { ok: true, value: { v: 1, id: "a", kind: "address_bar.open", args: { text: "open ", tab_id: 4 } } });
  assert.equal(validate_message({ v: 1, id: "a", kind: "address_bar.open", args: { text: "open ", tab_id: 1.5 } }, EXTENSION_TO_MODULE_KINDS).ok, false);
  assert.equal(validate_message({ v: 1, id: "a", kind: "address_bar.open", args: { text: "x".repeat(5000) } }, EXTENSION_TO_MODULE_KINDS).ok, false);
});

test("the panel kind takes a whole tab id and nothing else", () => {
  assert.deepEqual(EXTENSION_TO_MODULE_KINDS["cmdline_panel.open"], { args: { tab_id: "int", strip: "optional_int", place: "optional_text" }, reply: true, max_bytes: 256 });
  assert.ok(validate_message({ v: 1, id: "a", kind: "cmdline_panel.open", args: { tab_id: 7 } }, EXTENSION_TO_MODULE_KINDS).ok);
  for (const tab_id of [1.5, "7", undefined, null]) assert.equal(validate_message({ v: 1, id: "a", kind: "cmdline_panel.open", args: { tab_id } }, EXTENSION_TO_MODULE_KINDS).ok, false, String(tab_id));
  // An extra field such as an address is dropped, never passed on.
  const checked = validate_message({ v: 1, id: "a", kind: "cmdline_panel.open", args: { tab_id: 7, url: "https://example.com" } }, EXTENSION_TO_MODULE_KINDS);
  assert.ok(checked.ok && "kind" in checked.value && JSON.stringify(checked.value.args) === '{"tab_id":7}');
});

test("the bare command line key opens the line over the active tab and runs nothing through the router", async () => {
  const { run, runs, shown, lines } = run_setup();
  await run({ keys: ":", count: 0 });
  assert.deepEqual(lines, [""]);
  assert.deepEqual(runs, []);
  assert.deepEqual(shown, []);
});

test("a line key with text opens the line with it when its command needs no page or runs through the module, and refuses otherwise", async () => {
  const { run, runs, shown, lines } = run_setup();
  await run({ keys: "t M", count: 0 });
  await run({ keys: "s h", count: 0 });
  await run({ keys: "A", count: 0 });
  assert.deepEqual(lines, ["tab.move --offset=", "heading ", "media "]);
  assert.deepEqual(runs, []);
  await assert.rejects(run({ keys: "; ;", count: 0 }), /not a key|needs a page/);
  assert.deepEqual(lines, ["tab.move --offset=", "heading ", "media "]);
  assert.equal(shown.length, 1);
});

test("a prompt step handed to the address bar ends the binding, so its later steps do not run", async () => {
  const ran: string[] = [];
  const bar_texts: unknown[] = [];
  const get_command = (id: string) => {
    const command = registry.get(id);
    return command && { ...command, run: () => void ran.push(id) };
  };
  const router = create_router({
    get_command,
    get_enum_sources: async () => ({ search_engines: [] }),
    is_disabled: async () => false,
    active_tab: async () => ({ tab_id: 9, window_id: 1, url: "about:preferences" }),
    is_other_addon_page: () => false,
    get_tab: async () => undefined,
    has_content_script: async () => false,
    has_permission: async () => true,
    open_cmdline: with_address_bar(async () => Promise.reject(new Error("no receiver")), async () => false, async () => false, async (_kind, args) => (bar_texts.push(args["text"]), { ok: true as const })),
    show_refusal: async () => assert.fail("nothing is refused"),
    repeat_memory: { save: async () => undefined },
  } as never);
  const answer = await router.run({ invocations: [{ id: "open.url", prompt: { param: "url" } }, { id: "tab.close" }], mode: "normal", may_prompt: true });
  assert.deepEqual(answer, { ok: true, cancelled: true });
  assert.equal(bar_texts.length, 1);
  assert.deepEqual(ran, [], "tab.close ran while the bar was still open");
});

// ---- The tab range in the vertical strip.

// The tab the window's range is anchored at.
const RANGE_ANCHOR = 7;
const no_line = async () => assert.fail("no line is asked for");

// A window as the range commands leave it: a start makes a range unless the window has one tab, an end or an action's end removes it.
function range_setup({ answer = { ok: true } as RunResponse, one_tab = false, wait_ms = 2000, run_ms = 0 } = {}) {
  const runs: RouteRequest[] = [];
  const lines: [number, string, string | undefined][] = [];
  const window = { range: false };
  const handlers = create_tab_range_run(
    {
      read_keymap: async () => DEFAULT,
      run: async (request) => {
        runs.push(request);
        if (run_ms > 0) await new Promise((resolve) => setTimeout(resolve, run_ms));
        const actions = request.invocations.map(({ args }) => args?.["action"]);
        if (actions.includes("start_selected") && one_tab) return { ok: false, refusal: { id: "tab.visual", message: "Only one tab to select" } };
        if (!answer.ok) return answer;
        if (actions.includes("start_selected")) window.range = true;
        if (actions.includes("end") || actions.includes("keep")) window.range = false;
        return answer;
      },
      range_anchor: async () => (window.range ? RANGE_ANCHOR : undefined),
      open_line: async (tab_id, { id, args, prompt }) => void lines.push([tab_id, `${id} ${args?.["action"]}`, prompt?.param]),
    },
    wait_ms,
  );
  const start = (keys: string) => handlers["tab_range.start"]({ keys });
  const key = (keys: string) => handlers["tab_range.key"]({ keys });
  return { start, key, runs, lines, window };
}
// The compiled keymap fills every arg, so only the ones that tell the steps apart are compared.
const steps_of = (runs: RouteRequest[]) => runs.map((request) => request.invocations.map(({ id, args }) => [id, args?.["action"], args?.["format"]].filter((part) => part !== undefined).join(" ")));

test("the strip's range keys run the range commands of the default keymap, an action and Escape end the range there, and each reply says whether it goes on", async () => {
  const { start, key, runs } = range_setup();
  assert.equal(await start("v"), "on");
  const replies = [];
  for (const keys of ["j", "g g", "y o"]) replies.push(await key(keys));
  await start("v");
  replies.push(await key("x"), await start("v"), await key("<Escape>"));
  assert.deepEqual(replies, ["on", "on", "off", "off", "on", "off"]);
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"], ["tab.visual down"], ["tab.visual first"], ["tab.act copy org", "tab.visual end"], ["tab.visual start_selected"], ["tab.act close", "tab.visual end"], ["tab.visual start_selected"], ["tab.visual end"]]);
  assert.ok(runs.every((request) => request.mode === "normal" && request.may_prompt === false));
});

test("d duplicates the range and ends it, and D is no key of the range, so normal mode's close of the active tab never runs on it", async () => {
  const { start, key, runs } = range_setup();
  await start("v");
  assert.equal(await key("d"), "off");
  await start("v");
  await assert.rejects(key("D"), /is not a key of the tab range/);
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"], ["tab.act duplicate", "tab.visual end"], ["tab.visual start_selected"]]);
});

test("a move and an action run on the range's anchor tab, not on the tab active when the router reads it", async () => {
  const { start, key, runs } = range_setup();
  await start("v");
  await key("j");
  await key("x");
  assert.deepEqual(runs.map((request) => request.sender_tab_id), [undefined, RANGE_ANCHOR, RANGE_ANCHOR]);
});

test("a second action typed before the first one's reply finds no range and runs nothing", async () => {
  const { start, key, runs } = range_setup();
  await start("v");
  await key("j");
  // Both p presses go out before the first reply comes back.
  const replies = await Promise.all([key("p"), key("p"), key("j")]);
  assert.deepEqual(replies, ["off", "off", "off"]);
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"], ["tab.visual down"], ["tab.act pin", "tab.visual end"]]);
});

test("in a window with one tab, v x typed fast closes nothing: the start refuses and the x finds no range", async () => {
  const { start, key, runs } = range_setup({ one_tab: true });
  const [started, closed] = await Promise.allSettled([start("v"), key("x")]);
  assert.equal(started.status, "rejected");
  assert.deepEqual(closed, { status: "fulfilled", value: "off" });
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"]]);
});

test("a range key off the table refuses, and a key of another sidebar command or of normal mode never runs", async () => {
  const { start, key, runs } = range_setup();
  await assert.rejects(start("j"), /is not a key of the tab range/);
  for (const keys of ["g t", "?", "x x", "v"]) await assert.rejects(key(keys), /is not a key of the tab range/, keys);
  assert.deepEqual(runs, []);
});

test("the range keys run one at a time in the order they came, however long the keymap read takes", async () => {
  const order: string[] = [];
  let reads = 0;
  const handlers = create_tab_range_run({
    // The first read is the slowest, so without the queue the move would run before the start.
    read_keymap: () => new Promise((resolve) => setTimeout(() => resolve(DEFAULT), reads++ === 0 ? 20 : 0)),
    run: async (request) => (order.push(String(request.invocations[0]!.args?.["action"])), { ok: true }),
    range_anchor: async () => RANGE_ANCHOR,
    open_line: no_line,
  });
  await Promise.all([handlers["tab_range.start"]({ keys: "v" }), handlers["tab_range.key"]({ keys: "j" }), handlers["tab_range.key"]({ keys: "k" })]);
  assert.deepEqual(order, ["start_selected", "down", "up"]);
});

test("a refused action throws, so the module keeps the range, and the next key still runs", async () => {
  const { start, key, runs, window } = range_setup({ answer: { ok: false, refusal: { id: "tab.act", message: "Refused to close 12 tabs" } } as RunResponse });
  window.range = true;
  await assert.rejects(key("x"), /Refused to close 12 tabs/);
  await assert.rejects(key("j"));
  assert.equal(runs.length, 2);
  await assert.rejects(start("v"));
});

test("wm and wn keep the range, then open the line over the anchor tab, and the module's range is over", async () => {
  const { start, key, runs, lines } = range_setup();
  const replies = [];
  for (const keys of ["w m", "w n"]) replies.push(await start("v"), await key(keys));
  assert.deepEqual(replies, ["on", "off", "on", "off"]);
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"], ["tab.visual keep"], ["tab.visual start_selected"], ["tab.visual keep"]]);
  assert.deepEqual(lines, [[RANGE_ANCHOR, "tab.act workspace", "workspace"], [RANGE_ANCHOR, "tab.act workspace_new", "workspace"]]);
  assert.ok(runs.every((request) => request.may_prompt === false && (request.invocations[0]!.args?.["action"] === "start_selected" || request.sender_tab_id === RANGE_ANCHOR)));
});

test("a second wm, and the end the focus move into the line sends, find no range: one line opens and nothing acts", async () => {
  const { start, key, runs, lines } = range_setup();
  const replies = await Promise.all([start("v"), key("w m"), key("<Escape>"), key("w m"), key("x")]);
  assert.deepEqual(replies, ["on", "off", "off", "off", "off"]);
  assert.equal(lines.length, 1);
  assert.deepEqual(steps_of(runs), [["tab.visual start_selected"], ["tab.visual keep"], ["tab.visual end"]]);
});

test("with a selection and no range, the start and the key behind it keep the selection and open the line", async () => {
  const { start, key, lines } = range_setup();
  assert.deepEqual(await Promise.all([start("v"), key("w m")]), ["on", "off"]);
  assert.equal(lines.length, 1);
});

test("no line opens when the range is gone, when keep is refused, or when the keep outlived the wait", async () => {
  const gone = range_setup();
  assert.equal(await gone.key("w m"), "off");
  const refused = range_setup({ answer: { ok: false, refusal: { id: "tab.visual", message: "The tab range has ended" } } as RunResponse });
  refused.window.range = true;
  await assert.rejects(refused.key("w m"), /has ended/);
  const slow = range_setup({ wait_ms: 10, run_ms: 40 });
  slow.window.range = true;
  await assert.rejects(slow.key("w m"), /took too long/);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual([gone.lines, refused.lines, slow.lines], [[], [], []]);
});

test("a line that never opens holds the later keys only until the wait ends", async () => {
  const runs: RouteRequest[] = [];
  const handlers = create_tab_range_run({ read_keymap: async () => DEFAULT, run: async (request) => (runs.push(request), { ok: true }), range_anchor: async () => RANGE_ANCHOR, open_line: () => new Promise(() => undefined) }, 20);
  await assert.rejects(handlers["tab_range.key"]({ keys: "w m" }), /took too long/);
  assert.equal(await handlers["tab_range.key"]({ keys: "x" }), "off");
  assert.deepEqual(steps_of(runs), [["tab.visual keep"]]);
});

// ---- Keys typed after `wn` and before its line has the focus. The strip reads them, with the tabs still selected and no range.

// Three tabs, the first active and the second selected. The range commands are the real ones, and any `tab.act` takes the selected tabs.
function line_setup({ open_line, keep_gate, wait_ms = 2000, highlight_ms = 0 }: { open_line: (tab_id: number, invocation: BoundInvocation) => Promise<void>; keep_gate?: () => Promise<void>; wait_ms?: number; highlight_ms?: number }) {
  const tabs = [1, 2, 3].map((id) => ({ id, index: id, active: id === 1, highlighted: id < 3, hidden: false, group_id: -1 }));
  const acted: string[] = [];
  let record: RangeRecord | undefined;
  const visual = make_tab_visual_handler({
    tabs_in_window: async () => structuredClone(tabs),
    collapsed_group_ids: async () => new Set(),
    set_highlighted: async (id, highlighted) => {
      if (highlight_ms > 0) await new Promise((resolve) => setTimeout(resolve, highlight_ms));
      tabs.find((tab) => tab.id === id)!.highlighted = highlighted;
    },
    read_record: async () => record,
    write_record: async (_window, next) => void (record = next),
    remove_record: async () => void (record = undefined),
  });
  const handlers = create_tab_range_run(
    {
      read_keymap: async () => DEFAULT,
      run: async ({ invocations, sender_tab_id }) => {
        for (const { id, args } of invocations) {
          const action = String(args?.["action"]);
          if (action === "keep") await keep_gate?.();
          if (id === "tab.act") acted.push(`${action} ${tabs.filter((tab) => tab.highlighted).map((tab) => tab.id)}`);
          else {
            try {
              await visual.run(1, { action: action as VisualAction }, { tab_id: sender_tab_id });
            } catch (error) {
              return { ok: false, refusal: { id, message: (error as Error).message } };
            }
          }
        }
        return { ok: true };
      },
      range_anchor: () => visual.range_anchor(1),
      open_line,
    },
    wait_ms,
  );
  const settled = (reply: Promise<string>) => reply.catch((error: Error) => error.message);
  const start = () => settled(handlers["tab_range.start"]({ keys: "v" }));
  const key = (keys: string) => settled(handlers["tab_range.key"]({ keys }));
  // What the module sends for a tab key typed with a selection and no range.
  const selection_key = (keys: string) => Promise.all([start(), key(keys)]);
  return { start, key, selection_key, acted, tabs, record: () => record, drop_record: () => (record = undefined) };
}

test("keys sent at once run in order, so a close sees the tabs of the move before it, also while Firefox is slow to select them", async () => {
  const { start, key, acted, tabs } = line_setup({ open_line: no_line, highlight_ms: 40 });
  tabs[1]!.highlighted = false;
  await Promise.all([start(), key("j"), key("x")]);
  assert.deepEqual(acted, ["close 1,2"]);
});

// A promise and its end, for a step the test ends.
function gate() {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const passed = new Promise<void>((resolve, reject) => ((open = resolve), (fail = reject)));
  return { passed, open, fail };
}

for (const [route, keys] of [["selection", "w n"], ["a range", "w n"], ["selection", "w m"], ["a range", "w m"]] as const) {
  test(`keys typed after ${keys} on ${route}, before its line opens, act on no tab, and the same keys act once it is open`, async () => {
    const line = gate();
    const { start, key, selection_key, acted, tabs } = line_setup({ open_line: () => line.passed });
    const asked = route === "selection" ? selection_key(keys) : Promise.all([start(), key(keys)]);
    // `a` is off the range table, so the module ends its range, and `d` then meets a selection and no range. `p` is typed twice, and `v` starts a range of its own.
    const typed = [key("<Escape>"), selection_key("x"), selection_key("p"), selection_key("p"), start(), key("j"), key("r")];
    setTimeout(line.open, 20);
    assert.deepEqual(await asked, ["on", "off"]);
    assert.deepEqual((await Promise.all(typed)).flat(), Array(10).fill("off"));
    assert.deepEqual([acted, tabs.map((tab) => tab.highlighted)], [[], [true, true, false]]);
    assert.deepEqual(await selection_key("x"), ["on", "off"]);
    assert.deepEqual(acted, ["close 1,2"]);
  });
}

// Each exit of a line key. A start typed while it ran never runs, and the first one after it does.
const no_such_tab = () => Promise.reject(new Error("Invalid tab ID"));
const range_line = (open: () => Promise<boolean>, refuse: () => Promise<unknown> = async () => undefined) => create_range_line({ text_of: async () => "tab.act ", open, refuse });
const LINE_EXITS: Record<string, (line: ReturnType<typeof gate>) => Parameters<typeof line_setup>[0]> = {
  "the panel opened": (line) => ({ open_line: range_line(() => line.passed.then(() => true)) }),
  "the panel refused": (line) => ({ open_line: range_line(() => line.passed.then(() => false)) }),
  "the panel call failed": (line) => ({ open_line: range_line(() => line.passed.then(() => Promise.reject(new Error("no module")))) }),
  "the window closed, so the notice fails too": (line) => ({ open_line: range_line(() => line.passed.then(() => false), no_such_tab) }),
  "the read of the line's text failed": (line) => ({ open_line: create_range_line({ text_of: () => line.passed.then(() => Promise.reject(new Error("no containers"))), open: async () => assert.fail("no text"), refuse: async () => undefined }) }),
  "the keep failed": (line) => ({ open_line: no_line, keep_gate: () => line.passed.then(() => Promise.reject(new Error("no storage"))) }),
};
for (const [exit, options_of] of Object.entries(LINE_EXITS)) {
  test(`after ${exit}, a range starts again`, async () => {
    const line = gate();
    const { selection_key, key, acted } = line_setup(options_of(line));
    const asked = selection_key("w n");
    const under_line = [key("<Escape>"), selection_key("x")];
    setTimeout(line.open, 20);
    assert.equal((await asked)[0], "on");
    assert.deepEqual((await under_line[1]), ["off", "off"]);
    assert.deepEqual(acted, []);
    assert.equal((await selection_key("x"))[0], "on");
    assert.equal(acted.length, 1);
  });
}

test("a refused keep opens no line, and a range starts again behind it", async () => {
  const line = gate();
  const setup = line_setup({ open_line: no_line, keep_gate: () => line.passed });
  const asked = setup.selection_key("w n");
  const typed = setup.selection_key("x");
  // Another route ended the range while the keep was on its way.
  setTimeout(() => (setup.drop_record(), line.open()), 20);
  assert.deepEqual([await asked, await typed, setup.acted], [["on", "The tab range has ended"], ["off", "off"], []]);
  assert.deepEqual(await setup.selection_key("x"), ["on", "off"]);
});

test("a line key past its wait blocks a start until it ends, and one that never ends until the ceiling", async () => {
  for (const ends of [true, false]) {
    const line = gate();
    const { selection_key, start, acted } = line_setup({ open_line: () => line.passed, wait_ms: 20 });
    const [, refused] = await selection_key("w n");
    assert.match(refused, /took too long/);
    assert.deepEqual(await selection_key("x"), ["off", "off"]);
    if (ends) line.open();
    else assert.equal(await start(), "off");
    await new Promise((resolve) => setTimeout(resolve, ends ? 5 : 100));
    assert.deepEqual([await selection_key("x"), acted], [["on", "off"], ["close 1,2"]], ends ? "ended late" : "never ended");
  }
});

test("a line that opens or fails long after the ceiling blocks no start typed after it", async () => {
  for (const end of ["open", "fail"] as const) {
    const line = gate();
    const { selection_key, acted } = line_setup({ open_line: () => line.passed, wait_ms: 10 });
    await selection_key("w n");
    await new Promise((resolve) => setTimeout(resolve, 60));
    line[end](new Error("late"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual([await selection_key("x"), acted], [["on", "off"], ["close 1,2"]], end);
  }
});

test("a run that never answers holds the later keys only until the wait ends, and while it runs on, a move or an action runs nothing and an end still runs", async () => {
  const runs: string[] = [];
  const handlers = create_tab_range_run(
    {
      read_keymap: async () => DEFAULT,
      run: (request) => (runs.push(String(request.invocations[0]!.args?.["action"])), runs.length === 1 ? new Promise<RunResponse>(() => undefined) : Promise.resolve({ ok: true })),
      range_anchor: async () => RANGE_ANCHOR,
      open_line: no_line,
    },
    20,
  );
  const stuck = handlers["tab_range.key"]({ keys: "y y" });
  const next = handlers["tab_range.key"]({ keys: "j" });
  await assert.rejects(stuck, /took too long/);
  assert.equal(await next, "off");
  assert.equal(await handlers["tab_range.key"]({ keys: "x" }), "off");
  assert.equal(await handlers["tab_range.key"]({ keys: "<Escape>" }), "off");
  assert.deepEqual(runs, ["copy", "end"]);
});

test("a start whose keymap read outlived the wait never runs, so an Escape answered in the meantime stays the last word", async () => {
  const runs: RouteRequest[] = [];
  const handlers = create_tab_range_run(
    {
      read_keymap: () => new Promise((resolve) => setTimeout(() => resolve(DEFAULT), 40)),
      run: async (request) => (runs.push(request), { ok: true }),
      range_anchor: async () => undefined,
      open_line: no_line,
    },
    20,
  );
  await assert.rejects(handlers["tab_range.start"]({ keys: "v" }), /took too long/);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(runs, []);
});

test("each key's wait counts from its arrival, so a key behind a stuck one waits no longer than the limit", async () => {
  const handlers = create_tab_range_run({ read_keymap: () => new Promise(() => undefined), run: async () => ({ ok: true }), range_anchor: async () => RANGE_ANCHOR, open_line: no_line }, 40);
  const settled = [handlers["tab_range.start"]({ keys: "v" }), handlers["tab_range.key"]({ keys: "j" })].map((reply) => reply.then(() => "answered", () => "refused"));
  const at_limit = new Promise((resolve) => setTimeout(() => resolve("waiting"), 60));
  assert.deepEqual(await Promise.all(settled.map((reply) => Promise.race([reply, at_limit]))), ["refused", "refused"]);
});

test("a run that never settles frees its slot after five waits, so the strip keys run again", async () => {
  const runs: string[] = [];
  const handlers = create_tab_range_run(
    {
      read_keymap: async () => DEFAULT,
      run: (request) => (runs.push(String(request.invocations[0]!.args?.["action"])), runs.length === 1 ? new Promise<RunResponse>(() => undefined) : Promise.resolve({ ok: true })),
      range_anchor: async () => RANGE_ANCHOR,
      open_line: no_line,
    },
    20,
  );
  await assert.rejects(handlers["tab_range.key"]({ keys: "y y" }), /took too long/);
  assert.equal(await handlers["tab_range.key"]({ keys: "j" }), "off");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await handlers["tab_range.key"]({ keys: "j" }), "on");
  assert.deepEqual(runs, ["copy", "down"]);
});

// A late move or action already counts itself as a late run, so the end key is the one only the expired check stops.
test("an end key whose wait runs out during the keymap read runs nothing once the read answers", async () => {
  const runs: RouteRequest[] = [];
  const handlers = create_tab_range_run(
    {
      read_keymap: () => new Promise((resolve) => setTimeout(() => resolve(DEFAULT), 40)),
      run: async (request) => (runs.push(request), { ok: true }),
      range_anchor: async () => RANGE_ANCHOR,
      open_line: no_line,
    },
    20,
  );
  await assert.rejects(handlers["tab_range.key"]({ keys: "<Escape>" }), /took too long/);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(runs, []);
});

const with_rules = (site_rules: unknown[]): CompiledKeymap => compile_config({ config: { ...empty_config(), settings: { site_rules } as never }, default_keymap: DEFAULT_KEYMAP, default_site_rows: [], get_command: (id) => registry.get(id), enum_sources: {} }).compiled;

test("a run request on an about: page follows its site rules, and a private tab and a web page do not", async () => {
  const { run, runs, state } = run_setup();
  state.keymap = with_rules([{ site: "about:config*", bind: { Q: { id: "page.reload" } }, pass: "H" }]);
  state.url = "about:config#x";
  await run({ keys: "Q", count: 0 });
  assert.deepEqual(runs.map((request) => request.invocations[0]!.id), ["page.reload"]);
  await assert.rejects(run({ keys: "H", count: 0 }));
  state.incognito = true;
  await assert.rejects(run({ keys: "Q", count: 0 }));
  await run({ keys: "H", count: 0 });
  state.incognito = false;
  state.url = "https://a.test/";
  await assert.rejects(run({ keys: "Q", count: 0 }));
});

test("the state carries the address trees beside the tree, and a keymap with no about: rule has none", async () => {
  const { module, state, config } = channel_setup();
  await module.sync();
  assert.equal(state()!.address_trees, undefined);
  config.keymap = with_rules([{ site: "about:config", pass: "H" }, { site: "about:support", off: true }]);
  await module.sync();
  assert.deepEqual(state()!.address_trees?.map(({ sites, off }) => [sites, off]), [[["about:config"], undefined], [["about:support"], true]]);
  assert.equal(state()!.address_trees![0]!.tree.children["H"], undefined);
  assert.ok(state()!.tree!.children["H"], "the global tree keeps H");
});

test("while a macro records for the tab's privacy, q stops it and q a is no key, and the other privacy keeps q a", async () => {
  const { run, runs, state } = run_setup();
  state.recording.add(false);
  await run({ keys: "q", count: 0 });
  assert.equal(runs.at(-1)!.invocations[0]!.id, "macro.stop");
  await assert.rejects(run({ keys: "q a", count: 0 }));
  state.incognito = true;
  await run({ keys: "q a", count: 0 });
  assert.equal(runs.at(-1)!.invocations[0]!.id, "macro.record");
  await assert.rejects(run({ keys: "q", count: 0 }));
});

test("a site bind under the record key on an about: page keeps q as the stop key while recording", async () => {
  const { run, runs, state } = run_setup();
  state.keymap = with_rules([{ site: "about:support", bind: { qx: { id: "tab.pin" } } }]);
  state.url = "about:support";
  state.recording.add(false);
  await run({ keys: "q", count: 0 });
  assert.equal(runs.at(-1)!.invocations[0]!.id, "macro.stop");
  state.recording.clear();
  await run({ keys: "q x", count: 0 });
  assert.equal(runs.at(-1)!.invocations[0]!.id, "tab.pin");
});
