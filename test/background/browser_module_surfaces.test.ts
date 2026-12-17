// The module state's entry of each sidebar panel of another add-on (`surfaces`): written only by the panel's own report under the id the module named for it, capped, and gone with the panel. The handlers send the panel nothing back and write nothing of its tab.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { create_browser_module, shown_mode_of } from "../../src/background/browser_module.ts";
import type { SurfaceReport } from "../../src/background/browser_module.ts";
import { content_handlers } from "../../src/background/content_messages.ts";
import { surface_frame_of } from "../../src/background/surfaces.ts";
import { hello_of } from "../support/module_hello.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_STATE_STORAGE_KEY, HELLO_MIN_INTERVAL_MS, MAX_STATE_SURFACES, validate_module_state } from "../../src/shared/browser_module_protocol.ts";
import type { ModuleState } from "../../src/shared/browser_module_protocol.ts";

function setup() {
  const data = new Map<string, unknown>();
  const config = { on: true, live: new Set<number>([7, 8]), hello_ticks: [] as (() => void)[], now: 0 };
  const module = create_browser_module({
    session: {
      get: async (key: string | string[]) => Object.fromEntries([key].flat().filter((name) => data.has(name)).map((name) => [name, data.get(name)])),
      set: async (items: Record<string, unknown>) => void Object.entries(items).forEach(([key, value]) => data.set(key, structuredClone(value))),
      remove: async (keys: string | string[]) => void [keys].flat().forEach((key) => data.delete(key)),
    } as never,
    is_on: async () => config.on,
    read_disabled: async () => false,
    read_keymap: async () => undefined,
    read_tab_records: async () => ({ desertfox_tab_mode_3: { mode: "normal", live: true } }) as never,
    check_args: () => undefined,
    is_live_surface: async (surface) => config.live.has(surface),
    handlers: {},
    now: () => config.now,
    later: (run) => void config.hello_ticks.push(run),
  });
  const state = () => data.get(BROWSER_MODULE_STATE_STORAGE_KEY) as ModuleState | undefined;
  // What the module reads: the entries without `reported`, which only the extension reads.
  const surfaces = () => state()?.surfaces && Object.fromEntries(Object.entries(state()!.surfaces!).map(([id, { reported: _, ...entry }]) => [id, entry]));
  return { module, data, config, data, state, surfaces };
}

test("a panel's reports write its own entry: the mode, the keys and flags of its bar report without a site, and a count of asks for the key list", async () => {
  const { module, surfaces, state } = setup();
  await module.sync();
  const tabs = JSON.stringify(state()?.tabs);
  await module.surface_report(7, { mode: "insert" });
  await module.surface_report(7, { bar: { pending: ["g"], count: 3, pass: true, site: "PANEL SITE", recording: "q", child: true, toast: { id: 1, text: "x", kind: "info", until: 9 } } });
  assert.deepEqual(surfaces(), { 7: { mode: "insert", pending: ["g"], count: 3, pass: true } });
  await module.surface_report(7, { list: true });
  await module.surface_report(7, { list: true });
  await module.surface_report(7, { bar: {} });
  assert.deepEqual(surfaces(), { 7: { mode: "insert", list: 2 } });
  await module.surface_report(8, { mode: "caret" });
  assert.deepEqual(surfaces(), { 7: { mode: "insert", list: 2 }, 8: { mode: "caret" } });
  assert.equal(JSON.stringify(state()?.tabs), tabs, "no tab entry changed");
  assert.equal(validate_module_state(state()).ok, true);
});

test("a report writes nothing for a panel whose page code ended, with the setting off, before the first sync, or with a mode or keys of the wrong shape", async () => {
  const { module, surfaces, config } = setup();
  await module.surface_report(7, { mode: "insert" });
  assert.equal(surfaces(), undefined, "no state yet");
  await module.sync();
  await module.surface_report(9, { mode: "insert" });
  assert.equal(surfaces(), undefined, "not live");
  await module.surface_report(7, { mode: "nonsense" as never });
  await module.surface_report(7, { bar: { pending: ["a b"] } });
  assert.deepEqual(surfaces(), { 7: { mode: "normal" } }, "a bad mode is no entry, and bad keys are left out");
  config.on = false;
  await module.surface_report(8, { mode: "insert" });
  assert.deepEqual(surfaces(), { 7: { mode: "normal" } });
});

test("at the cap the oldest panel's entry goes, and a rewrite of the state keeps the entries", async () => {
  const { module, surfaces, config } = setup();
  await module.sync();
  for (let surface = 10; surface < 10 + MAX_STATE_SURFACES + 2; surface++) {
    config.live.add(surface);
    await module.surface_report(surface, { mode: "insert" });
  }
  const ids = Object.keys(surfaces()!).map(Number);
  assert.equal(ids.length, MAX_STATE_SURFACES);
  assert.deepEqual([Math.min(...ids), Math.max(...ids)], [12, 10 + MAX_STATE_SURFACES + 1]);
  await module.sync();
  assert.equal(Object.keys(surfaces()!).length, MAX_STATE_SURFACES);
});

test("the end of a panel, of several, or of all takes their entries, and the state goes with the setting", async () => {
  const { module, surfaces, config, state } = setup();
  await module.sync();
  for (const surface of [7, 8]) await module.surface_report(surface, { mode: "insert" });
  await module.forget_surfaces([8, 99]);
  assert.deepEqual(surfaces(), { 7: { mode: "insert" } });
  await module.forget_surfaces(undefined);
  assert.equal(surfaces(), undefined);
  await module.surface_report(7, { mode: "insert" });
  config.on = false;
  await module.sync();
  assert.equal(state(), undefined);
});

// The handlers, with every service a tab's report reaches.
function handlers_with(reports: [number, SurfaceReport][]) {
  const reached: string[] = [];
  const reach = (name: string) => (..._args: unknown[]) => (reached.push(name), Promise.resolve({}));
  const deps = {
    get_config: async () => ({}),
    tab_insert: { top_frame_left_insert: reach("tab_insert") },
    media_discovery: { reported: reach("media_discovery") },
    tab_media: { reported: reach("tab_media") },
    tab_item: { reported: reach("tab_item") },
    tab_modes: { report: () => (reached.push("tab_modes"), Promise.resolve({ tell_top: false, park: false, parked: false })), recall: reach("recall") },
    bridge: { mode_changed: reach("bridge") },
    browser_module: { bar_report: reach("bar_report"), bar_focus: reach("bar_focus"), bar_active: async () => true, surface_report: async (surface: number, report: SurfaceReport) => void reports.push([surface, report]) },
    cmdline_panel: { open_for_surface: reach("open_for_surface"), line_step: reach("line_step") },
  };
  return { handlers: content_handlers(deps as never), reached };
}

const TAB = { id: 3, windowId: 1, url: "https://example.com/", incognito: false };

test("a panel's mode and bar report reach its own entry by the id its frame names, answer the panel nothing and reach nothing of the tab", async () => {
  const reports: [number, SurfaceReport][] = [];
  const { handlers, reached } = handlers_with(reports);
  const panel = { tab: TAB, frameId: surface_frame_of(42), url: "moz-extension://other/" };
  assert.equal(await handlers.mode_changed.run({ type: "mode_changed", mode: "insert", focus: true } as never, panel as never), undefined);
  assert.equal(await handlers.bar_state.run({ type: "bar_state", pending: ["g"] } as never, panel as never), undefined);
  assert.equal(await handlers.relay.run({ type: "relay", to: "top", id: "help.whichkey", args: {} } as never, panel as never), undefined);
  await handlers.mode_changed.run({ type: "mode_changed", mode: "insert", badge: "vim_visual_line", focus: true } as never, panel as never);
  assert.deepEqual(reports.splice(3), [[42, { mode: "insert", badge: "vim_visual_line" }]], "the vim part goes on, as a tab's report does");
  assert.deepEqual(reports, [[42, { mode: "insert" }], [42, { bar: { type: "bar_state", pending: ["g"] } }], [42, { list: true }]]);
  assert.deepEqual(reached, []);
});

test("a tab frame's reports keep their paths, a sender with no frame reaches nothing, and a tab frame cannot ask for a panel's key list", async () => {
  const reports: [number, SurfaceReport][] = [];
  const { handlers, reached } = handlers_with(reports);
  await handlers.mode_changed.run({ type: "mode_changed", mode: "insert" } as never, { tab: TAB, frameId: 0, url: TAB.url } as never);
  void handlers.bar_state.run({ type: "bar_state", pending: ["g"] } as never, { tab: TAB, frameId: 0, url: TAB.url } as never);
  assert.ok(reached.includes("tab_modes") && reached.includes("bar_report"), reached.join(" "));
  reached.length = 0;
  for (const sender of [{ url: TAB.url, frameId: 0 }, { tab: TAB, url: TAB.url }, { tab: {}, frameId: 0 }]) {
    assert.equal(await handlers.mode_changed.run({ type: "mode_changed", mode: "insert" } as never, sender as never), undefined);
    assert.equal(await handlers.bar_state.run({ type: "bar_state" } as never, sender as never), undefined);
  }
  assert.deepEqual(reached, []);
  assert.deepEqual(await handlers.relay.run({ type: "relay", to: "top", id: "help.whichkey", args: {} } as never, { tab: TAB, frameId: 2, url: TAB.url } as never), { ok: false, message: "relay refused" });
  assert.deepEqual(reports, []);
});

test("the state's surfaces are checked as foreign input: a table past the cap goes whole, a bad entry or field alone, and no text but key tokens stays", () => {
  const base = { v: 1, enabled: true, keys: [], tabs: {} };
  const checked = (surfaces: unknown) => (validate_module_state({ ...base, surfaces }) as { ok: true; value: ModuleState }).value.surfaces;
  assert.deepEqual(checked({ 7: { mode: "insert", pending: ["g"], count: 2, pass: true, once: true, list: 3, site: "S", recording: "q", toast: { id: 1, text: "t", kind: "info", until: 5 } } }), { 7: { mode: "insert", pending: ["g"], count: 2, pass: true, once: true, list: 3 } });
  assert.deepEqual(checked({ 7: { mode: "bad" }, "07": { mode: "normal" }, "-1": { mode: "normal" }, x: { mode: "normal" }, 99999999999999999: { mode: "normal" }, 8: "normal", 9: { mode: "normal", pending: ["a b"], list: -1, count: 0 } }), { 9: { mode: "normal" } });
  assert.equal(checked(Object.fromEntries(Array.from({ length: MAX_STATE_SURFACES + 1 }, (_, index) => [String(index + 1), { mode: "normal" }]))), undefined);
  assert.equal(checked(["x"]), undefined);
  assert.equal(validate_module_state({ ...base, surfaces: "bad" }).ok, true, "a bad field never fails the state");
});

test("a panel's vim part shows as the labels of a tab: VIM [N], [I], [V], [VL], [VB] and [R], and an older module gets the nearest mode it knows", async () => {
  const vim_session = [["vim", undefined], ["insert", "vim_insert"], ["vim", undefined], ["visual", "vim_visual"], ["visual_line", "vim_visual_line"], ["insert", "vim_visual_block"], ["insert", "vim_replace"]] as const;
  const labels = (with_vim: boolean, with_replace: boolean, with_block: boolean) => vim_session.map(([mode, badge]) => shown_mode_of(mode, badge, with_vim, with_replace, with_block));
  assert.deepEqual(labels(true, true, true), ["vim", "vim_insert", "vim", "vim_visual", "vim_visual_line", "vim_visual_block", "vim_replace"]);
  assert.deepEqual(labels(true, true, false), ["vim", "vim_insert", "vim", "vim_visual", "vim_visual_line", "vim_visual", "vim_replace"], "no block label");
  assert.deepEqual(labels(true, false, false), ["vim", "vim_insert", "vim", "vim_visual", "vim_visual_line", "vim_visual", "vim_insert"], "no replace label");
  assert.deepEqual(labels(false, false, false), ["insert", "insert", "insert", "visual", "visual_line", "insert", "insert"], "a module with no vim labels keeps insert mode through the session");
  const { module, surfaces, state } = setup();
  await module.sync();
  await module.surface_report(7, { mode: "insert", badge: "vim_insert" });
  assert.deepEqual(surfaces(), { 7: { mode: "insert" } }, "this module said no hello, so the session is insert mode");
  await module.surface_report(7, { mode: "vim", badge: "evil" as never });
  assert.deepEqual(surfaces(), { 7: { mode: "insert" } }, "a badge that is no vim part is no entry");
  await module.surface_report(7, { bar: { pending: ["d"] } });
  assert.deepEqual(surfaces(), { 7: { mode: "insert", pending: ["d"] } });
  assert.equal(validate_module_state(state()).ok, true);
});

test("the state names a vim label in a panel's entry, and a name that is no mode is still dropped", () => {
  const base = { v: 1, enabled: true, keys: [], tabs: {} };
  const checked = (surfaces: unknown) => (validate_module_state({ ...base, surfaces }) as { ok: true; value: ModuleState }).value.surfaces;
  assert.deepEqual(checked({ 7: { mode: "vim_visual_block" }, 8: { mode: "vim_replace", pending: ["d"] }, 9: { mode: "vim_nothing" } }), { 7: { mode: "vim_visual_block" }, 8: { mode: "vim_replace", pending: ["d"] } });
});

test("a panel that reported its vim part before the module's hello shows the label once the hello says the module has it", async () => {
  const { module, surfaces, state, data, config } = setup();
  await module.sync();
  await module.surface_report(7, { mode: "insert", badge: "vim_visual_block" });
  assert.deepEqual(surfaces(), { 7: { mode: "insert" } }, "no hello yet");
  assert.deepEqual(state()?.surfaces?.[7]?.reported, { mode: "insert", badge: "vim_visual_block" });
  data.set(BROWSER_MODULE_HELLO_STORAGE_KEY, hello_of());
  config.now += HELLO_MIN_INTERVAL_MS + 1;
  module.read_hello();
  config.hello_ticks.splice(0).forEach((run) => run());
  for (let turn = 0; turn < 6; turn++) await module.tab_changed("0", undefined);
  assert.deepEqual(surfaces(), { 7: { mode: "vim_visual_block" } });
  assert.equal(validate_module_state(state()).ok, true);
});
