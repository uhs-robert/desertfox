import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import "../../src/background/command_modules.ts";
import { browser_last_tab } from "../../src/background/last_tab.ts";
import { browser_workspaces } from "../../src/background/workspace_browser.ts";
import { browser_module_call } from "../../src/background/browser_module_call.ts";
import { BROWSER_MODULE_HELLO_STORAGE_KEY, BROWSER_MODULE_PROTOCOL_VERSION, BROWSER_MODULE_STATUS_STORAGE_KEY } from "../../src/shared/browser_module_protocol.ts";
import { RuntimeRefusal } from "../../src/shared/command.ts";
import { held_close } from "../support/held_close.ts";
import type { CommandContext } from "../../src/shared/command.ts";
import { registry } from "../../src/shared/registry/builtin.ts";
import { hello_with } from "../support/module_hello.ts";

const ctx: CommandContext = { tab_id: 1, window_id: 1, frame_id: 0, mode: "normal" };

// Runs pane.move with `hello` in the session store and gives back the module calls it made and its refusal, if any.
async function move_with_hello(hello: unknown): Promise<{ sent: string[]; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved_browser = globals.browser;
  const saved_call = browser_module_call.call;
  const sent: string[] = [];
  globals.browser = { storage: { session: { get: async (key: string) => (key === BROWSER_MODULE_HELLO_STORAGE_KEY && hello !== undefined ? { [key]: hello } : {}) } } };
  browser_module_call.call = async (kind, args) => (sent.push(`${kind} ${JSON.stringify(args)}`), hello === undefined ? { ok: false, error: "Needs the browser module" } : { ok: true });
  try {
    await registry.get("pane.move")!.run!(ctx, { direction: "left" });
    return { sent };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { sent, refusal: error.message };
  } finally {
    globals.browser = saved_browser;
    browser_module_call.call = saved_call;
  }
}

const KIND_REFUSALS = ["the kind is not on the allow list", "no handler for this kind"];

// Runs the command with `hello` in the session store, against a module that answers each kind with `answers`, ok for the rest: the module calls it made and its refusal, if any.
async function run_pane_command(id: string, args: Record<string, unknown>, answers: Record<string, string>, hello: unknown): Promise<{ sent: string[]; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved_browser = globals.browser;
  const saved_call = browser_module_call.call;
  const sent: string[] = [];
  globals.browser = { storage: { session: { get: async (key: string) => (key === BROWSER_MODULE_HELLO_STORAGE_KEY && hello !== undefined ? { [key]: hello } : {}) } } };
  browser_module_call.call = async (kind, args) => (sent.push(`${kind} ${JSON.stringify(args)}`), answers[kind] === undefined ? { ok: true } : { ok: false, error: answers[kind] });
  try {
    await registry.get(id)!.run!(ctx, args);
    return { sent };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { sent, refusal: error.message };
  } finally {
    globals.browser = saved_browser;
    browser_module_call.call = saved_call;
  }
}

const focus_side = (direction: string, answers: Record<string, string>, hello: unknown = HELLO) => run_pane_command("pane.focus_side", { direction }, answers, hello);
const resize = (direction: string, answers: Record<string, string> = {}) => run_pane_command("pane.resize", { direction, steps: 3 }, answers, undefined);

const HELLO = { v: BROWSER_MODULE_PROTOCOL_VERSION, module_version: "1.0.0" };

test("pane.move sends the direction to a module whose hello says pane_moves", async () => {
  assert.deepEqual(await move_with_hello(hello_with("panes")), { sent: ['pane.move {"direction":"left"}'] });
});

test("pane.move refuses for a module whose hello lacks pane_moves, and sends nothing", async () => {
  const { sent, refusal } = await move_with_hello(hello_with());
  assert.deepEqual(sent, []);
  assert.match(refusal ?? "", /Run :browser_module\.update, then restart Firefox/);
});

test("pane.move with no hello leaves the refusal to the module call, which needs the module", async () => {
  assert.deepEqual(await move_with_hello(undefined), { sent: ['pane.move {"direction":"left"}'], refusal: "Needs the browser module" });
});

test("pane.focus_side sends each direction once, with no look at the hello", async () => {
  for (const direction of ["left", "right", "up", "down"]) assert.deepEqual(await focus_side(direction, {}, undefined), { sent: [`pane.focus_toward {"direction":"${direction}"}`] });
});

test("pane.focus_side falls back to the old calls for a module that does not know the kind", async () => {
  const down_hello = hello_with("panes");
  for (const refusal of KIND_REFUSALS) {
    const answers = { "pane.focus_toward": refusal };
    for (const direction of ["left", "right", "down"]) assert.deepEqual((await focus_side(direction, answers, down_hello)).sent.slice(1), [`pane.focus_direction {"direction":"${direction}"}`], direction);
    // The page is what is above the one lower pane such a module knows.
    assert.deepEqual(await focus_side("up", answers), { sent: ['pane.focus_toward {"direction":"up"}', 'pane.focus_region {"region":"page"}'] });
  }
});

test("pane.focus_side down refuses for an old module whose hello does not say pane_focus_down, and sends no old call", async () => {
  const { sent, refusal } = await focus_side("down", { "pane.focus_toward": KIND_REFUSALS[0]! });
  assert.deepEqual(sent, ['pane.focus_toward {"direction":"down"}']);
  assert.equal(refusal, "The browser module is too old to focus down. Run :browser_module.update, then restart Firefox.");
});

test("pane.focus_side shows any other refusal and makes no second move", async () => {
  for (const refusal of ["Nothing to focus above", "Needs the browser module"]) {
    assert.deepEqual(await focus_side("up", { "pane.focus_toward": refusal }), { sent: ['pane.focus_toward {"direction":"up"}'], refusal });
  }
  assert.deepEqual(await focus_side("left", { "pane.focus_toward": KIND_REFUSALS[0]!, "pane.focus_direction": "Nothing to focus on the left" }), { sent: ['pane.focus_toward {"direction":"left"}', 'pane.focus_direction {"direction":"left"}'], refusal: "Nothing to focus on the left" });
});

test("pane.resize sends the axis and the signed steps once, with no look at the hello", async () => {
  const sent_for = async (direction: string) => (await resize(direction)).sent;
  assert.deepEqual(await sent_for("widen"), ['pane.resize_focused {"axis":"width","steps":3}']);
  assert.deepEqual(await sent_for("narrow"), ['pane.resize_focused {"axis":"width","steps":-3}']);
  assert.deepEqual(await sent_for("taller"), ['pane.resize_focused {"axis":"height","steps":3}']);
  assert.deepEqual(await sent_for("shorter"), ['pane.resize_focused {"axis":"height","steps":-3}']);
});

test("pane.resize falls back to the split resize for a module that does not know the kind, and refuses a height there", async () => {
  for (const refusal of KIND_REFUSALS) {
    const answers = { "pane.resize_focused": refusal };
    assert.deepEqual((await resize("narrow", answers)).sent.slice(1), ['pane.resize {"steps":-3}']);
    assert.equal((await resize("widen", { ...answers, "pane.resize": "This tab is not in a split view" })).refusal, "This tab is not in a split view");
    assert.deepEqual(await resize("taller", answers), { sent: ['pane.resize_focused {"axis":"height","steps":3}'], refusal: "The browser module is too old to change the height. Run :browser_module.update, then restart Firefox." });
  }
});

test("pane.resize shows any other refusal and makes no second resize", async () => {
  for (const refusal of ["Firefox fixes this width", "Needs the browser module"]) assert.deepEqual(await resize("widen", { "pane.resize_focused": refusal }), { sent: ['pane.resize_focused {"axis":"width","steps":3}'], refusal });
});

test("the refusals that start the fallback are the module core's own words", () => {
  const core = readFileSync(new URL("../../browser_module/desertfox-browser.js", import.meta.url), "utf8");
  for (const refusal of KIND_REFUSALS) assert.ok(core.includes(JSON.stringify(refusal)), refusal);
});

const SPLIT_PAIR = [{ id: 1, active: true, splitViewId: 4 }, { id: 2, splitViewId: 4 }];
const HIDDEN_TAB = { id: 3, hidden: true };

// Runs pane.close_both from tab 1 of window 1 in that strip: the tabs the extension removed, whether the module was called, and the refusal, if any.
// `remove` holds the close, as a page that asks whether to leave does.
async function close_both(strip: { id: number; active?: boolean; hidden?: boolean; splitViewId?: number }[], { has_module = true, has_other_workspace = true, closing = [] as number[], remove = async () => {} } = {}): Promise<{ removed: number[][]; called_module: boolean; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved = { browser: globals.browser, call: browser_module_call.call, show_another: browser_workspaces.show_another };
  const removed: number[][] = [];
  let called_module = false;
  const tabs = strip.map((tab, index) => ({ windowId: 1, index, active: false, hidden: false, pinned: false, splitViewId: -1, ...tab }));
  globals.browser = {
    storage: { session: { get: async (key: string) => (key === BROWSER_MODULE_HELLO_STORAGE_KEY ? { [key]: HELLO } : key === BROWSER_MODULE_STATUS_STORAGE_KEY && has_module ? { [key]: { result: "matched" } } : {}) } },
    tabs: {
      get: async (id: number) => tabs.find((tab) => tab.id === id),
      query: async ({ windowId }: { windowId: number }) => tabs.filter((tab) => tab.windowId === windowId),
      remove: async (ids: number[]) => {
        removed.push(ids);
        await remove();
        for (const id of ids) tabs.splice(tabs.findIndex((tab) => tab.id === id), 1);
      },
    },
  };
  browser_module_call.call = async () => ((called_module = true), { ok: true });
  browser_workspaces.show_another = async () => has_other_workspace;
  // Another close of these tabs, under way until the command ends.
  const other = held_close();
  const waiting = browser_last_tab.before_close(1, closing, other.run);
  try {
    await registry.get("pane.close_both")!.run!(ctx, {});
    return { removed, called_module };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { removed, called_module, refusal: error.message };
  } finally {
    for (const id of closing) tabs.splice(tabs.findIndex((tab) => tab.id === id), 1);
    other.resolve();
    await waiting;
    globals.browser = saved.browser;
    browser_module_call.call = saved.call;
    browser_workspaces.show_another = saved.show_another;
  }
}

// The module answers while a page still asks whether to leave.
test("pane.close_both closes the pair itself, and its tabs are closing until the remove settles", async () => {
  for (const strip of [[...SPLIT_PAIR, HIDDEN_TAB], [...SPLIT_PAIR, { id: 4 }, HIDDEN_TAB], [...SPLIT_PAIR, { id: 4 }]]) {
    const during: boolean[] = [];
    const remove = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      during.push(browser_last_tab.is_closing(1), browser_last_tab.is_closing(2));
    };
    assert.deepEqual(await close_both(strip, { remove }), { removed: [[1, 2]], called_module: false });
    assert.deepEqual(during, [true, true]);
    assert.ok(!browser_last_tab.is_closing(1));
  }
});

test("pane.close_both of a pair that takes the window goes to the module, whose close lets Firefox ask first", async () => {
  const by_module = { removed: [], called_module: true };
  assert.deepEqual(await close_both(SPLIT_PAIR), by_module);
  assert.deepEqual(await close_both([...SPLIT_PAIR, HIDDEN_TAB], { has_other_workspace: false }), by_module, "only another add-on's tab is hidden");
  assert.deepEqual(await close_both([...SPLIT_PAIR, { id: 4 }], { closing: [4] }), { removed: [[1, 2]], called_module: false }, "a shown tab whose own close is under way");
  assert.deepEqual(await close_both(SPLIT_PAIR, { closing: [2] }), { removed: [[1]], called_module: false }, "one pane's close is under way");
});

test("pane.close_both leaves out a pane whose close is under way", async () => {
  const strip = [...SPLIT_PAIR, { id: 4 }];
  assert.deepEqual((await close_both(strip, { closing: [2] })).removed, [[1]]);
  assert.deepEqual((await close_both(strip, { closing: [1, 2] })).removed, []);
});

test("pane.close_both refuses with no module, and outside a split view, and closes nothing", async () => {
  assert.deepEqual(await close_both([...SPLIT_PAIR, HIDDEN_TAB], { has_module: false }), { removed: [], called_module: false, refusal: "Needs the browser module" });
  assert.deepEqual(await close_both([{ id: 1, active: true }, HIDDEN_TAB]), { removed: [], called_module: false, refusal: "This tab is not in a split view" });
});

// Runs pane.close_other from tab 1 of window 1 in that strip, with no module: the tabs removed, the tabs left and the refusal, if any.
async function close_other(strip: { id: number; active?: boolean; hidden?: boolean; pinned?: boolean; splitViewId?: number }[]): Promise<{ removed: number[][]; left: number[]; refusal?: string }> {
  const globals = globalThis as { browser?: unknown };
  const saved = { browser: globals.browser, show_another: browser_workspaces.show_another };
  const removed: number[][] = [];
  const tabs = strip.map((tab, index) => ({ windowId: 1, index, active: false, hidden: false, pinned: false, splitViewId: -1, url: `https://a.test/${tab.id}`, incognito: false, ...tab }));
  globals.browser = {
    storage: { session: { get: async () => ({}), set: async () => {} } },
    tabs: {
      get: async (id: number) => tabs.find((tab) => tab.id === id) ?? Promise.reject(new Error("Invalid tab ID")),
      query: async ({ windowId }: { windowId: number }) => tabs.filter((tab) => tab.windowId === windowId),
      remove: async (ids: number[]) => {
        removed.push(ids);
        for (const id of ids) tabs.splice(tabs.findIndex((tab) => tab.id === id), 1);
      },
    },
  };
  browser_workspaces.show_another = async () => false;
  try {
    await registry.get("pane.close_other")!.run!(ctx, {});
    return { removed, left: tabs.map((tab) => tab.id) };
  } catch (error) {
    assert.ok(error instanceof RuntimeRefusal, String(error));
    return { removed, left: tabs.map((tab) => tab.id), refusal: error.message };
  } finally {
    globals.browser = saved.browser;
    browser_workspaces.show_another = saved.show_another;
  }
}

test("pane.close_other closes only the partner, with no module, and the tab that ran it stays", async () => {
  assert.deepEqual(await close_other([...SPLIT_PAIR, HIDDEN_TAB]), { removed: [[2]], left: [1, 3] });
  assert.deepEqual(await close_other(SPLIT_PAIR), { removed: [[2]], left: [1] }, "the window keeps the tab, so no module close");
  assert.deepEqual(await close_other([SPLIT_PAIR[0]!, { ...SPLIT_PAIR[1]!, pinned: true }]), { removed: [[2]], left: [1] }, "a pinned partner closes too");
});

test("pane.close_other refuses outside a split view and closes nothing", async () => {
  assert.deepEqual(await close_other([{ id: 1, active: true }, { id: 2 }]), { removed: [], left: [1, 2], refusal: "This tab is not in a split view" });
});
